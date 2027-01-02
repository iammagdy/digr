// DT-20270102-main-source-first: before the first web search, the source already read is read on while a page is cheap and still adds rows; a stop for money never says the source ran out.
// Fake provider only: the catalog is real, every answer is built here and fetch throws.
import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = ""; });
import { createMemoryStore } from "../agent/src/memoryStore";
import { runEngine } from "../agent/src/engine/run";
import { ItemStore } from "../agent/src/items/itemStore";
import { estimateCallUsd, RAW_PATH } from "../agent/src/gateway";
import { assemblePlan, checkOptions } from "../agent/src/llmPlanner/planner";
import { executionBudgetUsd } from "../src/lib/agentMission/price";
import { loadTregCatalog, CATALOG_PRICE_REV, type CatalogEndpoint } from "../src/lib/treg/catalog";

vi.stubGlobal("fetch", () => { throw new Error("network"); });
const catalog = loadTregCatalog();
const ep = (id: string): CatalogEndpoint => catalog.byId.get(id)!;
const sandbox: any = async (code: string, inputs: any) => ({ ok: true, resultJson: JSON.stringify(new Function("inputs", code)(inputs)), logs: [] });

const MAIN = "harvestapi.linkedin.search.jobs"; // a page costs less than one web credit
const DEAR = "leadmagic.x.jobs-finder"; // a page costs more than one web credit
const WEB = ["contextdev.search", "firecrawl.search"];

/** A card for `count` rows of one tool, built by the planner's own functions. */
function cardOf(id: string, count: number): any {
  const e = ep(id);
  const required = Object.fromEntries(e.inputs.filter((i) => i.required).map((i) => [i.name, /integer|number/.test(String(i.type)) ? 1 : /^array/.test(String(i.type)) ? ["a.example"] : "a.example"]));
  const option: any = checkOptions({ options: [{ endpoint_id: id, params: required }] }, [e], false)[0];
  const step = { key: "items", title_ar: "نتائج", platform: e.platform, capability: e.capability?.trim() ? e.capability : `${e.platform}.other`, parent: null, deliver: true, count: { total: count, per_parent: null, all: false }, source: null, topic: null, search_terms: [], period: null };
  const built = { step, option, mapCode: "return inputs.page.items.filter((r) => r.ok)", columns: [{ key: "name", title_ar: "الاسم" }], carryKeys: [], sampleRows: [{ id: "a", name: "a" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: false, sample: { rowsPerPage: 10, chargedUsd: 0.01, checkedParams: option.params } };
  const plan: any = assemblePlan({ understanding_ar: "طلب عدد", assumptions_ar: [], steps: [step] } as never, [built] as never, [], undefined, [], undefined, catalog);
  return { ...plan, price: { ...plan.price, pricedUnder: CATALOG_PRICE_REV } };
}
/** Adds fallback tools to the card, in order. */
function withAlternatives(card: any, ...ids: string[]) {
  const e = card.stages[0].engine;
  e.alternatives = ids.map((id) => ({ endpoint_id: id, params: WEB.includes(id) ? { query: "x" } : {}, cursor_param: WEB.includes(id) ? null : cardOf(id, 10).stages[0].engine.cursor_param, map_code: e.map_code, map_file_id: e.map_file_id }));
  return card;
}
const main = (id = MAIN) => withAlternatives(cardOf(id, 100), ...WEB);

type Answer = { rows: number; good?: number } | { fail: number } | { refuse: string };
type Script = (tool: string, page: number) => Answer;
/** The real engine and item store on a fake provider. A catalog call costs its estimate, a web call `webUsd`. */
async function run(plan: any, script: Script, o: { webUsd?: number; abortAfter?: number; store?: any; startUsd?: number; deps?: any } = {}) {
  const store = o.store ?? createMemoryStore(); const items = await ItemStore.open(store, "msn_m");
  const calls: string[] = []; let usd = o.startUsd ?? 0; const budget = executionBudgetUsd(plan.price.reservePoints); const first = (o.store ? 5000 : 0);
  let sent = 0;
  const gateway: any = { async tregCall(x: any) {
    const web = WEB.includes(x.endpoint_id);
    const cost = web ? o.webUsd ?? 0.005 : estimateCallUsd(ep(x.endpoint_id), x.params, catalog);
    if (usd + cost > budget + 1e-9) return { ok: false, refused: "over_budget", call_id: "", message: "" };
    // harvest takes a page number; the dear tool counts pages by `page` too
    const page = Number(x.params.page ?? 1);
    const name = web ? `web${WEB.indexOf(x.endpoint_id) + 1}` : `${x.endpoint_id.split(".")[0]}:${x.params.q ?? ""}${page}`;
    calls.push(name); sent += 1;
    const a = script(web ? name : x.endpoint_id, page);
    if ("refuse" in a) return { ok: false, refused: a.refuse, call_id: "", message: "" };
    if ("fail" in a) return { ok: false, http_status: a.fail, call_id: "", message: "" };
    usd += cost; const id = `call_${String(first + sent).padStart(4, "0")}`;
    const rows = Array.from({ length: a.rows }, (_, i) => ({ id: `${name}-${i}`, name: `${name} ${i}`, ok: i < (a.good ?? a.rows) }));
    await store.putFile("msn_m", RAW_PATH(id), JSON.stringify({ items: rows }), "application/json");
    return { ok: true, call_id: id, http_status: 200, rows_in_page: rows.length, has_more: null, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "" };
  } };
  const out = await runEngine({ items, store, plan, missionId: "msn_m", gateway, sandbox, addEvent: async () => undefined, now: () => 0, deadlineMs: 1e9, sleep: async () => undefined, redesignStages: new Set(plan.stages.map((s: any) => s.key)),
    spentUsd: () => usd, shouldStop: () => (o.abortAfter && sent >= o.abortAfter ? "user_stop" : null), ...o.deps } as any);
  return { calls, usd, store, stop: out.stops.items, rows: items.acceptedRows("items").length };
}

/** The main source: `first` good rows of 30 on page 1, then what `later` says for the page. The web gives nothing unless asked to. */
const source = (first: number, later: (page: number) => Answer = () => ({ rows: 30 }), web = 0): Script => (tool, page) =>
  tool.startsWith("web") ? { rows: web } : page === 1 ? { rows: 30, good: first } : later(page);

const H = (...pages: number[]) => pages.map((p) => `harvestapi:${p}`);

describe("the main source is read on before the web", () => {
  it("cheap pages that add rows fill the count and no web search is bought", async () => {
    const r = await run(main(), source(16));
    expect({ calls: r.calls, rows: r.rows, stop: r.stop }).toEqual({ calls: H(1, 2, 3, 4), rows: 100, stop: "target_reached" });
  });
  it("a page that adds no row hands over to the web; the last round takes the rest", async () => {
    const r = await run(main(), source(16, (p) => ({ rows: 30, good: p === 2 ? 0 : 30 })));
    expect({ calls: r.calls, rows: r.rows }).toEqual({ calls: [...H(1, 2), "web1", "web2", ...H(3, 4, 5)], rows: 100 });
  });
  it("a page that fails is asked once", async () => {
    const r = await run(main(), source(16, () => ({ fail: 500 })));
    expect({ calls: r.calls, rows: r.rows, stop: r.stop }).toEqual({ calls: [...H(1, 2), "web1", "web2"], rows: 16, stop: "source_exhausted" });
  });
  it("a job stopped in the old order, after a web search, reads the main pages next and buys none twice", async () => {
    // a funded schedule keeps the old order, so this first run leaves the log the old code left
    const a = await run(main(), source(16), { abortAfter: 2, deps: { fundedCallLimit: 1000 } });
    const b = await run(main(), source(16), { store: a.store, startUsd: a.usd });
    expect([a.calls, b.calls, b.rows]).toEqual([[...H(1), "web1"], H(2, 3, 4), 100]);
  });
  it.each([1, 2, 3])("a job stopped after call %i and resumed makes the same calls as one that never stopped", async (abortAfter) => {
    const a = await run(main(), source(16), { abortAfter });
    const b = await run(main(), source(16), { store: a.store, startUsd: a.usd });
    expect([[...a.calls, ...b.calls], b.rows]).toEqual([H(1, 2, 3, 4), 100]);
  });
});

describe("what keeps its order", () => {
  it("a main page dearer than one web credit waits for the last round", async () => {
    const r = await run(main(DEAR), source(16, () => ({ rows: 30 }), 100));
    expect({ calls: r.calls, rows: r.rows }).toEqual({ calls: ["leadmagic:1", "web1"], rows: 100 });
  });
  it("a fallback tool that is not a web search is asked before any counted page", async () => {
    const r = await run(withAlternatives(cardOf(MAIN, 100), DEAR, WEB[0]), (tool) => tool === MAIN ? { rows: 30, good: 16 } : { rows: 90 });
    expect({ calls: r.calls, rows: r.rows }).toEqual({ calls: ["harvestapi:1", "leadmagic:1"], rows: 100 });
  });
  it("named sources are read first and the web follows as before", async () => {
    const card = withAlternatives(cardOf(MAIN, 90), WEB[0]); const e = card.stages[0].engine;
    e.sources = ["a", "b", "c"].map((s) => ({ names: [s], params: { ...e.params, q: s } }));
    const r = await run(card, (tool) => tool === WEB[0] || tool.startsWith("web") ? { rows: 0 } : { rows: 30, good: 20 });
    expect(r.calls.slice(0, 4)).toEqual(["harvestapi:a1", "harvestapi:b1", "harvestapi:c1", "web1"]); expect(r.rows).toBe(90);
  });
  it("a stage other stages read from asks the web before its own next page", async () => {
    const card = main(); const base = card.stages[0];
    card.stages = [{ ...base, planned_rows: 40, expected_rows: 40 }, { ...base, key: "c", parent_key: "items", per_parent_rows: 1, planned_rows: 40, engine: { ...base.engine, alternatives: undefined, parent_binding: { param: "q", from: "name" } } }];
    const r = await run(card, source(16));
    expect(r.calls.slice(0, 3)).toEqual(["harvestapi:1", "web1", "web2"]);
  });
});

describe("a stop for money says money", () => {
  it.each([
    { when: "the job's rows no longer pay for the next page", card: () => main(DEAR), script: source(2), webUsd: 0.2, calls: ["leadmagic:1", "web1", "web2"], rows: 2 },
    { when: "the call budget refuses the next page", card: () => main(), script: source(16, () => ({ refuse: "over_budget" })), webUsd: 0.005, calls: [...H(1, 2), "web1", "web2", ...H(2)], rows: 16 },
  ])("$when", async ({ card, script, webUsd, calls, rows }) => {
    const r = await run(card(), script, { webUsd });
    expect({ calls: r.calls, rows: r.rows, stop: r.stop }).toEqual({ calls, rows, stop: "budget" });
  });
  it("a source that gave no accepted row is not reported as a money stop, even when the web added rows", async () => {
    const r = await run(main(DEAR), source(0, undefined, 1), { webUsd: 0.2 });
    expect({ calls: r.calls, rows: r.rows, stop: r.stop }).toEqual({ calls: ["leadmagic:1", "web1", "web2"], rows: 2, stop: "source_exhausted" });
  });
});

describe("a later stage and the web keep what they get today", () => {
  it("a job with two delivered stages reads every stage before any counted page", async () => {
    const card = withAlternatives(cardOf(MAIN, 100), WEB[0]); const base = card.stages[0];
    card.stages = [base, { ...base, key: "b", engine: { ...base.engine, params: { ...base.engine.params, q: "b" }, alternatives: undefined } }];
    const r = await run(card, (tool, page) => tool.startsWith("web") ? { rows: 0 } : { rows: 30, good: page === 1 ? 16 : 30 });
    expect(r.calls.slice(0, 4)).toEqual(["harvestapi:1", "web1", "harvestapi:b1", "harvestapi:2"]);
  });
  it("a source that adds one row a page is read ahead to page 25, then the web is asked", async () => {
    const r = await run(main(), source(16, () => ({ rows: 30, good: 1 }), 100));
    expect({ calls: r.calls, rows: r.rows }).toEqual({ calls: [...H(...Array.from({ length: 25 }, (_, i) => i + 1)), "web1"], rows: 100 });
  });
  it("a fallback tool that fails does not use up the read-ahead before the web", async () => {
    const r = await run(withAlternatives(cardOf(MAIN, 100), DEAR, WEB[0]), (tool, page) => tool === MAIN ? { rows: 30, good: page === 1 ? 16 : 30 } : { fail: 500 });
    expect({ calls: r.calls, rows: r.rows }).toEqual({ calls: ["harvestapi:1", "leadmagic:1", "leadmagic:1", ...H(2, 3, 4)], rows: 100 });
  });
});
