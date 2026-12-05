import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay } from "./helpers/agentReplay";
import { COMPANIES, PEOPLE, ccolumns, companiesPage, columnsOf, linkedinOf, pcolumns, peopleAnswer, why } from "./helpers/a1World";
import { firstOutputId } from "./helpers/agentRelevance";
import { dispatcher } from "./helpers/g1World";
import { callIds, lastOutputId } from "./helpers/agentFakeWorld";
import type { Results } from "./helpers/agentFakeWorld";
import type { FakeStep } from "../agent/src/fakeDriver";
import type { PlannerModel } from "../agent/src/llmPlanner/planner";
import { SIZE_REQUEST } from "./helpers/routeCardFixtures";
import { answers, planFlow } from "./helpers/routeCardFlow";

/**
 * S1 (separable; DROP THIS FILE with the S1 hunks of tools.ts and plan.ts when #735 or #737 is merged first — both carry their own version of it): a size condition is not people.
 */
import { askedPerParent, planningDecidedNoPeople, PEOPLE_DROPPED_NOTE_AR, BEST_EFFORT_NOTE_AR, CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR } from "../agent/src/tools";
import { OUTAGE_LINE_AR } from "../agent/src/cardAudit";
import { newestCustomerWords } from "../src/lib/agentMission/customerWords";
import { isPeopleNoun } from "../src/lib/agentMission/childSources";
import { newMission } from "../agent/src/memoryStore";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities";
import { LLM_PLANNER_SETTING_KEY } from "../src/lib/agentMission/llmPlannerFlag";
import { runPlanning } from "../agent/src/runMission";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { createMemoryStore } from "../agent/src/memoryStore";
import { fakeRecorder, NOT_ADMIN, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { SECTOR_WORLD } from "./helpers/g1World";
import { seedCountConfirmation } from "./helpers/countSeed";

describe("P1 — once the planning model read the request and found no people, an implied people step read from the words is dropped; every other case is as on main", () => {
  const peopleIn = (ctx: Parameters<typeof askedPerParent>[0], text: string) => askedPerParent(ctx, text).filter((q) => isPeopleNoun(q.noun ?? ""));
  const DECIDED = { plannerUnderstanding: {} };
  it("P1a the exact size request: on main the words imply a people step; with the planner's «no people» they do not", () => {
    expect(peopleIn({}, SIZE_REQUEST).length).toBeGreaterThan(0);
    expect(peopleIn({}, SIZE_REQUEST).every((q) => q.implied === true)).toBe(true);
    expect(planningDecidedNoPeople(DECIDED)).toBe(true);
    expect(peopleIn(DECIDED, SIZE_REQUEST)).toEqual([]);
  });
  it("P1b counters: the planner understood the people (understoodPeople), a companies-only recovery, a recovery retry, or no planner → the words count exactly as on main", () => {
    for (const ctx of [{ plannerUnderstanding: {}, understoodPeople: { noun_ar: "مديرين" } }, { plannerUnderstanding: {}, forceCompaniesOnly: true }, { plannerUnderstanding: {}, isRecoveryRetry: true }, {}]) {
      expect(planningDecidedNoPeople(ctx)).toBe(false);
      expect(peopleIn(ctx, SIZE_REQUEST).length).toBeGreaterThan(0);
    }
  });
  it("P1c an EXPLICIT people ask in the words is never dropped (OP2a: «ومن كل شركة ٢ مديرين»)", () => {
    const explicit = "عايز ١٠ شركات تسويق في مصر من ٥١ لـ٢٠٠ موظف ومن كل شركة ٢ مديرين";
    expect(peopleIn(DECIDED, explicit).some((q) => q.implied !== true)).toBe(true);
  });
});

const E5_REQUEST = "عايز ٣ شركات كهروميكانيكا في مصر من ٥١ لـ٢٠٠ موظف";
const SIZE_QUOTE = "من ٥١ لـ٢٠٠ موظف";
const SIZE_CLAIM = "الشركات خارج نطاق ٥١ لـ٢٠٠ موظف تُستبعد";
const sizeFlow = (): FakeStep[] => planFlow().map((step) => step.tool !== "propose_plan" ? step : { ...step, args: (res: Results) => {
  const a = (step.args as (r: Results) => any)(res);
  return { ...a, assumptions_ar: ["الهدف في مصر", SIZE_CLAIM], stages: a.stages.map((st: any) => ({ ...st, columns: [...st.columns.filter((c: any) => c.key !== "revenue"), ...columnsOf(["employees", "عدد الموظفين"])] })) };
} }).map((step) => step.tool !== "run_code" ? step : { ...step, args: (r: Results) => { const a = (step.args as (r: Results) => any)(r); return { ...a, code: a.code.replace("revenue: 3", "employees: 22") }; } });
/** The planner read the request, put it on the company path and found NO people in it (a size condition is not people). */
const plannerOf = (seen: string[]): PlannerModel => async ({ tool, user }) => {
  if (tool.name === "request_plan") return { input: { decision: "plan", understanding_ar: "ثلاث شركات كهروميكانيكا في مصر", accepts_available: false, missing: [], assumptions_ar: [],
    steps: [{ key: "companies", title_ar: "شركات الكهروميكانيكا", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 3, all: false }, search_terms: ["electromechanical"] }],
    people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] } }, costUsd: 0.001 };
  if (tool.name === "card_audit") { seen.push(user); return { input: { conditions: [{ quote: SIZE_QUOTE, column: "employees", kind: "between", min: 51, max: 200 }], claim_lines: [user.split("\n").filter((l) => /^\d+: /.test(l)).findIndex((l) => l.includes("تُستبعد"))] }, costUsd: 0.004 }; }
  return null;
};

describe("the exact size request on the old path (S1 + the audit)", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-29T10:00:00Z"), shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });
  it("E5 the planner found no people: «من ٥١ لـ٢٠٠ موظف» is not a people step (the plan is accepted), and the card's claim about the range leaves it for the honest line", async () => {
    const seen: string[] = [];
    const r = await replay({ request: E5_REQUEST, planning: sizeFlow(), execution: () => [], answers: answers() as any, deps: (b: any) => ({
      ...b,
      readMissionWords: async (missionId: string, userId: string) => {
        const { data } = await b.client.from("messages").select("plan,created_at").eq("user_id", userId).eq("role", "assistant").order("created_at", { ascending: false }).limit(20);
        return newestCustomerWords(Array.isArray(data) ? data.filter((m: any) => m?.plan?.agentMissionId === missionId) : []);
      },
      plannerModel: plannerOf(seen),
    }), stopAfterPlan: true } as any);
    const plan = r.mission.plan as any;
    expect(plan.stages.map((st: any) => st.parent_key)).toEqual([null]);
    expect(seen).toHaveLength(1);
    expect(plan.assumptions_ar ?? []).not.toContain(SIZE_CLAIM);
    expect(plan.notes_ar).toContain(`شرط «${SIZE_QUOTE}»: مش متأكدين منه ولا نقدر نضمنه.`);
  });

  it("D-0351 S-1: «معاهم صناع القرار» with planner missing people NEVER yields a silent companies-only card (shows PEOPLE_DROPPED_NOTE_AR or asks closed question)", async () => {
    const req = "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا ومعاهم صناع القرار";
    // DT-20261205-size-one-pr FIX 1 (P0-3, CTO c2f311f9): the fixture's model proposes 3 of the proven 5 with no reason → the count question, no card, nothing held (never scaled up to 5)
    let shortStore: ReturnType<typeof createMemoryStore> | null = null;
    await expect(replay({ request: req, planning: planFlow(), execution: () => [], answers: answers() as any, makeStore: () => (shortStore = createMemoryStore()), deps: (b: any) => ({ ...b, plannerModel: plannerOf([]) }), stopAfterPlan: true } as any)).rejects.toThrow(/status needs_input/);
    const short = [...shortStore!.missions.values()].find((x) => x.request_text === req)!;
    expect(short.status).toBe("needs_input");
    expect(short.question_ar).toMatch(/٥/);
    expect(short.plan ?? null).toBeNull();
    expect(Number(short.reserved_points ?? 0)).toBe(0);
    // the original purpose (sibling): the same companies-only proposal at the full proven 5 → PEOPLE_DROPPED_NOTE_AR must appear
    const fullFlow = planFlow().map((step) => step.tool !== "propose_plan" ? step : { ...step, args: (res: Results) => { const a = (step.args as (r: Results) => any)(res); return { ...a, stages: a.stages.map((st: any) => (st.key === "companies" ? { ...st, expected_rows: 5 } : st)) }; } });
    const rCo = await replay({ request: req, planning: fullFlow, execution: () => [], answers: answers() as any, deps: (b: any) => ({ ...b, plannerModel: plannerOf([]) }), stopAfterPlan: true } as any);
    const planCo = rCo.mission.plan as any;
    expect(planCo.stages.map((s: any) => s.key)).toEqual(["companies"]);
    expect(planCo.assumptions_ar ?? []).toContain(PEOPLE_DROPPED_NOTE_AR);

    // When model proposes people stage -> closed conflict question (0 money), never silent companies-only
    const twoStage: FakeStep[] = [
      { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
      { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "electromechanical", page: 1 }, why } },
      { tool: "run_code", args: (res: Results) => ({ code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(res)[0]] }) },
      { tool: "treg_call", args: { endpoint_id: PEOPLE, params: { company_linkedin_url: linkedinOf("orascom-em"), cascade: [{ include_title: ["CEO"] }], max_results: 10 }, why } },
      { tool: "run_code", args: (res: Results) => ({ code: `return inputs.${callIds(res)[1]}.results.map(r => ({ id: r.person.linkedin_url, full_name: r.person.full_name, job_title: r.person.experiences[0].job_title, company: r.person.experiences[0].company_name, linkedin: r.person.linkedin_url }))`, files: [callIds(res)[1]] }) },
      {
        tool: "propose_plan",
        args: (res: Results) => ({
          summary_ar: "ستحصل على ٥ شركات ومع كل شركة صانع قرار.",
          stages: [
            { key: "companies", title_ar: "شركات الكهروميكانيكا في مصر", endpoint_id: COMPANIES, expected_rows: 5, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(res)[0]], yield_from: firstOutputId(res) },
            {
              key: "people",
              title_ar: "صناع القرار",
              endpoint_id: PEOPLE,
              expected_rows: 5,
              parent_key: "companies",
              per_parent_rows: 1,
              deliver: true,
              columns: pcolumns.filter((c) => !c.kind),
              measured_by: [callIds(res)[1]],
              sample_rows: [{ id: "https://www.linkedin.example/in/orascom-em-0", full_name: "Hossam orascom", job_title: "Site Engineer", company: "orascom-em co", linkedin: "https://www.linkedin.example/in/orascom-em-0" }],
            },
          ],
        }),
      },
    ];
    const store = createMemoryStore();
    Object.assign(store.settings, { [CAPABILITY_DISCOVERY_FLAG_KEY]: false, [LLM_PLANNER_SETTING_KEY]: true });
    const m = newMission({ id: "msn_s1_decision_makers", user_id: "usr-1", status: "planning", request_text: req });
    store.missions.set(m.id, m);
    // DT-20261205-size-one-pr (D-0468): the count is confirmed before this world (its subject is the people conflict)
    await seedCountConfirmation(store, m.id, req, { companies: 5 });
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    await runPlanning(
      {
        store,
        client: money.client,
        catalog: loadTregCatalog(),
        driver: createFakeDriver(twoStage),
        recorder: rec.recorder,
        commit: rec.commit,
        call: (async (o: { endpointId: string; params: Record<string, unknown> }) => (o.endpointId === COMPANIES ? tregResult(companiesPage, 0.0005) : peopleAnswer(o as never))) as never,
        plannerModel: plannerOf([]),
        models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
        resolveAccess: async () => NOT_ADMIN,
        notify: async () => undefined,
        log: () => undefined,
      },
      m,
    );
    const after = store.missions.get(m.id)!;
    expect(after.status).toBe("needs_input");
    expect(after.plan ?? null).toBeNull();
    expect(after.question_ar).toBe(CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR);
    expect(money.calls).toHaveLength(0);
  });

  it("D-0351 S-4: recovery card built from model assumptionsHint tags ONLY model lines (model_assumptions_ar); under outage claim line leaves and code BEST_EFFORT_NOTE_AR stays", async () => {
    // Part A: 2-stage recovery with model assumptionsHint (SIZE_CLAIM) under outage -> SIZE_CLAIM tagged in model_assumptions_ar & removed on outage
    const store2 = createMemoryStore();
    Object.assign(store2.settings, { [CAPABILITY_DISCOVERY_FLAG_KEY]: false, [LLM_PLANNER_SETTING_KEY]: true });
    const req2 = "عايز ٥ شركات كهروميكانيكا في مصر من ٥١ لـ٢٠٠ موظف ومن كل شركة ٢ مديرين";
    const m2 = newMission({ id: "msn_s4_recovery_2stage", user_id: "usr-1", status: "planning", request_text: req2 });
    store2.missions.set(m2.id, m2);
    await seedCountConfirmation(store2, m2.id, req2, { companies: 5, per_company: 2 });
    const badFormal2: FakeStep = {
      tool: "propose_plan",
      args: () => ({
        summary_ar: "ستحصل على الشركات والمديرين.",
        assumptions_ar: [SIZE_CLAIM],
        stages: [{ key: "companies", title_ar: "شركات", endpoint_id: COMPANIES, expected_rows: 5, parent_key: null, deliver: true, columns: ccolumns, measured_by: ["call_9999"] }],
      }),
    };
    const money2 = fakeMoneyClient();
    const rec2 = fakeRecorder();
    await runPlanning(
      {
        store: store2,
        client: money2.client,
        catalog: loadTregCatalog(),
        driver: createFakeDriver([
          { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
          { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "electromechanical", page: 1 }, why } },
          { tool: "run_code", args: (res: Results) => ({ code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(res)[0]] }) },
          { tool: "treg_call", args: { endpoint_id: PEOPLE, params: { company_linkedin_url: linkedinOf("orascom-em"), cascade: [{ include_title: ["CEO"] }], max_results: 10 }, why } },
          badFormal2,
          badFormal2,
          badFormal2,
          badFormal2,
        ]),
        recorder: rec2.recorder,
        commit: rec2.commit,
        call: (async (o: { endpointId: string; params: Record<string, unknown> }) => (o.endpointId === COMPANIES ? tregResult(companiesPage, 0.0005) : peopleAnswer(o as never))) as never,
        plannerModel: (async ({ tool }: { tool: { name: string } }) =>
          tool.name === "request_plan"
            ? { input: { decision: "plan", understanding_ar: "خمس شركات كهروميكانيكا في مصر ومديرين", accepts_available: false, missing: [], assumptions_ar: [], steps: [{ key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 5, all: false }, search_terms: ["electromechanical"] }], people_of_companies: { asked: true, title_ar: "مديرين", per_company: 2, per_company_text: "٢ مديرين", companies_text: "شركات", contact_kinds: [] } }, costUsd: 0.001 }
            : null) as PlannerModel,
        auditModel: (async () => null) as PlannerModel,
        models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
        resolveAccess: async () => NOT_ADMIN,
        notify: async () => undefined,
        log: () => undefined,
      },
      m2,
    );
    const plan2 = store2.missions.get(m2.id)!.plan as any;
    expect(plan2).toBeTruthy();
    expect(plan2.model_assumptions_ar ?? []).toContain(SIZE_CLAIM);
    expect(plan2.assumptions_ar ?? []).not.toContain(SIZE_CLAIM);
    expect(plan2.notes_ar ?? []).toContain(OUTAGE_LINE_AR);

    // Part B: bestEffort companies-only recovery under outage -> code BEST_EFFORT_NOTE_AR stays & is NOT in model_assumptions_ar
    const store = createMemoryStore();
    Object.assign(store.settings, { [CAPABILITY_DISCOVERY_FLAG_KEY]: false, [LLM_PLANNER_SETTING_KEY]: true });
    const m = newMission({ id: "msn_s4_recovery_outage", user_id: "usr-1", status: "planning", request_text: E5_REQUEST });
    store.missions.set(m.id, m);
    await seedCountConfirmation(store, m.id, E5_REQUEST, { companies: 3 });
    const badFormal: FakeStep = {
      tool: "propose_plan",
      args: () => ({
        summary_ar: "ستحصل على الشركات.",
        assumptions_ar: ["الهدف في مصر", SIZE_CLAIM],
        stages: [{ key: "companies", title_ar: "شركات", endpoint_id: COMPANIES, expected_rows: 3, parent_key: null, deliver: true, columns: ccolumns, measured_by: ["call_9999"] }],
      }),
    };
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    await runPlanning(
      {
        store,
        client: money.client,
        catalog: loadTregCatalog(),
        driver: createFakeDriver([
          { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
          { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "electromechanical", page: 1 }, why } },
          { tool: "run_code", args: (res: Results) => ({ code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(res)[0]] }) },
          badFormal,
          badFormal,
          badFormal,
          badFormal,
        ]),
        recorder: rec.recorder,
        commit: rec.commit,
        call: (async () => tregResult(companiesPage, 0.0005)) as never,
        plannerModel: (async ({ tool }: { tool: { name: string } }) =>
          tool.name === "request_plan"
            ? { input: { decision: "plan", understanding_ar: "ثلاث شركات كهروميكانيكا في مصر", accepts_available: false, missing: [], assumptions_ar: [], steps: [{ key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 3, all: false }, search_terms: ["electromechanical"] }], people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] } }, costUsd: 0.001 }
            : null) as PlannerModel,
        auditModel: (async () => null) as PlannerModel,
        models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
        resolveAccess: async () => NOT_ADMIN,
        notify: async () => undefined,
        log: () => undefined,
      },
      m,
    );
    const plan = store.missions.get(m.id)!.plan as any;
    expect(plan).toBeTruthy();
    expect(plan.model_assumptions_ar ?? []).not.toContain(BEST_EFFORT_NOTE_AR);
    expect(plan.assumptions_ar ?? []).not.toContain(SIZE_CLAIM);
    expect(plan.assumptions_ar ?? []).toContain(BEST_EFFORT_NOTE_AR);
    expect(plan.notes_ar ?? []).toContain(OUTAGE_LINE_AR);
  });
});

