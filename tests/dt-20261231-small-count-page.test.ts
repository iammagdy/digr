import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = "25000"; });
import { runInSandbox } from "../agent/src/sandbox";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { assemblePlan, checkOptions } from "../agent/src/llmPlanner/planner";
import { estimateCallUsd } from "../agent/src/gateway";
import { fitPlanPages } from "../agent/src/engine/pageFit";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { sealFinalPrice } from "../src/lib/agentMission/finalPrice";
import { executionBudgetUsd } from "../src/lib/agentMission/price";
import { priorDeliverySnapshotOf, planPriorDeliveryOf, PRIOR_DELIVERY_PATH } from "../src/lib/agentMission/priorDelivery";
import { loadTregCatalog, CATALOG_PRICE_REV } from "../src/lib/treg/catalog";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { pricedSizeInputOf } from "../src/lib/treg/fitPage";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => { throw new Error("network"); });
const catalog = loadTregCatalog();
// real catalog entries, priced per row; the last one has no paging input
const COMPANIES = "limadata.companies.search", PEOPLE = "moltsets.people.search", POSTS = "x.x.search-posts-recent";
// a company tool whose 100-row page costs more than the whole money of a one-company-one-person card
const DEAR_COMPANIES = "moltsets.companies.search";
const COLUMNS = [{ key: "name", title_ar: "الاسم" }, { key: "text", title_ar: "النص" }, { key: "title", title_ar: "الوظيفة" }];

interface Opts { params?: Record<string, unknown>; cursor?: null }
function stage(key: string, parent: string | null, endpointId: string, total: number | null, perParent: number | null, o: Opts = {}) {
  const e: any = catalog.byId.get(endpointId);
  const size = e.inputs.find((i: any) => LIMIT_PARAM_NAMES.includes(i.name)).name;
  const params = o.params ?? { [size]: parent ? 25 : 100 };
  const cursor = o.cursor === null ? undefined : e.pagination?.find((x: string) => !LIMIT_PARAM_NAMES.includes(x));
  const option = checkOptions({ options: [{ endpoint_id: endpointId, params, ...(cursor ? { cursor_input: cursor } : {}), ...(parent ? { parent_input: { param: "company", from_field: "name" } } : {}) }] }, [e], !!parent)[0]!;
  const step = { key, title_ar: "نتائج", platform: e.platform, capability: e.capability, parent, deliver: true, count: { total, per_parent: perParent, all: false }, source: null, topic: null, search_terms: [], period: null };
  const rows = Number(params[size]);
  const built = { step, option, mapCode: "return inputs.page.items", columns: COLUMNS, carryKeys: parent ? [] : ["url", "name"], sampleRows: [{ id: "a", name: "a", url: "https://a.example", title: "x", text: "x" }], rowsPerPage: rows, callIds: ["call_0001"], hasMore: true, sample: { rowsPerPage: rows, chargedUsd: estimateCallUsd(e, option.params, catalog), checkedParams: option.params }, ...(parent ? { parentBinds: [{ param: "company", from: "name" }] } : {}) };
  return { step, built };
}
function card(list: Array<ReturnType<typeof stage>>, mut?: (p: any) => void): any {
  const p: any = assemblePlan({ understanding_ar: "طلب عدد", assumptions_ar: [], steps: list.map((x) => x.step) } as never, list.map((x) => x.built) as never, [], undefined, [], undefined, catalog);
  if (mut) { mut(p); Object.assign(p, sealFinalPrice(p).plan); }
  return { ...p, price: { ...p.price, pricedUnder: CATALOG_PRICE_REV } };
}
const companies = (count: number, o: Opts = {}, mut?: (p: any) => void) => card([stage("items", null, COMPANIES, count, null, o)], mut);
const posts = (count: number) => card([stage("items", null, POSTS, count, null, { params: { max_results: 100, query: "x" }, cursor: null })]);
const companiesThenPeople = (n: number, per: number, role = false, root = COMPANIES) => card([stage("items", null, root, n, null), stage("people", "items", PEOPLE, null, per)], role ? (p) => { p.stages[1].role_preference = { role: "manager" }; } : undefined);
const threeSources = (count: number) => companies(count, {}, (p) => { const e = p.stages[0].engine; e.sources = ["a", "b", "c"].map((n) => ({ names: [n], params: { ...e.params, ai_prompt: n } })); p.stages[0].filters = [{ kind: "account", field: "name", values: ["a", "b", "c"], label_ar: "x" }]; });
const withAlternative = (count: number) => companies(count, {}, (p) => { const e = p.stages[0].engine; e.alternatives = [{ endpoint_id: "oceanio.companies.search", params: { size: 50 }, cursor_param: null, map_code: e.map_code, map_file_id: e.map_file_id }]; });

const rows = (n: number, f: (i: number) => any = () => ({})) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `Firm${i}`, url: `https://firm${i}.example`, ...f(i) }));

async function approveAndRun(plan: any, o: { source?: (id: string, p: any) => any[]; prior?: any[]; minSize?: number; review?: any } = {}) {
  const money = fakeMoneyClient({ balance: 10_000_000 });
  let snapshot: any;
  if (o.prior) { snapshot = priorDeliverySnapshotOf([{ id: "old", rows: o.prior }]); plan = { ...plan, prior_delivery: planPriorDeliveryOf(snapshot) }; }
  const a = await approveMission(money.client, { id: "msn_h", user_id: USER_ID, plan });
  if (!a.ok) throw new Error(`approve ${a.code}`);
  const store = createMemoryStore();
  store.missions.set("msn_h", newMission({ id: "msn_h", user_id: USER_ID, request_text: "طلب", plan, status: "executing", worker_id: "w", job_id: a.jobId, quote_id: a.quoteId, lease_until: new Date(Date.now() + 120_000).toISOString(), reserved_points: a.reservePoints, unit_price_points: a.unitPricePoints } as any));
  if (snapshot) await store.putFile("msn_h", PRIOR_DELIVERY_PATH, JSON.stringify(snapshot), "application/json");
  money.bindDeliveryMissions({ get: (id: string) => store.missions.get(id), park: (id: string, due: string) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) } as any);
  const rec = fakeRecorder({ dailyCapUsd: 1_000_000 });
  const asked: number[] = [];
  const read = new Map<string, number>();
  let usd = 0;
  const call = vi.fn(async (c: any) => {
    const id = c.endpoint_id ?? c.endpointId ?? c.id, e: any = catalog.byId.get(id);
    const sizeName = e.inputs.find((i: any) => LIMIT_PARAM_NAMES.includes(i.name)).name;
    const size = Number(c.params[sizeName] ?? 10);
    asked.push(size);
    if (o.minSize && size < o.minSize) return { ...tregResult({ errors: [{ message: "page too small" }] } as any, 0), ok: false, httpStatus: 400, errorMessage: "invalid" } as any;
    // each stream (one tool for one company, or for one named source) is read from its own start
    const stream = `${id}|${c.params.company ?? ""}|${c.params.ai_prompt ?? ""}`;
    const at = read.get(stream) ?? 0;
    read.set(stream, at + size);
    const items = (o.source ?? (() => rows(500)))(id, c.params).slice(at, at + size);
    const cost = estimateCallUsd(e, { ...c.params, [sizeName]: Math.max(1, items.length) }, catalog);
    usd += cost;
    return tregResult({ items, next_cursor: String(asked.length + 1), has_more: true } as any, cost);
  });
  const deps = { store, client: money.client, ownerId: "w", call, recorder: rec.recorder, commit: rec.commit, catalog, driver: { run: async () => { throw new Error("model"); } }, models: { execution: "fixture" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, sandbox: runInSandbox, log: () => undefined, sleep: async () => undefined, reviewCall: o.review ?? (async ({ rows: n }: any) => ({ text: JSON.stringify(Array(n ?? 0).fill(1)), usage: { input_tokens: 0, output_tokens: 0 } })) } as unknown as RunnerDeps;
  await runExecution(deps, { ...store.missions.get("msn_h")! });
  const m: any = store.missions.get("msn_h")!;
  const { ItemStore } = await import("../agent/src/items/itemStore");
  const items = await ItemStore.open(store, "msn_h", { legacyStages: plan.stages.map((s: any) => s.key) } as any);
  const titles = plan.stages.flatMap((s: any) => items.acceptedRows(s.key).map((r: any) => String(r.title ?? "")));
  return { hold: plan.price.reservePoints as number, asked, delivered: m.delivered_units as number, charged: m.charged_points as number, usd: +usd.toFixed(4), titles };
}
const budgetOf = (plan: any) => executionBudgetUsd(plan.price.reservePoints);

describe("a card whose first call is above the money runs on a smaller page", () => {
  it.each([1, 2, 3, 5])("%i rows: delivers them and charges inside the hold", async (count) => {
    const r = await approveAndRun(companies(count));
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toBeGreaterThanOrEqual(10);
    expect(r.delivered).toBe(count);
    expect(r.charged).toBeGreaterThan(0);
    expect(r.charged).toBeLessThanOrEqual(r.hold);
  });

  // bug (finding 1): a page of exactly the needed rows ends with nothing while the money is unspent
  it("1 row with 12 delivered before", async () => {
    const r = await approveAndRun(companies(1), { prior: rows(12) });
    expect(r.delivered).toBe(1);
  });

  // bug (finding 1): the same, when the topic judge refuses the first rows
  it("1 row with 5 rows refused by the topic judge", async () => {
    const plan = companies(1, {}, (p) => { p.stages[0].relevance = { subject_ar: "موضوع", terms: ["زززز"], text_columns: ["text"], min_own_words: 0, review: true, judge: "model" }; });
    const review = async ({ user, rows: n }: any) => ({ text: JSON.stringify([...String(user).matchAll(/ZGOOD|ZBAD/g)].map((m) => (m[0] === "ZGOOD" ? 1 : 0)).slice(-n)), usage: { input_tokens: 1, output_tokens: 1 } });
    const r = await approveAndRun(plan, { review, source: () => rows(500, (i) => ({ text: `${i < 5 ? "ZBAD" : "ZGOOD"} كلام مختلف رقم ${i}` })) });
    expect(r.delivered).toBe(1);
  });

  // bug (finding 2): a tool with no paging input gets one page, and a provider refuses a page under its minimum
  it("no paging input, one refused row, provider refusing under ten rows", async () => {
    const r = await approveAndRun(posts(1), { minSize: 10, prior: rows(1) });
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toBeGreaterThanOrEqual(10);
    expect(r.delivered).toBe(1);
  });

  const people = (title: (i: number) => string) => (id: string) => (id === PEOPLE ? rows(60, (i) => ({ id: `p${i}`, name: `Person${i}`, title: title(i) })) : rows(500));

  // bug: the company page takes all the money and the people stage never runs
  it("companies then people: both stages get their calls", async () => {
    const plan = companiesThenPeople(1, 1, false, DEAR_COMPANIES);
    expect(fitPlanPages(plan, catalog, budgetOf(plan))).not.toBe(plan);
    const r = await approveAndRun(plan, { source: people(() => "Engineer") });
    expect(r.delivered).toBe(2);
    expect(r.charged).toBeLessThanOrEqual(r.hold);
  });

  // bug (finding 3): a role stage cut to the per-parent count never sees the manager inside the page
  it("managers of one company: the manager is still found", async () => {
    const plan = companiesThenPeople(1, 1, true, DEAR_COMPANIES);
    const fitted: any = fitPlanPages(plan, catalog, budgetOf(plan));
    expect(fitted.stages[1].engine.params.limit).toBeGreaterThan(1);
    const r = await approveAndRun(plan, { source: people((i) => (i === 7 ? "CEO" : "Engineer")) });
    expect(r.titles).toContain("CEO");
  });

  it("never changes a price, a hold or the stored card", () => {
    const plan = companies(1);
    const copy = structuredClone(plan);
    const fitted = fitPlanPages(plan, catalog, budgetOf(plan));
    expect(plan).toEqual(copy);
    expect(fitted.price).toBe(plan.price);
  });
});

describe("outside the scope the run gets the very same card", () => {
  // the scope is one condition: the first call of the root is above the money. Everything else is today.
  it.each([
    ["30 rows", () => companies(30)],
    ["100 rows", () => companies(100)],
    ["1 x 1 with 30 delivered before (same card as 1 x 1)", () => companiesThenPeople(1, 1, true)],
    ["2 x 2 (the duplicates case)", () => companiesThenPeople(2, 2)],
    ["managers 5 x 3", () => companiesThenPeople(5, 3, true)],
    ["1 x 1 whose hold covers the company page", () => companiesThenPeople(1, 1)],
    ["three named sources", () => threeSources(30)],
    ["a dearer alternative", () => withAlternative(30)],
    ["page of 25", () => companies(5, { params: { limit: 25 } })],
  ])("%s", (_name, build) => {
    const plan = build();
    expect(fitPlanPages(plan, catalog, budgetOf(plan))).toBe(plan);
  });

  it.each([[30, 576, 501], [100, 1727, 1502]])("%i rows: same hold, charge and one page of 100", async (count, hold, charged) => {
    const r = await approveAndRun(companies(count));
    expect([r.hold, r.asked, r.delivered, r.charged]).toEqual([hold, [100], count, charged]);
  });

  // bug: the smaller page overrides a page another rule sets (PR 992 leaves these stages alone)
  it.each([
    ["catalog paging", (p: any) => { p.stages[0].engine.catalog_paging = true; }],
    ["a funded recipe", (p: any) => { p.stages[0].engine.funded_recipe_version = 1; }],
  ])("a stage on %s", (_name, mark) => {
    const plan = companies(1, {}, mark);
    expect(fitPlanPages(plan, catalog, budgetOf(plan))).toBe(plan);
  });

  // bug: a number written into a FILTER that happens to be named `size` (company size)
  it("an input that is not a page size is never written", () => {
    expect(pricedSizeInputOf(catalog.byId.get("contactout.companies.search")!)).toBeNull();
  });
});
