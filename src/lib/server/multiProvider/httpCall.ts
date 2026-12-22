import { PROVIDER_FACTS } from "../../multiProvider/catalog";
import type { CapabilityDef } from "../../multiProvider/types";
import { RETRYABLE_ON_ANOTHER_PROVIDER, type AdapterContext, type CallStatus, type ErrorCode, type OperationResult } from "./adapterTypes";
import { GATE_HOLD_GRACE_MS, effectiveGateLimit, envLimitFor, providerGateFor } from "./concurrencyGate";

export interface InterpretedAnswer<T> {
  status: CallStatus;
  data: T | null;
  units: number;
  /** Credits the provider says the call used; null when the answer does not say (the registry's documented credits apply when the call was served). */
  credits: number | null;
  errorCode?: ErrorCode;
}

export interface HttpAnswer { httpStatus: number; json: any; headers: Headers }

/**
 * Maps an HTTP status (and the provider's own error code) to the router's error codes.
 * `endpointGone` is set by the caller of a SEARCH endpoint: there a 404 or 410 means the endpoint itself is gone (a search has no page to miss), so it is a provider failure (server_error), not not_found.
 * A provider code that says the website was not found (WEBSITE_NOT_FOUND) is checked first and stays not_found.
 */
export function mapHttpError(httpStatus: number, json: any, opts?: { endpointGone?: boolean }): ErrorCode {
  const code = String(json?.error_code ?? json?.code ?? "").toUpperCase();
  if (code === "WEBSITE_BLOCKED") return "blocked_site";
  if (code === "WEBSITE_NOT_FOUND") return "not_found";
  if (code === "REQUEST_TIMEOUT") return "timeout";
  if (code === "USAGE_EXCEEDED" || code === "INSUFFICIENT_CREDITS") return "insufficient_credits";
  if (httpStatus === 401 || httpStatus === 403) return "auth_rejected";
  if (httpStatus === 402) return "insufficient_credits";
  if (httpStatus === 408) return "timeout";
  if (httpStatus === 429) return "rate_limited";
  if (httpStatus === 404 || httpStatus === 410) return opts?.endpointGone ? "server_error" : "not_found";
  if (httpStatus === 400 || httpStatus === 409 || httpStatus === 422) return "bad_request";
  if (httpStatus >= 500) return "server_error";
  return "bad_request";
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The burst flags of a provider answer: header `x-ratelimit-burst` and body `key_metadata.burst`, as booleans. Undefined when the answer carries neither (the field is then absent from the record). Never reads anything else.
 */
export function burstOf(answer: HttpAnswer | null): boolean | undefined {
  if (!answer) return undefined;
  const header = String(answer.headers?.get?.("x-ratelimit-burst") ?? "").trim().toLowerCase();
  const meta = answer.json?.key_metadata?.burst;
  if (header === "true" || meta === true) return true;
  if (header === "false" || meta === false) return false;
  return undefined;
}

/**
 * One billed provider call, with the cost-recording hook around it: reserve against the provider's daily cap, send, interpret,
 * commit what the call really cost. Failed and empty calls are committed too (cost 0, or the credits the provider reported).
 * A call the cap refuses is not sent and writes nothing.
 */
export async function runRecordedCall<T>(args: {
  ctx: AdapterContext;
  capability: CapabilityDef;
  request: { url: string; method: "GET" | "POST"; headers: Record<string, string>; body?: unknown };
  interpret: (answer: HttpAnswer) => InterpretedAnswer<T>;
  /** Strict (chain) mode only: what to reserve before the call (the largest the call can cost). Ignored unless ctx.chainStrict is true. */
  reserveUsd?: number;
  /** True for a SEARCH endpoint only: a 404 or 410 without WEBSITE_NOT_FOUND means the endpoint is gone (server_error, retryable, endpointGone on the result). Never changes what is reserved, charged or recorded. */
  endpointGone?: boolean;
}): Promise<OperationResult<T>> {
  const { ctx, capability, request } = args;
  const now = ctx.now ?? Date.now;
  const facts = PROVIDER_FACTS[capability.provider];
  const usdPerCredit = facts.usdPerCredit ?? 0;
  const timeoutMs = Math.min(ctx.timeoutMs && ctx.timeoutMs > 0 ? ctx.timeoutMs : facts.callTimeoutMs, ctx.timeoutCapMs && ctx.timeoutCapMs > 0 ? ctx.timeoutCapMs : facts.callTimeoutMs);
  const estimatedUsd = ctx.chainStrict ? round6(args.reserveUsd ?? capability.costPerCallUsd ?? 0) : round6(capability.costPerCallUsd ?? 0);

  const reservation = await ctx.recorder.reserve({ provider: capability.provider, capabilityId: capability.id, estimatedUsd, jobId: ctx.jobId });
  if (!reservation.allowed) {
    return { ok: false, status: "failed", data: null, units: 0, credits: 0, costUsd: 0, durationMs: 0, httpStatus: null, errorCode: ctx.chainStrict ? (reservation.reason === "budget" ? "budget_reached" : reservation.reason === "error" ? "ledger_unavailable" : "cap_reached") : "cap_reached", retryable: true };
  }

  // NP-15: a provider that declares `processConcurrencyCap` has at most that many requests in flight in this process; the next ones wait their turn (FIFO). Only the send and the body read are inside the gate.
  // NOTHING INSIDE THE GATED BLOCK MAY CALL `runRecordedCall` AGAIN: the gate is not re-entrant and a nested acquire would deadlock (the inner call would wait for a slot the outer one holds).
  const gate = providerGateFor(capability.provider, effectiveGateLimit(facts.processConcurrencyCap, envLimitFor(capability.provider)));
  const slot = gate ? await gate.acquire({ holdMaxMs: timeoutMs + GATE_HOLD_GRACE_MS }) : null;

  const started = now();
  let answer: HttpAnswer | null = null;
  let errorCode: ErrorCode | undefined;
  try {
    const response = await ctx.fetchFn(request.url, {
      method: request.method,
      headers: { ...request.headers, Authorization: `Bearer ${ctx.apiKey}`, Accept: "application/json", ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
      redirect: "error",
      cache: "no-store",
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    let json: any = null;
    try { json = await response.json(); } catch { json = null; }
    answer = { httpStatus: response.status, json, headers: response.headers };
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    errorCode = name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
  } finally {
    // the slot is freed on EVERY path (a throw, a 4xx/5xx, a timeout, a body that cannot be read)
    slot?.release();
  }
  const durationMs = Math.max(0, now() - started);

  let result: OperationResult<T>;
  if (!answer) {
    result = { ok: false, status: "failed", data: null, units: 0, credits: 0, // S4 C3: a call that TIMED OUT may still have been served and billed by the provider, so it is recorded at its estimate (not 0) in every mode; a plain network failure keeps its old rule.
      costUsd: errorCode === "timeout" || ctx.chainStrict ? estimatedUsd : 0, durationMs, httpStatus: null, errorCode, retryable: true };
  } else if (answer.httpStatus < 200 || answer.httpStatus >= 300) {
    const code = mapHttpError(answer.httpStatus, answer.json, { endpointGone: args.endpointGone === true });
    const gone = args.endpointGone === true && (answer.httpStatus === 404 || answer.httpStatus === 410) && code === "server_error";
    // A failed call is charged only what the provider says it used (Context.dev reports credits_consumed on errors too); otherwise nothing.
    const credits = Number(answer.json?.key_metadata?.credits_consumed);
    const usedCredits = Number.isFinite(credits) && credits > 0 ? credits : 0;
    result = { ok: false, status: "failed", data: null, units: 0, credits: usedCredits, costUsd: ctx.chainStrict && !(typeof answer.json?.key_metadata?.credits_consumed === "number" && Number.isFinite(answer.json.key_metadata.credits_consumed)) ? estimatedUsd : round6(usedCredits * usdPerCredit), durationMs, httpStatus: answer.httpStatus, errorCode: code, retryable: RETRYABLE_ON_ANOTHER_PROVIDER.has(code), ...(gone ? { endpointGone: true as const } : {}) };
  } else {
    const read = args.interpret(answer);
    const credits = read.credits !== null ? read.credits : read.status === "failed" ? 0 : (capability.creditsPerCall ?? 0);
    result = {
      ok: read.status !== "failed",
      status: read.status,
      data: read.data,
      units: read.units,
      credits,
      costUsd: ctx.chainStrict && (read.credits === null || !Number.isFinite(read.credits)) ? estimatedUsd : round6(credits * usdPerCredit),
      durationMs,
      httpStatus: answer.httpStatus,
      ...(read.errorCode ? { errorCode: read.errorCode } : {}),
      retryable: read.errorCode ? RETRYABLE_ON_ANOTHER_PROVIDER.has(read.errorCode) : false,
    };
  }

  // NP-15: the admin record of the call carries the burst flag of the answer and the time the call waited for a slot of the gate. Neither is charged and neither is recorded in the ledger row.
  const burst = burstOf(answer);
  if (burst !== undefined) result = { ...result, burst };
  if (slot && slot.waitMs > 0) result = { ...result, gateWaitMs: slot.waitMs };

  try {
    await ctx.recorder.commit(reservation.costId, { provider: capability.provider, capabilityId: capability.id, status: result.status, units: result.units, costUsd: result.costUsd, durationMs, jobId: ctx.jobId });
  } catch {
    // Recording is best effort here: the reserved estimate row stays and counts against the cap (the conservative side).
  }
  return result;
}
