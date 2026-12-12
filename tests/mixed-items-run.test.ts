import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { CAPABILITY_SCOPE_OPTIONS_AR, runPlanning } from "../agent/src/runMission";
import { updateRunState } from "../agent/src/runState";
import { PLAIN_PEOPLE_FALLBACK_OPTIONS_AR } from "../agent/src/companyPeopleRecovery";
import type { ModelDriver, RunInput } from "../agent/src/driver";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import type { UnderstoodStep } from "../agent/src/llmPlanner/planner";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../src/lib/agentMission/childSources";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { capabilitiesOf } from "../agent/src/llmPlanner/catalogView";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { seedCountConfirmation } from "./helpers/countSeed";

/**
 * DT-20261205-mixed-items, THE WHOLE PLANNING RUN. The live failure (a synthetic copy here): «عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي»: the count question was right, and after the customer's confirmation the plan was companies
 * only («طلب الأخبار … غير مشمول»). The planning model is a fake that returns a fixed understanding; the driver records what the planner is told and ends; no provider is called. Synthetic requests and rows only.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

const catalog = loadTregCatalog();
const COMPANIES_CAP = "companies.search";
const NEWS_CAP = "web.search.news";
const PEOPLE_CAP = [...PEOPLE_OF_COMPANY_CAPABILITIES].sort().find((c) => capabilitiesOf(catalog, NOT_ADMIN, c.split(".")[0]).has(c))!;
const WORDS = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";
const NO_WEB = { ...catalog, endpoints: catalog.endpoints.filter((e) => !/^(web\.search|google\.serp\.news|google\.serp\.organic|bing\.serp\.organic|web\.search\.news)$/.test(e.capability ?? "")) } as typeof catalog;

const step = (key: string, platform: string, capability: string, total: number | null, parent: string | null = null, over: Partial<UnderstoodStep> = {}): UnderstoodStep => ({
  key, title_ar: key, platform, capability, parent, deliver: true, count: { total, per_parent: null, all: false }, search_terms: ["برمجيات"], source: null, topic: null, period: null, ...over,
});
const companies = (n: number) => step("companies", "companies", COMPANIES_CAP, n);
const news = (n: number) => step("news", "web", NEWS_CAP, n);
const people = step("pp", PEOPLE_CAP.split(".")[0], PEOPLE_CAP, 30, "companies", { count: { total: 30, per_parent: 3, all: false } });
const understood = (steps: UnderstoodStep[], companiesCount: number, peopleAsked = false) => ({
  decision: "plan", understanding_ar: "طلب.", accepts_available: false, missing: [], steps,
  company_count: { value: companiesCount, quote: `${companiesCount} شركة`, size_text: "" },
  people_of_companies: { asked: peopleAsked, title_ar: peopleAsked ? "المديرين" : "", per_company: peopleAsked ? 3 : null, per_company_text: "", companies_text: "", contact_kinds: [] },
});

async function run(o: { words?: string; answer?: string | null; steps: UnderstoodStep[]; companiesCount?: number; proof?: { companies: number; per_company?: number }; cat?: typeof catalog; peopleAsked?: boolean; recoveryAsked?: boolean; capabilityScope?: "asked" | "accepted"; id?: string }) {
  const store = createMemoryStore();
  store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const words = o.words ?? WORDS;
  const m = newMission({ id: o.id ?? "msn_mixed", user_id: USER_ID, status: "planning", request_text: words, ...(o.answer === undefined ? { answer_text: "٢٥ شركة" } : o.answer === null ? {} : { answer_text: o.answer }) });
  store.missions.set(m.id, m);
  await seedCountConfirmation(store, m.id, m.request_text, o.proof ?? { companies: o.companiesCount ?? 25, ...(o.peopleAsked ? { per_company: 3 } : {}) });
  if (o.recoveryAsked || o.capabilityScope) await updateRunState(store, m.id, (s) => ({ ...s, ...(o.recoveryAsked ? { peopleRecoveryAsked: true } : {}), ...(o.capabilityScope ? { capabilityScope: o.capabilityScope } : {}) }));
  const seen: RunInput[] = [];
  const driver: ModelDriver = { run: async (input) => { seen.push(input); return { llmCostUsd: 0, turns: 1, stop: "end" }; } };
  const logs: string[] = [];
  const call = vi.fn(async () => { throw new Error("no provider call in this test"); });
  await runPlanning({
    store, client: money.client, catalog: o.cat ?? catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never,
    plannerModel: (async ({ tool }: { tool: { name: string } }) => (tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(understood(o.steps, o.companiesCount ?? 25, o.peopleAsked))), costUsd: 0.001 } : null)) as never,
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: (l: string) => logs.push(l),
  } as never, m);
  const mission = store.missions.get(m.id)!;
  const events = store.events.filter((e) => e.mission_id === m.id);
  const discovery = events.find((e) => e.counts && (e.counts as Record<string, number>).capability_discovery === 1);
  return { store, money, seen, logs, call, mission, events, discovery, prompt: seen.map((s) => s.userPrompt).join("\n=====\n"), stageLine: logs.find((l) => l.startsWith("capability_discovery ")) ?? "" };
}
const noMoney = (r: { money: ReturnType<typeof fakeMoneyClient> }) => expect(r.money.calls.map((c) => c.name)).toEqual([]);

describe("must-pass: the count confirmation confirms ONLY the companies; the news is planned beside them", () => {
  it("«٢٥ شركة و٥٠ خبر» after the confirmation: the planner is told to plan BOTH stages (companies 25, news 50) and is never told «companies only»", async () => {
    const r = await run({ steps: [companies(25), news(50)] });
    expect(r.seen.length).toBeGreaterThan(0);
    expect(r.stageLine).toMatch(/status=supported companies:\S+\|web_results:\S+/);
    expect(r.prompt).toContain("stage companies (companies.discover");
    expect(r.prompt).toContain("stage web_results (web.search");
    expect(r.prompt).not.toContain("companies only");
    expect(r.prompt).not.toContain("companies-only");
    expect(r.prompt).not.toContain("without the people stage"); // a count answer is no «without the people» choice either
    expect(r.discovery?.counts).toMatchObject({ stages: 2 });
    noMoney(r);
    expect(r.call).not.toHaveBeenCalled();
  });
  it("the news item written FIRST gives the same two stages", async () => {
    const r = await run({ steps: [news(50), companies(25)] });
    expect(r.stageLine).toMatch(/status=supported web_results:\S+\|companies:\S+/);
    expect(r.prompt).not.toContain("companies only");
  });
  it("must-pass «١٠ شركات + ٢٠٠ تقييم»: two stages in one planning (companies, places, their reviews), never «companies only»", async () => {
    const r = await run({ words: "عايز ١٠ شركات مقاولات في مصر و٢٠٠ تقييم", answer: "١٠ شركات", steps: [companies(10), step("reviews", "google", "google.maps.reviews", 200)], companiesCount: 10 });
    expect(r.stageLine).toMatch(/companies:\S+\|places:\S+\|place_reviews:\S+/);
    expect(r.prompt).not.toContain("companies only");
  });
  it("the code-built companies plan (DIGER_STAGE3_COMPANIES on) does not plan a request that carries the news: the planner is run with both stages", async () => {
    vi.stubEnv("DIGER_STAGE3_COMPANIES", "on");
    const r = await run({ steps: [companies(25), news(50)] });
    expect(r.seen.length).toBeGreaterThan(0);
    expect(r.events.some((e) => e.message_ar.includes("خطة شركات مبنية بالكود"))).toBe(false);
    expect(r.prompt).toContain("stage web_results");
  });
});

describe("the code-built plan reads the words for companies + decision-makers; the news in the same request is never dropped by it", () => {
  it("a real companies + decision-makers request (the code builder accepts it alone) with a news item added: the planner is run with the news stage, no code-built plan", async () => {
    vi.stubEnv("DIGER_STAGE3_COMPANIES", "on");
    const words = "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا، ومعاهم صناع القرار: اسم المدير، المسمى الوظيفي، الإيميل، ورقم التليفون و٥٠ خبر عن الذكاء الاصطناعي";
    const r = await run({ words, answer: "٥ شركات", steps: [companies(5), people, news(50)], companiesCount: 5, peopleAsked: true, proof: { companies: 5, per_company: 3 } });
    expect(r.seen.length).toBeGreaterThan(0);
    expect(r.events.some((e) => e.message_ar.includes("خطة شركات مبنية بالكود"))).toBe(false);
    expect(r.prompt).toContain("stage web_results");
  });
});

describe("counter-cases: what is not mixed is exactly what it was", () => {
  it("companies only + the count confirmation → the planner is still told to plan the companies only (as today)", async () => {
    const r = await run({ words: "عايز ٢٥ شركة برمجيات في مصر", steps: [companies(25)] });
    expect(r.prompt).toContain("The customer chose to continue with companies only");
    expect(r.stageLine).toMatch(/companies:\S+$/);
    expect(r.stageLine).not.toContain("web_results");
  });
  it("companies + people per company (10 + 30) → the people stage is planned beside the companies, nothing is forced (as today)", async () => {
    const r = await run({ words: "عايز ١٠ شركات برمجيات ومن كل شركة ٣ مديرين", answer: "١٠ شركات", steps: [companies(10), people], companiesCount: 10, peopleAsked: true, proof: { companies: 10, per_company: 3 } });
    expect(r.stageLine).toMatch(/companies:\S+\|company_people:\S+/);
    expect(r.prompt).not.toContain("companies only");
  });
  it("a request with NO answer (the first planning of the mixed request) is never forced to anything", async () => {
    const r = await run({ answer: null, steps: [companies(25), news(50)] });
    expect(r.prompt).not.toContain("companies only");
  });
});

describe("an item that cannot be served: the exact reason and a closed choice BEFORE any plan, nothing held", () => {
  // (the case of a step with a capability but no validated source is pinned in mixed-items-need.test.ts at the discovery level: the planner itself refuses a capability the catalog does not offer)
  const ODD = () => step("odd", "amazon", "amazon.search.products", 5);
  it("must-pass: an item no operation serves → needs_input with the reason and the two ready answers; no planner run, no hold, no plan, no provider call", async () => {
    const r = await run({ steps: [companies(25), ODD()] });
    expect(r.mission.status).toBe("needs_input");
    expect(r.mission.question_ar).toContain("جزءًا منه لا يطابق");
    expect(r.mission.question_ar).toContain("هل يناسبك هذا النطاق");
    expect((r.mission.plan_public as { question_options?: string[] }).question_options).toEqual([...CAPABILITY_SCOPE_OPTIONS_AR]);
    expect(r.seen).toEqual([]);
    expect(r.mission.plan ?? null).toBeNull();
    noMoney(r);
    expect(r.call).not.toHaveBeenCalled();
  });
  it("the customer's «نعم، اجمع المتاح فقط»: planning goes on with the companies and the planner is never told «companies only» (the customer chose the reduced scope, not the count answer)", async () => {
    const r = await run({ steps: [companies(25), ODD()], answer: CAPABILITY_SCOPE_OPTIONS_AR[0], capabilityScope: "asked" });
    expect(r.mission.status).not.toBe("needs_input");
    expect(r.seen.length).toBeGreaterThan(0);
    expect(r.stageLine).toMatch(/companies:\S+$/);
    expect(r.prompt).not.toContain("companies only");
  });
  it("the customer's «لا، ألغِ الطلب»: cancelled, nothing held or charged, the planner never runs", async () => {
    const r = await run({ steps: [companies(25), ODD()], answer: CAPABILITY_SCOPE_OPTIONS_AR[1], capabilityScope: "asked" });
    expect(r.mission.status).toBe("cancelled");
    expect(r.seen).toEqual([]);
    noMoney(r);
  });
});

describe("an explicit «companies only» choice (the people question) is about the people, never about the other items", () => {
  it("companies + people + news, the customer chose «companies only» for the people: the planner is told to drop the PEOPLE and keep every other item", async () => {
    const r = await run({ words: "عايز ١٠ شركات برمجيات ومن كل شركة ٣ مديرين و٥٠ خبر", answer: PLAIN_PEOPLE_FALLBACK_OPTIONS_AR[0], steps: [companies(10), people, news(50)], companiesCount: 10, peopleAsked: true, proof: { companies: 10, per_company: 3 }, recoveryAsked: true });
    expect(r.prompt).toContain("without the people stage of the companies");
    expect(r.prompt).toContain("Every other requested item stays in the plan");
    expect(r.prompt).not.toContain("companies-only plan");
    expect(r.stageLine).toMatch(/companies:\S+\|web_results:\S+/);
    expect(r.stageLine).not.toContain("company_people");
  });
  it("counter: the same explicit choice with no other item → the companies-only guidance of today", async () => {
    const r = await run({ words: "عايز ١٠ شركات برمجيات ومن كل شركة ٣ مديرين", answer: PLAIN_PEOPLE_FALLBACK_OPTIONS_AR[0], steps: [companies(10), people], companiesCount: 10, peopleAsked: true, proof: { companies: 10, per_company: 3 }, recoveryAsked: true });
    expect(r.prompt).toContain("The customer chose to continue with companies only");
  });
});
