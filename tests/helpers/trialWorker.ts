import { vi } from "vitest";
import { createMemoryStore, newMission, type MemoryStore } from "../../agent/src/memoryStore";
import { runMissionSafely, type RunnerDeps } from "../../agent/src/runMission";
import type { ModelDriver, RunInput } from "../../agent/src/driver";
import { UNDERSTAND_TOOL } from "../../agent/src/llmPlanner/prompts";
import { AUDIT_TOOL } from "../../agent/src/cardAudit";
import { anthropicJsonCall } from "../../agent/src/review";
import { createWorkerSpendGate, type WorkerSpendGate } from "../../agent/src/spendGateWiring";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../../src/lib/agentMission/capabilities";
import { callClaudeChatWith, type ChatModelCall } from "../../src/lib/agentMission/chatModel";
import type { FetchFn } from "../../src/lib/server/multiProvider/adapterTypes";
import type { TrialRpcClient } from "../../src/lib/server/spendGate/trialGate";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./agentHarness";
import { fakeMoneyClient } from "./agentMoney";

/**
 * DT-20261213 PR-B3: ONE claimed planning run of the worker, offline, with the trial wiring of main.ts (the gate's trial scope + deps.trial). The
 * database is a fake of the B1 SQL's replies (tests/sql/trial-gate.local-pg.test.ts proves the SQL); the model API and TREG are fakes; every paid
 * step is written to ONE ordered log, so a test reads «reserve → send → settle» for each call.
 */
export const TRIAL_WORDS = "اجمع لي ٢٠ خبر عن قطاع العقارات في مصر خلال آخر أسبوعين";
export const PLANNER_MODEL_NAME = "claude-sonnet-5-5";
const catalog = loadTregCatalog();
const newsStep = { key: "news", title_ar: "الأخبار", platform: "companies", capability: "companies.news", parent: null, deliver: true, count: { total: 20, per_parent: null, all: false }, search_terms: ["العقارات"], source: null, topic: "العقارات في مصر", period: { from: "2026-11-20", to: "2026-12-05" }, country: "EG", language: null };
const understood = { decision: "plan", understanding_ar: "جمع ٢٠ خبرًا حديثًا عن قطاع العقارات في مصر.", accepts_available: false, missing: [], steps: [newsStep], company_count: null, people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [] } };
const rows = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, title: `خبر ${i}`, url: `https://example.test/${i}`, publisher: "ناشر", published_date: "2026-12-01" }));

type Reply = { data: unknown; error: { message?: string } | null };
export interface TrialDbOptions {
  /** trial_account's answer (a paying account: false; "error": the rpc fails). */
  account?: boolean | "error";
  mode?: "enforce" | "shadow";
  /** trial_admit_atomic(plan)'s answer; "error": the rpc fails. Default ok. */
  admit?: Record<string, unknown> | "error";
  /** trial_call_reserve_atomic: refuse every call from the n-th on (1-based) with this reason (enforce). */
  refuseFrom?: { n: number; reason: string };
  /** trial_publish_plan_atomic's answer when it does not write (e.g. {ok:false, trial:true, reason:'plans'}). Default: writes the patch, ok. */
  publish?: Record<string, unknown> | "error";
  /** CR-G2-B3 P0-1: every provider row's title and publisher carry this text (e.g. a lone surrogate and a NUL, as provider text can). */
  rowText?: string;
}

/** The real trial_publish_plan_atomic takes p_patch as jsonb: a lone surrogate («invalid input syntax for type json») or a NUL («unsupported Unicode escape sequence») makes it raise. */
function illFormedJson(v: unknown): boolean {
  if (typeof v === "string") return !v.isWellFormed() || v.includes("\u0000");
  if (Array.isArray(v)) return v.some(illFormedJson);
  if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => illFormedJson(k) || illFormedJson(x));
  return false;
}

export function trialWorld(o: TrialDbOptions = {}) {
  const log: string[] = [];
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const store = createMemoryStore();
  let reserves = 0;
  const ok = (data: unknown): Promise<Reply> => Promise.resolve({ data, error: null });
  const err = (): Promise<Reply> => Promise.resolve({ data: null, error: { message: "rpc failed" } });
  const open = new Set<string>();
  const trialClient: TrialRpcClient = {
    rpc(fn, args) {
      rpcs.push({ fn, args });
      if (fn === "trial_account") return o.account === "error" ? err() : ok(o.account ?? true);
      if (fn === "trial_limits") return ok({ mode: o.mode ?? "enforce", maxOutputTokens: 8192 });
      if (fn === "trial_admit_atomic") { log.push(`admit:${String(args.p_phase)}`); return o.admit === "error" ? err() : ok(o.admit ?? { ok: true, trial: true, owned: true }); }
      if (fn === "trial_call_reserve_atomic") {
        reserves += 1;
        const key = String(args.p_key);
        if (o.refuseFrom && reserves >= o.refuseFrom.n) { log.push(`refused:${String(args.p_kind)}`); return ok({ ok: false, trial: true, reason: o.refuseFrom.reason }); }
        open.add(key);
        log.push(`reserve:${String(args.p_kind)}|${key}|${Number(args.p_bound_usd)}`);
        return ok({ ok: true, trial: true, id: key });
      }
      if (fn === "trial_call_settle_atomic") {
        const key = String(args.p_key);
        log.push(`settle:${key}`);
        if (!open.has(key)) return ok({ ok: false });
        open.delete(key);
        return ok({ ok: true });
      }
      if (fn === "trial_publish_plan_atomic") {
        log.push("publish");
        if (o.publish === "error") return err();
        if (o.publish) return ok(o.publish);
        const patch = args.p_patch as Record<string, unknown>;
        if (illFormedJson(patch)) { log.push("publish_rejected"); return Promise.resolve({ data: null, error: { message: "invalid input syntax for type json" } }); }
        const id = String(args.p_mission_id);
        const m = store.missions.get(id)!;
        store.missions.set(id, { ...m, ...patch } as never);
        return ok({ ok: true, trial: true });
      }
      if (fn === "trial_settle_atomic") { log.push("trial_settle"); return ok({ ok: true }); }
      return err();
    },
  };
  return { log, rpcs, store, trialClient, of: (fn: string) => rpcs.filter((r) => r.fn === fn), openCalls: () => [...open] };
}

/** The fake model API: answers the planner's structured calls (by the tool the planner asked for) and the chat; logs every request it receives. */
export function fakeModelApi(log: string[]) {
  const answers: Record<string, unknown[]> = {
    [UNDERSTAND_TOOL]: [JSON.parse(JSON.stringify(understood))],
    tool_choice: [{ options: [{ endpoint_id: "akta.companies.news", params_json: JSON.stringify({ industry: "real estate", countries: "EG", start_date: "2026-11-20", end_date: "2026-12-05", limit: 20 }) }] }],
    field_map: [{ fields: { id: ["id"], title: ["title"], link: ["url"], source: ["publisher"], posted_at: ["published_date"] }, extra: [] }],
  };
  let tool = "";
  const bodies: string[] = [];
  const inner: FetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
    const body = String(init?.body ?? "");
    bodies.push(body);
    log.push(`send:model:${tool || "chat"}`);
    const answer = tool === AUDIT_TOOL ? { conditions: [], claim_lines: [] } : tool ? (answers[tool] ?? []).shift() : null;
    const text = tool ? JSON.stringify(answer ?? null) : "تمام";
    return new Response(JSON.stringify({ id: "m", type: "message", content: [{ type: "text", text }], usage: { input_tokens: 300, output_tokens: 40 }, stop_reason: "end_turn" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as FetchFn;
  /** The planner model of main.ts (anthropicJsonCall) on a given fetch; the fake answers by the tool it is asked. */
  const planner = (fetchFn: FetchFn) => {
    const call = anthropicJsonCall("test-key", PLANNER_MODEL_NAME, { fetchFn: fetchFn as never });
    return (async (input: { tool: { name: string } }) => { tool = input.tool.name; try { return await call(input as never); } finally { tool = ""; } }) as unknown as NonNullable<RunnerDeps["plannerModel"]>;
  };
  const chat = (fetchFn: FetchFn): ChatModelCall => (input) => callClaudeChatWith(input, { fetchImpl: fetchFn as unknown as typeof fetch, resolveKey: async () => "test-key" });
  return { inner, bodies, planner, chat };
}

export interface TrialRunOptions extends TrialDbOptions {
  /** false: no deps.trial (the R12 shape: the planner of a trial mission would be ungated). */
  wiring?: boolean;
  /** false: no spend gate at all (today's worker, the byte-identity baseline). */
  gate?: boolean;
  createdBy?: string | null;
  /** the planning throws (the error path of runMissionSafely). */
  throwInPlanning?: boolean;
  /** the store fails the FIRST unserved write once (a database blip at the end): the run throws and ends through recoverFromError. */
  failFirstUnservedWrite?: boolean;
  /** the env spend gate's mode (B2: SPEND_GATE_MODE); its store admits every call. Default off. */
  envMode?: "observe" | "enforce";
}

export async function runTrialPlanning(o: TrialRunOptions = {}) {
  vi.stubEnv("LLM_PROVIDER", "");
  vi.stubEnv("LLM_ENABLED", "");
  vi.stubEnv("LLM_LIVE", "");
  vi.stubEnv("JOB_MAX_POINTS_CAP", "");
  const w = trialWorld(o);
  const api = fakeModelApi(w.log);
  const { store } = w;
  store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
  if (o.failFirstUnservedWrite) {
    const write = store.updateMission.bind(store);
    let failed = false;
    store.updateMission = (async (id: string, patch: { status?: string }) => {
      if (!failed && patch?.status === "unserved") { failed = true; w.log.push("store_blip"); throw new Error("store write failed"); }
      return write(id, patch as never);
    }) as typeof store.updateMission;
  }
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const m = newMission({ id: "msn_trial_b3", user_id: USER_ID, status: "planning", request_text: TRIAL_WORDS, ...(o.createdBy !== undefined ? { created_by: o.createdBy } : {}) } as never);
  store.missions.set(m.id, m);
  const driverRuns: RunInput[] = [];
  const driver: ModelDriver = { run: async (input) => { driverRuns.push(input); w.log.push("driver_run"); return { llmCostUsd: 0, turns: 1, stop: "end" }; } };
  const items = o.rowText === undefined ? rows : rows.map((r) => ({ ...r, title: `${r.title} ${o.rowText}`, publisher: `${r.publisher}${o.rowText}` }));
  const call = vi.fn(async () => { w.log.push("send:provider"); return tregResult({ items, nextCursor: null }, 0.0001); });
  const ungatedPlanner = vi.fn(api.planner(api.inner));
  const notices: string[] = [];
  let spendGate: WorkerSpendGate | undefined;
  if (o.gate !== false) {
    const envGate = { reserve: async (r: { key: string }) => { w.log.push("env_reserve"); return { ok: true, reservationId: r.key, grantId: "env", replay: false }; }, settle: async () => ({ ok: true, state: "settled", countedUsd: 0, overrunUsd: 0, replay: false }), stop: async () => undefined } as never;
    spendGate = createWorkerSpendGate({ mode: o.envMode ?? "off", gate: o.envMode ? envGate : null, apiKey: "test-key", fetchFn: api.inner, trial: { client: w.trialClient } });
    await spendGate.admit({ id: m.id, user_id: m.user_id, created_by: (m as { created_by?: string | null }).created_by ?? null, status: m.status });
  }
  const deps = {
    store, client: money.client, catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never,
    plannerModel: ungatedPlanner,
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
    resolveAccess: async () => { if (o.throwInPlanning) throw new Error("access read failed"); return NOT_ADMIN; },
    notify: async (n: { kind: string }) => { notices.push(n.kind); },
    log: (line: string) => { w.log.push(`log:${line.split(" ")[0]}`); },
    ...(spendGate ? { spendGate } : {}),
    ...(spendGate && o.wiring !== false ? { trial: { client: w.trialClient, models: (fetchFn: FetchFn) => ({ plannerModel: api.planner(fetchFn), chatModel: api.chat(fetchFn) }) } } : {}),
  } as unknown as RunnerDeps;
  await runMissionSafely(deps, m);
  const summary = spendGate?.finish(m.id);
  vi.unstubAllEnvs();
  const mission = store.missions.get(m.id)!;
  const events = store.events.filter((e) => e.mission_id === m.id);
  return { ...w, api, mission, events, money, call, driverRuns, notices, ungatedPlanner, summary, deps, store: store as MemoryStore };
}

/** The paid steps of the log, in order: each send must come right after its reserve and be followed by its settle. */
export function pairedSends(log: string[]): { sends: number; unreserved: string[]; unsettled: string[] } {
  const steps = log.filter((l) => /^(reserve|send|settle|refused):/.test(l));
  const unreserved: string[] = [];
  const unsettled: string[] = [];
  let sends = 0;
  for (let i = 0; i < steps.length; i += 1) {
    if (!steps[i].startsWith("send:")) continue;
    sends += 1;
    const before = steps[i - 1] ?? "";
    if (!before.startsWith("reserve:")) { unreserved.push(steps[i]); continue; }
    const key = before.split("|")[1];
    if (!steps.slice(i + 1).some((s) => s === `settle:${key}`)) unsettled.push(steps[i]);
  }
  return { sends, unreserved, unsettled };
}
