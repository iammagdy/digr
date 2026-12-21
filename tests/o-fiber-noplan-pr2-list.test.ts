/**
 * O-FIBER-NOPLAN PR-2 (HoCR G1-r1 P0-1, P0-2, P2-1..P2-4; Tier A: planning money and the offer).
 * Live msn_b652dc42: a 300-person github → linkedin list was sampled WHOLE in planning (a 300-record charge, refused over_budget:planning → planning_over_budget).
 * Now: the planning sample sends only its first PLANNING_LIST_SAMPLE_ITEMS items, the full list is kept in a mission file by call id, the recipe runs the whole list,
 * a count edit cuts every runnable copy, and an over-balance card offers «first K for Y» or «top up and run N for X».
 * Offline only: a fake gateway call, a memory store/db and the fake money client; no provider, no model, no key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { buildTools, newRunState, type ToolContext } from "../agent/src/tools";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createGateway } from "../agent/src/gateway";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { applySnapshot, readPlanningState, snapshotOf } from "../agent/src/planningState";
import { deriveEngineSpecs } from "../agent/src/engine/spec";
import { runInSandbox } from "../agent/src/sandbox";
import { cutListCopies, listCapLinesAr, listInputOf, listItemsOf, listPlannedRows, planningSampleItemsOf, sampleListParams, withListItems } from "../src/lib/agentMission/listInputs";
import { customerPlanView, validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { affordableVersionOf } from "../src/lib/agentMission/overLimit";
import { approveForCustomer, loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { plannerProbeOf } from "../agent/src/llmPlanner/run";
import { pointsAr } from "../src/lib/pointsFormat";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import type { CallRow } from "../agent/src/types";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fiberJobFake } from "./helpers/fiberJob";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const FIBER = "fiber-ai.people.github.to_linkedin.trigger";
const fiber = catalog.byId.get(FIBER)!;
const people = (n: number, tag = "u") => Array.from({ length: n }, (_, i) => ({ githubUsername: `${tag}${i}` }));
const listParams = (n: number, tag = "u") => ({ people: people(n, tag), outputType: "linkedin" });

function world(phase: "planning" | "execution" = "planning", requestText = "حوّل حسابات جيت هب دي إلى لينكدإن") {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_fiberpr2", user_id: USER_ID, status: phase === "planning" ? "planning" : "executing", request_text: requestText });
  store.missions.set(mission.id, mission);
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  // O-GH-LIST: the fiber trigger is job-only now (overlay async_config): the fake follows the job contract (trigger -> run id, free poll -> DONE rows); call.mock.calls[0] stays the trigger
  const fiberJob = fiberJobFake();
  const call = vi.fn(fiberJob.call);
  const gateway = createGateway({
    store, client: fakeMoneyClient().client, missionId: mission.id, userId: USER_ID, jobId: null, phase, access: NOT_ADMIN, catalog,
    budget: createJobCallBudget({ ceilingUsd: 20, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call: call as never,
    defaultPurpose: mission.request_text, counter: { seq: 0 }, priorCalls: [], jobClock: fiberJob.clock,
  });
  const state = newRunState();
  const ctx: ToolContext = { phase, mission, plan: null, store, gateway, catalog, access: NOT_ADMIN, state };
  const tregCall = buildTools(ctx).find((t) => t.name === "treg_call")!;
  return { store, mission, state, call, tregCall, ctx };
}

describe("listInputs: which call carries a customer list, and how it is cut", () => {
  it("the fiber trigger is a list endpoint (per-record unit, ONE required array input); a non-list endpoint or a request without the input is not", () => {
    expect(listInputOf(fiber, listParams(300))).toMatchObject({ param: "people", total: 300 });
    expect(listInputOf(fiber, { outputType: "linkedin" })).toBeNull();
    expect(listInputOf(catalog.byId.get("anyapi.x.search.posts"), { query: "x" })).toBeNull();
  });

  it("CC1: a list of S or fewer items is sent as it is (the same object); more is cut to the first S, in its own form", () => {
    // D-0688: the fiber job's own planning_sample_items (1) is its S
    const S = planningSampleItemsOf(fiber);
    expect(S).toBe(1);
    const small = listParams(S);
    expect(sampleListParams(fiber, small)).toEqual({ sent: small, list: null });
    expect(sampleListParams(fiber, small).sent).toBe(small);
    const big = sampleListParams(fiber, listParams(300));
    expect(big.sent.people).toEqual(people(S));
    expect(big.sent.outputType).toBe("linkedin");
    expect(big.list?.total).toBe(300);
    const asString = { people: "a, b,, c ,d,e", outputType: "linkedin" };
    expect(listItemsOf(asString.people)).toEqual(["a", "b", "c", "d", "e"]);
    expect(sampleListParams(fiber, asString).sent.people).toBe("a");
  });

  it("CC9/CC10: planned rows are the whole list, at most the 5000 delivered-rows cap, at least 1", () => {
    expect(listPlannedRows(300)).toBe(300);
    expect(listPlannedRows(9000)).toBe(5000);
    expect(listPlannedRows(0)).toBe(1);
    expect(withListItems({ people: "a,b" }, "people", ["a", "b", "c", "d"], 3)).toEqual({ people: "a,b,c" });
    expect(withListItems({ people: [] }, "people", people(10), 4)).toEqual({ people: people(4) });
  });

  it("P0-2: cutListCopies cuts the recipe, its alternatives, sources and paid side copies to planned_rows; a stage without list_input is the same object", () => {
    const full = people(300);
    const stage = {
      key: "p", planned_rows: 40,
      engine: { endpoint_id: FIBER, params: { people: full, outputType: "linkedin" }, list_input: { param: "people", total: 300 }, alternatives: [{ endpoint_id: FIBER, params: { people: full } }], sources: [{ params: { people: full } }] },
      paid_sources: [{ engine: { params: { people: full } } }],
    };
    const other: { key: string; planned_rows: number; engine: unknown; paid_sources?: unknown } = { key: "q", planned_rows: 2, engine: { params: { people: full } } };
    const [cut, same] = cutListCopies<{ key: string; planned_rows: number; engine: unknown; paid_sources?: unknown }>([stage, other]);
    expect(same).toBe(other);
    const e = cut.engine as any;
    expect(e.params.people).toEqual(full.slice(0, 40));
    expect(e.params.outputType).toBe("linkedin");
    expect(e.alternatives[0].params.people).toHaveLength(40);
    expect(e.sources[0].params.people).toHaveLength(40);
    expect((cut.paid_sources as any)[0].engine.params.people).toHaveLength(40);
    expect(stage.engine.params.people).toHaveLength(300);
  });
});

describe("MP1: the planning sample of a 300-person list sends 3 and keeps 300", () => {
  it("the gateway sees the first 3; the full 300 live in lists/<callId>.json; the answer tells the model the plan runs all 300", async () => {
    const w = world();
    const out = await w.tregCall.handler({ endpoint_id: FIBER, params: listParams(300), why: "sample the list" });
    expect(out.ok).toBe(true);
    expect(w.call.mock.calls.filter((c) => c[0].endpointId === FIBER)).toHaveLength(1); // O-GH-LIST: one trigger send; the free poll is not a send of the list
    expect(w.call.mock.calls[0][0].params?.people).toEqual(people(1)); // D-0688: the fiber sample sends 1
    const callId = String(out.call_id);
    expect(w.state.listTotals?.get(callId)).toEqual({ param: "people", total: 300, endpoint_id: FIBER, file: `lists/${callId}.json` });
    expect(JSON.parse((await w.store.getFile(w.mission.id, `lists/${callId}.json`))!)).toEqual(people(300));
    expect(w.state.callParams.get(callId)?.people).toEqual(people(1)); // D-0688
    expect(String(out.list_note)).toContain("300");
  });

  it("CC2: execution is never trimmed (the run sends the whole list it was given)", async () => {
    const w = world("execution");
    await w.tregCall.handler({ endpoint_id: FIBER, params: listParams(8), why: "run" });
    expect(w.call.mock.calls[0]?.[0].params?.people).toEqual(people(8));
    expect(w.state.listTotals).toBeUndefined();
  });

  it("CC1 (tool): a planning list of S (fiber: 1, D-0688) or fewer is sent whole and keeps no list file", async () => {
    const w = world();
    const out = await w.tregCall.handler({ endpoint_id: FIBER, params: listParams(1), why: "small" });
    expect(w.call.mock.calls[0][0].params?.people).toEqual(people(1));
    expect(w.state.listTotals).toBeUndefined();
    expect(out).not.toHaveProperty("list_note");
  });

  it("CC3: two sampled lists are kept apart, each under its own call id", async () => {
    const w = world();
    const a = await w.tregCall.handler({ endpoint_id: FIBER, params: listParams(10, "a"), why: "first" });
    const b = await w.tregCall.handler({ endpoint_id: FIBER, params: listParams(20, "b"), why: "second" });
    expect(a.call_id).not.toBe(b.call_id);
    expect(w.state.listTotals?.get(String(a.call_id))?.total).toBe(10);
    expect(w.state.listTotals?.get(String(b.call_id))?.total).toBe(20);
    expect(JSON.parse((await w.store.getFile(w.mission.id, `lists/${b.call_id}.json`))!)).toEqual(people(20, "b"));
  });

  it("MP1c: the planning snapshot keeps the totals (never the items) and a resumed run reads them back; a forged entry is dropped", async () => {
    const w = world();
    const out = await w.tregCall.handler({ endpoint_id: FIBER, params: listParams(300), why: "sample" });
    const callId = String(out.call_id);
    const snap = snapshotOf(w.state, null);
    expect(snap.listTotals).toEqual({ [callId]: { param: "people", total: 300, endpoint_id: FIBER, file: `lists/${callId}.json` } });
    expect(JSON.stringify(snap)).not.toContain("u299");
    const forged = { ...snap, listTotals: { ...snap.listTotals, call_0099: { param: "people", total: 5, endpoint_id: FIBER, file: "lists/other.json" } } };
    await w.store.putFile(w.mission.id, "planning_state.json", JSON.stringify(forged), "application/json");
    const store = w.store as any;
    const read = await readPlanningState(store, w.mission.id).catch(() => null);
    const restored = newRunState();
    applySnapshot(restored, read ?? forged);
    expect(restored.listTotals?.get(callId)?.total).toBe(300);
    if (read) expect(restored.listTotals?.has("call_0099")).toBe(false);
  });
});

describe("MP1b: the recipe runs the whole list", () => {
  const MISSION = "msn_fiberspec";
  const page = { data: people(3).map((p) => ({ github: p.githubUsername, linkedin: `https://linkedin.com/in/${p.githubUsername}` })) };
  const MAP = "return inputs.call_0001.data.map(r => ({ id: r.github, linkedin: r.linkedin }))";
  const mapped = page.data.map((r) => ({ id: r.github, linkedin: r.linkedin }));
  const callRow: CallRow = { id: `${MISSION}:call_0001`, mission_id: MISSION, phase: "planning", endpoint_id: FIBER, params_digest: { outputType: "linkedin" }, status: "ok", refused_reason: null, http_status: 200, rows_returned: 3, cost_usd: 0.3, estimate_usd: 0.3, provider_cost_id: null, storage_path: "raw/call_0001.json", duration_ms: 10 };
  const planOf = (planned: number) => ({ summary_ar: "x", price: {}, stages: [{ key: "people", title_ar: "حسابات لينكدإن", endpoint_id: FIBER, expected_rows: planned, planned_rows: planned, parent_key: null, deliver: true, columns: [{ key: "linkedin", title_ar: "لينكدإن" }], sample_rows: [], measured_by: ["call_0001"], measured_from_calls: ["call_0001"], measured_cost_per_row_usd: 0.1 }] }) as unknown as PricedPlan;
  async function deps(listItems?: Map<string, { param: string; items: unknown[] }>) {
    const store = createMemoryStore();
    await store.putFile(MISSION, "raw/call_0001.json", JSON.stringify(page), "application/json");
    await store.putFile(MISSION, "out/out_0001.json", JSON.stringify(mapped), "application/json");
    return { store, missionId: MISSION, catalog, calls: [callRow], codeRuns: new Map([["out_0001", { code: MAP, files: ["call_0001"] }]]), callParams: new Map([["call_0001", { people: people(3), outputType: "linkedin" }]]), sandbox: runInSandbox, ...(listItems ? { listItems } : {}) } as Parameters<typeof deriveEngineSpecs>[1];
  }

  it("with the kept list: the recipe carries all 300 and says it is a list of 300", async () => {
    const specs = await deriveEngineSpecs(planOf(300), await deps(new Map([["call_0001", { param: "people", items: people(300) }]])));
    const spec = specs.get("people")!;
    expect(spec.params.people).toEqual(people(300));
    expect(spec.params.outputType).toBe("linkedin");
    expect(spec.list_input).toEqual({ param: "people", total: 300, items: people(300) });
  });

  it("a stage planned below the list reads only its planned count; without a kept list the recipe is the sample as before (no list_input)", async () => {
    const cut = (await deriveEngineSpecs(planOf(40), await deps(new Map([["call_0001", { param: "people", items: people(300) }]])))).get("people")!;
    expect(cut.params.people).toEqual(people(40));
    expect(cut.list_input).toEqual({ param: "people", total: 300, items: people(300) });
    const old = (await deriveEngineSpecs(planOf(3), await deps())).get("people")!;
    expect(old.params.people).toEqual(people(3));
    expect(old).not.toHaveProperty("list_input");
  });
});

describe("MP2 / CC11: the list plan's count edit and the over-balance offer", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());

  const lookup = { call: (id: string) => (id === "call_0001" ? { id, endpointId: FIBER, ok: true, costUsd: 0.3, rows: 3, params: { outputType: "linkedin" } } : null) as never, evidenceText: () => "https://linkedin.com/in/u0", endpointAllowed: () => true, requestText: "حوّل 30 حساب جيت هب إلى لينكدإن" } as PlanLookup;
  function listPlan(total = 30): PricedPlan {
    const r = validateAndPricePlan({ summary_ar: "حسابات لينكدإن لقائمة جيت هب.", stages: [{ key: "people", title_ar: "حسابات لينكدإن", endpoint_id: FIBER, expected_rows: total, parent_key: null, deliver: true, columns: [{ key: "linkedin", title_ar: "لينكدإن" }], sample_rows: [{ id: "u0", linkedin: "https://linkedin.com/in/u0" }], measured_by: ["call_0001"] }] }, lookup);
    if (!r.ok) throw new Error(`fixture did not price: ${r.issues.join("; ")}`);
    const plan = structuredClone(r.plan);
    plan.stages[0].engine = { endpoint_id: FIBER, params: { people: people(total), outputType: "linkedin" }, cursor_param: null, map_code: "return []", map_file_id: "call_0001", parent_binding: null, list_input: { param: "people", total, items: people(total) } } as never;
    return plan;
  }

  it("CC11: a count edit cuts the recipe's list to the count, and a count above the list is clamped to the list", () => {
    const plan = listPlan();
    const smaller = applyPlanEdits(plan, { count: 12 });
    expect(smaller.ok).toBe(true);
    if (!smaller.ok) return;
    expect(smaller.plan.stages[0].planned_rows).toBe(12);
    expect(smaller.plan.stages[0].engine?.params.people).toEqual(people(12));
    const bigger = applyPlanEdits(smaller.plan, { count: 500 });
    expect(bigger.ok).toBe(true);
    if (!bigger.ok) return;
    expect(bigger.plan.stages[0].planned_rows).toBe(30);
    expect(bigger.plan.stages[0].engine?.params.people).toEqual(people(30));
  });

  it("MP2a/b: over the balance, the offer is the largest K that fits, its recipe reads exactly K items", () => {
    const plan = listPlan();
    const limit = Math.floor(plan.price.reservePoints / 3);
    const offer = affordableVersionOf(plan, limit);
    expect(offer).not.toBeNull();
    expect(offer!.kind).toBe("count");
    expect(offer!.count).toBeLessThan(30);
    expect(offer!.plan.price.reservePoints).toBeLessThanOrEqual(limit);
    expect(offer!.plan.stages[0].engine?.params.people).toEqual(people(offer!.count));
    expect(offer!.plan.stages[0].engine?.list_input?.items).toEqual(people(30));
  });

  it("MP2c/d: the card offers «first K for Y» and «top up and run N for X» (X = the full plan's max charge); 0 hold", async () => {
    const plan = listPlan();
    const balance = Math.floor(plan.price.reservePoints / 3);
    const db = createMemoryDb();
    const id = "msn_fiberoffer";
    const ts = "2026-12-20T10:00:00.000Z";
    db.seed("missions", [{ id, user_id: "fiber-owner", status: "plan_ready", request_text: "x", plan, plan_public: customerPlanView(plan), created_at: ts, updated_at: ts, reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints }]);
    db.seed("credit_ledger", [{ id: "topup", user_id: "fiber-owner", delta: balance }]);
    const money = fakeMoneyClient({ balance });
    const client = { ...db, rpc: withAtomicMissionApproval(db, money).rpc };
    const res = await loadCustomerMission(client as never, { id, userId: "fiber-owner" });
    expect(res.ok).toBe(true);
    const aff = (res as any).view.affordability;
    expect(aff.mode).toBe("offer");
    expect(aff.offer.kind).toBe("count");
    expect(aff.offer.list).toMatchObject({ total: 30, fullPoints: plan.price.maxChargePoints });
    expect(money.ledger.filter((e) => e.type === "reserve")).toEqual([]);
    expect(JSON.stringify(customerPlanView(plan))).not.toContain("githubUsername");
  });

  it("MP2 (300, live shape): a 300-person list prices into a card (never a refusal), and its offer is a smaller first-K of the same list", () => {
    const r = validateAndPricePlan({ summary_ar: "حسابات لينكدإن لقائمة جيت هب.", stages: [{ key: "people", title_ar: "حسابات لينكدإن", endpoint_id: FIBER, expected_rows: 300, parent_key: null, deliver: true, columns: [{ key: "linkedin", title_ar: "لينكدإن" }], sample_rows: [{ id: "u0", linkedin: "https://linkedin.com/in/u0" }], measured_by: ["call_0001"] }] }, { ...lookup, requestText: "حوّل 300 حساب جيت هب إلى لينكدإن", holdCapPoints: 25_000 } as PlanLookup);
    const card = r.ok ? r.plan : (r as { overCapPlan?: PricedPlan }).overCapPlan;
    expect(card).toBeDefined();
    const preview = structuredClone(card!);
    expect(preview.stages[0].planned_rows).toBe(300);
    preview.stages[0].engine = { endpoint_id: FIBER, params: { people: people(300), outputType: "linkedin" }, cursor_param: null, map_code: "return []", map_file_id: "call_0001", parent_binding: null, list_input: { param: "people", total: 300, items: people(300) } } as never;
    const limit = Math.floor(preview.price.reservePoints / 3);
    const offer = affordableVersionOf(preview, limit)!;
    expect(offer).toMatchObject({ kind: "count" });
    expect(offer.count).toBeLessThan(300);
    expect(offer.plan.price.reservePoints).toBeLessThanOrEqual(limit);
    expect(offer.plan.stages[0].engine?.params.people).toEqual(people(offer.count));
  });

  it("MP2e counter-case: a plan without a list carries no list part in its offer", () => {
    const plan = listPlan();
    delete (plan.stages[0].engine as any).list_input;
    expect(cutListCopies(plan.stages)[0]).toBe(plan.stages[0]);
  });
});

describe("O-NOPLAN-PR2-FIX1 (HoCR G2 r1 P2-1, P2-2, P2-4, P2-5)", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("P2-1 (kills M1): sample a 30-person list (3 sent), map, propose expected_rows 3: the saved plan plans 30 and its recipe carries all 30 (read back from the list file)", async () => {
    const h = world(); // the request names no count, so only the list can lift expected_rows 3 to 30
    const tools = buildTools(h.ctx);
    const handler = (n: string) => tools.find((t) => t.name === n)!.handler;
    const sampled = await handler("treg_call")({ endpoint_id: FIBER, params: listParams(30), why: "sample the list" });
    expect(sampled.ok).toBe(true);
    expect(h.call.mock.calls[0][0].params?.people).toEqual(people(1)); // D-0688: the fiber sample sends 1
    const callId = String(sampled.call_id);
    // O-GH-LIST: a finished job's file is its rows array (the job result path output.data), not {data}
    const mapped: any = await handler("run_code")({ code: `return inputs.${callId}.map(r => ({ id: r.github, linkedin: r.linkedin, email: r.github + "@example.com" }))`, files: [callId] });
    expect(mapped.ok, JSON.stringify(mapped)).toBe(true);
    const proposed: any = await handler("propose_plan")({ summary_ar: "حسابات لينكدإن لقائمة جيت هب.", stages: [{ key: "people", title_ar: "حسابات لينكدإن", endpoint_id: FIBER, expected_rows: 3, parent_key: null, deliver: true, columns: [{ key: "linkedin", title_ar: "لينكدإن" }, { key: "email", title_ar: "البريد", kind: "work_email" }], measured_by: [callId], yield_from: mapped.output_id, sample_rows: [{ id: "u0", linkedin: "https://linkedin.com/in/u0" }] }] });
    expect(proposed.ok, JSON.stringify(proposed)).toBe(true);
    const plan = (await h.store.getMission(h.mission.id))!.plan as PricedPlan;
    expect(plan.stages[0].planned_rows).toBe(30);
    expect(plan.stages[0].engine?.params.people).toEqual(people(30));
    expect(plan.stages[0].engine?.list_input).toMatchObject({ param: "people", total: 30 });
  }, 30_000);

  it("P2-2 (kills M7): the llm planner's probe of a 300-person list sends the first 3; a short list and a non-list endpoint are sent as given", async () => {
    const tregCall = vi.fn(async (o: { endpoint_id: string; params: Record<string, unknown> }) => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 1, has_more: false, next_cursor: null, params: o.params }) as never);
    const store = createMemoryStore();
    const probe = plannerProbeOf({ catalog, store, mission: { id: "msn_probe" } as never, gateway: { tregCall } as never }, () => undefined);
    await probe(FIBER, listParams(300));
    expect(tregCall.mock.calls[0][0].params.people).toEqual(people(1)); // D-0688: the fiber sample sends 1
    await probe(FIBER, listParams(1)); // D-0688: the fiber's short list is 1 (S = 1)
    expect(tregCall.mock.calls[1][0].params.people).toEqual(people(1));
    const other = { query: "x", limit: 20 };
    await probe("anyapi.x.search.posts", other);
    expect(tregCall.mock.calls[2][0].params).toEqual(other);
  });

  const lookup30 = { call: (id: string) => (id === "call_0001" ? { id, endpointId: FIBER, ok: true, costUsd: 0.3, rows: 3, params: { outputType: "linkedin" } } : null) as never, evidenceText: () => "https://linkedin.com/in/u0", endpointAllowed: () => true, requestText: "حوّل 30 حساب جيت هب إلى لينكدإن" } as PlanLookup;
  function plan30(): PricedPlan {
    const r = validateAndPricePlan({ summary_ar: "حسابات لينكدإن لقائمة جيت هب.", stages: [{ key: "people", title_ar: "حسابات لينكدإن", endpoint_id: FIBER, expected_rows: 30, parent_key: null, deliver: true, columns: [{ key: "linkedin", title_ar: "لينكدإن" }], sample_rows: [{ id: "u0", linkedin: "https://linkedin.com/in/u0" }], measured_by: ["call_0001"] }] }, lookup30);
    if (!r.ok) throw new Error(r.issues.join("; "));
    const plan = structuredClone(r.plan);
    plan.stages[0].engine = { endpoint_id: FIBER, params: { people: people(30), outputType: "linkedin" }, cursor_param: null, map_code: "return []", map_file_id: "call_0001", parent_binding: null, list_input: { param: "people", total: 30, items: people(30) } } as never;
    return plan;
  }
  function wallet(plan: PricedPlan, balance: number) {
    const db = createMemoryDb();
    const id = "msn_fibertopup";
    const ts = "2026-12-20T10:00:00.000Z";
    db.seed("missions", [{ id, user_id: "fiber-owner", status: "plan_ready", request_text: "x", plan, plan_public: customerPlanView(plan), created_at: ts, updated_at: ts, reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints }]);
    db.seed("credit_ledger", [{ id: "topup", user_id: "fiber-owner", delta: balance }]);
    const money = fakeMoneyClient({ balance });
    const client = { ...db, rpc: withAtomicMissionApproval(db, money).rpc };
    const read = async () => { const r = await loadCustomerMission(client as never, { id, userId: "fiber-owner" }); if (!r.ok) throw new Error("read"); return (r as any).view; };
    const approve = (approvalVersion: unknown) => approveForCustomer(client as never, { id, userId: "fiber-owner", isGuest: false, emailVerified: true, approvalVersion } as never);
    const holds = () => money.ledger.filter((e) => e.type === "reserve").map((e) => -e.delta);
    return { read, approve, holds };
  }

  it("P2-4 must-pass: the card's top-up is the HOLD gap (not the price); topping up exactly that amount makes the full list approvable, and it holds the full reserve once", async () => {
    const plan = plan30();
    expect(plan.price.reservePoints).toBeGreaterThan(plan.price.maxChargePoints);
    const balance = Math.floor(plan.price.reservePoints / 3);
    const before = await wallet(plan, balance).read();
    const list = before.affordability.offer.list;
    expect(list).toMatchObject({ total: 30, fullPoints: plan.price.maxChargePoints, fullReservePoints: plan.price.reservePoints, topUpPoints: plan.price.reservePoints - balance });
    const after = wallet(plan, balance + list.topUpPoints);
    const ready = await after.read();
    expect(ready.affordability.mode).toBe("ready");
    expect(await after.approve(ready.approvalVersion)).toMatchObject({ ok: true, reservePoints: plan.price.reservePoints });
    expect(after.holds()).toEqual([plan.price.reservePoints]);
  });

  it("P2-4 counter-case: one point less than the shown top-up is still refused honestly (402, nothing held)", async () => {
    const plan = plan30();
    const balance = Math.floor(plan.price.reservePoints / 3);
    const list = (await wallet(plan, balance).read()).affordability.offer.list;
    const short = wallet(plan, balance + list.topUpPoints - 1);
    const view = await short.read();
    expect(view.affordability.mode).toBe("offer");
    expect(view.affordability.offer.list.topUpPoints).toBe(1);
    expect(await short.approve(view.approvalVersion)).toMatchObject({ ok: false, status: 402 });
    expect(short.holds()).toEqual([]);
  });

  it("P2-4: a full list that no top-up can approve (over the job cap) offers no top-up", async () => {
    const plan = plan30();
    vi.stubEnv("JOB_MAX_POINTS_CAP", String(plan.price.reservePoints - 1));
    const view = await wallet(plan, Math.floor(plan.price.reservePoints / 3)).read();
    expect(view.affordability.mode).toBe("offer");
    expect(view.affordability.offer.list.topUpPoints).toBeNull();
  });

  it("P2-4 card: the top-up link names the hold gap, the full hold and this version's hold are on the card; no top-up link when no top-up can approve", async () => {
    const plan = plan30();
    const balance = Math.floor(plan.price.reservePoints / 3);
    const render = (view: unknown) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view: view as never, isGuest: false, authoritative: true }));
    const view = await wallet(plan, balance).read();
    const html = render(view);
    expect(html).toContain(`اشحن ${pointsAr(plan.price.reservePoints - balance)} وشغّل`);
    expect(html).toContain(`يُحجز لها مؤقتًا ${pointsAr(plan.price.reservePoints)}`);
    expect(html).toContain(`الحجز المؤقت لهذه النسخة ${pointsAr(view.affordability.offer.reservePoints)}`);
    vi.stubEnv("JOB_MAX_POINTS_CAP", String(plan.price.reservePoints - 1));
    const capped = render(await wallet(plan, balance).read());
    expect(capped).not.toContain("agent-topup");
    expect(capped).toContain("المتاح الآن هو الخيار الأول");
  });
  it("P2-5: a list above 5,000 says in one line that only the first 5,000 run, at what price; within the cap, or edited below it, no line", async () => {
    const MISSION = "msn_fibercap";
    const store = createMemoryStore();
    const page = { data: people(3).map((p) => ({ github: p.githubUsername, linkedin: "x" })) };
    const MAP = "return inputs.call_0001.data.map(r => ({ id: r.github, linkedin: r.linkedin }))";
    await store.putFile(MISSION, "raw/call_0001.json", JSON.stringify(page), "application/json");
    await store.putFile(MISSION, "out/out_0001.json", JSON.stringify(page.data.map((r) => ({ id: r.github, linkedin: r.linkedin }))), "application/json");
    const row: CallRow = { id: `${MISSION}:call_0001`, mission_id: MISSION, phase: "planning", endpoint_id: FIBER, params_digest: {}, status: "ok", refused_reason: null, http_status: 200, rows_returned: 3, cost_usd: 0.3, estimate_usd: 0.3, provider_cost_id: null, storage_path: "raw/call_0001.json", duration_ms: 1 };
    const stage = { key: "people", title_ar: "حسابات لينكدإن", endpoint_id: FIBER, expected_rows: 5000, planned_rows: 5000, parent_key: null, deliver: true, columns: [], sample_rows: [], measured_by: ["call_0001"], measured_from_calls: ["call_0001"] };
    const specs = await deriveEngineSpecs({ summary_ar: "x", price: {}, stages: [stage] } as unknown as PricedPlan, { store, missionId: MISSION, catalog, calls: [row], codeRuns: new Map([["out_0001", { code: MAP, files: ["call_0001"] }]]), callParams: new Map([["call_0001", { people: people(3) }]]), listItems: new Map([["call_0001", { param: "people", items: people(6000) }]]), sandbox: runInSandbox } as never);
    const li = specs.get("people")!.list_input!;
    expect(li).toMatchObject({ total: 5000, given: 6000 });
    expect(li.items).toHaveLength(5000);
    const plan = { stages: [{ ...stage, engine: { list_input: li } }], price: { maxChargePoints: 4321 } };
    const lines = listCapLinesAr(plan);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("٥٬٠٠٠");
    expect(lines[0]).toContain("٦٬٠٠٠");
    expect(lines[0]).toContain(pointsAr(4321));
    expect(listCapLinesAr({ ...plan, stages: [{ ...plan.stages[0], planned_rows: 100 }] })).toEqual([]);
    expect(listCapLinesAr({ ...plan, stages: [{ ...plan.stages[0], engine: { list_input: { total: 300 } } }] })).toEqual([]);
    const real = plan30();
    real.stages[0].engine!.list_input = { ...real.stages[0].engine!.list_input!, given: 31 };
    expect(listCapLinesAr(real)).toHaveLength(1);
    expect(customerPlanView(real).notes_ar).toContain(listCapLinesAr(real)[0]);
    delete real.stages[0].engine!.list_input!.given;
    expect(customerPlanView(real).notes_ar ?? []).not.toContain("لا يدخل في هذه المهمة");
  });
});
