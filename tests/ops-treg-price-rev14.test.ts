import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { isDocumentedFreeEndpoint } from "../agent/src/llmPlanner/catalogView";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { DEFAULT_PRICING_BASIS, unitPricePointsFromCost } from "../src/lib/recordPricing";
import { callMoney } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { billRequestCapUsd } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, holdUsdOf, isSellable, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { undoRetired41 } from "./helpers/retired41";
import { undoRev19 } from "./helpers/rev19";

/**
 * OPS-TREG-price-rev14 (PART 2; Tier A; D-0785 leadsforge, D-0787 Q17 revision 14 stacked on PR #949, D-0788). Four price moves on top of revision 13, all dated 2026-12-23. No TREG call is made here (0 USD); ids are named as pins of the data.
 *  - Q2 `akta.companies.enrich`: the price stays 0.875 USD a call; the entry only adds the request cap 1.2 (cap-only: NO `sinceRev`, so no card is re-quoted).
 *  - Q3 `dataforseo.google.serp.organic`: 0.002 -> 0.004 USD in place, cap 1.2, sinceRev 14.
 *  - leadsforge x3 (`leadsforge.people.search`, `leadsforge.people.search.count`, `leadsforge.companies.lookalike.preview`): 0 -> 0.0245 USD a call, cap 1.2, sinceRev 14. They KEEP `cost.type: "free"` in the catalog (the sync rewrites unit/usd/hold/bill only): they stop being free because `isDocumentedFreeEndpoint` needs usd 0 as well.
 *  - Q1 SerpAPI: NOT touched (T6 pins it as literals).
 * The 10 x markup stays (usd x 5500 points). The header the gateway sends is ceil(1.2 x estimate) (billRequestCapUsd); T3 shows OUR side admits a standard Akta call, it does NOT show that TREG accepts the hold (TREG may size Akta's hold at 1.225, above the 1.05 header: a free 402 refusal, no loss; QA verifies, BACKLOG).
 */
const AKTA = "akta.companies.enrich";
const DFS = "dataforseo.google.serp.organic";
const LEADSFORGE = ["leadsforge.companies.lookalike.preview", "leadsforge.people.search", "leadsforge.people.search.count"] as const;
const R14_IDS = [AKTA, DFS, ...LEADSFORGE].sort();
const R14_SINCE = [DFS, ...LEADSFORGE].sort();
const R13_IDS = ["findymail.search.business-profile", "findymail.search.company", "findymail.search.domain", "findymail.search.name", "findymail.search.phone", "findymail.search.reverse-email", "findymail.technologies"];

type Entry = { id: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; hold_usd?: number; bill?: { request_cap_x?: number; rows?: unknown } }; since: string; sinceRev?: number };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const usdPerPoint = DEFAULT_PRICING_BASIS.creditValueEgp / DEFAULT_PRICING_BASIS.usdToEgp;
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as { revision: number; entries: Entry[] };
const entryOf = (id: string) => SYNC.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;
const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
/** The money of ONE request as the gateway builds it (minBound, declared cap, hold), with `pool` USD left and `attempts` possible requests. */
const header = (id: string, pool = 10, attempts = 1, params: Record<string, unknown> = {}): number => {
  const e = ep(id);
  const estimate = estimateCallUsd(e, params, catalog);
  const hold = holdUsdOf(e);
  const cap = billRequestCapUsd(e, estimate);
  const minBound = Math.max(tregCallBoundUsd(estimate), hold);
  return callMoney(pool, estimate, attempts, { ...(cap !== null ? { perRequestCapUsd: Math.max(cap, minBound) } : {}), ...(hold > 0 ? { holdUsd: hold } : {}) })!.perRequestUsd;
};
const points = (usd: number) => unitPricePointsFromCost(usd);

describe("R14-T1 the data file: revision 14, 855 entries, the five entries exactly", () => {
  it("revision 15 (D-0796) in the file and the pins, the sha pin matches, 855 entries sorted and unique, the validator accepts the file", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the pins moved 15 -> 16; the count stays 855 (4 entries edited in place); the five revision-14 entries below are byte-identical (T2).
    // OPS-TREG-price-rev15 CHANGED (D-0796): the pins moved 14 -> 15; the count stays 855 (22 DFS per_result entries edited in place); the five revision-14 entries below are byte-identical (T2).
    // OPS-TREG-price-rev17 CHANGED (D-0838): the pins moved 16 -> 17 and the count 855 -> 870; the five revision-14 entries below are byte-identical (T2).
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion);
    expect(createHash("sha256").update(RAW).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(RAW).toBe(`${JSON.stringify(SYNC, null, 2)}\n`);
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): +25 entries, 870 -> 895 (count only).
    expect(SYNC.entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    const ids = SYNC.entries.map((e) => e.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
  });
  it("Akta: was and now 0.875, cap 1.2 only, since 2026-12-23, NO sinceRev (a cap-only entry re-quotes nothing)", () => {
    expect(entryOf(AKTA)).toEqual({ id: AKTA, was: { unit: "call", usd: 0.875 }, now: { unit: "call", usd: 0.875, bill: { request_cap_x: 1.2 } }, since: "2026-12-23" });
    expect("sinceRev" in entryOf(AKTA)).toBe(false);
  });
  it("DFS serp organic: 0.002 -> 0.004 in place, cap 1.2, since 2026-12-23, sinceRev 14", () => {
    expect(entryOf(DFS)).toEqual({ id: DFS, was: { unit: "call", usd: 0.002 }, now: { unit: "call", usd: 0.004, bill: { request_cap_x: 1.2 } }, since: "2026-12-23", sinceRev: 14 });
  });
  it.each(LEADSFORGE)("%s: was 0 (free), now 0.0245 USD a call with cap 1.2, since 2026-12-23, sinceRev 14", (id) => {
    expect(entryOf(id)).toEqual({ id, was: { unit: "call", usd: 0 }, now: { unit: "call", usd: 0.0245, bill: { request_cap_x: 1.2 } }, since: "2026-12-23", sinceRev: 14 });
    expect(ep(id, baseline).cost?.usd).toBe(0);
  });
  it("exactly four ids carry sinceRev 14 (DFS and the three leadsforge); the Akta entry carries none", () => {
    expect(SYNC.entries.filter((e) => e.sinceRev === 14).map((e) => e.id)).toEqual(R14_SINCE);
  });
});

describe("R14-T2 byte guard: every entry outside the twelve touched ids is the PR #949 head's, byte for byte", () => {
  it("a pinned digest of the 821 entries outside the 7 revision-13 ids, the 5 revision-14 ids, the 22 revision-15 DFS ids and the 4 revision-16 ids (the same digest as tests/ops-treg-price-rev13.test.ts A1-T8; no git is run)", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the 4 revision-16 ids are left out too (821 -> 817 entries); the digest is main's over the same 817 entries (computed on main's file and on this file with the same id sets: equal).
    // OPS-TREG-price-rev15 CHANGED (D-0796): the 22 revision-15 DFS ids are left out too (843 -> 821 entries); the digest is main's over the same entries (tests/ops-treg-price-rev15.test.ts T2 pins the 833 outside the 22).
    // OPS-TREG-price-rev17 CHANGED (D-0838): the revision-17 ids are left out too (817 -> 810 entries); the digest is main's over the same 810 entries.
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the revision-18 ids are left out too; the count and the digest stay as they were.
    // DT-20261229-RETIRED-41: measured on the entries with the withdrawal undone; the old pin must come back unchanged
    // DT-20261230-TREG-DRIFT (revision 19): measured with revision 19 undone first; the old pin must come back unchanged
    const keep = undoRetired41(undoRev19(SYNC.entries)).filter((e) => !R13_IDS.includes(e.id) && !R14_IDS.includes(e.id) && e.sinceRev !== 15 && e.sinceRev !== 16 && e.sinceRev !== 17 && e.sinceRev !== 18);
    expect(keep).toHaveLength(810);
    expect(createHash("sha256").update(JSON.stringify(keep)).digest("hex")).toBe("182a500b77930ee6df6ee33dab613dc4b95f02404a23847c5f529cb77c229bea");
  });
  it("the seven revision-13 entries keep the 1.2 cap and now carry sinceRev 17 (revision 17 put their price back)", () => {
    // OPS-TREG-price-rev17 CHANGED (D-0838): sinceRev 13 -> 17, since 2026-12-22 -> 2026-12-30; the cap is unchanged.
    const seven = SYNC.entries.filter((e) => R13_IDS.includes(e.id));
    expect(seven.map((e) => e.id)).toEqual(R13_IDS);
    for (const e of seven) {
      expect(e.sinceRev, e.id).toBe(17);
      expect(e.since, e.id).toBe("2026-12-30");
      expect(e.now.bill, e.id).toEqual({ request_cap_x: 1.2 });
    }
  });
});

describe("R14-T3 Akta (Q2): price unchanged at 0.875, header 1.05; this is OUR-SIDE admission only", () => {
  it("usd 0.875 a call, sellable, 4812.5 points, the 10 x markup stays (0.875 -> 8.75 USD-equivalent)", () => {
    expect(ep(AKTA).cost?.usd).toBe(0.875);
    expect(ep(AKTA, baseline).cost?.usd).toBe(0.875);
    expect(isSellable(AKTA, catalog)).toBe(true);
    expect(unitCost(ep(AKTA), catalog)?.usd).toBe(0.875);
    expect(points(0.875)).toBeCloseTo(4812.5, 9);
    expect(points(0.875) * usdPerPoint).toBeCloseTo(8.75, 9);
  });
  it("our-side admission: the cap is ceil(1.2 x 0.875) = 1.05, the header is 1.05 with 5 USD left and 1.0 with 1 USD left (clipped to the money), and a standard 0.825 call fits both", () => {
    expect(billRequestCapUsd(ep(AKTA), estimateCallUsd(ep(AKTA), {}, catalog))).toBeCloseTo(1.05, 9);
    expect(header(AKTA, 5)).toBeCloseTo(1.05, 9);
    expect(header(AKTA, 1)).toBeCloseTo(1, 9);
    expect(header(AKTA, 1)).toBeGreaterThanOrEqual(0.875 - 1e-9); // the estimate fits at 1 USD
    expect(header(AKTA, 5)).toBeGreaterThanOrEqual(0.825);
    expect(header(AKTA, 1)).toBeGreaterThanOrEqual(0.825);
  });
  it("what this does NOT show: a TREG hold sized 1.225 would be above our 1.05 header (a free 402 refusal on every call, no loss); the test pins only that OUR side sends 1.05, and the open question stays in the OPS doc", () => {
    expect(header(AKTA, 5)).toBeLessThan(1.225);
    expect(1.2 * 0.875).toBeCloseTo(1.05, 9);
  });
  it("cap-only: a card priced under revision 13 is NOT re-quoted for Akta", () => {
    expect(planNeedsRequote(plan(AKTA, 13), catalog)).toBe(false);
    expect(planNeedsRequote(plan(AKTA, 12), catalog)).toBe(false);
  });
});

describe("R14-T4 DFS serp organic (Q3): 0.004, header 0.0048", () => {
  it("catalog 0.004 (was 0.002), 22 points a call, the 10 x markup stays, header 0.0048 is not below the price", () => {
    expect(ep(DFS).cost?.usd).toBe(0.004);
    expect(ep(DFS, baseline).cost?.usd).toBe(0.002);
    expect(estimateCallUsd(ep(DFS), {}, catalog)).toBe(0.004);
    expect(points(0.004)).toBeCloseTo(22, 9);
    expect(points(0.004) * usdPerPoint).toBeCloseTo(0.04, 9);
    expect(billRequestCapUsd(ep(DFS), 0.004)).toBeCloseTo(0.0048, 9);
    expect(header(DFS)).toBeCloseTo(0.0048, 9);
    expect(header(DFS)).toBeGreaterThanOrEqual(0.004);
  });
  it("a revision-13 card on the id is re-quoted (0 money calls); a revision-14 card is not", () => {
    expect(planNeedsRequote(plan(DFS, 13), catalog)).toBe(true);
    expect(planNeedsRequote(plan(DFS, 14), catalog)).toBe(false);
  });
  it("the routed treg.google.serp.organic keeps its quote and gets no entry of its own", () => {
    expect(ep("treg.google.serp.organic").kind).toBe("routed");
    expect(unitCost(ep("treg.google.serp.organic"), catalog)?.usd).toBe(unitCost(ep("treg.google.serp.organic", baseline), baseline)?.usd);
    expect(SYNC.entries.some((e) => e.id === "treg.google.serp.organic")).toBe(false);
  });
});

describe("R14-T5 leadsforge x3: priced at 0.0245 a call, no longer free", () => {
  it.each(LEADSFORGE)("%s: loaded 0.0245, 134.75 points, NOT a documented free endpoint (the catalog type stays \"free\", usd decides)", (id) => {
    expect(ep(id).cost?.usd).toBe(0.0245);
    expect(isDocumentedFreeEndpoint(ep(id, baseline))).toBe(true); // before: free
    expect(isDocumentedFreeEndpoint(ep(id))).toBe(false); // after: the price makes it not free
    expect(ep(id).cost?.type).toBe("free"); // the sync rewrites unit/usd/hold/bill only (priceSyncFile.ts); a stale `type` is a BACKLOG item, not a price
    expect(estimateCallUsd(ep(id), {}, catalog)).toBe(0.0245);
    expect(points(0.0245)).toBeCloseTo(134.75, 9);
    expect(points(0.0245) * usdPerPoint).toBeCloseTo(0.245, 9);
  });
  it.each(LEADSFORGE)("%s: header 0.0294 (>= the price, <= 10 x) at pool 1 or 5 and 1 to 4 attempts", (id) => {
    expect(billRequestCapUsd(ep(id), 0.0245)).toBeCloseTo(0.0294, 9);
    for (const pool of [1, 5]) {
      for (const attempts of [1, 2, 3, 4]) {
        const h = header(id, pool, attempts);
        expect(h, `${id} pool ${pool} attempts ${attempts}`).toBeGreaterThanOrEqual(0.0245);
        expect(h, `${id} pool ${pool} attempts ${attempts}`).toBeLessThanOrEqual(0.0294 + 1e-12);
        expect(h).toBeCloseTo(0.0294, 9);
      }
    }
  });
  it.each(LEADSFORGE)("%s: a revision-13 card is re-quoted, a revision-14 card is not", (id) => {
    expect(planNeedsRequote(plan(id, 13), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 14), catalog)).toBe(false);
  });
  it("the free siblings stay free, and the routed treg.companies.similar stays 0.049", () => {
    expect(isDocumentedFreeEndpoint(ep("dropleads.people.search"))).toBe(true);
    expect(isDocumentedFreeEndpoint(ep("companyenrich.companies.similar.count"))).toBe(true);
    expect(unitCost(ep("treg.companies.similar"), catalog)?.usd).toBe(0.049);
  });
});

describe("R14-T6 SerpAPI is untouched (Q1): literals, never derived from the loaded catalog", () => {
  const serp = (c: TregCatalog) => c.endpoints.filter((e) => e.id.startsWith("serpapi."));
  const literal = { unit: "call", usd: 0.015, bill: undefined };
  const shape = (e: CatalogEndpoint) => ({ unit: e.cost?.unit, usd: e.cost?.usd, bill: e.cost?.bill });
  it("57 serpapi ids, each {unit call, usd 0.015, no bill} in the LOADED catalog (the pinned baseline is written here, not read from the catalog)", () => {
    const rows = serp(catalog);
    expect(rows).toHaveLength(57);
    for (const e of rows) expect(shape(e), e.id).toEqual(literal);
  });
  it("the pre-sync baseline says the same, so nothing (a sync entry or a catalog.ts correction) moved it", () => {
    const rows = serp(baseline);
    expect(rows).toHaveLength(57);
    for (const e of rows) expect(shape(e), e.id).toEqual(literal);
  });
  it("the price_sync file has 0 serpapi entries and catalog.ts declares 0 serpapi corrections", () => {
    expect(SYNC.entries.filter((e) => e.id.startsWith("serpapi."))).toHaveLength(0);
    expect(DECLARED_PRICE_CORRECTIONS.filter((c) => c.id.startsWith("serpapi."))).toHaveLength(0);
  });
  it("the 12 serpapi rows of the capability registry are the PR #949 head's byte for byte (a pinned digest)", () => {
    const lines = readFileSync("data/capabilities/registry.json", "utf8").split("\n").filter((l) => l.includes('"sub_provider":"serpapi"'));
    expect(lines).toHaveLength(12);
    expect(createHash("sha256").update(lines.join("\n")).digest("hex")).toBe("9dd8c5fa0ecdf09d0dd28ff5c786286728106740ec6a1589e9070f44917b6c4a");
    expect(lines.join("\n")).not.toContain('"usd":0.025');
  });
  it("the 13 routed treg ids that read serpapi siblings keep the 0.015 worst-sibling quote", () => {
    const routed = ["treg.amazon.product.detail", "treg.amazon.search.products", "treg.bing.serp.organic", "treg.facebook.user.profile", "treg.google.keywords.ideas", "treg.google.keywords.trends", "treg.google.serp.local", "treg.google.serp.maps", "treg.google.serp.news", "treg.google.serp.organic", "treg.instagram.user.profile", "treg.yahoo.serp.organic", "treg.youtube.search.videos"];
    for (const id of routed) {
      expect(ep(id).kind, id).toBe("routed");
      expect(SYNC.entries.some((e) => e.id === id), id).toBe(false);
    }
    // the quote of a routed id is the base it already had: the same loaded and in the baseline (PART 2 moves no routed quote)
    for (const id of routed) expect(unitCost(ep(id), catalog)?.usd, id).toBe(unitCost(ep(id, baseline), baseline)?.usd);
  });
});

describe("R14-T7 registry parity: exactly two rows moved and they equal the loaded catalog", () => {
  const lines = readFileSync("data/capabilities/registry.json", "utf8").split("\n");
  const row = (key: string) => lines.find((l) => l.includes(`"key":"${key}"`))!;
  it("DFS serp organic row: usd 0.004, usd_per_row 0.0008", () => {
    const l = row("dataforseo.google.serp.organic#web.search");
    expect(l).toContain('"usd":0.004,');
    expect(l).toContain('"usd_per_row":0.0008,');
    expect(ep(DFS).cost?.usd).toBe(0.004);
  });
  it("leadsforge.people.search row: usd 0.0245, usd_per_row 0.001225", () => {
    const l = row("leadsforge.people.search#people.discover");
    expect(l).toContain('"usd":0.0245,');
    expect(l).toContain('"usd_per_row":0.001225,');
    expect(ep("leadsforge.people.search").cost?.usd).toBe(0.0245);
  });
  it("the Akta row is unchanged (0.875, 0.175 a row)", () => {
    const l = lines.find((x) => x.includes('"id":"akta.companies.enrich"'))!;
    expect(l).toContain('"usd":0.875,');
    expect(l).toContain('"usd_per_row":0.175,');
  });
});
