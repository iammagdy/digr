import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runPlanning } from "../agent/src/runMission";
import { updateRunState } from "../agent/src/runState";
import * as toolsMod from "../agent/src/tools";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { capabilitiesOf } from "../agent/src/llmPlanner/catalogView";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities";
import { LLM_PLANNER_SETTING_KEY } from "../src/lib/agentMission/llmPlannerFlag";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../src/lib/agentMission/childSources";
import { validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { getCircuitBreaker } from "../src/lib/treg/circuitBreaker";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import type { TregCallOptions, TregCallResult } from "../src/functions/shared/tregClient";
import { NOT_ADMIN, USER_ID, fakeRecorder, makeHarness, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { COMPANIES, PEOPLE, SLUGS, ccolumns, companiesPage, linkedinOf, peopleAnswer, why } from "./helpers/a1World";
import { callIds, type Results } from "./helpers/agentFakeWorld";
import { firstOutputId } from "./helpers/agentRelevance";

vi.stubGlobal("fetch", () => {
  throw new Error("a real network call was attempted");
});
afterEach(() => {
  vi.unstubAllEnvs();
  getCircuitBreaker().recordSuccess(COMPANIES);
});

const catalog = loadTregCatalog();
const CAP = [...capabilitiesOf(catalog, NOT_ADMIN, "companies")]
  .sort()
  .find((c) => !PEOPLE_OF_COMPANY_CAPABILITIES.has(c))!;

const JOBS_ENDPOINT = catalog.endpoints.find(
  (e) => e.capability === "companies.jobs.search" && e.inputs.every((i) => !i.required || ["query", "q", "company", "company_linkedin_url", "domain", "limit", "page"].includes(i.name)),
)?.id ?? "treg.companies.jobs.search";

const LIVE = "عايز ٢٥ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
const SIZE_VARIANT = "عايز ٢٥ شركة تسويق في القاهرة ٥٠ موظف";
const CONTROL = "عايز ٢٥ شركة برمجيات في مصر";
const EXPLICIT_PEOPLE = "عايز ٢٥ شركة برمجيات في مصر ومن كل شركة ٢ مديرين";
const IMPLIED_PEOPLE = "عايز ٢٥ شركة برمجيات في مصر ومعاها مدير";
const A1_LIVE =
  "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا، ومعاهم صناع القرار: اسم المدير، المسمى الوظيفي، الإيميل، ورقم التليفون";

const page = {
  data: {
    companies: SLUGS.map((slug, i) => ({
      id: linkedinOf(slug),
      name: `Soft ${i}`,
      website_url: `${slug}.com.eg`,
      linkedin_url: linkedinOf(slug),
      country: "EG",
      city: "Cairo",
      industry: "Software Development",
      description: "software company in Egypt",
    })),
  },
};

const jobsLikePage = {
  data: {
    companies: SLUGS.map((slug, i) => ({
      id: `https://linkedin.example/jobs/${i}`,
      name: `Soft Job ${i}`,
      website_url: `${slug}.com.eg`,
      linkedin_url: `https://linkedin.example/jobs/${i}`,
      country: "EG",
      city: "Cairo",
      industry: "Software",
      description: "software engineer opening",
    })),
  },
};

function makeUnderstanding(opts: { companiesCount?: number; withPeople?: boolean } = {}) {
  return {
    decision: "plan",
    understanding_ar: "قائمة بشركات في مصر",
    accepts_available: false,
    companies_count: opts.companiesCount ?? 25,
    steps: [
      {
        key: "companies",
        title_ar: "شركات برمجيات في مصر",
        platform: "companies",
        capability: CAP,
        parent: "",
        deliver: true,
        count: { total: opts.companiesCount ?? 25, all: false },
        topic: "software",
        search_terms: ["software"],
        country: "EG",
      },
    ],
    ...(opts.withPeople
      ? {
          people_of_companies: {
            asked: true,
            title_ar: "صناع القرار",
            per_company: 1,
            per_company_text: "مدير",
            companies_text: "شركات",
            contact_kinds: ["email", "phone"],
          },
        }
      : {}),
  };
}

function assertCleanPlanCopy(plan: Record<string, any>) {
  const texts = [
    plan.summary_ar,
    ...(plan.assumptions_ar ?? []),
    ...(plan.notes_ar ?? []),
    ...((plan.stages ?? []).flatMap((s: any) => [s.title_ar, s.how_ar].filter(Boolean))),
  ].filter((t): t is string => typeof t === "string" && t.length > 0);
  for (const t of texts) {
    expect(checkCustomerText(t).issues, t).toEqual([]);
    expect(t).not.toMatch(/blitzapi|tomba|apollo|aviato|enrichlayer|treg_call|run_code|call_\d+|sample_rows|402|422/i);
  }
}

const proposal: FakeStep = {
  tool: "propose_plan",
  args: (r: Results) => ({
    summary_ar: "ستحصل على شركات برمجيات في مصر.",
    stages: [
      {
        key: "companies",
        title_ar: "شركات برمجيات في مصر",
        endpoint_id: COMPANIES,
        expected_rows: 25,
        parent_key: null,
        deliver: true,
        columns: ccolumns,
        measured_by: [callIds(r)[0]],
        yield_from: firstOutputId(r),
      },
    ],
  }),
};

const badProposal: FakeStep = {
  tool: "propose_plan",
  args: () => ({
    summary_ar: "ستحصل على شركات برمجيات في مصر.",
    stages: [
      {
        key: "companies",
        title_ar: "شركات برمجيات في مصر",
        endpoint_id: COMPANIES,
        expected_rows: 25,
        parent_key: null,
        deliver: true,
        columns: ccolumns,
        measured_by: ["call_9999"],
      },
    ],
  }),
};

async function runOldPath(opts: {
  id: string;
  requestText: string;
  answerText?: string;
  peopleRecoveryAsked?: boolean;
  steps?: FakeStep[];
  understanding?: Record<string, unknown> | null;
  callHandler?: (o: TregCallOptions) => Promise<TregCallResult>;
  storeSettings?: Record<string, unknown>;
  endpointId?: string;
  priorCalls?: Array<{ endpointId: string; params: Record<string, unknown>; ok: boolean; status?: "ok" | "failed" | "refused"; refusedReason?: string | null; data?: unknown }>;
}) {
  const store = createMemoryStore();
  if (opts.storeSettings) Object.assign(store.settings, opts.storeSettings);
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const m = newMission({
    id: opts.id,
    user_id: USER_ID,
    status: "planning",
    request_text: opts.requestText,
    ...(opts.answerText ? { answer_text: opts.answerText } : {}),
  });
  store.missions.set(m.id, m);
  if (opts.peopleRecoveryAsked) {
    await updateRunState(store, m.id, (s) => ({ ...s, peopleRecoveryAsked: true }));
  }
  if (opts.priorCalls) {
    for (let i = 0; i < opts.priorCalls.length; i++) {
      const pc = opts.priorCalls[i];
      const cid = `call_${String(i + 1).padStart(4, "0")}`;
      if (pc.data !== undefined) {
        await store.putFile(m.id, `raw/${cid}.json`, JSON.stringify(pc.data), "application/json");
      }
      await store.addCall({
        id: `${m.id}:${cid}`,
        mission_id: m.id,
        phase: "planning",
        endpoint_id: pc.endpointId,
        params_digest: pc.params,
        status: pc.status ?? (pc.ok ? "ok" : "failed"),
        refused_reason: pc.refusedReason ?? null,
        http_status: pc.ok ? 200 : 404,
        rows_returned: pc.ok ? 5 : 0,
        cost_usd: pc.ok ? 0.0005 : 0,
        estimate_usd: 0.0005,
        provider_cost_id: null,
        storage_path: pc.data !== undefined ? `raw/${cid}.json` : null,
        duration_ms: 15,
      });
    }
  }
  const ep = opts.endpointId ?? COMPANIES;
  const u = opts.understanding === undefined ? makeUnderstanding() : opts.understanding;
  const plannerModel = async ({ tool }: { tool: { name: string } }) =>
    tool.name === UNDERSTAND_TOOL && u !== null ? { input: JSON.parse(JSON.stringify(u)), costUsd: 0.001 } : null;
  const defaultSteps: FakeStep[] = [
    { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
    { tool: "treg_call", args: { endpoint_id: ep, params: { query: "software", page: 1 }, why } },
    {
      tool: "run_code",
      args: (r: Results) => ({
        code: `return inputs.${callIds(r)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`,
        files: [callIds(r)[0]],
      }),
    },
    proposal,
  ];
  const driver = createFakeDriver(opts.steps ?? defaultSteps);
  const call = vi.fn(opts.callHandler ?? (async () => tregResult(page, 0.0005)));
  const logs: string[] = [];
  await runPlanning(
    {
      store,
      client: money.client,
      catalog,
      driver,
      recorder: rec.recorder,
      commit: rec.commit,
      call: call as never,
      plannerModel: plannerModel as never,
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
      log: (l: string) => logs.push(l),
    },
    m,
  );
  return { mission: store.missions.get(m.id)!, logs, store, money, call };
}

describe("DT-20261129-oldpath-company-refusal: S1/S2/S3/S6 + A1/A2/price guard", () => {
  it("T1a/T1b/T1c: live size-word requests build companies-only card with PEOPLE_DROPPED_NOTE_AR; plain control omits note", async () => {
    const droppedNote = String((toolsMod as Record<string, unknown>).PEOPLE_DROPPED_NOTE_AR ?? "");
    const bestEffortNote = String((toolsMod as Record<string, unknown>).BEST_EFFORT_NOTE_AR ?? "");
    expect(droppedNote.length).toBeGreaterThan(10);
    expect(bestEffortNote.length).toBeGreaterThan(10);

    const rLive = await runOldPath({ id: "msn_op_live", requestText: LIVE });
    expect(rLive.mission.status).toBe("plan_ready");
    const planLive = rLive.mission.plan as PricedPlan;
    expect(planLive.stages.map((s) => s.key)).toEqual(["companies"]);
    expect(planLive.assumptions_ar ?? []).toContain(droppedNote);
    expect(planLive.assumptions_ar ?? []).not.toContain(bestEffortNote);
    expect(rLive.money.calls).toHaveLength(0);
    assertCleanPlanCopy(planLive);

    const rVariant = await runOldPath({ id: "msn_op_variant", requestText: SIZE_VARIANT });
    expect(rVariant.mission.status).toBe("plan_ready");
    const planVar = rVariant.mission.plan as PricedPlan;
    expect(planVar.stages.map((s) => s.key)).toEqual(["companies"]);
    expect(planVar.assumptions_ar ?? []).toContain(droppedNote);
    expect(planVar.assumptions_ar ?? []).not.toContain(bestEffortNote);
    assertCleanPlanCopy(planVar);

    const rCtrl = await runOldPath({ id: "msn_op_ctrl", requestText: CONTROL });
    expect(rCtrl.mission.status).toBe("plan_ready");
    const planCtrl = rCtrl.mission.plan as PricedPlan;
    expect(planCtrl.stages.map((s) => s.key)).toEqual(["companies"]);
    expect(planCtrl.assumptions_ar ?? []).not.toContain(droppedNote);
    expect(planCtrl.assumptions_ar ?? []).not.toContain(bestEffortNote);
  });

  it("M2 direct pin: plan.ts drops implied people ask only when plannerDecidedNoPeople === true, keeping explicit asks", () => {
    const baseLookup = {
      requestText: LIVE,
      call: (id: string) =>
        id === "call_0001" ? { id, endpointId: COMPANIES, ok: true, costUsd: 0.0005, rows: 5 } : null,
      evidenceText: (id: string) =>
        id === "out_0001"
          ? JSON.stringify(
              SLUGS.map((s, i) => ({
                id: linkedinOf(s),
                name: `Soft ${i}`,
                industry: "Software Development",
                city: "Cairo",
                website: `${s}.com.eg`,
                linkedin: linkedinOf(s),
              })),
            )
          : null,
      endpointCapability: (ep: string) => catalog.byId.get(ep)?.capability ?? null,
      endpointAllowed: () => true,
      isContactSource: () => false,
    } satisfies PlanLookup;
    const planInput = {
      summary_ar: "ستحصل على ٢٥ شركة برمجيات في مصر.",
      stages: [
        {
          key: "companies",
          title_ar: "شركات برمجيات في مصر",
          endpoint_id: COMPANIES,
          expected_rows: 25,
          parent_key: null,
          deliver: true,
          columns: ccolumns,
          measured_by: ["call_0001"],
          yield_from: "out_0001",
        },
      ],
    };

    const withFlag = validateAndPricePlan(planInput, { ...baseLookup, plannerDecidedNoPeople: true } as PlanLookup);
    expect(withFlag.ok).toBe(true);

    const withoutFlag = validateAndPricePlan(planInput, baseLookup);
    expect(withoutFlag.ok).toBe(false);

    const withExplicit = validateAndPricePlan(planInput, {
      ...baseLookup,
      requestText: EXPLICIT_PEOPLE,
      plannerDecidedNoPeople: true,
    } as PlanLookup);
    expect(withExplicit.ok).toBe(false);
  });

  it("A1 explicit people number (Q4 #1 & M3/M7): model-miss on explicit per-company count NEVER yields companies-only card (same as main)", async () => {
    const r = await runOldPath({
      id: "msn_op_explicit_num",
      requestText: EXPLICIT_PEOPLE,
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        {
          tool: "run_code",
          args: (res: Results) => ({
            code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`,
            files: [callIds(res)[0]],
          }),
        },
        proposal,
        badProposal,
        badProposal,
        badProposal,
      ],
    });
    expect(r.mission.status).not.toBe("plan_ready");
  });

  it("A1 implied people noun (Q4 #2): model-miss on implied people ask adds PEOPLE_DROPPED_NOTE_AR", async () => {
    const droppedNote = String((toolsMod as Record<string, unknown>).PEOPLE_DROPPED_NOTE_AR ?? "");
    const r = await runOldPath({
      id: "msn_op_implied_noun",
      requestText: IMPLIED_PEOPLE,
    });
    expect(r.mission.status).toBe("plan_ready");
    const p = r.mission.plan as PricedPlan;
    expect(p.stages.map((s) => s.key)).toEqual(["companies"]);
    expect(p.assumptions_ar ?? []).toContain(droppedNote);
    assertCleanPlanCopy(p);
  });

  it("M2b: isRecoveryRetry («نحاول تاني») keeps implied people ask even when planner omitted people", async () => {
    const r = await runOldPath({
      id: "msn_op_m2b_retry",
      requestText: IMPLIED_PEOPLE,
      answerText: "نحاول تاني",
      peopleRecoveryAsked: true,
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        {
          tool: "run_code",
          args: (res: Results) => ({
            code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`,
            files: [callIds(res)[0]],
          }),
        },
        proposal,
        badProposal,
        badProposal,
        badProposal,
      ],
    });
    expect(r.mission.status).not.toBe("plan_ready");
  });

  it("T3: explicit + understood people still builds 2-stage companies+people plan cleanly", async () => {
    const r = await runOldPath({
      id: "msn_op_t3_people",
      requestText: A1_LIVE,
      understanding: makeUnderstanding({ companiesCount: 5, withPeople: true }),
      callHandler: async (o) => (o.endpointId === COMPANIES ? tregResult(companiesPage, 0.0005) : peopleAnswer(o)),
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "electromechanical", page: 1 }, why } },
        {
          tool: "run_code",
          args: (res: Results) => ({
            code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`,
            files: [callIds(res)[0]],
          }),
        },
        {
          tool: "treg_call",
          args: {
            endpoint_id: PEOPLE,
            params: { company_linkedin_url: linkedinOf("orascom-em"), cascade: [{ include_title: ["CEO"] }], max_results: 10 },
            why,
          },
        },
        {
          tool: "run_code",
          args: (res: Results) => ({
            code: `return inputs.${callIds(res)[1]}.results.map(r => ({ id: r.person.linkedin_url, full_name: r.person.full_name, job_title: r.person.experiences[0].job_title, company: r.person.experiences[0].company_name, linkedin: r.person.linkedin_url, email: '', phone: '' }))`,
            files: [callIds(res)[1]],
          }),
        },
        {
          tool: "propose_plan",
          args: (res: Results) => ({
            summary_ar: "ستحصل على ٥ شركات مصرية ومع كل شركة صانع قرار.",
            stages: [
              {
                key: "companies",
                title_ar: "شركات مصرية في الكهروميكانيكا",
                endpoint_id: COMPANIES,
                expected_rows: 5,
                parent_key: null,
                deliver: true,
                columns: ccolumns,
                measured_by: [callIds(res)[0]],
                yield_from: firstOutputId(res),
              },
              {
                key: "people",
                title_ar: "صناع القرار",
                endpoint_id: PEOPLE,
                expected_rows: 5,
                parent_key: "companies",
                per_parent_rows: 1,
                deliver: true,
                columns: [
                  { key: "full_name", title_ar: "الاسم" },
                  { key: "job_title", title_ar: "المسمى الوظيفي" },
                  { key: "company", title_ar: "الشركة" },
                  { key: "linkedin", title_ar: "الصفحة المهنية" },
                  { key: "email", title_ar: "الإيميل", kind: "work_email" },
                  { key: "phone", title_ar: "رقم التليفون", kind: "phone" },
                ],
                measured_by: [callIds(res)[1]],
                sample_rows: [
                  {
                    id: "https://www.linkedin.example/in/orascom-em-2",
                    full_name: "Karim orascom",
                    job_title: "Chief Executive Officer",
                    company: "orascom-em co",
                    linkedin: "https://www.linkedin.example/in/orascom-em-2",
                    email: "",
                    phone: "",
                  },
                ],
              },
            ],
          }),
        },
      ],
    });
    expect(r.mission.status).toBe("plan_ready");
    const p = r.mission.plan as PricedPlan;
    expect(p.stages.map((s) => s.key)).toContain("people");
    expect(p.assumptions_ar ?? []).not.toContain((toolsMod as Record<string, unknown>).BEST_EFFORT_NOTE_AR);
    expect(p.assumptions_ar ?? []).not.toContain((toolsMod as Record<string, unknown>).PEOPLE_DROPPED_NOTE_AR);
  });

  it("T2 + S6 (M6/M8/M9): formal rejection x3 and SDK-end bestEffort recover companies-only card with BEST_EFFORT_NOTE_AR, 0 charge, clean S6 logs", async () => {
    const bestEffortNote = String((toolsMod as Record<string, unknown>).BEST_EFFORT_NOTE_AR ?? "");
    const droppedNote = String((toolsMod as Record<string, unknown>).PEOPLE_DROPPED_NOTE_AR ?? "");

    const rFormal = await runOldPath({
      id: "msn_op_t2_formal",
      requestText: LIVE,
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        {
          tool: "run_code",
          args: (res: Results) => ({
            code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`,
            files: [callIds(res)[0]],
          }),
        },
        badProposal,
        badProposal,
        badProposal,
        badProposal,
      ],
    });
    expect(rFormal.mission.status).toBe("plan_ready");
    const pFormal = rFormal.mission.plan as PricedPlan;
    expect(pFormal.stages).toHaveLength(1);
    expect(pFormal.stages[0].parent_key).toBeNull();
    expect(pFormal.assumptions_ar ?? []).toContain(bestEffortNote);
    expect(pFormal.assumptions_ar ?? []).toContain(droppedNote);
    expect((pFormal.assumptions_ar ?? []).filter((x) => x === droppedNote)).toHaveLength(1);
    expect(rFormal.money.calls).toHaveLength(0);
    assertCleanPlanCopy(pFormal);

    // S6 log hygiene: rejectOrRecover logs categories/sanitized text only, never raw "call_9999" or raw issue sentence
    const recLogs = rFormal.logs.filter((l) => /oldpath|recover/i.test(l));
    for (const l of recLogs) {
      expect(l).not.toMatch(/call_9999|missing_measured_call.*call_9999|did not return/i);
    }

    // M8 direct pin: rejectOrRecover itself must recover at 3rd formal rejection without waiting for recoverCompanyPeoplePlan
    const m8Store = createMemoryStore();
    const m8Mission = newMission({ id: "msn_op_m8_direct", user_id: USER_ID, status: "planning", request_text: LIVE });
    m8Store.missions.set(m8Mission.id, m8Mission);
    await m8Store.putFile(m8Mission.id, "raw/call_0001.json", JSON.stringify(page), "application/json");
    await m8Store.addCall({
      id: `${m8Mission.id}:call_0001`,
      mission_id: m8Mission.id,
      phase: "planning",
      endpoint_id: COMPANIES,
      params_digest: { query: "software", page: 1 },
      status: "ok",
      refused_reason: null,
      http_status: 200,
      rows_returned: 5,
      cost_usd: 0.0005,
      estimate_usd: 0.0005,
      provider_cost_id: null,
      storage_path: "raw/call_0001.json",
      duration_ms: 10,
    });
    const m8Harness = makeHarness({ phase: "planning", store: m8Store, mission: m8Mission });
    (m8Harness.ctx as any).plannerUnderstanding = makeUnderstanding();
    const m8Tools = toolsMod.buildTools(m8Harness.ctx);
    const proposeFn = m8Tools.find((t) => t.name === "propose_plan")!.handler;
    const badArgs = {
      summary_ar: "ستحصل على شركات برمجيات في مصر.",
      stages: [{ key: "companies", title_ar: "شركات", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: ["call_9999"] }],
    };
    await proposeFn(badArgs);
    await proposeFn(badArgs);
    const thirdRes: any = await proposeFn(badArgs);
    expect(thirdRes.ok).toBe(true);
    expect(m8Harness.ctx.state.proposedPlan).not.toBeNull();
    expect(m8Harness.ctx.state.proposedPlan?.assumptions_ar ?? []).toContain(bestEffortNote);

    // M9: SDK stops without proposing (recoverCompanyPeoplePlan path) after one formal rejection
    const rSdkStop = await runOldPath({
      id: "msn_op_t2_sdk_stop",
      requestText: LIVE,
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        badProposal,
      ],
    });
    expect(rSdkStop.mission.status).toBe("plan_ready");
    expect((rSdkStop.mission.plan as PricedPlan).assumptions_ar ?? []).toContain(bestEffortNote);
  });

  it("M7 pin: when planner understood people (understoodPeople set), bad proposals x3 NEVER silently drop into bestEffort companies-only card", async () => {
    const r = await runOldPath({
      id: "msn_op_m7_understood_people",
      requestText: IMPLIED_PEOPLE,
      understanding: makeUnderstanding({ companiesCount: 25, withPeople: true }),
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        badProposal,
        badProposal,
        badProposal,
      ],
    });
    expect(r.mission.status).not.toBe("plan_ready");
  });

  it("A2 (Q4 #3): jobs-shaped saved call reaching S3 bestEffort produces NO companies-only card", async () => {
    const badJobsProposal: FakeStep = {
      tool: "propose_plan",
      args: () => ({
        summary_ar: "ستحصل على نتائج مطابقة.",
        stages: [
          {
            key: "companies",
            title_ar: "نتائج البحث",
            endpoint_id: JOBS_ENDPOINT,
            expected_rows: 25,
            parent_key: null,
            deliver: true,
            columns: ccolumns,
            measured_by: ["call_9999"],
          },
        ],
      }),
    };
    const rJobs = await runOldPath({
      id: "msn_op_a2_jobs",
      requestText: LIVE,
      understanding: {
        decision: "plan",
        understanding_ar: "شركات برمجيات في مصر",
        accepts_available: false,
        companies_count: 25,
        steps: [
          {
            key: "jobs",
            title_ar: "شركات برمجيات في مصر",
            platform: "companies",
            capability: "companies.jobs.search",
            parent: "",
            deliver: true,
            count: { total: 25, all: false },
            topic: "software",
            search_terms: ["software"],
            country: "EG",
          },
        ],
      },
      priorCalls: [
        {
          endpointId: JOBS_ENDPOINT,
          params: { query: "software", page: 1 },
          ok: true,
          data: jobsLikePage,
        },
      ],
      steps: [badJobsProposal, badJobsProposal, badJobsProposal],
    });
    expect(rJobs.mission.status).not.toBe("plan_ready");
  });

  it("Price guard (Q4 #4): discovery OFF + model proposes people stage x2 and x6 while understanding has none -> no priced people stage & reserve <= 1517", async () => {
    const droppedNote = String((toolsMod as Record<string, unknown>).PEOPLE_DROPPED_NOTE_AR ?? "");
    for (const perParent of [2, 6]) {
      const aviatoPage = {
        employees: [
          {
            companyName: "Soft 0",
            person: {
              fullName: "Hossam El-Din",
              URLs: { linkedin: "https://linkedin.example/in/hossam" },
            },
            positionList: [{ title: "CEO", seniorityScore: 9 }],
          },
        ],
      };
      const r = await runOldPath({
        id: `msn_op_price_guard_x${perParent}`,
        requestText: LIVE,
        storeSettings: {
          [CAPABILITY_DISCOVERY_FLAG_KEY]: false,
          [LLM_PLANNER_SETTING_KEY]: true,
        },
        understanding: makeUnderstanding({ companiesCount: 25 }),
        priorCalls: [
          { endpointId: COMPANIES, params: { query: "software", page: 1 }, ok: true, data: page },
          { endpointId: "aviato.companies.employees", params: { website: "soft0.com.eg", page: 1, perPage: 1 }, ok: true, data: aviatoPage },
        ],
        steps: [
          {
            tool: "run_code",
            args: {
              code: "return inputs.call_0001.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry, city: r.city, country: r.country, website: r.website_url, linkedin: r.linkedin_url }))",
              files: ["call_0001"],
            },
          },
          {
            tool: "run_code",
            args: {
              code: "return inputs.call_0002.employees.map(e => ({ id: e.person.URLs.linkedin, full_name: e.person.fullName, job_title: e.positionList[0].title, company: e.companyName, linkedin: e.person.URLs.linkedin }))",
              files: ["call_0002"],
            },
          },
          {
            tool: "propose_plan",
            args: {
              summary_ar: "ستحصل على ٢٥ شركة ومعها موظفون.",
              stages: [
                {
                  key: "companies",
                  title_ar: "شركات برمجيات في مصر",
                  endpoint_id: COMPANIES,
                  expected_rows: 25,
                  parent_key: null,
                  deliver: true,
                  columns: [
                    ...ccolumns,
                    { key: "country", title_ar: "الدولة" },
                  ],
                  measured_by: ["call_0001"],
                  yield_from: "out_0001",
                },
                {
                  key: "company_people",
                  title_ar: "موظفو كل شركة",
                  endpoint_id: "aviato.companies.employees",
                  expected_rows: 25 * perParent,
                  parent_key: "companies",
                  per_parent_rows: perParent,
                  deliver: true,
                  columns: [
                    { key: "full_name", title_ar: "الاسم الكامل" },
                    { key: "job_title", title_ar: "المسمى الوظيفي" },
                    { key: "company", title_ar: "الشركة" },
                    { key: "linkedin", title_ar: "الصفحة المهنية" },
                  ],
                  measured_by: ["call_0002"],
                  yield_from: "out_0002",
                },
              ],
            },
          },
        ],
      });
      expect(r.mission.status).toBe("plan_ready");
      const p = r.mission.plan as PricedPlan;
      expect(p.stages).toHaveLength(1);
      expect(p.stages.some((s) => s.parent_key !== null)).toBe(false);
      expect(p.assumptions_ar ?? []).toContain(droppedNote);
      expect(p.price.reservePoints).toBeLessThanOrEqual(1517);
      expect(r.money.calls).toHaveLength(0);
    }
  }, 30_000);

  it("T4a/T4b/T4c (S2, Q4 #5, M10): 401/403/404/422 blocked after 1 call; different params sent twice; 408/429/500/502 re-sent", async () => {
    for (const status of [401, 403, 404, 422]) {
      const same: FakeStep = { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } };
      const r = await runOldPath({
        id: `msn_op_s2_block_${status}`,
        requestText: CONTROL,
        steps: [same, same],
        callHandler: async () => tregResult(null, 0, { ok: false, httpStatus: status, data: null }),
      });
      expect(r.call.mock.calls.length, `status ${status}`).toBe(1);
    }

    const rDiff = await runOldPath({
      id: "msn_op_s2_diff_params",
      requestText: CONTROL,
      steps: [
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "tech", page: 1 }, why } },
      ],
      callHandler: async () => tregResult(null, 0, { ok: false, httpStatus: 422, data: null }),
    });
    expect(rDiff.call.mock.calls.length).toBe(2);

    for (const status of [408, 429, 500, 502]) {
      getCircuitBreaker().recordSuccess(COMPANIES);
      const same: FakeStep = { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } };
      const r = await runOldPath({
        id: `msn_op_s2_retry_${status}`,
        requestText: CONTROL,
        steps: [same, same],
        callHandler: async () => tregResult(null, 0, { ok: false, httpStatus: status, data: null }),
      });
      expect(r.call.mock.calls.length, `transient status ${status}`).toBe(2);
    }
  });

  it("T5 (M4): data rejection (last === data) blocks bestEffort companies-only recovery even when hasOwnLimit is true", async () => {
    const dataRejectedProposal: FakeStep = {
      tool: "propose_plan",
      args: (r: Results) => ({
        summary_ar: "ستحصل على شركات برمجيات في مصر.",
        stages: [
          {
            key: "companies",
            title_ar: "شركات برمجيات في مصر",
            endpoint_id: COMPANIES,
            expected_rows: 25,
            parent_key: null,
            deliver: true,
            columns: ccolumns,
            measured_by: [callIds(r)[0]],
            yield_from: firstOutputId(r),
            relevance: {
              subject_ar: "شركات برمجيات",
              terms: ["software"],
              exclude_terms: ["software", "Soft"],
              text_columns: ["name", "industry"],
            },
          },
        ],
      }),
    };
    const r = await runOldPath({
      id: "msn_op_t5_data",
      requestText: LIVE,
      priorCalls: [
        { endpointId: COMPANIES, params: { query: "software", page: 1 }, ok: false, status: "refused", refusedReason: "over_budget" },
      ],
      steps: [
        { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
        { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
        {
          tool: "run_code",
          args: (res: Results) => ({
            code: `return inputs.${callIds(res)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '', description: r.description || '' }))`,
            files: [callIds(res)[0]],
          }),
        },
        dataRejectedProposal,
      ],
    });
    expect(r.mission.status).not.toBe("plan_ready");
  });

  it("T6 (M1/M5): over_budget next_sources excludes people sources when plannerUnderstanding omitted people", async () => {
    const hWithPlanner = makeHarness({ phase: "planning", mission: { request_text: LIVE } });
    (hWithPlanner.ctx as any).plannerUnderstanding = makeUnderstanding();
    hWithPlanner.ctx.gateway.tregCall = (async () => ({
      ok: false,
      refused: "over_budget",
      message: "budget exceeded",
    })) as never;
    const toolsWithPlanner = toolsMod.buildTools(hWithPlanner.ctx);
    await toolsWithPlanner.find((t) => t.name === "catalog_search")!.handler({ words: ["companies", "search"], limit: 5 });
    const obRes: any = await toolsWithPlanner.find((t) => t.name === "treg_call")!.handler({
      endpoint_id: COMPANIES,
      params: { query: "software", page: 1 },
      why,
    });
    const nextWithPlanner: string[] = obRes.next_sources ?? [];
    for (const id of nextWithPlanner) {
      const cap = catalog.byId.get(id)?.capability ?? "";
      expect(PEOPLE_OF_COMPANY_CAPABILITIES.has(cap)).toBe(false);
    }

    // M1 kill pin: without plannerUnderstanding, implied people ask includes people sources in next_sources
    const hNoPlanner = makeHarness({ phase: "planning", mission: { request_text: LIVE } });
    hNoPlanner.ctx.gateway.tregCall = (async () => ({
      ok: false,
      refused: "over_budget",
      message: "budget exceeded",
    })) as never;
    const toolsNoPlanner = toolsMod.buildTools(hNoPlanner.ctx);
    const obNoPlanner: any = await toolsNoPlanner.find((t) => t.name === "treg_call")!.handler({
      endpoint_id: COMPANIES,
      params: { query: "software", page: 1 },
      why,
    });
    const nextNoPlanner: string[] = obNoPlanner.next_sources ?? [];
    expect(nextNoPlanner.some((id) => PEOPLE_OF_COMPANY_CAPABILITIES.has(catalog.byId.get(id)?.capability ?? ""))).toBe(true);
  });
});
