import { vi } from "vitest";
import { createFakeDriver, type FakeStep } from "../../agent/src/fakeDriver";
import type { ModelDriver, RunInput } from "../../agent/src/driver";
import { createMemoryStore, newMission } from "../../agent/src/memoryStore";
import { runPlanning } from "../../agent/src/runMission";
import { UNDERSTAND_TOOL } from "../../agent/src/llmPlanner/prompts";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../../src/lib/agentMission/childSources";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../../src/lib/agentMission/capabilities";
import { capabilitiesOf } from "../../agent/src/llmPlanner/catalogView";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./agentHarness";
import { fakeMoneyClient } from "./agentMoney";
import { COMPANIES, SLUGS, ccolumns, linkedinOf, why } from "./a1World";
import { callIds, type Results } from "./agentFakeWorld";
import { firstOutputId } from "./agentRelevance";
import { seedCountConfirmation } from "./countSeed";

/** DT-20261205-mixed-items child-item fix (D-0550): the shared world of tests/mixed-items-child-item*.test.ts. Synthetic requests and rows; the planning model and the driver are fakes; no provider, no money. */
export const catalog = loadTregCatalog();
const PEOPLE_CAP = [...PEOPLE_OF_COMPANY_CAPABILITIES].sort().find((c) => capabilitiesOf(catalog, NOT_ADMIN, c.split(".")[0]).has(c))!;
export type Step = { key: string; title_ar: string; platform: string; capability: string; parent: string | null; deliver: boolean; count: { total: number | null; per_parent: number | null; all: boolean }; search_terms: string[]; source: null; topic: string | null; period: null; country?: string };
export const step = (key: string, platform: string, capability: string, total: number | null, parent: string | null = null, per_parent: number | null = null): Step => ({
  key, title_ar: key, platform, capability, parent, deliver: true, count: { total, per_parent, all: false }, search_terms: ["برمجيات"], source: null, topic: "برمجيات", period: null,
});
export const understood = (steps: Step[], companies: number, peopleAsked = false) => ({
  decision: "plan", understanding_ar: "طلب.", accepts_available: false, missing: [], steps,
  company_count: { value: companies, quote: `${companies} شركة`, size_text: "" },
  people_of_companies: { asked: peopleAsked, title_ar: peopleAsked ? "المديرين" : "", per_company: peopleAsked ? 2 : null, per_company_text: "", companies_text: "", contact_kinds: [] },
});

export const COUNTER = {
  people: { words: "عايز ٣ شركات برمجيات في السعودية ومن كل شركة اتنين من المديرين", answer: "٣ شركات", peopleAsked: true, steps: [step("companies", "companies", "companies.search", 3), step("pp", PEOPLE_CAP.split(".")[0], PEOPLE_CAP, 6, "companies", 2)] },
  contacts: { words: "عايز ٣ شركات برمجيات في السعودية وإيميلات التواصل بتاعتهم", answer: "٣ شركات", peopleAsked: false, steps: [step("companies", "companies", "companies.search", 3), step("mails", "companies", "companies.emails.list", null, "companies")] },
  companiesOnly: { words: "عايز قايمة بـ٣ شركات برمجيات في السعودية", answer: "٣ شركات", peopleAsked: false, steps: [step("companies", "companies", "companies.search", 3)] },
  rootNews: { words: "عايز قايمة بـ٣ شركات برمجيات في السعودية، ومعاها آخر الأخبار المنشورة عن كل شركة منهم", answer: "٣ شركات", peopleAsked: false, steps: [step("companies", "companies", "companies.search", 3), { ...step("news", "web", "web.search.news", 3), title_ar: "آخر الأخبار المنشورة عن كل شركة" }] },
  case3: { words: "محتاج ٣ شركات تقنية في الإمارات، اسم الشركة وموقعها", answer: null, peopleAsked: false, steps: [{ ...step("places", "google", "google.serp.maps", 3), country: "AE" }] },
} as const;

const page = { data: { companies: SLUGS.slice(0, 3).map((slug, i) => ({ id: linkedinOf(slug), name: `Soft ${i}`, website_url: `${slug}.com.sa`, linkedin_url: linkedinOf(slug), country: "SA", city: "Riyadh", industry: "Software Development", description: "software company" })) } };
export const sample: FakeStep[] = [
  { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(r)[0]] }) },
];
export const NEWS_EP = "crawl4ai.google.serp.news";
const newsPage = { data: { news: Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, title: `Soft ${i % 3} news ${i}`, url: `https://news.example/${i}`, source: "example", date: "2026-12-01" })) } };
export const newsSample: FakeStep[] = [
  { tool: "treg_call", args: { endpoint_id: NEWS_EP, params: { query: "software companies saudi news", limit: 10 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[1]}.data.news.map(r => ({ id: r.id, title: r.title, url: r.url, source: r.source, date: r.date }))`, files: [callIds(r)[1]] }) },
];
export const bothPlan: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات وآخر أخبارها.", stages: [
  { key: "companies", title_ar: "شركات برمجيات في السعودية", endpoint_id: COMPANIES, expected_rows: 3, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: firstOutputId(r) },
  { key: "news", title_ar: "آخر الأخبار", endpoint_id: NEWS_EP, expected_rows: 3, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }, { key: "source", title_ar: "المصدر" }, { key: "date", title_ar: "التاريخ" }], measured_by: [callIds(r)[1]], yield_from: String([...r].reverse().find((x) => x.tool === "run_code" && x.result.output_id)?.result.output_id) },
] }) };
export const companiesOnlyPlan: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات في السعودية.", stages: [{ key: "companies", title_ar: "شركات برمجيات في السعودية", endpoint_id: COMPANIES, expected_rows: 3, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: firstOutputId(r) }] }) };

export async function runCase(c: { words: string; answer: string | null; peopleAsked: boolean; steps: ReadonlyArray<Step> }, steps: FakeStep[], o: { flag?: boolean } = {}) {
  const store = createMemoryStore();
  if (o.flag !== false) store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const m = newMission({ id: "msn_child_item", user_id: USER_ID, status: "planning", request_text: c.words, ...(c.answer ? { answer_text: c.answer } : {}) });
  store.missions.set(m.id, m);
  await seedCountConfirmation(store, m.id, m.request_text, { companies: 3, ...(c.peopleAsked ? { per_company: 2 } : {}) });
  const fake = createFakeDriver(steps);
  const seen: RunInput[] = [];
  const driver: ModelDriver = { run: async (input) => { seen.push(input); return fake.run(input); } };
  const logs: string[] = [];
  const call = vi.fn(async (c: { endpointId?: string }) => (c.endpointId === NEWS_EP ? tregResult(newsPage, 0.002) : tregResult(page, 0.0005)));
  const plannerModel = vi.fn(async ({ tool }: { tool: { name: string } }) => (tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(understood([...c.steps], 3, c.peopleAsked))), costUsd: 0.001 } : null));
  await runPlanning({ store, client: money.client, catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never, plannerModel: plannerModel as never,
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: (l: string) => logs.push(l) } as never, m);
  const mission = store.missions.get(m.id)!;
  const items = await store.getFile(m.id, "state/understood-items.json").catch(() => null);
  return { mission, store, money, seen, logs, items };
}
/** What must not move by one byte: the prompt the planning agent gets, the kept items, the discovery line, the mission's outcome, the card's public plan and price, and the money calls. */
export const fingerprint = (r: Awaited<ReturnType<typeof runCase>>) => ({
  userPrompt: r.seen.map((s) => s.userPrompt),
  items: r.items,
  discovery: r.logs.filter((l) => l.startsWith("capability_discovery ")),
  status: r.mission.status,
  question: r.mission.question_ar ?? null,
  plan_public: r.mission.plan_public ?? null,
  price: (r.mission.plan as { price?: unknown } | null)?.price ?? null,
  money: r.money.calls.map((c) => c.name),
});

