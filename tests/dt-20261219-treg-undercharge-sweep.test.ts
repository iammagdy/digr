import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGateway, estimateCallUsd, tregCallBoundOf } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import type { TregCallOptions, TregCallResult } from "../src/functions/shared/tregClient";
import { EndpointCircuitBreaker, setCircuitBreaker } from "../src/lib/treg/circuitBreaker";
import { callMoneyCapUsd, createJobCallBudget } from "../src/lib/server/callBudget";
import { runLookupAttempt } from "../src/lib/server/adminLookup";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { billItemsCount, billRequestCapUsd, billRowsOf, sealBillRows } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, isCapOnlyEntry, isSellable, SYNCED_PRICE_IDS, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, QUOTE_FLOOR_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { validatePriceSyncFile, type PriceSyncEntry } from "../src/lib/treg/priceSyncFile";
import { declaredFloorRowUsd } from "../src/lib/modelPlanner/pricing";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { DEFAULT_PRICING_BASIS } from "../src/lib/recordPricing";
import { B2_REQUEST_CAP_X, capOnlyEntries, readHoldFixture } from "../scripts/capabilities/request-cap-b2";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";
import { rev9Catalog, REV9_SYNC_FILE } from "./helpers/rev9Catalog";
import { tregHoldUsd, type TregCost } from "./helpers/tregHoldModel";
import { freeBound } from "../agent/src/llmPlanner/planner";
import { isDocumentedFreeEndpoint } from "../agent/src/llmPlanner/catalogView";
import { freeRoutePair } from "./helpers/freeRoutePair";
import { RETIRED_41, undoRetired41 } from "./helpers/retired41";
import { R19_A, R19_B, undoRev19 } from "./helpers/rev19";
import { R20_IDS } from "./helpers/rev20";

/**
 * DT-20261219-treg-undercharge-sweep (Tier A, revision 10; D-0651 / D-0652 / D-0653 / D-0654; CTO O-CODE r1).
 * - Phase B: 113 entries at sinceRev 10 move a TREG price, unit, bill rows, hold, request cap or quote floor.
 * - Phase B2: 622 cap-only entries add `bill.request_cap_x: 1.2` with the price unchanged and no sinceRev (no card re-quotes).
 * - "Before" is origin/main bb6f1e7a (revision 9), rebuilt by tests/helpers/rev9Catalog.ts from that commit's file.
 * Ids are named here only as test pins of the data; no rule in the code names one. 0 USD: a fake TREG answers.
 */
type Entry = PriceSyncEntry & { sinceRev?: number; now?: PriceSyncEntry["now"] & { bill?: Record<string, unknown>; hold_usd?: number; quote_floor?: true } };
type SyncFile = { revision: number; entries: Entry[] };
const SYNC_BYTES = readFileSync("data/treg/price_sync.json");
const SYNC = JSON.parse(SYNC_BYTES.toString("utf8")) as SyncFile;
const REV9 = JSON.parse(readFileSync(REV9_SYNC_FILE, "utf8")) as SyncFile;
const REV9_BY_ID = new Map(REV9.entries.map((e) => [e.id, e]));
const catalog = loadTregCatalog();
const before = rev9Catalog();
const ep = (id: string, c: TregCatalog = catalog) => c.byId.get(id)! as CatalogEndpoint & { inputs: Array<{ name: string; default?: unknown; maximum?: number }> };

const REV10_COSTS = (JSON.parse(readFileSync("tests/fixtures/treg-undercharge-rev10.json", "utf8")) as { costs: Record<string, TregCost> }).costs;
/** OPS-TREG-price-rev12: the revision-10 ids are the 113 of the frozen fixture; the 2 SpyFu competitors rows among them were re-stamped sinceRev 12 (max 550 rows), so they stay in every revision-10 check (the matrix runs them at 550 rows). */
const R10 = SYNC.entries.filter((e) => e.sinceRev === 10 || ((e.sinceRev === 12 || e.sinceRev === 13 || e.sinceRev === 16 || e.sinceRev === 17) && REV10_COSTS[e.id] !== undefined)); // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-1): influencersclub.creators.search and .similar (revision-10 ids, fixture cost blocks kept) are re-stamped sinceRev 16 (a row path paging.limit, max 33), so they stay in every revision-10 check; the matrix stays at 113 ids; OPS-TREG-price-rev13 (A1): findymail.search.domain and .reverse-email (revision-10 ids) were re-stamped sinceRev 13 (price 0.0198 -> 0.049), so they stay in every revision-10 check
const R10_IDS = new Set(R10.map((e) => e.id));
/** OPS-TREG-price-rev16 (D-0810): the 4 revision-16 ids (2 icypeas search, 2 influencersclub); tests/ops-treg-price-rev16.test.ts proves them, so they are counted apart here (the 2 influencersclub ids are also revision-10 ids above). */
const R16_IDS = new Set(SYNC.entries.filter((e) => e.sinceRev === 16).map((e) => e.id));
/** OPS-TREG-price-rev12: the 15 revision-12 ids that were cap-only (B2) entries before: 13 price rises + 2 hold-only ids; tests/ops-treg-price-rev12.test.ts proves them (like R11_IDS, counted apart here). */
const R12_B2_ORIGIN = SYNC.entries.filter((e) => e.sinceRev === 12 && REV10_COSTS[e.id] === undefined);
const R12_B2_ORIGIN_IDS = new Set(R12_B2_ORIGIN.map((e) => e.id));
/** OPS-TREG-cloro-reprice: the 5 Cloro rows of revision 11 (TREG dropped the sync surcharge); tests/ops-treg-cloro-reprice.test.ts proves them. */
const R11_IDS = new Set(SYNC.entries.filter((e) => e.sinceRev === 11).map((e) => e.id));
/** OPS-TREG-price-rev13 (A1, D-0781): the 7 Findymail finder rows of revision 13 (6 at 0.049, phone at 0.49; 2 of them, domain and reverse-email, were cap-only B2 entries before, 5 are new); tests/ops-treg-price-rev13.test.ts proves them, so they are counted apart here like the revision-11 and revision-12 rows. */
const R13_IDS = new Set(SYNC.entries.filter((e) => e.sinceRev === 13).map((e) => e.id));
/** OPS-TREG-price-rev13 (A1): the 2 ids whose customer price moves as a DERIVED effect of A1, with no price_sync entry: employees (a pinned id, one declared correction in catalog.ts, sinceRev 13) and treg.people.phone.find (routed, priced at its worst sibling, which is findymail.search.phone at 0.49). */
const R13_DERIVED_IDS = new Set(["findymail.search.employees", "treg.people.phone.find"]);
const isR13 = (id: string) => R13_IDS.has(id) || R13_DERIVED_IDS.has(id);
/** OPS-TREG-price-rev17 (D-0838): the 29 revision-17 entries (price falls: 13 Context.dev, 4 Context.dev web, 5 Firecrawl, 7 Findymail); tests/ops-treg-price-rev17.test.ts proves them, so they are counted apart here. */
const R17_IDS = new Set([
  ...["ai.products", "ai.query", "fonts", "naics", "retrieve", "retrieve-by-email", "retrieve-by-isin", "retrieve-by-name", "retrieve-by-ticker", "retrieve-simplified", "screenshot", "styleguide", "transaction-identifier"].map((s) => `branddev.brand.${s}`),
  ...["crawl", "map", "scrape", "search"].map((s) => `branddev.web.${s}`),
  ...["business-profile", "company", "domain", "name", "phone", "reverse-email"].map((s) => `findymail.search.${s}`),
  "findymail.technologies",
  ...["batch-scrape", "crawl", "map", "scrape", "search"].map((s) => `firecrawl.web.${s}`),
]);
/** OPS-TREG-price-rev17: ids that move with no revision-17 entry: the routed web.map and phone.find, and employees (catalog.ts correction). */
const R17_DERIVED_IDS = new Set(["treg.web.map", "findymail.search.employees", "treg.people.phone.find"]);
const isR17 = (id: string) => R17_IDS.has(id) || R17_DERIVED_IDS.has(id);
// DT-20261229-PRICE-REV18 CHANGED (D-0982): the 25 revision-18 entries and the 2 routed ids that follow them; tests/ops-treg-price-rev18.test.ts proves them.
const R18_IDS = new Set(SYNC.entries.filter((e) => e.sinceRev === 18).map((e) => e.id));
const R18_ROUTED = new Set(["treg.linkedin.post.detail", "treg.linkedin.user.posts"]);
const isR18 = (id: string) => R18_IDS.has(id) || R18_ROUTED.has(id);
/** OPS-TREG-price-rev14 (PART 2, D-0788): the 4 NEW entries of revision 14: the Akta cap-only one (no sinceRev, since 2026-12-23) and the 3 leadsforge ones (sinceRev 14, priced at 0.0245). No hold fixture covers them, so they are outside B2; tests/ops-treg-price-rev14.test.ts proves them, so they are counted apart here like the revision-11, -12 and -13 ids. */
const R14_NEW_IDS = new Set(["akta.companies.enrich", "leadsforge.people.search", "leadsforge.people.search.count", "leadsforge.companies.lookalike.preview"]);
/** OPS-TREG-price-rev14: the DFS serp organic entry was a cap-only B2 entry at revision 10; at revision 14 it carries a price (0.002 -> 0.004, sinceRev 14). It stays in B2_ALL (its published holds are still checked against the new header in T3) and is compared in its cap-only form, like the revision-12 re-stamped ids. */
const R14_B2_ORIGIN = SYNC.entries.filter((e) => e.sinceRev === 14 && !R14_NEW_IDS.has(e.id));
const R14_B2_ORIGIN_IDS = new Set(R14_B2_ORIGIN.map((e) => e.id));
/** OPS-TREG-price-rev14: the 4 ids whose bound or quote move (DFS serp organic and the 3 leadsforge ids). */
const R14_PRICED_IDS = new Set([...R14_B2_ORIGIN_IDS, ...[...R14_NEW_IDS].filter((id) => id.startsWith("leadsforge."))]);
/** OPS-TREG-price-rev15 (D-0796): the 22 DataForSEO per_result ids were cap-only B2 entries at revision 10; at revision 15 they carry a per-item price + call fee + sealed rows (sinceRev 15). They stay in B2_ALL (compared in their cap-only form, like the revision-12 and -14 re-stamped ids) but are no longer cap-only; every move is proven in tests/ops-treg-price-rev15.test.ts. Their frozen published holds (the old flat per-call holds, TREG re-priced them) are replaced there by the new published holds. */
const R15_IDS = new Set(SYNC.entries.filter((e) => e.sinceRev === 15).map((e) => e.id));
// DT-20261230-TREG-DRIFT (revision 19): literal lists. NEW = the 21 ids that get a new row-size entry; MOVED = the ids whose bound or quote revision 19 moves
// (the 20 per-result ids, leadmagic jobs-finder by its new fee and unit, and the 3 routed ids that lose a retired sibling); tests/dt-20261230-treg-drift-rev19.test.ts proves them.
const R19_NEW = new Set(R19_B);
const R19_PER_RESULT = new Set(R19_A);
const R19_MOVED = new Set([...R19_A, "leadmagic.x.jobs-finder", "treg.linkedin.post.comments", "treg.linkedin.post.reactions", "treg.tiktok.search.users"]);
// DT-20270101-PRICE-REV20: the 26 PredictLeads ids and the 2 routed ids priced at their worst sibling move bound and quote; tests/dt-20270101-treg-price-rev20.test.ts proves them.
const R20_MOVED = new Set([...R20_IDS, "treg.companies.jobs.search", "treg.companies.news"]);
/** B2: an entry that declares the cap, outside revisions 9 and 10 (new, or an older entry with the cap merged in). */
const B2_ALL = SYNC.entries.filter((e) => e.now?.bill?.request_cap_x !== undefined && e.sinceRev !== 10 && e.sinceRev !== 9 && e.sinceRev !== 13 && !(e.sinceRev === 12 && REV10_COSTS[e.id] !== undefined) && !R14_NEW_IDS.has(e.id) && !R19_NEW.has(e.id) && e.sinceRev !== 17); // OPS-TREG-price-rev14: the 4 new ids are counted apart; OPS-TREG-price-rev17: the revision-17 ids too
const B2_ALL_IDS = new Set(B2_ALL.map((e) => e.id));
/** OPS-TREG-price-rev12: the B2 entries that are still cap-only (607 of the 622; the other 15 carry a price or a hold now, sinceRev 12). */
const B2 = B2_ALL.filter((e) => e.sinceRev !== 12 && e.sinceRev !== 14 && e.sinceRev !== 15 && e.sinceRev !== 19); // OPS-TREG-price-rev15: the 22 DFS per_result entries (sinceRev 15) are no longer cap-only; OPS-TREG-price-rev14: the DFS serp organic entry (sinceRev 14) is no longer cap-only
const B2_IDS = new Set(B2.map((e) => e.id));
/** The 15 revision-12 ids in the cap-only form they had at revision 11 (was = now, the cap alone), for the generator test. */
const asCapOnly = (e: Entry): Entry => ({ id: e.id, was: e.was, now: { unit: e.was.unit!, usd: e.was.usd!, bill: { request_cap_x: B2_REQUEST_CAP_X } }, since: "2026-12-19" });
/** CTO O-CODE r1 P1-A: taken out of B2 (watch-only). */
const P1A_WATCH = ["blitzapi.people.waterfall-icp", "lusha.companies.search", "lusha.people.search"];
const usdPerPoint = DEFAULT_PRICING_BASIS.creditValueEgp / DEFAULT_PRICING_BASIS.usdToEgp;
const setAt = (p: string, v: unknown): Record<string, unknown> => { const o: Record<string, unknown> = {}; let n = o; const ks = p.split("."); ks.slice(0, -1).forEach((k) => { n = (n[k] = {}) as Record<string, unknown>; }); n[ks.at(-1)!] = v; return o; };
const limitInput = (e: ReturnType<typeof ep>) => e.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));

const route402 = (): TregCallResult => ({ ok: false, httpStatus: 402, tregCallId: "t402", costMicro: 0, latencyMs: 5, data: { error: { code: "route_max_cost" } }, error: "route_max_cost", isRouteMaxCost: true, isPlatformBalanceLow: false });
beforeEach(() => { setCircuitBreaker(new EndpointCircuitBreaker()); for (const m of ["warn", "info", "error", "log"] as const) vi.spyOn(console, m).mockImplementation(() => undefined); });
afterEach(() => { setCircuitBreaker(null); vi.restoreAllMocks(); });

/** A gateway on `cat` with a fake TREG: a header below `holdOf(request)` is a free 402, else the hold is billed. */
function rig(cat: TregCatalog, holdOf: (o: TregCallOptions) => number, moneyUsd = 50) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 1000 });
  const seen: TregCallOptions[] = [];
  const client = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const call = vi.fn(async (o: TregCallOptions) => {
    seen.push(o);
    const hold = holdOf(o);
    if (!(Number(o.routeMaxCostUsd) >= hold - 1e-9)) return route402();
    return tregResult([{ name: "A" }], hold);
  });
  const budget = createJobCallBudget({ ceilingUsd: moneyUsd, spentUsd: 0 });
  const gateway = createGateway({ store, client, missionId: "m1", userId: USER_ID, jobId: "j1", phase: "execution", access: NOT_ADMIN, catalog: cat, budget, recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } } as never);
  return { gateway, seen, rec };
}

/** Every required input filled from the registry's own example (else its first enum value, else a value of its type), so the request is complete. */
function requiredOf(e: ReturnType<typeof ep>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of e.inputs as Array<{ name: string; type: string | null; required: boolean; enum: unknown[] | null; example: unknown; default: unknown; minimum: number | null }>) {
    if (!i.required) continue;
    out[i.name] = i.example ?? i.default ?? i.enum?.[0] ?? (i.type === "array" ? ["x"] : i.type === "number" || i.type === "integer" ? Math.max(1, i.minimum ?? 1) : i.type === "boolean" ? true : i.type === "object" ? {} : "x");
  }
  return out;
}
const merge = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === "object" && !Array.isArray(v) && o[k] && typeof o[k] === "object" && !Array.isArray(o[k]) ? merge(o[k] as Record<string, unknown>, v as Record<string, unknown>) : v; return o; };

/** The requests of the matrix: rows absent, then 1, the default and the max at the bill path or page-size input (a counted list: 1 and max items). */
function requestsOf(e: ReturnType<typeof ep>): Array<[string, Record<string, unknown>]> {
  const base = requiredOf(e);
  return rowCasesOf(e).map(([rc, p]) => [rc, merge(base, p)]);
}
function rowCasesOf(e: ReturnType<typeof ep>): Array<[string, Record<string, unknown>]> {
  const rows = e.cost?.bill?.rows;
  const input = limitInput(e);
  const p = rows?.path ?? input?.name;
  if (!p) return [["absent", {}]];
  const max = rows?.max ?? input?.maximum ?? 100;
  const dflt = Number(rows?.default ?? input?.default ?? 10) || 10;
  if (rows?.count === "items") return [["absent", {}], ...[1, max].map((n) => [`${n} items`, setAt(p, Array.from({ length: n }, (_, i) => `v${i}`))] as [string, Record<string, unknown>])];
  return [["absent", {}], ...[...new Set([1, dflt, max])].map((n) => [String(n), setAt(p, n)] as [string, Record<string, unknown>])];
}

describe("D the data: revision 10, the whole file loads, and it is main's file plus the listed changes only", () => {
  it("revision 10, the sha, 841 entries: 113 at sinceRev 10 and 622 cap-only (615 new + 7 merged)", () => {
    expect([CATALOG_PRICE_REV, SYNC.revision, SYNC.entries.length]).toEqual([20, 20, 971]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 row-size entries. Earlier: DT-20261229-RETIRED-41: +40 withdrawal-only entries (count only). Earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17, +15 entries (stamp and count only for this assertion); OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result ids: per item + call fee + sealed rows, sinceRev 15), the entry count stays 855; OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14; the entry count 851 -> 855); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11, 846 entries (+ 5 Cloro rows at sinceRev 11)
    expect(createHash("sha256").update(SYNC_BYTES).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(R10).toHaveLength(113); // OPS-TREG-price-rev12: 111 at sinceRev 10 + the 2 SpyFu rows re-stamped sinceRev 12
    expect(B2_ALL).toHaveLength(615); // OPS-TREG-price-rev17 CHANGED: 622 -> 615 (revision-17 ids counted apart; new-in-B2 615 -> 608, cap-only 584 -> 577); OPS-TREG-price-rev12: 607 still cap-only + 15 that carry a rev-12 price or hold
    expect(B2_ALL.filter((e) => !REV9_BY_ID.has(e.id))).toHaveLength(608);
    expect([B2.length, R12_B2_ORIGIN.length, R14_B2_ORIGIN.length, R15_IDS.size]).toEqual([557, 14, 1, 22]); // DT-20261230-TREG-DRIFT CHANGED: 19 per-result ids and the retired Pinterest entry leave the cap-only group, keywords-for-app leaves the revision-12 group. Earlier: OPS-TREG-price-rev15 CHANGED: 606 -> 584, the 22 DFS per_result entries carry a price now (4th count is new); OPS-TREG-price-rev14 CHANGED: 607 -> 606, the DFS serp organic entry carries a price now (it is the 1 re-stamped revision-14 id that was cap-only)
    expect(SYNC.entries.map((e) => e.id)).toEqual([...SYNC.entries.map((e) => e.id)].sort());
  });
  it("the validator loads the whole file", () => {
    expect(validatePriceSyncFile(structuredClone(SYNC), loadTregPriceBaseline(), PINNED_PRICE_IDS).entries).toHaveLength(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: +21 row-size entries. Earlier: DT-20261229-RETIRED-41: +40 withdrawal-only entries (count only). Earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17: + 15 entries (870); OPS-TREG-price-rev14 (PART 2, D-0788): + 4 new entries (Akta cap-only, 3 leadsforge) (855); OPS-TREG-price-rev13 (A1): + 5 new Findymail rows (851); OPS-TREG-cloro-reprice: + 5 rows of revision 11
  });
  it("every main entry is kept byte for byte, except the 3 re-priced at sinceRev 10 and the 7 that gain only the cap; every new entry is sinceRev 10 or cap-only", () => {
    const entries19Undone = undoRev19(SYNC.entries); // DT-20261230-TREG-DRIFT: revision 19 is undone first
    const now = new Map(entries19Undone.map((e) => [e.id, e]));
    const replaced: string[] = []; const merged: string[] = []; const r16Changed: string[] = []; const r16New: string[] = []; const withdrawalOnly: string[] = [];
    for (const old of REV9.entries) {
      const e = now.get(old.id)!;
      expect(e, old.id).toBeDefined();
      if (JSON.stringify(e) === JSON.stringify(old)) continue;
      if (e.sinceRev === 10) { replaced.push(e.id); continue; }
      if (e.sinceRev === 16) { r16Changed.push(e.id); continue; } // OPS-TREG-price-rev16 (D-0810): the 4 revision-16 entries carry a row bill (paging / pagination path) instead of the cap-only form; pinned exactly below, proven in tests/ops-treg-price-rev16.test.ts
      const { request_cap_x: cap, ...bill } = e.now!.bill!;
      expect(cap, e.id).toBe(B2_REQUEST_CAP_X);
      expect({ ...e, now: { ...e.now, bill: Object.keys(bill).length ? bill : undefined } }, e.id).toEqual({ ...old, now: { ...old.now, bill: old.now?.bill } });
      merged.push(e.id);
    }
    expect(replaced.sort()).toEqual(["blitzapi.companies.search", "blitzapi.companies.tam-by-jobs", "blitzapi.companies.tam-by-people"]);
    expect(merged).toHaveLength(7);
    for (const e of entries19Undone.filter((x) => !REV9_BY_ID.has(x.id))) {
      if (!("now" in e)) { withdrawalOnly.push(e.id); continue; } // DT-20261229-RETIRED-41: a withdrawal carries no price; the list is pinned below
      if (e.sinceRev === 16) { r16New.push(e.id); continue; } // OPS-TREG-price-rev16 (D-0810): the 2 influencersclub entries were new at revision 10 and are re-stamped sinceRev 16 (a row path); pinned exactly below
      if (e.sinceRev === 10 || e.sinceRev === 11 || e.sinceRev === 12 || e.sinceRev === 13 || e.sinceRev === 14 || e.sinceRev === 15 || e.sinceRev === 17 || e.sinceRev === 18 || R14_NEW_IDS.has(e.id)) continue; // OPS-TREG-price-rev15: the 22 DFS per_result entries are sinceRev 15 (proven in tests/ops-treg-price-rev15.test.ts); // OPS-TREG-price-rev14 (PART 2, D-0788): the DFS serp organic entry is sinceRev 14 and the Akta cap-only entry is dated 2026-12-23 (both proven in tests/ops-treg-price-rev14.test.ts); // OPS-TREG-price-rev13 (A1): the 5 new Findymail rows are sinceRev 13; // OPS-TREG-cloro-reprice: revision 11 rows are new priced rows, not cap-only; OPS-TREG-price-rev12: the 15 revision-12 ids were cap-only and now carry a rise or a hold (proven in tests/ops-treg-price-rev12.test.ts)
      expect([e.sinceRev, e.since, e.now!.unit, e.now!.usd], e.id).toEqual([undefined, "2026-12-19", e.was.unit, e.was.usd]);
      expect(e.now!.bill!.request_cap_x, e.id).toBe(B2_REQUEST_CAP_X);
    }
    // DT-20261229-RETIRED-41: exactly the 40 retired ids that had no entry before (the 41st, a Pinterest report, keeps its cap-only entry and only gains `withdrawn`)
    expect(withdrawalOnly.sort()).toEqual(RETIRED_41.filter((id) => id !== "dataforseo.x.business-data-social-media-pinterest-live").sort());
    expect([r16Changed.sort(), r16New.sort()]).toEqual([["icypeas.companies.search", "icypeas.people.search"], ["influencersclub.creators.search", "influencersclub.creators.similar"]]); // OPS-TREG-price-rev16 (D-0810): the 4 revision-16 ids, each proven in tests/ops-treg-price-rev16.test.ts
  });
});

describe("T1 the matrix: every revision-10 id at rows absent / 1 / default / max runs, TREG's hold fits the header, and the customer charge covers what TREG may bill", () => {
  const cells = [...R10_IDS].sort().flatMap((id) => requestsOf(ep(id)).map(([rc, params]) => ({ id, rc, params })));
  it("the fixture holds TREG's cost block of every revision-10 id; the matrix has one cell per request", () => {
    expect(Object.keys(REV10_COSTS).sort()).toEqual([...R10_IDS].sort());
    expect(cells.length).toBe(288); // 113 ids; a repeated 1/default/max value is one cell
  });
  it("0 new refusals: the gateway sends every request with a header >= TREG's hold; the estimate >= the hold wherever a cap applies", async () => {
    const refused: string[] = []; const below: string[] = []; const estBelow: string[] = [];
    for (const { id, rc, params } of cells) {
      const e = ep(id);
      const sent = sealBillRows(e, params) ?? params;
      const dflt = Number(e.cost?.bill?.rows?.default ?? limitInput(e)?.default ?? 10) || 10;
      const hold = tregHoldUsd(REV10_COSTS[id], sent, dflt);
      expect(typeof hold, `${id} ${rc}: ${hold}`).toBe("number");
      const r = rig(catalog, () => hold as number);
      const res = await r.gateway.tregCall({ endpoint_id: id, params });
      if (r.seen.length !== 1 || !(res as { ok?: boolean }).ok) {
        refused.push(`${id} ${rc} ${(res as { refused?: string }).refused}`);
        // refused before any TREG call, and the same way on main: the gateway's own gate, not the price
        const was = rig(before, () => hold as number);
        expect([r.seen.length, (await was.gateway.tregCall({ endpoint_id: id, params }) as { refused?: string }).refused, was.seen.length], id).toEqual([0, (res as { refused?: string }).refused, 0]);
        continue;
      }
      const header = Number(r.seen[0].routeMaxCostUsd);
      if (header + 1e-9 < (hold as number)) below.push(`${id} ${rc} header ${header} < hold ${hold}`);
      const est = estimateCallUsd(e, sent, catalog);
      if (e.cost?.bill?.request_cap_x !== undefined && est + 1e-6 < (hold as number)) estBelow.push(`${id} ${rc}`);
      else if (e.cost?.bill?.request_cap_x === undefined && est + 1e-6 < (hold as number)) estBelow.push(`${id} ${rc} (no cap)`);
    }
    // never called on main or here: crawl4ai job start is a blocked write action; majestic is not offered to the agent
    expect(refused).toEqual(["crawl4ai.web.scrape.job.start absent blocked", "majestic.web.backlinks.summary absent not_sellable", "majestic.web.url.metrics absent not_sellable"]);
    expect(below).toEqual([]);
    // influencersclub: no cap (its page size is not an input, so it is never sealed); TREG holds a 20-row page against our 15-row estimate, and the header (no cap) still covers it
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-1): the 2 "absent (no cap)" ids are gone, influencersclub now declares a row path (paging.limit, default 15, max 33), so the estimate covers TREG's hold in every cell; pinned to exactly []
    expect(estBelow).toEqual([]);
  });
  it("the customer charge for the rows one call delivers >= what TREG may bill for it (min of the header and the hold); majestic has no customer row price (unchanged from main)", async () => {
    const short: string[] = []; const unquoted = new Set<string>();
    for (const { id, rc, params } of cells) {
      const e = ep(id);
      const sent = sealBillRows(e, params) ?? params;
      const dflt = Number(e.cost?.bill?.rows?.default ?? limitInput(e)?.default ?? 10) || 10;
      const hold = tregHoldUsd(REV10_COSTS[id], sent, dflt) as number;
      const ec = expectedCost(e, catalog, undefined);
      if (ec.usdPerItem === null) { unquoted.add(id); continue; }
      const input = limitInput(e);
      const perRecord = ["record", "result", "row", "item"].includes(String(e.cost?.unit));
      const rows = Math.max(1, Math.round(billRowsOf(e, sent) ?? (perRecord ? Number((input && sent[input.name]) ?? input?.default ?? 10) : ec.rowsPerCall)));
      const charge = priceMissionByCode([{ rows, costPerRowUsd: ec.usdPerItem, deliver: true }]).unitPricePoints * rows * usdPerPoint;
      const r = rig(catalog, () => hold);
      await r.gateway.tregCall({ endpoint_id: id, params });
      if (r.seen.length === 0) { expect(id).toBe("crawl4ai.web.scrape.job.start"); continue; } // blocked above, no TREG call
      const bill = Math.min(Number(r.seen[0].routeMaxCostUsd), Math.max(hold, estimateCallUsd(e, sent, catalog)));
      if (charge + 1e-9 < bill) short.push(`${id} ${rc} charge ${charge} < bill ${bill}`);
    }
    expect(short).toEqual([]);
    expect([...unquoted].sort()).toEqual(["majestic.web.backlinks.summary", "majestic.web.url.metrics"]);
    for (const id of unquoted) expect(expectedCost(ep(id, before), before, undefined).usdPerItem, id).toBeNull();
  });
});

describe("T2 the full-catalog diff against main (revision 9): the gateway call bound and the customer quote basis", () => {
  const sellable = catalog.endpoints.filter((e) => isSellable(e.id, catalog)).map((e) => e.id);
  const boundsOf = (c: TregCatalog, id: string) => { const lim = limitInput(ep(id, c)); return [{}, ...(lim ? [1, 10, 100].map((n) => ({ [lim.name]: n })) : [])].map((p) => tregCallBoundOf(id, p, c)); };
  const quoteOf = (c: TregCatalog, id: string) => { const u = expectedCost(ep(id, c), c, undefined).usdPerItem; return u === null ? null : [1, 10, 100].map((rows) => priceMissionByCode([{ rows, costPerRowUsd: u, deliver: true }]).maxChargePoints); };
  const moved = (f: (c: TregCatalog, id: string) => unknown) => sellable.filter((id) => JSON.stringify(f(before, id)) !== JSON.stringify(f(catalog, id)));
  it("the sellable set is main's (nothing disabled or hidden, D-0652): 3263 of 3281 before DT-20261229-RETIRED-41, 3222 after", () => {
    expect(catalog.endpoints.length).toBe(3281);
    // DT-20261229-RETIRED-41: TREG retired 41 tools; they, and nothing else, leave main's sellable set (3263 -> 3222)
    expect(sellable).toHaveLength(3222);
    const mainSellable = before.endpoints.filter((e) => isSellable(e.id, before)).map((e) => e.id);
    expect(mainSellable).toHaveLength(3263);
    expect(mainSellable.filter((id) => !RETIRED_41.includes(id))).toEqual(sellable);
  });
  it("87 ids move the call bound, 57 the quote, 92 in all, every one a revision-10 id or an icypeas search id of revision 16; 3173 are unchanged (B2 included)", () => {
    // OPS-TREG-cloro-reprice: the 5 revision-11 Cloro ids move both the bound and the quote; they are counted apart so the revision-10 counts stay as proven
    const bound0 = moved(boundsOf); const quote0 = moved(quoteOf);
    expect([bound0.filter((id) => R11_IDS.has(id)).sort(), quote0.filter((id) => R11_IDS.has(id)).sort()]).toEqual([[...R11_IDS].sort(), [...R11_IDS].sort()]);
    // OPS-TREG-price-rev12: the 15 revision-12 ids that were cap-only before (13 rises, 2 holds) move their bound or quote too; they are counted apart (every move is checked in tests/ops-treg-price-rev12.test.ts), so the revision-10 counts stay as proven
    // OPS-TREG-price-rev13 (A1, D-0781): the 7 Findymail rows + the 2 derived ids (employees, routed phone.find) are counted apart too (proven in tests/ops-treg-price-rev13.test.ts)
    // OPS-TREG-price-rev14 (PART 2, D-0788): the 4 revision-14 priced ids (DFS serp organic, 3 leadsforge) are counted apart too (proven in tests/ops-treg-price-rev14.test.ts)
    // OPS-TREG-price-rev15 (D-0796): the 22 DFS per_result ids move both the bound and the quote; counted apart too (proven in tests/ops-treg-price-rev15.test.ts)
    const bound = bound0.filter((id) => !R11_IDS.has(id) && !R12_B2_ORIGIN_IDS.has(id) && !isR13(id) && !R14_PRICED_IDS.has(id) && !R15_IDS.has(id) && !isR17(id) && !isR18(id) && !R19_MOVED.has(id) && !R20_MOVED.has(id)); const quote = quote0.filter((id) => !R11_IDS.has(id) && !R12_B2_ORIGIN_IDS.has(id) && !isR13(id) && !R14_PRICED_IDS.has(id) && !R15_IDS.has(id) && !isR17(id) && !isR18(id) && !R19_MOVED.has(id) && !R20_MOVED.has(id));
    const all = new Set([...bound, ...quote]);
    const r12Moved = [...new Set([...bound0, ...quote0])].filter((id) => R12_B2_ORIGIN_IDS.has(id));
    expect(r12Moved.length).toBe(13); // the 13 price rises move the bound or the quote; the 2 hold-only ids (transcript, keywords-for-app) move neither here (their gateway header is pinned in tests/ops-treg-price-rev12.test.ts T5) and stay among the unchanged
    const r13Moved = [...new Set([...bound0, ...quote0])].filter(isR13);
    expect(r13Moved.sort()).toEqual([]); // OPS-TREG-price-rev17 CHANGED (D-0838): Findymail is back at its baseline, so no revision-13 id moves against revision 9; before: the 7 rows + phone.find; OPS-TREG-price-rev13 (A1): the 7 rows and the routed phone.find move the bound and the quote, nothing else; employees is not seen here because rev9Catalog() applies today's catalog.ts corrections, so its 0.049 is on both sides (proven in tests/ops-treg-price-rev13.test.ts)
    const r14Moved = [...new Set([...bound0, ...quote0])].filter((id) => R14_PRICED_IDS.has(id));
    expect(r14Moved.sort()).toEqual([...R14_PRICED_IDS].sort()); // OPS-TREG-price-rev14: DFS serp organic and the 3 leadsforge ids move the bound and the quote, nothing else (the Akta cap-only id moves neither)
    const r17Moved = [...new Set([...bound0, ...quote0])].filter((id) => isR17(id));
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): all 25 ids and the 2 routed ids move the bound or the quote; counted apart (3104 -> 3077).
    const r18Moved = [...new Set([...bound0, ...quote0])].filter(isR18);
    expect(r18Moved.sort()).toEqual([...R18_IDS, ...R18_ROUTED].sort());
    const r15Moved = [...new Set([...bound0, ...quote0])].filter((id) => R15_IDS.has(id));
    expect(r15Moved.sort()).toEqual([...R15_IDS].sort()); // OPS-TREG-price-rev15: the 22 DFS per_result ids move the bound and the quote, nothing else
    expect([bound.length, quote.length, all.size, sellable.length - all.size - R11_IDS.size - r12Moved.length - r13Moved.length - r14Moved.length - r15Moved.length - r17Moved.length - r18Moved.length - R19_MOVED.size - R20_MOVED.size]).toEqual([87, 57, 92, 2984]); // DT-20270101-PRICE-REV20 CHANGED: 28 ids revision 20 moves (26 entries and 2 routed ids) are counted apart, 3012 -> 2984 unchanged. Earlier: DT-20261230-TREG-DRIFT CHANGED: the 24 revision-19 ids move and are counted apart (3036 -> 3012). Earlier: DT-20261229-RETIRED-41: 41 fewer sellable ids (3077 -> 3036). Earlier: OPS-TREG-price-rev17 CHANGED (D-0838): 3119 -> 3104, the revision-17 ids are counted apart; OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-1): 55 -> 57, 90 -> 92, 3121 -> 3119, the 2 influencersclub ids (revision-10 ids) now move the quote and the unchanged set loses the 2 icypeas ids; the bound count 87 is unchanged; OPS-TREG-price-rev15 (D-0796): 3143 -> 3121, the 22 DFS per_result ids moved out of the unchanged set (the first three counts are unchanged); OPS-TREG-price-rev14 (PART 2, D-0788): 3147 -> 3143, the 4 revision-14 priced ids moved out of the unchanged set (the first three counts are unchanged); // OPS-TREG-price-rev13 (A1): 3155 -> 3147, the 8 revision-13 ids moved out of the unchanged set; // OPS-TREG-price-rev12: 3168 -> 3155, the 13 revision-12 rises moved out of the unchanged set (counted apart above)
    expect([...all].filter((id) => !R10_IDS.has(id)).sort()).toEqual(["icypeas.companies.search", "icypeas.people.search"]); // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-1): the 2 icypeas search ids (revision 16, a block of 50 rows) move the quote, so they are the 2 ids beyond the 55 that raise 55 -> 57 and 90 -> 92; every other id is a revision-10 id, as before
    expect([...all].filter((id) => B2_IDS.has(id))).toEqual([]);
  });
  it("every id outside revision 10 and B2 has main's catalog cost byte for byte (no margin raise outside D-0651, D-0653 add.1)", () => {
    const diff = catalog.endpoints.filter((e) => !R20_IDS.includes(e.id) && !R10_IDS.has(e.id) && !R19_PER_RESULT.has(e.id) && !R19_NEW.has(e.id) && e.id !== "dataforseo.x.business-data-social-media-pinterest-live" && !R11_IDS.has(e.id) && !R12_B2_ORIGIN_IDS.has(e.id) && !isR13(e.id) && !R14_PRICED_IDS.has(e.id) && !R14_NEW_IDS.has(e.id) && !R15_IDS.has(e.id) && !R16_IDS.has(e.id) && !isR17(e.id) && !isR18(e.id) && !B2_IDS.has(e.id) && JSON.stringify(e.cost) !== JSON.stringify(ep(e.id, before).cost)).map((e) => e.id); // OPS-TREG-price-rev14 (PART 2, D-0788): the 4 new revision-14 entries and the DFS serp organic price are counted apart (proven in tests/ops-treg-price-rev14.test.ts)
    expect(diff).toEqual([]);
  });
  it("a B2 id keeps main's price and quote; only its bill gains the cap", () => {
    for (const id of B2_IDS) {
      const now = ep(id).cost!; const was = ep(id, before).cost!;
      const { request_cap_x: cap, ...bill } = (now.bill ?? {}) as Record<string, unknown>;
      expect(cap, id).toBe(B2_REQUEST_CAP_X);
      expect({ ...now, bill: Object.keys(bill).length ? bill : undefined }, id).toEqual({ ...was, bill: was.bill });
      expect(quoteOf(catalog, id), id).toEqual(quoteOf(before, id));
    }
  });
});

describe("T3 B2: a normal call that runs today still runs (D-0652)", () => {
  it("every cell of the frozen hold fixture for a B2 id: TREG's hold <= the header the gateway sends", async () => {
    const fx = readHoldFixture();
    const refused: string[] = []; const sameAsMain: string[] = []; let checked = 0;
    // DT-20261230-TREG-DRIFT: the 20 per-result ids are left out (their frozen cells are the old flat price); tests/dt-20261230-treg-drift-rev19.test.ts checks header >= TREG's current hold for each
    for (const id of [...B2_ALL_IDS].filter((x) => !R15_IDS.has(x) && !R19_PER_RESULT.has(x)).sort()) { // OPS-TREG-price-rev15 (D-0796): the 22 DFS per_result ids are checked in tests/ops-treg-price-rev15.test.ts against TREG's NEW published holds (the frozen cells here are the old flat per-call holds, 4 cells each); OPS-TREG-price-rev12: the 15 re-stamped ids stay in this loop, so TREG's published hold is still checked against the new header on the gateway path
      const e = ep(id);
      const lim = limitInput(e);
      for (const [rc, , hold] of fx.candidates[id].cells) {
        if (typeof hold !== "number") continue;
        const params = merge(requiredOf(e), rc === "absent" || !(e.cost?.bill?.rows?.path ?? lim?.name) ? {} : setAt((e.cost?.bill?.rows?.path ?? lim!.name), Number(rc)));
        const r = rig(catalog, () => hold);
        await r.gateway.tregCall({ endpoint_id: id, params });
        checked++;
        if (r.seen.length === 0) {
          // refused before any TREG call: only where main refuses the same request the same way
          const now = (await rig(catalog, () => hold).gateway.tregCall({ endpoint_id: id, params }) as { refused?: string }).refused;
          const was = rig(before, () => hold);
          expect([(await was.gateway.tregCall({ endpoint_id: id, params }) as { refused?: string }).refused, was.seen.length], `${id} ${rc}`).toEqual([now, 0]);
          sameAsMain.push(`${id} ${rc} ${now}`);
        } else if (Number(r.seen[0].routeMaxCostUsd) + 1e-9 < hold) refused.push(`${id} ${rc}`);
      }
    }
    expect(refused).toEqual([]);
    // tinyfish agent run is a blocked action; the leadsforge bulk example (its full list) is over a 50 USD mission on main too
    // D-0828 (O-RETIRED-HOLD-2): dataforseo.x.business-data-social-media-pinterest-live is held (absent upstream), so the gateway refuses it before any TREG call, exactly as it refuses the two ids main refuses
    expect(sameAsMain).toEqual(["dataforseo.x.business-data-social-media-pinterest-live absent blocked", "leadsforge.people.phone.find.bulk absent over_budget", "tinyfish.web.agent.run absent blocked"]);
    expect(checked).toBe(827); // DT-20261230-TREG-DRIFT CHANGED: 862 -> 827 (the cells of the 20 per-result ids). Earlier: OPS-TREG-price-rev17 CHANGED: 875 -> 862 (13 hold cells of revision-17 ids, proven in tests/ops-treg-price-rev17.test.ts); OPS-TREG-price-rev15 CHANGED: 963 -> 875 (the 22 DFS per_result ids x 4 frozen cells move to tests/ops-treg-price-rev15.test.ts); CTO design note 2: 963 published-hold cells over the 622 B2 ids (2 refused before any call, as on main), 0 refused below the real hold
  });
  it("coverage (CTO design note 2): every capped id is checked against a published hold: the revision-10 ones in T1, the B2 ones above, the rest are main's", () => {
    const capped = catalog.endpoints.filter((e) => e.cost?.bill?.request_cap_x !== undefined).map((e) => e.id);
    const r10 = capped.filter((id) => R10_IDS.has(id)); const b2 = capped.filter((id) => B2_ALL_IDS.has(id));
    const r13 = capped.filter((id) => !R10_IDS.has(id) && R13_IDS.has(id)); // OPS-TREG-price-rev13 (A1): the 5 new Findymail rows carry the cap too (the other 2 are revision-10 ids, counted in r10); proven in tests/ops-treg-price-rev13.test.ts
    const r14 = capped.filter((id) => R14_NEW_IDS.has(id)); // OPS-TREG-price-rev14 (PART 2, D-0788): the Akta cap-only entry and the 3 leadsforge entries carry the cap too; proven in tests/ops-treg-price-rev14.test.ts
    const r17 = capped.filter((id) => R17_IDS.has(id) && !R10_IDS.has(id));
    const r19 = capped.filter((id) => R19_NEW.has(id)); // DT-20261230-TREG-DRIFT: the 21 new row-size entries carry the cap too
    const rest = capped.filter((id) => !R10_IDS.has(id) && !B2_ALL_IDS.has(id) && !R13_IDS.has(id) && !R14_NEW_IDS.has(id) && !R17_IDS.has(id) && !R19_NEW.has(id));
    expect([capped.length, r10.length, b2.length, r13.length, r14.length, r17.length, rest.length, r19.length]).toEqual([765, 111, 615, 0, 4, 12, 2, 21]); // DT-20261230-TREG-DRIFT CHANGED: 744 -> 765 (new column). Earlier: OPS-TREG-price-rev17 CHANGED: b2 622 -> 615, r13 5 -> 0, r17 12 (new column); OPS-TREG-price-rev14: 740 -> 744 (the 4 new capped entries; b2 and rest unchanged); OPS-TREG-price-rev13 (A1): 735 -> 740 (the 5 new capped rows)
    for (const id of rest) expect(ep(id, before).cost?.bill?.request_cap_x, `${id} is capped on main already`).toBe(ep(id).cost?.bill?.request_cap_x);
    for (const id of b2) expect(readHoldFixture().candidates[id], id).toBeDefined();
  });
});

describe("T4 counter-cases", () => {
  it("callMoneyCapUsd is main's", () => {
    expect([0, 0.001, 0.0025, 0.299, 1, 10].map(callMoneyCapUsd)).toEqual([0.05, 0.05, 0.05, 5.9799999999999995, 20, 200]);
  });
  it("C6 adminLookup: a capped lookup candidate runs once confirmed, with a header between its unit price and max(cap, call bound)", async () => {
    for (const id of ["getleadsio.people.phone.lookup", "blitzapi.people.phone.reverse", "blitzapi.people.email.reverse", "findymail.search.reverse-email", "companyenrich.people.lookup"]) {
      const e = ep(id);
      expect(e.cost?.bill?.request_cap_x, id).toBe(1.2);
      const usd = Math.max(e.cost!.usd!, 0.001);
      const seen: TregCallOptions[] = [];
      const text = id.includes("phone") ? "+12025550123" : "someone@example.com"; // a US number: the phone services are US-only
      const out = await runLookupAttempt({ client: createMemoryDb(), adminId: "adm-1", text, endpointId: id, confirmedUsd: e.cost!.usd!, call: async (o: TregCallOptions) => { seen.push(o); return { ok: true, httpStatus: 200, tregCallId: "c", costMicro: 1, latencyMs: 1, data: {}, isRouteMaxCost: false, isPlatformBalanceLow: false } as never; }, now: new Date("2026-12-19T10:00:00Z") } as never);
      expect(seen, `${id} ${JSON.stringify(out)}`).toHaveLength(1);
      const header = Number(seen[0].routeMaxCostUsd);
      expect(header, id).toBeGreaterThanOrEqual(usd - 1e-9);
      expect(header, id).toBeLessThanOrEqual(Math.max(billRequestCapUsd(e, usd)!, tregCallBoundUsd(usd)) + 1e-9);
    }
  });
});

describe("T5 the code changes C1-C5", () => {
  it("C1 the v1 worker formula (no rows -> the unit price + fee) is wrong for every capped per-record entry without bill rows; the gateway reads the default page", () => {
    const perRecordNoRows = SYNC.entries.filter((e) => e.now?.bill?.request_cap_x !== undefined && e.now.bill.rows === undefined && ["record", "result", "row", "item"].includes(String(e.now.unit)));
    expect(perRecordNoRows.length).toBeGreaterThan(0);
    for (const e of perRecordNoRows) expect(estimateCallUsd(ep(e.id), {}, catalog), e.id).not.toBe(e.now!.usd);
  });
  it("C2 an absent row field that is not sent drops a null or empty key; a sent field is sealed to its default", () => {
    const icy = ep("icypeas.companies.search");
    expect(icy.cost?.bill?.rows?.send).toBeUndefined();
    expect(sealBillRows(icy, { query: "x", pagination: { size: null } })).toEqual({ query: "x", pagination: {} });
    expect(sealBillRows(icy, { query: "x", pagination: { size: "" } })).toEqual({ query: "x", pagination: {} });
    const sent = ep("blitzapi.companies.search");
    expect(sealBillRows(sent, {})).toEqual({ max_results: 10 });
  });
  it("C4 a comma-separated string counts its non-empty values; an array element holding commas counts 1", () => {
    const id = R10.find((e) => (e.now?.bill?.rows as { count?: string } | undefined)?.count === "items" && String((e.now?.bill?.rows as { path: string }).path).startsWith("symbols"))!.id;
    expect(billItemsCount(ep(id), { symbols: "AAPL,MSFT, ,TSLA" })).toBe(3);
    expect(billItemsCount(ep(id), { symbols: ["AAPL,MSFT"] })).toBe(1);
  });
  it("C3 a list over the max is refused before any call; the trace holds the count, never the values", async () => {
    const id = R10.find((e) => (e.now?.bill?.rows as { count?: string } | undefined)?.count === "items")!.id;
    const p = (ep(id).cost!.bill!.rows!).path;
    const n = ep(id).cost!.bill!.rows!.max + 1;
    const r = rig(catalog, () => 0);
    const res = await r.gateway.tregCall({ endpoint_id: id, params: setAt(p, Array.from({ length: n }, (_, i) => `secret-${i}`)) });
    expect(r.seen).toHaveLength(0);
    expect(JSON.stringify(res)).not.toContain("secret-");
    expect(JSON.stringify(r.rec.rows)).not.toContain("secret-");
  });
  it("C5 the validator: a cheaper per-call price, rows on a per-record -> per-call move and a quote floor that is not `true` or on a per-call unit are refused", () => {
    const baseline = loadTregPriceBaseline();
    const check = (id: string, edit: (e: Entry) => void) => { const copy = structuredClone(SYNC); edit(copy.entries.find((e) => e.id === id)!); return () => validatePriceSyncFile(copy, baseline, PINNED_PRICE_IDS); };
    const overview = "spyfu.google.domain.overview";
    expect(SYNC.entries.find((e) => e.id === overview)!.now).toMatchObject({ unit: "call", usd: 0.02 });
    expect(check(overview, (e) => { e.now!.usd = e.was.usd! / 2; })).toThrow(/invalid price sync/);
    expect(check(overview, (e) => { e.now!.bill = { ...e.now!.bill, rows: { path: "pageSize", default: 10, max: 1000, send: true } }; })).toThrow(/invalid price sync/);
    const floor = R10.find((e) => e.now?.quote_floor === true)!.id;
    expect(check(floor, (e) => { (e.now as Record<string, unknown>).quote_floor = 1; })).toThrow(/invalid price sync/);
    expect(check(overview, (e) => { e.now!.quote_floor = true; })).toThrow(/invalid price sync/);
    const zero = SYNC.entries.find((e) => e.id === "getleadsio.people.phone.lookup")!;
    expect([zero.was.usd, zero.now!.usd]).toEqual([0, 0.002]);
  });
});

function card(endpointId: string, revision: number): PricedPlan {
  const rows = 50; const cost = expectedCost(ep(endpointId, before), before, undefined).usdPerItem ?? 0.001;
  const stages: PricedStage[] = [{ key: "s", title_ar: "بيانات", endpoint_id: endpointId, parent_key: null, expected_rows: rows, planned_rows: rows, measured_cost_per_row_usd: cost, measured_from_calls: [], deliver: true, columns: [], sample_rows: [], measured_by: [] }];
  return { summary_ar: "بيانات", stages, price: { ...priceMissionByCode([{ rows, costPerRowUsd: cost, deliver: true }]), pricedUnder: revision } };
}

describe("T7 old cards", () => {
  it("an unapproved revision-9 card on a revision-10 id -> plan_changed with 0 money calls", async () => {
    for (const id of ["tinyfish.web.search", "blitzapi.people.enrich", "spyfu.google.domain.overview"]) {
      expect(priceChangedSince(catalog).get(id), id).toBe(10);
      const old = card(id, 9);
      expect(planNeedsRequote(old, catalog), id).toBe(true);
      const { client, calls } = fakeMoneyClient();
      expect(await approveMission(client, { plan: old, id: "msn_sweep", user_id: "user_test" }), id).toMatchObject({ ok: false, code: "plan_changed" });
      expect(calls, id).toEqual([]);
    }
  });
  it("a revision-9 card on a B2 id is not re-quoted (no sinceRev); a revision-10 card on a revision-10 id is current", () => {
    for (const id of [...B2_IDS].slice(0, 25)) expect(planNeedsRequote(card(id, 9), catalog), id).toBe(false);
    for (const id of B2_IDS) expect(priceChangedSince(catalog).get(id) ?? 0, id).toBeLessThan(10);
    expect(planNeedsRequote(card("tinyfish.web.search", 10), catalog)).toBe(false);
  });
  it("a card with no revision stamp (the frozen rule of revisions 1 to 3) on a B2 id is not re-quoted: a cap-only entry is not a synced price; every main entry still is", () => {
    const stampless = (id: string) => { const c = card(id, 0); delete (c.price as { pricedUnder?: number }).pricedUnder; return c; };
    const capOnly = SYNC.entries.filter((e) => isCapOnlyEntry(e as never)).map((e) => e.id);
    expect(capOnly.filter((id) => id !== "akta.companies.enrich")).toEqual(B2.filter((e) => !REV9_BY_ID.has(e.id)).map((e) => e.id)); // the 614 new B2 entries, none of main's; OPS-TREG-price-rev14 (PART 2, D-0788): the Akta cap-only entry is the one more cap-only entry (outside B2: no hold fixture), 615 -> 614 because the DFS serp organic entry carries a price now
    for (const id of capOnly) expect(SYNCED_PRICE_IDS.has(id), id).toBe(false);
    for (const e of REV9.entries) expect(SYNCED_PRICE_IDS.has(e.id), e.id).toBe(true);
    for (const id of capOnly.slice(0, 25)) expect(planNeedsRequote(stampless(id), catalog), id).toBe(false);
    expect(planNeedsRequote(stampless("blitzapi.companies.enrich"), catalog)).toBe(true); // merged into an entry main already had: as on main
    expect(isCapOnlyEntry({ was: { unit: "call", usd: 0.01 }, now: { unit: "call", usd: 0.01, bill: { request_cap_x: 1.2 } }, sinceRev: 10 })).toBe(false);
    expect(isCapOnlyEntry({ was: { unit: "call", usd: 0.01 }, now: { unit: "call", usd: 0.02, bill: { request_cap_x: 1.2 } } })).toBe(false);
    expect(isCapOnlyEntry({ was: { unit: "call", usd: 0.01 }, now: { unit: "call", usd: 0.01, bill: { request_cap_x: 1.2, rows: { path: "n", default: 1, max: 2 } } } })).toBe(false);
    expect(isCapOnlyEntry({ was: { unit: "call", usd: 0.01 }, now: { unit: "call", usd: 0.01, hold_usd: 0.012, bill: { request_cap_x: 1.2 } } })).toBe(false);
  });
  it("an approved card keeps its price: nothing re-prices a stored approved plan", () => {
    const approved = card("tinyfish.web.search", 9);
    const bytes = JSON.stringify(approved);
    planNeedsRequote(approved, catalog);
    expect(JSON.stringify(approved)).toBe(bytes);
    expect(approved.price.pricedUnder).toBe(9);
  });
});

describe("T8 B2 is the generated rule over the frozen fixture (D-0654, CTO O-CODE r1 P1-A / P1-B)", () => {
  it("the generator over the catalog before B2 gives exactly the 622 B2 entries", () => {
    const preB2: SyncFile = { revision: SYNC.revision, entries: SYNC.entries.flatMap((e) => {
      if (!B2_ALL_IDS.has(e.id)) return [e];
      const old = REV9_BY_ID.get(e.id);
      return old ? [old] : [];
    }) };
    const dir = mkdtempSync(path.join(tmpdir(), "sweep-b2-"));
    writeFileSync(path.join(dir, "price_sync.json"), JSON.stringify(preB2));
    const pre = loadTregCatalog({ syncFile: path.join(dir, "price_sync.json") });
    const generated = capOnlyEntries(pre, preB2.entries, readHoldFixture(), PINNED_PRICE_IDS);
    expect(generated).toEqual(undoRetired41(B2_ALL).map((e) => (e.sinceRev === 12 || e.sinceRev === 14 || e.sinceRev === 15 || e.sinceRev === 19 ? asCapOnly(e) : e))); // OPS-TREG-price-rev15: the 22 DFS per_result entries (sinceRev 15) are compared in their cap-only form too; OPS-TREG-price-rev14: the DFS serp organic entry (sinceRev 14) is compared in its cap-only form too; // OPS-TREG-price-rev12: the 15 re-stamped ids are compared in their revision-11 cap-only form
  });
  it("watch-only: P1-A ids and every id with a hold above 1.2 x its price or a minimum call have no B2 entry", () => {
    for (const id of P1A_WATCH) expect(B2_IDS.has(id), id).toBe(false);
    for (const id of B2_IDS) {
      const c = ep(id).cost!;
      expect(c.min_call_usd ?? 0, id).toBe(0);
      if (typeof c.hold_usd === "number") expect(c.hold_usd, id).toBeLessThanOrEqual(1.2 * c.usd! + 1e-12);
    }
  });
});

describe("T9 C7 the declared quote floor", () => {
  it("QUOTE_FLOOR_IDS holds the 47 price-sync floors, each on a per-record unit; a floor prices a stage at least at the declared row rate", () => {
    const floors = SYNC.entries.filter((e) => e.now?.quote_floor === true);
    expect(floors).toHaveLength(47); // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-1): 45 -> 47, the 2 icypeas search ids declare quote_floor
    for (const e of floors) {
      expect(QUOTE_FLOOR_IDS.has(e.id), e.id).toBe(true);
      expect(declaredFloorRowUsd(e.id, 100, catalog), e.id).toBeGreaterThan(0);
    }
    const other = [...B2_IDS][0];
    expect(QUOTE_FLOOR_IDS.has(other)).toBe(false);
    expect(declaredFloorRowUsd(other, 100, catalog)).toBe(0);
  });
});

describe("T10 tinyfish at revision 10 (CTO design note 1): priced, and never offered as a free route", () => {
  const TINYFISH = ["tinyfish.web.fetch", "tinyfish.web.search", "tinyfish.web.search.news", "tinyfish.web.search.publications"];
  it("each of the 4 is priced 0.00099 (was 0), is not a documented-free endpoint, and no stage on it is free-bound; the free-route suites' pair is chosen from the data and is not tinyfish", () => {
    for (const id of TINYFISH) {
      const e = catalog.byId.get(id)!;
      expect(isSellable(id, catalog), id).toBe(true);
      expect(before.byId.get(id)!.cost!.usd, id).toBe(0);
      expect(e.cost!.usd, id).toBe(0.00099);
      expect(isDocumentedFreeEndpoint(e), id).toBe(false);
      expect(freeBound({ option: { endpoint: e } } as unknown as Parameters<typeof freeBound>[0], catalog), id).toBe(false);
      expect(freeBound({ option: { endpoint: before.byId.get(id)! } } as unknown as Parameters<typeof freeBound>[0], before), `${id} on main`).toBe(true); // it was a free route on main: the change is revision 10's
    }
    const pair = freeRoutePair(catalog);
    expect(pair.free.id.startsWith("tinyfish.")).toBe(false);
    expect(isDocumentedFreeEndpoint(pair.free)).toBe(true);
  });
});
