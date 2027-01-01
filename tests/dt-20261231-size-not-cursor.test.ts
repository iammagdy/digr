// DT-20261231-size-not-cursor: a page size is never the next-page key, and a bigger page is sent only where it cannot cost the customer a row or open a new loss on a tool that already pages.
// Fake provider only: the catalog is real, every answer is built here and fetch throws.
import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = ""; });
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runExecution } from "../agent/src/runMission";
import { runEngine } from "../agent/src/engine/run";
import { createSourceGateway } from "../agent/src/engine/sourceGateway";
import { ItemStore } from "../agent/src/items/itemStore";
import { RAW_PATH } from "../agent/src/gateway";
import { assemblePlan, checkOptions } from "../agent/src/llmPlanner/planner";
import { fitPlanPages } from "../agent/src/engine/pageFit";
import { withPromiseCaps } from "../src/lib/agentMission/repliesCard";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { loadTregCatalog, CATALOG_PRICE_REV, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { pageRowsFor, pageSizeInputOf, reachesNextPage } from "../src/lib/treg/fitPage";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => { throw new Error("network"); });
const catalog = loadTregCatalog();
const ep = (id: string): CatalogEndpoint => catalog.byId.get(id)!;

// ---------------------------------------------------------------- the sizes put on a recipe

const stage = (id: string, planned: number, extra: Record<string, unknown> = {}, engine: Record<string, unknown> = {}) => ({ key: "s1", endpoint_id: id, planned_rows: planned, engine: { endpoint_id: id, params: {}, cursor_param: null as string | null, ...engine }, ...extra });
const root = (id: string, planned: number, extra: Record<string, unknown> = {}, engine: Record<string, unknown> = {}) => ({ stages: [stage(id, planned, extra, engine)] });
const child = (id: string, parents: number, planned: number, per: number | undefined, extra: Record<string, unknown> = {}, engine: Record<string, unknown> = {}) => ({ stages: [{ key: "p", endpoint_id: "x", planned_rows: parents }, stage(id, planned, { key: "c", parent_key: "p", ...(per === undefined ? {} : { per_parent_rows: per }), ...extra }, engine)] });

/** The size on each call of the last stage, after the fit; null: none. The plan given is never changed. */
function sizesOf(plan: any): unknown {
  const before = JSON.stringify(plan);
  const out: any = fitPlanPages(plan, catalog);
  expect(JSON.stringify(plan)).toBe(before);
  const s = out.stages.at(-1);
  const name = pageSizeInputOf(ep(s.engine.endpoint_id))?.name ?? "limit";
  const of = (p: Record<string, unknown>) => p[name] ?? null;
  return s.engine.sources ? s.engine.sources.map((x: any) => of(x.params)) : of(s.engine.params);
}

describe("sizes on the recipe", () => {
  it.each<[string, unknown, unknown]>([
    // children: one parent's share, never the stage total
    ["child per row without a next page, 37 parents x 3: none", child("leadmagic.x.employee-finder", 37, 111, 3), null],
    ["child per row without a next page, default 25, 10 x 2: none, so no trim", child("lusha.x.contacts-lookalike", 10, 20, 2), null],
    ["child per call, 3 per parent: none", child("anyapi.google.serp.maps", 10, 30, 3), null],
    ["child total only: the share, not the total", child("leadmagic.x.employee-finder", 37, 74, undefined), null],
    ["child total only with a known maximum: its share", child("leadmagic.x.companies-search-v3", 2, 60, undefined), 30],
    ["unknown parent count: none", child("crawl4ai.google.serp.maps", 0, 90, 30), null],
    ["total smaller than parents x per: the share grows, 10 is not above 10", child("leadmagic.x.companies-search-v3", 10, 100, 50), null],
    ["per parent 50, total 500: 50", child("leadmagic.x.companies-search-v3", 10, 500, 50), 50],
    ["role preference adds one row: 11", child("leadmagic.x.companies-search-v3", 10, 100, 10, { role_preference: { titles: ["x"] } }), 11],
    ["no role preference: 10, none", child("leadmagic.x.companies-search-v3", 10, 100, 10), null],
    // roots
    ["per call, default 20, 30 rows", root("crawl4ai.google.serp.maps", 30), 30],
    ["per call, default 20, 11 rows: its own default", root("crawl4ai.google.serp.maps", 11), 20],
    ["per call, default 25, 50 rows", root("crawl4ai.google.serp.news", 50), 50],
    ["maximum 20, 30 rows", root("anyapi.google.serp.maps", 30), 20],
    ["1 row", root("crawl4ai.google.serp.maps", 1), null],
    ["10 rows", root("crawl4ai.google.serp.maps", 10), null],
    ["no maximum known", root("leadmagic.x.employee-finder", 30), null],
    ["a string size input gets a string", root("enrichlayer.company.employees.list", 30), "10"],
    ["per row without a next page grows", root("leadmagic.people.search", 100), 100],
    ["per row whose next value is only an echo grows", root("leadmagic.x.companies-search-v3", 30, {}, { cursor_param: "cursor" }), 30],
    // left alone
    ["per row with a next page: none", root("fiber-ai.people.search", 100, {}, { cursor_param: "cursor" }), null],
    ["per row with a page number in the recipe: none", root("thecompaniesapi.companies.search", 100, {}, { cursor_param: "page", params: { page: 1 } }), null],
    ["the same tool without a page number grows", root("thecompaniesapi.companies.search", 100, {}, { cursor_param: "page" }), 100],
    ["saved card whose next-page key is the size", root("crawl4ai.google.serp.maps", 30, {}, { cursor_param: "limit" }), null],
    ["size already in the recipe", root("crawl4ai.google.serp.maps", 30, {}, { params: { limit: 5 } }), 5],
    ["do not grow: per request fee", root("akta.companies.news", 50), null],
    ["do not grow: full page search", root("you.web.search.full_page.live", 50), null],
    ["do not grow: trending hashtags", root("anyapi.tiktok.trending_hashtags", 50), null],
    ["maximum below the default", root("tavily.web.crawl", 50), null],
    ["no maximum, default 25: request unchanged", root("crawl4ai.github.trending.repositories", 20), null],
    ["replies stage", root("crawl4ai.google.serp.maps", 30, { replies_of: "c" }), null],
    ["funded recipe", root("crawl4ai.google.serp.maps", 30, {}, { funded_recipe_version: 1 }), null],
    ["stage with its own funding", root("crawl4ai.google.serp.maps", 30, { execution_funding: {} }), null],
    ["catalog paging", root("crawl4ai.google.serp.maps", 30, {}, { catalog_paging: true }), null],
    ["two named sources, 60 rows: 30 each", root("crawl4ai.google.serp.maps", 60, {}, { sources: [{ names: ["a"], params: {} }, { names: ["b"], params: {} }] }), [30, 30]],
    ["one source already has a size: the whole stage is left", root("crawl4ai.google.serp.maps", 90, {}, { sources: [{ names: ["a"], params: { limit: 7 } }, { names: ["b", "c"], params: {} }] }), [7, null]],
    ["unequal named sources, 90 rows over three names: 30 and 60", root("crawl4ai.google.serp.maps", 90, {}, { sources: [{ names: ["a"], params: {} }, { names: ["b", "c"], params: {} }] }), [30, 60]],
    ["documented free tool grows", root("crustdata.companies.autocomplete", 50), 50],
    ["per call with an unknown default: none", root("firecrawl.web.map", 100), null],
    ["per row without a next page keeps today's page for a child: total only", child("marketstack.eod", 10, 100, undefined), null],
    ["per row without a next page keeps today's page for a child: 50 per parent, default 100", child("marketstack.eod", 10, 500, 50), null],
  ])("%s", (_name, plan, want) => {
    expect(sizesOf(plan)).toEqual(want);
  });

  it("applies after the promise caps: planned 10, promised 50", () => {
    const plan: any = { stages: [stage("crawl4ai.google.serp.maps", 10, { deliver: true, promise_total: 50 })] };
    expect((fitPlanPages(plan, catalog) as any).stages[0].engine.params).toEqual({});
    expect((fitPlanPages(withPromiseCaps(plan), catalog) as any).stages[0].engine.params).toEqual({ limit: 50 });
  });

  it("returns the same object when nothing changes", () => {
    const plan: any = root("crawl4ai.google.serp.maps", 1);
    expect(fitPlanPages(plan, catalog)).toBe(plan);
  });

  it("trims a per-row page only where a next page is reachable and there is no request fee", () => {
    const e = ep("fiber-ai.companies.search");
    const input = pageSizeInputOf(e)!;
    expect(pageRowsFor(e, input, { grow: 10, cap: 10 }, catalog, true)).toBe(10);
    expect(pageRowsFor(e, input, { grow: 10, cap: 10 }, catalog, false)).toBeNull();
    expect(pageRowsFor(e, input, { grow: 100, cap: null }, catalog, true)).toBeNull();
  });

  it("sends nothing when the maximum is below the minimum", () => {
    const e = ep("crawl4ai.google.serp.maps");
    const input = { ...pageSizeInputOf(e)!, default: 10, minimum: 18, maximum: 15 };
    expect(pageRowsFor(e, input, { grow: 100, cap: null }, catalog, false)).toBeNull();
  });

  it("sends nothing on a tool with no price that is not documented free", () => {
    const e = ep("polygon.tickers.search");
    expect(pageRowsFor(e, pageSizeInputOf(e)!, { grow: 100, cap: null }, catalog, false)).toBeNull();
  });

  it.each<[string, string | null, Record<string, unknown>, boolean]>([
    ["fiber-ai.people.search", "cursor", {}, true],
    ["crustdata.companies.search", "cursor", {}, true],
    ["leadmagic.people.search", null, {}, false],
    ["hunter.companies.emails", "offset", {}, false],
    ["marketstack.eod", "offset", {}, false],
    ["leadmagic.x.companies-search-v3", "cursor", {}, false],
    ["leadmagic.x.jobs-search-v3", "cursor", {}, true],
    ["enrichlayer.company.employees.list", "after", {}, false],
    ["moltsets.companies.search", "offset", {}, false],
    ["thecompaniesapi.companies.search", "page", { page: 1 }, true],
    ["thecompaniesapi.companies.search", "page", {}, false],
  ])("next page of %s through %s", (id, cursor, params, want) => {
    expect(reachesNextPage(ep(id), cursor, params)).toBe(want);
  });

  it("does not count a next value the input cannot take", () => {
    const e = ep("fiber-ai.people.search");
    const typed = { ...e, inputs: e.inputs.map((i) => (i.name === "cursor" ? { ...i, type: "array" } : i)) };
    expect(reachesNextPage(typed, "cursor", {})).toBe(false);
  });
});

// ---------------------------------------------------------------- the run: real engine, real gateway, real money functions

const sandbox: any = async (code: string, inputs: any) => ({ ok: true, resultJson: JSON.stringify(new Function("inputs", code)(inputs)), logs: [] });

/** One checked option. Extra params go through checkOptions with the tool's required inputs. */
function optionOf(id: string, params: Record<string, unknown> = {}) {
  const e = ep(id);
  const required = Object.fromEntries(e.inputs.filter((i) => i.required).map((i) => [i.name, /integer|number/.test(String(i.type)) ? 1 : /^array/.test(String(i.type)) ? ["a.example"] : "a.example"]));
  return checkOptions({ options: [{ endpoint_id: id, params: { ...required, ...params } }] }, [e], false)[0];
}

/** A card for `count` rows of one tool, built by the planner's own functions. `throughCheck` keeps the checked params and does not write over them. */
function cardOf(id: string, count: number, params: Record<string, unknown> = {}, throughCheck = false): any {
  const e = ep(id);
  const option: any = optionOf(id, throughCheck ? params : {});
  const step = { key: "items", title_ar: "نتائج", platform: e.platform, capability: e.capability?.trim() ? e.capability : `${e.platform}.other`, parent: null, deliver: true, count: { total: count, per_parent: null, all: false }, source: null, topic: null, search_terms: [], period: null };
  const built = { step, option, mapCode: "return inputs.page.items.filter((r) => r.ok)", columns: [{ key: "name", title_ar: "الاسم" }], carryKeys: [], sampleRows: [{ id: "a", name: "a" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: false, sample: { rowsPerPage: 10, chargedUsd: 0.01, checkedParams: option.params } };
  const plan: any = assemblePlan({ understanding_ar: "طلب عدد", assumptions_ar: [], steps: [step] } as never, [built] as never, [], undefined, [], undefined, catalog);
  if (!throughCheck) Object.assign(plan.stages[0].engine.params, params);
  return { ...plan, price: { ...plan.price, pricedUnder: CATALOG_PRICE_REV } };
}

type Answer = { rows: number; from?: number; good?: number; next?: string } | { status: number; resumable?: true };

/** Runs the card against a fake source and returns what was sent, call by call. */
async function run(card: any, source: (params: Record<string, unknown>, call: number) => Answer) {
  const money = fakeMoneyClient({ balance: 100_000_000 });
  const approved: any = await approveMission(money.client, { id: "msn_h", user_id: USER_ID, plan: card } as any);
  expect(approved.ok).toBe(true);
  const store = createMemoryStore();
  store.missions.set("msn_h", newMission({ id: "msn_h", user_id: USER_ID, request_text: "طلب", plan: card, status: "executing", worker_id: "w", job_id: approved.jobId, quote_id: approved.quoteId, lease_until: new Date(Date.now() + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints } as any));
  money.bindDeliveryMissions({ get: (i: string) => store.missions.get(i), park: (i: string, due: string) => Object.assign(store.missions.get(i)!, { status: "approved", worker_id: null, lease_until: due }) } as any);
  const rec = fakeRecorder({ dailyCapUsd: 100000 });
  const sent: Array<Record<string, unknown>> = [];
  const call = async (o: any) => {
    sent.push({ ...o.params });
    const a = source(o.params, sent.length);
    if ("status" in a) return { ...tregResult(null as any, 0), ok: false, httpStatus: a.status, costMicro: null, ...(a.resumable ? { resumable: true } : {}) } as any;
    const from = a.from ?? 0;
    const items = Array.from({ length: a.rows }, (_, i) => ({ id: `r${from + i}`, name: `n${from + i}`, url: `https://r.example/${from + i}`, ok: i < (a.good ?? a.rows) }));
    return tregResult({ items, ...(a.next === undefined ? {} : { has_more: true, next_cursor: a.next }) }, 0.001);
  };
  await runExecution({ store, client: money.client, ownerId: "w", call, recorder: rec.recorder, commit: rec.commit, catalog, driver: { run: async () => { throw new Error("model"); } }, models: { execution: "fixture" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, sandbox, log: () => undefined, reviewCall: async ({ rows }: any) => ({ text: JSON.stringify(Array(rows ?? 0).fill(1)), usage: { input_tokens: 0, output_tokens: 0 } }) } as any, { ...store.missions.get("msn_h")! });
  const mission: any = store.missions.get("msn_h")!;
  return { sent, delivered: mission.delivered_units as number, status: mission.status as string };
}

const sizes = (sent: Array<Record<string, unknown>>, name = "limit") => sent.map((p) => p[name] ?? null);

describe("the run", () => {
  it("sends no size to a per-row tool that reaches its next page", async () => {
    const card = cardOf("fiber-ai.people.search", 50);
    const size = pageSizeInputOf(ep("fiber-ai.people.search"))!.name;
    const out = await run(card, (_p, call) => ({ rows: 25, from: (call - 1) * 25, next: `t${call * 25}` }));
    expect(sizes(out.sent, size)).toEqual([null, null]);
    expect(out.delivered).toBe(50);
  });

  it("sends the position under its own key on page two, never under the size", async () => {
    const card = cardOf("moltsets.companies.search", 50);
    expect(card.stages[0].engine.cursor_param).toBe("offset");
    const out = await run(card, (p) => ({ rows: 25, from: Number(p.offset ?? 0), next: String(Number(p.offset ?? 0) + 25) }));
    expect(out.sent.map((p) => [p.offset ?? null, p.limit ?? null])).toEqual([[null, 25], ["25", 25]]);
    expect(out.delivered).toBe(50);
  });

  // the answer repeats the offset sent: the engine counts the next one itself, and buys it only when this source's good rows pay for it (DT-20270101-engine-offset)
  it.each([["hunter.companies.emails", [null]], ["marketstack.eod", [null, 100]]] as const)("%s: an answer that repeats the offset sent never buys the same rows a third time", async (id, offsets) => {
    const out = await run(cardOf(id, 100), () => ({ rows: 100, good: 5, next: "0" }));
    expect(out.sent.map((p) => p.offset ?? null)).toEqual(offsets);
    expect(out.delivered).toBe(5);
  });

  it.each([400, 402, 422])("asks once more without the size after a %i on page one", async (status) => {
    const out = await run(cardOf("crawl4ai.google.serp.maps", 30), (p) => (p.limit === undefined ? { rows: 20 } : { status }));
    expect(sizes(out.sent)).toEqual([30, null]);
    expect(out.delivered).toBe(20);
  });

  it("then behaves as today when the refusal stays", async () => {
    const out = await run(cardOf("crawl4ai.google.serp.maps", 30), () => ({ status: 400 }));
    expect(sizes(out.sent)).toEqual([30, null, null]);
  });

  it("uses the one repeat there already is after a 500, without the size", async () => {
    const out = await run(cardOf("crawl4ai.google.serp.maps", 30), () => ({ status: 500 }));
    expect(sizes(out.sent)).toEqual([30, null]);
  });

  it("keeps the size on a later page: a refusal there behaves as today", async () => {
    const out = await run(cardOf("moltsets.companies.search", 50), (p) => (p.offset === undefined ? { rows: 25, next: "25" } : { status: 400 }));
    expect(sizes(out.sent)).toEqual([25, 25, 25]);
    expect(out.delivered).toBe(25);
  });

  it("ends a page-numbered source after a refused size, so a restart cannot skip rows", async () => {
    const card = cardOf("coingecko.coins.markets", 100, { page: 1 });
    expect(card.stages[0].engine.cursor_param).toBe("page");
    const out = await run(card, (p) => (p.per_page === undefined ? { rows: 40 } : { status: 400 }));
    expect(out.sent.map((p) => [p.page, p.per_page ?? null])).toEqual([[1, 100], [1, null]]);
    expect(out.delivered).toBe(40);
  });

  it("does not take the primary tool's added size from an alternative", async () => {
    const card = cardOf("moltsets.companies.search", 30);
    const engine = card.stages[0].engine;
    engine.alternatives = [{ endpoint_id: engine.endpoint_id, params: { ...engine.params, query: "beta", limit: 7 }, cursor_param: engine.cursor_param, map_code: engine.map_code, map_file_id: engine.map_file_id }];
    let alternativeCalls = 0;
    const out = await run(card, (p) => (p.query !== "beta" ? { status: 400 } : (alternativeCalls += 1) === 1 ? { status: 400 } : { rows: 7 }));
    expect(out.sent.filter((p) => p.query === "beta").map((p) => [p.offset ?? null, p.limit])).toEqual([[null, 7], [null, 7], [7, 7]]);
    expect(out.delivered).toBe(7);
  });
});

describe("a call that already starts later keeps the source size", () => {
  const id = "crawl4ai.shopify.store.products";
  /** The fake store: the slice at (page - 1) * (limit or 50), and the first row number that slice asked for. */
  function slice(total: number) {
    const starts: number[] = [];
    return {
      starts,
      source(p: Record<string, unknown>) {
        const n = Number(p.limit ?? 50);
        const from = (Number(p.page ?? 1) - 1) * n;
        starts.push(from + 1);
        return { from, rows: Math.max(0, Math.min(n, total - from)) };
      },
    };
  }

  it.each([
    [1, 95, 95, true],
    [2, 95, 45, true],
    [2, 120, 50, false],
    [2, 200, 50, false],
  ] as const)("start %i with %i source rows keeps the first asked row (floor %i)", async (page, total, min, exact) => {
    const card = cardOf(id, 100, { page, store: "shop.example" }, true);
    expect(card.stages[0].engine.params.page).toBe(page);
    expect(card.stages[0].engine.params.limit).toBeUndefined();
    const shop = slice(total);
    const out = await run(card, shop.source);
    if (exact) expect(out.delivered).toBe(min);
    else expect(out.delivered).toBeGreaterThanOrEqual(min);
    expect(shop.starts[0]).toBe(1 + (page - 1) * 50);
  });

  it("sizes the page-1 source and leaves the page-2 source, so no row of the second is skipped", async () => {
    const card = cardOf(id, 200);
    const first = optionOf(id, { page: 1, store: "alpha.example" });
    const second = optionOf(id, { page: 2, store: "beta.example" });
    card.stages[0].engine.sources = [
      { names: ["alpha"], params: first.params },
      { names: ["beta"], params: second.params },
    ];
    const shop = slice(95);
    const out = await run(card, shop.source);
    const alpha = out.sent.filter((p) => p.store === "alpha.example");
    const beta = out.sent.filter((p) => p.store === "beta.example");
    expect(alpha.length).toBeGreaterThan(0);
    expect(beta.length).toBeGreaterThan(0);
    expect(typeof alpha[0].limit).toBe("number");
    expect(beta[0].limit).toBeUndefined();
    expect(beta[0].page).toBe(2);
    const betaStart = shop.starts[out.sent.findIndex((p) => p.store === "beta.example")];
    expect(betaStart).toBe(51);
  });
});

/** The engine alone, over a gateway that answers from the list given. */
async function engineRun(plan: any, answer: (params: Record<string, unknown>, call: number, endpoint: string) => { status: number; resumable?: true } | { rows: number }, staged = false) {
  const store = createMemoryStore();
  const items = await ItemStore.open(store, "msn_h");
  const sent: Array<Record<string, unknown>> = [];
  const limits: Array<number | null> = [];
  const gateway: any = {
    async tregCall(x: any) {
      sent.push({ ...x.params });
      limits.push(x.spend_limit_usd ?? null);
      const a = answer(x.params, sent.length, x.endpoint_id);
      if ("status" in a) return { ok: false, failed: true, http_status: a.status, ...(a.resumable ? { resumable: true } : {}) };
      const id = `call_${String(sent.length).padStart(4, "0")}`;
      const rows = Array.from({ length: a.rows }, (_, i) => ({ id: `${id}-${i}`, name: `Company ${i}`, ok: true }));
      await store.putFile("msn_h", RAW_PATH(id), JSON.stringify({ items: rows }), "application/json");
      return { ok: true, call_id: id, http_status: 200, rows_in_page: rows.length, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "" };
    },
  };
  // a mission of several stages calls through the stage gateway
  const sources = staged ? { call: (c: any) => gateway.tregCall(c), records: () => [], stageSpentUsd: () => 0, stageCapUsedUsd: () => 0 } : undefined;
  await runEngine({ items, store, plan, missionId: "msn_h", gateway, sources, sandbox, addEvent: async () => undefined, now: () => 0, deadlineMs: 10000, sleep: async () => undefined, maxPagesPerStage: 8 } as any);
  return { sent, limits, rows: (key: string) => items.acceptedRows(key).length };
}

// The tool costs 0.0019 USD for a row and gives 10 rows by default: without a size the call may hold 20 times 0.019 USD, and a sized one must hold no more.
it.each([false, true])("lets a sized call hold no more than the same call without the size (stage gateway: %s)", async (staged) => {
  const card = fitPlanPages(cardOf("thecompaniesapi.companies.search", 30), catalog) as any;
  const out = await engineRun(card, (_p, call) => (call === 1 ? { status: 500 } : { rows: 10 }), staged);
  expect(sizes(out.sent, "size")).toEqual([30, null]);
  expect(out.limits[0]).toBeCloseTo(0.38, 6);
  expect(out.limits[1]).toBeNull();
});

it("still has the money for the one repeat after a sized call that failed with its charge unknown", async () => {
  const out = await run(cardOf("thecompaniesapi.companies.search", 30), (_p, call) => (call === 1 ? { status: 500 } : { rows: 10 }));
  expect(sizes(out.sent, "size")).toEqual([30, null]);
  expect(out.delivered).toBe(10);
});

it.each([
  [null, 0.1, 0.1], [0.05, 0.1, 0.05], [0.5, 0.1, 0.1], [0.5, undefined, 0.5], [null, undefined, undefined],
] as Array<[number | null, number | undefined, number | undefined]>)("a stage gateway with cap %s and call limit %s sends %s", async (capUsd, limit, sent) => {
  let got: any;
  const gateway: any = { async tregCall(x: any) { got = x; return { ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 0, has_more: false, next_cursor: null }; } };
  const sources = createSourceGateway({ gateway, scope: { c: { endpointIds: ["a.b"], capUsd } }, budget: { spentUsd: () => 0 } as any, maxCallUsd: () => 0.01 });
  await sources.call({ stageKey: "c", endpoint_id: "a.b", params: {}, ...(limit === undefined ? {} : { spend_limit_usd: limit }) });
  expect(got.spend_limit_usd).toBe(sent);
});

it("asks a job that can be resumed by the same call, size included, also when the resumes run out", async () => {
  const card = fitPlanPages(cardOf("crawl4ai.google.serp.maps", 30), catalog) as any;
  const out = await engineRun(card, () => ({ status: 504, resumable: true }));
  expect(out.sent.length).toBeGreaterThan(2);
  expect(sizes(out.sent).every((size) => size === 30)).toBe(true);
});

it("sizes a promise stage by the promised rows", async () => {
  const card = cardOf("crawl4ai.google.serp.maps", 10);
  card.stages[0].promise_total = 50;
  const out = await run(card, () => ({ rows: 50 }));
  expect(sizes(out.sent)).toEqual([50]);
});

// three parents, one child call each, 30 rows wanted for each: the recipe carries limit 30
function fannedOut(): any {
  const one = cardOf("crawl4ai.google.serp.maps", 30);
  const base = one.stages[0];
  const parent = { ...base, key: "p", deliver: false, planned_rows: 3, expected_rows: 3, engine: { ...base.engine, endpoint_id: "crawl4ai.google.serp.news", params: { query: "a.example" } } };
  const child = { ...base, key: "c", parent_key: "p", planned_rows: 90, expected_rows: 90, per_parent_rows: 30, engine: { ...base.engine, params: {}, parent_binding: { param: "query", from: "name" } } };
  return fitPlanPages({ ...one, stages: [parent, child] }, catalog) as any;
}
const childCalls = (sent: Array<Record<string, unknown>>) => sent.slice(1).map((p) => p.limit ?? null);

it("asks the other parents without the size once it broke a call that then answered without it", async () => {
  const out = await engineRun(fannedOut(), (p, _call, endpoint) => (endpoint === "crawl4ai.google.serp.news" ? { rows: 3 } : p.limit === undefined ? { rows: 20 } : { status: 500 }));
  expect(childCalls(out.sent)).toEqual([30, null, null, null]);
  expect(out.rows("c")).toBe(60);
});

it("keeps the size for the other parents when the call fails with and without it (an unknown parent)", async () => {
  const out = await engineRun(fannedOut(), (p, _call, endpoint) => (endpoint === "crawl4ai.google.serp.news" ? { rows: 3 } : p.query === "Company 0" ? { status: 400 } : { rows: 30 }));
  expect(childCalls(out.sent)).toEqual([30, null, 30, 30]);
});

it("a child refused because of the added size is asked again before it counts as an unknown parent", async () => {
  const one = cardOf("crawl4ai.google.serp.maps", 30);
  const base = one.stages[0];
  const parent = { ...base, key: "p", deliver: false, planned_rows: 1, expected_rows: 1, engine: { ...base.engine, endpoint_id: "crawl4ai.google.serp.news", params: { query: "a.example" } } };
  const child = { ...base, key: "c", parent_key: "p", per_parent_rows: 30, engine: { ...base.engine, params: {}, parent_binding: { param: "query", from: "name" } } };
  const plan = fitPlanPages({ ...one, stages: [parent, child] }, catalog) as any;
  expect(plan.stages[1].engine.params).toEqual({ limit: 30 });
  const out = await engineRun(plan, (p, _call, endpoint) => (endpoint === "crawl4ai.google.serp.news" ? { rows: 1 } : p.limit === undefined ? { rows: 20 } : { status: 400 }));
  expect(out.rows("c")).toBe(20);
});
