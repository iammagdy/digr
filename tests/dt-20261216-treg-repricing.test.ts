import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, isSellable, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, SYNCED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { validatePriceSyncFile, type PriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { stageCostPerRawRowUsd } from "../agent/src/llmPlanner/planner";
import { candidatesFor, capabilityOf, isDocumentedFreeEndpoint } from "../agent/src/llmPlanner/catalogView";
import { estimateCallUsd } from "../agent/src/gateway";
import { callMoneyCapUsd } from "../src/lib/server/callBudget";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { rankEndpoints } from "../src/lib/agentMission/sourceRanking";
import { companyPhoneSourcesOf } from "../src/lib/agentMission/contactFinders";
import { AGENT_PRICING_BASIS } from "../src/lib/agentMission/constants";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { REV9_SYNC_FILE, REV9_SYNC_SHA256 } from "./helpers/rev9Catalog";
import { catalogWithoutRev19, undoRev19 } from "./helpers/rev19";

/**
 * DT-20261216-treg-repricing (D-0639, Gate 1 r1 GREEN, CTO order O-CODE-LA + addendum): catalog price revision 6 raises the stored price of the crawl4ai endpoints whose live TREG price rose (re-read 2026-12-18, 0 USD).
 * 42 of them are price_sync.json entries dated from 2026-12-16 (web.extract.batch at the live 0.0095 USD, CTO decision); the 2 whose revision-5 cards could be charged below cost (Gate 1 P1-1) are declared corrections with sinceRev 6,
 * so such an unapproved card is re-quoted at approval. Everything here is read from the data files: no endpoint id decides a rule in code. No network, no real money.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const DIR = `${process.cwd()}/data/treg/`;
const SYNC_BYTES = readFileSync(`${DIR}price_sync.json`);
const SYNC = JSON.parse(SYNC_BYTES.toString("utf8")) as PriceSyncFile;
// DT-20261218-treg-price-holds (D-0649): the revision-7 entries carry `sinceRev: 7` and are tested in tests/dt-20261218-treg-price-holds.test.ts; this file keeps proving revision 6 alone
const REV6_SYNC = SYNC.entries.filter((e) => e.since >= "2026-12-16" && e.now !== undefined && e.now.usd !== e.was.usd && e.sinceRev === undefined); // DT-20261229-RETIRED-41: a withdrawal-only entry (no `now`) re-prices nothing
/** Addendum 5 (hold-header Gate 1 GREEN): TREG's published one-call hold; DT-20261216-treg-hold-header applies it to the endpoint cost (`cost.hold_usd`). */
// DT-20261219-treg-undercharge-sweep: revision-10 holds are tested in tests/dt-20261219-treg-undercharge-sweep.test.ts
const HOLDS = SYNC.entries.filter((e) => e.now?.hold_usd !== undefined && e.sinceRev !== 10 && e.sinceRev !== 12); // OPS-TREG-price-rev12: the revision-12 holds (transcript 0.095, keywords-for-app 0.132) are checked in tests/ops-treg-price-rev12.test.ts
// The file as origin/main bb6f1e7a shipped it (revision 9); the counts of revisions 2-9 are checked on it
const REV9 = JSON.parse(readFileSync(REV9_SYNC_FILE, "utf8")) as PriceSyncFile;
const REV6_DECLARED = DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 6);
const REV6 = new Map<string, { was: { unit: string | null; usd: number | null }; now: { unit: string | null; usd: number | null } }>([
  ...REV6_SYNC.map((e) => [e.id, { was: e.was, now: e.now! }] as const),
  ...REV6_DECLARED.map((c) => [c.id, { was: { unit: c.was.unit, usd: c.was.usd }, now: { unit: c.now.unit, usd: c.now.usd } }] as const),
]);
type PriceCorrectionRow = { id: string; sinceRev?: number };
const catalog = loadTregCatalog();
/** The same catalog with every revision-6 price set back to its `was` tuple: what revision 5 served. */
const before = (): TregCatalog => {
  const c = loadTregCatalog({ syncFile: `${DIR}price_sync.json` });
  for (const [id, { was }] of REV6) { const e = c.byId.get(id); if (!e) continue; e.cost = { ...e.cost!, unit: was.unit, usd: was.usd }; }
  return c;
};
const BEFORE = before();
// the ids are named here only to pin them; no rule in the code names them
const ZILLOW = "crawl4ai.zillow.property.detail";
const INDEED = "crawl4ai.indeed.search.jobs";
const BATCH = "crawl4ai.web.extract.batch";
const TIKTOK_VIDEOS = "crawl4ai.tiktok.user.videos";
const STRUCTURED = "crawl4ai.web.extract.structured";
/** USD one customer point brings in (the agent's pricing basis). */
const USD_PER_POINT = AGENT_PRICING_BASIS.creditValueEgp / AGENT_PRICING_BASIS.usdToEgp;

const perRow = (cat: TregCatalog, id: string, rowsPerPage: number, rows: number, chargedUsd?: number): number => stageCostPerRawRowUsd(
  { option: { endpoint: cat.byId.get(id)!, params: {}, more: [] }, rowsPerPage, step: {}, ...(chargedUsd !== undefined ? { sample: { rowsPerPage, chargedUsd } } : {}) } as never, cat, rows);
const points = (cat: TregCatalog, id: string, rowsPerPage: number, rows: number, chargedUsd?: number) => priceMissionByCode([{ rows, costPerRowUsd: perRow(cat, id, rowsPerPage, rows, chargedUsd), deliver: true }]).maxChargePoints;

const stage = (endpointId: string, rows: number, usd: number): PricedStage => ({
  key: "rows", title_ar: "النتائج", endpoint_id: endpointId, parent_key: null, expected_rows: rows, planned_rows: rows,
  measured_cost_per_row_usd: usd, measured_from_calls: [], deliver: true, columns: [], sample_rows: [], measured_by: [],
} as unknown as PricedStage);
const card = (endpointId: string, rows: number, usd: number, pricedUnder: number): PricedPlan => {
  const stages = [stage(endpointId, rows, usd)];
  return { summary_ar: "خطة", stages, price: { ...priceMissionByCode(stagePriceInputs(stages, undefined)), pricedUnder } } as PricedPlan;
};

describe("revision 6: the data", () => {
  it("the revision pins move together: CATALOG_PRICE_REV 6, price_sync.json revision 6 and its sha256, the corrections file revision 6", () => {
    expect(CATALOG_PRICE_REV).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649)
    expect(SYNC.revision).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (stamp only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 // DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18 (stamp only);
    expect(createHash("sha256").update(SYNC_BYTES).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(JSON.parse(readFileSync(`${DIR}declared_price_corrections.json`, "utf8")).revision).toBe(6);
  });
  it("44 endpoints change price, all of one provider family, every one a rise; 42 synced and 2 declared (sinceRev 6); the 22 entries of revision 5 are kept unchanged", () => {
    expect(REV6.size).toBe(44);
    expect(REV6_SYNC).toHaveLength(42);
    expect(REV6_DECLARED.map((c) => c.id).sort()).toEqual([INDEED, ZILLOW].sort());
    // DT-20261219-treg-undercharge-sweep: counted on origin/main's revision-9 file; revision 10 adds 113 sinceRev-10 rows and 622 cap-only rows (tests/dt-20261219-treg-undercharge-sweep.test.ts)
    expect(createHash("sha256").update(readFileSync(REV9_SYNC_FILE)).digest("hex")).toBe(REV9_SYNC_SHA256);
    expect(REV9.entries).toHaveLength(116); // 22 of revision 5 + 42 + 2 hold-only entries; + 47 of revision 7 (DT-20261218-treg-price-holds); + 3 of revision 8 (DT-20261218-treg-rev8-holds)
    expect(REV9.entries.filter((e) => e.sinceRev === undefined)).toHaveLength(66);
    expect(new Set([...REV6.keys()].map((id) => id.split(".")[0])).size).toBe(1);
    for (const [id, { was, now }] of REV6) { expect(now.unit, id).toBe(was.unit); expect(now.usd!, id).toBeGreaterThan(was.usd!); }
    for (const c of REV6_DECLARED) { expect(SYNCED_PRICE_IDS.has(c.id)).toBe(false); expect(PINNED_PRICE_IDS.has(c.id)).toBe(true); }
  });
  it("COUNTER 3: the entries and corrections of revisions 2-5 are byte-identical to main (same hashes as before this change)", () => {
    // DT-20261219-treg-undercharge-sweep: hashed on origin/main's revision-9 file; on this branch every older entry is unchanged except the 3 blitzapi rows that revision 10 re-priced
    const older = { revision: 2, entries: REV9.entries.filter((e) => e.since < "2026-12-16") };
    const nowById = new Map(undoRev19(SYNC.entries).map((e) => [e.id, e])); // DT-20261230-TREG-DRIFT: revision 19 undone first
    const moved = older.entries.filter((e) => JSON.stringify(nowById.get(e.id)) !== JSON.stringify(e)).map((e) => e.id);
    expect(moved.sort()).toEqual(["blitzapi.companies.enrich", "blitzapi.companies.search", "blitzapi.companies.tam-by-jobs", "blitzapi.companies.tam-by-people"]);
    for (const id of moved.filter((x) => x !== "blitzapi.companies.enrich")) expect(nowById.get(id)!.sinceRev, id).toBe(10);
    // blitzapi.companies.enrich only gains the cap-only bill (B2): same price, same unit, no revision
    const enrich = nowById.get("blitzapi.companies.enrich")! as PriceSyncFile["entries"][number] & { now: { bill?: Record<string, unknown> } };
    const old = older.entries.find((e) => e.id === "blitzapi.companies.enrich")!;
    expect({ ...enrich, now: { ...enrich.now, bill: undefined } }).toEqual({ ...old, since: enrich.since, now: { ...old.now, bill: undefined } });
    expect(enrich.sinceRev).toBeUndefined();
    expect(createHash("sha256").update(`${JSON.stringify(older, null, 2)}\n`).digest("hex")).toBe("642d5060f102262d342781ff302ecc2eb5e39c97bf402ff96380ac48e12b83b6");
    const corrections = JSON.parse(readFileSync(`${DIR}declared_price_corrections.json`, "utf8")).corrections as PriceCorrectionRow[];
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-2): the 3 limadata corrections of revision 16 are left out too, so the digest stays the old one (744dc0ee...): the corrections of revisions 2-5 and 7 are byte-identical (the new ones are pinned in tests/ops-treg-price-rev16.test.ts T1/T4).
    expect(createHash("sha256").update(JSON.stringify(corrections.filter((c) => c.sinceRev !== 6 && c.sinceRev !== 16))).digest("hex")).toBe("744dc0eebcee8752d0f5c6a6b2a2fef0561e33e120762af25cff0d63b4442832");
  });
  it("MUST 1: every revision-6 endpoint loads at its live price; web.extract.batch at 0.0095 USD", () => {
    for (const [id, { now }] of REV6) expect(catalog.byId.get(id)!.cost, id).toMatchObject({ unit: now.unit, usd: now.usd });
    expect(catalog.byId.get(BATCH)!.cost).toMatchObject({ unit: "call", usd: 0.0095 });
    expect(catalog.byId.get(ZILLOW)!.cost).toMatchObject({ unit: "call", usd: 0.00229 });
    expect(catalog.byId.get(INDEED)!.cost).toMatchObject({ unit: "call", usd: 0.00165 });
  });
  it("addendum 5: three hold entries, each hold above its own price and at most 1 USD; the two hold-only entries move no price; the endpoint cost carries the hold (DT-20261216-treg-hold-header)", () => {
    const holdOf = (e: (typeof HOLDS)[number]) => e.now!.hold_usd!;
    expect(Object.fromEntries(HOLDS.map((e) => [e.id, holdOf(e)]))).toEqual({ [BATCH]: 0.0925, [STRUCTURED]: 0.05, "openrouter.ai-judge.decide": 0.0111 });
    for (const e of HOLDS) {
      expect(holdOf(e), e.id).toBeGreaterThan(e.now!.usd);
      expect(holdOf(e), e.id).toBeLessThanOrEqual(1);
      expect(catalog.byId.get(e.id)!.kind, e.id).toBe("direct");
      expect(catalog.byId.get(e.id)!.cost?.hold_usd, e.id).toBe(holdOf(e));
      if (e.id !== BATCH) { expect(e.now!.usd, e.id).toBe(e.was.usd); expect(catalog.byId.get(e.id)!.cost?.usd, e.id).toBe(e.was.usd); }
    }
  });
  it("MUST 5 (the checker's rules): pinned prices equal the baseline, routed estimates are unchanged, a withdrawal is not sellable", () => {
    const baseline = loadTregPriceBaseline();
    for (const id of PINNED_PRICE_IDS) expect(catalog.byId.get(id)?.cost?.usd, id).toBe(baseline.byId.get(id)?.cost?.usd);
    // OPS-TREG-price-rev17 CHANGED (D-0838): exactly ONE routed estimate moves, treg.web.map 0.005 -> 0.002 (its worst sibling is no longer firecrawl.web.map); treg.people.phone.find is back at the baseline's 0.25 (revision 13 had 0.49), so every other routed estimate is the baseline's
    const movedRouted: string[] = [];
    const before19 = catalogWithoutRev19(); // DT-20261230-TREG-DRIFT CHANGED: revision 19 undone, so this list stays the pre-19 one (its 3 routed moves are pinned in tests/dt-20261230-treg-drift-rev19.test.ts)
    for (const e of baseline.endpoints) if (e.kind === "routed") { if (JSON.stringify(unitCost(before19.byId.get(e.id)!, before19)) !== JSON.stringify(unitCost(e, baseline))) movedRouted.push(e.id); }
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18 moves two more routed estimates up to their worst sibling's live price.
    expect(movedRouted).toEqual(["treg.linkedin.post.detail", "treg.linkedin.user.posts", "treg.web.map"]);
    expect(["treg.linkedin.post.detail", "treg.linkedin.user.posts"].map((id) => unitCost(catalog.byId.get(id)!, catalog)?.usd)).toEqual([0.008, 0.05]);
    expect(unitCost(catalog.byId.get("treg.web.map")!, catalog)).toMatchObject({ usd: 0.002, unit: "call", basis: "routed_worst_sibling" });
    expect(unitCost(baseline.byId.get("treg.web.map")!, baseline)).toMatchObject({ usd: 0.005 });
    expect(unitCost(catalog.byId.get("treg.people.phone.find")!, catalog)).toMatchObject({ usd: 0.25, unit: "call", basis: "routed_worst_sibling" });
    for (const id of catalog.withdrawnIds ?? []) expect(isSellable(id, catalog)).toBe(false);
  });
  it("COUNTER 7: a false `was` price, a pinned id in the file, or a file whose revision disagrees fails to load", () => {
    const baseline = loadTregPriceBaseline();
    const bad = structuredClone(SYNC); bad.entries.find((e) => e.id === BATCH)!.was.usd = 0.004;
    expect(() => validatePriceSyncFile(bad, baseline, PINNED_PRICE_IDS)).toThrow(/baseline differs/);
    const pinned = structuredClone(SYNC); pinned.entries.push({ id: ZILLOW, was: { unit: "call", usd: 0.00015 }, now: { unit: "call", usd: 0.00229 }, since: "2026-12-16" }); pinned.entries.sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(() => validatePriceSyncFile(pinned, baseline, PINNED_PRICE_IDS)).toThrow(/ineligible endpoint/);
    expect(SYNC.revision).toBe(CATALOG_PRICE_REV);
  });
});

describe("revision 6: only these prices move", () => {
  it("COUNTER 1: every unit and call estimate outside the 44 is identical to revision 5, routed rows included; exactly the 44 move", () => {
    const moved: string[] = [];
    for (const e of catalog.endpoints) {
      const b = BEFORE.byId.get(e.id)!;
      const same = JSON.stringify(unitCost(e, catalog)) === JSON.stringify(unitCost(b, BEFORE)) && estimateCallUsd(e, {}, catalog) === estimateCallUsd(b, {}, BEFORE);
      if (!same) moved.push(e.id);
    }
    expect(moved.sort()).toEqual([...REV6.keys()].sort());
  });
  it("COUNTER 2: web.extract.structured stays 0.01 USD with its 0.20 USD call cap; the crawl stays pinned at 0.0005 a page; batch's cap follows its price", () => {
    expect(catalog.byId.get(STRUCTURED)!.cost?.usd).toBe(0.01);
    expect(callMoneyCapUsd(estimateCallUsd(catalog.byId.get(STRUCTURED)!, {}, catalog))).toBeCloseTo(0.2, 9);
    expect(catalog.byId.get(BATCH.replace(/extract\.batch$/, "crawl"))!.cost).toMatchObject({ unit: "result", usd: 0.0005 });
    expect(callMoneyCapUsd(estimateCallUsd(catalog.byId.get(BATCH)!, {}, catalog))).toBeCloseTo(0.19, 9);
  });
  it("COUNTER 4: documented-free endpoints are the same set; a 0 USD per_success route is still not free", () => {
    const free = (c: TregCatalog) => c.endpoints.filter((e) => isDocumentedFreeEndpoint(e)).map((e) => e.id).sort();
    expect(free(catalog)).toEqual(free(BEFORE));
    for (const id of ["treg.web.search", "treg.web.extract"]) { expect(catalog.byId.get(id)!.cost?.usd).toBe(0); expect(isDocumentedFreeEndpoint(catalog.byId.get(id)!)).toBe(false); }
  });
  it("COUNTER 5: the HQ-phone step keeps its first map source at 0.00015 USD (0.825 points a company)", () => {
    const first = (c: TregCatalog) => companyPhoneSourcesOf(c, (id) => isSellable(id, c))[0];
    expect(first(catalog)).toEqual(first(BEFORE));
    expect(first(catalog).usd).toBe(0.00015);
  });
  it("COUNTER 6 (P1-2): the planner's candidate order is unchanged in every group; the source ranking moves EXACTLY these 7 groups, each to a now-cheaper source first", () => {
    const groups = new Map<string, [string, string]>();
    for (const e of catalog.endpoints) groups.set(`${e.platform}|${capabilityOf(e)}`, [e.platform, capabilityOf(e)]);
    const NOW = Date.parse("2026-12-16");
    const rank = (c: TregCatalog, p: string, cap: string) => rankEndpoints(c.endpoints.filter((e: CatalogEndpoint) => e.platform === p && capabilityOf(e) === cap), c, new Map(), NOW).ranked.map((r) => r.id);
    const movedRank: Record<string, string[]> = {};
    for (const [key, [p, cap]] of groups) {
      expect(candidatesFor(catalog, null, p, cap, 50).map((x) => x.id), key).toEqual(candidatesFor(BEFORE, null, p, cap, 50).map((x) => x.id));
      const a = rank(catalog, p, cap), b = rank(BEFORE, p, cap);
      if (JSON.stringify(a) !== JSON.stringify(b)) movedRank[key] = a.slice(0, 3);
    }
    expect(movedRank).toEqual(EXPECTED_RANKING_MOVES);
    // money direction: the source that moved ahead of a repriced one is cheaper per call than it now is
    for (const ids of Object.values(movedRank)) expect(REV6.has(ids[0])).toBe(false);
  });
});

/** Gate 1 r1 P1-2: the first three of every source-ranking group whose order revision 6 changes (sourceRanking.rankEndpoints: candidates.ts, planningBudget.ts, namedRoutes.ts, childSources.ts, peopleCheck.ts). Any other move fails. */
const EXPECTED_RANKING_MOVES: Record<string, string[]> = {
  "google|google.serp.organic": ["litescrape.google.serp.organic", "crawl4ai.google.serp.organic", "anyapi.google.serp.organic"],
  "instagram|instagram.user.profile": ["tikhub.x.instagram-v1-fetch-user-info-by-id", "crawl4ai.instagram.user.profile", "tikhub.instagram.user.profile"],
  // DT-20261229-PRICE-REV18 CHANGED (D-0982): tikhub user-profile is 0.008 USD now (was 0.001), so it is no longer first.
  "linkedin|linkedin.user.profile": ["fetchinio.linkedin.user.profile", "crawl4ai.linkedin.user.profile", "anyapi.linkedin.user.profile"],
  "tiktok|tiktok.user.profile": ["tikhub.x.tiktok-analytics-fetch-creator-info-and-milestones", "tikhub.x.tiktok-app-v3-handler-user-profile", "crawl4ai.tiktok.user.profile"],
  "web|web.extract": ["litescrape.web.fetch", "crawl4ai.web.scrape", "exa.web.contents.get"],
  // DT-20261218-treg-price-holds (revision 7, D-0649): tavily.web.map is billed per result (10 default rows a call, 0.016 USD), so it drops out of the first three
  // OPS-TREG-price-rev17 (D-0838): firecrawl.web.map 0.005 -> 0.001 and the routed treg.web.map 0.005 -> 0.002 move up into the first three; anyapi.web.map stays first
  "web|web.map": ["anyapi.web.map", "firecrawl.web.map", "treg.web.map"],
  "web|web.search": ["search1api.web.search.crawl", "perplexity.web.search.fast", "serper.web.search"],
};

describe("revision 6: customer points", () => {
  it("MUST 1: zillow, 100 results, one per call, no sample: 1,709 points (179 under revision 5)", () => {
    expect(points(BEFORE, ZILLOW, 1, 100)).toBe(179);
    expect(points(catalog, ZILLOW, 1, 100)).toBe(1709);
  });
  it("MUST 2: no revision-6 endpoint is charged below its live provider cost at any size, yield or 1.3 overlap (one result a call, the worst case)", () => {
    const crossings: string[] = [];
    for (const [id, { now }] of REV6) for (const [y, overlap] of [[1, 1], [1, 1.3], [0.5, 1.3], [0.2, 1.3]] as const) {
      for (const n of [1, 10, 50, 100, 127, 135, 386, 500, 800, 1000, 2000, 5000]) {
        const p = priceMissionByCode([{ rows: n, costPerRowUsd: perRow(catalog, id, 1, n), deliver: true, yield: y }]);
        if (p.overCap) break;
        const cost = Math.ceil((n / y) * overlap) * now.usd!;
        if (cost > p.maxChargePoints * USD_PER_POINT + 1e-9) crossings.push(`${id} y${y} ov${overlap} n${n}`);
      }
    }
    expect(crossings).toEqual([]);
  });
  it("MUST 3: a fresh sample at the live cost prices the same before and after (TikTok videos, 100 results at 20 a page: 103)", () => {
    expect(points(BEFORE, TIKTOK_VIDEOS, 20, 100, 0.00087)).toBe(103);
    expect(points(catalog, TIKTOK_VIDEOS, 20, 100, 0.00087)).toBe(103);
  });
  it("MUST 4: an old sample at the revision-5 price never wins over the new stored price", () => {
    expect(perRow(catalog, ZILLOW, 1, 500, 0.00015)).toBe(perRow(catalog, ZILLOW, 1, 500));
    expect(perRow(catalog, ZILLOW, 1, 500)).toBeGreaterThan(perRow(BEFORE, ZILLOW, 1, 500));
  });
});

describe("revision 6: unapproved cards priced under revision 5 (Gate 1 r1 P1-1)", () => {
  const PLAN_CHANGED_AR = "تغيّر سعر الخطة عن المخزّن؛ أعد التخطيط.";
  it("exactly the two declared endpoints changed in revision 6 for the re-quote rule; the 42 synced ones did not", () => {
    const since = priceChangedSince(catalog);
    expect([...since].filter(([, rev]) => rev === 6).map(([id]) => id).sort()).toEqual([INDEED, ZILLOW].sort());
  });
  for (const [name, id] of [["zillow", () => ZILLOW], ["indeed", () => INDEED]] as const) {
    it(`MUST: a revision-5 ${name} card of 5,000 results approved after the deploy is refused (plan_changed) before any money call, and its fresh quote is not below cost`, async () => {
      const old = card(id(), 5000, perRow(BEFORE, id(), 1, 5000), 5);
      const cost = Math.ceil(5000 * 1.3) * REV6.get(id())!.now.usd!; // Gate 1 worst case: one result a call, 1.3 overlap
      expect(old.price.maxChargePoints * USD_PER_POINT).toBeLessThan(cost); // what revision 5 would have charged: below cost
      expect(planNeedsRequote(old)).toBe(true);
      const m = fakeMoneyClient();
      expect(await approveMission(m.client, { plan: old, id: "msn_rev6", user_id: "user_rev6" })).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
      expect(m.calls).toEqual([]);
      const fresh = card(id(), 5000, perRow(catalog, id(), 1, 5000), CATALOG_PRICE_REV);
      expect(planNeedsRequote(fresh)).toBe(false);
      expect(fresh.price.maxChargePoints * USD_PER_POINT).toBeGreaterThanOrEqual(cost);
    });
  }
  it("COUNTER: a revision-5 card on a synced revision-6 endpoint, or on one that no revision changed, keeps its shown price exactly and approves", async () => {
    const unchanged = catalog.endpoints.find((e) => e.kind === "direct" && !REV6.has(e.id) && !PINNED_PRICE_IDS.has(e.id) && !SYNCED_PRICE_IDS.has(e.id) && (e.cost?.usd ?? 0) > 0 && isSellable(e.id, catalog))!.id;
    for (const id of [TIKTOK_VIDEOS, unchanged]) {
      const old = card(id, 300, perRow(BEFORE, id, 20, 300), 5);
      expect(planNeedsRequote(old), id).toBe(false);
      const again = repriceStoredPlan(old);
      expect([again.unitPricePoints, again.maxChargePoints, again.reservePoints], id).toEqual([old.price.unitPricePoints, old.price.maxChargePoints, old.price.reservePoints]);
      const m = fakeMoneyClient();
      expect(await approveMission(m.client, { plan: old, id: "msn_rev6b", user_id: "user_rev6" }), id).toMatchObject({ ok: true, unitPricePoints: old.price.unitPricePoints, reservePoints: old.price.reservePoints });
    }
  });
  it("COUNTER: a revision-6 card on zillow is not re-quoted", () => {
    expect(planNeedsRequote(card(ZILLOW, 100, perRow(catalog, ZILLOW, 1, 100), 6))).toBe(false);
  });
});
