import type { RefusalReason, ReserveRequest, ReserveResult, SettleResult, SpendGate, SpendKind } from "./gate";

/**
 * DT-20261213 PR-B2 (PLAN.md §B5, binding fix B1): THE TRIAL GATE. A `SpendGate` over the B1 SQL (20261213110000_trial_caps.sql):
 *  - reserve → `trial_call_reserve_atomic` (the database decides: paying account, admin-created mission or a mid-run top-up → `{trial:false}`, admitted with
 *    no record; caps, slots and the pool are checked under the pool lock; in shadow mode the database admits and records `would_refuse`);
 *  - settle → `trial_call_settle_atomic` (unknown charge = the bound counts; a charge above the bound trips the pool in SQL);
 *  - stop → nothing: the service role holds no trial switch; an overrun trips the pool inside the settle.
 * ENFORCE: an error or a reply slower than the timeout refuses (fail closed, like gate.ts). SHADOW (D-0612 G4): an error admits with no record; the
 * database itself admits every shadow call (a refusal can only come from a database already switched to enforce, and is passed on).
 * The model facts of a request (model, max_tokens, input bytes) are RECORDED only (D-0612 G1): this file never rewrites a body in shadow.
 */

export interface TrialRpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

/** A reservation as a model call site sends it: the request, plus what the trial row records (never used to decide). */
export interface TrialReserveRequest extends ReserveRequest {
  model?: string;
  maxTokens?: number;
  inputBytes?: number;
}

export type TrialPhase = "plan" | "run";
export type TrialMode = "shadow" | "enforce";

/** PLAN.md §B5: a reply slower than 2 s refuses (enforce). Shadow gives up a little earlier, so its «admit with no record» lands inside the caller's own 2 s. */
export const TRIAL_RPC_TIMEOUT_MS = 2000;
export const TRIAL_SHADOW_RPC_TIMEOUT_MS = 1500;
const TRIAL_SETTLE_TIMEOUT_MS = 10_000;
/** trial_limits() default (migration section 3). Used only when the stored value is not a sane integer. */
export const TRIAL_DEFAULT_MAX_OUTPUT_TOKENS = 8192;

/** The trial row's kind: the database knows only model and provider. */
export function trialKindOf(kind: SpendKind): "model" | "provider" {
  return kind === "provider" ? "provider" : "model";
}

/** The admission phase of a claimed mission: a planning claim is `plan`, every other claim (execution, add-on) is `run`. */
export function trialPhaseOf(status: string | null | undefined): TrialPhase {
  return status === "planning" || status === "queued" || status === "needs_input" ? "plan" : "run";
}

/**
 * Binding fix B1: a trial model body in ENFORCE carries `max_tokens = min(body.max_tokens ?? cap, cap)`. Returns the SAME object when nothing changes
 * (so the caller sends the original bytes); a malformed max_tokens is left as it is (modelRequestBound refuses it). Never called in shadow (G1).
 */
export function trialModelBody(raw: unknown, cap: number): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const body = raw as Record<string, unknown>;
  const c = Math.max(1, Math.floor(cap));
  if (body.max_tokens === undefined || body.max_tokens === null) return { ...body, max_tokens: c };
  const asked = Number(body.max_tokens);
  if (!Number.isInteger(asked) || asked < 1 || asked <= c) return raw;
  return { ...body, max_tokens: c };
}

async function within<T>(p: PromiseLike<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try { return await Promise.race([Promise.resolve(p), timeout]); } catch { return null; } finally { if (timer) clearTimeout(timer); }
}

const rpcData = async (client: TrialRpcClient, fn: string, args: Record<string, unknown>, ms: number): Promise<{ ok: true; data: unknown } | { ok: false }> => {
  const r = await within(client.rpc(fn, args), ms);
  return r && !r.error ? { ok: true, data: r.data } : { ok: false };
};

/** The trial SQL's refusal names, mapped onto gate.ts's fixed reasons; the exact name rides in `detail` as `trial:<reason>`. */
function refusalOf(reason: string): RefusalReason {
  if (reason === "bound_invalid" || reason === "kind_invalid" || reason === "mismatch" || reason === "phase_invalid") return "bad_input";
  if (reason === "pool_tripped") return "grant_tripped";
  return "over_ceiling";
}

export interface TrialSpendGateOptions {
  client: TrialRpcClient;
  userId: string;
  missionId: string | null;
  phase: TrialPhase;
  mode: TrialMode;
  timeoutMs?: number;
}

/** reservationId of a call the database did not record (`{trial:false}`, a shadow input refusal, a shadow error): its settle is a local no-op. */
export const TRIAL_UNRECORDED_GRANT = "";

export function createTrialSpendGate(o: TrialSpendGateOptions): SpendGate {
  const shadow = o.mode === "shadow";
  const ms = o.timeoutMs ?? (shadow ? TRIAL_SHADOW_RPC_TIMEOUT_MS : TRIAL_RPC_TIMEOUT_MS);
  /** key → bound of each call the database recorded and this worker has not settled yet. */
  const recorded = new Map<string, number>();
  const unrecorded = (key: string): ReserveResult => ({ ok: true, reservationId: key, grantId: TRIAL_UNRECORDED_GRANT, replay: false });

  return {
    async reserve(req: TrialReserveRequest): Promise<ReserveResult> {
      const r = await rpcData(o.client, "trial_call_reserve_atomic", {
        p_key: req.key, p_user_id: o.userId, p_mission_id: req.missionId ?? o.missionId, p_phase: o.phase, p_kind: trialKindOf(req.kind), p_bound_usd: req.boundUsd,
        p_model: typeof req.model === "string" && req.model ? req.model.slice(0, 200) : null,
        p_max_tokens: Number.isInteger(req.maxTokens) ? req.maxTokens : null,
        p_input_bytes: Number.isInteger(req.inputBytes) ? req.inputBytes : null,
      }, ms);
      if (!r.ok) return shadow ? unrecorded(req.key) : { ok: false, reason: "gate_unavailable", detail: "trial gate: no answer" };
      const d = (r.data ?? {}) as { ok?: unknown; trial?: unknown; id?: unknown; replay?: unknown; reason?: unknown; recorded?: unknown };
      // a refusal comes only from an ENFORCE database (shadow SQL always admits): it is passed on even when this worker read shadow at admit
      if (d.ok !== true) {
        const reason = typeof d.reason === "string" ? d.reason : "refused";
        return { ok: false, reason: refusalOf(reason), detail: `trial:${reason.slice(0, 40)}` };
      }
      if (d.trial === false || d.recorded === false || typeof d.id !== "string") return unrecorded(req.key);
      recorded.set(d.id, req.boundUsd);
      return { ok: true, reservationId: d.id, grantId: "trial", replay: d.replay === true };
    },
    async settle(id: string, actualUsd: number | null): Promise<SettleResult> {
      const bound = recorded.get(id);
      if (bound === undefined) return { ok: true, state: "settled", countedUsd: 0, overrunUsd: 0, replay: true };
      const r = await rpcData(o.client, "trial_call_settle_atomic", { p_key: id, p_actual: actualUsd }, TRIAL_SETTLE_TIMEOUT_MS);
      if (!r.ok) return { ok: false, reason: "gate_unavailable" };
      const d = (r.data ?? {}) as { ok?: unknown; replay?: unknown };
      if (d.ok !== true) return { ok: false, reason: "unknown_reservation" };
      recorded.delete(id);
      const counted = actualUsd === null ? bound : Math.min(actualUsd, bound);
      const overrun = actualUsd === null ? 0 : Math.max(0, actualUsd - bound);
      return { ok: true, state: "settled", countedUsd: Number(counted.toFixed(9)), overrunUsd: Number(overrun.toFixed(9)), replay: d.replay === true };
    },
    stop: async () => undefined,
  };
}

/**
 * PLAN.md §B5 `chainGates(a, b)`: both reserve, `a` first; when `b` refuses (or fails), `a` settles 0 and the refusal is `b`'s. Settle settles both.
 * Used for a trial mission while the env gate (DIGER_SPEND_GATE) is also on: a = the env gate, b = the trial gate.
 */
export function chainGates(a: SpendGate, b: SpendGate): SpendGate {
  const pairs = new Map<string, { a: string; b: string }>();
  return {
    async reserve(req: ReserveRequest): Promise<ReserveResult> {
      const ra = await a.reserve(req);
      if (!ra.ok) return ra;
      let rb: ReserveResult;
      try { rb = await b.reserve(req); } catch (e) { rb = { ok: false, reason: "gate_unavailable", detail: String((e as Error)?.message ?? e).slice(0, 120) }; }
      if (!rb.ok) {
        await a.settle(ra.reservationId, 0).catch(() => null);
        return rb;
      }
      pairs.set(req.key, { a: ra.reservationId, b: rb.reservationId });
      return { ok: true, reservationId: req.key, grantId: ra.grantId, replay: ra.replay && rb.replay };
    },
    async settle(id: string, actualUsd: number | null): Promise<SettleResult> {
      const p = pairs.get(id);
      if (!p) return { ok: false, reason: "unknown_reservation" };
      const [sa, sb] = await Promise.all([
        a.settle(p.a, actualUsd).catch((): SettleResult => ({ ok: false, reason: "gate_unavailable" })),
        b.settle(p.b, actualUsd).catch((): SettleResult => ({ ok: false, reason: "gate_unavailable" })),
      ]);
      if (!sa.ok) return sa;
      if (!sb.ok) return sb;
      pairs.delete(id);
      return { ok: true, state: sa.state, countedUsd: Math.max(sa.countedUsd, sb.countedUsd), overrunUsd: Math.max(sa.overrunUsd, sb.overrunUsd), replay: sa.replay && sb.replay };
    },
    async stop(reason: string) {
      await Promise.all([a.stop(reason).catch(() => undefined), b.stop(reason).catch(() => undefined)]);
    },
  };
}

/**
 * An env gate in OBSERVE that rides in an ENFORCE chain (a trial mission in enforce while DIGER_SPEND_GATE=observe): its refusal must not stop the call
 * (observe is measurement only). A refusal is noted and admitted with no reservation; its settle is a no-op.
 */
export function observeOnly(g: SpendGate, onRefusal: (reason: RefusalReason, detail?: string) => void): SpendGate {
  const observed = new Set<string>();
  return {
    async reserve(req) {
      let r: ReserveResult;
      try { r = await g.reserve(req); } catch (e) { r = { ok: false, reason: "gate_unavailable", detail: String((e as Error)?.message ?? e).slice(0, 120) }; }
      if (r.ok) return r;
      try { onRefusal(r.reason, r.detail); } catch { /* never decides */ }
      const id = `observed:${req.key}`;
      observed.add(id);
      return { ok: true, reservationId: id, grantId: TRIAL_UNRECORDED_GRANT, replay: false };
    },
    async settle(id, actualUsd) {
      if (observed.delete(id)) return { ok: true, state: "settled", countedUsd: 0, overrunUsd: 0, replay: true };
      return g.settle(id, actualUsd);
    },
    stop: (reason) => g.stop(reason),
  };
}

/** What the worker's admit learned about a mission's trial standing. */
export type TrialStanding = { trial: false } | { trial: true; mode: TrialMode; maxOutputTokens: number } | { trial: "blocked"; why: string };

/**
 * PLAN.md §B5 admit: only an ADMIN-created mission is exempt, i.e. `created_by` set AND different from `user_id` (CR-G2-B1 D-1, the same rule as the
 * B1 SQL: a NULL `created_by`, e.g. an add-on row, is checked like the customer's own mission). `trial_account(user_id)`, then `trial_limits()` for the
 * mode and the output cap. An rpc error or a reply slower than the timeout → `blocked` (fail closed: every paid call of the mission is refused).
 */
export async function readTrialStanding(client: TrialRpcClient, mission: { user_id: string; created_by?: string | null }, timeoutMs = TRIAL_RPC_TIMEOUT_MS): Promise<TrialStanding> {
  if (mission.created_by !== undefined && mission.created_by !== null && mission.created_by !== mission.user_id) return { trial: false };
  const deadline = Date.now() + timeoutMs;
  const acc = await rpcData(client, "trial_account", { p_uid: mission.user_id }, timeoutMs);
  if (!acc.ok || typeof acc.data !== "boolean") return { trial: "blocked", why: "trial_account: no answer" };
  if (acc.data === false) return { trial: false };
  const lim = await rpcData(client, "trial_limits", {}, Math.max(1, deadline - Date.now()));
  if (!lim.ok || !lim.data || typeof lim.data !== "object") return { trial: "blocked", why: "trial_limits: no answer" };
  const l = lim.data as { mode?: unknown; maxOutputTokens?: unknown };
  const cap = Number(l.maxOutputTokens);
  // the same test as the SQL (`mode = 'enforce'`): anything else is shadow there too
  return { trial: true, mode: l.mode === "enforce" ? "enforce" : "shadow", maxOutputTokens: Number.isInteger(cap) && cap >= 256 && cap <= 128_000 ? cap : TRIAL_DEFAULT_MAX_OUTPUT_TOKENS };
}
