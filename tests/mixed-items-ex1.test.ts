import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { COSMETICS_PLAN, OPEN_ID } from "../evals/customer-journey/runner";
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { RECOVERY_CHOICE_PATH } from "../agent/src/companyPeopleRecovery";
import { ITEMS_SCOPE_OPTIONS_AR, itemsLeftOut, runPlanning, type UnderstoodItem } from "../agent/src/runMission";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { COMPANIES, SLUGS, ccolumns, linkedinOf, why } from "./helpers/a1World";
import { callIds, lastOutputId, type Results } from "./helpers/agentFakeWorld";
import { firstOutputId } from "./helpers/agentRelevance";
import { seedCountConfirmation } from "./helpers/countSeed";

/**
 * DT-20261205-mixed-items EX-1 (D-0477; HoCR Gate 1 r2 P0-1 and P0-3, Code Reviewer N5). Synthetic stages, ids and rows only; the money is the fake client; no provider or model is called.
 * P0-1: approval compares each item's price BY VALUE: the stored plan is JSONB, which keeps the fields but not their order.
 * P0-3: one items guard before EVERY card a planning run publishes, whatever the capability-discovery switch: a card that drops an understood item is never published; the customer gets the closed items question.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());
const catalog = loadTregCatalog();

// ------------------------------------------------------------------------------------------------ P0-1 approval by value
const stage = (key: string, rows: number, usd: number): PricedStage => ({
  key, title_ar: "عناصر", planned_rows: rows, expected_rows: rows, parent_key: null, deliver: true, endpoint_id: `fixture.${key}`,
  columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: usd,
} as unknown as PricedStage);
/** The order a JSONB round trip gave HoCR for an item (stageKeys, deliveredRows, reservePoints, maxChargePoints, unitPricePoints), then any other field: the same fields, another order. */
const JSONB_ORDER = ["stageKeys", "deliveredRows", "reservePoints", "maxChargePoints", "unitPricePoints"];
const reordered = <T extends object>(o: T, first: string[]): T => {
  const keys = [...first.filter((k) => Object.hasOwn(o, k)), ...Object.keys(o).filter((k) => !first.includes(k)).reverse()];
  return Object.fromEntries(keys.map((k) => [k, (o as Record<string, unknown>)[k]])) as T;
};
const card = (st: PricedStage[]): PricedPlan => ({ summary_ar: "شركات وأخبار", stages: st, price: priceMissionByCode(stagePriceInputs(st), { byItems: true }) } as unknown as PricedPlan);
const asStored = (plan: PricedPlan): PricedPlan => ({ ...plan, price: { ...reordered(plan.price, []), ...(plan.price.items ? { items: plan.price.items.map((i) => reordered(i, JSONB_ORDER)) } : {}) } } as PricedPlan);
const approve = async (plan: PricedPlan) => { const money = fakeMoneyClient({ balance: 10_000 }); const r = await approveMission(money.client, { id: "msn_ex1_approve", user_id: "fixture-user", plan }); return { r, calls: money.calls.map((c) => c.name) }; };
const HOCR = () => [stage("companies", 25, 0.0004), stage("news", 1, 0)];

describe("EX-1 P0-1: an unchanged card of several items is approved after its stored fields change order", () => {
  it("must-pass: the HoCR 133/153 card with every item's fields in the JSONB order is approved; the hold is 153", async () => {
    const plan = card(HOCR());
    expect([plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([133, 153]);
    const stored = asStored(plan);
    expect(Object.keys(stored.price.items![0])).not.toEqual(Object.keys(plan.price.items![0]));
    expect(JSON.parse(JSON.stringify(stored.price.items))).toEqual(JSON.parse(JSON.stringify(plan.price.items)));
    const { r, calls } = await approve(stored);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.reservePoints).toBe(153);
    expect(calls).toContain("create_quote_atomic");
  });
  it("counter: a stored item whose price, key or count changed is still refused (plan_changed), nothing held", async () => {
    const plan = asStored(card(HOCR()));
    const items = plan.price.items!;
    const variants: PricedPlan[] = [
      { ...plan, price: { ...plan.price, items: items.map((i, k) => (k === 1 ? { ...i, maxChargePoints: i.maxChargePoints + 1 } : i)) } },
      { ...plan, price: { ...plan.price, items: items.map((i, k) => (k === 0 ? { ...i, unitPricePoints: i.unitPricePoints + 0.000001 } : i)) } },
      { ...plan, price: { ...plan.price, items: items.map((i, k) => (k === 1 ? { ...i, stageKeys: ["companies"] } : i)) } },
      { ...plan, price: { ...plan.price, items: [items[0]] } },
      { ...plan, price: { ...plan.price, items: [items[1], items[0]] } },
      { ...plan, price: { ...plan.price, items: items.map((i, k) => (k === 1 ? { ...i, providerFree: undefined, listedRate: { unitPoints: 1, nounAr: "خبر" } } : i)) } },
    ] as PricedPlan[];
    for (const v of variants) {
      const { r, calls } = await approve(v);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("plan_changed");
      expect(calls).toEqual([]);
    }
  });
  it("counter: a one-item card is approved as today (no items on its price)", async () => {
    const plan = card([stage("companies", 25, 0.0004)]);
    expect(plan.price.items).toBeUndefined();
    const { r } = await approve(asStored(plan));
    expect(r.ok).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ P0-3 the one items guard, any switch
const CAP = "companies.search";
const NEWS_CAP = "web.search.news";
const NEWS_EP = "crawl4ai.google.serp.news";
const page = { data: { companies: SLUGS.map((slug, i) => ({ id: linkedinOf(slug), name: `Soft ${i}`, website_url: `${slug}.com.eg`, linkedin_url: linkedinOf(slug), country: "EG", city: "Cairo", industry: "Software Development", description: "software company in Egypt" })) } };
const newsPage = { data: { news: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, title: `AI news item ${i} about models`, url: `https://news.example/${i}`, source: "example", date: "2026-12-01" })) } };
const WORDS = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";
const u = (withNews = true) => ({
  decision: "plan", understanding_ar: "شركات وأخبار", accepts_available: false, companies_count: 25,
  steps: [
    { key: "companies", title_ar: "شركات برمجيات في مصر", platform: "companies", capability: CAP, parent: "", deliver: true, count: { total: 25, all: false }, topic: "software", search_terms: ["software"], country: "EG" },
    ...(withNews ? [{ key: "news", title_ar: "أخبار الذكاء الاصطناعي", platform: "web", capability: NEWS_CAP, parent: "", deliver: true, count: { total: 50, all: false }, topic: "ai", search_terms: ["ai"] }] : []),
  ],
});
const sample: FakeStep[] = [
  { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
  { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(r)[0]] }) },
];
const newsSample: FakeStep[] = [
  { tool: "treg_call", args: { endpoint_id: NEWS_EP, params: { query: "artificial intelligence", limit: 25 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[1]}.data.news.map(r => ({ id: r.id, title: r.title, url: r.url, source: r.source, date: r.date }))`, files: [callIds(r)[1]] }) },
];
const both: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات وأخبار الذكاء الاصطناعي.", stages: [
  { key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: String(r.find((x) => x.tool === "run_code" && x.result.output_id)?.result.output_id) },
  { key: "news", title_ar: "أخبار الذكاء الاصطناعي", endpoint_id: NEWS_EP, expected_rows: 50, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }, { key: "source", title_ar: "المصدر" }, { key: "date", title_ar: "التاريخ" }], measured_by: [callIds(r)[1]], yield_from: lastOutputId(r), relevance: { subject_ar: "الذكاء الاصطناعي", terms: ["AI"], context_terms: ["news", "models"], exclude_terms: [], text_columns: ["title"], full_name_is_enough: true } },
] }) };
const companiesOnly: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات في مصر.", stages: [{ key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: firstOutputId(r) }] }) };

async function go(steps: FakeStep[], o: { answer?: string | null; withNews?: boolean; store?: ReturnType<typeof createMemoryStore>; id?: string; words?: string; understanding?: unknown; companies?: number; cat?: typeof catalog; flag?: boolean; script?: Record<string, unknown[]>; answerCall?: (c: any) => unknown } = {}) {
  const store = o.store ?? createMemoryStore();
  if (o.flag !== false) store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const id = o.id ?? "msn_ex1_run";
  const answer = o.answer === undefined ? "٢٥ شركة" : o.answer;
  const existing = store.missions.get(id);
  const m = existing ? Object.assign(existing, { status: "planning", answer_text: answer }) : newMission({ id, user_id: USER_ID, status: "planning", request_text: o.words ?? WORDS, ...(answer ? { answer_text: answer } : {}) });
  store.missions.set(m.id, m);
  if (!existing) await seedCountConfirmation(store, m.id, m.request_text, { companies: o.companies ?? 25 });
  const driver = createFakeDriver(steps);
  const logs: string[] = [];
  const call = vi.fn(async (c: any) => (o.answerCall ? o.answerCall(c) : c.endpointId === NEWS_EP ? tregResult(newsPage, 0.002) : tregResult(page, 0.0005)));
  const script = o.script ? Object.fromEntries(Object.entries(o.script).map(([k, v]) => [k, [...v]])) : null;
  const plannerModel = vi.fn(async ({ tool }: { tool: { name: string } }) => {
    if (tool.name === UNDERSTAND_TOOL) return { input: JSON.parse(JSON.stringify(o.understanding ?? u(o.withNews !== false))), costUsd: 0.001 };
    const next = script?.[tool.name]?.shift();
    return next === undefined ? null : { input: JSON.parse(JSON.stringify(next)), costUsd: 0.001 };
  });
  await runPlanning({ store, client: money.client, catalog: o.cat ?? catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never, plannerModel: plannerModel as never,
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: (l: string) => logs.push(l) } as never, m);
  return { mission: store.missions.get(m.id)!, store, money, plannerModel, call, logs };
}
const QUESTION = "نقدر نجهّز خطة تشمل شركات برمجيات في مصر، لكن جمع أخبار الذكاء الاصطناعي مش متاح حاليًا، تحب نكمّل؟";
const asksItems = (r: Awaited<ReturnType<typeof go>>) => {
  expect(r.mission.status).toBe("needs_input");
  expect(r.mission.question_ar).toBe(QUESTION);
  expect((r.mission.plan_public as { question_options?: string[] }).question_options).toEqual([...ITEMS_SCOPE_OPTIONS_AR]);
  expect(r.mission.plan ?? null).toBeNull();
  expect(r.money.calls.map((c) => c.name)).toEqual([]);
};

const tweet = (i: number) => ({ id: `19000000000000${String(i).padStart(4, "0")}`, text: `خبر رقم ${i} عن الذكاء الاصطناعي`, authorName: "حساب", authorUsername: "acct", createdUtc: "2026-11-01T10:00:00Z", url: `https://x.com/acct/status/19000000000000${String(i).padStart(4, "0")}` });
const xPage = (n: number) => ({ output: { data: { items: Array.from({ length: n }, (_, k) => tweet(k)), nextCursor: null } } });
const XU = { decision: "plan", understanding_ar: "تغريدات وأخبار", accepts_available: false, steps: [
  { key: "tweets", title_ar: "تغريدات عن الذكاء الاصطناعي", platform: "x", capability: "x.search.posts", parent: null, deliver: true, count: { total: 20, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي"], period: null },
  { key: "news", title_ar: "أخبار الذكاء الاصطناعي", platform: "web", capability: NEWS_CAP, parent: null, deliver: true, count: { total: 30, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي"], period: null },
] };
const X_CHOICE = { options: [{ endpoint_id: "anyapi.x.search.posts", params: { query: "الذكاء الاصطناعي", limit: 20, queryType: "Latest" }, cursor_input: "cursor", parent_input: null, more_params: [] }] };
const N_CHOICE = { options: [{ endpoint_id: NEWS_EP, params: { query: "الذكاء الاصطناعي", limit: 30 }, cursor_input: null, parent_input: null, more_params: [] }] };
const X_MAP = { fields: { id: ["id"], text: ["text"], author: ["authorName"], username: ["authorUsername"], posted_at: ["createdUtc"], link: ["url"] }, link_template: null, extra: [] };
const XWORDS = "عايز ٢٠ تغريدة و٣٠ خبر عن الذكاء الاصطناعي";
const newsItems = (n: number) => ({ data: { news: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: `خبر ${i} عن الذكاء الاصطناعي`, url: `https://news.example/${i}`, source: "example", date: "2026-12-01" })) } });
const N_MAP = { fields: { id: ["id"], text: ["title"], link: ["url"], posted_at: ["date"] }, link_template: null, extra: [] };
const plannerRun = (o: { store?: ReturnType<typeof createMemoryStore>; id: string; answer: string | null; newsRows: number }) => go([], {
  store: o.store, id: o.id, flag: false, words: XWORDS, answer: o.answer, understanding: XU,
  script: { tool_choice: [X_CHOICE, N_CHOICE, N_CHOICE, N_CHOICE], field_map: [X_MAP, N_MAP, N_MAP] },
  answerCall: (c: any) => (c.endpointId === NEWS_EP ? tregResult(newsItems(o.newsRows), 0.001) : tregResult(xPage(20), 0.001)),
});
describe("EX-1 P0-3: itemsLeftOut, the guard's own rule (pure: the registry's operations, one stage per item)", () => {
  const ep = (capability: string) => catalog.endpoints.find((e) => e.capability === capability)!.id;
  const item = (key: string, capability: string, platform = "web"): UnderstoodItem => ({ key, title_ar: key, platform, capability, count: null });
  const st = (key: string, endpoint_id: string, planned_rows = 10, deliver = true) => ({ key, endpoint_id, planned_rows, deliver }) as unknown as PricedStage;
  const left = (stages: PricedStage[], items: UnderstoodItem[]) => itemsLeftOut({ stages }, items, catalog).missing.map((i) => i.key);
  const CO = item("companies", "companies.search", "companies");
  const NEWS = item("news", NEWS_CAP);
  it("a stage serving another operation covers nothing: two company stages leave the news out; the news stage covers it", () => {
    expect(left([st("a", COMPANIES), st("b", COMPANIES)], [CO, NEWS])).toEqual(["news"]);
    expect(left([st("a", COMPANIES), st("n", NEWS_EP)], [CO, NEWS])).toEqual([]);
  });
  it("a places bridge covers no reviews; the reviews stage does", () => {
    const REV = item("reviews", "google.maps.reviews", "google");
    expect(left([st("a", COMPANIES), st("p", ep("google.serp.maps"))], [CO, REV])).toEqual(["reviews"]);
    expect(left([st("a", COMPANIES), st("p", ep("google.serp.maps")), st("r", ep("google.maps.reviews"))], [CO, REV])).toEqual([]);
  });
  it("one stage stands for one item; a stage not delivered or with no rows covers nothing; one item is never checked", () => {
    expect(left([st("a", COMPANIES), st("n", NEWS_EP)], [CO, NEWS, item("news2", NEWS_CAP)])).toEqual(["news2"]);
    expect(left([st("a", COMPANIES), st("n", NEWS_EP, 10, false)], [CO, NEWS])).toEqual(["news"]);
    expect(left([st("a", COMPANIES), st("n", NEWS_EP, 0)], [CO, NEWS])).toEqual(["news"]);
    expect(left([st("a", COMPANIES)], [NEWS])).toEqual([]);
  });
});

describe("EX-1 P0-3: a card that drops an understood item is never published, with capability discovery off or on", () => {
  it("must-pass, discovery OFF: «٢٥ شركة و٥٠ خبر», the model proposes companies only → no card, the items question, nothing held", async () => {
    const r = await go([...sample, companiesOnly], { flag: false });
    asksItems(r);
    expect(r.logs.some((l) => l.startsWith("items_dropped "))).toBe(true);
  });
  it("must-pass, discovery ON: the same → the same question", async () => {
    asksItems(await go([...sample, companiesOnly], { flag: true }));
  });
  it("must-pass, discovery OFF: «كمّل بالمتاح» then shows the priced companies card; «ألغِ الطلب» cancels, nothing charged", async () => {
    const first = await go([...sample, companiesOnly], { flag: false });
    const yes = await go([], { answer: "كمّل بالمتاح", store: first.store, flag: false });
    expect(yes.mission.status).toBe("plan_ready");
    expect((yes.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies"]);
    const other = await go([...sample, companiesOnly], { flag: false, id: "msn_ex1_cancel" });
    const no = await go([], { answer: "ألغِ الطلب", store: other.store, flag: false, id: "msn_ex1_cancel" });
    expect(no.mission.status).toBe("cancelled");
    expect(no.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("must-pass, recovery path (Code Reviewer N5): the recovery question's «deliver the companies» on a mixed request → the items question, never a companies-only card; then «كمّل بالمتاح» → the companies card", async () => {
    const first = await go([...sample], { answer: null, flag: false });
    expect(first.mission.status).toBe("needs_input");
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    expect(options).not.toEqual([...ITEMS_SCOPE_OPTIONS_AR]);
    const picked = await go([], { answer: options[0], store: first.store, flag: false });
    asksItems(picked);
    expect(picked.logs.some((l) => l.startsWith("items_dropped "))).toBe(true);
    const yes = await go([], { answer: "كمّل بالمتاح", store: first.store, flag: false });
    expect(yes.mission.status).toBe("plan_ready");
    expect((yes.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies"]);
  });
  it("must-pass, recovery path with discovery ON → the same items question", async () => {
    const first = await go([...sample], { answer: null, flag: true, id: "msn_ex1_rec_on" });
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    expect(first.mission.status).toBe("needs_input");
    expect(options).not.toEqual([...ITEMS_SCOPE_OPTIONS_AR]);
    asksItems(await go([], { answer: options[0], store: first.store, flag: true, id: "msn_ex1_rec_on" }));
  });
  it("counter, recovery path: a companies-only request's «deliver the companies» publishes the companies card as today", async () => {
    const first = await go([...sample], { answer: null, flag: false, withNews: false, id: "msn_ex1_rec_c" });
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    expect(first.mission.status).toBe("needs_input");
    const picked = await go([], { answer: options[0], store: first.store, flag: false, withNews: false, id: "msn_ex1_rec_c" });
    expect(picked.mission.status).toBe("plan_ready");
    expect((picked.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies"]);
  });
  it("must-pass, the planner's own card (discovery OFF): the news source answers nothing, the customer picks a broader search, the planner's card holds the tweets only → the items question, never a tweets-only card", async () => {
    const first = await plannerRun({ id: "msn_ex1_planner", answer: null, newsRows: 0 });
    expect(first.mission.status).toBe("needs_input");
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    expect(options.length).toBeGreaterThan(0);
    const r = await plannerRun({ store: first.store, id: "msn_ex1_planner", answer: options[0], newsRows: 0 });
    expect(r.logs.some((l) => l.startsWith("llm_planner ") && l.includes("kind=plan"))).toBe(true);
    expect(r.mission.status).toBe("needs_input");
    expect(r.mission.question_ar).toBe("نقدر نجهّز خطة تشمل تغريدات عن الذكاء الاصطناعي، لكن جمع أخبار الذكاء الاصطناعي مش متاح حاليًا، تحب نكمّل؟");
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("counter, the planner's own card: both items served → published as today", async () => {
    const r = await plannerRun({ id: "msn_ex1_planner_both", answer: null, newsRows: 30 });
    expect(r.logs.some((l) => l.startsWith("llm_planner ") && l.includes("kind=plan"))).toBe(true);
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["tweets", "news"]);
  });
  it("counter, discovery OFF: a mixed card that holds every item publishes normally, priced item by item", async () => {
    const r = await go([...sample, ...newsSample, both], { flag: false });
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies", "news"]);
  });
  it("counter, discovery OFF: a second root the understanding does not deliver (an intermediate step) is no item: the companies card publishes", async () => {
    const understanding = u(true);
    (understanding.steps[1] as { deliver: boolean }).deliver = false;
    const r = await go([...sample, companiesOnly], { flag: false, understanding });
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies"]);
  });
  it("counter, discovery OFF: a companies-only request publishes normally", async () => {
    const r = await go([...sample, companiesOnly], { flag: false, withNews: false });
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies"]);
  });
  it("probe A (P0-a), recovery path: unreadable items file with legacy choice (no items) → no plan_ready, 0 hold, items_coverage_unreadable logged, re-plan runs", async () => {
    const first = await go([...sample], { answer: null, flag: false, id: "msn_ex1_probe_a" });
    expect(first.mission.status).toBe("needs_input");
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    // Simulate a legacy choice (no items field) stored before deploy
    const rawChoice = await first.store.getFile("msn_ex1_probe_a", RECOVERY_CHOICE_PATH);
    expect(rawChoice).toBeTruthy();
    const { paramsSignature } = await import("../agent/src/gateway");
    const parsed = JSON.parse(rawChoice!) as Record<string, unknown>;
    delete parsed.items;
    parsed.digest = paramsSignature({
      question: parsed.question,
      options: (parsed.options as Array<{ label: string; kind: string; callId?: string }>).map((o) => [o.label, o.kind, o.callId ?? ""]),
    });
    await first.store.putFile("msn_ex1_probe_a", RECOVERY_CHOICE_PATH, JSON.stringify(parsed), "application/json");
    const origGet = first.store.getFile.bind(first.store);
    let threw = false;
    vi.spyOn(first.store, "getFile").mockImplementation(async (mid, path) => {
      if (path === "state/understood-items.json" && !threw) { threw = true; throw new Error("storage read failed"); }
      return origGet(mid, path);
    });
    const picked = await go([], { answer: options[0], store: first.store, flag: false, id: "msn_ex1_probe_a" });
    expect(threw).toBe(true);
    expect(picked.mission.status).not.toBe("plan_ready");
    expect(picked.money.calls).toEqual([]);
    expect(picked.logs.some((l) => l.startsWith("items_coverage_unreadable "))).toBe(true);
    expect(picked.plannerModel).toHaveBeenCalled();
  });
  it("probe B (P0-b), discovery OFF: 25+50 asked, 25+20 planned → plan_ready with short-item line + hint in plan_public.notes_ar, price unchanged", async () => {
    const shortNews: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات وأخبار الذكاء الاصطناعي.", stages: [
      { key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: String(r.find((x) => x.tool === "run_code" && x.result.output_id)?.result.output_id) },
      { key: "news", title_ar: "أخبار الذكاء الاصطناعي", endpoint_id: NEWS_EP, expected_rows: 20, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }, { key: "source", title_ar: "المصدر" }, { key: "date", title_ar: "التاريخ" }], measured_by: [callIds(r)[1]], yield_from: lastOutputId(r), relevance: { subject_ar: "الذكاء الاصطناعي", terms: ["AI"], context_terms: ["news", "models"], exclude_terms: [], text_columns: ["title"], full_name_is_enough: true } },
    ] }) };
    const r = await go([...sample, ...newsSample, shortNews], { flag: false, id: "msn_ex1_probe_b" });
    expect(r.mission.status).toBe("plan_ready");
    const pub = r.mission.plan_public as { notes_ar?: string[] };
    expect(pub.notes_ar?.slice(-2)).toEqual([
      "أخبار الذكاء الاصطناعي: المتاح ٢٠ فقط من أصل ٥٠.",
      "وافق على العدد المتاح، أو اضغط «عدّل الطلب».",
    ]);
    const plan = r.mission.plan as PricedPlan;
    expect(plan.price).toEqual(priceMissionByCode(stagePriceInputs(plan.stages), { byItems: true }));
  });
  it("probe B2 (P0-b), discovery ON: 25+50 asked, 25+20 planned → stays needs_input with the items question", async () => {
    const shortNews: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات وأخبار الذكاء الاصطناعي.", stages: [
      { key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: String(r.find((x) => x.tool === "run_code" && x.result.output_id)?.result.output_id) },
      { key: "news", title_ar: "أخبار الذكاء الاصطناعي", endpoint_id: NEWS_EP, expected_rows: 20, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }, { key: "source", title_ar: "المصدر" }, { key: "date", title_ar: "التاريخ" }], measured_by: [callIds(r)[1]], yield_from: lastOutputId(r), relevance: { subject_ar: "الذكاء الاصطناعي", terms: ["AI"], context_terms: ["news", "models"], exclude_terms: [], text_columns: ["title"], full_name_is_enough: true } },
    ] }) };
    asksItems(await go([...sample, ...newsSample, shortNews], { flag: true, id: "msn_ex1_probe_b2" }));
  });
});

describe("§3c-7 customer card: caveats render on the card face, unfolded, with 0-caveat counter-case", () => {
  const basePublic = publicPlanOf(JSON.parse(JSON.stringify(COSMETICS_PLAN)));
  const renderCard = (notes: string[]) => {
    const planPublic = { ...basePublic, notes_ar: notes };
    const view = customerMissionView({
      mission: {
        id: OPEN_ID,
        status: "plan_ready",
        question_ar: null,
        plan_public: planPublic,
        reserved_points: 374,
        unit_price_points: 10.144063,
        delivered_units: null,
        charged_points: null,
        summary_ar: null,
        files: null,
        created_at: new Date().toISOString(),
      } as any,
      events: [],
      queue: null,
      now: Date.now(),
    });
    return renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
  };

  it("renders short-item caveats on the card face (not in FoldRow/<details>) while agent-details stays folded", () => {
    const notes = [
      "أخبار الذكاء الاصطناعي: المتاح ٢٠ فقط من أصل ٥٠.",
      "وافق على العدد المتاح، أو اضغط «عدّل الطلب».",
    ];
    const html = renderCard(notes);
    expect(html).toContain('<div data-testid="agent-caveats"');
    expect(html).not.toContain('<details data-testid="agent-caveats"');
    expect(html).toContain('data-testid="agent-notes"');
    for (const note of notes) expect(html).toContain(note);
    expect((html.match(/data-testid="agent-note"/g) ?? []).length).toBe(2);
    expect(html.indexOf('data-testid="agent-caveats"')).toBeLessThan(html.indexOf('data-testid="agent-actions"'));
    expect(html).toContain('<details data-testid="agent-details"');
    expect(html).not.toMatch(/<details data-testid="agent-details"[^>]*\bopen\b/);
  });

  it("counter-case: a card with 0 caveats renders nothing extra", () => {
    const html = renderCard([]);
    expect(html).not.toContain('data-testid="agent-caveats"');
    expect(html).not.toContain('data-testid="agent-notes"');
  });
});
