// DT-20270101-engine-offset: a tool that takes a page or an offset but names no next one is read on by the engine, in a last round that can only add rows.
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
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { withContractColumns } from "../src/lib/agentMission/taskContracts";
import { loadTregCatalog, CATALOG_PRICE_REV, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { pageRowsFor, pageSizeInputOf, reachesNextPage } from "../src/lib/treg/fitPage";
import { billRowsOf } from "../src/lib/treg/billRows";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => { throw new Error("network"); });
const catalog = loadTregCatalog();
const ep = (id: string): CatalogEndpoint => catalog.byId.get(id)!;

// ---------------------------------------------------------------- the sizes put on a recipe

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

import { executionBudgetUsd } from "../src/lib/agentMission/price";
import { estimateCallUsd } from "../agent/src/gateway";
import { createReviewer } from "../agent/src/review";
import { stageUnitsOf } from "../src/lib/agentMission/stageUnits";
import { computedNext, computedPagePays, isComputedPosition, jobStillPays, stageUnitPoints } from "../agent/src/engine/nextPosition";

// DT-20270101-engine-offset: the engine counts the next page itself when the answer names none, in a last round after every stage, parent, source and fallback. It may only ADD rows to what the job delivers.
const T = "leadmagic.x.jobs-finder", H = "hunter.companies.emails", NEWS = "crawl4ai.google.serp.news";
type Answer = { rows: number; good?: (i: number) => boolean; tag?: string; next?: string; more?: boolean; raw?: (i: number) => any } | { fail: number } | { refuse: string };
type SimOptions = { answer: (p: any, e: string, callOfTool: number) => Answer; mult?: number; judged?: boolean; noSpend?: boolean; store?: any; startUsd?: number; abortAfter?: number; callBase?: number; deps?: any };
/** The real engine and item store on a fake provider. Every call costs the catalog estimate times `mult`; the job's own budget refuses a call above it, as the gateway does. */
async function sim(plan: any, o: SimOptions) {
  const store = o.store ?? createMemoryStore(); const items = await ItemStore.open(store, "msn_h");
  const sent: { e: string; p: any }[] = []; const per: Record<string, number> = {}; let usd = 0; const budget = executionBudgetUsd(plan.price.reservePoints);
  const gateway: any = { async tregCall(x: any) {
    const cost = estimateCallUsd(ep(x.endpoint_id), x.params, catalog) * (o.mult ?? 1);
    if ((o.startUsd ?? 0) + usd + cost > budget + 1e-9) return { ok: false, refused: "over_budget", call_id: "", message: "" };
    sent.push({ e: x.endpoint_id, p: x.params }); const a = o.answer(x.params, x.endpoint_id, per[x.endpoint_id] = (per[x.endpoint_id] ?? 0) + 1);
    if ("refuse" in a) return { ok: false, refused: a.refuse, call_id: "", message: "" };
    if ("fail" in a) return { ok: false, http_status: a.fail, call_id: "", message: "" };
    usd += cost; const id = `call_${String(sent.length + (o.store ? 9000 : 0) + (o.callBase ?? 0)).padStart(4, "0")}`;
    const rows = Array.from({ length: a.rows }, (_, i) => a.raw ? a.raw(i) : { id: `${a.tag}-${i}`, name: `${a.tag} ${i} ${(a.good ?? (() => true))(i) ? "G" : "B"}`, ok: o.judged ? true : (a.good ?? (() => true))(i) });
    await store.putFile("msn_h", RAW_PATH(id), JSON.stringify({ items: rows }), "application/json");
    return { ok: true, call_id: id, http_status: 200, rows_in_page: rows.length, has_more: a.more ?? null, next_cursor: a.next ?? null, shape: null, first_rows: [], warnings: [], saved: "" };
  } };
  const reviewer = o.judged ? createReviewer({ call: async ({ user, rows }: any) => ({ text: JSON.stringify([...String(user).matchAll(/ ([GB])(?=["\s,}|\]]|$)/gm)].slice(-rows).map((m) => m[1] === "G" ? 1 : 0)), usage: { input_tokens: 1, output_tokens: 1 } }), store, missionId: "msn_h", requestText: "x", budgetUsd: 5 } as any) : undefined;
  const out = await runEngine({ items, store, plan, missionId: "msn_h", gateway, sandbox, addEvent: async () => undefined, now: () => 0, deadlineMs: 1e9, sleep: async () => undefined, redesignStages: new Set(plan.stages.map((s: any) => s.key)),
    shouldStop: () => (o.abortAfter && sent.length >= o.abortAfter ? "user_stop" : null), ...(o.noSpend ? {} : { spentUsd: () => (o.startUsd ?? 0) + usd }), ...(reviewer ? { reviewer } : {}), ...o.deps } as any);
  return { sent, usd, store, stops: out.stops, rows: Object.fromEntries(plan.stages.map((s: any) => [s.key, items.acceptedRows(s.key).length])) as Record<string, number> };
}
const at = (p: any): string => String(p.offset ?? p.page ?? "start");
const positions = (sent: { e: string; p: any }[], e: string) => sent.filter((s) => s.e === e).map((s) => s.p.offset ?? s.p.page ?? null);
const firstGood = (n: number, later = 0) => (p: any): Answer => ({ rows: 30, tag: `${p.q ?? ""}@${at(p)}`, good: (i) => i < (at(p) === "start" ? n : later) });
const judge = (card: any) => { card.stages[0].relevance = { subject_ar: "م", terms: ["zzz"], text_columns: ["name"], judge: "model" }; return card; };
const fallback = (card: any, id: string) => { const e = card.stages[0].engine; e.alternatives = [{ endpoint_id: id, params: {}, cursor_param: cardOf(id, 10).stages[0].engine.cursor_param, map_code: e.map_code, map_file_id: e.map_file_id }]; return card; };
const sources = (card: any, n: number) => { const e = card.stages[0].engine; e.sources = Array.from({ length: n }, (_, i) => ({ names: ["s" + i], params: { ...e.params, q: "s" + i } })); return card; };
const family = (tool: string, parents: number, per: number) => { const one = cardOf(tool, parents * per); const base = one.stages[0];
  return { ...one, stages: [{ ...base, key: "p", deliver: false, planned_rows: parents, expected_rows: parents, engine: { ...base.engine, endpoint_id: NEWS, cursor_param: null, params: { query: "x" }, alternatives: undefined } },
    { ...base, key: "c", parent_key: "p", per_parent_rows: per, engine: { ...base.engine, parent_binding: { param: "q", from: "name" } } }] }; };

/** Companies and their decision makers, with the delivery columns that tell settlement which people are decision makers. */
const decisionMakers = (companies: number, per: number) => {
  const card: any = family(H, companies, per); const [p, c] = card.stages;
  Object.assign(p, { title_ar: "شركات", capability: "companies.search", deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }] });
  Object.assign(c, { title_ar: "صناع القرار", capability: "people.search", role_preference: { role: "manager", titles: ["CEO"] }, columns: [{ key: "name", title_ar: "الاسم" }, { key: "title", title_ar: "المسمى الوظيفي" }] });
  Object.assign(c.engine, { params: { limit: 30 }, parent_binding: { param: "domain", from: "name" } });
  card.stages = withContractColumns(card.stages);
  return { ...card, price: { ...card.price, ...repriceStoredPlan(card), pricedUnder: CATALOG_PRICE_REV } };
};
/** A company list: one delivered step of companies with their sites. */
const companyList = (count: number) => {
  const card: any = cardOf(H, count); Object.assign(card.stages[0], { title_ar: "شركات", capability: "companies.search", columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع الإلكتروني" }] });
  return { ...card, price: { ...card.price, ...repriceStoredPlan(card), pricedUnder: CATALOG_PRICE_REV } };
};
/** The whole job on a fake provider and a fake money client: approval, execution, delivery, settlement. */
async function job(plan: any, answer: (e: string, p: any) => any[]) {
  const money = fakeMoneyClient({ balance: 100_000_000 });
  const approved: any = await approveMission(money.client, { id: "msn_h", user_id: USER_ID, plan } as any);
  const store = createMemoryStore();
  store.missions.set("msn_h", newMission({ id: "msn_h", user_id: USER_ID, request_text: "x", plan, status: "executing", worker_id: "w", job_id: approved.jobId, quote_id: approved.quoteId, lease_until: new Date(Date.now() + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints } as any));
  money.bindDeliveryMissions({ get: (i: string) => store.missions.get(i) } as any);
  const rec = fakeRecorder({ dailyCapUsd: 100 }); let calls = 0;
  const call = async (o: any) => { calls += 1; return tregResult({ items: answer(o.endpointId, o.params) }, estimateCallUsd(ep(o.endpointId), o.params, catalog)); };
  await runExecution({ store, client: money.client, ownerId: "w", call, recorder: rec.recorder, commit: rec.commit, catalog, driver: { run: async () => { throw new Error("model"); } }, models: { execution: "fixture" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, sandbox, log: () => undefined } as any, { ...store.missions.get("msn_h")! });
  const billed: any = [...money.jobs.values()][0];
  return { calls, delivered: billed.delivered_units, charged: billed.charged_credits };
}

describe("the position the engine counts", () => {
  const next = (id: string, cursorParam: string, over: any = {}) => computedNext({ endpoint: ep(id), cursorParam, params: {}, cursor: null, rowsBeforeFilter: 30, answerNext: null, hasMore: null, sizeDropped: false, ...over });
  it("an offset grows by the rows read, a page number by one, in the type the input has", () => {
    expect(next(H, "offset")).toEqual({ next: 30, clear: true });
    expect(next(H, "offset", { params: { offset: 0 } })).toEqual({ next: 30, clear: true });
    expect(next(T, "page")).toEqual({ next: 2, clear: true });
    for (const id of ["ad_history", "competitors", "ppc_competitors", "paid_keywords", "ranked_keywords"]) expect(next(`spyfu.google.domain.${id}`, "startingRow", { params: { startingRow: 1 } }).next).toBe(31);
    expect(next("harvestapi.linkedin.profile.search", "page")).toEqual({ next: "2", clear: true });
  });
  it("counts nothing after an empty page, a dropped size, has_more false, or a next the answer named", () => {
    for (const over of [{ rowsBeforeFilter: 0 }, { sizeDropped: true }, { hasMore: false }, { answerNext: "45" }]) expect(next(H, "offset", over).next).toBeNull();
    expect(next("serper.google.serp.reviews", "nextPageToken").next).toBeNull();
  });
  it("a page shorter than the asked size is not the last one: the next position follows the rows read", () => {
    expect(next(H, "offset", { params: { limit: 30 }, rowsBeforeFilter: 29 }).next).toBe(29);
  });
  it.each([
    { source: "holds more", pages: 10, asked: [null, 2, 3, 4, 5], rows: 50 },
    { source: "is finished on page 1", pages: 1, asked: [null, 2], rows: 10 },
    { source: "repeats page 1", pages: 0, asked: [null, 2], rows: 10 },
  ])("a tool asked for 100 rows that gives 10 a page, when it $source", async ({ pages, asked, rows }) => {
    const id = "serper.google.serp.news";
    const r = await sim(cardOf(id, 50, { q: "x", num: 100 }), { answer: (p) => { const page = pages === 0 ? 1 : p.page ?? 1; return { rows: pages !== 0 && page > pages ? 0 : 10, tag: `p${page}` }; } });
    expect(positions(r.sent, id)).toEqual(asked);
    expect(r.rows.items).toBe(rows);
  });
  it("a row count is never a position, and a page number filed under offsets goes up by one", () => {
    expect(isComputedPosition(ep("semrush.google.domain.competitors"), "display_limit")).toBe(false);
    expect(isComputedPosition(ep("dataforseo.x.serp-google-organic-live-advanced"), "max_crawl_pages")).toBe(false);
    expect(next("justoneapi.x.weixin-channels-search-video-v1", "currentPage", { params: { currentPage: 1 } }).next).toBe(2);
  });
});

describe("the last round adds rows", () => {
  it("100 rows from a source of 30 a page, positions sent as numbers", async () => {
    const r = await sim(cardOf(T, 100), { answer: firstGood(30, 30) });
    expect(positions(r.sent, T)).toEqual([null, 2, 3, 4]);
    expect(r.rows.items).toBe(100); expect(r.stops.items).toBe("target_reached");
  });
  it("without the job's own spend the engine never counts a page", async () => {
    expect(positions((await sim(cardOf(T, 100), { noSpend: true, answer: firstGood(30, 30) })).sent, T)).toEqual([null]);
  });
  it("rows with no id of their own count for the stream that brought them", async () => {
    const r = await sim(cardOf(T, 100), { answer: (p) => ({ rows: 30, raw: (i) => ({ url: `https://a.example/${at(p)}/${i}`, name: "n", ok: i % 2 === 0 }) }) });
    expect(r.rows.items).toBe(100); expect(r.sent).toHaveLength(7);
  });
  it("a source that ignores the position is asked twice, never a third time", async () => {
    const r = await sim(cardOf(T, 100), { answer: () => ({ rows: 30, tag: "same" }) });
    expect(r.sent).toHaveLength(2); expect(r.rows.items).toBe(30); expect(r.stops.items).toBe("source_exhausted");
  });
  it("a stopped job goes on from the counted page and buys none twice", async () => {
    const card = cardOf(H, 100, { limit: 30 }); const a = await sim(card, { abortAfter: 2, answer: firstGood(30, 30) }); const b = await sim(card, { store: a.store, startUsd: a.usd, answer: firstGood(30, 30) });
    expect([...positions(a.sent, H), ...positions(b.sent, H)]).toEqual([null, 30, 60, 90]); expect(b.rows.items).toBe(100);
  });
  it.each([2, 4, 6, 9])("a job stopped after call %i over four parents buys no page twice", async (abortAfter) => {
    const answer = (p: any, e: string): Answer => e === NEWS ? { rows: 4, tag: "Co" } : firstGood(15, 8)(p); const card = family(T, 4, 25); const key = (s: any) => JSON.stringify(s);
    const whole = await sim(card, { answer }); const a = await sim(card, { answer, abortAfter }); const b = await sim(card, { answer, store: a.store, startUsd: a.usd });
    expect([...a.sent, ...b.sent].map(key)).toEqual(whole.sent.map(key)); expect(b.rows).toEqual(whole.rows);
  });
  it("a job stopped inside the retry of a bad first page resumes that retry: same calls and same rows as without a stop", async () => {
    const card = family(T, 1, 40); const child = card.stages[1]; fallback({ stages: [child] }, H); child.engine.alternatives[0].parent_binding = { param: "domain", from: "name" };
    const source = () => { let first = true; return (p: any, e: string): Answer => {
      if (e === NEWS) return { rows: 1, tag: "Co" };
      if (e === H) return { rows: 5, tag: "other" };
      if (first) { first = false; return { rows: 30, tag: "bad", good: () => false }; }
      return p.page === undefined ? { rows: 30, tag: "one", next: "2" } : { rows: 10, tag: "two" };
    }; };
    const key = (s: any) => JSON.stringify(s); const resumed = source();
    const whole = await sim(card, { answer: source() }); const a = await sim(card, { answer: resumed, abortAfter: 3 }); const b = await sim(card, { answer: resumed, store: a.store, startUsd: a.usd });
    expect(b.rows.c).toBe(40); expect([...a.sent, ...b.sent].map(key)).toEqual(whole.sent.map(key));
  });
  it("a first call that fails twice, then a stop inside the retry: the resumed job buys no later page twice", async () => {
    const source = () => { let n = 0; return (p: any, e: string): Answer => {
      if (e === NEWS) return { rows: 1, tag: "Co" };
      if ((n += 1) <= 2) return { fail: 500 };
      const page = Number(p.page ?? 1); return { rows: page === 1 ? 30 : 20, tag: `p${page}`, ...(page === 1 ? { next: "2", more: true } : { more: false }) };
    }; };
    const card = family(T, 1, 100); const answer = source();
    const a = await sim(card, { answer, abortAfter: 4 }); const b = await sim(card, { answer, store: a.store, startUsd: a.usd });
    expect(positions([...a.sent, ...b.sent], T).filter((p) => p === "2")).toHaveLength(1); expect(b.rows.c).toBe(50);
  });
  it("a first call that fails twice on a tool that names no next page: stopped at any call and resumed, no later page is bought twice", async () => {
    const source = () => { let failed = 0; return (p: any, e: string): Answer => { if (e === NEWS) return { rows: 1, tag: "Co" }; if (failed < 2) { failed += 1; return { fail: 500 }; } return { rows: 30, tag: `p${p.page ?? 1}` }; }; };
    const card = family(T, 1, 100), later = (sent: { e: string; p: any }[]) => positions(sent, T).filter((p) => p !== null);
    const whole = await sim(card, { answer: source() }); expect(later(whole.sent).length).toBeGreaterThan(1);
    for (let stop = 1; stop < whole.sent.length; stop++) {
      const answer = source(); const a = await sim(card, { answer, abortAfter: stop }); const b = await sim(card, { answer, store: a.store, startUsd: a.usd });
      expect({ stop, later: later([...a.sent, ...b.sent]), rows: b.rows.c }).toEqual({ stop, later: later(whole.sent), rows: whole.rows.c });
    }
  });
  it("a first call that fails twice and its retry brings an empty page: stopped twice and resumed, no later page is bought twice and all 100 rows arrive", async () => {
    const card = family(T, 1, 100); delete card.stages[1].engine.alternatives;
    const asked = (e: string, p: any): number => { const endpoint = ep(e); const b = billRowsOf(endpoint, p); if (b !== null && b >= 1) return Math.floor(b); const i = endpoint.inputs.find((x) => LIMIT_PARAM_NAMES.includes(x.name)); const a = i ? Number(p[i.name]) : NaN; const d = i ? Number(i.default) : NaN; const max = i?.maximum && i.maximum > 0 ? i.maximum : 1e9; return Math.max(1, Math.floor(Math.min(a > 0 ? a : d > 0 ? d : 10, max))); };
    const source = () => { const seen: Record<string, number> = {}; return (p: any, e: string): Answer => {
      if (e === NEWS) return { rows: 1, tag: "Co" };
      const size = asked(e, p); const v = Number(p.page); const start = Number.isFinite(v) ? Math.max(0, (v - 1) * size) : 0; const who = String(p.q ?? "");
      const n = start === 0 ? (seen[who] = (seen[who] ?? 0) + 1) : 4;
      if (n <= 2) return { fail: 500 };
      if (n === 3) return { rows: 0 };
      return { rows: Math.max(0, Math.min(size, 300 - start)), raw: (i) => ({ id: `${who}:${start + i}`, name: `n${start + i}`, ok: true }) };
    }; };
    const answer = source();
    const a = await sim(card, { answer, abortAfter: 1 });
    const b = await sim(card, { answer, abortAfter: 3, store: a.store, startUsd: a.usd });
    const c = await sim(card, { answer, store: b.store, startUsd: a.usd + b.usd, callBase: 9000 });
    const later = positions([...a.sent, ...b.sent, ...c.sent], T).filter((p) => p !== null);
    expect(c.rows.c).toBe(100); expect(new Set(later).size).toBe(later.length); expect(later.length).toBeGreaterThan(1);
  });
  it.each([[21, "as the last company is read in the main round"], [22, "in the counted round"]] as const)("twenty companies, nineteen empty: a job stopped after call %i, %s, and resumed asks no empty company again", async (abortAfter, _when) => {
    const answer = (q: any, e: string): Answer => e === NEWS ? { rows: 20, raw: (i) => ({ id: `co${i}`, name: `co${i}.example`, ok: true }) } : q.domain !== "co19.example" ? { rows: 0 } : { rows: 30, raw: (i) => ({ id: `${at(q)}-${i}`, name: `P ${at(q)} ${i}`, title: "CEO", ok: true }) };
    const card = decisionMakers(20, 100), key = (s: any) => JSON.stringify(s), mult = 0.1; // a call here costs a tenth of its estimate, so the counted pages pay
    const whole = await sim(card, { answer, mult }); const a = await sim(card, { answer, mult, abortAfter }); const b = await sim(card, { answer, mult, store: a.store, startUsd: a.usd });
    expect(positions(whole.sent.slice(21), H).length).toBeGreaterThan(1); expect([...a.sent, ...b.sent].map(key)).toEqual(whole.sent.map(key)); expect(b.rows).toEqual(whole.rows);
  });
});

describe("the last round takes nothing away", () => {
  it("the fallback is asked before any counted page, also on a judged stage", async () => {
    const r = await sim(fallback(judge(cardOf(T, 100)), H), { judged: true, answer: (p, e, n) => e === T ? firstGood(30)(p) : { rows: 20, tag: "f" + n, next: String(n * 20) } });
    expect(r.rows.items).toBe(100); expect(positions(r.sent, T)).toEqual([null]);
  });
  it("every named source of a judged stage is read first", async () => {
    const r = await sim(sources(judge(cardOf(T, 90)), 3), { judged: true, answer: firstGood(20) });
    expect(r.sent.slice(0, 3).map((s) => s.p.q)).toEqual(["s0", "s1", "s2"]); expect(r.rows.items).toBeGreaterThanOrEqual(60);
  });
  it.each([{ fail: 500 }, { fail: 429 }, { refuse: "daily_cap" }, { refuse: "over_budget" }, { refuse: "recording_unavailable" }] as Answer[])("a counted page that answers %o costs no parent its turn, and is asked once", async (bad) => {
    const r = await sim(family(T, 6, 20), { answer: (p, e) => e === NEWS ? { rows: 6, tag: "Co" } : at(p) === "start" ? { rows: 30, tag: p.q, good: (i) => i < 12 } : bad });
    expect(r.rows.c).toBe(72); expect(r.sent.filter((s) => s.e === T).slice(0, 6).every((s) => at(s.p) === "start")).toBe(true);
    expect(new Set(r.sent.map((s) => JSON.stringify(s))).size).toBe(r.sent.length); expect(r.stops.c).toBe("refuse" in bad && bad.refuse === "over_budget" ? "budget" : "source_exhausted");
  });
  it("the next stage is read before the first stage's counted pages", async () => {
    const one = cardOf(T, 60); const second = { ...cardOf(H, 60).stages[0], key: "b" }; const card = { ...one, stages: [one.stages[0], second] };
    const r = await sim(card, { answer: (p, e) => e === T ? firstGood(10, 10)(p) : { rows: 30, tag: "h" + at(p), ...(at(p) === "start" ? { next: "30" } : {}) } });
    expect(r.sent.slice(0, 3).map((s) => s.e)).toEqual([T, H, H]); expect(r.rows.b).toBe(60); expect(positions(r.sent, T).length).toBeGreaterThan(1);
  });
  it("no counted page for a job whose contact steps still need the money, for the model's own stages, for a parent stage or for a stage that is not delivered", async () => {
    const card = cardOf(T, 100); const calls = async (c: any, deps?: any) => positions((await sim(c, { deps, answer: (p, e) => e === NEWS ? { rows: 30, tag: "Co" } : firstGood(30, 30)(p) })).sent, T).filter((v) => v !== null).length;
    expect(await calls({ ...card, contact_steps: [{ key: "x" }] })).toBe(0);
    expect(await calls(card, { onlyStages: new Set(["items"]) })).toBe(0);
    expect(await calls({ ...card, stages: [{ ...card.stages[0], key: "h", deliver: false }, cardOf(H, 100).stages[0]] })).toBe(0);
    const fam: any = family(NEWS, 2, 5); fam.price = card.price; fam.stages[0] = { ...fam.stages[0], deliver: true, planned_rows: 100, engine: { ...card.stages[0].engine } };
    expect(await calls(fam)).toBe(0);
  });
});

describe("the last round is paid by the rows", () => {
  it("no accepted row, no counted page, even on a free tool", async () => {
    expect((await sim(cardOf("hunter.x.discover-companies", 50), { answer: firstGood(0, 30) })).sent).toHaveLength(1);
    expect(computedPagePays({ spentUsd: 0, nextUsd: 0, acceptedRows: 0, unitPricePoints: 10, reservedPoints: 1000, maxChargePoints: 1000 })).toBe(false);
  });
  it("a provider that bills more than the estimate stops the round at 40% of what the rows are charged", async () => {
    const card = cardOf(T, 100); const est = estimateCallUsd(ep(T), {}, catalog);
    for (const mult of [1, 10, 100, 1000]) { const r = await sim(card, { mult, answer: firstGood(10, 1) }); if (r.sent.length > 1) expect(jobStillPays(card, () => r.rows.items, r.usd - est * mult, est * mult) || jobStillPays(card, () => r.rows.items, r.usd - est * mult, est)).toBe(true); }
    expect(jobStillPays(card, () => 10, executionBudgetUsd(card.price.reservePoints), est)).toBe(false);
  });
  it("a card with an estimated people group pays each page with its own group's unit", () => {
    const card = cardOf(H, 50); const people = cardOf(T, 50); const plan: any = { ...card, stages: [{ ...card.stages[0], key: "p" }, { ...people.stages[0], key: "c", parent_key: "p", per_parent_rows: 1, estimated: true }], price: { ...card.price, reservePoints: 1e6, maxChargePoints: 1e6, unitPricePoints: 1e4 } };
    const units = stageUnitsOf(plan)!; expect(units.estimated).not.toBe(units.base);
    expect(stageUnitPoints(plan, "p")).toBe(units.base); expect(stageUnitPoints(plan, "c")).toBe(units.estimated); expect(stageUnitPoints(card, "items")).toBe(card.price.unitPricePoints);
    const most = (stage: string) => { let usd = 0; while (jobStillPays(plan, (k) => (k === stage ? 10 : 0), usd, 0.001)) usd += 0.001; return usd; };
    expect(Math.sign(most("c") - most("p"))).toBe(Math.sign(units.estimated - units.base));
  });
  it("one stream cannot spend what another stream's rows earned", async () => {
    const r = await sim(sources(cardOf(H, 100), 2), { answer: (p) => ({ rows: 30, tag: p.q + at(p), good: (i) => i < (at(p) !== "start" ? 0 : p.q === "s0" ? 30 : 1) }) });
    expect(r.sent.filter((s) => s.p.q === "s0").length).toBeGreaterThan(1); expect(r.sent.filter((s) => s.p.q === "s1")).toHaveLength(1);
  });
  it("people who are not decision makers pay for no counted page: one director in each of six companies costs one page each", async () => {
    const plan = decisionMakers(6, 100);
    const r = await job(plan, (e, p) => e === NEWS ? Array.from({ length: 6 }, (_, i) => ({ id: `co${i}`, name: `co${i}.example`, ok: true }))
      : Array.from({ length: 30 }, (_, i) => ({ id: `${p.domain}-${p.offset ?? 0}-${i}`, name: `n ${i}`, title: p.offset === undefined && i === 0 ? "CEO" : "Accountant", ok: true })));
    expect(r).toEqual({ calls: 7, delivered: 12, charged: 216 });
  });
  it("a company list of copies of one company buys no counted page: only the first copy is charged", async () => {
    const r = await job(companyList(300), (_e, p) => Array.from({ length: p.limit }, (_, i) => ({ id: `${p.offset ?? 0}-${i}`, name: "Alpha Trading", website: "alpha.example", ok: true })));
    expect(r).toEqual({ calls: 1, delivered: 1, charged: 18 });
  });
  it("people found only under copies of one company pay for no counted page", async () => {
    const card: any = family(H, 6, 100); const [p, c] = card.stages;
    Object.assign(p, { title_ar: "شركات", capability: "companies.search", deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "linkedin_url", title_ar: "لينكدإن" }] });
    Object.assign(c, { title_ar: "أشخاص", capability: "people.search", columns: [{ key: "name", title_ar: "الاسم" }] });
    Object.assign(c.engine, { params: { limit: 30 }, parent_binding: { param: "domain", from: "name" } });
    const plan = { ...card, price: { ...card.price, ...repriceStoredPlan(card), pricedUnder: CATALOG_PRICE_REV } };
    const r = await job(plan, (e, q) => e === NEWS ? Array.from({ length: 6 }, (_, i) => ({ id: `co${i}`, name: `co${i}.example`, linkedin_url: "https://www.linkedin.com/company/alpha", ok: true }))
      : q.domain === "co0.example" ? [] : Array.from({ length: 30 }, (_, i) => ({ id: `${q.domain}-${q.offset ?? 0}-${i}`, name: `n ${i}`, ok: true })));
    expect(r).toEqual({ calls: 7, delivered: 0, charged: 0 });
  });
});
