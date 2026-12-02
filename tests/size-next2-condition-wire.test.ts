import { describe, expect, it } from "vitest";
import { conditionWireMisses, type SizeStage } from "../src/lib/agentMission/sizeWire";
import { declaredConditionInputsOf, declaredSizeInputOf, loadTregCatalog } from "../src/lib/treg/catalog";
import { declaredInputsText, wireIssueText, wireNoteText } from "../src/lib/agentMission/wireText";
import { conditionProofsOf, sizeCardOf } from "../agent/src/sizeEnforce";
import { buildTools, type RunState, type ToolContext } from "../agent/src/tools";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { runPlanning } from "../agent/src/runMission";
import { fakeRecorder, NOT_ADMIN, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { conditionNotSureLineAr, withCardAudit, type PlannerModel } from "../agent/src/cardAudit";
import { createGateway } from "../agent/src/gateway";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { LLM_PLANNER_SETTING_KEY } from "../agent/src/llmPlanner/planner";
import { REQUESTED_CONDITIONS_PATH } from "../agent/src/companyPeopleRecovery";
import type { RequestedCondition } from "../agent/src/companyPeopleRecovery";

const ARK_ID = "aiark.companies.search";
const ARK_OK_SIZE = { account: { employeeSize: [{ start: 51, end: 200 }], location: { any: { include: ["Egypt"] } }, industries: { any: { include: { content: ["software development"] } } } } };

const stage = (over: Partial<SizeStage> & { key: string; endpoint_id: string }): SizeStage => ({ deliver: true, parent_key: null, ...over });
const cond = (key: string, values: string[], said?: string): RequestedCondition => ({ key, label_ar: key, values, ...(said ? { said } : {}) });

describe("DT-20261202-size-next2 RC1: conditionWireMisses (W-1..W-5, W-8)", () => {
  it("W-1: aiark primary with account.industry.any.include instead of declared path -> 1 miss with sentNear", () => {
    const stages = [stage({
      key: "companies",
      endpoint_id: ARK_ID,
      engine: { params: { account: { location: { any: { include: ["Egypt"] } }, industry: { any: { include: ["software development"] } } } } },
    })];
    const misses = conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({
      stage: "companies",
      endpoint: ARK_ID,
      via: "primary",
      kind: "industry",
      path: ["account", "industries", "any", "include", "content"],
      reason: "missing",
    });
    expect(misses[0].sentNear).toContain("account.industry.any.include");
  });

  it("W-2: aiark primary with declared paths -> 0 misses", () => {
    const stages = [stage({ key: "companies", endpoint_id: ARK_ID, engine: { params: ARK_OK_SIZE } })];
    expect(conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf)).toEqual([]);
  });

  it("W-3: declared string_list given a string -> reason wrong_type", () => {
    const stages = [stage({
      key: "companies",
      endpoint_id: ARK_ID,
      engine: { params: { account: { location: { any: { include: "Egypt" } }, industries: { any: { include: { content: ["software development"] } } } } } },
    })];
    const misses = conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ kind: "location", reason: "wrong_type" });
  });

  it("W-4: endpoint with no condition_inputs (tomba) -> 0 misses", () => {
    const stages = [stage({ key: "companies", endpoint_id: "tomba.companies.search.reveal", engine: { params: { query: "software" } } })];
    expect(conditionWireMisses(stages, ["location", "industry", "city"], declaredConditionInputsOf)).toEqual([]);
  });

  it("W-5: kind not declared by endpoint (predictleads has no city) -> 0 misses", () => {
    const stages = [stage({ key: "companies", endpoint_id: "predictleads.companies.discover", engine: { params: { sizes: ["51-200"] } } })];
    expect(conditionWireMisses(stages, ["city"], declaredConditionInputsOf)).toEqual([]);
  });

  it("W-8: alternative recipe missing location path -> miss via alternative 0", () => {
    const stages = [stage({
      key: "companies",
      endpoint_id: ARK_ID,
      engine: {
        params: ARK_OK_SIZE,
        alternatives: [{ endpoint_id: ARK_ID, params: { account: { industries: { any: { include: { content: ["software development"] } } } } } }],
      },
    })];
    const misses = conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ via: "alternative 0", kind: "location", reason: "missing" });
  });

  it("W-7: wireIssueText combines sizeIssue and condition misses, and returns null when both are empty", () => {
    expect(wireIssueText(null, [])).toBeNull();
    const misses = conditionWireMisses(
      [stage({ key: "companies", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt"] } } } } } })],
      ["location", "industry"],
      declaredConditionInputsOf,
    );
    const joined = wireIssueText("size issue here.", misses);
    expect(joined).toContain("size issue here.");
    expect(joined).toContain("Also:");
    expect(joined).toContain("account.industries.any.include.content");
  });
});

describe("DT-20261202-size-next2 RC1-proof: conditionProofsOf + sizeCardOf (CP-0..CP-13, SC-1)", () => {
  it("CP-0: conditionProofsOf is exported", () => {
    expect(typeof conditionProofsOf).toBe("function");
  });

  it("CP-1: aiark location ['Egypt'] vs customer Egypt -> location confirmed", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: true, why: "confirmed" }]);
  });

  it("CP-2: industry ['software development'] vs 'Software Development' -> confirmed", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { industries: { any: { include: { content: ["software development"] } } } } } } })];
    const proofs = conditionProofsOf([cond("industries", ["Software Development"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "industry", confirmed: true, why: "confirmed" }]);
  });

  it("CP-3: industry missing at declared path -> why: missing", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { industry: { any: { include: ["Software Development"] } } } } } })];
    const proofs = conditionProofsOf([cond("industries", ["Software Development"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "industry", confirmed: false, why: "missing" }]);
  });

  it("CP-4: shared path location ['Egypt'] vs customer city Riyadh + country Saudi Arabia -> both value_mismatch", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"]), cond("headquarters_countries", ["Saudi Arabia"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([
      { kind: "city", confirmed: false, why: "value_mismatch" },
      { kind: "location", confirmed: false, why: "value_mismatch" },
    ]);
  });

  it("CP-5: shared path location ['Riyadh'] vs customer city Riyadh + country Saudi Arabia -> both confirmed", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Riyadh"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"]), cond("headquarters_countries", ["Saudi Arabia"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([
      { kind: "city", confirmed: true, why: "confirmed" },
      { kind: "location", confirmed: true, why: "confirmed" },
    ]);
  });

  it("CP-6: shared path location ['Saudi Arabia'] vs customer city Riyadh + country Saudi Arabia -> location confirmed, city value_mismatch", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Saudi Arabia"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"]), cond("headquarters_countries", ["Saudi Arabia"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([
      { kind: "city", confirmed: false, why: "value_mismatch" },
      { kind: "location", confirmed: true, why: "confirmed" },
    ]);
  });

  it("CP-7: predictleads with city asked -> undeclared", () => {
    const stages = [stage({ key: "c", endpoint_id: "predictleads.companies.discover", engine: { params: { sizes: ["51-200"] } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "city", confirmed: false, why: "undeclared" }]);
  });

  it("CP-8: superset location ['Egypt', 'Jordan'] vs customer Egypt -> value_mismatch", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt", "Jordan"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "value_mismatch" }]);
  });

  it("CP-9: stored condition without values -> no_customer_value", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: ARK_OK_SIZE } })];
    const proofs = conditionProofsOf([cond("headquarters_countries", [])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "no_customer_value" }]);
  });

  it("CP-10: alternative recipe without path while primary has it -> not confirmed", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: ARK_ID,
      engine: {
        params: ARK_OK_SIZE,
        alternatives: [{ endpoint_id: ARK_ID, params: { account: { employeeSize: [{ start: 51, end: 200 }] } } }],
      },
    })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "missing" }]);
  });

  it("CP-11 (G2): enrichlayer with seeded next_token unconfirms all asked kinds with query_override", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: "enrichlayer.companies.search",
      engine: { params: { country: "EG", city: "Cairo", industry: "Software Development", employee_count_min: "51", employee_count_max: "200", next_token: "seed" } },
    })];
    const proofs = conditionProofsOf(
      [cond("headquarters_countries", ["Egypt"]), cond("headquarters_cities", ["Cairo"]), cond("industries", ["Software Development"])],
      stages,
      declaredConditionInputsOf,
      declaredSizeInputOf,
    );
    expect(proofs).toEqual([
      { kind: "location", confirmed: false, why: "query_override" },
      { kind: "city", confirmed: false, why: "query_override" },
      { kind: "industry", confirmed: false, why: "query_override" },
    ]);
  });

  it("CP-12 (G2 control): enrichlayer without next_token confirms matching conditions", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: "enrichlayer.companies.search",
      engine: { params: { country: "EG", city: "Cairo", industry: "Software Development", employee_count_min: "51", employee_count_max: "200" } },
    })];
    const proofs = conditionProofsOf(
      [cond("headquarters_countries", ["Egypt"]), cond("headquarters_cities", ["Cairo"]), cond("industries", ["Software Development"])],
      stages,
      declaredConditionInputsOf,
      declaredSizeInputOf,
    );
    expect(proofs).toEqual([
      { kind: "location", confirmed: true, why: "confirmed" },
      { kind: "city", confirmed: true, why: "confirmed" },
      { kind: "industry", confirmed: true, why: "confirmed" },
    ]);
  });

  it("CP-13 (G2): seeded next_token only in engine.sources[0] -> all kinds query_override", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: "enrichlayer.companies.search",
      engine: {
        params: { country: "EG", employee_count_min: "51", employee_count_max: "200" },
        sources: [{ params: { country: "EG", employee_count_min: "51", employee_count_max: "200", next_token: "seed" } }],
      },
    })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "query_override" }]);
  });

  it("SC-1: sizeCardOf(..., declaredConditionInputsOf) populates openConditions; omitted without arg", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { employeeSize: [{ start: 51, end: 200 }], location: { any: { include: ["Egypt"] } } } } } })];
    const conditions = [
      cond("company_size", ["51-200"], "من ٥١ لـ٢٠٠ موظف"),
      cond("headquarters_countries", ["Egypt"]),
      cond("industries", ["Software Development"]),
    ];
    const withoutInputs = sizeCardOf(conditions, ["من ٥١ لـ٢٠٠ موظف"], stages, declaredSizeInputOf);
    expect(withoutInputs).not.toBeNull();
    expect("openConditions" in withoutInputs!).toBe(false);

    const withInputs = sizeCardOf(conditions, ["من ٥١ لـ٢٠٠ موظف"], stages, declaredSizeInputOf, () => undefined, () => undefined, declaredConditionInputsOf);
    expect(withInputs?.openConditions).toEqual(["industry"]);
  });

  it("SC-2 (G2): CP-11 seeded cursor stages through sizeCardOf + withCardAudit show all condition lines across skipped/applied/outage; CP-12 shows none", async () => {
    const catalog = loadTregCatalog();
    const seededStages = [stage({
      key: "companies",
      endpoint_id: "enrichlayer.companies.search",
      engine: { params: { country: "EG", city: "Cairo", industry: "Software Development", employee_count_min: "51", employee_count_max: "200", next_token: "seed" } },
    })];
    const cleanStages = [stage({
      key: "companies",
      endpoint_id: "enrichlayer.companies.search",
      engine: { params: { country: "EG", city: "Cairo", industry: "Software Development", employee_count_min: "51", employee_count_max: "200" } },
    })];
    const conditions = [
      cond("company_size", ["51-200"], "من ٥١ لـ٢٠٠ موظف"),
      cond("headquarters_countries", ["Egypt"]),
      cond("headquarters_cities", ["Cairo"]),
      cond("industries", ["Software Development"]),
    ];
    (conditions[0] as any).said_values = ["51 to 200"];
    const seededCard = sizeCardOf(conditions, ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"], seededStages, declaredSizeInputOf, () => undefined, () => undefined, declaredConditionInputsOf);
    expect(seededCard?.openConditions).toEqual(["location", "city", "industry"]);
    const basePlan: any = {
      summary_ar: "شركات برمجيات في القاهرة.",
      stages: [{ key: "companies", title_ar: "شركات", endpoint_id: "enrichlayer.companies.search", expected_rows: 10, deliver: true, columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [{ name: "A" }] }],
    };
    const expectedLines = (["location", "city", "industry"] as const).map(conditionNotSureLineAr);
    const skipped = await withCardAudit({ plan: basePlan, said: ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"], model: undefined, catalog, size: seededCard as any });
    for (const l of expectedLines) expect(skipped.plan.unconfirmed_ar).toContain(l);

    const applied = await withCardAudit({ plan: basePlan, said: ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"], model: (async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: 0.001 })) as PlannerModel, catalog, size: seededCard as any });
    for (const l of expectedLines) expect(applied.plan.unconfirmed_ar).toContain(l);

    const outage = await withCardAudit({ plan: basePlan, said: ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"], model: (async () => null) as PlannerModel, catalog, size: seededCard as any });
    for (const l of expectedLines) expect(outage.plan.unconfirmed_ar).toContain(l);

    const controlCard = sizeCardOf(conditions, ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"], cleanStages, declaredSizeInputOf, () => undefined, () => undefined, declaredConditionInputsOf);
    expect(controlCard?.openConditions).toEqual([]);
    const control = await withCardAudit({ plan: basePlan, said: ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"], model: undefined, catalog, size: controlCard as any });
    expect("unconfirmed_ar" in control.plan).toBe(false);
  });
});

describe("DT-20261202-size-next2 RC1 tools + runMission wiring (T-1..T-6)", () => {
  const catalog = loadTregCatalog();

  function makeToolCtx(over: Partial<ToolContext> = {}) {
    const store = createMemoryStore();
    const mission = newMission({ id: "msn_wire_test", user_id: "u1", request_text: "عايز ١٠ شركات برمجيات في مصر", status: "planning" });
    store.missions.set(mission.id, mission as never);
    const rec = fakeRecorder({ dailyCapUsd: 5 });
    const logs: string[] = [];
    let callCount = 0;
    const state: RunState = { spentUsd: 0, calls: 0, samples: new Map(), ranking: [], tried: new Set(), skipped: [], callParams: new Map() };
    const money = fakeMoneyClient();
    const budget = createJobCallBudget({ ceilingUsd: 1, spentUsd: 0 });
    const gateway = createGateway({
      phase: "planning",
      missionId: mission.id,
      userId: mission.user_id,
      jobId: null,
      store,
      client: money.client,
      catalog,
      access: NOT_ADMIN,
      budget,
      stageBudget: { stages: 2, budgetUsd: 1 },
      defaultPurpose: mission.request_text,
      recorder: rec.recorder,
      commit: rec.commit,
      call: (async () => {
        callCount += 1;
        return tregResult({ items: [{ id: "c1", name: "Acme", website: "https://acme.example", country: "EG" }] }, 0.001);
      }) as never,
      providerKey: (async () => "fake-key") as never,
      counter: { seq: 0 },
    } as never);
    const ctx: ToolContext = {
      phase: "planning",
      mission: mission as never,
      plan: null,
      store,
      gateway,
      web: { contextDev: false, firecrawl: false },
      webAvailable: false,
      catalog,
      access: NOT_ADMIN,
      state,
      sandbox: { runCode: async () => ({ ok: true, stdout: "", stderr: "" }) } as never,
      log: (s) => logs.push(s),
      pricingSettings: undefined,
      stats: new Map(),
      now: Date.now(),
      conditionKinds: ["location", "industry"],
      ...over,
    };
    return { ctx, state, logs, getCallCount: () => callCount };
  }

  it("T-1 & T-2: treg_call on aiark missing industry adds wire_note (and still makes the call); tomba gets no wire_note", async () => {
    const { ctx, getCallCount } = makeToolCtx({ conditionKinds: ["industry"] });
    const tregCall = buildTools(ctx).find((t) => t.name === "treg_call")!;
    const r1: any = await tregCall.handler({ endpoint_id: ARK_ID, params: { page: 1, size: 10, account: { location: { any: { include: ["Egypt"] } } } }, purpose: "sample" });
    expect(getCallCount(), JSON.stringify(r1)).toBe(1);
    const expectedMisses = conditionWireMisses([{ key: "sample", endpoint_id: ARK_ID, deliver: true, parent_key: null, engine: { params: { account: { location: { any: { include: ["Egypt"] } } } } } }], ["industry"], declaredConditionInputsOf);
    expect(r1.wire_note).toBe(wireNoteText(expectedMisses));
    expect(r1.wire_note).toContain("account.industries.any.include.content");

    const r2: any = await tregCall.handler({ endpoint_id: "tomba.companies.search.reveal", params: { query: "software" }, purpose: "sample" });
    expect(getCallCount()).toBe(2);
    expect(r2.wire_note).toBeUndefined();
  });

  it("T-3: catalog_search hit for aiark carries declared_inputs === declaredInputsText(id); tomba has none", async () => {
    const { ctx } = makeToolCtx();
    const search = buildTools(ctx).find((t) => t.name === "catalog_search")!;
    const res: any = await search.handler({ words: ["companies", "aiark"], platform: "companies", limit: 10 });
    const arkHit = res.hits.find((h: any) => h.id === ARK_ID);
    expect(arkHit, JSON.stringify(res.hits.map((h: any) => h.id))).toBeDefined();
    expect(arkHit?.declared_inputs).toBe(declaredInputsText(ARK_ID));
    const tombaHit = res.hits.find((h: any) => h.id === "tomba.companies.search.reveal");
    if (tombaHit) expect(tombaHit.declared_inputs).toBeUndefined();
  });

  it("T-4: propose_plan with no size asked and missing industry fires one send-back (wire_enforce_reject) using wireIssueText; second propose accepted", async () => {
    const { ctx, logs } = makeToolCtx({ conditionKinds: ["location", "industry"] });
    const tools = buildTools(ctx);
    const tregCall = tools.find((t) => t.name === "treg_call")!;
    const propose = tools.find((t) => t.name === "propose_plan")!;
    await tregCall.handler({ endpoint_id: ARK_ID, params: { page: 1, size: 10, account: { location: { any: { include: ["Egypt"] } } } }, purpose: "sample" });
    const badPlan = {
      summary_ar: "شركات برمجيات في مصر.",
      stages: [{
        key: "companies",
        title_ar: "شركات برمجيات",
        endpoint_id: ARK_ID,
        expected_rows: 10,
        parent_key: null,
        deliver: true,
        columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع" }, { key: "country", title_ar: "الدولة" }],
        sample_rows: [{ id: "c1", name: "Acme", website: "https://acme.example", country: "EG" }],
        measured_by: ["call_0001"],
      }],
    };
    const r1: any = await propose.handler(badPlan);
    expect(r1.ok).toBe(false);
    expect(r1.error, JSON.stringify(r1)).toContain("not accepted yet");
    expect(logs.some((l) => l.startsWith("wire_enforce_reject "))).toBe(true);
    expect(r1.issues[0]).toContain("account.industries.any.include.content");
    expect(r1.issues[0]).toContain("the recipe misses declared condition input paths:");

    const r2: any = await propose.handler(badPlan);
    expect(r2.ok).toBe(true);
  });

  it("T-5 (A4): non-size request with wire send-back then silent model end stores fallback plan as plan_ready without nudge loop", async () => {
    const store = createMemoryStore();
    const m = newMission({ id: "msn_t5", user_id: "u1", request_text: "عايز ١٠ شركات برمجيات في مصر", status: "planning" });
    store.missions.set(m.id, m as never);
    const rec = fakeRecorder({ dailyCapUsd: 5 });
    const badArgs = { page: 1, size: 10, account: { location: { any: { include: ["Egypt"] } } } };
    const planArgs = {
      summary_ar: "شركات برمجيات في مصر.",
      stages: [{
        key: "companies",
        title_ar: "شركات برمجيات",
        endpoint_id: ARK_ID,
        expected_rows: 10,
        parent_key: null,
        deliver: true,
        columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع" }, { key: "country", title_ar: "الدولة" }],
        sample_rows: [{ id: "c1", name: "Acme", website: "https://acme.example", country: "EG" }],
        measured_by: ["call_0001"],
      }],
    };
    const conds = [
      { key: "headquarters_countries", values: ["Egypt"] },
      { key: "industries", values: ["Software Development"] },
    ];
    const mkPlannerModel = () => (async ({ tool }: { tool: { name: string } }) => {
      if (tool.name === UNDERSTAND_TOOL) return { input: { summary_ar: "شركات", steps: [{ key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 10, all: false }, search_terms: ["برمجيات"], country: "مصر" }] }, costUsd: 0.001 };
      if (tool.name === "requested_conditions") return { input: { conditions: conds }, costUsd: 0 };
      return null;
    }) as never;

    const money = fakeMoneyClient();
    store.settings[LLM_PLANNER_SETTING_KEY] = true;
    await store.putFile(m.id, REQUESTED_CONDITIONS_PATH, JSON.stringify({ conditions: conds }), "application/json");
    const driver = createFakeDriver([
      { tool: "catalog_search", args: { words: ["companies"], platform: "companies" } },
      { tool: "treg_call", args: { endpoint_id: ARK_ID, params: badArgs, purpose: "sample" } },
      { tool: "propose_plan", args: planArgs },
    ]);
    await runPlanning({
      store,
      client: money.client,
      catalog,
      driver,
      recorder: rec.recorder,
      commit: rec.commit,
      call: (async () => tregResult({ items: [{ id: "c1", name: "Acme", website: "https://acme.example", country: "EG" }] }, 0.001)) as never,
      models: { planning: "fake", execution: "fake" },
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
      readMissionWords: async () => ({ current: ["عايز ١٠ شركات برمجيات في مصر"], earlier: [] }),
      plannerModel: mkPlannerModel(),
    }, m as never);
    const saved = store.missions.get(m.id)!;
    expect(saved.status, JSON.stringify({ error: saved.error, events: store.events })).toBe("plan_ready");
    expect(saved.error).toBeNull();
    expect(saved.plan).toBeTruthy();
  });

  it("T-6 (A4): after wire send-back, resample hitting planning budget stores fallback plan without extra provider call", async () => {
    const store = createMemoryStore();
    const m = newMission({ id: "msn_t6", user_id: "u1", request_text: "عايز ١٠ شركات برمجيات في مصر", status: "planning" });
    store.missions.set(m.id, m as never);
    const rec = fakeRecorder({ dailyCapUsd: 5 });
    let calls = 0;
    const conds = [
      { key: "headquarters_countries", values: ["Egypt"] },
      { key: "industries", values: ["Software Development"] },
    ];
    store.settings[LLM_PLANNER_SETTING_KEY] = true;
    await store.putFile(m.id, REQUESTED_CONDITIONS_PATH, JSON.stringify({ conditions: conds }), "application/json");
    const planArgs = {
      summary_ar: "شركات برمجيات في مصر.",
      stages: [{
        key: "companies",
        title_ar: "شركات برمجيات",
        endpoint_id: ARK_ID,
        expected_rows: 10,
        parent_key: null,
        deliver: true,
        columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع" }, { key: "country", title_ar: "الدولة" }],
        sample_rows: [{ id: "c1", name: "Acme", website: "https://acme.example", country: "EG" }],
        measured_by: ["call_0001"],
      }],
    };
    const money = fakeMoneyClient();
    const driver = createFakeDriver([
      { tool: "catalog_search", args: { words: ["companies"], platform: "companies" } },
      { tool: "treg_call", args: { endpoint_id: ARK_ID, params: { page: 1, size: 10, account: { location: { any: { include: ["Egypt"] } } } }, purpose: "sample" } },
      { tool: "propose_plan", args: planArgs },
      { tool: "treg_call", args: { endpoint_id: ARK_ID, params: ARK_OK_SIZE, purpose: "sample" } },
    ]);
    await runPlanning({
      store,
      client: money.client,
      catalog,
      driver,
      recorder: rec.recorder,
      commit: rec.commit,
      call: (async () => {
        calls += 1;
        return tregResult({ items: [{ id: "c1", name: "Acme", website: "https://acme.example", country: "EG" }] }, 0.049);
      }) as never,
      models: { planning: "fake", execution: "fake" },
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
      readMissionWords: async () => ({ current: ["عايز ١٠ شركات برمجيات في مصر"], earlier: [] }),
      plannerModel: (async ({ tool }: { tool: { name: string } }) => {
        if (tool.name === UNDERSTAND_TOOL) return { input: { summary_ar: "شركات", steps: [{ key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 10, all: false }, search_terms: ["برمجيات"], country: "مصر" }] }, costUsd: 0.001 };
        if (tool.name === "requested_conditions") return { input: { conditions: conds }, costUsd: 0 };
        return null;
      }) as never,
    }, m as never);
    const saved = store.missions.get(m.id)!;
    expect(saved.status, JSON.stringify({ error: saved.error, events: store.events })).toBe("plan_ready");
    expect(calls).toBe(1);
  });
});
