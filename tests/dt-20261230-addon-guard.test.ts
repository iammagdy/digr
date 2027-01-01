import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createGateway, RAW_PATH } from "../agent/src/gateway";
import { capabilityOf } from "../agent/src/llmPlanner/catalogView";
import { planWithLlm, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { plannerProbeOf } from "../agent/src/llmPlanner/run";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { updateRunState } from "../agent/src/runState";
import { runInSandbox } from "../agent/src/sandbox";
import { buildTools, newRunState, recoverCompanyPeoplePlan, type ToolContext } from "../agent/src/tools";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { planCannotRun } from "../src/lib/agentMission/catalogPriceGuard";
import { approveForCustomer, loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { listCapLinesAr, listPlannedRows } from "../src/lib/agentMission/listInputs";
import { affordableVersionOf } from "../src/lib/agentMission/overLimit";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { sessionRestriction } from "../src/lib/agentMission/sources";
import { billItemsOverMax } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, loadTregCatalog, type TregCatalog } from "../src/lib/treg/catalog";
import { declaredEnumViolation } from "../src/lib/treg/inputEnums";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";
import { createMemoryDb } from "./helpers/memoryDb";

/**
 * DT-20261230-addon-guard: a card never holds points for a step the gateway will refuse. A new list card is planned at what one call of the tool takes (the catalog's billed list maximum),
 * and a stored card whose every call would be refused on its values is never approved. The two customer lines are written out here. Fake money and fake sources only.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const REASON_AR = "المهمة الواحدة لها حد أقصى، وعدد ما طلبته أكبر منه";
const UNAVAILABLE_AR = "الخدمة التي تحتاجها هذه الخطة غير متاحة الآن، ولم يُحجز شيء من رصيدك. أعد إرسال الطلب لنجهّز لك خطة جديدة، وقد نستخدم فيها خدمة أخرى.";
const catalog = loadTregCatalog();
const FETCH = "tinyfish.web.fetch"; // one call takes at most 10 urls
const GLASS = "brightdata.x.companies-glassdoor-info"; // a company list tool: one call takes at most 100 items
const BATCH = "companyenrich.companies.enrich.batch"; // at most 100 domains
const PEOPLE_TOOL = "blitzapi.people.employee-finder";
const ENUM_TOOL = "fiber-ai.people.github.to_linkedin.trigger";
const LOGIN_TOOL = "crawl4ai.x.search.posts";
const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://site${i}.example/page`);
const companyPages = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://co${i}.example/c` }));

const PEOPLE = (company: string) => [1, 2, 3].map((i) => ({ full_name: `Person ${i}`, job_title: "Manager", company_name: "Co co0", company_linkedin_url: company, linkedin_url: `https://www.linkedin.com/in/p${i}-${company.split("/").pop()}`, id: `${company}/p${i}` }));
/** What the fake source answers: one row per item sent, or three people of the asked company. */
const answer = (params: any): any[] => params.company_linkedin_url ? PEOPLE(params.company_linkedin_url) : (params.urls ?? params.input ?? params.people ?? []).map((x: any) => {
  const url = typeof x === "string" ? x : x.url;
  const slug = String(url).slice(8, -10);
  return { id: url, url, title: url, name: `Co ${slug}`, website: url, linkedin_url: `https://www.linkedin.com/company/${slug}` };
});

async function approveAndRun(plan: PricedPlan) {
  const money = fakeMoneyClient({ balance: 10_000 });
  const approved = await approveMission(money.client, { id: "msn_h", user_id: USER_ID, plan });
  if (!approved.ok) return { refused: approved.code, held: 0, sent: 0, listSent: [] as number[], delivered: 0, charged: 0, returned: 0, end: "", balance: money.balance() };
  const held = 10_000 - money.balance();
  const store = createMemoryStore();
  store.missions.set("msn_h", newMission({ id: "msn_h", user_id: USER_ID, request_text: "طلب", plan, status: "executing", worker_id: "w", job_id: approved.jobId, quote_id: approved.quoteId, lease_until: new Date(Date.now() + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints }));
  money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const sent = vi.fn(async (o: any) => tregResult({ data: answer(o.params) }, 0.001));
  const deps = { store, client: money.client, ownerId: "w", call: sent, recorder: rec.recorder, commit: rec.commit, catalog, driver: { run: async () => { throw new Error("model"); } }, models: { execution: "fixture" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, sandbox: runInSandbox, log: () => undefined, reviewCall: async ({ rows }: any) => ({ text: JSON.stringify(Array(rows ?? 0).fill(1)), usage: { input_tokens: 0, output_tokens: 0 } }) } as unknown as RunnerDeps;
  await runExecution(deps, { ...store.missions.get("msn_h")! });
  const m = store.missions.get("msn_h")!;
  const listSent = sent.mock.calls.map((c: any) => (c[0].params.urls ?? c[0].params.input)?.length).filter((n: unknown) => typeof n === "number") as number[];
  return { refused: undefined, held, sent: sent.mock.calls.length, listSent, delivered: m.delivered_units, charged: m.charged_points, returned: held - Number(m.charged_points ?? 0), end: String(store.events.at(-1)?.message_ar ?? ""), balance: money.balance() };
}

/** The real planning path: a sample through the gateway (the first items of the list), the code map, propose_plan. */
async function planned(o: { id: string; param: string; list: unknown[]; words: string; asked: number; extra?: Record<string, unknown>; companies?: number }) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_list", user_id: USER_ID, status: "planning", request_text: o.words });
  store.missions.set(mission.id, mission);
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const call = vi.fn(async (c: any) => tregResult({ data: answer(c.params) }, 0.001));
  const proof = o.companies ? ({ companies: o.companies, per_company: 1 } as any) : undefined;
  const gateway = createGateway({ ...(proof ? { countProof: () => proof } : {}), store, client: fakeMoneyClient().client, missionId: mission.id, userId: USER_ID, jobId: null, phase: "planning", access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: 20, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call: call as never, defaultPurpose: mission.request_text, counter: { seq: 0 }, priorCalls: [] });
  const ctx: ToolContext = { ...(proof ? { countProof: proof } : {}), phase: "planning", mission, plan: null, store, gateway, catalog, access: NOT_ADMIN, state: newRunState() };
  const h = (name: string) => buildTools(ctx).find((t) => t.name === name)!.handler as any;
  const params = { ...(o.extra ?? {}), [o.param]: o.list };
  let s = await h("treg_call")({ endpoint_id: o.id, params, why: "sample" });
  if (!s.ok) {
    const skip = Object.fromEntries(catalog.endpoints.filter((e) => e.id !== o.id && String(s.message).includes(e.id)).map((e) => [e.id, "wrong_data"]));
    s = await h("treg_call")({ endpoint_id: o.id, params, why: "the cheaper source gives wrong data", skip });
  }
  const mapped = await h("run_code")({ code: `return inputs.${s.call_id}.data.map(r => ({ id: r.id, name: r.name, url: r.url, title: r.title }))`, files: [s.call_id] });
  const proposed = await h("propose_plan")({ summary_ar: "قراءة صفحات القائمة.", stages: [{ key: "pages", title_ar: "الصفحات", endpoint_id: o.id, expected_rows: o.asked, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط", kind: "url" }], measured_by: [s.call_id], yield_from: mapped.output_id, sample_rows: answer({ [o.param]: o.list.slice(0, 1) }) }] });
  const plan = (await store.getMission(mission.id))!.plan as PricedPlan;
  return { plan, proposed, ctx, h, sample: s, mapped, store };
}
/** A request the planner accepts: there is a card. */
async function accepted(o: Parameters<typeof planned>[0]) {
  const a = await planned(o);
  expect(a.plan, JSON.stringify(a.proposed)).toBeTruthy();
  return a;
}
const fetchCard = (n: number, words: string, asked = n) => accepted({ id: FETCH, param: "urls", list: urls(n), words, asked });
const glassList = (n: number, words: string) => ({ id: GLASS, param: "input", list: companyPages(n), words, asked: n, extra: { dataset_id: "gd_l1vik5c8204suup7nc" }, companies: n });
const glassCard = (n: number, words: string) => accepted(glassList(n, words));

/** What a card says about its list: planned rows, items in the recipe, the list marker, the count line, the hold. */
const facts = (plan: PricedPlan) => {
  const st = plan.stages[0] as any;
  const q = plan.quantity as any;
  const items = st.engine.params.urls ?? st.engine.params.input ?? st.engine.params.domains;
  return { planned: st.planned_rows, items: items.length, total: st.engine.list_input.total, given: st.engine.list_input.given, requested: q?.requested, target: q?.target, reason: q?.reason_ar, hold: plan.price.reservePoints, max: plan.price.maxChargePoints, lines: listCapLinesAr(plan).length };
};
const edited = (plan: PricedPlan, count: number): PricedPlan => {
  const e = applyPlanEdits(plan, { count }) as any;
  expect(e.ok, e.errorAr).toBe(true);
  return e.plan;
};

describe("M1, M1b: a list longer than one call takes is planned at one call", () => {
  it.each([[11, "١١"], [25, "٢٥"]])("%i pages: 10 are planned, held and delivered, and the card says so", async (n) => {
    const { plan, sample } = await fetchCard(n as number, "اقرأ الصفحات دي");
    expect(sample.note ?? JSON.stringify(sample)).toContain("its expected_rows is 10");
    expect(facts(plan)).toMatchObject({ planned: 10, items: 10, total: 10, given: n, hold: 104, max: 90, lines: 1 });
    expect(facts(plan).reason).toBeUndefined();
    const run = await approveAndRun(plan);
    expect(run).toMatchObject({ held: 104, sent: 1, delivered: 10, charged: 90, returned: 14, end: "اكتملت المهمة." });
  }, 60_000);

  it.each([
    ["25", 25, "اقرأ ال 25 صفحة دي وهات العنوان", 25], ["٢٥", 25, "هات العنوان من ٢٥ صفحة: ", 25], ["11", 11, "عايز عنوان ١١ صفحة", 11], ["40 asked, 12 pasted", 12, "عايز عنوان ٤٠ صفحة", 40],
  ] as const)("the number in the request (%s) is not restored over the cap, and the reason is shown", async (_label, n, words, requested) => {
    const { plan } = await fetchCard(n, words);
    expect(facts(plan)).toEqual({ planned: 10, items: 10, total: 10, given: n, requested, target: 10, reason: REASON_AR, hold: 104, max: 90, lines: 1 });
    const run = await approveAndRun(plan);
    expect(run).toMatchObject({ held: 104, sent: 1, delivered: 10, charged: 90, returned: 14 });
    expect(run.end).toContain(REASON_AR);
    expect(run.end).not.toContain("المصدر لم يعد يعطي");
  }, 60_000);

  it("asked for fewer than one call takes: that number, no reason", async () => {
    const { plan } = await fetchCard(25, "عايز عنوان ٧ صفحات من دول");
    expect(facts(plan)).toMatchObject({ planned: 7, items: 7, total: 10, given: 25, requested: 7, hold: 97, lines: 0 });
    expect(facts(plan).reason).toBeUndefined();
  }, 60_000);

  it("C1: exactly the maximum is as before: no marker, no reason, no line", async () => {
    const { plan } = await fetchCard(10, "عايز عنوان ١٠ صفحات");
    expect(facts(plan)).toEqual({ planned: 10, items: 10, total: 10, given: undefined, requested: 10, target: 10, reason: undefined, hold: 104, max: 90, lines: 0 });
    expect(await approveAndRun(plan)).toMatchObject({ delivered: 10, charged: 90, end: "اكتملت المهمة." });
  }, 60_000);
});

describe("M3, M3b: a count edit on a capped card", () => {
  it("never goes above one call, and drops the reason", async () => {
    const { plan } = await fetchCard(25, "اقرأ ال 25 صفحة دي");
    const five = facts(edited(plan, 5));
    expect(five).toMatchObject({ planned: 5, items: 5, hold: 93, max: 81, lines: 0 });
    expect(five.reason).toBeUndefined();
    const back = facts(edited(plan, 25));
    expect(back).toMatchObject({ planned: 10, items: 10, hold: 104, lines: 1 });
    expect(back.reason).toBeUndefined();
  }, 60_000);
});

describe("M1c: the number is the confirmed companies count", () => {
  it.each([101, 250])("%i companies in a 100-max list tool: 100 planned with the reason", async (n) => {
    const { plan } = await glassCard(n, `هات بيانات ${n} شركة من الروابط دي`);
    expect(facts(plan)).toEqual({ planned: 100, items: 100, total: 100, given: n, requested: n, target: 100, reason: REASON_AR, hold: 1031, max: 897, lines: 1 });
  }, 60_000);

  it("100 companies: no reason, no line", async () => {
    const { plan } = await glassCard(100, "هات بيانات 100 شركة من الروابط دي");
    expect(facts(plan)).toMatchObject({ planned: 100, total: 100, given: undefined, reason: undefined, hold: 1031, lines: 0 });
  }, 60_000);

  /** A rebuilt companies + managers plan (the recovery path validates without «short allowed», so plan.ts scales the stage back to the confirmed count). */
  async function recovered(n: number, o: { asked?: boolean; savedCallsOnly?: boolean } = {}) {
    // the request asks for a manager per company, which a companies-only proposal does not have, so this first proposal is refused; the recovery rebuilds from the sample
    const a = await planned(glassList(n, `هات بيانات ${n} شركة من الروابط دي ومعاها مدير لكل شركة`));
    const { ctx, h, sample, mapped, store } = a;
    const people = await h("treg_call")({ endpoint_id: PEOPLE_TOOL, params: { company_linkedin_url: "https://www.linkedin.com/company/co0" }, why: "people sample" });
    expect(people.ok, people.message).toBe(true);
    store.missions.get("msn_list")!.plan = undefined as never;
    ctx.state.proposedPlan = null;
    ctx.understoodPeople = { per_parent: 1, noun_ar: "مدير", parent_ar: "شركة" } as any;
    if (o.asked) await updateRunState(store, "msn_list", (r: any) => ({ ...r, peopleRecoveryAsked: true }));
    ctx.state.lastRootStages = o.savedCallsOnly ? [] : [{ key: "companies", title_ar: "الشركات", endpoint_id: GLASS, expected_rows: 100, target_reason_ar: REASON_AR, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }], measured_by: [sample.call_id], yield_from: mapped.output_id, sample_rows: [] }] as any;
    return recoverCompanyPeoplePlan(ctx, () => undefined) as Promise<any>;
  }
  const offer = (plan: PricedPlan, wallet: number) => {
    const v = affordableVersionOf(plan, wallet)!;
    const { hold_cap_preview: _locked, ...selected } = v.plan as any;
    return { count: v.count, plan: selected as PricedPlan };
  };

  it.each([
    ["250, root stage", 250, {}], ["250, saved calls only", 250, { savedCallsOnly: true }], ["250, already asked", 250, { asked: true }], ["101, root stage", 101, {}], ["101, already asked", 101, { asked: true }],
  ] as const)("recovery over 100 companies (%s): the locked preview, and offers of at most 100", async (_label, n, o) => {
    const r = await recovered(n, o);
    expect(r.kind, JSON.stringify(r.diagnostic)).toBe("plan");
    expect(r.plan.hold_cap_preview).toBeTruthy();
    expect(facts(r.plan)).toMatchObject({ planned: n, items: 100, total: 100, given: n });
    for (const [wallet, count] of [[3000, 29], [5000, 49], [9999, 100]] as const) {
      const got = offer(r.plan, wallet);
      expect(got.count, `wallet ${wallet}`).toBe(count);
      for (const st of got.plan.stages as any[]) expect(st.planned_rows, `wallet ${wallet}`).toBeLessThanOrEqual(100);
      expect((got.plan.stages[0] as any).engine.params.input.length).toBeLessThanOrEqual(100);
      expect(planCannotRun(got.plan, catalog)).toBe(false);
    }
  }, 90_000);

  it("the offer of 100 companies runs: 100 items sent in one call, nothing above", async () => {
    const r = await recovered(250);
    const run = await approveAndRun(offer(r.plan, 9999).plan);
    expect(run).toMatchObject({ held: 9905, listSent: [100], delivered: 101, charged: 4350, returned: 5555 });
  }, 90_000);

  // with the job limit at its highest setting, these rebuilt plans fit under it, so they are ordinary cards and not locked previews
  it.each([100, 101, 250])("a rebuilt card of %i companies that is not a locked preview never plans above what one job reads", async (n) => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "25000");
    try {
      const r = await recovered(n);
      // the control: at 100 the same path does produce a card
      if (n === 100) expect(r.kind, JSON.stringify(r.diagnostic)).toBe("plan");
      const above = ((r.plan?.stages ?? []) as any[]).filter((st) => st.engine?.list_input?.given !== undefined && st.planned_rows > st.engine.list_input.total);
      expect(r.plan?.hold_cap_preview).toBeFalsy();
      expect(above.map((st) => [st.planned_rows, st.engine.list_input.total])).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 90_000);
});

/** The LLM planner on a narrowed catalog (the batch tool is the only source of its capability), with a scripted model and a fake gateway. */
async function llmCard(n: number, from: TregCatalog = catalog) {
  const only = from.endpoints.filter((e) => e.capability !== from.byId.get(BATCH)!.capability || e.id === BATCH);
  const narrow = { ...from, endpoints: only, byId: new Map(only.map((e) => [e.id, e])) };
  const domains = Array.from({ length: n }, (_, i) => `company${i}.example`);
  const answers: Record<string, unknown[]> = {
    request_plan: [{ decision: "plan", understanding_ar: "قراءة صفحات القائمة.", assumptions_ar: [], missing: [], accepts_available: false, company_count: null, people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [] }, steps: [{ key: "p", title_ar: "الصفحات", platform: "companies", capability: capabilityOf(narrow.byId.get(BATCH)!), parent: null, deliver: true, count: { total: null, per_parent: null, all: false }, source: null, topic: "صفحات", search_terms: [], period: null, country: null, language: null }] }],
    tool_choice: [{ options: [{ endpoint_id: BATCH, params: { domains }, cursor_input: null, parent_input: null, more_params: [] }] }],
    field_map: [{ fields: { id: ["domain"], title: ["name"], link: ["website"] } }],
  };
  const model: PlannerModel = async ({ tool }) => { const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0.001 }; };
  const files = new Map<string, string>();
  const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); }, addEvent: async () => undefined } as never;
  const gateway = { tregCall: async ({ params }: { params: { domains: string[] } }) => { const call_id = "call_0001"; files.set(RAW_PATH(call_id), JSON.stringify({ data: params.domains.map((u) => ({ domain: u, name: `co ${u}`, website: `https://${u}` })) })); return { ok: true, call_id, http_status: 200, rows_in_page: params.domains.length, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id }; } } as never;
  const probe = plannerProbeOf({ catalog: narrow, store, mission: { id: "msn_l" } as never, gateway }, () => undefined);
  const r: any = await planWithLlm({ words: ["اقرأ لي صفحات القائمة"], request: "" }, { model, catalog: narrow, access: null, today: "2026-12-30", accept: () => true, probe, log: () => undefined, readPage: async (id: string) => { const raw = files.get(RAW_PATH(id)); return raw ? JSON.parse(raw) : null; } } as unknown as LlmPlannerDeps);
  expect(r.kind, JSON.stringify(r).slice(0, 400)).toBe("plan");
  return r.plan as PricedPlan;
}

describe("M2: the planner that runs in production", () => {
  it.each([101, 250])("%i domains in a 100-max batch tool: 100 planned, and the card says so", async (n) => {
    const plan = await llmCard(n);
    expect(facts(plan)).toMatchObject({ planned: 100, items: 100, total: 100, given: n, hold: 8141, lines: 1 });
  }, 60_000);

  it("C1: 100 domains are as before", async () => {
    expect(facts(await llmCard(100))).toMatchObject({ planned: 100, items: 100, total: 100, given: undefined, hold: 8141, lines: 0 });
  }, 60_000);

  it("C2: a per-record list whose bill does not count items is not capped; the delivered-rows cap still is", async () => {
    const batch = catalog.byId.get(BATCH)!;
    const { count: _count, ...rows } = batch.cost!.bill!.rows! as any;
    const loose = { ...batch, cost: { ...batch.cost!, bill: { ...batch.cost!.bill!, rows } } };
    const copy = { ...catalog, endpoints: catalog.endpoints.map((e) => (e.id === BATCH ? loose : e)), byId: new Map(catalog.byId).set(BATCH, loose) } as TregCatalog;
    expect(facts(await llmCard(101, copy))).toMatchObject({ planned: 101, total: 101, given: undefined, lines: 0 });
    expect(listPlannedRows(6000, loose)).toBe(5000);
    expect(listPlannedRows(6000)).toBe(5000);
    expect(listPlannedRows(6000, batch)).toBe(100);
  }, 60_000);
});

const engine = (endpoint_id: string, params: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ endpoint_id, params, cursor_param: null, map_code: "return inputs.page", map_file_id: "page", parent_binding: null, built_by: "code", ...extra });
const stage = (endpoint_id: string, params: Record<string, unknown>, rows: number, extra: Record<string, unknown> = {}, engineExtra: Record<string, unknown> = {}): PricedStage =>
  ({ key: "s", title_ar: "النتائج", planned_rows: rows, expected_rows: rows, parent_key: null, deliver: true, endpoint_id, columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.01, yield_share: 1, review_share: 0, engine: engine(endpoint_id, params, engineExtra), ...extra }) as unknown as PricedStage;
/** A card stored before these rules, priced by the code's own re-pricing. */
const stored = (stages: PricedStage[]): PricedPlan => {
  const plan = { summary_ar: "نتائج", stages, price: { ...priceMissionByCode(stagePriceInputs(stages)), pricedUnder: CATALOG_PRICE_REV } } as unknown as PricedPlan;
  return { ...plan, price: { ...repriceStoredPlan(plan), pricedUnder: CATALOG_PRICE_REV } };
};
const OVER = { urls: urls(11) };
const BAD_VALUE = { people: [{ githubUsername: "a" }], outputType: "both" };
const NO_LOGIN = { query: "coffee" };

describe("M4, M5: a stored card whose every call would be refused is never approved", () => {
  it.each([
    ["more items than one call takes", FETCH, OVER, 11, "items"],
    ["a value outside the declared list", ENUM_TOOL, BAD_VALUE, 1, "enum"],
    ["a topic search that needs a login", LOGIN_TOOL, NO_LOGIN, 10, "login"],
  ] as const)("%s: nothing held, nothing sent", async (_label, id, params, rows, only) => {
    // each card fails one of the three checks only
    expect(billItemsOverMax(catalog.byId.get(id)!, params)).toBe(only === "items");
    expect(declaredEnumViolation(id, params) !== null).toBe(only === "enum");
    expect(sessionRestriction(id, params) !== null).toBe(only === "login");
    const plan = stored([stage(id, params, rows)]);
    expect(planCannotRun(plan, catalog)).toBe(true);
    expect(await approveAndRun(plan)).toMatchObject({ refused: "plan_changed", held: 0, sent: 0, balance: 10_000 });
  }, 60_000);

  it("the customer's page shows the line with no price and no approve button, and the approve request answers 409", async () => {
    const db = createMemoryDb();
    const money = fakeMoneyClient();
    const rpc = vi.fn(withAtomicMissionApproval(db, money).rpc);
    const client: any = { from: (t: string) => db.from(t), rpc };
    db.seed("missions", [{ id: "msn_h", user_id: USER_ID, status: "plan_ready", request_text: "صفحات", plan: stored([stage(FETCH, OVER, 11)]), plan_public: { summary_ar: "صفحات", stages: [] }, created_at: "2026-12-29T10:00:00Z", updated_at: "2026-12-29T10:00:00.000Z" }]);
    const page = await loadCustomerMission(client, { id: "msn_h", userId: USER_ID });
    if (!page.ok) throw new Error("no page");
    expect(page.view.affordability).toMatchObject({ mode: "edit", toolUnavailable: true, reservePoints: null });
    const markup = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: page.view as any, isGuest: false, authoritative: true, onAct: () => undefined } as any));
    expect(markup).toContain(UNAVAILABLE_AR);
    expect(markup).not.toContain('data-testid="agent-approve"');
    expect(await approveForCustomer(client, { id: "msn_h", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: page.view.approvalVersion })).toMatchObject({ ok: false, status: 409, error: UNAVAILABLE_AR });
    expect(rpc.mock.calls).toEqual([]);
    expect(money.calls).toEqual([]);
  });
});

describe("counter-cases: a card that can run stays approvable", () => {
  const sources = (...params: Record<string, unknown>[]) => ({ sources: params.map((p, i) => ({ name: `s${i}`, params: p })) });
  const parentBound = { parent_binding: { param: "query", from: "name" } };
  it.each([
    ["C1: exactly the maximum", stage(FETCH, { urls: urls(10) }, 10)],
    ["C3: a declared value", stage(ENUM_TOOL, { people: [{ githubUsername: "a" }], outputType: "linkedin" }, 1)],
    ["C3: the value left out", stage(ENUM_TOOL, { people: [{ githubUsername: "a" }] }, 1)],
    ["C3: one account's posts need no login", stage(LOGIN_TOOL, { query: "from:someone" }, 10)],
    ["C4: a step bound to its parent gets its values at run time", stage(LOGIN_TOOL, NO_LOGIN, 10, {}, parentBound)],
    ["C4: a funded recipe is not judged", stage(FETCH, OVER, 11, {}, { funded_recipe_version: 1 })],
    ["C4: a funded stage is not judged", stage(FETCH, OVER, 11, { execution_funding: {} })],
    ["C5: one good source and one bad source", stage(LOGIN_TOOL, NO_LOGIN, 10, {}, sources({ query: "from:someone" }, NO_LOGIN))],
  ])("%s", (_label, st) => {
    expect(planCannotRun({ stages: [st] }, catalog)).toBe(false);
  });

  it("every source bad: refused", () => {
    expect(planCannotRun({ stages: [stage(LOGIN_TOOL, NO_LOGIN, 10, {}, sources(NO_LOGIN, NO_LOGIN))] }, catalog)).toBe(true);
  });
});
