/**
 * D-0688 (D0688-gh-probe-1, Tier A: planning money): a planning sample of the Fiber GitHub -> LinkedIn list sends exactly ONE person, so it fits the 0.20 planning cap
 * (3 x 0.10 was refused over_budget:planning). Data-driven: the job's own `planning_sample_items` (overlay async_config), no provider id in code.
 * The run still sends the whole list in one trigger; the plan is still sized from the list; the 1-person sample is the cut, not a shortfall (no scout, no question).
 * Offline only: fake transports, a memory store and the fake money client; no provider, no model, no key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_MAX_HOPS } from "../src/lib/server/tregKeyPool";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { jobConfigOf } from "../src/lib/treg/asyncJobs";
import { listInputShapeOf, planningSampleItemsOf, sampleListParams } from "../src/lib/agentMission/listInputs";
import { AGENT_PLANNING_BUDGET_CAP_USD, PLANNING_LIST_SAMPLE_ITEMS } from "../src/lib/agentMission/constants";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { buildTools, newRunState, type ToolContext } from "../agent/src/tools";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createGateway, estimateCallUsd, RAW_PATH } from "../agent/src/gateway";
import { plannerProbeOf } from "../agent/src/llmPlanner/run";
import { planWithLlm, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fiberJobFake, type FiberJobFakeOptions } from "./helpers/fiberJob";
import { fakeMoneyClient } from "./helpers/agentMoney";
import overlay from "../data/treg/endpoint_metadata_overlay.json";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

// C5: production has the TREG key pool (1 + POOL_MAX_HOPS = 4 attempts); under vitest the pool is off (1 attempt). The C5 tests turn the prod count on.
const pool = vi.hoisted(() => ({ attempts: null as number | null }));
vi.mock("../src/functions/shared/tregClient", async (orig) => {
  const real = await orig<typeof import("../src/functions/shared/tregClient")>();
  return { ...real, maxTregAttempts: (o: Parameters<typeof real.maxTregAttempts>[0]) => (pool.attempts !== null && !o.token && !o.singleAttempt ? pool.attempts : real.maxTregAttempts(o)) };
});

const catalog = loadTregCatalog();
const FIBER = "fiber-ai.people.github.to_linkedin.trigger";
const GH = "people.github.to_linkedin";
const BULK = "icypeas.profile.url.bulk";
const fiber = catalog.byId.get(FIBER)!;
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ githubUsername: `u${i}` }));
const listParams = (n: number) => ({ people: people(n), outputType: "linkedin" });
const GIVEN = "أعطتنا";
const NOT_GIVEN = "لم تحدد عدد";

/** The catalog with the fiber trigger at another listed price (the "both" tier 0.16 of TREG drift 2026-12-21). */
function catalogAt(usd: number): TregCatalog {
  const ep = { ...fiber, cost: { ...fiber.cost, usd } } as CatalogEndpoint;
  const byId = new Map(catalog.byId);
  byId.set(FIBER, ep);
  return { ...catalog, endpoints: catalog.endpoints.map((e) => (e.id === FIBER ? ep : e)), byId } as TregCatalog;
}

/** A real gateway (planning: the real 0.20 cap) over the fiber job fake. */
function world(opts: { phase?: "planning" | "execution"; cat?: TregCatalog; fake?: FiberJobFakeOptions } = {}) {
  const phase = opts.phase ?? "planning";
  const cat = opts.cat ?? catalog;
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_d0688", user_id: USER_ID, status: phase === "planning" ? "planning" : "executing", request_text: "حوّل حسابات جيت هب دي إلى لينكدإن" });
  store.missions.set(mission.id, mission);
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const fiberJob = fiberJobFake(opts.fake);
  const call = vi.fn(fiberJob.call);
  const budget = createJobCallBudget({ ceilingUsd: phase === "planning" ? AGENT_PLANNING_BUDGET_CAP_USD : 1000, spentUsd: 0 });
  const gateway = createGateway({
    store, client: fakeMoneyClient().client, missionId: mission.id, userId: USER_ID, jobId: null, phase, access: NOT_ADMIN, catalog: cat,
    budget, recorder: rec.recorder, commit: rec.commit, call: call as never,
    defaultPurpose: mission.request_text, counter: { seq: 0 }, priorCalls: [], jobClock: fiberJob.clock,
  });
  const triggers = () => fiberJob.triggers(call.mock.calls as never);
  const sentPeople = () => triggers().map((t) => ((t.params as { people?: unknown[] }).people ?? []).length);
  return { store, mission, gateway, call, triggers, sentPeople, cat, budget };
}

function scripted(answers: Record<string, unknown[]>) {
  const model: PlannerModel = async ({ tool }) => { const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0.001 }; };
  return model;
}
const understood = (steps: unknown[]) => ({
  decision: "plan", understanding_ar: "تحويل قائمة حسابات جيت هب إلى حسابات لينكدإن.", assumptions_ar: [], missing: [], accepts_available: false, company_count: null,
  people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [] }, steps,
});
const ghStep = (total: number | null) => ({ key: "gh", title_ar: "حسابات لينكدإن", platform: "people", capability: GH, parent: null, deliver: true, count: { total, per_parent: null, all: false }, source: null, topic: "حسابات لينكدإن لمطوري جيت هب", search_terms: [], period: null, country: null, language: null });

/** planWithLlm on the fiber list through the REAL planner probe and the REAL gateway (planning cap 0.20) over the fiber job fake. */
async function planFiber(items: number, total: number | null, fake?: FiberJobFakeOptions) {
  const w = world({ fake });
  const model = scripted({
    request_plan: [understood([ghStep(total)])],
    tool_choice: [{ options: [{ endpoint_id: FIBER, params: listParams(items), cursor_input: null, parent_input: null, more_params: [] }] }],
    field_map: [{ fields: { id: ["github"], title: ["github"], link: ["linkedin"] } }],
  });
  const probe = plannerProbeOf({ catalog, store: w.store, mission: w.mission, gateway: w.gateway } as never, () => undefined);
  const r = await planWithLlm({ words: ["حوّل حسابات جيت هب دي إلى لينكدإن"], request: "" }, {
    model, catalog, access: null, today: "2026-12-21", accept: () => true, probe,
    readPage: async (callId: string) => { const raw = await w.store.getFile(w.mission.id, RAW_PATH(callId)); return raw ? JSON.parse(raw) : null; },
  } as unknown as LlmPlannerDeps);
  return { r, w };
}
type Stage = { key: string; planned_rows: number; engine?: { params: Record<string, unknown>; list_input?: { total: number; items: unknown[] } } };
const stageOf = (r: Awaited<ReturnType<typeof planFiber>>["r"]): Stage => (r.kind === "plan" ? (r.plan.stages.find((s) => s.key === "gh") as unknown as Stage) : (null as never));
const notes = (r: Awaited<ReturnType<typeof planFiber>>["r"]): string[] => (r.kind === "plan" ? [...(r.plan.assumptions_ar ?? []), ...(r.plan.notes_ar ?? [])] : []);

describe("T1: the planning cut of a list reads the job's own planning_sample_items", () => {
  it("fiber: 10, 300 and 2 people send exactly 1 and keep the whole list; 1 person is sent as it is (the same object, no list)", () => {
    expect(planningSampleItemsOf(fiber)).toBe(1);
    for (const n of [10, 300, 2]) {
      const p = listParams(n);
      const { sent, list } = sampleListParams(fiber, p);
      expect(sent.people).toEqual(people(1));
      expect(sent.outputType).toBe("linkedin");
      expect(list?.total).toBe(n);
      expect(list?.items).toHaveLength(n);
    }
    const one = listParams(1);
    expect(sampleListParams(fiber, one)).toEqual({ sent: one, list: null });
    expect(sampleListParams(fiber, one).sent).toBe(one);
  });

  it("another list endpoint keeps the default 3 (icypeas bulk: 10 items -> 3 sent)", () => {
    const bulk = catalog.byId.get(BULK)!;
    expect(planningSampleItemsOf(bulk)).toBe(PLANNING_LIST_SAMPLE_ITEMS);
    expect(PLANNING_LIST_SAMPLE_ITEMS).toBe(3);
    const data = Array.from({ length: 10 }, (_, i) => ({ firstname: `F${i}`, lastname: `L${i}`, companyOrDomain: `c${i}.example` }));
    expect((sampleListParams(bulk, { type: "profile", data }).sent.data as unknown[])).toEqual(data.slice(0, 3));
  });
});

describe("T2: the llm planner's probe through the real gateway fits the 0.20 planning cap", () => {
  const HEADER_USD: Record<number, number> = { 0.1: 0.1, 0.16: 0.16 };
  for (const usd of [0.1, 0.16]) {
    it(`fiber at ${usd} per person, 10 people: the trigger gets 1 person, the call is ok (not refused), one trigger`, async () => {
      const cat = usd === 0.1 ? catalog : catalogAt(usd);
      const w = world({ cat, fake: { chargeUsdOf: (n) => usd * n } });
      const probe = plannerProbeOf({ catalog: cat, store: w.store, mission: w.mission, gateway: w.gateway } as never, () => undefined);
      const out = await probe(FIBER, listParams(10));
      expect(w.sentPeople()).toEqual([1]);
      expect(out.ok, JSON.stringify(out)).toBe(true);
      expect(out).not.toHaveProperty("refused");
      expect(w.triggers()).toHaveLength(1);
      // CTO live fact (prod TREG): a 1-person trigger with X-Treg-Route-Max-Cost 0.10 is accepted; the header sent must be at least 0.10 (1 person x 0.10) and within the 0.20 cap
      const header = Number(w.triggers()[0].routeMaxCostUsd);
      expect(header).toBeGreaterThanOrEqual(0.1);
      expect(header).toBeLessThanOrEqual(AGENT_PLANNING_BUDGET_CAP_USD);
      expect(header).toBe(HEADER_USD[usd]);
    });
  }
});

describe("T3: the treg_call tool in planning (real 0.20 cap)", () => {
  it("10 people: 1 sent, the call is ok, the answer tells the model the plan runs all 10", async () => {
    const w = world();
    const state = newRunState();
    const ctx: ToolContext = { phase: "planning", mission: w.mission, plan: null, store: w.store, gateway: w.gateway, catalog, access: NOT_ADMIN, state };
    const tregCall = buildTools(ctx).find((t) => t.name === "treg_call")!;
    const out = await tregCall.handler({ endpoint_id: FIBER, params: listParams(10), why: "sample the list" });
    expect(w.sentPeople()).toEqual([1]);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(String(out.list_note)).toContain("10");
    expect(state.listTotals?.get(String(out.call_id))).toMatchObject({ param: "people", total: 10 });
  });
});

describe("T4: planWithLlm on the fiber list: a plan card sized from the list, after a 1-person sample", () => {
  // P2-6: the plan's max points per cell, as literals (measured on this branch; the price rule is priceMissionByCode through validateAndPricePlan)
  const MAX_POINTS: Record<string, number> = { "2/2": 1502, "2/null": 1502, "3/3": 2217, "3/null": 2217, "10/10": 7222, "10/null": 7222 };
  for (const names of [2, 3, 10]) {
    for (const total of [names, null]) {
      it(`${names} names, count ${total ?? "null"}: plan, 1 sent, 1 trigger, planned ${names}, list_input ${names}, recipe ${names}, no «${GIVEN}» / «${NOT_GIVEN}»`, async () => {
        const { r, w } = await planFiber(names, total);
        expect(r.kind, JSON.stringify(r).slice(0, 400)).toBe("plan");
        expect(w.sentPeople()).toEqual([1]);
        expect(w.triggers()).toHaveLength(1);
        const st = stageOf(r);
        expect(st.planned_rows).toBe(names);
        expect(st.engine?.list_input?.total).toBe(names);
        expect(st.engine?.list_input?.items).toHaveLength(names);
        expect(st.engine?.params.people).toEqual(people(names));
        expect(notes(r).filter((l) => l.includes(GIVEN) || l.includes(NOT_GIVEN))).toEqual([]);
        expect(r.kind === "plan" ? r.plan.price.maxChargePoints : null).toBe(MAX_POINTS[`${names}/${total}`]);
      }, 30_000);
    }
  }
});

describe("T5: 300 names: planned 300 after a 1-person sample; the run sends all 300 in ONE trigger", () => {
  for (const total of [300, null]) {
    it(`count ${total ?? "null"}`, async () => {
      const { r, w } = await planFiber(300, total);
      expect(r.kind, JSON.stringify(r).slice(0, 400)).toBe("plan");
      expect(w.sentPeople()).toEqual([1]);
      const st = stageOf(r);
      expect(st.planned_rows).toBe(300);
      expect(st.engine?.list_input?.total).toBe(300);
      expect(st.engine?.params.people).toEqual(people(300));
      const run = world({ phase: "execution" });
      const out = await run.gateway.tregCall({ endpoint_id: FIBER, params: st.engine!.params, purpose: "run", why: "run" } as never);
      expect(out.ok, JSON.stringify(out)).toBe(true);
      expect(run.sentPeople()).toEqual([300]);
    }, 30_000);
  }
});

describe("T6: the job config validates planning_sample_items (1..PLANNING_LIST_SAMPLE_ITEMS)", () => {
  const cfg = fiber.async_config as Record<string, unknown>;
  it("0, 4, 1.5 and \"1\" make the config invalid; 1..3 and absent are valid; the shipped overlay's fiber value is 1", () => {
    for (const bad of [0, 4, 1.5, "1"]) expect(jobConfigOf({ async_config: { ...cfg, planning_sample_items: bad } } as never)).toBeNull();
    for (const ok of [1, 2, 3]) expect(jobConfigOf({ async_config: { ...cfg, planning_sample_items: ok } } as never)?.planning_sample_items).toBe(ok);
    const { planning_sample_items: _drop, ...without } = cfg;
    expect(jobConfigOf({ async_config: without } as never)).not.toBeNull();
    expect((overlay as Record<string, { async_config?: { planning_sample_items?: number } }>)[FIBER].async_config?.planning_sample_items).toBe(1);
  });

  it("estimate_rows (option A): only \"list_items\" is valid; the shipped overlay's fiber value is \"list_items\"", () => {
    for (const bad of ["rows", true, 1, ""]) expect(jobConfigOf({ async_config: { ...cfg, estimate_rows: bad } } as never)).toBeNull();
    expect(jobConfigOf({ async_config: { ...cfg, estimate_rows: "list_items" } } as never)?.estimate_rows).toBe("list_items");
    expect((overlay as Record<string, { async_config?: { estimate_rows?: string } }>)[FIBER].async_config?.estimate_rows).toBe("list_items");
  });
});

describe("T9 (D-0688 option A): the gateway estimate of a job that declares estimate_rows list_items is the items it sends", () => {
  it("fiber: 1, 3, 10 and 300 people are estimated at 0.10 each (no 10-row default); another floored list endpoint keeps its 10-row default", () => {
    for (const [n, usd] of [[1, 0.1], [3, 0.3], [10, 1], [300, 30]] as const) expect(estimateCallUsd(fiber, listParams(n), catalog)).toBeCloseTo(usd, 9);
    const lusha = catalog.byId.get("lusha.x.contacts-signals")!;
    const param = lusha.inputs.find((i) => i.required === true && /^array/i.test(String(i.type ?? "")))!.name;
    expect(estimateCallUsd(lusha, { [param]: ["x"] }, catalog)).toBeCloseTo(1.248, 9);
  });

  it("C4: no list keeps 1.00; the key dropped (M5) puts 1 person back at 1.00; icypeas.bulk.search with 1 item stays 0.19", () => {
    expect(estimateCallUsd(fiber, {}, catalog)).toBeCloseTo(1, 9);
    expect(estimateCallUsd(fiber, { outputType: "linkedin" }, catalog)).toBeCloseTo(1, 9);
    const { estimate_rows: _drop, ...noKey } = fiber.async_config as Record<string, unknown>;
    expect(estimateCallUsd({ ...fiber, async_config: noKey } as CatalogEndpoint, listParams(1), catalog)).toBeCloseTo(1, 9);
    const search = catalog.byId.get("icypeas.bulk.search")!;
    const param = listInputShapeOf(search)!;
    expect(estimateCallUsd(search, { [param]: ["x"] }, catalog)).toBeCloseTo(0.19, 9);
  });

  it("C2: exactly one catalog endpoint carries estimate_rows, the fiber trigger", () => {
    expect(catalog.endpoints.filter((e) => jobConfigOf(e)?.estimate_rows !== undefined).map((e) => e.id)).toEqual([FIBER]);
  });
});

describe("C5 (HoCR G1-delta): the X-Treg-Route-Max-Cost header through the real gateway (fake TREG captures it)", () => {
  beforeEach(() => { pool.attempts = 1 + POOL_MAX_HOPS; });
  afterEach(() => { pool.attempts = null; });
  it("planning, 1 person, cap 0.20, the prod key pool (4 attempts): header exactly 0.10, one attempt (0.10 / 4 is under 0.10), one trigger", async () => {
    const w = world();
    const out = await w.gateway.tregCall({ endpoint_id: FIBER, params: listParams(1), purpose: "sample", why: "sample" } as never);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(w.triggers()).toHaveLength(1);
    expect(w.sentPeople()).toEqual([1]);
    expect(Number(w.triggers()[0].routeMaxCostUsd)).toBe(0.1);
    expect(w.triggers()[0].singleAttempt).toBe(true);
  });

  it("execution, 2 people: header at least 0.20 (2 x 0.10) and at most 4.00 (20 x the estimate)", async () => {
    const w = world({ phase: "execution" });
    const out = await w.gateway.tregCall({ endpoint_id: FIBER, params: listParams(2), purpose: "run", why: "run" } as never);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(w.sentPeople()).toEqual([2]);
    const header = Number(w.triggers()[0].routeMaxCostUsd);
    expect(header).toBeGreaterThanOrEqual(0.2);
    expect(header).toBeLessThanOrEqual(4);
  });

  for (const phase of ["planning", "execution"] as const) {
    it(`${phase}: outputType "both" is refused before any reserve (no budget reserve, no TREG call)`, async () => {
      const w = world({ phase });
      const reserve = vi.spyOn(w.budget, "reserve");
      const out = await w.gateway.tregCall({ endpoint_id: FIBER, params: { people: people(2), outputType: "both" }, purpose: "run", why: "run" } as never);
      expect(out.ok).toBe(false);
      expect(JSON.stringify(out)).toContain("missing_params");
      expect(reserve).not.toHaveBeenCalled();
      expect(w.call).not.toHaveBeenCalled();
      expect(w.budget.spentUsd()).toBe(0);
    });
  }
});

describe("T7: a 3-item sample of a 300-item list asked for 300 is the cut, not a shortfall (icypeas bulk)", () => {
  it("count 300: plan, planned 300, the first send carries 3 items", async () => {
    const contacts = (n: number) => Array.from({ length: n }, (_, i) => ({ firstname: `First${i + 1}`, lastname: `Last${i + 1}`, companyOrDomain: `c${i + 1}.example` }));
    const bulkRows = (n: number) => Array.from({ length: n }, (_, i) => ({ searchId: `s${i + 1}`, status: "FOUND", result: { profileUrl: `https://www.linkedin.com/in/p${i + 1}`, fullname: `First${i + 1} Last${i + 1}` } }));
    const model = scripted({
      request_plan: [understood([{ key: "p", title_ar: "روابط ملفات", platform: "people", capability: "people.profile.url", parent: null, deliver: true, count: { total: 300, per_parent: null, all: false }, source: null, topic: "روابط ملفات لينكدإن", search_terms: [], period: null, country: null, language: null }])],
      tool_choice: [{ options: [{ endpoint_id: BULK, params: { type: "profile", data: contacts(300) }, cursor_input: null, parent_input: null, more_params: [] }] }],
      field_map: [{ fields: { id: ["searchId"], title: ["result.fullname"], link: ["result.profileUrl"] } }],
    });
    const sent: Array<Record<string, unknown>> = [];
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); }, addEvent: async () => undefined } as never;
    const gateway = {
      tregCall: async ({ endpoint_id, params }: { endpoint_id: string; params: Record<string, unknown> }) => {
        if (endpoint_id !== BULK) throw new Error(`unexpected call ${endpoint_id}`);
        sent.push(params);
        const n = (params.data as unknown[]).length;
        const call_id = `call_000${sent.length}`;
        files.set(RAW_PATH(call_id), JSON.stringify({ data: bulkRows(n) }));
        return { ok: true, call_id, http_status: 200, rows_in_page: n, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
      },
    } as never;
    const probe = plannerProbeOf({ catalog, store, mission: { id: "msn_t7" } as never, gateway }, () => undefined);
    const r = await planWithLlm({ words: ["هات روابط لينكدإن للأشخاص في القائمة"], request: "" }, {
      model, catalog, access: null, today: "2026-12-21", accept: () => true, probe,
      readPage: async (callId: string) => { const raw = files.get(RAW_PATH(callId)); return raw ? JSON.parse(raw) : null; },
    } as unknown as LlmPlannerDeps);
    expect(r.kind, JSON.stringify(r).slice(0, 400)).toBe("plan");
    if (r.kind !== "plan") return;
    expect(r.plan.stages.find((s) => s.key === "p")!.planned_rows).toBe(300);
    expect(sent).toHaveLength(1);
    expect(sent[0].data).toHaveLength(3);
  }, 30_000);
});

describe("T8 (HoCR P2-1, residual, pinned as today's behaviour): the 1 sampled person is not found", () => {
  it("10 names, count 10, the job returns 0 rows for the 1 sent person: a «nothing found» question, no hold left, one trigger", async () => {
    const { r, w } = await planFiber(10, 10, { rowsOf: () => [] });
    expect(r.kind).toBe("question");
    expect(r).not.toHaveProperty("plan");
    // no hold left: the planning budget carries only the one settled sample (0.10 charged), nothing still reserved
    expect(w.budget.leftUsd()).toBeCloseTo(AGENT_PLANNING_BUDGET_CAP_USD - 0.1, 9);
    expect(w.sentPeople()).toEqual([1]);
    expect(w.triggers()).toHaveLength(1);
  }, 30_000);
});
