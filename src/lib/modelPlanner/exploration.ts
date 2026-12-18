import { executeTregCall, maxTregAttempts, type TregCallOptions, type TregCallResult } from "../../functions/shared/tregClient";
import { blockedEndpointReason, getValidatedAdditions } from "../treg/blockList";
import { billRequestCapUsd } from "../treg/billRows";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../treg/catalog";
import { categoryOf, policyVerdict, type AccountAccess } from "../treg/dataPolicy";
import { callMoney, createJobCallBudget, floorMicroUsd, type CallMoney } from "../server/callBudget";
import { classifyTregCharge } from "../server/tregCharge";
import { createFirstPageCapture } from "../server/rawCapture";
import { checkParams, type StepSample } from "./validate";
import { resolvedParamValue } from "./paramRules";
import { buildShapeDigest, type ShapeDigest } from "./digest";
import { callEstimateUsd, unitCost } from "./pricing";
import { readField } from "./fieldMap";
import { mapParamsToSibling, rankSiblings } from "./siblings";
import { EXPLORATION_DAY_CAP_USD, EXPLORATION_JOB_PREFIX, EXPLORATION_REQUEST_CAP_USD, MAX_SAMPLE_ALTERNATIVES, MAX_SAMPLE_CALLS, PLANNER_MIN_TURN_MS, SAMPLE_BUDGET_SHARE_PER_RECORD, SAMPLE_CALL_TIMEOUT_MS, SAMPLE_PAGE_ROWS_PER_CALL, SAMPLE_ROWS_REQUESTED } from "./constants";
import type { PlanParam, ValidationIssue } from "./types";
import { LIMIT_PARAM_NAMES } from "../treg/limitParamNames";

/**
 * `sample_call`: ONE real call of an endpoint, made by the app BEFORE the customer approves, to see the real answer shape. It is an owner cost, never charged to the customer, and it
 * is capped in code: EXPLORATION_REQUEST_CAP_USD per customer request and EXPLORATION_DAY_CAP_USD per UTC day for all exploration together. A call whose price estimate would pass
 * either cap is NOT made. Only an endpoint the account may use, that is sellable and priceable, and that is not of the sensitive category (a sensitive endpoint is never sampled: it
 * would look up a real person), is sampled.
 *
 * Every attempt that reaches the stage of a call or a cap check is written to `exploration_calls` (the table the caps are counted from: the day's total and the request's total come
 * from the DATABASE, not from the memory of one server instance). When the endpoint fails, answers nothing, takes too long or does not fit the budget, the code tries the endpoint's
 * catalog siblings (see siblings.ts) before it gives up, inside the same budget, and tells the model exactly what happened to each attempt.
 */
export const EXPLORATION_TABLE = "exploration_calls";
/** The endpoint name of the row that records a planner turn that ended WITHOUT a plan (why), so the admin health line can show the last planner error. It costs nothing and does not count in the caps. */
export const PLANNER_TURN_ROW_ENDPOINT = "(planner turn)";
/** The endpoint name of the rows that record what the planner is doing, as it happens (the customer's planning steps are built from them). They cost nothing and do not count in the caps. */
export const PLANNER_EVENT_ROW_ENDPOINT = "(planner event)";

export interface ExplorationDeps {
  client: any;
  requestId: string;
  userId: string;
  call?: (options: TregCallOptions) => Promise<TregCallResult>;
  now?: Date;
  /** Per-process fallback counters, used only when the database cannot be read (tests, scripts). */
  memory?: { day: Map<string, number>; request: Map<string, number> };
  /** A smaller per-request cap than EXPLORATION_REQUEST_CAP_USD (the admin self-test shares one run budget across its requests). */
  requestCapUsd?: number;
  /** The turn's own deadline (epoch ms): a call is cut so that the planner still has time to answer. */
  deadlineAtMs?: number;
  /** Replay/recorded mode: masked placeholder cursors from fixtures are not treated as malformed. */
  isReplay?: boolean;
}

const MEMORY = { day: new Map<string, number>(), request: new Map<string, number>() };
export function resetExplorationMemoryForTesting(): void { MEMORY.day.clear(); MEMORY.request.clear(); }

const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** Rows ASKED per request of the shared ledger. The server may answer fewer (a configured row limit): the next page starts after the rows ACTUALLY received, and a short page never ends the read (F1 round 2). */
export const EXPLORATION_READ_PAGE = 1000;

/**
 * What exploration already spent: for this request and today (UTC), from `exploration_calls`; or from process memory when the table cannot be read. `source: "database"` means the sum is the COMPLETE shared sum: it is proven complete only when a verified EMPTY terminal page was read after paging in order by the server's real page length (a short page, or reaching an earlier row count, proves nothing: the server may cut an answer, and a row inserted between the count and a page can push an older row out of it). The exact row count is only a minimum sanity check at that terminal page. A failed page, an unprovable end, or a sum that lacks the caller's own pending row (`requireTag`) is not complete and falls back to memory,
 * which never counts as the shared ledger. `day` pins the UTC day to read (a reservation counts on the day its row was written on).
 */
export async function readExplorationSpend(deps: ExplorationDeps, opts?: { day?: string; requireTag?: string }): Promise<{ request: number; day: number; source: "database" | "memory" }> {
  const now = deps.now ?? new Date();
  const mem = deps.memory ?? MEMORY;
  const client = deps.client;
  const day = opts?.day ?? utcDay(now);
  if (client && typeof client.from === "function") {
    try {
      const dayStart = `${day}T00:00:00.000Z`;
      const nextDay = new Date(new Date(dayStart).getTime() + 86_400_000).toISOString();
      // the exact number of rows of the day, asked first (a row written in between only adds rows: the sum still has to reach this count). Not obtainable → the end must be a verified empty page.
      let expected: number | null = null;
      try {
        const head = client.from(EXPLORATION_TABLE).select("id", { count: "exact", head: true }).gte("created_at", dayStart).lt("created_at", nextDay);
        const res = await head;
        if (res && !res.error && typeof res.count === "number" && res.count >= 0) expected = res.count;
      } catch { expected = null; }
      const byKey = new Map<string, any>();
      let complete = false;
      for (let from = 0; from < 2_000_000;) {
        const base = client.from(EXPLORATION_TABLE).select("id,request_id,cost_usd,created_at,refused_reason").gte("created_at", dayStart).lt("created_at", nextDay);
        const canPage = base && typeof base.order === "function" && typeof base.range === "function";
        const { data, error } = await (canPage ? base.order("id").range(from, from + EXPLORATION_READ_PAGE - 1) : base);
        if (error || !Array.isArray(data)) break;
        for (const r of data) byKey.set(r?.id !== undefined && r?.id !== null ? `id:${r.id}` : `n:${byKey.size}:${from}`, r);
        if (data.length === 0) { complete = expected === null || byKey.size >= expected; break; }
        if (!canPage) break; // an answer that cannot be continued and does not reach the exact count may be cut: not a complete sum
        from += data.length; // the server's REAL page length, not the one asked
      }
      const rows = [...byKey.values()];
      if (complete && opts?.requireTag && !rows.some((r: any) => r.refused_reason === opts.requireTag && r.request_id === deps.requestId)) complete = false; // the caller's own pending row must be inside the sum
      if (complete) {
        const total = rows.reduce((s: number, r: any) => s + Math.max(0, Number(r.cost_usd) || 0), 0);
        const request = rows.filter((r: any) => r.request_id === deps.requestId).reduce((s: number, r: any) => s + Math.max(0, Number(r.cost_usd) || 0), 0);
        return { request, day: total, source: "database" };
      }
    } catch { /* fall through to memory */ }
  }
  return { request: mem.request.get(deps.requestId) ?? 0, day: mem.day.get(day) ?? 0, source: "memory" };
}

export interface ExplorationAttempt {
  endpointId: string;
  outcome: "ok" | "empty" | "http_error" | "timeout" | "over_budget" | "no_time" | "unmappable";
  httpStatus: number;
  rows: number;
  costUsd: number;
  durationMs: number;
  /** For the model and the admin screen only (never a customer): what happened, in English, with no price in it (the model never learns a price). */
  detail: string;
  /** The same with the amounts, for the exploration_calls row and the admin screen only. */
  internal?: string;
}

/**
 * THE SHARED EXPLORATION LEDGER, RESERVED BEFORE THE REQUEST (DT-20261119-11 D1): the request's and the day's money are counted from `exploration_calls`, so a call writes ITS OWN ROW first with a cost equal to the most it may bill (the reservation), then re-reads the
 * totals; when the reservation does not fit either cap the row is zeroed and nothing is sent. Two calls in parallel therefore cannot both spend the same money. After the call the SAME row is updated to what was charged, or KEPT at the reserved amount when the
 * charge is unknown.
 */
async function holdExploration(deps: ExplorationDeps, holdUsd: number, row: { endpointId: string; params: PlanParam[]; limit: number | null }, capUsd: number): Promise<{ tag: string; day: string } | null> {
  const now = deps.now ?? new Date(); // read ONCE: the row's accounting day is the day of this clock and never changes (settlement keeps its created_at)
  const mem = deps.memory ?? MEMORY;
  const tag = `reserved:${now.getTime()}:${Math.random().toString(36).slice(2, 10)}`;
  mem.request.set(deps.requestId, (mem.request.get(deps.requestId) ?? 0) + holdUsd);
  mem.day.set(utcDay(now), (mem.day.get(utcDay(now)) ?? 0) + holdUsd);
  const release = () => {
    mem.request.set(deps.requestId, Math.max(0, (mem.request.get(deps.requestId) ?? 0) - holdUsd));
    mem.day.set(utcDay(now), Math.max(0, (mem.day.get(utcDay(now)) ?? 0) - holdUsd));
  };
  const client = deps.client;
  if (client && typeof client.from === "function") {
    // A SHARED CLIENT (F1, Gate 2): nothing is sent until the COMPLETE shared sum has been read AFTER this reservation's row was written and it fits both caps. A failed insert, a failed or incomplete read (a fallback to this process's memory is NOT the shared
    // ledger) or a failed reconciliation is "unavailable": no call. The row is zeroed on a denial and the update is checked; a row whose cleanup is not confirmed STAYS at its reserved amount (counted conservatively), memory included.
    try {
      const { error } = await client.from(EXPLORATION_TABLE).insert({
        request_id: deps.requestId, user_id: deps.userId, endpoint_id: row.endpointId, params_digest: { names: row.params.map((p) => p.name), limit: row.limit }, cost_usd: Number(holdUsd.toFixed(6)), http_status: null, rows_returned: 0, duration_ms: 0,
        budget_usd: capUsd, refused_reason: tag, created_at: now.toISOString(),
      });
      if (error) { release(); return null; } // the row was not written: nothing to clean
      // the totals now INCLUDE this reservation (the database rows are the shared ledger; the memory counters only back the no-client mode)
      // F1 round 2: the sum is the row's OWN day (not a fresh clock) and must contain this exact pending row; a UTC day that changed since the row was dated is a denial (the day it was checked on is over)
      const spent = await readExplorationSpend(deps, { day: utcDay(now), requireTag: tag });
      const sameDay = utcDay(deps.now ?? new Date()) === utcDay(now);
      const fits = spent.source === "database" && sameDay && spent.request <= capUsd + 1e-9 && spent.day <= EXPLORATION_DAY_CAP_USD + 1e-9;
      if (fits) return { tag, day: utcDay(now) };
    } catch { /* the insert or the read threw: the reservation row may exist; treated as a denial whose cleanup must be confirmed below */ }
    let cleaned = false;
    try {
      const { error } = await client.from(EXPLORATION_TABLE).update({ cost_usd: 0, refused_reason: `released:${tag}`.slice(0, 300) }).eq("request_id", deps.requestId).eq("refused_reason", tag);
      cleaned = !error;
    } catch { cleaned = false; }
    if (cleaned) release(); // an unconfirmed cleanup keeps the row (and this process's hold) at the reserved amount
    return null;
  } else if ((mem.request.get(deps.requestId) ?? 0) > capUsd + 1e-9 || (mem.day.get(utcDay(now)) ?? 0) > EXPLORATION_DAY_CAP_USD + 1e-9) { release(); return null; }
  return { tag, day: utcDay(now) };
}

async function recordAttempt(deps: ExplorationDeps, row: { endpointId: string; params: PlanParam[]; limit: number | null; attempt: ExplorationAttempt; budgetUsd: number }, held?: { tag: string; holdUsd: number; day?: string }): Promise<void> {
  const now = deps.now ?? new Date();
  const mem = deps.memory ?? MEMORY;
  const dayKey = held?.day ?? utcDay(now); // a settled reservation stays on the day it was reserved on
  // an attempt that holds a reservation REPLACES it (its row is updated, its memory hold is swapped for the final amount); any other attempt adds its cost
  mem.request.set(deps.requestId, Math.max(0, (mem.request.get(deps.requestId) ?? 0) - (held?.holdUsd ?? 0) + row.attempt.costUsd));
  mem.day.set(dayKey, Math.max(0, (mem.day.get(dayKey) ?? 0) - (held?.holdUsd ?? 0) + row.attempt.costUsd));
  const client = deps.client;
  if (!client || typeof client.from !== "function") return;
  const values = {
    request_id: deps.requestId, user_id: deps.userId, endpoint_id: row.endpointId,
    params_digest: { names: row.params.map((p) => p.name), limit: row.limit },
    cost_usd: Number(row.attempt.costUsd.toFixed(6)), http_status: row.attempt.httpStatus || null, rows_returned: row.attempt.rows, duration_ms: Math.max(0, Math.round(row.attempt.durationMs)),
    budget_usd: row.budgetUsd, refused_reason: row.attempt.outcome === "ok" ? null : `${row.attempt.outcome}: ${row.attempt.internal ?? row.attempt.detail}`.slice(0, 300), created_at: now.toISOString(),
  };
  try {
    // F1 round 2: the settlement of a reserved row NEVER rewrites its created_at (its accounting day is fixed when it was admitted)
    const { created_at: _keepDay, ...settled } = values;
    void _keepDay;
    const { error } = held
      ? await client.from(EXPLORATION_TABLE).update(settled).eq("request_id", deps.requestId).eq("refused_reason", held.tag)
      : await client.from(EXPLORATION_TABLE).insert(values);
    if (error) console.warn(JSON.stringify({ tag: "exploration_record_failed", message: String(error.message ?? error.code ?? "").slice(0, 160) }));
  } catch (err) {
    console.warn(JSON.stringify({ tag: "exploration_record_failed", message: String((err as Error)?.message ?? "").slice(0, 160) }));
  }
}

export interface SampleCallNote {
  /** The endpoint whose real answer this is (the one the model asked for, or the sibling that answered instead). */
  endpointUsed: string;
  paramsUsed: Array<{ name: string; value: unknown }>;
  attempts: ExplorationAttempt[];
}

export type SampleCallOutcome =
  | { ok: true; digest: ShapeDigest; sample: StepSample; costUsd: number; note: SampleCallNote }
  | { ok: false; kind: "refused" | "invalid" | "failed"; message: string; issues?: ValidationIssue[]; attempts: ExplorationAttempt[]; costUsd: number };

let sampleCounter = 0;

const clip = (s: unknown, n: number): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Shared by the planner for the whole request: how many calls reached a source. */
export interface SampleStats { madeCalls: number }

interface SampleContext { customerText: string; access: AccountAccess; catalog?: TregCatalog; samples: Map<string, StepSample>; today?: Date; stats?: SampleStats }

/** One sample call, behind every check. Never throws for a refusal. */
export async function runSampleCall(input: { id: string; params: PlanParam[]; limit?: number }, ctx: SampleContext, deps: ExplorationDeps): Promise<SampleCallOutcome> {
  const catalog = ctx.catalog ?? loadTregCatalog();
  const id = String(input.id ?? "").trim();
  const endpoint = catalog.byId.get(id);
  const none = { attempts: [] as ExplorationAttempt[], costUsd: 0 };
  if (!endpoint) return { ok: false, kind: "refused", message: `«${id}» is not an endpoint of the catalog`, ...none };
  if (getValidatedAdditions().byId.get(id)) {
    return { ok: false, kind: "refused", message: "this endpoint requires funded worker planning", ...none };
  }
  const verdict = policyVerdict(id, ctx.access);
  const category = categoryOf(id);
  if (!verdict.allowed || blockedEndpointReason(id, endpoint.scope) || category === "sensitive" || category === "blocked") {
    return { ok: false, kind: "refused", message: "this endpoint is not sampled. Describe it and plan it from its example, or choose another endpoint.", ...none };
  }
  if (!unitCost(endpoint, catalog)) return { ok: false, kind: "refused", message: "this endpoint has no price per call or per record, so it cannot be sold or sampled", ...none };

  // parameters: the same provenance rules as the plan (a sample uses the customer's real values, never invented ones)
  const issues: ValidationIssue[] = [];
  const lastOther = [...ctx.samples.values()].filter((s) => s.endpointId !== id).pop();
  // a value «from a prior step» is read from the REAL sample rows of that earlier step: the one the param names (fromStep.endpointId), else the latest other sample
  const priorFor = (p: PlanParam) => (p.fromStep?.endpointId ? ctx.samples.get(p.fromStep.endpointId) : undefined) ?? lastOther;
  const resolved: PlanParam[] = input.params.map((p) => {
    const prior = priorFor(p);
    if (p.source === "prior_step" && p.fromStep && prior) {
      const row = prior.rows.find((r) => { const v = readField(r, p.fromStep!.field); return v !== undefined && v !== null && v !== ""; });
      const value = row ? readField(row, p.fromStep.field) : undefined;
      return { ...p, source: "literal" as const, value: value as PlanParam["value"] };
    }
    return p;
  });
  // a value taken from the previous sample's own rows is a real value (not a literal chosen by the model): checked as such
  const priorMarked = new Set(input.params.filter((p) => p.source === "prior_step").map((p) => p.name));
  checkParams(resolved.filter((p) => !priorMarked.has(p.name)), endpoint, { customerText: ctx.customerText, today: ctx.today }, { stepIndex: 0 }, issues, null);
  for (const p of resolved.filter((q) => priorMarked.has(q.name))) if (resolvedParamValue(p) === undefined) issues.push({ code: "bad_step_reference", message: `no sample row of the previous step has a value at «${input.params.find((q) => q.name === p.name)?.fromStep?.field}». Fields of the earlier step's sample: ${(() => { const q = priorFor(input.params.find((x) => x.name === p.name)!); return q ? [...new Set(q.digest.fields.map((f) => f.path))].slice(0, 30).join(", ") : "(no earlier sample: sample the earlier step first)"; })()}`, param: p.name });
  if (issues.length > 0) return { ok: false, kind: "invalid", message: issues.map((i) => i.message).join("; "), issues, ...none };

  const attempts: ExplorationAttempt[] = [];
  let spentHere = 0;
  const stats = ctx.stats ?? { madeCalls: 0 };
  const queue: Array<{ endpoint: CatalogEndpoint; params: PlanParam[] }> = [{ endpoint, params: resolved }];
  const tried = new Set<string>([id]);
  let alternativesLoaded = false;
  let altCount = 0;

  while (queue.length > 0) {
    const next = queue.shift()!;
    if (stats.madeCalls >= MAX_SAMPLE_CALLS) { attempts.push({ endpointId: next.endpoint.id, outcome: "over_budget", httpStatus: 0, rows: 0, costUsd: 0, durationMs: 0, detail: `at most ${MAX_SAMPLE_CALLS} real calls per request` }); break; }
    const result = await tryOne(next.endpoint, next.params, input.limit, ctx, deps, catalog, stats);
    attempts.push(result.attempt);
    spentHere += result.attempt.costUsd;
    if (result.ok) {
      const sample: StepSample = { endpointId: next.endpoint.id, rows: result.rows, digest: result.digest, costUsd: result.attempt.costUsd, body: result.body, pageRows: result.pageRows };
      ctx.samples.set(next.endpoint.id, sample);
      return { ok: true, digest: result.digest, sample, costUsd: spentHere, note: { endpointUsed: next.endpoint.id, paramsUsed: next.params.filter((p) => p.source !== "prior_step").map((p) => ({ name: p.name, value: resolvedParamValue(p) })), attempts } };
    }
    if (result.attempt.outcome === "no_time") break;
    // the first endpoint failed, returned nothing, took too long or did not fit: line up its siblings (once), cheapest and most reliable first
    if (!alternativesLoaded) {
      alternativesLoaded = true;
      const spentNow = await readExplorationSpend(deps);
      const remaining = Math.max(0, Math.min((deps.requestCapUsd ?? EXPLORATION_REQUEST_CAP_USD) - spentNow.request, EXPLORATION_DAY_CAP_USD - spentNow.day));
      for (const choice of rankSiblings(endpoint, catalog, ctx.access, { maxEstimateUsd: remaining, exclude: tried, pageRows: 1 })) {
        if (queue.length >= MAX_SAMPLE_ALTERNATIVES) break;
        const mapped = mapParamsToSibling(resolved, choice.endpoint);
        if (!mapped.ok) { continue; }
        queue.push({ endpoint: choice.endpoint, params: mapped.params });
        tried.add(choice.endpoint.id);
      }
    }
    altCount += 1;
    if (altCount > MAX_SAMPLE_ALTERNATIVES) break;
  }
  return { ok: false, kind: "failed", message: failureMessage(attempts), attempts, costUsd: spentHere };
}

const CURSOR_PARAM_NAMES = ["cursor", "next_cursor", "page_token", "pageToken", "continuation", "continuation_token", "max_cursor", "next", "after", "offset", "page"];
/** The input that carries the next-page token of an endpoint, from the names it declares (null when none is recognisable). */
function cursorParamOf(endpoint: CatalogEndpoint): string | null {
  const names = new Set([...endpoint.inputs.map((i) => i.name), ...(endpoint.pagination ?? [])]);
  return CURSOR_PARAM_NAMES.find((n) => names.has(n) && !["offset", "page"].includes(n)) ?? null;
}

function failureMessage(attempts: ExplorationAttempt[]): string {
  const lines = attempts.map((a) => `«${a.endpointId}»: ${a.outcome}${a.httpStatus ? ` (HTTP ${a.httpStatus})` : ""}${a.detail ? ` - ${a.detail}` : ""}`);
  return `no real answer was obtained. Attempts: ${lines.join("; ")}. ${attempts.some((a) => a.outcome === "over_budget") ? "A call that does not fit the exploration budget was not made. " : ""}You may describe and sample ONE different endpoint of the same capability from catalog_search (cheaper, or with other parameters) if one is left. An endpoint priced PER RECORD needs no sample to be priced: you may propose it without one (its fields are then checked against the catalog's example). Otherwise end with ONE short Arabic message that this is not available.`;
}

type TryResult =
  | { ok: true; attempt: ExplorationAttempt; rows: Array<Record<string, unknown>>; digest: ShapeDigest; body: unknown; pageRows: number[] }
  | { ok: false; attempt: ExplorationAttempt };

async function tryOne(endpoint: CatalogEndpoint, params: PlanParam[], limitIn: number | undefined, ctx: SampleContext, deps: ExplorationDeps, catalog: TregCatalog, stats: SampleStats): Promise<TryResult> {
  const id = endpoint.id;
  const cost = unitCost(endpoint, catalog)!;
  const attempt = (a: Partial<ExplorationAttempt> & Pick<ExplorationAttempt, "outcome" | "detail">): ExplorationAttempt => ({ endpointId: id, httpStatus: 0, rows: 0, costUsd: 0, durationMs: 0, ...a });
  const capUsd = deps.requestCapUsd ?? EXPLORATION_REQUEST_CAP_USD;
  const now = deps.now ?? new Date();

  // the call's params; the page size is set by code
  const callParams: Record<string, unknown> = {};
  for (const p of params) { const v = resolvedParamValue(p); if (v !== undefined && v !== null && v !== "") callParams[p.name] = v; }
  const limitInput = endpoint.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));

  // the caps (the database's totals): how much may this call cost?
  const spent = await readExplorationSpend(deps);
  const requestLeft = Math.max(0, capUsd - spent.request);
  const dayLeft = Math.max(0, EXPLORATION_DAY_CAP_USD - spent.day);
  const allowed = Math.min(requestLeft, dayLeft);

  // A PER-CALL price does not depend on the page size, so the sample asks for the page the job will ask for (up to SAMPLE_PAGE_ROWS_PER_CALL): the rows it returns are the rows one call
  // returns, which is what the price is divided by. A PER-RECORD price is paid for every row asked, so the sample asks for as few as it needs and at most SAMPLE_BUDGET_SHARE_PER_RECORD of what is left of the budget (the first version asked for ALL that was left: two calls of a 0.0098 USD per-row endpoint took 3 + 2 rows and the rest of the request cap, and every later source was refused as «over budget»).
  let limit: number;
  if (cost.unit === "call") limit = Math.max(1, Math.min(SAMPLE_PAGE_ROWS_PER_CALL, Math.floor(limitIn ?? SAMPLE_PAGE_ROWS_PER_CALL)));
  else limit = Math.max(1, Math.min(SAMPLE_ROWS_REQUESTED, Math.floor(limitIn ?? SAMPLE_ROWS_REQUESTED), Math.floor((allowed * SAMPLE_BUDGET_SHARE_PER_RECORD + 1e-12) / Math.max(cost.usd, 1e-9))));
  const setLimit = limitInput && callParams[limitInput.name] === undefined;
  if (setLimit) callParams[limitInput!.name] = limitInput!.maximum !== null ? Math.min(limit, limitInput!.maximum) : limit;
  const estimate = callEstimateUsd(cost, limit);
  if (estimate > allowed + 1e-12) {
    const a = attempt({ outcome: "over_budget", detail: "this call does not fit the exploration budget left for this request", internal: `a call is estimated at ${estimate.toFixed(4)} USD, more than the ${allowed.toFixed(4)} USD left for exploration (request cap ${capUsd}, day cap ${EXPLORATION_DAY_CAP_USD}, spent today ${spent.day.toFixed(4)})` });
    await recordAttempt(deps, { endpointId: id, params, limit, attempt: a, budgetUsd: capUsd });
    return { ok: false, attempt: a };
  }
  const timeoutMs = deps.deadlineAtMs !== undefined ? Math.min(SAMPLE_CALL_TIMEOUT_MS, deps.deadlineAtMs - Date.now() - PLANNER_MIN_TURN_MS) : SAMPLE_CALL_TIMEOUT_MS;
  if (timeoutMs < 3_000) {
    const a = attempt({ outcome: "no_time", detail: "the turn has no time left for a further real call" });
    await recordAttempt(deps, { endpointId: id, params, limit, attempt: a, budgetUsd: capUsd });
    return { ok: false, attempt: a };
  }

  // THE MONEY OF THIS CALL (D1/D2): all the exploration money left, split over the requests the call can make, reserved on the SHARED ledger before the request and sent as the header
  // DT-20261219-diffbot-facet-cap: a bill that declares `request_cap_x` caps ONE request at that many times the call's own estimate (one rule on every header path)
  const billCapUsd = billRequestCapUsd(endpoint, estimate);
  const money = callMoney(allowed, estimate, maxTregAttempts({}), { maxShare: 0.5, ...(billCapUsd !== null ? { perRequestCapUsd: billCapUsd } : {}) });
  const held = money ? await holdExploration(deps, money.holdUsd, { endpointId: id, params, limit }, capUsd) : null;
  if (!money || !held) {
    const a = attempt({ outcome: "over_budget", detail: "this call does not fit the exploration budget left for this request" });
    await recordAttempt(deps, { endpointId: id, params, limit, attempt: a, budgetUsd: capUsd });
    return { ok: false, attempt: a };
  }
  const budget = createJobCallBudget({ ceilingUsd: Math.min(capUsd, spent.request + allowed), spentUsd: spent.request });
  /** The attempt's row, then the reservation given back: a charge that is not known keeps the reserved amount (never zero). */
  const settleRecord = async (a: ExplorationAttempt, chargeKnown: boolean): Promise<void> => {
    if (!chargeKnown) { a.costUsd = money.holdUsd; a.detail = `${a.detail}${a.detail ? " " : ""}(the charge is not known: the reserved amount stays counted)`.slice(0, 300); }
    await recordAttempt(deps, { endpointId: id, params, limit, attempt: a, budgetUsd: capUsd }, { tag: held.tag, holdUsd: money.holdUsd, day: held.day });
  };
  const n = (sampleCounter += 1);
  const store = deps.client?.storage?.from?.("partials");
  const capture = store ? createFirstPageCapture(store, `${EXPLORATION_JOB_PREFIX}${deps.requestId}_${n}`) : undefined;
  const call = deps.call ?? executeTregCall;
  const started = Date.now();
  stats.madeCalls += 1;
  let result: TregCallResult;
  try {
    result = await call({
      endpointId: id, method: endpoint.method === "GET" ? "GET" : "POST", params: callParams, userId: deps.userId, jobId: `${EXPLORATION_JOB_PREFIX}${deps.requestId}`,
      stepId: `explore_${n}`, page: 1, routeMaxCostUsd: money.perRequestUsd, ...(money.attempts === 1 ? { singleAttempt: true } : {}), timeoutMs, callBudget: budget, callEstimateUsd: money.holdUsd, endpointScope: endpoint.scope,
      ...(capture ? { rawCapture: capture } : {}),
    });
  } catch (err) {
    const a = attempt({ outcome: "http_error", durationMs: Date.now() - started, detail: `the call threw: ${clip((err as Error)?.message, 120)}` });
    await settleRecord(a, false); // a call that threw may have gone out: the reserved amount stays counted
    return { ok: false, attempt: a };
  }
  const durationMs = Date.now() - started;
  // DT-20261119-11 F3: the shared reading of the charge (tregCharge.ts): a reported charge wins, a documented free refusal is zero, anything uncertain keeps the reserved amount
  const charged = classifyTregCharge(result);
  const chargeKnown = charged.known;
  const costUsd = charged.known ? charged.usd : 0;
  console.info(JSON.stringify({ tag: "planner_sample", endpointId: id, ok: result.ok, httpStatus: result.httpStatus, durationMs, costUsd, timedOut: Boolean(result.timedOut), budgetStopped: Boolean(result.budgetStopped), error: result.error ? clip(result.error, 60) : undefined }));
  if (result.budgetStopped) {
    const a = attempt({ outcome: "over_budget", durationMs, detail: "the call would pass the exploration budget" });
    stats.madeCalls -= 1;
    await settleRecord(a, true);
    return { ok: false, attempt: a };
  }
  if (!result.ok) {
    const timedOut = Boolean(result.timedOut);
    const a = attempt({ outcome: timedOut ? "timeout" : "http_error", httpStatus: result.httpStatus, costUsd, durationMs, detail: timedOut ? `no answer within ${Math.round(timeoutMs / 1000)} s` : clip(result.errorDetails || result.detail || result.error, 140) });
    await settleRecord(a, chargeKnown);
    return { ok: false, attempt: a };
  }
  const { digest, reading } = buildShapeDigest(result.data, endpoint, { isReplay: deps.isReplay });
  if (reading.rows.length === 0) {
    const a = attempt({ outcome: "empty", httpStatus: result.httpStatus, costUsd, durationMs, detail: `the call worked but no rows were found in the answer${reading.warnings.length ? ` (${clip(reading.warnings.join("; "), 120)})` : ""}` });
    await settleRecord(a, chargeKnown);
    return { ok: false, attempt: a };
  }
  const rows = reading.rows.slice(0, SAMPLE_PAGE_ROWS_PER_CALL);
  const a = attempt({ outcome: "ok", httpStatus: result.httpStatus, rows: rows.length, costUsd, durationMs, detail: "" });
  void now;
  await settleRecord(a, chargeKnown);

  // A SECOND PAGE for a per-call endpoint (when the first answered a next-page token, the budget and the time allow): the price divides by the rows one call RETURNS, which one page can mis-state.
  const pageRows = [rows.length];
  const cursorParam = cost.unit === "call" ? cursorParamOf(endpoint) : null;
  if (cursorParam && reading.nextCursor && reading.cursorKind !== "url" && callParams[cursorParam] === undefined && stats.madeCalls < MAX_SAMPLE_CALLS) {
    const after = await readExplorationSpend(deps);
    const left = Math.min(capUsd - after.request, EXPLORATION_DAY_CAP_USD - after.day);
    const time = deps.deadlineAtMs !== undefined ? Math.min(SAMPLE_CALL_TIMEOUT_MS, deps.deadlineAtMs - Date.now() - PLANNER_MIN_TURN_MS) : SAMPLE_CALL_TIMEOUT_MS;
    const money2 = estimate <= left + 1e-12 && time >= 3_000 ? callMoney(left, estimate, maxTregAttempts({}), { maxShare: 0.5, ...(billCapUsd !== null ? { perRequestCapUsd: billCapUsd } : {}) }) : null;
    const held2 = money2 ? await holdExploration(deps, money2.holdUsd, { endpointId: id, params, limit }, capUsd) : null;
    if (money2 && held2) {
      const second = await call({
        endpointId: id, method: endpoint.method === "GET" ? "GET" : "POST", params: { ...callParams, [cursorParam]: reading.nextCursor }, userId: deps.userId, jobId: `${EXPLORATION_JOB_PREFIX}${deps.requestId}`,
        stepId: `explore_${n}_p2`, page: 2, routeMaxCostUsd: money2.perRequestUsd, ...(money2.attempts === 1 ? { singleAttempt: true } : {}), timeoutMs: time, callBudget: createJobCallBudget({ ceilingUsd: Math.min(capUsd, after.request + left), spentUsd: after.request }), callEstimateUsd: money2.holdUsd, endpointScope: endpoint.scope,
      }).catch(() => null);
      stats.madeCalls += 1;
      const charged2 = classifyTregCharge(second);
      const known2 = charged2.known;
      const secondCost = charged2.known ? charged2.usd : money2.holdUsd;
      const r2 = second && second.ok ? buildShapeDigest(second.data, endpoint, { isReplay: deps.isReplay }).reading.rows.length : 0;
      const a2 = attempt({ outcome: second && second.ok && r2 > 0 ? "ok" : second && second.ok ? "empty" : "http_error", httpStatus: second?.httpStatus ?? 0, rows: r2, costUsd: secondCost, durationMs: 0, detail: `second page, to measure the rows one call returns${known2 ? "" : " (the charge is not known: the reserved amount stays counted)"}` });
      await recordAttempt(deps, { endpointId: id, params, limit, attempt: a2, budgetUsd: capUsd }, { tag: held2.tag, holdUsd: money2.holdUsd, day: held2.day });
      a.costUsd += secondCost;
      if (second && second.ok && r2 > 0) pageRows.push(Math.min(r2, SAMPLE_PAGE_ROWS_PER_CALL));
    }
  }
  return { ok: true, attempt: a, rows, digest, body: result.data, pageRows };
}
