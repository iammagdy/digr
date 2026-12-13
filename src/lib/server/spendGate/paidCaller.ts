import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { providerCallBound, type ProviderOp } from "./bounds";
import type { SpendGate } from "./gate";
import { modelRequestBound, modelUsageCost, type ModelUsage } from "./modelBound";
import { createTrialSpendGate, readTrialStanding, trialModelBody, type TrialMode, type TrialReserveRequest, type TrialRpcClient } from "./trialGate";

/**
 * DT-20261213 PR-B4 (PLAN.md §B5 «Website», binding fix B1): THE WEBSITE CALLER. A paid call made by the website (chat turn, planner, review, assist)
 * knows WHO it is spent for only through this file:
 *  - `withPaidCaller({userId, missionId?, client}, fn)` is set at the entry of `/api/chat` (once the user or guest id is known) and of `/api/missions/[id]`;
 *    `fn` and every call it starts (awaited or not) see that caller (AsyncLocalStorage).
 *  - `paidModelFetch(input, init)`: the caller is a trial account → the trial gate reserves the request's bound (kind model, `modelRequestBound` of the body
 *    actually sent) → the request is sent → the answer's `usage` settles it (no usage → the bound counts). Not trial → the plain fetch, byte-identical.
 *  - `paidProviderCall(op, fn, actualOf?)`: the same for a provider call, with the `bounds.ts` maximum of `op`.
 *  - NO caller → `PaidCallRefusedError` (thrown before anything is sent): every website path that pays must name its caller. The chat turn catches it and
 *    answers with its rules (`conversationModel.ts` decideTurn never throws).
 * The trial standing is read ONCE per caller, lazily (no paid call → no read): `trial_account` + `trial_limits` (trialGate.ts `readTrialStanding`).
 * An admin-created mission (`created_by` set and not the customer) is not trial (the same rule as the worker and the SQL).
 * ENFORCE: a refusal, a body with no safe bound, a provider op with no bound (`bound_unknown`) or a standing that could not be read → refused, nothing sent.
 *   The model body gets `max_tokens = min(body.max_tokens ?? cap, cap)` before its bound is taken (binding fix B1).
 * SHADOW (D-0612 G1/G4): the body is never rewritten and nothing is refused by this file; a call with no bound is sent with no record.
 *   A refusal can only come from a database already switched to enforce, and is passed on.
 * Every website call reserves at ACCOUNT level (`p_mission_id` null: no admission is opened or drawn); see the B4 deviations in GATES.
 */

export interface PaidCaller {
  userId: string;
  /** The mission the request acts on (the missions route): read only for the admin-created exemption. */
  missionId?: string | null;
  /** The service-role client the route already holds: `rpc` for the trial functions, `from` for the mission read. */
  client: PaidCallerClient;
}

export interface PaidCallerClient extends TrialRpcClient {
  from?: (table: string) => any;
}

export type FetchLike = (input: RequestInfo | URL | string, init?: RequestInit) => Promise<Response>;

/** Thrown before anything is sent. `detail` is `no_caller`, `trial:<sql reason>`, `no_safe_bound: …`, `bound_unknown: …` or `standing: …`. */
export class PaidCallRefusedError extends Error {
  readonly code = "spend_gate_refused";
  constructor(readonly detail: string) {
    super(`spend_gate_refused: ${detail}`);
    this.name = "PaidCallRefusedError";
  }
}

type Standing =
  | { kind: "plain" }
  | { kind: "blocked"; why: string }
  | { kind: "trial"; mode: TrialMode; cap: number; gate: SpendGate };

interface CallerState {
  caller: PaidCaller;
  runId: string;
  seq: number;
  standing: Promise<Standing> | null;
}

const store = new AsyncLocalStorage<CallerState>();

export function withPaidCaller<T>(caller: PaidCaller, fn: () => T | Promise<T>): Promise<T> {
  const state: CallerState = { caller, runId: randomBytes(8).toString("hex"), seq: 0, standing: null };
  return store.run(state, async () => fn());
}

/** The caller of the current request, or null (tests and diagnostics). */
export function currentPaidCaller(): { userId: string; missionId: string | null } | null {
  const s = store.getStore();
  return s ? { userId: s.caller.userId, missionId: s.caller.missionId ?? null } : null;
}

async function missionIsAdminCreated(c: PaidCaller): Promise<boolean | null> {
  if (!c.missionId) return false;
  if (typeof c.client.from !== "function") return null;
  try {
    const { data, error } = await c.client.from("missions").select("user_id, created_by").eq("id", c.missionId).maybeSingle();
    if (error) return null;
    if (!data) return false;
    return data.created_by !== null && data.created_by !== undefined && data.created_by !== data.user_id;
  } catch {
    return null;
  }
}

async function readStanding(state: CallerState): Promise<Standing> {
  const c = state.caller;
  const admin = await missionIsAdminCreated(c);
  if (admin === null) return { kind: "blocked", why: "mission: no answer" };
  if (admin) return { kind: "plain" };
  const s = await readTrialStanding(c.client, { user_id: c.userId });
  if (s.trial === false) return { kind: "plain" };
  if (s.trial === "blocked") return { kind: "blocked", why: s.why };
  return { kind: "trial", mode: s.mode, cap: s.maxOutputTokens, gate: createTrialSpendGate({ client: c.client, userId: c.userId, missionId: null, phase: "run", mode: s.mode }) };
}

function stateOrRefuse(): CallerState {
  const s = store.getStore();
  if (!s) throw new PaidCallRefusedError("no_caller");
  return s;
}

function standingOf(state: CallerState): Promise<Standing> {
  if (!state.standing) state.standing = readStanding(state).catch((e): Standing => ({ kind: "blocked", why: String((e as Error)?.message ?? e).slice(0, 80) }));
  return state.standing;
}

const nextKey = (state: CallerState, kind: "model" | "provider") => `web-${kind}:${state.runId}:${(state.seq += 1)}`;

const settleQuietly = async (gate: SpendGate, id: string, actual: number | null) => {
  try { await gate.settle(id, actual); } catch { /* the open call keeps its bound counted */ }
};

/** The same statuses the worker settles at 0 (gatedModelFetch): the API bills none of them. */
const NOT_BILLED_MODEL_STATUSES = new Set([400, 401, 403, 404, 413, 429]);

/**
 * The website's ONLY way to send a model request. `inner` is the transport (the global fetch unless a test gives another).
 */
export async function paidModelFetch(input: RequestInfo | URL | string, init?: RequestInit, inner: FetchLike = fetch): Promise<Response> {
  const state = stateOrRefuse();
  const standing = await standingOf(state);
  if (standing.kind === "plain") return inner(input, init);
  if (standing.kind === "blocked") throw new PaidCallRefusedError(`standing: ${standing.why}`);
  const enforce = standing.mode === "enforce";
  const url = String(input instanceof Request ? input.url : input);
  const method = String(init?.method ?? "GET").toUpperCase();
  const bodyText = typeof init?.body === "string" ? init.body : null;
  let parsed: unknown = null;
  if (bodyText !== null) { try { parsed = JSON.parse(bodyText); } catch { parsed = null; } }
  const beta = new Headers((init?.headers ?? {}) as HeadersInit).get("anthropic-beta");
  // binding fix B1 (enforce only): max_tokens = min(body.max_tokens ?? cap, cap); the bound is taken from the body that is then sent. Never in shadow (G1).
  const filled = enforce && bodyText !== null ? trialModelBody(parsed, standing.cap) : parsed;
  const bytes = filled !== parsed ? Buffer.byteLength(JSON.stringify(filled), "utf8") : bodyText === null ? 0 : Buffer.byteLength(bodyText, "utf8");
  const bound = method !== "POST" || !/\/v1\/messages(\?|$)/.test(url) || bodyText === null ? { ok: false as const, detail: "not a model request the gate can bound" }
    : beta ? { ok: false as const, detail: `anthropic-beta «${beta.slice(0, 60)}» is not bounded on the website` }
    : modelRequestBound(filled, bytes, { maxOutputTokens: enforce ? standing.cap : Number.MAX_SAFE_INTEGER });
  if (!bound.ok) {
    if (enforce) throw new PaidCallRefusedError(`no_safe_bound: ${bound.detail}`);
    return inner(input, init); // shadow never refuses (G4): sent as it is, with no record
  }
  const req: TrialReserveRequest = { key: nextKey(state, "model"), kind: "model", op: `model:${bound.model}`, boundUsd: bound.usd, missionId: null, ttlSeconds: 900, model: bound.model, maxTokens: bound.maxTokens, inputBytes: bytes };
  const r = await standing.gate.reserve(req);
  if (!r.ok) throw new PaidCallRefusedError(r.detail ?? r.reason);
  const sendBody = filled !== parsed ? JSON.stringify(filled) : init?.body;
  let res: Response;
  try {
    res = await inner(input, sendBody === init?.body ? init : ({ ...init, body: sendBody } as RequestInit));
  } catch (e) {
    await settleQuietly(standing.gate, r.reservationId, null);
    throw e;
  }
  if (!res.ok) {
    await settleQuietly(standing.gate, r.reservationId, NOT_BILLED_MODEL_STATUSES.has(res.status) ? 0 : null);
    return res;
  }
  let text: string | null = null;
  try { text = await res.text(); } catch { text = null; }
  let usage: ModelUsage | null = null;
  if (text !== null) { try { usage = (JSON.parse(text) as { usage?: ModelUsage })?.usage ?? null; } catch { usage = null; } }
  const c = usage ? modelUsageCost(bound.model, usage, bound) : null;
  await settleQuietly(standing.gate, r.reservationId, c && Number.isFinite(c.usd) ? c.usd : null);
  return new Response(text ?? "", { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * The website's ONLY way to make a provider call. `op` names the call for `bounds.ts` (`providerCallBound`); `actualOf` reads the charge the provider
 * reported (null: unknown, the bound counts). A thrown call settles unknown.
 */
export async function paidProviderCall<T>(op: ProviderOp, fn: () => Promise<T>, actualOf?: (result: T) => number | null): Promise<T> {
  const state = stateOrRefuse();
  const standing = await standingOf(state);
  if (standing.kind === "plain") return fn();
  if (standing.kind === "blocked") throw new PaidCallRefusedError(`standing: ${standing.why}`);
  const bound = providerCallBound(op);
  if (!bound.ok) {
    if (standing.mode === "enforce") throw new PaidCallRefusedError(`bound_unknown: ${bound.detail}`);
    return fn(); // shadow never refuses (G4)
  }
  const r = await standing.gate.reserve({ key: nextKey(state, "provider"), kind: "provider", op: `${op.provider}:${op.op}`, boundUsd: bound.usd, missionId: null, ttlSeconds: 900 });
  if (!r.ok) throw new PaidCallRefusedError(r.detail ?? r.reason);
  let result: T;
  try {
    result = await fn();
  } catch (e) {
    await settleQuietly(standing.gate, r.reservationId, null);
    throw e;
  }
  let actual: number | null = null;
  try { const a = actualOf ? actualOf(result) : null; actual = typeof a === "number" && Number.isFinite(a) && a >= 0 ? a : null; } catch { actual = null; }
  await settleQuietly(standing.gate, r.reservationId, actual);
  return result;
}
