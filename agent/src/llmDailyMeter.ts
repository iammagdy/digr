import { llmDailyCapState } from "../../src/functions/shared/rateLimits";
import { CACHE_WRITE_1H_MULTIPLIER, MODEL_BOUND_PRICES, TEMPLATE_TOKEN_ALLOWANCE, modelRequestBound, type ModelBoundPrice } from "../../src/lib/server/spendGate/modelBound";
import { chatModelName, chatRequestBodies, type ChatModelCall } from "../../src/lib/agentMission/chatModel";
import { llmCostFromUsage, MODEL_PRICES, type TokenUsage } from "./llmCost";
import { jsonRequestBodies, reviewRequestBodies, type ReviewCall } from "./review";
import type { PlannerModel } from "./llmPlanner/planner";
import type { ModelDriver, RunInput, RunOutput } from "./driver";
import type { AgentStore } from "./types";
import { RAW_STORE, rawStoreOf } from "./rawStore";

/**
 * DT-20261206-unified-llm-cap (D-0492, PLAN v3.1 + HoCR v3 r2 fixes): THE WORKER'S SIDE OF THE ONE DAILY MODEL CAP.
 *
 * 1. RECORDING (every phase, best effort): each model call of the worker leaves a row in `llm_usage` (the counter the chat's cap already reads), stamped with
 *    the moment the call ENDED, so spend at 23:59:59 counts for that day. An SDK run's spend is written per UTC-day bucket (at 2 cents, at a day change and
 *    at the run's end); the run's total is never below the SDK's own final figure. A failed insert is kept and counted here, and retried.
 * 2. ADMISSION (planning only): before each planning model call, the day's spend is read FRESH (strict: a read error refuses) and this process adds what the
 *    database cannot show yet: rows confirmed during the read, spend whose row is pending or failed, and the FULL envelope of every unit still running
 *    (a direct call's bound; an SDK run's whole budget plus one turn). The call goes only if that plus its own bound stays under the cap.
 * 3. A REFUSAL is made durable FIRST (a create-once marker in the mission's own files), then the planning ends honestly; the planning store fence turns every
 *    card, question or requeue write of that run into the honest end, and every later start of the mission honours the marker.
 *
 * What it does NOT guarantee (PLAN §3, our cost, never customer money): a crash can lose or double the records of the units that were running; another
 * process cannot see what this one has not written yet.
 */

/** The marker of a planning refused by the daily model cap (mission files; create-once). */
export const LLM_CAP_REFUSAL_FILE = "llm_cap_refusal.json";
/** An SDK bucket is written once it holds this much (USD). */
export const SDK_BUCKET_ROW_MIN_USD = 0.02;
/** The input and output ceilings of ONE Agent SDK request, for the turn that may run past `maxBudgetUsd` (the SDK checks its budget after a turn). */
export const SDK_INPUT_TOKEN_BOUND = 1_000_000;
export const SDK_MAX_OUTPUT_TOKENS = 128_000;
/**
 * HoCR #787 G2 r1 P0 2: a usage row is submitted at most this many times (the first try and ONE retry), whatever the outcome of each (a lost
 * acknowledgement may hide a committed row). After that it leaves the retry queue but its amount stays here as unresolved spend that admission counts,
 * so this process never under-counts. Best-effort bound: at most one duplicate row per call.
 */
export const LLM_USAGE_INSERT_ATTEMPTS = 2;
/** Failures that happen before anything is sent: nothing can have been billed. */
const PRE_SEND_FAILURES = new Set(["disabled", "no_key", "disabled_in_tests", "llm_daily_cap"]);

export type MeterPhase = "planning" | "execution";

/** The refusal state of ONE claimed run, shared by runPlanning and the outer recovery (runMissionSafely -> recoverFromError). */
export interface LlmCapRun { refused: boolean }

/** An admission that found the run already refused (the latch): denied without a read and without a second marker write. */
const LATCHED = Symbol("llm_cap_latched");

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const round6 = (usd: number): number => Number(Math.max(0, usd).toFixed(6));

// ---------------------------------------------------------------- per-process state (one worker process = one copy)
/** `row` null with `failed` true: the row left the retry queue (LLM_USAGE_INSERT_ATTEMPTS used); its amount is still counted for its day. */
type PendingRow = { usd: number; day: string; failed: boolean; row: Record<string, unknown> | null; tries: number };
const inFlight = new Map<number, number>();
const pending = new Map<string, PendingRow>();
let confirmedLog: Array<{ seq: number; usd: number; day: string }> = [];
let seq = 0;
let nextToken = 0;
let nextKey = 0;
let admitChain: Promise<unknown> = Promise.resolve();

/** Test-only: forget this process's meter state. */
export function resetLlmMeterStateForTesting(): void {
  inFlight.clear();
  pending.clear();
  confirmedLog = [];
  seq = 0;
  nextToken = 0;
  nextKey = 0;
  admitChain = Promise.resolve();
}

/** Test-only: what this process holds that the database may not show (in-flight envelopes, pending and failed rows). */
export function llmMeterStateForTesting(): { inFlightUsd: number; pendingUsd: number; failedUsd: number; confirmedLog: number; retryQueue: number } {
  let pendingUsd = 0;
  let failedUsd = 0;
  let retryQueue = 0;
  for (const p of pending.values()) { if (p.failed) { failedUsd += p.usd; if (p.row) retryQueue += 1; } else pendingUsd += p.usd; }
  let inFlightUsd = 0;
  for (const v of inFlight.values()) inFlightUsd += v;
  return { inFlightUsd, pendingUsd, failedUsd, confirmedLog: confirmedLog.length, retryQueue };
}

function addInFlight(usd: number): number {
  const token = ++nextToken;
  inFlight.set(token, Math.max(0, Number.isFinite(usd) ? usd : 0));
  return token;
}

// ---------------------------------------------------------------- bounds
function priceOf(model: string): ModelBoundPrice {
  const known = MODEL_BOUND_PRICES[model];
  if (known) return known;
  // an unknown model is priced at the dearest entry of the table (never under)
  let worst: ModelBoundPrice | null = null;
  for (const p of Object.values(MODEL_BOUND_PRICES)) {
    const rate = (x: ModelBoundPrice) => Math.max(x.inputPerMillion, x.longInputPerMillion ?? 0) + Math.max(x.outputPerMillion, x.longOutputPerMillion ?? 0);
    if (!worst || rate(p) > rate(worst)) worst = p;
  }
  return worst!;
}

/** ONE Agent SDK request at its ceilings: the turn that may pass the run's `maxBudgetUsd`. */
export function sdkTurnBoundUsd(model: string): number {
  const p = priceOf(model);
  const inputTokens = SDK_INPUT_TOKEN_BOUND + TEMPLATE_TOKEN_ALLOWANCE;
  const long = p.longContextAbove !== null && inputTokens > p.longContextAbove;
  const inRate = long ? (p.longInputPerMillion ?? p.inputPerMillion) : p.inputPerMillion;
  const outRate = long ? (p.longOutputPerMillion ?? p.outputPerMillion) : p.outputPerMillion;
  return (inputTokens * inRate * CACHE_WRITE_1H_MULTIPLIER + SDK_MAX_OUTPUT_TOKENS * outRate) / 1_000_000;
}

/** The whole envelope of one SDK run: its model budget plus the one turn that may run past it. */
export function sdkRunEnvelopeUsd(input: Pick<RunInput, "model" | "maxBudgetUsd">): number {
  return Math.max(0, Number(input.maxBudgetUsd) || 0) + sdkTurnBoundUsd(input.model);
}

/** The sum of the bounds of every request a call may send (each retry is a request). Null: no safe bound. The wire `max_tokens` is never clamped. */
export function bodiesBoundUsd(bodies: Array<Record<string, unknown>>): number | null {
  let total = 0;
  for (const body of bodies) {
    const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
    const b = modelRequestBound(body, bytes, { maxOutputTokens: Number(body.max_tokens) || undefined });
    if (!b.ok) return null;
    total += b.usd;
  }
  return total;
}

// ---------------------------------------------------------------- the meter of one run
export interface LlmDailyMeter {
  readonly phase: MeterPhase;
  readonly run: LlmCapRun;
  /** Planning only: may a unit of at most `boundUsd` start now? Returns its in-flight token, or null (refused: the refusal is recorded). */
  admit(boundUsd: number): Promise<number | null>;
  /** Planning only: may new work start at all (a zero-bound admission that holds nothing)? A refusal is recorded like any other. */
  allows(): Promise<boolean>;
  /** The refusal: the run flag, then the durable marker (create-once, one retry). Never throws. */
  markRefused(): Promise<void>;
  /** A unit ended: its envelope leaves `inFlight` and its spend enters `pending` in ONE synchronous step, then its row is written. */
  end(token: number | null, costUsd: number, info: { model: string; tokensIn?: number; tokensOut?: number; latencyMs?: number; endedAt?: number }): Promise<void>;
  /** An SDK run: the observed deltas, bucketed per UTC day. */
  sdk(token: number | null, model: string): SdkMeter;
}

export interface SdkMeter {
  observe(cumulativeUsd: number, at?: number): Promise<void>;
  finish(finalUsd: number | null, at?: number): Promise<void>;
}

export interface MeterContext {
  client: any;
  store: AgentStore;
  missionId: string;
  userId: string;
  phase: MeterPhase;
  run: LlmCapRun;
  log?: (line: string) => void;
  now?: () => number;
}

async function writeRow(client: any, key: string, log?: (line: string) => void): Promise<void> {
  const p = pending.get(key);
  if (!p || !p.row) return;
  // every submission counts, whatever its outcome (HoCR #787 P0 2)
  p.tries += 1;
  let ok = false;
  try {
    const res = await client.from("llm_usage").insert(p.row);
    ok = !res?.error;
  } catch { ok = false; }
  const still = pending.get(key);
  if (!still) return;
  if (ok) {
    // ACK: out of pending and into the confirmed log in ONE synchronous step (a read running now counts it there)
    pending.delete(key);
    confirmedLog.push({ seq: ++seq, usd: still.usd, day: still.day });
  } else {
    still.failed = true;
    log?.(`llm_usage_not_recorded ${String(p.row.reason ?? "")} usd=${still.usd.toFixed(6)}`);
    // no more submissions after the last allowed one: out of the retry queue, still counted here (unresolved)
    if (still.tries >= LLM_USAGE_INSERT_ATTEMPTS) still.row = null;
  }
}

/** Every failed row of this process that still has a try left is tried once more (before each new row). */
async function retryFailed(client: any, log?: (line: string) => void): Promise<void> {
  for (const [key, p] of [...pending.entries()]) if (p.failed && p.row) { p.failed = false; await writeRow(client, key, log); }
}

export function createLlmDailyMeter(ctx: MeterContext): LlmDailyMeter {
  const now = ctx.now ?? (() => Date.now());
  const reason = ctx.phase === "planning" ? "mission_planning" : "mission_execution";
  const rowOf = (usd: number, at: number, info: { model: string; tokensIn?: number; tokensOut?: number; latencyMs?: number }) => ({
    user_id: ctx.userId, model: info.model || "unknown", tokens_in: Math.max(0, Math.round(info.tokensIn ?? 0)), tokens_out: Math.max(0, Math.round(info.tokensOut ?? 0)),
    latency_ms: Math.max(0, Math.round(info.latencyMs ?? 0)), reason, cost_usd: round6(usd), created_at: new Date(at).toISOString(),
  });
  const pushPending = (usd: number, at: number, info: { model: string; tokensIn?: number; tokensOut?: number; latencyMs?: number }): string | null => {
    if (!(usd > 0)) return null;
    const key = `k${++nextKey}`;
    pending.set(key, { usd, day: utcDay(at), failed: false, row: rowOf(usd, at, info), tries: 0 });
    return key;
  };
  const flush = async (key: string | null) => {
    if (!key) return;
    await retryFailed(ctx.client, ctx.log);
    await writeRow(ctx.client, key, ctx.log);
  };

  const meter: LlmDailyMeter = {
    phase: ctx.phase,
    run: ctx.run,
    admit(boundUsd: number) {
      // THE LATCH (HoCR #787 G2 r1 P0 1): once this run was refused, every later admission of it is denied, whatever its size and whatever a later read says
      if (ctx.run.refused) return Promise.resolve(null);
      const step = admitChain.then(async (): Promise<number | null | typeof LATCHED> => {
        if (ctx.run.refused) return LATCHED;
        // everything confirmed before this read starts is visible to it; what is confirmed DURING it is added back below
        confirmedLog = [];
        const seq0 = seq;
        let state: Awaited<ReturnType<typeof llmDailyCapState>>;
        try {
          state = await llmDailyCapState(ctx.client, { strict: true });
        } catch {
          return null;
        }
        const today = utcDay(now());
        // unresolved rows of a past day no longer count anywhere: forgotten
        for (const [k, p] of pending) if (p.failed && !p.row && p.day < today) pending.delete(k);
        let committed = state.totalUsd;
        for (const c of confirmedLog) if (c.seq > seq0 && c.day === today) committed += c.usd;
        for (const p of pending.values()) if (p.day === today) committed += p.usd;
        for (const v of inFlight.values()) committed += v;
        const bound = Math.max(0, Number.isFinite(boundUsd) ? boundUsd : Number.POSITIVE_INFINITY);
        if (!(committed + bound < state.capUsd)) return null;
        return addInFlight(bound);
      });
      admitChain = step.catch(() => undefined);
      return step.then(async (token) => {
        if (token === LATCHED) return null;
        if (token === null) await meter.markRefused();
        return token;
      });
    },
    async allows() {
      const token = await meter.admit(0);
      if (token === null) return false;
      inFlight.delete(token);
      return true;
    },
    async markRefused() {
      ctx.run.refused = true;
      const body = JSON.stringify({ at: new Date(now()).toISOString(), day: utcDay(now()) });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await ctx.store.putNewStrict(ctx.missionId, LLM_CAP_REFUSAL_FILE, body, "application/json");
          return;
        } catch { /* one more try below */ }
      }
      ctx.log?.(`llm_cap_marker_not_saved ${ctx.missionId}`);
    },
    async end(token, costUsd, info) {
      const at = info.endedAt ?? now();
      // ONE synchronous step: the envelope leaves, the spend is pending (an admission never sees neither)
      if (token !== null) inFlight.delete(token);
      const key = pushPending(costUsd, at, info);
      await flush(key);
    },
    sdk(token, model) {
      let lastCum = 0;
      let bucket: { key: string; day: string; usd: number; at: number } | null = null;
      const toBucket = (delta: number, at: number): string | null => {
        // returns the key of a bucket that must be written now (a day change or a full bucket)
        let due: string | null = null;
        const day = utcDay(at);
        if (bucket && bucket.day !== day) { due = bucket.key; bucket = null; }
        if (!bucket) {
          const key = `k${++nextKey}`;
          bucket = { key, day, usd: 0, at };
          pending.set(key, { usd: 0, day, failed: false, row: null, tries: 0 });
        }
        bucket.usd += delta;
        bucket.at = at;
        const p = pending.get(bucket.key)!;
        p.usd = bucket.usd;
        p.row = rowOf(bucket.usd, at, { model });
        return due;
      };
      const closeBucket = (): string | null => {
        if (!bucket) return null;
        const key = bucket.key;
        bucket = null;
        const p = pending.get(key);
        if (p && !(p.usd > 0)) { pending.delete(key); return null; }
        return key;
      };
      const writeDue = async (keys: Array<string | null>) => { for (const k of keys) await flush(k); };
      return {
        async observe(cumulativeUsd, at = now()) {
          const cum = Number(cumulativeUsd);
          if (!Number.isFinite(cum) || cum <= lastCum) return;
          const delta = cum - lastCum;
          lastCum = cum;
          const dayDue = toBucket(delta, at);
          const fullDue = bucket && bucket.usd >= SDK_BUCKET_ROW_MIN_USD ? closeBucket() : null;
          await writeDue([dayDue, fullDue]);
        },
        async finish(finalUsd, at = now()) {
          const final = Number(finalUsd);
          const total = Math.max(lastCum, Number.isFinite(final) ? final : 0);
          let dayDue: string | null = null;
          if (total > lastCum) { dayDue = toBucket(total - lastCum, at); lastCum = total; }
          const last = closeBucket();
          // the run's envelope leaves only now: every cent it spent is already pending (synchronous above)
          if (token !== null) inFlight.delete(token);
          await writeDue([dayDue, last]);
        },
      };
    },
  };
  return meter;
}

// ---------------------------------------------------------------- the wrappers
type Deps = {
  store: AgentStore;
  plannerModel?: PlannerModel;
  auditModel?: PlannerModel;
  reviewCall?: ReviewCall;
  driver: ModelDriver;
  chatModel?: ChatModelCall;
};

const REFUSED_RUN: RunOutput = { llmCostUsd: 0, turns: 0, stop: "error", error: "llm_daily_cap" };

/** A unit's in-flight token: admitted in planning (null = refused), simply counted in execution (never refused). A bound that cannot be computed refuses in planning. */
async function startUnit(meter: LlmDailyMeter, bound: number | null): Promise<{ token: number | null; refused: boolean; bound: number }> {
  if (meter.phase === "planning") {
    // the latch: a refused run sends nothing more (no second marker write either)
    if (meter.run.refused) return { token: null, refused: true, bound: 0 };
    if (bound === null) { await meter.markRefused(); return { token: null, refused: true, bound: 0 }; }
    const token = await meter.admit(bound);
    return token === null ? { token: null, refused: true, bound } : { token, refused: false, bound };
  }
  return { token: addInFlight(bound ?? 0), refused: false, bound: bound ?? 0 };
}

function meteredPlanner(meter: LlmDailyMeter, model: string, inner: PlannerModel): PlannerModel {
  return async (call) => {
    const bound = bodiesBoundUsd(jsonRequestBodies({ model, ...call }));
    const unit = await startUnit(meter, bound);
    if (unit.refused) return null;
    const started = Date.now();
    let got: Awaited<ReturnType<PlannerModel>> = null;
    try {
      got = await inner(call);
    } finally {
      // no answer after a request may have gone out: its bound is recorded (never under)
      const cost = got ? Number(got.costUsd) || 0 : unit.bound;
      await meter.end(unit.token, cost, { model, latencyMs: Date.now() - started });
    }
    return got;
  };
}

function meteredReview(meter: LlmDailyMeter, inner: ReviewCall): ReviewCall {
  return async (input) => {
    const bound = bodiesBoundUsd(reviewRequestBodies(input));
    const unit = await startUnit(meter, bound);
    if (unit.refused) return null;
    const started = Date.now();
    let got: Awaited<ReturnType<ReviewCall>> = null;
    try {
      got = await inner(input);
    } finally {
      const priced = got && MODEL_PRICES[input.model] !== undefined;
      const cost = got ? (priced ? llmCostFromUsage(input.model, got.usage) : unit.bound) : unit.bound;
      await meter.end(unit.token, cost, { model: input.model, tokensIn: got?.usage?.input_tokens, tokensOut: got?.usage?.output_tokens, latencyMs: Date.now() - started });
    }
    return got;
  };
}

function meteredChat(meter: LlmDailyMeter, inner: ChatModelCall): ChatModelCall {
  return async (input) => {
    const model = chatModelName();
    const bound = bodiesBoundUsd(chatRequestBodies(input, model));
    const unit = await startUnit(meter, bound);
    if (unit.refused) return { ok: false, failure: "llm_daily_cap" };
    const started = Date.now();
    let got: Awaited<ReturnType<ChatModelCall>> | null = null;
    try {
      got = await inner(input);
    } finally {
      let cost = unit.bound;
      let usage: TokenUsage | null = null;
      if (got && got.ok && got.usage) {
        usage = { input_tokens: got.usage.inputTokens, output_tokens: got.usage.outputTokens };
        cost = MODEL_PRICES[model] !== undefined ? llmCostFromUsage(model, usage) : unit.bound;
      } else if (got && !got.ok && PRE_SEND_FAILURES.has(got.failure)) {
        cost = 0;
      }
      await meter.end(unit.token, cost, { model, tokensIn: usage?.input_tokens, tokensOut: usage?.output_tokens, latencyMs: Date.now() - started });
    }
    return got!;
  };
}

function meteredDriver(meter: LlmDailyMeter, inner: ModelDriver): ModelDriver {
  return {
    async run(input: RunInput): Promise<RunOutput> {
      // the WHOLE envelope of the run is held in flight until it ends (HoCR v3 r2 P0 1): its budget plus the turn that may pass it
      const unit = await startUnit(meter, sdkRunEnvelopeUsd(input));
      if (unit.refused) return { ...REFUSED_RUN };
      const sdk = meter.sdk(unit.token, input.model);
      let out: RunOutput | null = null;
      try {
        out = await inner.run({
          ...input,
          onUsage: async (progress) => {
            try { await sdk.observe(progress.costUsd); } catch { /* recording never stops a run */ }
            await input.onUsage?.(progress);
          },
        });
        return out;
      } finally {
        await sdk.finish(out ? out.llmCostUsd : null).catch(() => undefined);
      }
    },
  };
}

/** The planning store fence: once this run was refused, a card, a question or a requeue becomes the honest end (PLAN §2.4). */
function fencedStore(store: AgentStore, run: LlmCapRun, capEnd: { summaryAr: string; afterFirst: () => Promise<void> }): AgentStore {
  let converted = false;
  const PUBLISHING = new Set(["plan_ready", "needs_input", "queued"]);
  return new Proxy(store, {
    get(target, prop) {
      if (prop === RAW_STORE) return rawStoreOf(target);
      if (prop === "updateMission") {
        return async (id: string, patch: Record<string, unknown>) => {
          if (run.refused && typeof patch?.status === "string" && PUBLISHING.has(patch.status)) {
            const end = {
              ...(patch.planning_llm_usd !== undefined ? { planning_llm_usd: patch.planning_llm_usd } : {}),
              worker_id: null, lease_until: null, status: "unserved", plan: null, question_ar: null, summary_ar: capEnd.summaryAr,
            };
            await target.updateMission(id, end as never);
            if (!converted) { converted = true; await capEnd.afterFirst(); }
            return;
          }
          return target.updateMission(id, patch as never);
        };
      }
      if (prop === "addEvent") {
        return async (id: string, event: { kind?: string }) => {
          if (run.refused && (event?.kind === "plan" || event?.kind === "question")) return;
          return target.addEvent(id, event as never);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as AgentStore;
}

/**
 * The deps of one run with every worker model call metered: the planner's structured calls, the card audit, the small review calls, the SDK runs and the
 * conversation model `decideTurn` uses (W1–W5). In planning the store is fenced too. `plannerModelName` is the model the planner transport sends.
 */
export function withLlmDailyMeter<D extends Deps>(deps: D, meter: LlmDailyMeter, opts: { plannerModelName: string; defaultChatModel: () => ChatModelCall; capEnd?: { summaryAr: string; afterFirst: () => Promise<void> } }): D {
  const out: D = {
    ...deps,
    driver: meteredDriver(meter, deps.driver),
    chatModel: meteredChat(meter, deps.chatModel ?? opts.defaultChatModel()),
    ...(deps.plannerModel ? { plannerModel: meteredPlanner(meter, opts.plannerModelName, deps.plannerModel) } : {}),
    ...(deps.auditModel ? { auditModel: meteredPlanner(meter, opts.plannerModelName, deps.auditModel) } : {}),
    ...(deps.reviewCall ? { reviewCall: meteredReview(meter, deps.reviewCall) } : {}),
  };
  if (meter.phase === "planning" && opts.capEnd) out.store = fencedStore(deps.store, meter.run, opts.capEnd);
  return out;
}

/** The factory the worker injects (main.ts): one meter per run and phase. */
export type LlmDailyMeterFactory = (m: { missionId: string; userId: string; phase: MeterPhase; store: AgentStore; run: LlmCapRun }) => LlmDailyMeter;
export function createLlmDailyMeterFactory(client: any, opts: { log?: (line: string) => void; now?: () => number } = {}): LlmDailyMeterFactory {
  return (m) => createLlmDailyMeter({ client, store: m.store, missionId: m.missionId, userId: m.userId, phase: m.phase, run: m.run, ...(opts.log ? { log: opts.log } : {}), ...(opts.now ? { now: opts.now } : {}) });
}
