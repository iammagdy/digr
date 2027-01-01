import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// the client can make 4 requests (the call and 3 key-pool hops), as in tests/dt-20261216-treg-hold-header.test.ts
vi.mock("../src/functions/shared/tregClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/functions/shared/tregClient")>()), maxTregAttempts: (o: { token?: string; singleAttempt?: boolean }) => (o.token || o.singleAttempt ? 1 : 4) }));

import { createGateway, estimateCallUsd, tregCallBoundOf, type Gateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { getValidatedAdditions } from "../src/lib/treg/blockList";
import { loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, SYNCED_PRICE_SINCE } from "../src/lib/treg/catalog";
import { billItemsOverMax, billPathSegments, billProblem, billRowsOf, sealBillRows } from "../src/lib/treg/billRows";
import { validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { callEstimateUsd, declaredRowUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

/**
 * DT-20261218-treg-price-holds (Tier A, D-0649; plan architect/work/DT-20261218-treg-price-holds/PLAN.md §11 P1+P2; Gate 1 r1 GREEN with P1-1, P1-2 and the P2 notes folded in).
 * TREG holds unit price x the rows the request reserves (rounded up to whole blocks) + a call fee. The bill is catalog data (price_sync `now.bill`); the gateway seals the request to the rows it priced.
 * The ids below are named ONLY as test pins of the revision-7 data (the code reads no name).
 */
const catalog = loadTregCatalog();
const SERP_TOP = "serpstat.web.site.top_pages"; // page -> row, rows at params.size, default 10, max 1000
const HUNTER = "hunter.companies.emails"; // record, block 10
const LUSHA = "lusha.people.search"; // block 25, no `send` (pagination is not an input: TREG defaults to 25)
const WEIBO = "apify.weibo.search.posts"; // a 0.00005 USD call fee
const BULK = "leadsforge.people.email.find.bulk"; // rows = the people list (count items), max 500
const OPENMART_UNCHANGED = "openmart.companies.search"; // not a revision-7 entry
const SYNC = JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { revision: number; entries: Array<Record<string, any>> };
const REV7 = SYNC.entries.filter((e) => e.sinceRev === 7);
const ep = (id: string) => catalog.byId.get(id)!;
const rowsBill = (rows: Record<string, unknown>) => ({ cost: { bill: { rows } } }) as unknown as Parameters<typeof billRowsOf>[0];

describe("T1 the bill rows: where TREG reads the rows, safely", () => {
  it("a path is 1-4 identifier segments; __proto__, constructor and prototype are refused (P2-1)", () => {
    expect(billPathSegments("params.size")).toEqual(["params", "size"]);
    expect(billPathSegments("a.b.c.d")).toEqual(["a", "b", "c", "d"]);
    for (const bad of ["a.b.c.d.e", "__proto__.x", "params.constructor", "prototype", "a..b", "1a", "", 7, null]) expect(billPathSegments(bad), String(bad)).toBeNull();
  });
  it("rows: the asked value (whole, 1..max), else the default, else max; a bad path or a non-object parent prices max (P2-1)", () => {
    const e = rowsBill({ path: "params.size", default: 10, max: 1000, send: true });
    expect(billRowsOf(e, { params: {} })).toBe(10);
    expect(billRowsOf(e, {})).toBe(10);
    expect(billRowsOf(e, { params: { size: 37.9 } })).toBe(37);
    expect(billRowsOf(e, { params: { size: 5000 } })).toBe(1000);
    expect(billRowsOf(e, { params: { size: 0 } })).toBe(10);
    expect(billRowsOf(e, { params: "size=3" })).toBe(1000);
    expect(billRowsOf(e, { params: [1, 2] })).toBe(1000);
    expect(billRowsOf(e, { params: null })).toBe(1000);
    expect(billRowsOf(rowsBill({ path: "__proto__.size", default: 10, max: 50 }), {})).toBe(50);
    expect(billRowsOf({ cost: {} }, { params: { size: 3 } })).toBeNull();
  });
  it("counted items: the list length (max when the list is empty or missing); a list longer than max is flagged (P2-3)", () => {
    const e = rowsBill({ path: "people", default: null, max: 500, count: "items" });
    expect(billRowsOf(e, { people: [1, 2, 3] })).toBe(3);
    expect(billRowsOf(e, { people: [] })).toBe(500);
    expect(billRowsOf(e, {})).toBe(500);
    expect(billItemsOverMax(e, { people: Array(500).fill(1) })).toBe(false);
    expect(billItemsOverMax(e, { people: Array(501).fill(1) })).toBe(true);
  });
  it("the seal writes the default only when absent and `send` is set, clamps a value above max, never raises one, never mutates the input, and leaves a non-object parent alone", () => {
    const e = rowsBill({ path: "params.size", default: 10, max: 1000, send: true });
    const input = { params: { query: "a.example" } };
    const sealed = sealBillRows(e, input);
    expect(sealed).toEqual({ params: { query: "a.example", size: 10 } });
    expect(input).toEqual({ params: { query: "a.example" } });
    expect(sealBillRows(e, { params: { size: 3 } })).toEqual({ params: { size: 3 } });
    expect(sealBillRows(e, { params: { size: 4000 } })).toEqual({ params: { size: 1000 } });
    expect(sealBillRows(e, { params: { size: 7.5 } })).toEqual({ params: { size: 7 } });
    expect(sealBillRows(e, { params: "x" })).toEqual({ params: "x" });
    expect(sealBillRows(rowsBill({ path: "pagination.size", default: 25, max: 100 }), {})).toEqual({});
    expect(sealBillRows(rowsBill({ path: "pagination.size", default: 25, max: 100 }), { pagination: { size: 400 } })).toEqual({ pagination: { size: 100 } });
    expect(sealBillRows(rowsBill({ path: "__proto__.size", default: 10, max: 50, send: true }), {})).toEqual({});
    expect(({} as Record<string, unknown>).size).toBeUndefined();
  });
});

describe("T2 the estimate is TREG's bill: blocks, the call fee and the call minimum", () => {
  it.each([
    [HUNTER, { domain: "a.example", limit: 1 }, 0.0245], [HUNTER, { domain: "a.example", limit: 10 }, 0.0245], [HUNTER, { domain: "a.example", limit: 11 }, 0.049], [HUNTER, { domain: "a.example" }, 0.0245],
    [LUSHA, {}, 0.1248], [LUSHA, { pagination: { size: 26 } }, 0.2496],
    [WEIBO, {}, 0.05005],
    [SERP_TOP, { params: {} }, 0.005], [SERP_TOP, { params: { size: 3 } }, 0.0015],
    ["crawl4ai.web.crawl", { url: "https://a.example", max_pages: 1 }, 0.0019], ["crawl4ai.web.crawl", { url: "https://a.example", max_pages: 25 }, 0.0125],
  ] as const)("%s %j costs %d USD", (id, params, usd) => {
    expect(estimateCallUsd(ep(id), { ...params }, catalog)).toBeCloseTo(usd, 12);
  });
  it("callEstimateUsd: rows rounded up to whole blocks, plus the fee once a call; no bill = today's path", () => {
    const base = { unit: "record" as const, usd: 0.001, basis: "catalog" as const };
    expect(callEstimateUsd({ ...base, blockRows: 10 }, 1)).toBeCloseTo(0.01, 12);
    expect(callEstimateUsd({ ...base, blockRows: 10 }, 20)).toBeCloseTo(0.02, 12);
    expect(callEstimateUsd({ ...base, blockRows: 10 }, 21)).toBeCloseTo(0.03, 12);
    expect(callEstimateUsd({ ...base, callFeeUsd: 0.004 }, 3)).toBeCloseTo(0.007, 12);
    expect(callEstimateUsd({ unit: "call", usd: 0.01, basis: "catalog", callFeeUsd: 0.004 }, 30)).toBeCloseTo(0.014, 12);
    expect(callEstimateUsd(base, 3)).toBeCloseTo(0.003, 12);
  });
  it("the declared unit cost carries the block, the fee and the sealed rows only where the bill says so", () => {
    expect(unitCost(ep(HUNTER), catalog)).toMatchObject({ unit: "record", usd: 0.00245, blockRows: 10, sealedRows: 10 });
    expect(unitCost(ep(LUSHA), catalog)).toMatchObject({ unit: "record", blockRows: 25 });
    expect(unitCost(ep(LUSHA), catalog)?.sealedRows).toBeUndefined();
    expect(unitCost(ep(WEIBO), catalog)).toMatchObject({ unit: "record", usd: 0.005, callFeeUsd: 0.00005 });
    expect(unitCost(ep(SERP_TOP), catalog)).toMatchObject({ unit: "record", usd: 0.0005, sealedRows: 10 });
    const plain = unitCost(ep(OPENMART_UNCHANGED), catalog)!;
    expect([plain.blockRows, plain.callFeeUsd, plain.sealedRows]).toEqual([undefined, undefined, undefined]);
  });
});

describe("T3 (P1-2) a small card pays TREG's whole sealed first call", () => {
  it.each([[SERP_TOP, 5, 10], [SERP_TOP, 1, 10], [HUNTER, 3, 10], ["openmart.businesses.search", 4, 10], ["predictleads.news.discover", 2, 10]] as const)("%s: a %i-row card is quoted at least the bill of the %i sealed rows", (id, planned, sealed) => {
    const uc = unitCost(ep(id), catalog)!;
    const bill = callEstimateUsd(uc, sealed);
    for (const rpp of [planned, sealed]) expect(declaredRowUsd(ep(id), uc, rpp, planned) * planned, `page ${rpp}`).toBeGreaterThanOrEqual(bill - 1e-12);
  });
  it("from the sealed rows on, the row price is the plain row price (no double charge)", () => {
    const uc = unitCost(ep(SERP_TOP), catalog)!;
    expect(declaredRowUsd(ep(SERP_TOP), uc, 10, 100)).toBeCloseTo(0.0005, 12);
    expect(declaredRowUsd(ep(SERP_TOP), uc, 50, 100)).toBeCloseTo(0.0005, 12);
  });
});

describe("T4 (P1-1) an unapproved card priced before revision 7 is re-quoted on a changed id; nothing else is", () => {
  const plan = (id: string, pricedUnder: number) => ({ stages: [{ endpoint_id: id }], price: { pricedUnder }, contact_steps: [] }) as never;
  it("every revision-7 sync entry and the crawl correction take effect at 7; no routed parent moves", () => {
    const since = priceChangedSince(catalog);
    const at7 = [...since].filter(([, rev]) => rev === 7).map(([id]) => id).sort();
    expect(at7).toEqual([...REV7.map((e) => e.id), "crawl4ai.web.crawl"].sort());
    expect(SYNCED_PRICE_SINCE.filter((s) => s.sinceRev === 7).map((s) => s.id).sort()).toEqual(REV7.map((e) => e.id).sort()); // DT-20261218-treg-rev8-holds: revision 8 adds 3 synced entries at sinceRev 8 (checked in tests/dt-20261218-treg-rev8-holds.test.ts)
    expect(at7.every((id) => catalog.byId.has(id) && !id.startsWith("treg."))).toBe(true);
  });
  it.each([[SERP_TOP, 6, true], [SERP_TOP, 3, true], [SERP_TOP, 7, false], [HUNTER, 6, true], [LUSHA, 6, true], [OPENMART_UNCHANGED, 6, false], [OPENMART_UNCHANGED, 1, false]] as const)("%s priced under %i needs a re-quote: %s", (id, under, want) => {
    expect(planNeedsRequote(plan(id, under), catalog)).toBe(want);
  });
  it("the merge keeps the highest revision per id and ignores an empty synced list", () => {
    expect(priceChangedSince(catalog, [], []).get(SERP_TOP)).toBeUndefined();
    expect(priceChangedSince(catalog, [], [{ id: SERP_TOP, sinceRev: 7, wasUsd: 0.0005 }, { id: SERP_TOP, sinceRev: 5, wasUsd: 0.0005 }]).get(SERP_TOP)).toBe(7);
  });
});

describe("T5 the validator: only TREG's bill shape, only per-call -> per-record with rows, only a real revision", () => {
  const baseline = loadTregPriceBaseline();
  const withEntry = (id: string, edit: (e: Record<string, any>) => void, revision = SYNC.revision) => {
    const copy = structuredClone(SYNC);
    copy.revision = revision;
    edit(copy.entries.find((e) => e.id === id)!);
    return copy;
  };
  const refused = (data: unknown) => expect(() => validatePriceSyncFile(data, baseline, PINNED_PRICE_IDS)).toThrow(/invalid price sync/);
  it("the file on disk (lusha with no `send`) is valid", () => {
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): + 15 new entries (870; count only for this assertion); OPS-TREG-price-rev14 (PART 2, D-0788): + 4 new entries (3 leadsforge, the Akta cap-only one; the DFS serp one is edited in place) (855); OPS-TREG-price-rev13 (A1): + 5 new Findymail rows (851); OPS-TREG-cloro-reprice: + 5 Cloro rows of revision 11 (846); DT-20261218-treg-rev8-holds: + 3 entries of revision 8 (116); DT-20261219-treg-undercharge-sweep: + 113 rows of revision 10 and 622 cap-only rows (7 of them merged into existing rows) = 841
    expect(REV7.find((e) => e.id === LUSHA)!.now.bill.rows.send).toBeUndefined();
  });
  it("refuses a proto path, send:false, call -> record without rows, record -> call, a bad sinceRev and an unknown bill key", () => {
    refused(withEntry(SERP_TOP, (e) => { e.now.bill.rows.path = "params.__proto__"; }));
    refused(withEntry(SERP_TOP, (e) => { e.now.bill.rows.path = "constructor"; }));
    refused(withEntry(LUSHA, (e) => { e.now.bill.rows.send = false; }));
    refused(withEntry(SERP_TOP, (e) => { e.now.bill = { call_fee_usd: 0.0001 }; }));
    refused(withEntry(SERP_TOP, (e) => { delete e.now.bill; }));
    // DT-20261219-treg-undercharge-sweep C5 (iii'): record -> call with no rows is allowed only at a per-call price >= the per-record price; a cheaper per-call price is refused
    refused(withEntry("predictleads.news.discover", (e) => { e.now.unit = "call"; e.now.usd = 0.039; delete e.now.bill; }));
    expect(() => validatePriceSyncFile(withEntry("predictleads.news.discover", (e) => { e.now.unit = "call"; e.now.usd = 0.04; delete e.now.bill; }), baseline, PINNED_PRICE_IDS)).not.toThrow(); // DT-20270101-PRICE-REV20 CHANGED: the boundary price is written out, revision 20 lowers the entry under its 0.04 per-record baseline
    refused(withEntry(SERP_TOP, (e) => { e.sinceRev = 21; })); // DT-20270101-PRICE-REV20 CHANGED: 20 -> 21, the first revision above the file. Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): the file revision is 18 now, so the first future revision is 19; OPS-TREG-price-rev17 (D-0838): the file revision is 17 now, so the first future revision is 18; OPS-TREG-price-rev16 (D-0810): the file revision is 16 now, so the first future revision is 17; OPS-TREG-price-rev15 (D-0796): the file revision is 15 now, so the first future revision is 16; OPS-TREG-price-rev14 (PART 2, D-0788): the file revision is 14 now, so the first future revision is 15; OPS-TREG-price-rev13 (A1, D-0781): the file revision is 13 now, so the first future revision is 14; OPS-TREG-price-rev12: the file revision is 12 now, so the first future revision is 13; OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); the first future revision is 12; DT-20261219-treg-undercharge-sweep: the file revision is 10 now, so the first future revision is 11; DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9): the file revision is 9 now, so the first future revision is 10; DT-20261218-treg-rev8-holds: the file revision is 8 now, so the first future revision is 9
    refused(withEntry(SERP_TOP, (e) => { e.sinceRev = 0; }));
    refused(withEntry(SERP_TOP, (e) => { e.sinceRev = 6.5; }));
    refused(withEntry(SERP_TOP, (e) => { e.now.bill.extra = 1; }));
    refused(withEntry(HUNTER, (e) => { e.now.bill.block = 1; }));
    refused(withEntry(SERP_TOP, (e) => { e.now.bill.rows.path = "nosuchinput.size"; }));
  });
  it("billProblem: send needs a default, items needs no default and no send, a fee is at most 10x the price", () => {
    const inputs = new Set(["limit", "people"]);
    const exact = (v: unknown) => (typeof v === "number" ? v : null);
    expect(billProblem({ rows: { path: "limit", default: 10, max: 50, send: true } }, 0.001, inputs, exact)).toBeNull();
    expect(billProblem({ rows: { path: "limit", default: null, max: 50, send: true } }, 0.001, inputs, exact)).not.toBeNull();
    expect(billProblem({ rows: { path: "people", default: 5, max: 50, count: "items" } }, 0.001, inputs, exact)).not.toBeNull();
    expect(billProblem({ rows: { path: "people", default: null, max: 50, count: "items" } }, 0.001, inputs, exact)).toBeNull();
    expect(billProblem({ call_fee_usd: 0.01 }, 0.001, inputs, exact)).toBeNull();
    expect(billProblem({ call_fee_usd: 0.0101 }, 0.001, inputs, exact)).not.toBeNull();
    expect(billProblem({}, 0.001, inputs, exact)).not.toBeNull();
    expect(billProblem({ rows: { path: "limit", default: 10, max: 10001 } }, 0.001, inputs, exact)).not.toBeNull();
  });
});

/** A gateway on the real catalog (revision 7), a fake TREG that records the request, like tests/dt-20261216-treg-hold-header.test.ts. */
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig(budgetUsd = 5) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (opts: TregCallOptions) => { seen.push(opts); return tregResult([{ name: "A" }], 0.001); });
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase: "execution", access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: budgetUsd, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } });
  return { gateway, seen, call, store };
}
const refusedOf = (res: Awaited<ReturnType<Gateway["tregCall"]>>) => ("refused" in res ? res.refused : null);

describe("T6 the gateway sends exactly the rows it priced (step 4, non-funded only)", () => {
  it("an absent row field is sealed to the default; the call log shows the sealed request; the bound reads the same rows", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: HUNTER, params: { domain: "a.example" } });
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0].params).toMatchObject({ domain: "a.example", limit: 10 });
    const logged = r.store.calls.find((c) => c.endpoint_id === HUNTER)!;
    expect(logged.params_digest).toMatchObject({ domain: "a.example", limit: 10 });
    expect(logged.estimate_usd).toBeCloseTo(0.0245, 12);
    expect(tregCallBoundOf(HUNTER, { domain: "a.example" }, catalog)).toBe(tregCallBoundUsd(0.0245));
    expect(tregCallBoundOf(HUNTER, { domain: "a.example", limit: 11 }, catalog)).toBe(tregCallBoundUsd(0.049));
  });
  it("a value the planner sent is kept (never raised); one above max is clamped", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: HUNTER, params: { domain: "a.example", limit: 3 } });
    await r.gateway.tregCall({ endpoint_id: HUNTER, params: { domain: "a.example", limit: 400 } });
    expect(r.seen.map((s) => s.params?.limit)).toEqual([3, 100]);
  });
  it("lusha (no `send`, `pagination` is not an input): nothing is added, TREG's own 25 is priced (Gate 1 U2)", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: LUSHA, params: { pages: { page: 0 }, filters: { companies: {} }, pagination: { size: 3 } } });
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0].params?.pagination).toBeUndefined();
    expect(r.store.calls.find((c) => c.endpoint_id === LUSHA)!.estimate_usd).toBeCloseTo(0.1248, 12);
  });
  it("a counted list longer than max is refused before any call (P2-3); within max it is sent as is", async () => {
    const r = rig(50);
    const people = (n: number) => Array.from({ length: n }, (_, i) => ({ first_name: `p${i}`, domain: "a.example" }));
    expect(refusedOf(await r.gateway.tregCall({ endpoint_id: BULK, params: { people: people(501) } }))).toBe("missing_params");
    expect(r.call).not.toHaveBeenCalled();
    await r.gateway.tregCall({ endpoint_id: BULK, params: { people: people(2) } });
    expect(r.seen).toHaveLength(1);
    expect((r.seen[0].params?.people as unknown[]).length).toBe(2);
  });
  it("a missing required input is still reported, not hidden by the seal", async () => {
    const r = rig();
    const res = await r.gateway.tregCall({ endpoint_id: SERP_TOP, params: { method: "SerpstatDomainProcedure.getTopPages", id: "1" } });
    expect(refusedOf(res)).toBe("missing_params");
    expect(r.call).not.toHaveBeenCalled();
  });
  it("U4: no billed id is a funded contract, so the funded path (never sealed) cannot meet a bill", () => {
    const funded = getValidatedAdditions().byId;
    expect(REV7.filter((e) => e.now.bill).map((e) => e.id).filter((id) => funded.has(id))).toEqual([]);
  });
});
