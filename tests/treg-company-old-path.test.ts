import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway, VALIDATION_CLASS_KEY, VALIDATION_SIG_KEY } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { executeTregCall, isStructuredValidationBody, type TregCallResult } from "../src/functions/shared/tregClient";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";

/**
 * DT-20261128-treg-company-tools PR-5, the old path (D-0304, D-0306, D-0307, D-0308). Every provider answer is fake; no model or provider is paid.
 */

afterEach(() => { vi.unstubAllGlobals(); });

/** A planning gateway whose transport is either the real TREG client over a stubbed fetch, or a queue of client results. */
function gatewayWith(transport: { fetchAnswers?: Array<() => Response>; results?: TregCallResult[] }, priorCalls: Parameters<typeof createGateway>[0]["priorCalls"] = []) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_r4_memo", user_id: USER_ID, request_text: "عايز منشورات", status: "planning" });
  store.missions.set(mission.id, mission);
  const fetches: string[] = [];
  const answers = [...(transport.fetchAnswers ?? [])];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    fetches.push(String(url));
    const next = answers.shift();
    if (!next) throw new Error("no fake answer for this fetch");
    return next();
  }));
  const queue = [...(transport.results ?? [])];
  const fake = vi.fn(async () => { const next = queue.shift(); if (!next) throw new Error("no fake result"); return next; });
  const { recorder, commit, rows } = fakeRecorder();
  const gateway = createGateway({
    store, client: { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) },
    missionId: mission.id, userId: USER_ID, jobId: null, phase: "planning", access: NOT_ADMIN, catalog: loadTregCatalog(),
    budget: createJobCallBudget({ ceilingUsd: 0.5, spentUsd: 0 }), recorder, commit,
    call: transport.results ? fake : executeTregCall, token: "fake", defaultPurpose: mission.request_text, counter: { seq: 0 }, priorCalls,
  });
  return { gateway, store, mission, fetches, fake, reservations: rows };
}
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "x-treg-cost-micro": "0" } });
const SAME = { endpoint_id: POSTS_ENDPOINT, params: { query: "same inputs" } };

describe("D-0308 R4: only a typed validation failure is remembered", () => {
  it("(c) a real HTTP 422, then the identical call → refused repeat_validation_failed, one provider send, nothing reserved for the second", async () => {
    const h = gatewayWith({ fetchAnswers: [json(422, { message: "The value is not valid." })] });
    const first = await h.gateway.tregCall(SAME);
    expect(first).toMatchObject({ ok: false, failed: true, http_status: 422 });
    const reservedAfterFirst = h.reservations.length;
    const second = await h.gateway.tregCall(SAME);
    expect(second).toMatchObject({ ok: false, refused: "repeat_validation_failed" });
    expect(h.fetches).toHaveLength(1);
    expect(h.reservations.length).toBe(reservedAfterFirst);
    const calls = await h.store.listCalls(h.mission.id);
    expect(calls[0].params_digest?.[VALIDATION_CLASS_KEY]).toBe("validation");
    expect(typeof calls[0].params_digest?.[VALIDATION_SIG_KEY]).toBe("string");
    expect(calls[1]).toMatchObject({ status: "refused", refused_reason: "repeat_validation_failed" });
  });

  it("(c) a 422 then CORRECTED inputs → called", async () => {
    const h = gatewayWith({ fetchAnswers: [json(422, { message: "bad" }), json(200, { data: [{ id: "1", text: "a" }] })] });
    await h.gateway.tregCall(SAME);
    const fixed = await h.gateway.tregCall({ endpoint_id: POSTS_ENDPOINT, params: { query: "corrected inputs" } });
    expect(fixed).toMatchObject({ ok: true });
    expect(h.fetches).toHaveLength(2);
  });

  it("a real HTTP 400 with a structured per-field report → remembered", async () => {
    const h = gatewayWith({ fetchAnswers: [json(400, { errors: [{ field: "query", message: "too short" }] })] });
    await h.gateway.tregCall(SAME);
    expect(await h.gateway.tregCall(SAME)).toMatchObject({ refused: "repeat_validation_failed" });
    expect(h.fetches).toHaveLength(1);
  });

  it("pin: the first answer is UNCLASSIFIED (HTTP 200 with an error string = synthetic 400) and the identical retry recovers and is called", async () => {
    const h = gatewayWith({ fetchAnswers: [json(200, { error: "temporarily unavailable" }), json(200, { data: [{ id: "1", text: "a" }] })] });
    const first = await h.gateway.tregCall(SAME);
    expect(first).toMatchObject({ ok: false, failed: true, http_status: 400 });
    const retry = await h.gateway.tregCall(SAME);
    expect(retry).toMatchObject({ ok: true });
    expect(h.fetches).toHaveLength(2);
    const calls = await h.store.listCalls(h.mission.id);
    expect(calls[0].params_digest?.[VALIDATION_CLASS_KEY]).toBeUndefined();
  });

  it("an untyped real HTTP 400 (a plain message) → not remembered, the identical retry is called", async () => {
    const h = gatewayWith({ fetchAnswers: [json(400, { message: "bad request" }), json(200, { data: [{ id: "1", text: "a" }] })] });
    await h.gateway.tregCall(SAME);
    expect(await h.gateway.tregCall(SAME)).toMatchObject({ ok: true });
    expect(h.fetches).toHaveLength(2);
  });

  it.each([
    ["402 price cap", { httpStatus: 402, isRouteMaxCost: true, error: "route_max_cost" }],
    ["402 endpoint payment", { httpStatus: 402, paymentScope: "endpoint" as const, error: "payment" }],
    ["404", { httpStatus: 404, error: "http_404" }],
    ["429", { httpStatus: 429, error: "http_429" }],
    ["500", { httpStatus: 500, error: "http_500" }],
  ])("%s → not remembered, the identical retry is called", async (_label, failure) => {
    const failed = tregResult(null, 0, { ok: false, ...failure } as Partial<TregCallResult>);
    const h = gatewayWith({ results: [failed, tregResult({ data: [{ id: "1", text: "a" }] }, 0)] });
    await h.gateway.tregCall(SAME);
    expect(await h.gateway.tregCall(SAME)).toMatchObject({ ok: true });
    expect(h.fake).toHaveBeenCalledTimes(2);
  });

  it("a remembered failure holds across a new gateway of the same planning (seeded from the record)", async () => {
    const h = gatewayWith({ fetchAnswers: [json(422, { message: "bad" })] });
    await h.gateway.tregCall(SAME);
    const prior = await h.store.listCalls(h.mission.id);
    const again = gatewayWith({ fetchAnswers: [] }, prior);
    expect(await again.gateway.tregCall(SAME)).toMatchObject({ refused: "repeat_validation_failed" });
    expect(again.fetches).toHaveLength(0);
  });

  it("the client types only a structured per-field report as validation", () => {
    expect(isStructuredValidationBody({ detail: [{ loc: ["body", "query"], msg: "field required" }] })).toBe(true);
    expect(isStructuredValidationBody({ errors: [{ path: "filters.size", message: "x" }] })).toBe(true);
    expect(isStructuredValidationBody({ error: "bad" })).toBe(false);
    expect(isStructuredValidationBody({ detail: "bad" })).toBe(false);
    expect(isStructuredValidationBody({ errors: [{ message: "no field named" }] })).toBe(false);
    expect(isStructuredValidationBody({ errors: [] })).toBe(false);
  });
});

/* ───────────── the old path end to end (runPlanning with a scripted planning model and fake providers) ───────────── */
import { createFakeDriver } from "../agent/src/fakeDriver";
import { runExecution, runPlanning } from "../agent/src/runMission";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { settlementCharge } from "../src/lib/agentMission/price";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { REQUESTED_CONDITIONS_PATH, RECOVERY_CHOICE_PATH, buildRecoveryChoice, conditionAppliedBy, conditionsDetailLineOf, readRequestedConditions } from "../agent/src/companyPeopleRecovery";
import { buildTools, companyOnlyIntentOf, newRunState, CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR, type ToolContext } from "../agent/src/tools";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { answerForCustomer } from "../src/lib/agentMission/customerActions";
import { PR5_COPY, SOURCES_FAILED_AR, EMPTY_SOURCE_AR } from "../src/lib/agentMission/refusal";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { LLM_PLANNER_SETTING_KEY } from "../src/lib/agentMission/llmPlannerFlag";

const EXACT = "عايز ٢٥ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
const TOMBA = "tomba.companies.search.reveal";
const QUICK = "quickenrich.companies.search";
const PEOPLE_TREG = "icypeas.people.search";
const companiesStep = { key: "companies", title_ar: "شركات البرمجيات في مصر", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 25, all: false }, search_terms: ["برمجيات"], country: "مصر" };
const noPeople = { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] };
const understandingOf = (steps: unknown[] = [companiesStep], people = noPeople) => ({ decision: "plan", missing: [], understanding_ar: "شركات برمجيات في مصر", steps, accepts_available: false, people_of_companies: people });
/** The conditions the funded tool choice mapped (written by the planner run in production; seeded here). */
const CONDITIONS = [
  { key: "industries", names: ["industries", "current_company_industry"], values: ["Software Development"] },
  { key: "headquarters_countries", names: ["headquarters_countries", "company_hq_country"], values: ["Egypt"] },
  { key: "company_size", names: ["company_size", "employee_count_range"], values: ["51 to 200"] },
];
/** Test data: the customer's own words for each seeded condition in EXACT. */
const SAID_OF: Record<string, string> = { industries: "برمجيات", headquarters_countries: "مصر", company_size: "من ٥١ لـ٢٠٠ موظف" };
const companiesPage = (prefix: string, n = 10) => ({ data: { companies: Array.from({ length: n }, (_, i) => ({ name: `${prefix} ${i}`, website_url: `${prefix.toLowerCase()}${i}.example`, linkedin_url: `https://linkedin.com/company/${prefix.toLowerCase()}-${i}`, city: "Cairo", country: "EG", industry: "Software Development", company_size: "51-200" })) } });
const peoplePage = { data: { people: [{ full_name: "Person One", job_title: "CTO", company: "towebia.com", linkedin: "https://linkedin.com/in/p1" }] } };

interface OldPathWorld {
  request?: string; answer?: string | null; understanding?: unknown; steps: Parameters<typeof createFakeDriver>[0];
  answers?: Record<string, (o: TregCallOptions) => TregCallResult>; conditions?: unknown[] | null; store?: ReturnType<typeof createMemoryStore>; id?: string; failReserve?: boolean;
  /** D-0327: the planner's conditions answer and funded tool-choice answer, verbatim (default: derived from `conditions`; no tool choice) */
  asked?: unknown; toolChoice?: unknown;
  /** D-0371 (B3): the worker's stored customer words (the size range and the card audit read them); the nudge run's script; the card audit model; the planner switched off */
  words?: boolean; nudge?: Parameters<typeof createFakeDriver>[0]; auditModel?: unknown; plannerOff?: boolean;
  /** D-0371: the seeded conditions file stands for the planner's own hand-over record (with the located size quote, P12; its own storing is pinned in treg-company-admission T6): the planner's rewrite of it is not applied */
  pinConditions?: boolean;
  /** DT-20261202-size-next (P09): the customer's typed turns the worker reads (default: the request), and a catalog of this world (default: the real one) */
  typed?: string[]; catalog?: ReturnType<typeof loadTregCatalog>;
}
async function oldPath(w: OldPathWorld) {
  const store = w.store ?? createMemoryStore();
  const id = w.id ?? "msn_old_path";
  const existing = store.missions.get(id);
  const m = existing ? { ...existing, status: "planning", ...(w.answer !== undefined ? { answer_text: w.answer } : {}) } : newMission({ id, user_id: USER_ID, status: "planning", request_text: w.request ?? EXACT, ...(w.answer ? { answer_text: w.answer } : {}) });
  store.missions.set(id, m as never);
  if (!existing && w.conditions !== null) await store.putFile(id, REQUESTED_CONDITIONS_PATH, JSON.stringify({ conditions: w.conditions ?? CONDITIONS }), "application/json");
  const sent: string[] = [];
  const call = vi.fn(async (o: TregCallOptions) => {
    sent.push(o.endpointId);
    const answer = w.answers?.[o.endpointId];
    if (!answer) throw new Error(`no fake answer for ${o.endpointId}`);
    return answer(o);
  });
  const logs: string[] = [];
  const peopleSearch = vi.fn(async () => ({ ok: true, call_id: "w1", rows_in_page: 1, first_rows: [{ name: "x" }] }));
  const web = { parsePage: vi.fn(), webSearch: vi.fn(), webScrape: vi.fn(), peopleSearch };
  const rec = fakeRecorder({ failReserve: w.failReserve });
  const money = fakeMoneyClient();
  // the planner's own conditions call reads the same conditions this world seeds (production writes the file from it; D-0320 6c keeps them on the no-option hand-over)
  const asked = (w.conditions === null ? null : (w.conditions ?? CONDITIONS) as Array<{ key: string; values?: string[] }>);
  const conditionsAnswer = asked ? { conditions: asked.map((c) => ({ key: c.key, values: c.values ?? [], said: SAID_OF[c.key] ?? "", ...(c.key === "company_size" ? { min: 51, max: 200 } : {}) })) } : null;
  const model = vi.fn(async ({ tool }: { tool: { name: string } }) => (tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(w.understanding ?? understandingOf())), costUsd: 0.001 }
    : tool.name === "requested_conditions" && (w.asked !== undefined || conditionsAnswer) ? { input: w.asked !== undefined ? w.asked : conditionsAnswer, costUsd: 0 }
    : tool.name === "tool_choice" && w.toolChoice !== undefined ? { input: w.toolChoice, costUsd: 0 } : null));
  const deps = {
    store, client: money.client, catalog: w.catalog ?? loadTregCatalog(), driver: createFakeDriver(w.steps, w.nudge ? { nudgeScript: w.nudge } : {}), recorder: rec.recorder, commit: rec.commit, call: call as never,
    web: web as never, webAvailable: { firecrawl: false, contextdev: true }, plannerModel: model as never,
    models: { planning: "fake", execution: "fake" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined,
    log: (line: string) => { logs.push(line); },
    ...(w.words || w.typed ? { readMissionWords: async () => ({ current: w.typed ?? [w.request ?? EXACT], earlier: [] }) } : {}),
    ...(w.auditModel ? { auditModel: w.auditModel } : {}),
  };
  if (w.pinConditions) { const put = store.putFile.bind(store); store.putFile = (async (mid: string, path: string, ...rest: unknown[]) => (path === REQUESTED_CONDITIONS_PATH && mid === id ? undefined : (put as any)(mid, path, ...rest))) as never; }
  if (w.plannerOff) { const read = store.readSettings.bind(store); store.readSettings = async () => ({ ...(await read()), [LLM_PLANNER_SETTING_KEY]: false }); }
  const runs = vi.spyOn(deps.driver, "run");
  const updates: Array<Record<string, unknown>> = [];
  const update = store.updateMission.bind(store);
  store.updateMission = (async (mid: string, patch: Record<string, unknown>) => { if (mid === id) updates.push(patch); return update(mid, patch as never); }) as never;
  await runPlanning(deps as never, m as never);
  const mission = store.missions.get(id)!;
  return { store, mission, sent, call, peopleSearch, money, deps, rec, logs, runs, updates, events: store.events.filter((e) => e.mission_id === id) };
}
const WHY = "the cheaper source does not carry the size filter";
const tombaCall = (filters: Record<string, unknown>) => ({ tool: "treg_call", args: { endpoint_id: TOMBA, params: { filters, page: 1 }, why: WHY } });
const FULL_FILTERS = { industry: { include: ["software development"] }, company_size: { include: ["51-200"] }, location_country: { include: ["EG"] } };

describe("D-0308 R3: the people veto applies only on PROVEN company-only intent", () => {
  it("company-only intent: no people ask, no people step, no explicit per-company people number (an implied one is not proof)", () => {
    expect(companyOnlyIntentOf(understandingOf() as never, EXACT)).toBe(true);
    expect(companyOnlyIntentOf(understandingOf() as never, "عايز ٥ شركات ومعاهم صناع القرار")).toBe(true);
    // an explicit per-company number the customer wrote: not proven company-only, the people stay a step
    expect(companyOnlyIntentOf(understandingOf() as never, "عايز ٥ شركات برمجيات في مصر ومن كل شركة ٢ مدير")).toBe(false);
    expect(companyOnlyIntentOf(understandingOf([companiesStep], { ...noPeople, asked: true, title_ar: "المديرون" }) as never, EXACT)).toBe(false);
    expect(companyOnlyIntentOf(understandingOf([{ ...companiesStep, platform: "people", capability: "people.search" }]) as never, "عايز ١٠ مديرين تسويق في مصر")).toBe(false);
    expect(companyOnlyIntentOf(null, EXACT)).toBe(false);
  });

  it("pin: the exact size request → 0 TREG people calls AND 0 direct people_search calls, both refused before reserve", async () => {
    const w = await oldPath({
      steps: [tombaCall(FULL_FILTERS), { tool: "treg_call", args: { endpoint_id: PEOPLE_TREG, params: { query: { currentCompanyWebsite: { include: ["towebia.com"] } }, pagination: { size: 2 } }, why: WHY } }, { tool: "people_search", args: { query: "employees of software companies in Egypt", country: "EG", why: WHY } }],
      answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178), [PEOPLE_TREG]: () => tregResult(peoplePage, 0.01) },
    });
    expect(w.sent).toEqual([TOMBA]);
    expect(w.peopleSearch).not.toHaveBeenCalled();
    const calls = await w.store.listCalls(w.mission.id);
    expect(calls.map((c) => c.endpoint_id)).toEqual([TOMBA]);
  });

  it("pin: a STANDALONE people request (a people root step) → the people call happens", async () => {
    const w = await oldPath({
      request: "عايز ١٠ مديرين تقنية في شركات برمجيات مصرية",
      understanding: understandingOf([{ ...companiesStep, key: "people", title_ar: "مديرو التقنية", platform: "people", capability: "people.search", count: { total: 10, all: false } }]),
      steps: [{ tool: "treg_call", args: { endpoint_id: PEOPLE_TREG, params: { query: { currentJobTitle: { include: ["CTO"] } }, pagination: { size: 2 } }, why: WHY } }],
      answers: { [PEOPLE_TREG]: () => tregResult(peoplePage, 0.01) },
      conditions: null,
    });
    expect(w.sent).toContain(PEOPLE_TREG);
  });

  it("pin: the managers request (people asked, a child people step) → the people call happens and recovery treats the people as asked", async () => {
    const w = await oldPath({
      request: "عايز ٥ شركات برمجيات في مصر ومن كل شركة ٢ مدير",
      understanding: understandingOf([{ ...companiesStep, count: { total: 5, all: false } }, { key: "managers", title_ar: "المديرون", platform: "people", capability: "people.search", parent: "companies", deliver: true, count: { per_parent: 2, all: false }, search_terms: [] }], { ...noPeople, asked: true, title_ar: "المديرون", per_company: 2, per_company_text: "٢ مدير" }),
      steps: [tombaCall(FULL_FILTERS), { tool: "treg_call", args: { endpoint_id: PEOPLE_TREG, params: { query: { currentCompanyWebsite: { include: ["towebia0.example"] } }, pagination: { size: 2 } }, why: WHY } }],
      answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178), [PEOPLE_TREG]: () => tregResult(peoplePage, 0.01) },
    });
    expect(w.sent).toEqual([TOMBA, PEOPLE_TREG]);
    // a people request keeps its own path: never the companies closed question
    expect(w.mission.question_ar ?? "").not.toContain(PR5_COPY.B6_OPTION_DELIVER_FOUND_BUTTON);
  });

  it("the tool handlers themselves: with company-only intent both people tools refuse and call nothing; without it they call", async () => {
    const peopleSearch = vi.fn(async () => ({ ok: true, call_id: "w1", rows_in_page: 0, first_rows: [] }));
    const base = { phase: "planning" as const, mission: newMission({ id: "msn_tools", user_id: USER_ID, request_text: EXACT, status: "planning" }), plan: null, store: createMemoryStore(), catalog: loadTregCatalog(), access: NOT_ADMIN, state: newRunState(), web: { peopleSearch } as never, webAvailable: { firecrawl: false, contextdev: true } };
    const tregCall = vi.fn(async () => ({ ok: true }));
    const gateway = { tregCall } as never;
    const vetoed: ToolContext = { ...base, gateway, companyOnlyIntent: true };
    const tools = buildTools(vetoed);
    expect(await tools.find((t) => t.name === "people_search")!.handler({ query: "x" })).toMatchObject({ ok: false, refused: "people_not_asked" });
    expect(await tools.find((t) => t.name === "treg_call")!.handler({ endpoint_id: PEOPLE_TREG, params: {} })).toMatchObject({ ok: false, refused: "people_not_asked" });
    expect(peopleSearch).not.toHaveBeenCalled();
    expect(tregCall).not.toHaveBeenCalled();
    const open = buildTools({ ...base, gateway, state: newRunState() });
    await open.find((t) => t.name === "people_search")!.handler({ query: "x" });
    expect(peopleSearch).toHaveBeenCalledTimes(1);
  });
});

describe("D-0306 B2 (ii): after proven company-only intent a saved people candidate never makes the people «requested»", () => {
  it("a people page saved earlier in this planning + a company-only understanding → the companies closed question, never the people recovery", async () => {
    const store = createMemoryStore();
    const id = "msn_old_path_saved_people";
    await store.addCall({ id: `${id}:call_0009`, mission_id: id, phase: "planning", endpoint_id: PEOPLE_TREG, params_digest: { query: { currentCompanyWebsite: { include: ["towebia0.example"] } } }, status: "ok", refused_reason: null, http_status: 200, rows_returned: 1, cost_usd: 0.01, estimate_usd: 0.01, provider_cost_id: 99, storage_path: "raw/call_0009.json", duration_ms: 10 } as never);
    await store.putFile(id, "raw/call_0009.json", JSON.stringify(peoplePage), "application/json");
    const w = await oldPath({ store, id, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.mission.status).toBe("needs_input");
    expect(w.mission.question_ar!.startsWith(PR5_COPY.B6_QUESTION_TITLE_PARTIAL) || w.mission.question_ar!.startsWith(PR5_COPY.B6_QUESTION_TITLE_ALL_APPLIED)).toBe(true);
    expect(w.mission.plan ?? null).toBeNull();
  });
});

describe("D-0306 B6 + D-0308 R2: a companies request ends in a closed question, never «تعذّر»", () => {
  it("(a)/(b) old path, the planning ends with no plan → the closed question: one option per saved call, the generic people offer (D-0307: never the parser's noun), «عدّل الطلب»", async () => {
    const w = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.mission.status).toBe("needs_input");
    const options = (w.mission.plan_public as { question_options: string[] }).question_options;
    expect(options).toEqual([PR5_COPY.B6_OPTION_DELIVER_FOUND_BUTTON, PR5_COPY.B6_OPTION_PEOPLE, PR5_COPY.B6_OPTION_EDIT]);
    expect(w.mission.question_ar).toContain(PR5_COPY.B6_OPTION_DELIVER_FOUND_BUTTON);
    expect(w.mission.question_ar).not.toContain("موظف");
    expect(w.mission.summary_ar ?? "").not.toContain("تعذّر");
    expect(w.events.some((e) => e.kind === "result")).toBe(false);
    // D-0327 Rule 3: the size the customer wrote is a number-range condition, kept unverified by the funded hand-over → «مش متأكدين منه» even when the saved call carries the same size;
    // industry and country inputs carry other names → «مش متأكدين منه», never assumed
    expect(w.mission.question_ar).toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(w.mission.question_ar).toContain(`${PR5_COPY.KINDS.industry}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(w.mission.question_ar!.startsWith(PR5_COPY.B6_QUESTION_TITLE_PARTIAL)).toBe(true);
  });

  it("pin: ONE broad saved call with no comparator (the incident's quickenrich page: services + country only) → size shown «مش متأكدين منه»", async () => {
    const w = await oldPath({
      steps: [{ tool: "treg_call", args: { endpoint_id: QUICK, params: { services: { exclude: [], include: ["Software"] }, country_code: { exclude: [], include: ["EG"] }, per_page: 10, page: 1 }, why: WHY } }],
      answers: { [QUICK]: () => tregResult(companiesPage("Broad"), 0.04834) },
    });
    expect(w.mission.status).toBe("needs_input");
    expect(w.mission.question_ar).toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(w.mission.question_ar).not.toContain(PR5_COPY.B6_STATUS_APPLIED);
  });

  it("pin (D-0313 P0-3): the status compares the requested value with THAT call's own comparator: matching size → «اتطبق»; wrong size (201–500) → «مش متأكدين منه»; missing size → «مش متأكدين منه»; two values or an exclusion → «مش متأكدين منه»", () => {
    const size = CONDITIONS[2];
    expect(conditionAppliedBy({ filters: { company_size: { include: ["51-200"] } } }, size)).toBe(true);
    expect(conditionAppliedBy({ filters: { company_size: { include: ["201-500"] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { industry: { include: ["software"] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { include: ["51-200", "201-500"] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { include: ["51-200"], exclude: ["11-50"] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { include: ["51-200"] } } }, { ...size, values: [] })).toBe(false);
    expect(conditionAppliedBy({ company_size: ["51 to 200"] }, size)).toBe(true);
  });

  it("pin (D-0317 P0-B): the status reads the operator: only a reviewed positive comparator (include/equals) with the requested value → «اتطبق»; exclusion-only, an unknown operator or mixed operators → «مش متأكدين منه»", () => {
    const size = CONDITIONS[2];
    expect(conditionAppliedBy({ filters: { company_size: { exclude: ["51-200"] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { not_in: ["51-200"] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { exclude: ["51-200"], include: [] } } }, size)).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { equals: "51-200" } } }, size)).toBe(true);
    expect(conditionAppliedBy({ filters: { company_size: { include: ["51-200"] } } }, size)).toBe(true);
    expect(conditionsDetailLineOf({ filters: { company_size: { exclude: ["51-200"] } } }, CONDITIONS)).toMatchObject({ applied: [], waived: ["industries", "headquarters_countries", "company_size"] });
  });

  it.each([
    // D-0327 Rule 3: our size mapping is never proof, so even a matching saved size shows «مش متأكدين منه»
    ["matching size", { include: ["51-200"] }, PR5_COPY.B6_STATUS_UNCERTAIN],
    ["wrong size (201–500)", { include: ["201-500"] }, PR5_COPY.B6_STATUS_UNCERTAIN],
    ["missing size", null, PR5_COPY.B6_STATUS_UNCERTAIN],
  ])("pin (D-0313 P0-3) through planning → render → answer → card: %s shows the true status, and the recipe carries the same status", async (_case, sizeFilter, status) => {
    const filters = { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, ...(sizeFilter ? { company_size: sizeFilter } : {}) };
    const first = await oldPath({ id: `msn_size_${String(status).length}_${sizeFilter ? JSON.stringify(sizeFilter).length : 0}`, steps: [tombaCall(filters)], answers: { [TOMBA]: () => tregResult(companiesPage("Sized"), 0.000178) } });
    expect(first.mission.question_ar).toContain(`${PR5_COPY.KINDS.company_size}: ${status}`);
    const view = customerMissionView({ mission: first.mission as never, requestText: first.mission.request_text, events: [] });
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: view.questionOptionsAr[0], steps: [], answers: {} });
    expect(after.mission.status).toBe("plan_ready");
    const stage = (after.mission.plan as { stages: Array<{ recovery_conditions?: { applied: string[]; waived: string[] } }> }).stages[0];
    // D-0327: every case is «مش متأكدين منه», so the size is always in the recipe's waived list, never applied
    expect(stage.recovery_conditions?.waived).toContain("company_size");
    expect(stage.recovery_conditions?.applied ?? []).not.toContain("company_size");
  });

  it("pin (D-0317 P0-B) the reviewer's chain: an EXCLUSION-ONLY size wire → option text, resume card recovery_conditions, approval, execution and settlement never show «اتطبق» for size nor applied=[\"company_size\"]", async () => {
    const filters = { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, company_size: { exclude: ["51-200"] } };
    const first = await oldPath({ id: "msn_exclusion_only", steps: [tombaCall(filters)], answers: { [TOMBA]: () => tregResult(companiesPage("Excluded"), 0.000178) } });
    expect(first.mission.question_ar).toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(first.mission.question_ar).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    expect(choice.options[0].applied).not.toContain("company_size");
    expect(choice.options[0].waived).toContain("company_size");
    const view = customerMissionView({ mission: first.mission as never, requestText: first.mission.request_text, events: [] });
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: view.questionOptionsAr[0], steps: [], answers: { [TOMBA]: () => tregResult(companiesPage("Excluded"), 0.000178) } });
    expect(after.mission.status).toBe("plan_ready");
    const plan = after.mission.plan as { stages: Array<{ recovery_conditions?: { applied: string[]; waived: string[] } }>; notes_ar?: string };
    expect(plan.stages[0].recovery_conditions?.applied).not.toContain("company_size");
    expect(plan.stages[0].recovery_conditions?.waived).toContain("company_size");
    expect(JSON.stringify(plan)).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
    const approval = await approveMission(after.money.client, { id: after.mission.id, user_id: USER_ID, plan: after.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    await after.store.updateMission(after.mission.id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    after.money.bindDeliveryMissions({ get: (id) => after.store.missions.get(id), park: (id, due) => Object.assign(after.store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await after.store.claimMission("worker-exclusion", 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(after.deps as never, claimed);
    const done = (await after.store.getMission(claimed.id))!;
    expect(done.status).toBe("completed");
    expect(done.charged_points).toBe(settlementCharge({ deliveredUnits: done.delivered_units ?? 0, unitPricePoints: approval.unitPricePoints, reservedPoints: approval.reservePoints }).chargedPoints);
    const settled = done.plan as { stages: Array<{ recovery_conditions?: { applied: string[] } }> } | null;
    expect(settled?.stages[0]?.recovery_conditions?.applied ?? []).not.toContain("company_size");
    expect(JSON.stringify(done)).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
  });

  it("pin P4b (D-0320 item 4): an UNVERIFIED condition is never «اتطبق», whatever the call sent; the reader drops its stored value; a verified match still applies", async () => {
    const size = CONDITIONS[2];
    expect(conditionAppliedBy({ filters: { company_size: { include: ["201-500"] } } }, { ...size, values: ["201 to 500"], unverified: true })).toBe(false);
    expect(conditionAppliedBy({ filters: { company_size: { include: ["201-500"] } } }, { ...size, values: ["201 to 500"] })).toBe(true);
    const store = createMemoryStore();
    await store.putFile("msn_p4b", REQUESTED_CONDITIONS_PATH, JSON.stringify({ conditions: [{ ...size, values: ["201 to 500"], unverified: true }, CONDITIONS[0]] }), "application/json");
    const read = await readRequestedConditions(store, "msn_p4b");
    expect(read[0]).toMatchObject({ key: "company_size", values: [], unverified: true });
    expect(read[1]).toMatchObject({ key: "industries", values: ["Software Development"] });
  });

  it("pin P4c (D-0320 item 4) the full chain: true bounds 51/200 mapped to 201–500 → 0 funded sends; a saved company call with company_size include 201–500 → the option, recovery-choice, resume card recovery_conditions, approval, execution and settlement never show «اتطبق» for size nor applied company_size", async () => {
    const wrong = [CONDITIONS[0], CONDITIONS[1], { ...CONDITIONS[2], values: ["201 to 500"] }];
    const filters = { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, company_size: { include: ["201-500"] } };
    const first = await oldPath({ id: "msn_p4c", conditions: wrong, steps: [tombaCall(filters)], answers: { [TOMBA]: () => tregResult(companiesPage("Wide"), 0.000178) } });
    expect(first.sent.some((id) => id.startsWith("getleadsio."))).toBe(false);
    const stored = JSON.parse((await first.store.getFile(first.mission.id, REQUESTED_CONDITIONS_PATH))!).conditions as Array<{ key: string; values: string[]; unverified?: boolean }>;
    expect(stored.find((c) => c.key === "company_size")).toMatchObject({ values: [], unverified: true });
    expect(first.mission.status).toBe("needs_input");
    expect(first.mission.question_ar).toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(first.mission.question_ar).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
    expect(first.mission.question_ar).not.toContain(PR5_COPY.B6_QUESTION_TITLE_ALL_APPLIED);
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    expect(choice.options[0].applied).not.toContain("company_size");
    expect(choice.options[0].waived).toContain("company_size");
    const view = customerMissionView({ mission: first.mission as never, requestText: first.mission.request_text, events: [] });
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: view.questionOptionsAr[0], steps: [], answers: { [TOMBA]: () => tregResult(companiesPage("Wide"), 0.000178) } });
    expect(after.mission.status).toBe("plan_ready");
    const plan = after.mission.plan as { stages: Array<{ recovery_conditions?: { applied: string[]; waived: string[] } }> };
    expect(plan.stages[0].recovery_conditions?.applied).not.toContain("company_size");
    expect(plan.stages[0].recovery_conditions?.waived).toContain("company_size");
    expect(JSON.stringify(plan)).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
    const approval = await approveMission(after.money.client, { id: after.mission.id, user_id: USER_ID, plan: after.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    await after.store.updateMission(after.mission.id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    after.money.bindDeliveryMissions({ get: (id) => after.store.missions.get(id), park: (id, due) => Object.assign(after.store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await after.store.claimMission("worker-p4c", 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(after.deps as never, claimed);
    const done = (await after.store.getMission(claimed.id))!;
    expect(done.status).toBe("completed");
    expect(done.charged_points).toBe(settlementCharge({ deliveredUnits: done.delivered_units ?? 0, unitPricePoints: approval.unitPricePoints, reservedPoints: approval.reservePoints }).chargedPoints);
    const settled = done.plan as { stages: Array<{ recovery_conditions?: { applied: string[] } }> } | null;
    expect(settled?.stages[0]?.recovery_conditions?.applied ?? []).not.toContain("company_size");
    expect(JSON.stringify(done)).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
  });

  it("the per-call status reads ONLY that call's own wire inputs (no set subtraction across calls)", () => {
    expect(conditionsDetailLineOf({ filters: { company_size: { include: ["51-200"] } } }, CONDITIONS).applied).toEqual(["company_size"]);
    expect(conditionsDetailLineOf({ services: { include: ["Software"] } }, CONDITIONS).waived).toEqual(["industries", "headquarters_countries", "company_size"]);
    expect(conditionsDetailLineOf({ filters: { company_size: { include: [] } }, _company_size: "x" }, CONDITIONS).applied).toEqual([]);
    expect(conditionsDetailLineOf({}, []).line).toBe(PR5_COPY.B6_OTHER_CONDITIONS_UNCERTAIN);
  });

  it("pin: a look-alike pair of distinct calls → distinct buttons; one real render → click → answer storage → the INTENDED call's card, with its conditions in the recipe", async () => {
    const first = await oldPath({
      steps: [tombaCall(FULL_FILTERS), tombaCall({ industry: { include: ["software development"] }, location_country: { include: ["EG"] } })],
      answers: { [TOMBA]: (o) => tregResult(companiesPage(o.params && JSON.stringify(o.params).includes("51-200") ? "Sized" : "Wide"), 0.000178) },
    });
    const options = (first.mission.plan_public as { question_options: string[] }).question_options;
    expect(options.slice(0, 2)).toEqual([...PR5_COPY.B6_OPTION_DELIVER_LOOKALIKE]);
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    const second = choice.options[1];
    expect(second.callId).not.toBe(choice.options[0].callId);
    // the card the customer sees, and the text its button sends
    const view = customerMissionView({ mission: first.mission as never, requestText: first.mission.request_text, events: [] });
    const pressed = view.questionOptionsAr[1];
    // the answer endpoint stores it (a fake database over the same mission row)
    const row = first.store.missions.get(first.mission.id)!;
    const client = {
      from: (table: string) => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table.includes("mission") ? { ...row, user_id: USER_ID } : null }) }) }),
        update: (patch: Record<string, unknown>) => ({ eq: () => ({ eq: async () => { Object.assign(row, patch); return { error: null }; } }) }),
        insert: async () => ({ error: null }),
      }),
    };
    expect(await answerForCustomer(client, { id: row.id, userId: USER_ID, text: ` ${pressed}  ` })).toMatchObject({ ok: true });
    expect(row.answer_text).toBe(options[1]);
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: row.answer_text as string, steps: [], answers: {} });
    expect(after.mission.status).toBe("plan_ready");
    const stage = (after.mission.plan as { stages: Array<{ measured_by?: string[]; recovery_conditions?: { call_id: string; applied: string[]; waived: string[] } }> }).stages[0];
    expect(stage.recovery_conditions?.call_id).toBe(second.callId);
    expect(stage.measured_by).toEqual([second.callId]);
    expect(stage.recovery_conditions?.waived).toContain("company_size");
    expect((after.mission.plan as { assumptions_ar?: string[] }).assumptions_ar).toContain(second.noteAr);
    expect(after.sent).toEqual([]);
  });

  it("a generic answer selects nothing (the request is planned again), and the choice is used once", async () => {
    const first = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: "تمام", steps: [], answers: {} });
    expect(after.mission.status).toBe("needs_input");
    expect(after.mission.plan ?? null).toBeNull();
    expect(after.mission.question_ar!.startsWith(PR5_COPY.B6_QUESTION_TITLE_PARTIAL)).toBe(true);
  });

  it("the chosen call is no longer usable → the same closed question again, never another call's card and never a card without its note", async () => {
    const first = await oldPath({
      steps: [tombaCall(FULL_FILTERS), tombaCall({ industry: { include: ["software development"] }, location_country: { include: ["EG"] } })],
      answers: { [TOMBA]: (o) => tregResult(companiesPage(JSON.stringify(o.params).includes("51-200") ? "Sized" : "Wide"), 0.000178) },
    });
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    await first.store.putFile(first.mission.id, `raw/${choice.options[1].callId}.json`, "not json", "application/json");
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: choice.options[1].label, steps: [], answers: {} });
    expect(after.mission.status).toBe("needs_input");
    expect(after.mission.question_ar).toBe(choice.question);
    expect(after.mission.plan ?? null).toBeNull();
  });

  it("«عدّل الطلب» ends the mission with nothing held or charged", async () => {
    const first = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: PR5_COPY.B6_OPTION_EDIT, steps: [], answers: {} });
    expect(after.mission.status).toBe("cancelled");
  });

  it("D-0313: a company call refused BEFORE any send (the cost reservation failed) is no evidence of a search: no closed question, the existing honest end", async () => {
    const w = await oldPath({ failReserve: true, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.sent).toEqual([]);
    expect(w.mission.status).not.toBe("needs_input");
    expect(w.mission.question_ar ?? "").not.toContain(PR5_COPY.B6_OPTION_EDIT);
  });

  it("(e) every source answered EMPTY → the honest «not found» line with closed alternatives, never a fake plan", async () => {
    const w = await oldPath({ steps: [tombaCall(FULL_FILTERS), { tool: "finish", args: { outcome: "cannot_serve", kind: "empty", summary_ar: "لم نجد شركات مطابقة." } }], answers: { [TOMBA]: () => tregResult({ data: { companies: [] } }, 0) } });
    expect(w.mission.status).toBe("needs_input");
    expect(w.mission.question_ar).toBe(EMPTY_SOURCE_AR);
    expect((w.mission.plan_public as { question_options: string[] }).question_options).toEqual([PR5_COPY.B6_OPTION_PEOPLE, PR5_COPY.B6_OPTION_EDIT]);
  });

  it("(e) every source FAILED → the source-failure line (never «empty»), with closed alternatives", async () => {
    const w = await oldPath({ steps: [tombaCall(FULL_FILTERS), { tool: "finish", args: { outcome: "cannot_serve", kind: "unsupported", summary_ar: "لم نصل إلى المصادر." } }], answers: { [TOMBA]: () => tregResult(null, 0, { ok: false, httpStatus: 503, error: "http_503" }) } });
    expect(w.mission.status).toBe("needs_input");
    expect(w.mission.question_ar).toBe(SOURCES_FAILED_AR);
  });

  it("the option texts are persisted exactly as the card renders them (the same normalizer as the customer view and the answer endpoint)", async () => {
    const w = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    const view = customerMissionView({ mission: w.mission as never, requestText: w.mission.request_text, events: [] });
    const choice = JSON.parse((await w.store.getFile(w.mission.id, RECOVERY_CHOICE_PATH))!);
    expect(view.questionOptionsAr.map((t) => t.replace(/\s+/g, " ").trim())).toEqual(choice.options.map((o: { label: string }) => o.label));
    expect(buildRecoveryChoice).toBeTypeOf("function");
  });
});

/* ───────────── PR-6 fix 1 (D-0327): no number-range filter in a paid search; every hand-over keeps the size unverified; the fallback never claims it ───────────── */
describe("D-0327: size requests never reach a paid search; the fallback card, recipe, approval and settlement never mark the size applied", () => {
  const ind = { key: "industries", values: ["Software Development"], said: "برمجيات" };
  const eg = { key: "headquarters_countries", values: ["Egypt"], said: "مصر" };
  const counted = (total: number) => understandingOf([{ ...companiesStep, count: { total, all: false } }]);
  const fundedChoice = (filters: Record<string, unknown>, ties: unknown[]) => ({ options: [{ endpoint_id: "getleadsio.companies.search", params: { filters, limit: 25, offset: 0 }, filter_ties: ties }] });
  const cases: Array<[string, { request: string; asked: unknown; count?: number; toolChoice?: unknown; wire: string }]> = [
    ["(a) PR-5 51–200 with BOTH answers 201–500", { request: EXACT, asked: { conditions: [ind, eg, { key: "company_size", values: ["201 to 500"], said: "من ٥١ لـ٢٠٠ موظف" }] },
      toolChoice: fundedChoice({ industries: ["Software Development"], headquarters_countries: ["Egypt"], company_size: ["201 to 500"] }, [{ key: "company_size", value: "201 to 500", said: "من ٥١ لـ٢٠٠ موظف", label_ar: "حجم" }]), wire: "201-500" }],
    ["(b) min 51 / max null (the model's lower-only reading)", { request: EXACT, asked: { conditions: [ind, eg, { key: "company_size", values: ["201 to 500"], said: "من ٥١ لـ٢٠٠ موظف", min: 51, max: null }] }, wire: "201-500" }],
    ["(c) the split records («من ٥١» + «لـ٢٠٠ موظف»)", { request: EXACT, asked: { conditions: [ind, eg, { key: "company_size", values: ["201 to 500"], said: "من ٥١", min: 51, max: null }, { key: "company_size", values: ["201 to 500"], said: "لـ٢٠٠ موظف", min: 200, max: null }] }, wire: "201-500" }],
    ["(d) the clipped «من ٥١»", { request: EXACT, asked: { conditions: [ind, eg, { key: "company_size", values: ["201 to 500"], said: "من ٥١", min: 51, max: null }] }, wire: "201-500" }],
    ["(e) «٥٠ شركة … من ١١ لـ٥٠» clipped «من ١١»", { request: "عايز ٥٠ شركة برمجيات في مصر من ١١ لـ٥٠ موظف", count: 50, asked: { conditions: [ind, eg, { key: "company_size", values: ["51 to 200"], said: "من ١١", min: 11, max: null }] }, wire: "51-200" }],
    ["(f) condition_unbound + the clipped size (the tool choice drops the country)", { request: EXACT, asked: { conditions: [ind, eg, { key: "company_size", values: ["201 to 500"], said: "من ٥١", min: 51, max: null }] },
      toolChoice: fundedChoice({ industries: ["Software Development"], company_size: ["201 to 500"] }, [{ key: "industries", value: "Software Development", said: "برمجيات", label_ar: "برمجيات" }, { key: "company_size", value: "201 to 500", said: "من ٥١", label_ar: "حجم" }]), wire: "201-500" }],
    ["(g) size omitted by BOTH calls while 51 and 200 are in the text", { request: EXACT, asked: { conditions: [ind, eg] },
      toolChoice: fundedChoice({ industries: ["Software Development"], headquarters_countries: ["Egypt"] }, [{ key: "industries", value: "Software Development", said: "برمجيات", label_ar: "برمجيات" }, { key: "headquarters_countries", value: "Egypt", said: "مصر", label_ar: "مصر" }]), wire: "51-200" }],
    ["(h) «شركات صغيرة» (digit-free size words)", { request: "عايز ٢٥ شركة برمجيات صغيرة في مصر", asked: { conditions: [ind, eg, { key: "company_size", values: ["11 to 50"], said: "صغيرة" }] }, wire: "11-50" }],
  ];
  it.each(cases)("refuse %s → 0 funded sends; the size stored unverified; the card shows «حجم الشركة: مش متأكدين منه»; recipe, resume card, approval and settlement never apply it", async (name, c) => {
    const id = `msn_d0327_${name.slice(1, 2)}`;
    const filters = { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, company_size: { include: [c.wire] } };
    const first = await oldPath({ id, request: c.request, understanding: c.count ? counted(c.count) : undefined, asked: c.asked, toolChoice: c.toolChoice, conditions: null,
      steps: [tombaCall(filters)], answers: { [TOMBA]: () => tregResult(companiesPage("Sized"), 0.000178) } });
    expect(first.sent.some((endpoint) => endpoint.startsWith("getleadsio."))).toBe(false);
    // the funded route really ran and handed over by a D-0327 stop (never an untested path)
    const skip = first.events.map((e) => Object.keys((e as { counts?: Record<string, number> }).counts ?? {}).find((k) => k.startsWith("skip_"))).find(Boolean);
    expect(["skip_number_unexplained", "skip_filter_denied"]).toContain(skip);
    const stored = JSON.parse((await first.store.getFile(id, REQUESTED_CONDITIONS_PATH))!).conditions as Array<{ key: string; values: string[]; unverified?: boolean }>;
    expect(stored.find((s) => s.key === "company_size")).toMatchObject({ values: [], unverified: true });
    expect(first.mission.status).toBe("needs_input");
    expect(first.mission.question_ar).toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(first.mission.question_ar).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
    const choice = JSON.parse((await first.store.getFile(id, RECOVERY_CHOICE_PATH))!);
    expect(choice.options[0].applied).not.toContain("company_size");
    expect(choice.options[0].waived).toContain("company_size");
    const view = customerMissionView({ mission: first.mission as never, requestText: first.mission.request_text, events: [] });
    const after = await oldPath({ store: first.store, id, answer: view.questionOptionsAr[0], steps: [], answers: { [TOMBA]: () => tregResult(companiesPage("Sized"), 0.000178) } });
    expect(after.mission.status).toBe("plan_ready");
    const plan = after.mission.plan as { stages: Array<{ recovery_conditions?: { applied: string[]; waived: string[] } }> };
    expect(plan.stages[0].recovery_conditions?.applied).not.toContain("company_size");
    const approval = await approveMission(after.money.client, { id, user_id: USER_ID, plan: after.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    await after.store.updateMission(id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    after.money.bindDeliveryMissions({ get: (mid) => after.store.missions.get(mid), park: (mid, due) => Object.assign(after.store.missions.get(mid)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await after.store.claimMission(`worker-${id}`, 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(after.deps as never, claimed);
    const done = (await after.store.getMission(id))!;
    expect(done.status).toBe("completed");
    expect(after.sent.some((endpoint) => endpoint.startsWith("getleadsio."))).toBe(false);
    const settled = done.plan as { stages: Array<{ recovery_conditions?: { applied: string[] } }> } | null;
    expect(settled?.stages[0]?.recovery_conditions?.applied ?? []).not.toContain("company_size");
    expect(JSON.stringify(done)).not.toContain(`${PR5_COPY.KINDS.company_size}: ${PR5_COPY.B6_STATUS_APPLIED}`);
  });
});

/* ───────────── PR-7 (D-0330): default-deny — revenue and an unmarked filter go to the old path; the fallback card, recipe, approval and settlement never mark them applied ───────────── */
import { readFileSync } from "node:fs";
import { setValidatedAdditionsForTest, validateCatalogAdditions } from "../src/lib/treg/blockList";
describe("D-0330: a non-sendable condition (revenue, an unmarked filter) never reaches a paid search; the fallback chain never marks it applied", () => {
  const ind = { key: "industries", values: ["Software Development"], said: "برمجيات" };
  const eg = { key: "headquarters_countries", values: ["Egypt"], said: "مصر" };
  const fundedChoice = (filters: Record<string, unknown>) => ({ options: [{ endpoint_id: "getleadsio.companies.search", params: { filters, limit: 25, offset: 0 },
    filter_ties: Object.entries(filters).flatMap(([key, values]) => (values as string[]).map((value) => ({ key, value, said: key === "industries" ? "برمجيات" : key === "headquarters_countries" ? "مصر" : "إيراداتها", label_ar: "شرط" }))) }] });
  const WORDS = "إيراداتها من مليون لأقل من عشرة مليون دولار";
  const DIGITS = "إيراداتها من ١ لـ١٠ مليون دولار";
  const unmarked = () => {
    const copy = JSON.parse(readFileSync("data/treg/sellable_additions.json", "utf-8"));
    delete copy.entries[0].contract.request.filterContract.industries.kind;
    const validated = validateCatalogAdditions(copy);
    expect(validated.valid).toBe(true);
    return validated;
  };
  const cases: Array<[string, { request: string; asked: unknown; toolChoice: unknown; key: string; label: string; skip: string; manifest?: () => ReturnType<typeof validateCatalogAdditions> }]> = [
    ["RV-w revenue in words, both answers «$10M to <$50M»", { request: `عايز ٢٥ شركة برمجيات في مصر ${WORDS}`, asked: { conditions: [ind, eg, { key: "revenue", values: ["$10M to <$50M"], said: WORDS }] },
      toolChoice: fundedChoice({ industries: ["Software Development"], headquarters_countries: ["Egypt"], revenue: ["$10M to <$50M"] }), key: "revenue", label: PR5_COPY.KIND_OTHER, skip: "skip_filter_denied" }],
    ["RV-d revenue in digits with a wrong band", { request: `عايز ٢٥ شركة برمجيات في مصر ${DIGITS}`, asked: { conditions: [ind, eg, { key: "revenue", values: ["$10M to <$50M"], said: DIGITS }] },
      toolChoice: fundedChoice({ industries: ["Software Development"], headquarters_countries: ["Egypt"], revenue: ["$10M to <$50M"] }), key: "revenue", label: PR5_COPY.KIND_OTHER, skip: "skip_number_unexplained" }],
    ["DD-1 industries unmarked in the reviewed catalog", { request: "عايز ٢٥ شركة برمجيات في مصر", asked: { conditions: [ind, eg] },
      toolChoice: fundedChoice({ industries: ["Software Development"], headquarters_countries: ["Egypt"] }), key: "industries", label: PR5_COPY.KINDS.industry, skip: "skip_filter_denied", manifest: unmarked }],
  ];
  afterEach(() => { setValidatedAdditionsForTest(null); });
  it.each(cases)("refuse %s → 0 funded sends; stored unverified with no value; card «مش متأكدين منه»; recipe, approval and settlement never apply it", async (name, c) => {
    if (c.manifest) setValidatedAdditionsForTest(c.manifest());
    const id = `msn_d0330_${name.slice(0, 4).replace(/\W/g, "")}`;
    // the old path's own search carries the SAME condition (industry, and the revenue band): it is still never marked applied from our mapping
    const filters = { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, revenue: { include: ["10M-50M"] } };
    const first = await oldPath({ id, request: c.request, asked: c.asked, toolChoice: c.toolChoice, conditions: null,
      steps: [tombaCall(filters)], answers: { [TOMBA]: () => tregResult(companiesPage("Rev"), 0.000178) } });
    expect(first.sent.some((endpoint) => endpoint.startsWith("getleadsio."))).toBe(false);
    const skip = first.events.map((e) => Object.keys((e as { counts?: Record<string, number> }).counts ?? {}).find((k) => k.startsWith("skip_"))).find(Boolean);
    expect(skip).toBe(c.skip);
    const file = (await first.store.getFile(id, REQUESTED_CONDITIONS_PATH))!;
    expect((JSON.parse(file).conditions as Array<{ key: string }>).find((s) => s.key === c.key)).toMatchObject({ values: [], unverified: true });
    if (c.key === "revenue") expect(file).not.toContain("$10M");
    expect(first.mission.status).toBe("needs_input");
    expect(first.mission.question_ar).toContain(`${c.label}: ${PR5_COPY.B6_STATUS_UNCERTAIN}`);
    expect(first.mission.question_ar).not.toContain(`${c.label}: ${PR5_COPY.B6_STATUS_APPLIED}`);
    const choice = JSON.parse((await first.store.getFile(id, RECOVERY_CHOICE_PATH))!);
    expect(choice.options[0].applied).not.toContain(c.key);
    expect(choice.options[0].waived).toContain(c.key);
    const view = customerMissionView({ mission: first.mission as never, requestText: first.mission.request_text, events: [] });
    const after = await oldPath({ store: first.store, id, answer: view.questionOptionsAr[0], steps: [], answers: { [TOMBA]: () => tregResult(companiesPage("Rev"), 0.000178) } });
    expect(after.mission.status).toBe("plan_ready");
    const plan = after.mission.plan as { stages: Array<{ recovery_conditions?: { applied: string[]; waived: string[] } }> };
    expect(plan.stages[0].recovery_conditions?.applied).not.toContain(c.key);
    const approval = await approveMission(after.money.client, { id, user_id: USER_ID, plan: after.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    await after.store.updateMission(id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    after.money.bindDeliveryMissions({ get: (mid) => after.store.missions.get(mid), park: (mid, due) => Object.assign(after.store.missions.get(mid)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await after.store.claimMission(`worker-${id}`, 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(after.deps as never, claimed);
    const done = (await after.store.getMission(id))!;
    expect(done.status).toBe("completed");
    expect(after.sent.some((endpoint) => endpoint.startsWith("getleadsio."))).toBe(false);
    const settled = done.plan as { stages: Array<{ recovery_conditions?: { applied: string[] } }> } | null;
    expect(settled?.stages[0]?.recovery_conditions?.applied ?? []).not.toContain(c.key);
    expect(JSON.stringify(done)).not.toContain(`${c.label}: ${PR5_COPY.B6_STATUS_APPLIED}`);
  });
});

/* ───────────── D-0364 PLAN-735-merge (db6133e3): #735 on top of #738 — R2 retry keeps people, R3 a companies option/card is a companies SEARCH by catalog operation ───────────── */
import { paramsSignature } from "../agent/src/gateway";
import { updateRunState } from "../agent/src/runState";
const JOBS = "blitzapi.jobs.search";
const ENRICH = "blitzapi.companies.enrich";
const jobsPage = { results: [{ title: "Software Engineer", company: { name: "Example Company" }, url: "https://example.com/jobs/engineer-1" }] };
const jobsCall = { tool: "treg_call", args: { endpoint_id: JOBS, params: { query: "software", page: 1 }, why: WHY } };
const enrichCall = { tool: "treg_call", args: { endpoint_id: ENRICH, params: { company_linkedin_url: "https://linkedin.com/company/towebia" }, why: WHY } };
const enrichAnswer = () => tregResult({ data: { name: "Towebia", domain: "towebia.com", industry: "Software Development" } }, 0.001);
const deliverEndpoints = async (w: { store: ReturnType<typeof createMemoryStore>; mission: { id: string } }) =>
  (JSON.parse((await w.store.getFile(w.mission.id, RECOVERY_CHOICE_PATH))!).options as Array<{ kind: string; endpointId?: string }>).filter((o) => o.kind === "deliver").map((o) => o.endpointId);
/** A saved older closed question whose first deliver option points at the jobs call, with a valid digest (what an earlier build could have stored). */
async function forgeJobsOption(w: { store: ReturnType<typeof createMemoryStore>; mission: { id: string } }) {
  const choice = JSON.parse((await w.store.getFile(w.mission.id, RECOVERY_CHOICE_PATH))!);
  const jobsCallId = w.store.calls.filter((c) => c.mission_id === w.mission.id && c.endpoint_id === JOBS).map((c) => c.id.split(":").pop())[0];
  expect(jobsCallId).toBeTruthy();
  const forged = { ...choice, options: choice.options.map((o: Record<string, unknown>, i: number) => (i === 0 ? { ...o, callId: jobsCallId, endpointId: JOBS } : o)) };
  forged.digest = paramsSignature({ question: forged.question, options: forged.options.map((o: { label: string; kind: string; callId?: string }) => [o.label, o.kind, o.callId ?? ""]) });
  await w.store.putFile(w.mission.id, RECOVERY_CHOICE_PATH, JSON.stringify(forged), "application/json");
  return forged.options[0].label as string;
}

describe("D-0364 R2: the customer's retry answer asks for the people again", () => {
  it("R2-c: pass 1 (company-only) refuses the people source before any send or reserve; pass 2 (retry «نحاول تاني») sends it", async () => {
    const peopleCall = { tool: "treg_call", args: { endpoint_id: PEOPLE_TREG, params: { query: { currentCompanyWebsite: { include: ["towebia.com"] } }, pagination: { size: 2 } }, why: WHY } };
    const w1 = await oldPath({ id: "msn_r2c", steps: [tombaCall(FULL_FILTERS), peopleCall], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178), [PEOPLE_TREG]: () => tregResult(peoplePage, 0.01) } });
    expect(w1.sent).toEqual([TOMBA]);
    expect(JSON.stringify((w1.deps.driver as unknown as { results: unknown[] }).results)).toContain("people_not_asked");
    expect(w1.rec.rows.filter((r) => String(r.capabilityId ?? "").includes(PEOPLE_TREG))).toHaveLength(0);
    expect(w1.mission.status).toBe("needs_input");
    await updateRunState(w1.store, w1.mission.id, (r) => ({ ...r, peopleRecoveryAsked: true }));
    const w2 = await oldPath({ id: "msn_r2c", store: w1.store, answer: "نحاول تاني", steps: [peopleCall], answers: { [PEOPLE_TREG]: () => tregResult(peoplePage, 0.01) } });
    expect(w2.sent).toContain(PEOPLE_TREG);
    expect(JSON.stringify((w2.deps.driver as unknown as { results: unknown[] }).results)).not.toContain("people_not_asked");
    expect(w2.rec.rows.filter((r) => String(r.capabilityId ?? "").includes(PEOPLE_TREG)).length).toBeGreaterThan(0);
  });
});

describe("D-0364 R3: only a companies SEARCH (catalog operation companies.discover) makes the closed question, an option or a priced companies card", () => {
  it("R3-P0 mixed: a companies search and a jobs search in one planning → only the companies option; an older saved jobs option → no card, no hold", async () => {
    const first = await oldPath({ steps: [tombaCall(FULL_FILTERS), jobsCall], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178), [JOBS]: () => tregResult(jobsPage, 0.00495) } });
    expect(first.sent).toEqual([TOMBA, JOBS]);
    expect(first.mission.status).toBe("needs_input");
    expect(await deliverEndpoints(first)).toEqual([TOMBA]);
    const label = await forgeJobsOption(first);
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: label, steps: [], answers: {} });
    expect(after.mission.status).not.toBe("plan_ready");
    expect(after.mission.reserved_points ?? 0).toBe(0);
    expect(after.money.ledger).toHaveLength(1);
    expect(after.sent).toEqual([]);
  });

  it("R3-P0 resume, the reviewer's shape (no industry/country, size only): an older saved jobs option never builds a jobs-backed card or a hold", async () => {
    const step = { ...companiesStep, title_ar: "شركات", search_terms: [], country: "" };
    const first = await oldPath({ request: "عايز ٢٥ شركة من ٥١ لـ٢٠٠ موظف", understanding: understandingOf([step]), conditions: [CONDITIONS[2]],
      steps: [tombaCall({ company_size: { include: ["51-200"] } }), jobsCall], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178), [JOBS]: () => tregResult(jobsPage, 0.00495) } });
    expect(first.mission.status).toBe("needs_input");
    const label = await forgeJobsOption(first);
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: label, steps: [], answers: {} });
    expect(after.mission.status).not.toBe("plan_ready");
    expect(after.mission.plan ?? null).toBeNull();
    expect(after.mission.reserved_points ?? 0).toBe(0);
    expect(after.money.ledger).toHaveLength(1);
    expect(after.sent).toEqual([]);
  });

  it("R3-c: an enrichment-only companies call (operation company.enrich, really sent) is no companies search → no closed question", async () => {
    const w = await oldPath({ steps: [enrichCall], answers: { [ENRICH]: enrichAnswer } });
    expect(w.sent).toEqual([ENRICH]);
    expect(w.mission.status).not.toBe("needs_input");
  });

  for (const [count, params] of [["companyenrich.companies.search.count", { query: "software" }], ["limadata.companies.count", { query: "software" }], ["dropleads.companies.search.count", { filters: { industry: ["software"] } }]] as const) {
    it(`R3-c: a count-only companies call (${count}, really sent) is no companies search → no closed question`, async () => {
      const w = await oldPath({ steps: [{ tool: "treg_call", args: { endpoint_id: count, params, why: WHY } }], answers: { [count]: () => tregResult({ data: { count: 120 } }, 0.001) } });
      expect(w.sent).toEqual([count]);
      expect(w.mission.status).not.toBe("needs_input");
    });
  }

  it("R3-c counter: the same enrichment call + one companies search → the closed question, with the companies call as the only option", async () => {
    const w = await oldPath({ steps: [enrichCall, tombaCall(FULL_FILTERS)], answers: { [ENRICH]: enrichAnswer, [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.mission.status).toBe("needs_input");
    expect(await deliverEndpoints(w)).toEqual([TOMBA]);
  });
});

/* ───────────── D-0371 (DT-20261130-size-enforce): the old path enforces the customer's stated size on a marked source, once, and never claims an unproven size ───────────── */
import { callIds, lastOutputId } from "./helpers/agentFakeWorld";
import { columnsOf } from "./helpers/a1World";
import { FALLBACK_HEADLINE_AR, FALLBACK_STAGE_TITLE_AR, notSureLineAr } from "../agent/src/cardAudit";

describe("D-0371 size enforcement", () => {
  const ARK = "aiark.companies.search";
  const QUOTE = "من ٥١ لـ٢٠٠ موظف";
  const HONEST = notSureLineAr(QUOTE);
  /** the stored conditions with the located size quote (production: the planner's hand-over, P12) */
  const SAID_SIZE = [CONDITIONS[0], CONDITIONS[1], { key: "company_size", names: ["company_size", "employee_count_range"], values: [], unverified: true, said: QUOTE, said_values: ["51 to 200"] }];
  // DT-20261202-size-next2 G4: the location/industry at aiark's DECLARED paths (catalog condition_inputs) with the customer's values
  const ARK_BASE = { account: { location: { any: { include: ["Egypt"] } }, industries: { any: { include: { content: ["Software Development"] } } } }, page: 0, size: 1 };
  const ARK_EXACT = { account: { ...ARK_BASE.account, employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 };
  const ARK_WRONG = { account: { ...ARK_BASE.account, employee_count: { min: 51, max: 200 } }, page: 0, size: 1 };
  /** the catalog's documented AI Ark page (list_path «content», headcount «employee_count»: the size marker's declared projection, FIX-1 F1) */
  const arkPage = (employees: number[]) => ({ content: employees.map((e, i) => ({ id: `ark${i}`, name: `Ark ${i}`, domain: `ark${i}.example`, industry: "Software Development", country: "EG", employee_count: e })) });
  const cols = columnsOf(["name", "اسم الشركة"], ["domain", "الموقع"], ["industry", "القطاع والنشاط"], ["country", "الدولة"], ["employees", "عدد الموظفين"]);
  const MODEL_LINE = "الشركات خارج نطاق حجم الموظفين المطلوب تُستبعد بعد الجلب";
  /** sample (call #n of the run) → map → propose */
  const sampleAndPropose = (endpoint: string, params: Record<string, unknown>, n: number, title = "شركات البرمجيات في مصر", columns = cols) => [
    { tool: "treg_call", args: { endpoint_id: endpoint, params, why: WHY } },
    { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ code: `const p = inputs.${callIds(r)[n]}; const d = p.content || p.data; return (Array.isArray(d) ? d : (d && d.companies) || []).map(r => ({ id: r.id || r.company_id || r.linkedin_url, name: r.name, domain: r.domain || r.website_url, industry: r.industry, country: r.country, employees: r.employee_count || r.employees || r.company_size, linkedin: r.linkedin_url || '' }));`, files: [callIds(r)[n]] }) },
    { tool: "propose_plan", args: (r: Parameters<typeof callIds>[0]) => ({ summary_ar: "قائمة بشركات برمجيات في مصر بحجم الموظفين المطلوب.", assumptions_ar: [MODEL_LINE], stages: [{ key: "companies", title_ar: title, endpoint_id: endpoint, expected_rows: 25, parent_key: null, deliver: true, columns, measured_by: [callIds(r)[n]], yield_from: lastOutputId(r) }] }) },
  ];
  const inRange = () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.001);
  const describeArk = { tool: "describe_endpoint", args: { id: ARK } };
  const sizeLogs = (logs: string[]) => logs.filter((l) => l.startsWith("size_enforce_"));

  it("S1 must-pass (51–200 on a marked source): proposal 1 without the size → ONE send-back naming the exact wire (no formal rejection); proposal 2 with it → plan_ready, the wire on the stage, the card keeps its copy", async () => {
    const w = await oldPath({ id: "msn_s1", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0), ...sampleAndPropose(ARK, ARK_EXACT, 1)], answers: { [ARK]: inRange } });
    expect(sizeLogs(w.logs)).toEqual([expect.stringMatching(/^size_enforce_reject msn_s1 recipes=1$/)]);
    expect(w.mission.status).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.stages[0].engine.params.account.employeeSize).toEqual({ type: "RANGE", range: [{ start: 51, end: 200 }] });
    expect(plan.notes_ar ?? []).not.toContain(HONEST);
    expect(plan.summary_ar).not.toBe(FALLBACK_HEADLINE_AR);
  });

  const issuesOf = (w: { deps: { driver: unknown } }) => ((w.deps.driver as { results: Array<{ tool: string; result: Record<string, unknown> }> }).results.filter((x) => x.tool === "propose_plan").map((x) => x.result));
  const closed = (plan: any) => {
    expect(plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(plan.assumptions_ar ?? []).not.toContain(MODEL_LINE);
    expect(plan.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
  };
  const SIZE_AUDIT = async () => ({ input: { conditions: [{ quote: QUOTE, column: "employees", kind: "between", min: 51, max: 200 }], claim_lines: [1] }, costUsd: 0.001 });

  it("S2 counter + G2 pin: tomba (NOT marked: its query mode overrides filters) with query + an exact-looking filters.size → never proven; DT-20261202-size-next C3: ONE choice send-back naming the sources that can, then the silent stop keeps this plan; the card fails closed with the honest line", async () => {
    const tombaBoth = { query: "software companies in Egypt", filters: { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, size: { include: ["51-250"] } }, page: 1 };
    const w = await oldPath({ id: "msn_s2", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: TOMBA } }, ...sampleAndPropose(TOMBA, tombaBoth, 0, undefined, [...cols, ...columnsOf(["linkedin", "الرابط"])])], answers: { [TOMBA]: () => tregResult(companiesPage("Wide"), 0.000178) } });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([false]);
    expect(sizeLogs(w.logs)).toEqual([expect.stringMatching(/^size_enforce_choice msn_s2 candidates=[1-3]$/), "size_enforce_fallback msn_s2"]);
    expect(w.mission.status).toBe("plan_ready");
    closed(w.mission.plan);
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("S3 counter: 51–200 on quickenrich (its real buckets have no exact union) → never a range send-back; DT-20261202-size-next C3: ONE choice send-back, the silent stop keeps the plan + the honest line", async () => {
    const w = await oldPath({ id: "msn_s3", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: QUICK } }, ...sampleAndPropose(QUICK, { industry: { include: ["Software Development"] }, country_code: { include: ["EG"] } }, 0)], answers: { [QUICK]: inRange } });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([false]);
    expect(sizeLogs(w.logs)).toEqual([expect.stringMatching(/^size_enforce_choice msn_s3 candidates=[1-3]$/), "size_enforce_fallback msn_s3"]);
    expect(w.mission.status).toBe("plan_ready");
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("S4 counter (B3): two numbers beyond the count (founding years) and NO size condition → nothing forced, the card audit gets no size", async () => {
    const request = "عايز ٢٥ شركة برمجيات في مصر تأسست من ٢٠١٠ لـ٢٠١٥";
    const w = await oldPath({ id: "msn_s4", request, words: true, pinConditions: true, conditions: [CONDITIONS[0], CONDITIONS[1]], steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0)], answers: { [ARK]: inRange } });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([true]);
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(w.mission.status).toBe("plan_ready");
    expect((w.mission.plan as any).summary_ar).not.toBe(FALLBACK_HEADLINE_AR);
  });

  it("S5 + S14: proposal 2 (stage renamed) still without the size → accepted; exactly ONE send-back in the run; the card fails closed", async () => {
    const w = await oldPath({ id: "msn_s5", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0), ...sampleAndPropose(ARK, ARK_BASE, 1, "شركات برمجيات مصرية")].map((st, i) => (i === 6 ? { ...st, args: (r: any) => { const a = (st.args as any)(r); a.stages[0].key = "companies_v2"; return a; } } : st)), answers: { [ARK]: inRange } });
    expect(sizeLogs(w.logs).filter((l) => l.startsWith("size_enforce_reject"))).toHaveLength(1);
    expect(issuesOf(w).map((r) => r.ok)).toEqual([false, true]);
    expect(w.mission.status).toBe("plan_ready");
    closed(w.mission.plan);
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("S6 (G3): after the send-back the run stops silently → ONE driver invocation, zero nudges, the fallback at once; writes exactly {plan} then plan_ready at the fallback's own price; no hold, no debit before approval", async () => {
    const w = await oldPath({ id: "msn_s6", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0)], nudge: [...sampleAndPropose(ARK, ARK_EXACT, 0)], answers: { [ARK]: inRange } });
    expect(w.runs).toHaveBeenCalledTimes(1);
    expect(sizeLogs(w.logs)).toEqual([expect.stringMatching(/^size_enforce_reject /), "size_enforce_fallback msn_s6"]);
    const planWrites = w.updates.filter((u) => "plan" in u);
    expect(planWrites).toHaveLength(2);
    expect(Object.keys(planWrites[0])).toEqual(["plan"]);
    expect(planWrites[1]).toMatchObject({ status: "plan_ready" });
    const fallback = planWrites[0].plan as any;
    expect(planWrites[1].reserved_points).toBe(fallback.price.reservePoints);
    expect(planWrites[1].unit_price_points).toBe(fallback.price.unitPricePoints);
    expect(w.money.ledger).toHaveLength(1);
    expect(w.mission.status).toBe("plan_ready");
    closed(w.mission.plan);
  });

  it("S6b: after the send-back the model finishes cannot_serve → the fallback card, never planning_failed", async () => {
    const w = await oldPath({ id: "msn_s6b", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0), { tool: "finish", args: { outcome: "cannot_serve", kind: "unsupported", summary_ar: "لا نقدر." } }], answers: { [ARK]: inRange } });
    expect(w.mission.status).toBe("plan_ready");
    expect(w.logs).toContain("size_enforce_fallback msn_s6b");
  });

  it("S7: wrong numbers on icypeas ({>=:50, <=:200}) → sent back once naming query.headcount.>= = 51; the corrected proposal is accepted with the exact wire", async () => {
    const ICY = "icypeas.companies.search";
    const icy = (headcount: Record<string, number>) => ({ query: { industry: { include: ["Software Development"] }, location: { include: ["Egypt"] }, headcount } });
    const w = await oldPath({ id: "msn_s7", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ICY } }, ...sampleAndPropose(ICY, icy({ ">=": 50, "<=": 200 }), 0), ...sampleAndPropose(ICY, icy({ ">=": 51, "<=": 200 }), 1)], answers: { [ICY]: inRange } });
    const first = issuesOf(w)[0];
    expect(first.ok).toBe(false);
    expect(JSON.stringify(first.issues)).toContain("query.headcount.>= = 51, query.headcount.<= = 200");
    expect(w.mission.status).toBe("plan_ready");
    expect((w.mission.plan as any).stages[0].engine.params.query.headcount).toEqual({ ">=": 51, "<=": 200 });
  });

  it("S8: aiark's wrong shape (account.employee_count) → sent back once naming account.employeeSize.range and its fixed type", async () => {
    const w = await oldPath({ id: "msn_s8", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [describeArk, ...sampleAndPropose(ARK, ARK_WRONG, 0), ...sampleAndPropose(ARK, ARK_EXACT, 1)], answers: { [ARK]: inRange } });
    expect(JSON.stringify(issuesOf(w)[0].issues)).toContain('account.employeeSize.range = [{\\"start\\":51,\\"end\\":200}], account.employeeSize.type = \\"RANGE\\"');
    expect(w.mission.status).toBe("plan_ready");
  });

  it("S10 (B3): the planner switched off WITH a seeded size-quote file → nothing read, nothing forced, the card untouched (main)", async () => {
    // (a quote the planner-off word parser does not read as people per company: with the planner off the old parser runs)
    const quote = "حجمها من ٥١ لـ٢٠٠";
    const w = await oldPath({ id: "msn_s10", request: `عايز ٢٥ شركة برمجيات في مصر ${quote}`, words: true, pinConditions: true, plannerOff: true, conditions: [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said: quote }], steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0)], answers: { [ARK]: inRange } });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([true]);
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(w.mission.status).toBe("plan_ready");
    expect((w.mission.plan as any).assumptions_ar).toContain(MODEL_LINE);
    expect((w.mission.plan as any).notes_ar ?? []).not.toContain(HONEST);
  });

  it("S12 (A5, the P0-1 reproduction, re-proposal): wrong path twice + in-range samples + an audit that lists the size and its claim line → the card fails closed; approved and executed broad, it settles at the approved card's price with no size promised", async () => {
    const answers: Record<string, () => TregCallResult> = { [ARK]: inRange };
    const id = "msn_s12";
    const w = await oldPath({ id, words: true, pinConditions: true, conditions: SAID_SIZE, auditModel: SIZE_AUDIT, steps: [describeArk, ...sampleAndPropose(ARK, ARK_WRONG, 0), ...sampleAndPropose(ARK, ARK_WRONG, 1)], answers });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([false, true]);
    expect(w.mission.status).toBe("plan_ready");
    const card = w.mission.plan as any;
    closed(card);
    expect(card.notes_ar).toContain(HONEST);
    // the provider ignores the wrong path: broad rows (12 and 900 employees) at execution
    answers[ARK] = () => tregResult(arkPage([12, 900, 57, 64, 300, 1500, 75, 18, 220, 99]), 0.001);
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    expect(approval.reservePoints).toBe(card.price.reservePoints);
    await w.store.updateMission(id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    w.money.bindDeliveryMissions({ get: (mid) => w.store.missions.get(mid), park: (mid, due) => Object.assign(w.store.missions.get(mid)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await w.store.claimMission(`worker-${id}`, 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(w.deps as never, claimed);
    const done = (await w.store.getMission(id))!;
    expect(["completed", "partial"]).toContain(done.status);
    expect(done.charged_points).toBe(settlementCharge({ deliveredUnits: done.delivered_units ?? 0, unitPricePoints: approval.unitPricePoints, reservedPoints: approval.reservePoints }).chargedPoints);
    const settled = done.plan as any;
    expect(settled.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(settled.notes_ar).toContain(HONEST);
    expect(settled.assumptions_ar ?? []).not.toContain(MODEL_LINE);
    // the customer's surfaces never carry it (the model-line tag is internal)
    expect(JSON.stringify((done as any).plan_public ?? {})).not.toContain(MODEL_LINE);
    expect(JSON.stringify(customerMissionView({ mission: done as never, requestText: done.request_text, events: [] }))).not.toContain(MODEL_LINE);
  });

  it("S12b (A5, silent-stop fallback): wrong path once, then a silent stop → the fallback card fails closed the same way", async () => {
    const w = await oldPath({ id: "msn_s12b", words: true, pinConditions: true, conditions: SAID_SIZE, auditModel: SIZE_AUDIT, steps: [describeArk, ...sampleAndPropose(ARK, ARK_WRONG, 0)], answers: { [ARK]: inRange } });
    expect(w.logs).toContain("size_enforce_fallback msn_s12b");
    closed(w.mission.plan);
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("S15 (B3): a digit-free size word + two founding years with the D-0327 placeholder only → nothing forced; the card's honest line stays", async () => {
    const request = "عايز ٢٥ شركة برمجيات صغيرة في مصر تأسست من ٢٠١٠ لـ٢٠١٥";
    const w = await oldPath({ id: "msn_s15", request, words: true, pinConditions: true, conditions: [CONDITIONS[0], CONDITIONS[1], { key: "company_size", names: ["company_size", "employee_count_range"], values: [], unverified: true }], steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0)], answers: { [ARK]: inRange } });
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(issuesOf(w).map((r) => r.ok)).toEqual([true]);
    const notes = ((w.mission.plan as any).notes_ar ?? []) as string[];
    expect(notes.some((l) => l.includes("مش متأكدين"))).toBe(true);
  });

  it.each([
    ["wire contradicts sample", EXACT, QUOTE, [900, 57, 64, 88, 150], [900, 901, 902, 903, 904]],
    ["partial digit quote broadens size", "عايز ٢٥ شركة برمجيات في مصر من ١٥١ لـ٢٠٠ موظف", "٥١ لـ٢٠٠ موظف", [151, 158, 168, 177, 190], [57, 64, 76, 88, 120]],
  ] as const)("G2 money counter: %s must not publish an enforced-size claim and bill the bad rows", async (_label, request, said, observed, execution) => {
    const id = observed[0] === 900 ? "msn_review_conflict" : "msn_review_boundary";
    const answers: Record<string, () => TregCallResult> = {
      [ARK]: () => tregResult(arkPage([...observed]), 0.001),
    };
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const steps = observed[0] === 900
      ? [describeArk, ...sampleAndPropose(ARK, ARK_EXACT, 0)]
      : [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0), ...sampleAndPropose(ARK, ARK_EXACT, 1)];
    const w = await oldPath({
      id, request, words: true, pinConditions: true, conditions, steps, answers,
      auditModel: async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: 0 }),
    });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const plan = w.mission.plan as any;
    if (observed[0] === 900) expect(plan.stages[0].sample_rows.some((row: { employees: number }) => row.employees === 900)).toBe(true);
    answers[ARK] = () => tregResult(arkPage([...execution]), 0.001);
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    await w.store.updateMission(id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    w.money.bindDeliveryMissions({ get: (mid) => w.store.missions.get(mid), park: (mid, due) => Object.assign(w.store.missions.get(mid)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await w.store.claimMission(`worker-${id}`, 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(w.deps as never, claimed);
    const done = (await w.store.getMission(id))!;
    const publicCard = customerMissionView({ mission: w.mission as never, requestText: request, events: [] });
    const actual = { displayedClaim: JSON.stringify(publicCard).includes(MODEL_LINE), charged: done.charged_points, delivered: done.delivered_units, sample: plan.stages[0].sample_rows.map((row: { employees: number }) => row.employees), note: plan.notes_ar, issue: issuesOf(w)[0] };
    const falseClaimAndDebit = actual.displayedClaim && Number(actual.charged) > 0;
    expect(falseClaimAndDebit, JSON.stringify(actual)).toBe(false);
  });

  it("audit covers a contradicting second measured page", async () => {
    const id = "msn_review_second_page";
    const request = EXACT;
    const said = QUOTE;
    const observed = [57, 64, 88, 120, 150];
    const execution = [900, 901, 902, 903, 904];
    let call = 0;
    const answers: Record<string, () => TregCallResult> = {
      [ARK]: () => tregResult(arkPage(call++ === 0 ? observed : execution), 0.001),
    };
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const [measure, map, propose] = sampleAndPropose(ARK, ARK_EXACT, 0);
    const steps = [describeArk, measure, map,
      { tool: "treg_call", args: { endpoint_id: ARK, params: { ...ARK_EXACT, page: 1 }, why: WHY } },
      { ...propose, args: (r: Parameters<typeof callIds>[0]) => {
        const result = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r);
        result.stages[0].measured_by = callIds(r);
        return result;
      } }];
    const w = await oldPath({
      id, request, words: true, pinConditions: true, conditions, steps, answers,
      auditModel: async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: 0 }),
    });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.stages[0].measured_by).toHaveLength(2);
    expect(plan.stages[0].engine.map_file_id).toBe(plan.stages[0].measured_by[0]);
    const second = await w.store.getFile(id, `raw/${plan.stages[0].measured_by[1]}.json`);
    expect(JSON.parse(second!).content[0].employee_count).toBe(900);
    answers[ARK] = () => tregResult(arkPage([...execution]), 0.001);
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    await w.store.updateMission(id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    w.money.bindDeliveryMissions({ get: (mid) => w.store.missions.get(mid), park: (mid, due) => Object.assign(w.store.missions.get(mid)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await w.store.claimMission(`worker-${id}`, 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(w.deps as never, claimed);
    const done = (await w.store.getMission(id))!;
    const publicCard = customerMissionView({ mission: w.mission as never, requestText: request, events: [] });
    const actual = { displayedClaim: JSON.stringify(publicCard).includes(MODEL_LINE), charged: done.charged_points, delivered: done.delivered_units, sample: plan.stages[0].sample_rows.map((row: { employees: number }) => row.employees), note: plan.notes_ar, issue: issuesOf(w)[0] };
    const falseClaimAndDebit = actual.displayedClaim && Number(actual.charged) > 0;
    expect(falseClaimAndDebit, JSON.stringify(actual)).toBe(false);
  });

  // P0-FIX must-pass (2) and (3): the cited pages decide only when they measured the exact wire
  const citedWorld = async (id: string, first: { params: Record<string, unknown>; rows: number[] }, second: number[]) => {
    let call = 0;
    const answers: Record<string, () => TregCallResult> = { [ARK]: () => tregResult(arkPage(call++ === 0 ? first.rows : second), 0.001) };
    const [measure, map, propose] = sampleAndPropose(ARK, ARK_EXACT, 1);
    const steps = [describeArk, { tool: "treg_call", args: { endpoint_id: ARK, params: first.params, why: WHY } }, measure, map,
      { ...propose, args: (r: Parameters<typeof callIds>[0]) => { const result = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r); result.stages[0].measured_by = callIds(r); return result; } }];
    return oldPath({ id, words: true, pinConditions: true, conditions: SAID_SIZE, steps, answers, auditModel: async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: 0 }) });
  };

  it("P0-FIX (2): two cited exact-wire pages, both in range → proven, the card keeps its copy", async () => {
    const w = await citedWorld("msn_p0_both_in", { params: { ...ARK_EXACT, page: 1 }, rows: [60, 70, 80, 90, 199] }, [57, 64, 88, 120, 150]);
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.stages[0].measured_by).toHaveLength(2);
    expect(plan.summary_ar).not.toBe(FALLBACK_HEADLINE_AR);
    expect(plan.notes_ar ?? []).not.toContain(HONEST);
  });

  it("P0-FIX (3): an earlier UNFILTERED exploration page with 900 employees, cited too, is no contradiction of the exact-wire recipe → the card keeps its copy", async () => {
    const w = await citedWorld("msn_p0_explore", { params: ARK_BASE, rows: [900, 901, 902, 903, 904] }, [57, 64, 88, 120, 150]);
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.stages[0].measured_by).toHaveLength(2);
    const first = await w.store.getFile("msn_p0_explore", `raw/${plan.stages[0].measured_by[0]}.json`);
    expect(JSON.parse(first!).content[0].employee_count).toBe(900);
    expect(plan.summary_ar).not.toBe(FALLBACK_HEADLINE_AR);
    expect(plan.notes_ar ?? []).not.toContain(HONEST);
  });
});

/* ───────────── DT-20261202-size-next (P09): prefer a source that can apply the size, the one choice send-back, the size numbers never become the count ───────────── */
import { cheaperSameJobMessage, sizeTaggedHits } from "../agent/src/tools";
import { createJobCallBudget as budgetOf } from "../src/lib/server/callBudget";
import { MISSION_ANSWERS_PATH, maskedSizeTurns } from "../agent/src/sizeEnforce";
import * as sizeEnforceModule from "../agent/src/sizeEnforce";
import * as toolsModule from "../agent/src/tools";
import { OUTAGE_LINE_AR } from "../agent/src/cardAudit";
import { NOT_SURE_AR } from "../agent/src/cardAudit";
import { REVISION_JOINER_AR } from "../src/lib/agentMission/revisionText";
/**
 * DT-20261202-size-next2 stacking (SD → LA → DEV): the per-condition card proof (RC1-proof) is the Developer's `conditionProofsOf` (A6) with the Senior Developer's face lines.
 * Its end-to-end pins below run once that export is in the tree; tests/size-next2-condition-wire.test.ts (DEV) asserts the export exists, so on the final head they always run.
 */
const CP_LANDED = typeof (sizeEnforceModule as Record<string, unknown>).conditionProofsOf === "function";
/** size-next3 (2): the reviews pins run once DEV's unaskedChildKeys (tools.ts) is in the stacked tree (LA → SD → DEV); on the LA-only tree they are skipped */
const REVIEWS_LANDED = typeof (toolsModule as Record<string, unknown>).unaskedChildKeys === "function";
const KIND_LINE = (kind: "location" | "city" | "industry") => `${PR5_COPY.KINDS[kind]}: ${NOT_SURE_AR}.`;
import { DECLARED_CONDITION_INPUTS as DECLARED_CI } from "../src/lib/treg/catalog";

const ciOverride = vi.hoisted(() => ({ fn: null as null | ((id: string) => unknown) }));
/** P0-FIX R3: endpoints whose reviewed item noun this test hides (no company source of the real catalog lacks one) */
const nounHidden = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("../data/treg/endpoint_metadata_overlay.json", async (importOriginal) => {
  const real = ((await importOriginal()) as { default: Record<string, any> }).default;
  const view = new Proxy(real, { get: (t, k) => (typeof k === "string" && nounHidden.ids.has(k) ? { ...t[k], item_noun_ar: undefined } : (t as any)[k]) });
  return { default: view };
});
vi.mock("../src/lib/treg/catalog", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/treg/catalog")>();
  return { ...real, declaredConditionInputsOf: (id: string) => (ciOverride.fn ? ciOverride.fn(id) : real.declaredConditionInputsOf(id)) };
});

describe("DT-20261202-size-next", () => {
  afterEach(() => { ciOverride.fn = null; });
  const ARK = "aiark.companies.search";
  const ICY = "icypeas.companies.search";
  const ENRICH = "enrichlayer.companies.search";
  const CAPABLE = [ARK, ICY, ENRICH, "predictleads.companies.discover", "harvestapi.linkedin.company.search"];
  const QUOTE = "من ٥١ لـ٢٠٠ موظف";
  const HONEST = notSureLineAr(QUOTE);
  const SAID_SIZE = [CONDITIONS[0], CONDITIONS[1], { key: "company_size", names: ["company_size", "employee_count_range"], values: [], unverified: true, said: QUOTE, said_values: ["51 to 200"] }];
  // DT-20261202-size-next2 G4: M1's fixture at aiark's DECLARED condition paths (catalog condition_inputs)
  const ARK_EXACT = { account: { location: { any: { include: ["Egypt"] } }, industries: { any: { include: { content: ["Software Development"] } } }, employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 };
  const TOMBA_BOTH = { query: "software companies in Egypt", filters: { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, size: { include: ["51-250"] } }, page: 1 };
  const arkPage = (employees: number[]) => ({ content: employees.map((e, i) => ({ id: `ark${i}`, name: `Ark ${i}`, domain: `ark${i}.example`, industry: "Software Development", country: "EG", employee_count: e })) });
  const cols = columnsOf(["name", "اسم الشركة"], ["domain", "الموقع"], ["industry", "القطاع والنشاط"], ["country", "الدولة"], ["employees", "عدد الموظفين"]);
  const T1 = "شركات البرمجيات في مصر", T2 = "شركات برمجيات بحجم الموظفين المطلوب";
  const MT = "شركات برمجيات في مصر بحجم من ٥١ إلى ٢٠٠ موظف، عددها ١٠";
  const TYPED10 = "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
  const sampleAndPropose = (endpoint: string, params: Record<string, unknown>, n: number, o: { title?: string; expected?: number; columns?: typeof cols } = {}) => [
    { tool: "treg_call", args: { endpoint_id: endpoint, params, why: WHY } },
    { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ code: `const p = inputs.${callIds(r)[n]}; const d = p.content || p.data; return (Array.isArray(d) ? d : (d && d.companies) || []).map(r => ({ id: r.id || r.company_id || r.linkedin_url, name: r.name, domain: r.domain || r.website_url, industry: r.industry, country: r.country, employees: r.employee_count || r.employees || r.company_size, linkedin: r.linkedin_url || '' }));`, files: [callIds(r)[n]] }) },
    { tool: "propose_plan", args: (r: Parameters<typeof callIds>[0]) => ({ summary_ar: "قائمة بشركات برمجيات في مصر بحجم الموظفين المطلوب.", assumptions_ar: ["الشركات خارج نطاق حجم الموظفين المطلوب تُستبعد بعد الجلب"], stages: [{ key: "companies", title_ar: o.title ?? T1, endpoint_id: endpoint, expected_rows: o.expected ?? 25, parent_key: null, deliver: true, columns: o.columns ?? cols, measured_by: [callIds(r)[n]], yield_from: lastOutputId(r) }] }) },
  ];
  const resultsOf = (w: { deps: { driver: unknown } }, tool: string) => (w.deps.driver as { results: Array<{ tool: string; result: Record<string, any> }> }).results.filter((x) => x.tool === tool).map((x) => x.result);
  const sizeLogs = (logs: string[]) => logs.filter((l) => l.startsWith("size_enforce_"));
  const SEARCH = { tool: "catalog_search", args: { words: ["companies", "search", "software"], platform: "companies" } };
  const withdrawn = (ids: string[]) => { const base = loadTregCatalog(); return { ...base, withdrawnIds: new Set([...(base.withdrawnIds ?? []), ...ids]) }; };
  const tombaSteps = (extra: Parameters<typeof createFakeDriver>[0] = []): Parameters<typeof createFakeDriver>[0] => [{ tool: "describe_endpoint", args: { id: TOMBA } }, ...sampleAndPropose(TOMBA, TOMBA_BOTH, 0, { columns: [...cols, ...columnsOf(["linkedin", "الرابط"])] }), ...extra];
  const EMPTY_AUDIT = async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: 0 });
  const tombaAnswers = { [TOMBA]: () => tregResult(companiesPage("Wide"), 0.000178) };

  it("M1 a size-capable source sampled with the exact wire + Egypt + software → no send-back; plan_ready with the wire; no honest line, no unconfirmed_ar; catalog_search lists aiark before tomba, tagged", async () => {
    const w = await oldPath({ id: "msn_m1", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [SEARCH, { tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0)], answers: { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.001) } });
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(w.mission.status).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.stages[0].engine.params.account.employeeSize).toEqual({ type: "RANGE", range: [{ start: 51, end: 200 }] });
    expect(plan.notes_ar ?? []).not.toContain(HONEST);
    expect("unconfirmed_ar" in plan).toBe(false);
    const hits = resultsOf(w, "catalog_search")[0].hits as Array<{ id: string; size_filter?: string }>;
    const ids = hits.map((h) => h.id);
    expect(ids.indexOf(ARK)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(ARK)).toBeLessThan(ids.indexOf(TOMBA) < 0 ? Infinity : ids.indexOf(TOMBA));
    expect(hits.find((h) => h.id === ARK)!.size_filter).toMatch(/^applies 51–200 employees exactly with the customer's other conditions: send account\.employeeSize\.range/);
    // every size-capable hit comes before every other hit
    const firstOther = hits.findIndex((h) => !String(h.size_filter ?? "").startsWith("applies"));
    expect(hits.slice(firstOther).some((h) => String(h.size_filter ?? "").startsWith("applies"))).toBe(false);
  });

  it("M2 no size-capable source available (withdrawn) + a tomba plan → no size_enforce log; neutral copy; the honest line in notes_ar AND on the face (unconfirmed_ar)", async () => {
    const w = await oldPath({ id: "msn_m2", words: true, pinConditions: true, conditions: SAID_SIZE, catalog: withdrawn(CAPABLE), steps: tombaSteps(), answers: tombaAnswers, auditModel: EMPTY_AUDIT });
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(w.mission.status).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(plan.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
    expect(plan.notes_ar).toContain(HONEST);
    // DT-20261202-size-next2 G4: tomba declares no condition inputs → location and industry are not confirmed → their own lines join the size line (an extension, not a loosening)
    expect(plan.unconfirmed_ar).toEqual(CP_LANDED ? expect.arrayContaining([HONEST, KIND_LINE("location"), KIND_LINE("industry")]) : [HONEST]);
    if (CP_LANDED) expect(plan.unconfirmed_ar).toHaveLength(3);
    expect(customerMissionView({ mission: w.mission as never, requestText: EXACT, events: [] }) as any).toBeDefined();
  });

  it("C2 aiark's reviewed inputs lack industry (the others withdrawn) → aiark is not capable: no size_enforce_choice, aiark tagged «cannot apply», the honest line", async () => {
    ciOverride.fn = (id) => { const real = DECLARED_CI[id] ?? null; if (id !== ARK || !real) return real; const { industry: _i, ...rest } = real; return rest; };
    const w = await oldPath({ id: "msn_c2", words: true, pinConditions: true, conditions: SAID_SIZE, catalog: withdrawn(CAPABLE.filter((id) => id !== ARK)), steps: [SEARCH, ...tombaSteps()], answers: tombaAnswers });
    expect(sizeLogs(w.logs)).toEqual([]);
    const hits = resultsOf(w, "catalog_search")[0].hits as Array<{ id: string; size_filter?: string }>;
    expect(hits.find((h) => h.id === ARK)!.size_filter).toMatch(/^cannot apply 51–200 employees/);
    expect(w.mission.status).toBe("plan_ready");
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("C3 a tomba plan with size-capable sources in the catalog → exactly ONE size_enforce_choice naming them; the identical second proposal is accepted; plan_ready, never planning_failed", async () => {
    const [, , propose] = sampleAndPropose(TOMBA, TOMBA_BOTH, 0, { columns: [...cols, ...columnsOf(["linkedin", "الرابط"])] });
    const w = await oldPath({ id: "msn_c3", words: true, pinConditions: true, conditions: SAID_SIZE, steps: tombaSteps([propose]), answers: tombaAnswers });
    const proposals = resultsOf(w, "propose_plan");
    expect(proposals.map((r) => r.ok)).toEqual([false, true]);
    const issue = String(proposals[0].issues[0]);
    expect(issue).toContain("the customer asked for 51–200 employees and the sources of this plan cannot apply it.");
    expect(issue).toContain(`${ARK} (size: account.employeeSize.range`);
    expect(sizeLogs(w.logs).filter((l) => l.startsWith("size_enforce_choice"))).toHaveLength(1);
    expect(w.mission.status).toBe("plan_ready");
    expect(w.events.some((e: any) => e.type === "planning_failed")).toBe(false);
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("C3 silent stop after the choice send-back → the kept plan at once: ONE driver invocation, zero nudges, {plan} then plan_ready", async () => {
    const w = await oldPath({ id: "msn_c3s", words: true, pinConditions: true, conditions: SAID_SIZE, steps: tombaSteps(), nudge: [...sampleAndPropose(ARK, ARK_EXACT, 0)], answers: { ...tombaAnswers, [ARK]: () => tregResult(arkPage([57, 64]), 0.001) } });
    expect(w.runs).toHaveBeenCalledTimes(1);
    expect(sizeLogs(w.logs)).toEqual([expect.stringMatching(/^size_enforce_choice msn_c3s candidates=/), "size_enforce_fallback msn_c3s"]);
    expect(w.sent).toEqual([TOMBA]);
    const planWrites = w.updates.filter((u) => "plan" in u);
    expect(Object.keys(planWrites[0])).toEqual(["plan"]);
    expect(planWrites[1]).toMatchObject({ status: "plan_ready" });
    expect((w.mission.plan as any).stages[0].endpoint_id).toBe(TOMBA);
  });

  /** a planning context for the tool units (real catalog search over the real catalog; no provider is called) */
  const toolCtx = (o: { sizeAsk?: boolean; kinds?: Array<"location" | "industry" | "city">; catalog?: ReturnType<typeof loadTregCatalog> } = {}) => {
    const catalog = o.catalog ?? loadTregCatalog();
    const store = createMemoryStore();
    const mission = newMission({ id: "msn_units", user_id: USER_ID, request_text: EXACT, status: "planning" });
    store.missions.set(mission.id, mission);
    const { recorder, commit } = fakeRecorder();
    const gateway = createGateway({ store, client: {} as never, missionId: mission.id, userId: USER_ID, jobId: null, phase: "planning", access: NOT_ADMIN, catalog, budget: budgetOf({ ceilingUsd: 0.5, spentUsd: 0 }), recorder, commit, call: (async () => { throw new Error("no provider call in a unit"); }) as never, token: "fake", defaultPurpose: EXACT, counter: { seq: 0 }, priorCalls: [] });
    const ctx: ToolContext = { phase: "planning", mission, plan: null, store, gateway, catalog, access: NOT_ADMIN, state: newRunState(), ...(o.sizeAsk ? { sizeAsk: { quote: QUOTE, min: 51, max: 200 } } : {}), ...(o.kinds ? { sizeKinds: o.kinds } : {}) } as ToolContext;
    return ctx;
  };
  const search = async (ctx: ToolContext, args: Record<string, unknown> = SEARCH.args) => (await buildTools(ctx).find((t) => t.name === "catalog_search")!.handler(args)) as { hits: Array<{ id: string; size_filter?: string }> };

  it("L-12 (F-N1) the only size-capable source ranked far below the shown slice (default 8) → lifted into it, first, tagged; state.ranking[0] is it", async () => {
    const catalog = withdrawn(CAPABLE.filter((id) => id !== ENRICH));
    const plain = await search(toolCtx({ catalog }), { ...SEARCH.args, limit: 10 });
    expect(plain.hits.map((h) => h.id)).not.toContain(ENRICH);
    const ctx = toolCtx({ catalog, sizeAsk: true, kinds: ["location", "industry"] });
    const lifted = await search(ctx);
    expect(lifted.hits).toHaveLength(8);
    expect(lifted.hits[0].id).toBe(ENRICH);
    expect(lifted.hits[0].size_filter).toMatch(/^applies 51–200 employees exactly .*employee_count_min = "51", employee_count_max = "200"$/);
    expect(ctx.state.ranking?.[0]).toBe(ENRICH);
  });

  it("C1 no size asked → the catalog_search result is identical with or without size kinds, and no hit carries size_filter; sizeTaggedHits returns the list as it is", async () => {
    const a = await search(toolCtx());
    const b = await search(toolCtx({ kinds: ["location", "industry"] }));
    expect(b).toEqual(a);
    expect(JSON.stringify(a)).not.toContain("size_filter");
    const hits = [{ id: ARK, view: { id: ARK } }, { id: TOMBA, view: { id: TOMBA } }];
    expect(sizeTaggedHits({ catalog: loadTregCatalog() }, hits)).toEqual(hits);
  });

  it("C1 end to end: a mission with no size condition → no size_enforce log, no size_filter in the search, no unconfirmed_ar", async () => {
    const w = await oldPath({ id: "msn_c1", request: "عايز ٢٥ شركة برمجيات في مصر", words: true, pinConditions: true, conditions: [CONDITIONS[0], CONDITIONS[1]], steps: [SEARCH, ...tombaSteps()], answers: tombaAnswers });
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(JSON.stringify(resultsOf(w, "catalog_search"))).not.toContain("size_filter");
    expect("unconfirmed_ar" in (w.mission.plan as any)).toBe(false);
  });

  const cheaperCtx = (o: { sizeAsk: boolean; catalog?: ReturnType<typeof loadTregCatalog> }) => ({ ...toolCtx({ sizeAsk: o.sizeAsk, kinds: ["location", "industry"], catalog: o.catalog ?? withdrawn([ARK]) }), stats: new Map(), now: Date.parse("2026-12-02T10:00:00Z") });
  it("X-1 (F-N2) size asked, the chosen source can apply it, a cheaper untried source cannot → not refused", () => {
    expect(cheaperSameJobMessage(cheaperCtx({ sizeAsk: true }), ICY, "", undefined).refusal).toBeNull();
  });
  it("X-2 (F-N2) size asked, the chosen source cannot apply it, a cheaper untried source → refused as main", () => {
    const got = cheaperSameJobMessage(cheaperCtx({ sizeAsk: true }), "aviato.companies.search", "", undefined).refusal;
    expect(got).not.toBeNull();
    expect(got).toBe(cheaperSameJobMessage(cheaperCtx({ sizeAsk: false }), "aviato.companies.search", "", undefined).refusal);
  });
  it("X-3 (F-N2, C1) no size asked, the chosen source is size-capable, a cheaper untried source → refused as main", () => {
    expect(cheaperSameJobMessage(cheaperCtx({ sizeAsk: false }), ICY, "", undefined).refusal).toContain(TOMBA);
  });

  /** E1 end to end (the SZ-1 mission): approve on the fake money client and execute with 30 in-range rows */
  const e1World = async (id: string, title: string) => {
    let calls = 0;
    const answers: Record<string, () => TregCallResult> = { [ARK]: () => tregResult(arkPage(calls++ === 0 ? [57, 64, 120, 88, 150] : Array.from({ length: 30 }, (_, i) => 60 + i)), 0.001) };
    const w = await oldPath({ id, request: MT, typed: [TYPED10], pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { title, expected: 25 })], answers });
    return { w, answers };
  };
  it.each([["T1", T1], ["T2", T2]])("M3-w (E1, %s) the SZ-1 mission (rewrite «… ٢٠٠ موظف، عددها ١٠», typed 10) → 10 rows / hold 200; executed: 10 delivered, charged within the hold, no debit before approval", async (label, title) => {
    const id = `msn_m3w_${label}`;
    const { w } = await e1World(id, title);
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const plan = w.mission.plan as any;
    expect(plan.quantity?.requested).toBe(10);
    expect(plan.stages[0].planned_rows).toBe(10);
    expect(plan.price.reservePoints).toBe(200);
    expect(w.money.ledger).toHaveLength(1);
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    expect(approval.reservePoints).toBe(200);
    await w.store.updateMission(id, { status: "approved", job_id: approval.jobId, quote_id: approval.quoteId, reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints });
    w.money.bindDeliveryMissions({ get: (mid) => w.store.missions.get(mid), park: (mid, due) => Object.assign(w.store.missions.get(mid)!, { status: "approved", worker_id: null, lease_until: due }) });
    const claimed = await w.store.claimMission(`worker-${id}`, 120);
    if (!claimed) throw new Error("worker did not claim");
    await runExecution(w.deps as never, claimed);
    const done = (await w.store.getMission(id))!;
    expect(done.delivered_units).toBe(10);
    const expected = settlementCharge({ deliveredUnits: 10, unitPricePoints: approval.unitPricePoints, reservedPoints: approval.reservePoints }).chargedPoints;
    expect(done.charged_points).toBe(expected);
    expect(expected).toBeLessThanOrEqual(approval.reservePoints);
    const kinds = w.money.ledger.map((r) => `${r.type}:${r.delta}`);
    expect(kinds).toEqual(["topup:100000", "reserve:-200", "release:200", `charge:${-expected}`]);
  });

  it("M3-e2 (E2) typed with no count («من ٥١ إلى ٢٠٠ موظف» form) + a proposal of 200 rows → plan_ready at 20 rows, no quantity, no size_enforce log; reserve == the same world's no-size run at 20", async () => {
    const typed = "عايز شركات برمجيات في مصر من ٥١ إلى ٢٠٠ موظف";
    const quote = "من ٥١ إلى ٢٠٠ موظف";
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said: quote }];
    const answers = { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.001) };
    const w = await oldPath({ id: "msn_m3e2", request: typed, typed: [typed], pinConditions: true, conditions, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { expected: 200 })], answers });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    expect(sizeLogs(w.logs)).toEqual([]);
    const plan = w.mission.plan as any;
    expect(plan.quantity).toBeUndefined();
    expect(plan.stages[0].planned_rows).toBe(20);
    const ns = await oldPath({ id: "msn_m3e2_ns", request: "عايز شركات برمجيات في مصر", words: true, pinConditions: true, conditions: [CONDITIONS[0], CONDITIONS[1]], steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { expected: 20 })], answers });
    expect(ns.mission.status).toBe("plan_ready");
    expect(plan.price.reservePoints).toBe((ns.mission.plan as any).price.reservePoints);
    expect(maskedSizeTurns([typed], [quote])[0].trim()).toBe("عايز شركات برمجيات في مصر");
  });

  // ── FIX-1 (Gate 2 r1 P0, CTO K1): the ONLY stored size quote swallowed the count («١٠ شركات من ٥١ لـ٢٠٠ موظف»): the count context never vanishes ──
  it("M3 review: sole swallowed quote cannot turn the 10-company ask into 200", async () => {
    const id = "msn_g2_review_m3";
    const typed = "عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر";
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said: "١٠ شركات من ٥١ لـ٢٠٠ موظف" }];
    const answers = { [ARK]: () => tregResult(arkPage([57,64,120,88,150]), 0.0005) };
    const w = await oldPath({
      id, request: MT, typed: [typed], conditions: null,
      asked: { conditions: conditions.map((c) => ({ key: c.key, values: c.key === "company_size" ? ["51 to 200"] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
      steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { title: T1, expected: 10 })],
      answers, auditModel: EMPTY_AUDIT,
    });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const stored = JSON.parse((await w.store.getFile(id, REQUESTED_CONDITIONS_PATH))!);
    expect(stored.conditions.filter((c: { key: string }) => c.key === "company_size").map((c: { said: string }) => c.said)).toEqual(["١٠ شركات من ٥١ لـ٢٠٠ موظف"]);
    expect(w.money.ledger).toHaveLength(1);
    const plan = w.mission.plan as any;
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    const card = w.mission.plan_public as any;
    expect([plan.quantity?.requested, plan.stages[0].planned_rows, card.price.delivered_rows, card.price.reserve_points, approval.reservePoints]).toEqual([10,10,10,200,200]);
  });

  /** FIX-1: the sole swallowed quote through the real conditions call, hand-off, card and fake approval → [requested, planned, card rows, card hold, approved hold] */
  const soleSwallowed = async (id: string, typed: string, title: string, expected: number, said = "١٠ شركات من ٥١ لـ٢٠٠ موظف") => {
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const w = await oldPath({
      id, request: MT, typed: [typed], conditions: null,
      asked: { conditions: conditions.map((c) => ({ key: c.key, values: c.key === "company_size" ? ["51 to 200"] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
      steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { title, expected })],
      answers: { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.0005) }, auditModel: EMPTY_AUDIT,
    });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    expect(w.money.ledger).toHaveLength(1);
    // the hand-off carried the sole swallowed quote (production's writer keeps one located quote)
    const stored = JSON.parse((await w.store.getFile(id, REQUESTED_CONDITIONS_PATH))!);
    expect(stored.conditions.filter((c: { key: string }) => c.key === "company_size").map((c: { said?: string }) => c.said)).toEqual([said]);
    const plan = w.mission.plan as any;
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    const card = w.mission.plan_public as any;
    return [plan.quantity?.requested ?? null, plan.stages[0].planned_rows, card.price.delivered_rows, card.price.reserve_points, approval.reservePoints];
  };
  it("FIX-1 P2 the sole swallowed quote with the risky title «شركات برمجيات بحجم الموظفين المطلوب» → 10 rows / hold 200", async () => {
    expect(await soleSwallowed("msn_fix1_p2", "عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر", T2, 10)).toEqual([10, 10, 10, 200, 200]);
  });
  // EXC-1 X2 (CTO ruling, by design): P3 was «no count → 20». The customer TYPED «٢٠٠ شركة»: a root count named with the root's CATALOG noun in the customer's own words is the company count, even when
  // its digit is a size bound (X2). The R11 guard stays for every size number named with another noun or only in the chat rewrite (E7b, E7c, C-1 Count «٢٠٠ تقييم», G1 «٢٠٠ موظف»).
  it("FIX-1 P3 (R11 → EXC-1 X2) the sole swallowed quote + a TYPED «٢٠٠ شركة» → 200 companies / hold 209, displayed = approved (the customer's own named count)", async () => {
    const got = await soleSwallowed("msn_fix1_p3", "عايز ٢٠٠ شركة من ٥١ لـ٢٠٠ موظف برمجيات في مصر", T1, 200, "٢٠٠ شركة من ٥١ لـ٢٠٠ موظف");
    expect(got).toEqual([200, 200, 200, 209, 209]);
  });

  // ── P0-FIX (Gate 2 r2, CTO L1): «named» is decided by the delivery endpoint's CATALOG item noun, never the model-written stage title ──
  it("K1 review: a later size clarification with no structured bounds is not a company count", async () => {
    const id = "msn_fix1_review_no_bounds";
    const said = "١٠ شركات من ٥١ لـ٢٠٠ موظف";
    const typed = ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر", "ويكون الحد الأقصى ٢٠٠ موظف"];
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const w = await oldPath({
      id, request: MT, typed, conditions: null,
      asked: { conditions: conditions.map((c) => ({ key: c.key, values: c.key === "company_size" ? [] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
      steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { title: T2, expected: 10 })],
      answers: { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.0005) }, auditModel: EMPTY_AUDIT,
    });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const stored = JSON.parse((await w.store.getFile(id, REQUESTED_CONDITIONS_PATH))!);
    const sizeCondition = stored.conditions.find((c: { key: string }) => c.key === "company_size");
    expect(sizeCondition.said).toBe(said);
    expect(sizeCondition.values).toEqual([]);
    expect(sizeCondition.said_values).toBeUndefined();
    expect(w.money.ledger).toHaveLength(1);
    const plan = w.mission.plan as any;
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    const card = w.mission.plan_public as any;
    expect([plan.quantity?.requested, plan.stages[0].planned_rows, card.price.delivered_rows, card.price.reserve_points, approval.reservePoints]).toEqual([10, 10, 10, 200, 200]);
  });

  /** P0-FIX: the sole swallowed quote with NO structured values, a later employee limit, through the real hand-off, card and fake approval → [requested, planned, card rows, card hold, approved hold] */
  const noBounds = async (id: string, endpoint: string, params: Record<string, unknown>, page: () => TregCallResult, title: string, expected: number) => {
    const said = "١٠ شركات من ٥١ لـ٢٠٠ موظف";
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const w = await oldPath({
      id, request: MT, typed: ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر", "ويكون الحد الأقصى ٢٠٠ موظف"], conditions: null,
      asked: { conditions: conditions.map((c) => ({ key: c.key, values: c.key === "company_size" ? [] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
      steps: [{ tool: "describe_endpoint", args: { id: endpoint } }, ...sampleAndPropose(endpoint, params, 0, { title, expected })],
      answers: { [endpoint]: page }, auditModel: EMPTY_AUDIT,
    });
    expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
    const stored = JSON.parse((await w.store.getFile(id, REQUESTED_CONDITIONS_PATH))!);
    expect(stored.conditions.find((c: { key: string }) => c.key === "company_size").said).toBe(said);
    expect(w.money.ledger).toHaveLength(1);
    const plan = w.mission.plan as any;
    const approval = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!approval.ok) throw new Error(approval.messageAr);
    const card = w.mission.plan_public as any;
    return [plan.quantity?.requested ?? null, plan.stages[0].planned_rows, card.price.delivered_rows, card.price.reserve_points, approval.reservePoints];
  };
  it("P0-FIX R2 the same with the regular title «شركات البرمجيات في مصر» → 10 rows / hold 200", async () => {
    expect(await noBounds("msn_p0fix_r2", ARK, ARK_EXACT, () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.0005), T1, 10)).toEqual([10, 10, 10, 200, 200]);
  });
  it("P0-FIX R3 a delivery endpoint with NO catalog item noun → no typed count is taken: E2 (no quantity; the proposal's 200 → 20 rows)", async () => {
    nounHidden.ids.add(ARK);
    try {
      const got = await noBounds("msn_p0fix_r3", ARK, ARK_EXACT, () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.0005), T1, 200);
      expect(got.slice(0, 3)).toEqual([null, 20, 20]);
      expect(got[3]).toBe(got[4]);
      expect(got[4]).toBeLessThan(209);
    } finally { nounHidden.ids.delete(ARK); }
  });
  it("P0-FIX R5 a model title WITHOUT the noun («البرمجيات في مصر») + the sole swallowed quote + typed 10 → the catalog noun names «١٠ شركات»: 10 rows / hold 200, never E2's 20 (closes R10)", async () => {
    expect(await soleSwallowed("msn_p0fix_r5", "عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر", "البرمجيات في مصر", 10)).toEqual([10, 10, 10, 200, 200]);
  });

  // ── EX1 (D-0384, CTO X1): the E1 re-read binds ONLY against the company-size delivery stage (root, read by the size proof, size-marked or of a marked capability), with its catalog noun ──
  it("L1 review: a company headcount limit is not the requested number of people rows", async () => {
    const id = "msn_l1_review_mixed";
    const people = "blitzapi.people.employee-finder";
    const said = "١٠ شركات من ٥١ لـ٢٠٠ موظف";
    const typed = ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر، ومن كل شركة ١ مدير", "ويكون الحد الأقصى ٢٠٠ موظف"];
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const [sampleRoot, mapRoot, propose] = sampleAndPropose(ARK, ARK_EXACT, 0, { title: T1, expected: 25, columns: [...cols, ...columnsOf(["linkedin", "الرابط"])] });
    const companyUrl = "https://www.linkedin.com/company/ark0";
    const w = await oldPath({
      id, request: MT + "، ومن كل شركة ١ مدير", typed, conditions: null,
      asked: { conditions: conditions.map((c) => ({ key: c.key, values: c.key === "company_size" ? [] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
      steps: [{ tool: "describe_endpoint", args: { id: ARK } }, sampleRoot, mapRoot,
        { tool: "describe_endpoint", args: { id: people } },
        { tool: "treg_call", args: { endpoint_id: people, params: { company_linkedin_url: companyUrl }, why: WHY } },
        { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ files: [callIds(r)[1]], code: `return inputs.${callIds(r)[1]}.results.map(r => ({id:r.id,name:r.name}));` }) },
        { ...propose, args: (r: Parameters<typeof callIds>[0]) => {
          const base = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r);
          base.stages[0].yield_from = "out_0001";
          base.stages.push({ key: "people", title_ar: "مدير من كل شركة", endpoint_id: people, expected_rows: 25, per_parent_rows: 1, parent_key: "companies", deliver: true, target_reason_ar: "المصادر المتاحة قد تعطي عدد أقل.", columns: columnsOf(["name", "الاسم"]), measured_by: [callIds(r)[1]], yield_from: lastOutputId(r) });
          return base;
        } }],
      answers: { [ARK]: () => { const data = arkPage([57,64,120,88,150]); return tregResult({content:data.content.map((row,i)=>({...row,linkedin_url:"https://www.linkedin.com/company/ark"+i}))}, 0.0005); }, [people]: () => tregResult({results:Array.from({length:5},(_,i)=>({id:"p"+i,name:"شخص مثال"}))}, 0.01) },
      auditModel: EMPTY_AUDIT,
    });
    expect(w.mission.status, JSON.stringify({logs:w.logs, tool:resultsOf(w,"propose_plan"), calls:resultsOf(w,"treg_call"), sent:w.sent})).toBe("plan_ready");
    const stored = JSON.parse((await w.store.getFile(id, REQUESTED_CONDITIONS_PATH))!);
    const size = stored.conditions.find((c: {key:string}) => c.key === "company_size");
    expect([size.said, size.said_values]).toEqual([said, undefined]);
    expect(w.money.ledger).toHaveLength(1);
    const ap = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!ap.ok) throw new Error(ap.messageAr);
    const plan = w.mission.plan as any;
    const card = w.mission.plan_public as any;
    expect(card.price.reserve_points).toBe(ap.reservePoints);
    console.log("L1 review", JSON.stringify({quantity:plan.quantity,rows:plan.stages.map((st:any)=>st.planned_rows),cardHold:card.price.reserve_points,approvedHold:ap.reservePoints}));
    expect([plan.quantity?.requested, plan.quantity?.stage_key, ...plan.stages.map((st: any) => st.planned_rows)]).toEqual([10, "companies", 10, 10]);
    // EX1 X-a: the displayed and the approved hold are the 10 + 10 price (HoCR: 2,758), never the 200-people 6,648
    expect([card.price.reserve_points, ap.reservePoints]).toEqual([2758, 2758]);
  });

  it("EX1 X-c a child people stage with its own explicit per-parent count («٣ مديرين من كل شركة») keeps it: 10 companies × 3", async () => {
    const id = "msn_ex1_xc";
    const people = "blitzapi.people.employee-finder";
    const said = "١٠ شركات من ٥١ لـ٢٠٠ موظف";
    const typed = ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر، و٣ مديرين من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
    const conditions = [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said }];
    const [sampleRoot, mapRoot, propose] = sampleAndPropose(ARK, ARK_EXACT, 0, { title: T1, expected: 25, columns: [...cols, ...columnsOf(["linkedin", "الرابط"])] });
    const w = await oldPath({
      id, request: MT + "، و٣ مديرين من كل شركة", typed, conditions: null,
      asked: { conditions: conditions.map((c) => ({ key: c.key, values: c.key === "company_size" ? [] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
      steps: [{ tool: "describe_endpoint", args: { id: ARK } }, sampleRoot, mapRoot,
        { tool: "describe_endpoint", args: { id: people } },
        { tool: "treg_call", args: { endpoint_id: people, params: { company_linkedin_url: "https://www.linkedin.com/company/ark0" }, why: WHY } },
        { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ files: [callIds(r)[1]], code: `return inputs.${callIds(r)[1]}.results.map(r => ({id:r.id,name:r.name}));` }) },
        { ...propose, args: (r: Parameters<typeof callIds>[0]) => {
          const base = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r);
          base.stages[0].yield_from = "out_0001";
          base.stages.push({ key: "people", title_ar: "مديرين من كل شركة", endpoint_id: people, expected_rows: 75, per_parent_rows: 3, parent_key: "companies", deliver: true, target_reason_ar: "المصادر المتاحة قد تعطي عدد أقل.", columns: columnsOf(["name", "الاسم"]), measured_by: [callIds(r)[1]], yield_from: lastOutputId(r) });
          return base;
        } }],
      answers: { [ARK]: () => { const data = arkPage([57,64,120,88,150]); return tregResult({content:data.content.map((row,i)=>({...row,linkedin_url:"https://www.linkedin.com/company/ark"+i}))}, 0.0005); }, [people]: () => tregResult({results:Array.from({length:5},(_,i)=>({id:"p"+i,name:"شخص مثال"}))}, 0.01) },
      auditModel: EMPTY_AUDIT,
    });
    expect(w.mission.status, JSON.stringify({logs:w.logs, tool:resultsOf(w,"propose_plan")})).toBe("plan_ready");
    const ap = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
    if (!ap.ok) throw new Error(ap.messageAr);
    const plan = w.mission.plan as any;
    const card = w.mission.plan_public as any;
    expect(card.price.reserve_points).toBe(ap.reservePoints);
    expect([plan.quantity?.requested, plan.quantity?.stage_key, ...plan.stages.map((st: any) => st.planned_rows)]).toEqual([10, "companies", 10, 30]);
  });

  // ── DT-20261202-size-next2 (PLAN-v2 + CTO rulings G1/G1a/G4): count end to end, through the worker's own hand-off, card and fake approval ──
  describe("size-next2", () => {
    const LATER = "ويكون عندهم ٢٠٠ تقييم";
    const arkWithLinks = () => { const data = arkPage([57, 64, 120, 88, 150]); return tregResult({ content: data.content.map((row, i) => ({ ...row, linkedin_url: "https://www.linkedin.com/company/ark" + i })) }, 0.0005); };
    /** companies root (aiark, exact wire) + one people child; returns [requested, stage, rows…, card hold, approved hold] */
    const withPeople = async (id: string, o: { request: string; typed: string[]; childTitle: string; childExpected: number; perParent: number; people?: string }) => {
      const people = o.people ?? "blitzapi.people.employee-finder";
      const [sampleRoot, mapRoot, propose] = sampleAndPropose(ARK, ARK_EXACT, 0, { title: T1, expected: 10, columns: [...cols, ...columnsOf(["linkedin", "الرابط"])] });
      const w = await oldPath({
        id, request: o.request, typed: o.typed, conditions: null,
        asked: { conditions: [CONDITIONS[0], CONDITIONS[1], { ...SAID_SIZE[2], said: QUOTE }].map((c) => ({ key: c.key, values: c.key === "company_size" ? [] : c.values, said: "said" in c ? c.said : SAID_OF[c.key] })) },
        steps: [{ tool: "describe_endpoint", args: { id: ARK } }, sampleRoot, mapRoot,
          { tool: "describe_endpoint", args: { id: people } },
          { tool: "treg_call", args: { endpoint_id: people, params: { company_linkedin_url: "https://www.linkedin.com/company/ark0" }, why: WHY } },
          { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ files: [callIds(r)[1]], code: `return inputs.${callIds(r)[1]}.results.map(r => ({id:r.id,name:r.name}));` }) },
          { ...propose, args: (r: Parameters<typeof callIds>[0]) => {
            const base = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r);
            base.stages[0].yield_from = "out_0001";
            base.stages.push({ key: "people", title_ar: o.childTitle, endpoint_id: people, expected_rows: o.childExpected, per_parent_rows: o.perParent, parent_key: "companies", deliver: true, target_reason_ar: "المصادر المتاحة قد تعطي عدد أقل.", columns: columnsOf(["name", "الاسم"]), measured_by: [callIds(r)[1]], yield_from: lastOutputId(r) });
            return base;
          } }],
        answers: { [ARK]: arkWithLinks, [people]: () => tregResult({ results: Array.from({ length: 6 }, (_, i) => ({ id: "p" + i, name: "شخص مثال" })) }, 0.01) },
        auditModel: EMPTY_AUDIT,
      });
      expect(w.mission.status, JSON.stringify({ logs: w.logs, tool: resultsOf(w, "propose_plan") })).toBe("plan_ready");
      const ap = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
      if (!ap.ok) throw new Error(ap.messageAr);
      const plan = w.mission.plan as any;
      const card = w.mission.plan_public as any;
      return [plan.quantity?.requested ?? null, plan.quantity?.stage_key ?? null, ...plan.stages.map((st: any) => st.planned_rows), card.price.reserve_points, ap.reservePoints];
    };

    it("E-CT Count words (turn 1 + «ويكون عندهم ٢٠٠ تقييم», both typed) → plan_ready, 10 rows, card hold 200 = approved hold", async () => {
      const id = "msn_sn2_ect";
      const w = await oldPath({ id, request: `${TYPED10} ${REVISION_JOINER_AR} ${LATER}`, typed: [TYPED10, LATER], pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0, { title: "شركات وبياناتها المتاحة", expected: 25 })], answers: { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.001) }, auditModel: EMPTY_AUDIT });
      expect(w.mission.status, w.logs.join("\n")).toBe("plan_ready");
      const ap = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
      if (!ap.ok) throw new Error(ap.messageAr);
      const plan = w.mission.plan as any;
      const card = w.mission.plan_public as any;
      expect([plan.quantity?.requested, plan.stages[0].planned_rows, card.price.delivered_rows, card.price.reserve_points, ap.reservePoints]).toEqual([10, 10, 10, 200, 200]);
    });

    // G1 «٥٠ مدير من ١٠ شركات» 10 + 50 (card = approved) is pinned at the validator seam in tests/size-next2-count.test.ts (this world's people evidence cannot carry 50 rows on base either).
    // G1 Mixed 10 + 10 / 2,758 (card = approved) stays pinned by the existing «L1 review» test above; C-9b pins it at the validator seam.

    it("G1 «٣ مديرين من كل شركة» → 10 companies × 3", async () => {
      const typed = ["عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف، و٣ مديرين من كل شركة"];
      const got = await withPeople("msn_sn2_g1_x3", { request: typed[0], typed, childTitle: "مديرين من كل شركة", childExpected: 30, perParent: 3 });
      expect(got.slice(0, 4)).toEqual([10, "companies", 10, 30]);
      expect(got[4]).toBe(got[5]);
    });

    // ── EXC-1 (D-0388): the companies + people route keeps its size context (a1), a size number is never a per-parent count (a2), «١٠ شركات» survives a bucket-tagged limit (a3); a reviews child is no people stage (b1) ──
    describe("EXC-1", () => {
      const AT_MOST = "الحد الأقصى ٢٠٠ موظف";
      const MIX = ["عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
      const REWRITE = "١٠ شركات برمجيات في مصر، حجم كل شركة لا يتجاوز ٢٠٠ موظف، مع مدير من كل شركة";
      const BUCKETS = ["1 to 10", "11 to 50", "51 to 200"];
      const PEOPLE_ASKED = { asked: true, title_ar: "المديرين", per_company: 1, per_company_text: "مدير من كل شركة", companies_text: "١٠ شركات", contact_kinds: [] };
      const peopleStep = { key: "people", title_ar: "مدير من كل شركة", platform: "people", capability: "people.search", parent: "companies", deliver: true, count: { total: null, per_parent: 1, all: false } };
      /** the L1-review world on the REAL people-asked route: the understanding asks the people, nothing is seeded, the planner's own conditions call stores the size */
      const mixedRoute = async (id: string, request: string, typed: string[], o: { said?: string; values?: string[]; people?: Record<string, unknown>; step?: Record<string, unknown>; proposalPer?: number; proposalRows?: number; answer?: string; earlier?: string[]; failAnswerReads?: number; failAnswerWrites?: boolean; saved?: (text: string | null) => void } = {}) => {
        const people = "blitzapi.people.employee-finder";
        // D-0415: the answers the worker recorded on earlier planning runs of the same mission (the row keeps only the current one)
        const store = createMemoryStore();
        if (o.earlier) await store.putFile(id, MISSION_ANSWERS_PATH, JSON.stringify({ answers: o.earlier }), "application/json");
        // EX1 P0-1 (D-0417): a storage fault on the answers file only (a transient read error, or a failing write)
        let failReads = o.failAnswerReads ?? 0;
        const getFile0 = store.getFile.bind(store);
        const putFile0 = store.putFile.bind(store);
        store.getFile = (async (m: string, p: string) => { if (p === MISSION_ANSWERS_PATH && failReads > 0) { failReads -= 1; throw new Error("download: 503"); } return getFile0(m, p); }) as typeof store.getFile;
        store.putFile = (async (m: string, p: string, ...rest: unknown[]) => { if (p === MISSION_ANSWERS_PATH && o.failAnswerWrites) throw new Error("upload: 503"); return (putFile0 as (...a: unknown[]) => unknown)(m, p, ...rest); }) as typeof store.putFile;
        const [sampleRoot, mapRoot, propose] = sampleAndPropose(ARK, ARK_EXACT, 0, { title: T1, expected: 25, columns: [...cols, ...columnsOf(["linkedin", "الرابط"])] });
        const w = await oldPath({
          id, request, typed, conditions: null, store, ...(o.answer !== undefined ? { answer: o.answer } : {}),
          understanding: understandingOf([{ ...companiesStep, count: { total: 10, all: false } }, o.step ?? peopleStep], (o.people ?? PEOPLE_ASKED) as never),
          asked: { conditions: [
            { key: "company_size", values: o.values ?? BUCKETS, said: o.said ?? AT_MOST },
            { key: "industries", values: ["Software Development"], said: SAID_OF.industries },
            { key: "headquarters_countries", values: ["Egypt"], said: SAID_OF.headquarters_countries },
          ] },
          steps: [{ tool: "describe_endpoint", args: { id: ARK } }, sampleRoot, mapRoot,
            { tool: "describe_endpoint", args: { id: people } },
            { tool: "treg_call", args: { endpoint_id: people, params: { company_linkedin_url: "https://www.linkedin.com/company/ark0" }, why: WHY } },
            { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ files: [callIds(r)[1]], code: `return inputs.${callIds(r)[1]}.results.map(r => ({id:r.id,name:r.name}));` }) },
            { ...propose, args: (r: Parameters<typeof callIds>[0]) => {
              const base = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r);
              base.stages[0].yield_from = "out_0001";
              base.stages.push({ key: "people", title_ar: "موظفو كل شركة", endpoint_id: people, expected_rows: o.proposalRows ?? 25, per_parent_rows: o.proposalPer ?? 1, parent_key: "companies", deliver: true, target_reason_ar: "المصادر المتاحة قد تعطي عدد أقل.", columns: columnsOf(["name", "الاسم"]), measured_by: [callIds(r)[1]], yield_from: lastOutputId(r) });
              return base;
            } }],
          answers: { [ARK]: () => { const data = arkPage([57, 64, 120, 88, 150]); return tregResult({ content: data.content.map((row, i) => ({ ...row, linkedin_url: "https://www.linkedin.com/company/ark" + i })) }, 0.0005); }, [people]: () => tregResult({ results: Array.from({ length: 5 }, (_, i) => ({ id: "p" + i, name: "شخص مثال" })) }, 0.01) },
          auditModel: EMPTY_AUDIT,
        });
        expect(w.mission.status, JSON.stringify({ logs: w.logs, tool: resultsOf(w, "propose_plan") })).toBe("plan_ready");
        const stored = JSON.parse((await w.store.getFile(id, REQUESTED_CONDITIONS_PATH))!);
        expect(stored.conditions.find((c: { key: string }) => c.key === "company_size")?.said).toBe(o.said ?? AT_MOST);
        const ap = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
        if (!ap.ok) throw new Error(ap.messageAr);
        const plan = w.mission.plan as any;
        const card = w.mission.plan_public as any;
        o.saved?.((await getFile0(id, MISSION_ANSWERS_PATH)) ?? null);
        return [plan.quantity?.requested ?? null, plan.quantity?.stage_key ?? null, ...plan.stages.map((st: any) => st.planned_rows), card.price.reserve_points, ap.reservePoints];
      };
      it("E-MX1 Mixed on the people-asked route, chat rewrite «حجم كل شركة لا يتجاوز ٢٠٠ موظف» + bucket-tagged size → 10 + 10, displayed = approved = 2,758 (the L1 fixture), never 2,000 people", async () => {
        expect(await mixedRoute("msn_exc1_mx1", REWRITE, MIX)).toEqual([10, "companies", 10, 10, 2758, 2758]);
      });
      it("E-MX2 the same in ONE message → 10 + 10 / 2,758", async () => {
        const one = "عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة والحد الأقصى ٢٠٠ موظف";
        expect(await mixedRoute("msn_exc1_mx2", one, [one])).toEqual([10, "companies", 10, 10, 2758, 2758]);
      });
      it("E-MX3 (P0 r1, HoCR) the rewrite keeps «الحد الأقصى ٢٠٠ موظف» VERBATIM and invents «٥ مديرين», no understood multiplier, proposal 1 → typed turns: 10 + 10, displayed = approved = 2,758 (0111de00: 10 + 50 / 2,776)", async () => {
        const rewrite = "١٠ شركات برمجيات في مصر و٥ مديرين من كل شركة، ويكون الحد الأقصى ٢٠٠ موظف";
        const opts = { people: { ...PEOPLE_ASKED, per_company: 0, per_company_text: "" }, step: { ...peopleStep, count: { total: null, per_parent: null, all: false } }, proposalPer: 1, proposalRows: 10 };
        expect(await mixedRoute("msn_sn3_p0_mx3", rewrite, MIX, opts)).toEqual([10, "companies", 10, 10, 2758, 2758]);
      });
      // size-next3 (1, D-0389): the HoCR collision on the REAL people_asked route, the understanding leaves the multiplier unset; only the located size span leaves the per-parent read
      const HC = "عايز ١٠ شركات برمجيات في مصر من ٣ إلى ٢٠ موظف، و٣ مدير من كل شركة";
      const HC_OPTS = { said: "من ٣ إلى ٢٠ موظف", values: ["1 to 10", "11 to 50"], people: { ...PEOPLE_ASKED, per_company: 0, per_company_text: "" }, step: { ...peopleStep, count: { total: null, per_parent: null, all: false } } };
      it("E-HC1 «من ٣ إلى ٢٠ موظف، و٣ مدير من كل شركة», proposal 1 per company → 10 + 30, displayed = approved", async () => {
        const got = await mixedRoute("msn_sn3_hc1", HC, [HC], { ...HC_OPTS, proposalPer: 1, proposalRows: 10 });
        expect(got.slice(0, 4)).toEqual([10, "companies", 10, 30]);
        expect(got[4]).toBe(got[5]);
      });
      it("E-HC2 the same with a proposal of 8 per company → 10 + 30, displayed = approved", async () => {
        const got = await mixedRoute("msn_sn3_hc2", HC, [HC], { ...HC_OPTS, proposalPer: 8, proposalRows: 80 });
        expect(got.slice(0, 4)).toEqual([10, "companies", 10, 30]);
        expect(got[4]).toBe(got[5]);
      });
      it("E-HC3 the chat rewrite paraphrased the size span → the typed turn with the span blanked: 10 + 30", async () => {
        const got = await mixedRoute("msn_sn3_hc3", "١٠ شركات برمجيات في مصر حجمها بين ٣ و٢٠ موظف مع ٣ مديرين لكل شركة", [HC], { ...HC_OPTS, proposalPer: 8, proposalRows: 80 });
        expect(got.slice(0, 4)).toEqual([10, "companies", 10, 30]);
        expect(got[4]).toBe(got[5]);
      });

      // size-next3 NEXT4 (D-0408, HoCR gate2 r2 P0): the size quote is located ONLY in the same-mission clarification answer; the per-company count still comes from the customer's own typed words
      const AN_TYPED = "عايز ١٠ شركات برمجيات في مصر، و٣ مديرين من كل شركة";
      const AN_OPTS = { values: ["1 to 10", "11 to 50"], people: { ...PEOPLE_ASKED, per_company: 0, per_company_text: "" }, step: { ...peopleStep, count: { total: null, per_parent: null, all: false } } };
      it("E-AN1 (P0, NEXT4) typed «… و٣ مديرين من كل شركة» + answer «شركات صغيرة» (the only size quote), proposal 1 → 10 + 30, displayed = approved = 2,767 (aefdb7f8: 10 + 10 / 983)", async () => {
        expect(await mixedRoute("msn_sn3_an1", AN_TYPED, [AN_TYPED], { ...AN_OPTS, said: "شركات صغيرة", answer: "شركات صغيرة", proposalPer: 1, proposalRows: 10 })).toEqual([10, "companies", 10, 30, 2767, 2767]);
      });
      it.each([[1, 10], [8, 80]])("E-AN2 (NEXT4) the size given in the answer as a range «من ٣ إلى ٢٠ موظف», proposal %i per company → 10 + 30, displayed = approved = 2,767 (aefdb7f8: 20 people as the count)", async (per, rows) => {
        expect(await mixedRoute(`msn_sn3_an2_${per}`, AN_TYPED, [AN_TYPED], { ...AN_OPTS, said: "من ٣ إلى ٢٠ موظف", answer: "من ٣ إلى ٢٠ موظف", proposalPer: per, proposalRows: rows })).toEqual([10, "companies", 10, 30, 2767, 2767]);
      });
      // the answer names its noun («٢ مدير من كل شركة»): a count with no noun («٢ من كل شركة») is read as no per-company count anywhere on main (quantity.ts parser), outside this fix
      it("E-AN3 (NEXT4) typed size + «٣ مدير من كل شركة», the answer gives the newer per-company count «٢ مدير من كل شركة» → 10 + 20, displayed = approved = 2,763 (aefdb7f8: 10 + 30)", async () => {
        expect(await mixedRoute("msn_sn3_an3", HC, [HC], { ...HC_OPTS, answer: "٢ مدير من كل شركة", proposalPer: 1, proposalRows: 10 })).toEqual([10, "companies", 10, 20, 2763, 2763]);
      });

      // D-0415 (HoCR gate2 r1 P0): two same-mission answers; the row keeps only the second, the worker's recorded list keeps both
      it("E-AN4 (P0, D-0415) typed size + «٣ مدير من كل شركة»; answer 1 «٢ مدير من كل شركة», answer 2 «في مصر» → 10 + 20, displayed = approved = 2,763 (d8b55703: 10 + 30 / 2,767)", async () => {
        expect(await mixedRoute("msn_sn3_an4", HC, [HC], { ...HC_OPTS, earlier: ["٢ مدير من كل شركة"], answer: "في مصر", proposalPer: 1, proposalRows: 10 })).toEqual([10, "companies", 10, 20, 2763, 2763]);
      });
      it("E-AN5 (D-0415) the reverse order: answer 1 «في مصر», answer 2 «٢ مدير من كل شركة» → 10 + 20, displayed = approved = 2,763", async () => {
        expect(await mixedRoute("msn_sn3_an5", HC, [HC], { ...HC_OPTS, earlier: ["في مصر"], answer: "٢ مدير من كل شركة", proposalPer: 1, proposalRows: 10 })).toEqual([10, "companies", 10, 20, 2763, 2763]);
      });
      it("E-AN6 (D-0415 counter) a genuine later count change wins: answer 1 «٢ مدير من كل شركة», answer 2 «٤ مدير من كل شركة» → 10 + 40, displayed = approved", async () => {
        const got = await mixedRoute("msn_sn3_an6", HC, [HC], { ...HC_OPTS, earlier: ["٢ مدير من كل شركة"], answer: "٤ مدير من كل شركة", proposalPer: 1, proposalRows: 10 });
        expect(got.slice(0, 4)).toEqual([10, "companies", 10, 40]);
        expect(got[4]).toBe(got[5]);
      });

      // EX1 P0-1 (D-0417, HoCR gate2 r2): a storage fault on the answers file never erases the saved correction
      it("EX1-P1a (P0) saved «٢ مدير من كل شركة», current «في مصر», ONE failed read: this run 10 + 30 / 2,767 displayed = approved, the stored history keeps «٢ مدير»; the next healthy run → 10 + 20 / 2,763 (aefff6a1: history overwritten, 10 + 30 again)", async () => {
        let after: string | null = null;
        const first = await mixedRoute("msn_ex1_p1a", HC, [HC], { ...HC_OPTS, earlier: ["٢ مدير من كل شركة"], answer: "في مصر", proposalPer: 1, proposalRows: 10, failAnswerReads: 1, saved: (t) => { after = t; } });
        expect(first).toEqual([10, "companies", 10, 30, 2767, 2767]);
        expect(JSON.parse(after!)).toEqual({ answers: ["٢ مدير من كل شركة"] });
        // the next run of the same mission, storage healthy, starts from what the first run left stored
        const next = await mixedRoute("msn_ex1_p1a", HC, [HC], { ...HC_OPTS, earlier: JSON.parse(after!).answers, answer: "في مصر", proposalPer: 1, proposalRows: 10, saved: (t) => { after = t; } });
        expect(next).toEqual([10, "companies", 10, 20, 2763, 2763]);
        expect(JSON.parse(after!)).toEqual({ answers: ["٢ مدير من كل شركة", "في مصر"] });
      });
      it("EX1-P1b write-failure control: a healthy read and a failing write → the history survives and this run is 10 + 20 / 2,763, displayed = approved", async () => {
        let after: string | null = null;
        expect(await mixedRoute("msn_ex1_p1b", HC, [HC], { ...HC_OPTS, earlier: ["٢ مدير من كل شركة"], answer: "في مصر", proposalPer: 1, proposalRows: 10, failAnswerWrites: true, saved: (t) => { after = t; } })).toEqual([10, "companies", 10, 20, 2763, 2763]);
        expect(JSON.parse(after!)).toEqual({ answers: ["٢ مدير من كل شركة"] });
      });

      const GLASSDOOR = "crawl4ai.glassdoor.company.reviews";
      /** the E-CT world, the planner proposes the companies + a child stage on `child` */
      const countWithChild = async (id: string, child: string, childAnswer: () => ReturnType<typeof tregResult>, childParams: Record<string, unknown>, typed: string[], request: string, o: { understanding?: unknown; auditModel?: unknown } = {}) => {
        const [sampleRoot, mapRoot, propose] = sampleAndPropose(ARK, ARK_EXACT, 0, { title: "شركات وبياناتها المتاحة", expected: 10 });
        return oldPath({
          id, request, typed, pinConditions: true, conditions: SAID_SIZE, ...(o.understanding ? { understanding: o.understanding } : {}),
          steps: [{ tool: "describe_endpoint", args: { id: ARK } }, sampleRoot, mapRoot,
            { tool: "describe_endpoint", args: { id: child } },
            { tool: "treg_call", args: { endpoint_id: child, params: childParams, why: WHY } },
            { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ files: [callIds(r)[1]], code: `const p = inputs.${callIds(r)[1]}; return (p.results || p.reviews || []).map(r => ({id:r.id,name:r.name||r.text}));` }) },
            { ...propose, args: (r: Parameters<typeof callIds>[0]) => {
              const base = (propose.args as (r: Parameters<typeof callIds>[0]) => any)(r);
              base.stages[0].yield_from = "out_0001";
              base.stages.push({ key: "extra", title_ar: "تفاصيل كل شركة", endpoint_id: child, expected_rows: 20, per_parent_rows: 2, parent_key: "companies", deliver: true, target_reason_ar: "المصادر المتاحة قد تعطي عدد أقل.", columns: columnsOf(["name", "النص"]), measured_by: [callIds(r)[1]], yield_from: lastOutputId(r) });
              return base;
            } }],
          answers: { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.001), [child]: childAnswer },
          auditModel: o.auditModel ?? EMPTY_AUDIT,
        });
      };
      const conflictAsked = (w: Awaited<ReturnType<typeof oldPath>>) => w.mission.question_ar === CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR || w.events.some((e: any) => e.kind === "question" && e.message_ar === CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR);
      it("E-CT2 Count words + the planner's reviews CHILD (catalog: not people) → no companies-vs-people question", async () => {
        const w = await countWithChild("msn_exc1_ct2", GLASSDOOR, () => tregResult({ reviews: Array.from({ length: 5 }, (_, i) => ({ id: "r" + i, text: "تقييم مثال" })) }, 0.001), { company: "Ark 0", limit: 5 }, [TYPED10, LATER], `${TYPED10} ${REVISION_JOINER_AR} ${LATER}`);
        expect(conflictAsked(w), JSON.stringify({ q: w.mission.question_ar, logs: w.logs.slice(-6) })).toBe(false);
      });
      it("E-CT3 counter: the same world with a PEOPLE child (catalog people capability) → the companies-vs-people question as before, nothing held", async () => {
        const people = "blitzapi.people.employee-finder";
        const w = await countWithChild("msn_exc1_ct3", people, () => tregResult({ results: Array.from({ length: 5 }, (_, i) => ({ id: "p" + i, name: "شخص مثال" })) }, 0.01), { company_linkedin_url: "https://www.linkedin.com/company/ark0" }, [TYPED10, LATER], `${TYPED10} ${REVISION_JOINER_AR} ${LATER}`);
        expect(conflictAsked(w)).toBe(true);
        expect(w.mission.status).toBe("needs_input");
        expect(w.money.ledger).toHaveLength(1);
      });

      // size-next3 (2, D-0389, CR N1): in a size context a child the planning understanding never asked for is a condition, not a stage; the card says ONCE that it is not confirmed
      const reviewsAnswer = () => tregResult({ reviews: Array.from({ length: 5 }, (_, i) => ({ id: "r" + i, text: "تقييم مثال" })) }, 0.001);
      /** the honest lines of the stored card (notes ∪ face lines), deduplicated */
      const honestLines = (plan: any): string[] => [...new Set([...(plan.notes_ar ?? []), ...(plan.unconfirmed_ar ?? [])].filter((l: string) => l.includes(NOT_SURE_AR) || l === OUTAGE_LINE_AR))];
      const approvedRows = async (w: Awaited<ReturnType<typeof oldPath>>, id: string) => {
        expect(w.mission.status, JSON.stringify({ q: w.mission.question_ar, logs: w.logs.slice(-8) })).toBe("plan_ready");
        const ap = await approveMission(w.money.client, { id, user_id: USER_ID, plan: w.mission.plan! as never });
        if (!ap.ok) throw new Error(ap.messageAr);
        const plan = w.mission.plan as any;
        return { plan, got: [plan.quantity?.requested ?? null, ...plan.stages.map((st: any) => st.planned_rows), (w.mission.plan_public as any).price.reserve_points, ap.reservePoints] };
      };
      it.runIf(REVIEWS_LANDED)("E-CT2r Count + «ويكون عندهم ٢٠٠ تقييم», the planner adds a reviews child the understanding never asked → companies only, 10 / hold 200 = approved, no question, ONE honest line (generic: the audit named nothing) (e06: 10 + 20 / 203, no line)", async () => {
        const id = "msn_sn3_ct2";
        const w = await countWithChild(id, GLASSDOOR, reviewsAnswer, { company: "Ark 0", limit: 5 }, [TYPED10, LATER], `${TYPED10} ${REVISION_JOINER_AR} ${LATER}`);
        expect(conflictAsked(w)).toBe(false);
        expect(w.logs.some((l) => l.startsWith("unasked_child_dropped"))).toBe(true);
        const { plan, got } = await approvedRows(w, id);
        expect(plan.stages.map((st: any) => st.key)).toEqual(["companies"]);
        expect(got).toEqual([10, 10, 200, 200]);
        expect(honestLines(plan)).toEqual([OUTAGE_LINE_AR]);
      });
      it.runIf(REVIEWS_LANDED)("E-CT2b the same with an audit that names «ويكون عندهم ٢٠٠ تقييم» → exactly ONE explicit line with the customer's words", async () => {
        const id = "msn_sn3_ct2b";
        const audit = async () => ({ input: { conditions: [{ quote: LATER, column: "", kind: "at_least", min: 200, max: 0 }, { quote: QUOTE, column: "", kind: "between", min: 51, max: 200 }], claim_lines: [] }, costUsd: 0 });
        const w = await countWithChild(id, GLASSDOOR, reviewsAnswer, { company: "Ark 0", limit: 5 }, [TYPED10, LATER], `${TYPED10} ${REVISION_JOINER_AR} ${LATER}`, { auditModel: audit });
        const { plan, got } = await approvedRows(w, id);
        expect(plan.stages.map((st: any) => st.key)).toEqual(["companies"]);
        expect(got).toEqual([10, 10, 200, 200]);
        expect(honestLines(plan)).toEqual([notSureLineAr(LATER)]);
      });
      it.runIf(REVIEWS_LANDED)("E-CT4 counter «هات تقييمات الشركات دي»: the understanding asked a reviews child step → the reviews stage stays, nothing dropped", async () => {
        const id = "msn_sn3_ct4";
        const ask = "هات تقييمات الشركات دي";
        const reviewsStep = { key: "reviews", title_ar: "تقييمات الشركات", platform: "glassdoor", capability: "glassdoor.company.reviews", parent: "companies", deliver: true, count: { total: null, per_parent: 2, all: false } };
        const w = await countWithChild(id, GLASSDOOR, reviewsAnswer, { company: "Ark 0", limit: 5 }, [TYPED10, ask], `${TYPED10} ${REVISION_JOINER_AR} ${ask}`, { understanding: understandingOf([companiesStep, reviewsStep]) });
        expect(w.logs.some((l) => l.startsWith("unasked_child_dropped"))).toBe(false);
        const { plan } = await approvedRows(w, id);
        expect(plan.stages.map((st: any) => st.key)).toEqual(["companies", "extra"]);
        expect(plan.stages.map((st: any) => st.planned_rows)).toEqual([10, 20]);
      });
    });

    // RC1-proof end to end (A2/G4): runs once DEV's conditionProofsOf is in the tree (see CP_LANDED)
    describe.runIf(CP_LANDED)("RC1-proof: each asked condition is confirmed only by its declared path and the customer's value", () => {
      const ARK_WRONG_INDUSTRY = { account: { location: { any: { include: ["Egypt"] } }, industry: { any: { include: ["Software Development"] } }, employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 };
      const arkAnswers = { [ARK]: () => tregResult(arkPage([57, 64, 120, 88, 150]), 0.001) };
      it("E-W1 industry at an undeclared path → ONE send-back naming the declared path and the sent one; the second proposal on the declared path → plan_ready, no unconfirmed_ar", async () => {
        const w = await oldPath({ id: "msn_sn2_ew1", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_WRONG_INDUSTRY, 0), ...sampleAndPropose(ARK, ARK_EXACT, 1)], answers: arkAnswers });
        const proposals = resultsOf(w, "propose_plan");
        expect(proposals.map((r) => r.ok)).toEqual([false, true]);
        const issue = String(proposals[0].issues[0]);
        expect(issue).toContain("account.industries.any.include.content");
        expect(issue).toContain("account.industry.any.include");
        expect(w.mission.status).toBe("plan_ready");
        expect("unconfirmed_ar" in (w.mission.plan as any)).toBe(false);
      });
      it("E-W2 (= M1) already on the declared paths with the customer's values → no send-back, no unconfirmed_ar", async () => {
        const w = await oldPath({ id: "msn_sn2_ew2", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0)], answers: arkAnswers });
        expect(resultsOf(w, "propose_plan").map((r) => r.ok)).toEqual([true]);
        expect("unconfirmed_ar" in (w.mission.plan as any)).toBe(false);
      });
      it("E-W4 the planner re-proposes the same plan after the send-back → plan kept; size proven; the industry line on the face; neutral headline", async () => {
        const [, , propose] = sampleAndPropose(ARK, ARK_WRONG_INDUSTRY, 0);
        const w = await oldPath({ id: "msn_sn2_ew4", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_WRONG_INDUSTRY, 0), propose], answers: arkAnswers, auditModel: EMPTY_AUDIT });
        expect(w.mission.status).toBe("plan_ready");
        const plan = w.mission.plan as any;
        expect(plan.unconfirmed_ar).toEqual([KIND_LINE("industry")]);
        expect(plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
        expect(plan.notes_ar ?? []).not.toContain(HONEST);
      });
      it("E-F1 shared path judged per kind: the customer asked Alexandria in Egypt, the recipe sends only «Egypt» → the city line only", async () => {
        const conditions = [...SAID_SIZE, { key: "headquarters_cities", names: ["headquarters_cities"], values: ["Alexandria"] }];
        const w = await oldPath({ id: "msn_sn2_ef1", words: true, pinConditions: true, conditions, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_EXACT, 0)], answers: arkAnswers, auditModel: EMPTY_AUDIT });
        expect(w.mission.status).toBe("plan_ready");
        expect((w.mission.plan as any).unconfirmed_ar).toEqual([KIND_LINE("city")]);
      });
      it("E-F3 (A4) send-back, then a silent end → the kept plan is stored, its open condition on the face", async () => {
        const w = await oldPath({ id: "msn_sn2_ef3", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: ARK } }, ...sampleAndPropose(ARK, ARK_WRONG_INDUSTRY, 0)], answers: arkAnswers, auditModel: EMPTY_AUDIT });
        expect(w.mission.status).toBe("plan_ready");
        expect((w.mission.plan as any).stages[0].endpoint_id).toBe(ARK);
        expect((w.mission.plan as any).unconfirmed_ar).toEqual([KIND_LINE("industry")]);
        expect(w.events.some((e: any) => e.type === "planning_failed")).toBe(false);
      });
    });
  });
});
