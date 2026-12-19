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

/** DT-20261205-size-one-pr (CTO, surviving mutants): a plan handed STRAIGHT to the publication step (the earlier layers bypassed); null = the real module. */
const inject = vi.hoisted(() => ({ planner: null as null | ((...a: unknown[]) => unknown), recovery: null as null | ((real: (...a: unknown[]) => Promise<unknown>, ...a: unknown[]) => unknown) }));
vi.mock("../agent/src/llmPlanner/run", async (orig) => { const m = await orig<Record<string, unknown>>(); const real = m.runLlmPlanning as (...a: unknown[]) => unknown; return { ...m, runLlmPlanning: (...a: unknown[]) => (inject.planner ? inject.planner(...a) : real(...a)) }; });
vi.mock("../agent/src/tools", async (orig) => { const m = await orig<Record<string, unknown>>(); const real = m.recoverCompanyPeoplePlan as (...a: unknown[]) => Promise<unknown>; return { ...m, recoverCompanyPeoplePlan: (...a: unknown[]) => (inject.recovery ? inject.recovery(real, ...a) : real(...a)) }; });
afterEach(() => { inject.planner = null; inject.recovery = null; });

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
import { buildTools, companyOnlyIntentOf, newRunState, type ToolContext } from "../agent/src/tools";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { answerForCustomer } from "../src/lib/agentMission/customerActions";
import { PR5_COPY, SOURCES_FAILED_AR, EMPTY_SOURCE_AR } from "../src/lib/agentMission/refusal";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { LLM_PLANNER_SETTING_KEY } from "../src/lib/agentMission/llmPlannerFlag";
import { seedCountConfirmation } from "./helpers/countSeed";
import { COUNT_TERMINAL_COMPANY_AR, requestDigestOf, type CountProof } from "../src/lib/agentMission/countEvidence";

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
  /** DT-20261205-size-one-pr: the count the customer confirmed before this world starts (default: 25, the count of EXACT; null: none, the count gate's own subject) */
  countProof?: CountProof | null;
  /** Gate 2 r2 P0-2: the seeded confirmation as stored before the proof's scope existed (scope unknown) */
  unscopedProof?: boolean;
  /** DT-20261205-size-one-pr: the catalog's company-search endpoints carry no noun (no evidence path) */
  noNoun?: boolean;
  /** NP-12 (HoCR G1 P2-3, MU-E): the customer notices the runner sends (default: dropped) */
  notify?: (n: unknown) => Promise<void>;
}
const withoutCompanyNoun = (c: ReturnType<typeof loadTregCatalog>) => { for (const e of c.endpoints) if (e.capability === "companies.search") delete (e as { item_noun_ar?: unknown }).item_noun_ar; return c; };
async function oldPath(w: OldPathWorld) {
  const store = w.store ?? createMemoryStore();
  const id = w.id ?? "msn_old_path";
  const existing = store.missions.get(id);
  const m = existing ? { ...existing, status: "planning", ...(w.answer !== undefined ? { answer_text: w.answer } : {}) } : newMission({ id, user_id: USER_ID, status: "planning", request_text: w.request ?? EXACT, ...(w.answer ? { answer_text: w.answer } : {}) });
  store.missions.set(id, m as never);
  if (!existing && w.countProof !== null) await seedCountConfirmation(store, id, w.request ?? EXACT, w.countProof ?? { companies: 25 }, { unscoped: w.unscopedProof === true });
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
    store, client: money.client, catalog: w.noNoun ? withoutCompanyNoun(loadTregCatalog()) : loadTregCatalog(), driver: createFakeDriver(w.steps, w.nudge ? { nudgeScript: w.nudge } : {}), recorder: rec.recorder, commit: rec.commit, call: call as never,
    web: web as never, webAvailable: { firecrawl: false, contextdev: true }, plannerModel: model as never,
    models: { planning: "fake", execution: "fake" }, resolveAccess: async () => NOT_ADMIN, notify: w.notify ?? (async () => undefined),
    log: (line: string) => { logs.push(line); },
    ...(w.words ? { readMissionWords: async () => ({ current: [w.request ?? EXACT], earlier: [] }) } : {}),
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
      request: "عايز ٥ شركات برمجيات في مصر ومن كل شركة ٢ مدير", countProof: { companies: 5, per_company: 2 },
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

  for (const [count, params] of [["icypeas.companies.search.count", { query: { industry: { include: ["software"] } } }], ["limadata.companies.count", { query: "software" }], ["dropleads.companies.search.count", { filters: { industry: ["software"] } }]] as const) {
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
  const ARK_BASE = { account: { location: { include: ["Egypt"] }, industry: { include: ["software development"] } }, page: 0, size: 1 };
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

  it("Gate 2 r2 P0-3: proposal 1 (25 companies) gets the size send-back and is kept; proposal 2 (4 of the proven 25, no reason) → count_unconfirmed wins: needs_input, no card, 0 reserve (the kept 25 is never restored)", async () => {
    const shortNoReason = sampleAndPropose(ARK, ARK_EXACT, 1).map((step) => step.tool !== "propose_plan" ? step : { ...step, args: (r: Parameters<typeof callIds>[0]) => { const a = (step.args as (x: typeof r) => any)(r); return { ...a, stages: a.stages.map((st: any) => ({ ...st, expected_rows: 4 })) }; } });
    const w = await oldPath({ id: "msn_count_stop", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [describeArk, ...sampleAndPropose(ARK, ARK_BASE, 0), ...shortNoReason], answers: { [ARK]: inRange } });
    expect(sizeLogs(w.logs)).toEqual([expect.stringMatching(/^size_enforce_reject msn_count_stop recipes=1$/)]);
    expect(JSON.stringify(issuesOf(w))).toContain("count_unconfirmed");
    expect(w.logs.some((l) => l.startsWith("size_enforce_fallback"))).toBe(false);
    expect(w.logs.some((l) => /^count_unproven msn_count_stop count_stop$/.test(l))).toBe(true);
    // no nudge re-runs the model after the count stop
    expect(w.runs).toHaveBeenCalledTimes(1);
    expect(w.mission.status).toBe("needs_input");
    expect(w.mission.plan ?? null).toBeNull();
    expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
    expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
  });
  const issuesOf = (w: { deps: { driver: unknown } }) => ((w.deps.driver as { results: Array<{ tool: string; result: Record<string, unknown> }> }).results.filter((x) => x.tool === "propose_plan").map((x) => x.result));
  const closed = (plan: any) => {
    expect(plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(plan.assumptions_ar ?? []).not.toContain(MODEL_LINE);
    expect(plan.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
  };
  const SIZE_AUDIT = async () => ({ input: { conditions: [{ quote: QUOTE, column: "employees", kind: "between", min: 51, max: 200 }], claim_lines: [1] }, costUsd: 0.001 });

  it("S2 counter + G2 pin: tomba (NOT marked: its query mode overrides filters) with query + an exact-looking filters.size → accepted at once (no send-back); the card fails closed with the honest line", async () => {
    const tombaBoth = { query: "software companies in Egypt", filters: { industry: { include: ["software development"] }, location_country: { include: ["EG"] }, size: { include: ["51-250"] } }, page: 1 };
    const w = await oldPath({ id: "msn_s2", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: TOMBA } }, ...sampleAndPropose(TOMBA, tombaBoth, 0, undefined, [...cols, ...columnsOf(["linkedin", "الرابط"])])], answers: { [TOMBA]: () => tregResult(companiesPage("Wide"), 0.000178) } });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([true]);
    expect(sizeLogs(w.logs)).toEqual([]);
    expect(w.mission.status).toBe("plan_ready");
    closed(w.mission.plan);
    expect((w.mission.plan as any).notes_ar).toContain(HONEST);
  });

  it("S3 counter: 51–200 on quickenrich (its real buckets have no exact union) → accepted at once + the honest line", async () => {
    const w = await oldPath({ id: "msn_s3", words: true, pinConditions: true, conditions: SAID_SIZE, steps: [{ tool: "describe_endpoint", args: { id: QUICK } }, ...sampleAndPropose(QUICK, { industry: { include: ["Software Development"] }, country_code: { include: ["EG"] } }, 0)], answers: { [QUICK]: inRange } });
    expect(issuesOf(w).map((r) => r.ok)).toEqual([true]);
    expect(sizeLogs(w.logs)).toEqual([]);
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

describe("DT-20261205-size-one-pr (D-0468 1): every company send and every card of the old path needs a proven count", () => {
  const WORDS_25 = "عايز خمسة وعشرين شركة برمجيات في مصر";
  it("A10: planner skipped, no proof → the company search is refused before any send; the open count question; no card, nothing held", async () => {
    const w = await oldPath({ request: WORDS_25, countProof: null, plannerOff: true, conditions: null, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.sent).toEqual([]);
    expect(w.mission.status).toBe("needs_input");
    expect(w.mission.question_ar).toBe("عايز كام شركة؟ اكتب العدد بالأرقام.");
    expect(w.mission.plan ?? null).toBeNull();
    expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
    expect(w.store.calls.filter((c) => c.mission_id === w.mission.id).map((c) => c.refused_reason)).toContain("count_unproven");
  });
  it("A10c: planner skipped, a stored confirmation of 25 → the legacy path sends", async () => {
    const w = await oldPath({ request: WORDS_25, countProof: { companies: 25 }, plannerOff: true, conditions: null, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.sent).toEqual([TOMBA]);
  });
  it("pin: no catalog noun + planner skipped + a resumable recovery choice, no proof → 0 sends, no card (the count question instead)", async () => {
    const first = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    const deliver = choice.options.find((o: { kind: string }) => o.kind === "deliver");
    expect(deliver).toBeDefined();
    // the proof is gone (a changed request, a lost state): only the recovery choice is left
    await first.store.putFile(first.mission.id, "state/llm_planner.json", "{}", "application/json");
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: deliver.label, noNoun: true, plannerOff: true, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Again"), 0.000178) } });
    expect(after.sent).toEqual([]);
    expect(after.mission.status).toBe("needs_input");
    expect(after.mission.plan ?? null).toBeNull();
    expect(after.updates.some((u) => u.status === "plan_ready")).toBe(false);
    expect(after.mission.question_ar).toMatch(/شركة/);
  });
  describe("D-0468 fix 1 (P0-2): the legacy entry needs the whole pair before the first send when the request wants people per company", () => {
    const PEOPLE_25x3 = "عايز ٢٥ شركة برمجيات في مصر و٣ مديرين من كل شركة";
    it("counter: «25 software companies and 3 managers each», only the company proof stored (no scope), planner off → 0 transport calls; the count question; no card, nothing held", async () => {
      const w = await oldPath({ request: PEOPLE_25x3, countProof: { companies: 25 }, unscopedProof: true, plannerOff: true, conditions: null, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
      // the transport itself: never called; the company search the model tried is recorded as refused for the count, before any send
      expect(w.call).not.toHaveBeenCalled();
      expect(w.sent).toEqual([]);
      expect(w.store.calls.filter((c) => c.mission_id === w.mission.id).map((c) => c.refused_reason)).toEqual(["count_unproven"]);
      expect(w.mission.status).toBe("needs_input");
      expect(w.mission.question_ar).toMatch(/شركة|شركات/);
      expect(w.mission.plan ?? null).toBeNull();
      expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
      expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
      expect(w.logs.some((l) => /^count_unproven \S+ refused_send_no_proof$/.test(l))).toBe(true);
    });
    it("must-pass: the same people request with the whole pair (25 × 3) confirmed → the legacy path sends", async () => {
      const w = await oldPath({ request: PEOPLE_25x3, countProof: { companies: 25, per_company: 3 }, plannerOff: true, conditions: null, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
      expect(w.sent).toEqual([TOMBA]);
      expect(w.store.calls.some((c) => c.refused_reason === "count_unproven")).toBe(false);
    });
    it.each([
      ["English, 25 companies and 3 managers per company", "I want 25 software companies in Egypt and 3 managers per company"],
      ["Arabic, companies with their decision makers", "عايز شركات برمجيات في مصر ومعاهم صناع القرار"],
    ])("Gate 2 r2 P0-2 counter (%s): a company-only proof with no stored scope, planner off → 0 transport; the count question; no card, nothing held", async (_n, request) => {
      const w = await oldPath({ request, countProof: { companies: 25 }, unscopedProof: true, plannerOff: true, conditions: null, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
      expect(w.call).not.toHaveBeenCalled();
      expect(w.sent).toEqual([]);
      expect(w.store.calls.filter((c) => c.mission_id === w.mission.id).map((c) => c.refused_reason)).toEqual(["count_unproven"]);
      expect(w.mission.status).toBe("needs_input");
      expect(w.mission.question_ar).toMatch(/شركة|شركات/);
      expect(w.mission.plan ?? null).toBeNull();
      expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
    });
    it("must-pass: a companies-only request with a proof of 25 sends as today", async () => {
      const w = await oldPath({ request: WORDS_25, countProof: { companies: 25 }, plannerOff: true, conditions: null, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
      expect(w.sent).toEqual([TOMBA]);
      expect(w.store.calls.some((c) => c.refused_reason === "count_unproven")).toBe(false);
    });
  });
  describe("D-0468 fix 1 (P0-3): the model's propose_plan below the proof with no reason → the count question before any re-pricing", () => {
    const COLS = columnsOf(["name", "اسم الشركة"], ["website", "الموقع"], ["industry", "القطاع والنشاط"], ["country", "الدولة"]);
    const proposeShort = (rows: number, reason: Record<string, unknown>) => [
      tombaCall(FULL_FILTERS),
      { tool: "run_code", args: (r: Parameters<typeof callIds>[0]) => ({ code: `const p = inputs.${callIds(r)[0]}; return p.data.companies.map((c, i) => ({ id: c.linkedin_url || String(i), name: c.name, website: c.website_url, industry: c.industry, country: c.country }));`, files: [callIds(r)[0]] }) },
      { tool: "propose_plan", args: (r: Parameters<typeof callIds>[0]) => ({ summary_ar: "قائمة بشركات برمجيات في مصر.", stages: [{ key: "companies", title_ar: "شركات البرمجيات في مصر", endpoint_id: TOMBA, expected_rows: rows, parent_key: null, deliver: true, columns: COLS, measured_by: [callIds(r)[0]], yield_from: lastOutputId(r), ...reason }] }) },
    ];
    it.each([["omitted", {}], ["null", { target_reason_ar: null }], ["empty", { target_reason_ar: "" }]])("4 of the proven 25, reason %s → the count question; no card, nothing held, never priced at 25", async (_n, reason) => {
      const w = await oldPath({ request: WORDS_25, countProof: { companies: 25 }, plannerOff: true, conditions: null, steps: proposeShort(4, reason), answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
      expect(w.mission.status).toBe("needs_input");
      expect(w.mission.question_ar).toMatch(/٢٥/);
      expect(w.mission.plan ?? null).toBeNull();
      expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
      expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
    });
  });
  it("G6 / M14: the planner's count question past the cap → the honest end (0 points): no hand-over, no legacy run, no send", async () => {
    const store = createMemoryStore();
    const id = "msn_size_one_cap";
    const unconfirmed = { kind: "company", question_ar: "عايز كام شركة؟ اكتب العدد بالأرقام.", options_ar: [], values: [], open: true, over_limit: false, person: null, request_digest: requestDigestOf(EXACT) };
    await store.putFile(id, "state/llm_planner.json", JSON.stringify({ asked: [{ question_ar: unconfirmed.question_ar, answer: "مش عارف", count: unconfirmed }, { question_ar: unconfirmed.question_ar, answer: "برضه مش عارف", count: unconfirmed }] }), "application/json");
    const notices: unknown[] = [];
    const w = await oldPath({ store, id, countProof: null, notify: async (n) => { notices.push(n); }, steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    expect(w.mission.status).toBe("unserved");
    expect(w.mission.summary_ar).toBe(COUNT_TERMINAL_COMPANY_AR);
    expect(w.runs).not.toHaveBeenCalled();
    expect(w.sent).toEqual([]);
    // NP-12 (HoCR G1 P2-3, MU-E): the one notice of this end names its cause, so the e-mail says the count was not confirmed (never «خارج مصادرنا»), 0 charged
    expect(notices).toEqual([expect.objectContaining({ missionId: id, jobId: null, kind: "unserved", facts: { delivered: 0, planned: 0, chargedPoints: 0, releasedPoints: 0, hasJob: false, cause: "count_unconfirmed" } })]);
  });
  /** The recovery world's real card (a company list root priced at the proven 25), for the pins that hand a changed card straight to publication. */
  async function recoveryCard() {
    const first = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    const deliver = choice.options.find((o: { kind: string }) => o.kind === "deliver");
    return { first, deliver };
  }
  const companyRootOf = <S extends { parent_key: string | null; endpoint_id: string; planned_rows: number }>(plan: { stages: S[] }): S => plan.stages.find((s) => !s.parent_key && s.endpoint_id === TOMBA)!;
  it("M38 pin: the recovery hands publication a card of 40 companies over the proven 25 (its own plan check bypassed) → the count question; no card, nothing held, 0 sends", async () => {
    const { first, deliver } = await recoveryCard();
    inject.recovery = async (real, ...a) => {
      const out = await real(...a) as { kind: string };
      const ctx = a[0] as { state: { proposedPlan?: { stages: Array<{ parent_key: string | null; endpoint_id: string; planned_rows: number }> } } };
      if (ctx.state.proposedPlan) companyRootOf(ctx.state.proposedPlan).planned_rows = 40;
      return out;
    };
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: deliver.label, steps: [], answers: {} });
    expect(after.sent).toEqual([]);
    expect(after.mission.status).toBe("needs_input");
    expect(after.mission.plan ?? null).toBeNull();
    expect(after.updates.some((u) => u.status === "plan_ready")).toBe(false);
    expect(Number(after.mission.reserved_points ?? 0)).toBe(0);
    expect(after.mission.question_ar).toMatch(/شركة|شركات/);
  });
  describe("M45 pins: the planner's card handed straight to publication (the planner's own checks bypassed)", () => {
    async function plannerCard(rows: number, compiled: boolean, reason?: string) {
      const { first, deliver } = await recoveryCard();
      const published = await oldPath({ store: first.store, id: first.mission.id, answer: deliver.label, steps: [], answers: {} });
      const card = JSON.parse(JSON.stringify(published.mission.plan)) as { stages: Array<{ key: string; parent_key: string | null; endpoint_id: string; planned_rows: number }>; compiled?: unknown; quantity?: unknown };
      companyRootOf(card).planned_rows = rows;
      if (compiled) card.compiled = { by: "compiler" }; else delete card.compiled;
      // D-0468 r4b: the plan check's record of the model's own source-shortage reason (asked = the proven 25, planned = the card's rows)
      if (reason !== undefined) card.quantity = { requested: 25, stage_key: companyRootOf(card).key, target: rows, reason_ar: reason, source: "request" }; else delete card.quantity;
      let called = 0;
      inject.planner = async () => { called++; return { kind: "plan", plan: card, costUsd: 0, understanding: null }; };
      const w = await oldPath({ store: createMemoryStore(), id: "msn_planner_card", steps: [], answers: {} });
      expect(called).toBe(1);
      return w;
    }
    it("a compiled card of 40 companies over the proven 25 (never more than proven) → the count question; no card, nothing held, 0 sends", async () => {
      const w = await plannerCard(40, true);
      expect(w.sent).toEqual([]);
      expect(w.mission.status).toBe("needs_input");
      expect(w.mission.plan ?? null).toBeNull();
      expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
      expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
    });
    it("D-0468 r4a: a card NOT marked by our compiler with 20 of the proven 25 → refused (fewer only on the planner's own measured card)", async () => {
      const w = await plannerCard(20, false);
      expect(w.mission.status).toBe("needs_input");
      expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
    });
    it("D-0468 r4b: the model's own card of 20 of the proven 25 WITH its source-shortage reason → published", async () => {
      const w = await plannerCard(20, false, "الشركات المطابقة قليلة في المصدر");
      expect(w.mission.status).toBe("plan_ready");
    });
    it("r4b counter 1: below the proof with an EMPTY reason → refused → the count question; no card, nothing held", async () => {
      const w = await plannerCard(20, false, "  ");
      expect(w.mission.status).toBe("needs_input");
      expect(w.mission.plan ?? null).toBeNull();
      expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
      expect(Number(w.mission.reserved_points ?? 0)).toBe(0);
    });
    it("r4b counter 2: ABOVE the proof, even with a reason → refused", async () => {
      const w = await plannerCard(40, false, "الشركات المطابقة قليلة في المصدر");
      expect(w.mission.status).toBe("needs_input");
      expect(w.updates.some((u) => u.status === "plan_ready")).toBe(false);
    });
    it("control: the same card at the proven 25 is published", async () => {
      const w = await plannerCard(25, false);
      expect(w.mission.status).toBe("plan_ready");
    });
  });
  it("the recovery card with a matching proof is still published (control)", async () => {
    const first = await oldPath({ steps: [tombaCall(FULL_FILTERS)], answers: { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) } });
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH))!);
    const deliver = choice.options.find((o: { kind: string }) => o.kind === "deliver");
    const after = await oldPath({ store: first.store, id: first.mission.id, answer: deliver.label, steps: [], answers: {} });
    expect(after.mission.status).toBe("plan_ready");
    expect(after.sent).toEqual([]);
  });
});

/* ───────────── DT-20261212-r6-oldpath (D-0537): companies-only recovery carries the validator's locked preview ───────────── */
import { createElement as r6El } from "react";
import { renderToStaticMarkup as r6Render } from "react-dom/server";
import { AgentMissionCardBody as R6Card } from "../src/components/mission/AgentMissionCard";
import { approveForCustomer as r6Approve, editPlanForCustomer as r6Edit, loadCustomerMission as r6Load, smallerVersionForCustomer as r6Smaller } from "../src/lib/agentMission/customerActions";
import { publicPlanOf as r6Public } from "../src/lib/agentMission/overLimit";
import { createMemoryDb as r6Db } from "./helpers/memoryDb";
import { replayClient as r6Replay } from "./helpers/agentReplay";
import type { PricedPlan } from "../src/lib/agentMission/plan";

describe("DT-20261212-r6-oldpath P0-1 rest: companies-only recovery keeps the locked over-limit preview", () => {
  const R6_REQ = "عايز ٢٠٠ شركة برمجيات في مصر ومن كل شركة اتنين من المديرين";
  const R6_PART = { what_ar: "اتنين من المديرين لكل شركة", reason_ar: "لا يتوفر لدينا مصدر يعطيه الآن" };
  const r6Understanding = understandingOf([{ ...companiesStep, count: { total: 200, all: false } }]);
  const r6Steps = [tombaCall(FULL_FILTERS)];
  const withDisclosure = (on: boolean) => { inject.recovery = (real, ctx, ...rest) => { if (on) (ctx as ToolContext).disclosedUnavailable = [R6_PART]; return real(ctx, ...rest); }; };
  async function companiesOnly(id: string, cap: string, disclose: boolean, r6Answers: OldPathWorld["answers"]) {
    vi.stubEnv("JOB_MAX_POINTS_CAP", cap);
    const first = await oldPath({ id, request: R6_REQ, understanding: r6Understanding, countProof: { companies: 200, per_company: 2 }, steps: r6Steps, answers: r6Answers });
    const choice = JSON.parse((await first.store.getFile(first.mission.id, RECOVERY_CHOICE_PATH)) ?? "null");
    withDisclosure(disclose);
    const after = await oldPath({ store: first.store, id, answer: choice?.options?.[0]?.label ?? null, steps: [], answers: {} });
    return { first, choice, after };
  }

  const pricey = { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.02) };
  const cheap = { [TOMBA]: () => tregResult(companiesPage("Towebia"), 0.000178) };
  async function readyWorld(r: Awaited<ReturnType<typeof companiesOnly>>) {
    const plan = r.after.mission.plan!;
    const db = r6Db();
    db.seed("missions", [{ ...r.after.mission, plan_public: r6Public(plan as never), updated_at: r.after.mission.created_at }]);
    const { client } = r6Replay(db, r.after.money);
    const owner = { id: r.after.mission.id, userId: USER_ID };
    const approve = (approvalVersion: unknown) => r6Approve(client, { ...owner, isGuest: false, emailVerified: true, approvalVersion });
    const holds = () => r.after.money.ledger.filter((row) => row.type === "reserve").map((row) => -row.delta);
    return { plan, client, owner, approve, holds, money: r.after.money };
  }

  it("must-pass: 200 companies + 2 managers each, managers disclosed unavailable, cap 600 → the selected call's locked possible-only preview; direct approval locked with 0 quote/hold; the smaller offer approves within the cap", async () => {
    const r = await companiesOnly("msn_r6_co_offer", "600", true, pricey);
    const picked = r.choice.options[0];
    expect(r.after.mission.status).toBe("plan_ready");
    expect(r.after.sent).toEqual([]);
    const plan = r.after.mission.plan as PricedPlan;
    expect(plan.hold_cap_preview).toBe(true);
    expect(plan.price.reservePoints).toBeGreaterThan(600);
    expect(plan.stages).toHaveLength(1);
    expect(plan.unserved_steps).toEqual([{ ...R6_PART, unavailable: true }]);
    expect(plan.stages[0].recovery_conditions?.call_id).toBe(picked.callId);
    expect(plan.stages[0].measured_by).toEqual([picked.callId]);
    expect(plan.assumptions_ar).toContain(picked.noteAr);
    const w = await readyWorld(r);
    const preview = await r6Load(w.client, w.owner);
    if (!preview.ok || !preview.view.affordability?.offer) throw new Error("expected a capped offer for the locked preview");
    const offer = preview.view.affordability.offer;
    expect(offer.reservePoints).toBeLessThanOrEqual(600);
    expect(r6Render(r6El(R6Card, { view: preview.view, isGuest: false, authoritative: true }))).not.toContain('data-testid="agent-approve"');
    expect(await w.approve(preview.view.approvalVersion)).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(w.money.quotes.size).toBe(0);
    expect(w.money.jobs.size).toBe(0);
    expect(w.holds()).toEqual([]);
    expect(await r6Smaller(w.client, { ...w.owner, approvalVersion: preview.view.approvalVersion, offer })).toMatchObject({ ok: true, status: "plan_ready" });
    const ready = await r6Load(w.client, w.owner);
    if (!ready.ok) throw new Error(ready.error);
    expect(ready.view.affordability).toMatchObject({ mode: "ready", reservePoints: offer.reservePoints });
    expect(await w.approve(ready.view.approvalVersion)).toMatchObject({ ok: true, reservePoints: offer.reservePoints });
    expect(w.money.quotes.size).toBe(1);
    expect(w.holds()).toEqual([offer.reservePoints]);
  });

  it("must-pass: the same locked preview, edited by the customer to a count within the cap → offered at the edited possible-only count (still locked: 0 quote/hold), then approves at that price (one quote, one hold)", async () => {
    const r = await companiesOnly("msn_r6_co_edit", "600", true, pricey);
    const w = await readyWorld(r);
    const plan = w.plan as PricedPlan;
    const count = Math.max(1, Math.floor(400 / (plan.price.reservePoints / plan.price.deliveredRows)));
    expect(count).toBeLessThan(plan.price.deliveredRows);
    expect(await r6Edit(w.client, { ...w.owner, edits: { count } })).toMatchObject({ ok: true, status: "plan_ready" });
    const edited = await r6Load(w.client, w.owner);
    if (!edited.ok || !edited.view.affordability?.offer) throw new Error("expected the edited count as the offer");
    const offer = edited.view.affordability.offer;
    expect(offer).toMatchObject({ kind: "count", count });
    expect(offer.reservePoints).toBeLessThanOrEqual(600);
    expect(await w.approve(edited.view.approvalVersion)).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(w.money.quotes.size).toBe(0);
    expect(w.holds()).toEqual([]);
    expect(await r6Smaller(w.client, { ...w.owner, approvalVersion: edited.view.approvalVersion, offer })).toMatchObject({ ok: true, status: "plan_ready" });
    const ready = await r6Load(w.client, w.owner);
    if (!ready.ok) throw new Error(ready.error);
    expect(ready.view.affordability).toMatchObject({ mode: "ready", reservePoints: offer.reservePoints });
    expect(await w.approve(ready.view.approvalVersion)).toMatchObject({ ok: true, reservePoints: offer.reservePoints });
    expect(w.money.quotes.size).toBe(1);
    expect(w.holds()).toEqual([offer.reservePoints]);
  });

  it("counter: under the cap the companies-only card is unchanged vs main (no disclosure: the same price, no preview, the selected call's note and conditions)", async () => {
    const r = await companiesOnly("msn_r6_co_under", "", false, cheap);
    expect(r.after.mission.status).toBe("plan_ready");
    const plan = r.after.mission.plan as PricedPlan;
    expect(plan.hold_cap_preview).toBeUndefined();
    expect(plan.price.reservePoints).toBe(317); // DT-20261212-catalog-cost-drift PR-2 (D-0555): a pre-correction tomba sample ($0.000178) is priced at the real page, $0.0089 (105 before)
    expect(plan.stages[0].recovery_conditions?.call_id).toBe(r.choice.options[0].callId);
    expect(plan.assumptions_ar).toContain(r.choice.options[0].noteAr);
    const withPart = await companiesOnly("msn_r6_co_under_part", "", true, cheap);
    const p2 = withPart.after.mission.plan as PricedPlan;
    expect(p2.hold_cap_preview).toBeUndefined();
    expect(p2.price.reservePoints).toBe(317);
    expect(p2.unserved_steps).toEqual([{ ...R6_PART, unavailable: true }]);
  });

});
