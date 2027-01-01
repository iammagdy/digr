import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { DEFAULT_PRICING_BASIS } from "../src/lib/recordPricing";
import { declaredFloorRowUsd, declaredRowUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { callMoney } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { displayRate, routeReplay } from "../src/lib/servicePagePrice";
import { billRequestCapUsd, billRowsOf, sealBillRows } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, holdUsdOf, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, QUOTE_FLOOR_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { costDriftOf } from "../src/lib/treg/costDrift";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { undoRetired41 } from "./helpers/retired41";
import { historicalInputs, restoreRegistrySources } from "./helpers/catalogInputSchema";
import { catalogWithoutRev19, undoRev19 } from "./helpers/rev19";
import { putBackRev20 } from "./helpers/rev20"; // DT-20270101-PRICE-REV20 CHANGED: the 4 registry rows revision 20 regenerates are put back, so the digest stays as pinned

/**
 * DT-20261224-PRICE-REV16 (revision 16; Tier A; D-0807 plan, D-0809 accepted, D-0810 code; HoCR Gate 1 GREEN, P0 0).
 * TREG's public metadata of 2026-12-24 bills 7 ids in a way our price did not follow:
 * - icypeas.companies.search and icypeas.people.search: 1 credit (0.019 USD) per STARTED block of 50 rows, so 1 row costs as much as 50. Revision 16 adds `bill {rows pagination.size default 100 max 200, block 50}` + `quote_floor`.
 * - limadata.companies.search, limadata.people.search, limadata.people.employees.search: 0.1 credit a record, whole-credit blocks of ten, one-credit minimum, so one call is billed at least 0.02 USD. Three declared corrections get `basis.min_call_usd 0.02` + `quoteFloor`.
 * - influencersclub.creators.search and .similar: 0.03 USD a creator; the rows param is `paging.limit` (not `page_size`), default 15, clamped to 33 so the 1 USD header holds. The request carries the clamped limit; with no limit nothing is sent.
 * The unit price of every one of the 7 ids is unchanged; only the page / minimum billing is declared. No TREG call is made here (0 USD): every number below is a pinned literal of TREG's published data, never read from a live call.
 */
const ICY = ["icypeas.companies.search", "icypeas.people.search"];
const LIMA = ["limadata.companies.search", "limadata.people.employees.search", "limadata.people.search"];
const INF = ["influencersclub.creators.search", "influencersclub.creators.similar"];
const SEVEN = [...ICY, ...LIMA, ...INF];
const FOUR = [...ICY, ...INF];

type Entry = { id: string; was: { unit: string; usd: number }; now: Record<string, unknown> & { unit: string; usd: number; bill?: Record<string, unknown>; quote_floor?: true }; since: string; sinceRev?: number };
type Correction = { id: string; why: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; basis?: { min_call_usd: number } }; sinceRev?: number; quoteFloor?: true };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as { revision: number; entries: Entry[] };
const CORR_RAW = readFileSync("data/treg/declared_price_corrections.json", "utf8");
const CORR = JSON.parse(CORR_RAW) as { revision: number; corrections: Correction[] };
const entryOf = (id: string) => SYNC.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;
const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
const R6 = (x: number) => Number(x.toFixed(6));
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** The money of ONE request as the gateway builds it (same chain as tests/ops-treg-price-rev15.test.ts): the estimate of the SEALED request, the cap ceil(1.2 x estimate), the hold TREG sees, the call bound; `null` = refused (over budget, free). */
const request = (id: string, params: Record<string, unknown>, pool = 1) => {
  const e = ep(id);
  const sealed = sealBillRows(e, params);
  const estimate = estimateCallUsd(e, sealed, catalog);
  const hold = holdUsdOf(e);
  const cap = billRequestCapUsd(e, estimate);
  const minBound = Math.max(tregCallBoundUsd(estimate), hold);
  const m = callMoney(pool, estimate, 1, { ...(cap !== null ? { perRequestCapUsd: Math.max(cap, minBound) } : {}), ...(hold > 0 ? { holdUsd: hold } : {}) });
  return { sealed: JSON.stringify(sealed), rows: billRowsOf(e, sealed), estimate: R6(estimate), header: m ? m.perRequestUsd : null };
};
const icy = (n?: number) => (n === undefined ? { query: {} } : { query: {}, pagination: { size: n } });
const lima = (n?: number) => (n === undefined ? {} : { limit: n });
const inf = (n?: number) => (n === undefined ? { platform: "x", paging: {} } : { platform: "x", paging: { limit: n } });

// DT-20261229-PRICE-REV18 CHANGED (D-0982): the one registry row revision 18 moves (X search timeline, 0.001 -> 0.003 USD) is put back, so the pinned digest stays main's.
const putBackRev18 = (line: string) => (line.includes('"key":"tikhub.x.twitter-web-fetch-search-timeline#social.parents"') ? line.replace('"usd":0.003,', '"usd":0.001,').replace('"usd_per_row":0.0006,', '"usd_per_row":0.0002,') : line);

// DT-20261229-PRICE-REV18 CHANGED (D-0982): the 25 revision-18 ids and the 2 routed ids priced at their worst sibling; endpoint digests leave them out, as on main.
const REV18_MOVED = new Set(["crawl4ai.amazon.product.reviews", "crawl4ai.glassdoor.company.reviews", "crawl4ai.hackernews.jobs.hiring", "crawl4ai.research.search.papers", "crawl4ai.stocks.company.profile", "crawl4ai.stocks.quote.live", "crawl4ai.web.feed.read", "justoneapi.x.jd-get-item-detail-v3", "justoneapi.x.taobao-get-item-detail-v2", "tikhub.x.douyin-xingtu-v2-get-author-base-info", "tikhub.x.douyin-xingtu-v2-get-author-business-card-info", "tikhub.x.douyin-xingtu-v2-get-author-cp-info", "tikhub.x.douyin-xingtu-v2-get-author-link-info", "tikhub.x.douyin-xingtu-v2-get-author-show-items", "tikhub.x.douyin-xingtu-v2-get-author-spread-info", "tikhub.x.douyin-xingtu-v2-search-creator", "tikhub.x.linkedin-web-v2-get-company-posts", "tikhub.x.linkedin-web-v2-get-company-profile", "tikhub.x.linkedin-web-v2-get-job-detail", "tikhub.x.linkedin-web-v2-get-post-detail", "tikhub.x.linkedin-web-v2-get-user-posts", "tikhub.x.linkedin-web-v2-get-user-profile", "tikhub.x.linkedin-web-v2-search-jobs", "tikhub.x.twitter-web-fetch-search-timeline", "tikhub.x.youtube-web-v2-get-video-streams-v2", "treg.linkedin.post.detail", "treg.linkedin.user.posts"]);

describe("R16-T1 the data files: revision 16, 855 entries, the sha pin, 20 corrections", () => {
  it("revision 16 in the file and the pins, the sha pin matches, 855 entries sorted and unique, the validator accepts the file, exactly the 4 ids carry sinceRev 16", () => {
    // OPS-TREG-price-rev17 CHANGED (D-0838): the pins moved 16 -> 17 (new sha) and the count 855 -> 870; the 4 revision-16 ids are unchanged.
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion);
    // DT-20261229-RETIRED-41 CHANGED: the sha moved with the 41 withdrawals (revision stays 18); the file with them undone is still main's.
    expect(PRICE_SYNC_SHA256).toBe("9a9efb129ab1779aa343f0467971f32586cf3676d4c1df8f70f24af2661436b5"); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (sha pin only, the 11 old and 15 new entries for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED (revision 19): sha pin only
    expect(createHash("sha256").update(`${JSON.stringify({ ...SYNC, revision: 18, entries: undoRetired41(undoRev19(SYNC.entries)) }, null, 2)}\n`).digest("hex")).toBe("2f2224ab787b83af6a93c27465a5ce97c2435febe4aabb186fc47bf0ab668ba4");
    expect(createHash("sha256").update(RAW).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(RAW).toBe(`${JSON.stringify(SYNC, null, 2)}\n`);
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): +25 entries, 870 -> 895 (count only).
    expect(SYNC.entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    const ids = SYNC.entries.map((e) => e.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(SYNC.entries.filter((e) => e.sinceRev === 16).map((e) => e.id)).toEqual([...FOUR].sort());
  });
  it("the corrections file keeps its own revision 6 and holds 20 entries (17 older + the 3 limadata ones); the pinned ids go 20 -> 23", () => {
    expect(CORR_RAW).toBe(`${JSON.stringify(CORR, null, 2)}\n`);
    expect(CORR.revision).toBe(6);
    expect(CORR.corrections).toHaveLength(20);
    expect(CORR.corrections.filter((c) => c.sinceRev === 16).map((c) => c.id)).toEqual([...LIMA].sort());
    expect(PINNED_PRICE_IDS.size).toBe(23);
    expect(QUOTE_FLOOR_IDS.size).toBe(54);
    for (const id of LIMA) expect(PINNED_PRICE_IDS.has(id), id).toBe(true);
  });
});

describe("R16-T2 icypeas: the entries exactly (block of 50 rows, floor, sinceRev 16)", () => {
  it.each(ICY)("%s", (id) => {
    expect(entryOf(id)).toEqual({
      id,
      was: entryOf(id).was,
      now: { unit: "result", usd: 0.00038, bill: { rows: { path: "pagination.size", default: 100, max: 200 }, block: 50 }, quote_floor: true },
      since: "2026-12-24",
      sinceRev: 16,
    });
  });
  it("`was` is the pre-sync baseline (the loader checked the old tuple) and the unit price did not move", () => {
    for (const id of ICY) {
      const b = ep(id, baseline).cost;
      expect(entryOf(id).was, id).toEqual({ unit: b?.unit, usd: b?.usd });
      expect([b?.unit, b?.usd], id).toEqual(["result", 0.00038]);
    }
  });
  it("the loaded catalog prices each id per result with the rows path, bounds and block", () => {
    for (const id of ICY) {
      const c = ep(id).cost!;
      expect([c.unit, c.usd, c.bill?.rows?.path, c.bill?.rows?.default, c.bill?.rows?.max, c.bill?.block], id).toEqual(["result", 0.00038, "pagination.size", 100, 200, 50]);
    }
  });
});

describe("R16-T3 icypeas: the estimate and the header at every page size (TREG: 0.019 USD per STARTED block of 50 rows)", () => {
  // rows asked -> [rows used, estimate, header at a 1 USD pool]
  const TABLE: Array<[number | undefined, number, number, number]> = [
    [1, 1, 0.019, 0.38],
    [49, 49, 0.019, 0.38],
    [50, 50, 0.019, 0.38],
    [51, 51, 0.038, 0.76],
    [100, 100, 0.038, 0.76],
    [undefined, 100, 0.038, 0.76],
    [200, 200, 0.076, 1],
    [201, 200, 0.076, 1],
  ];
  it.each(ICY.flatMap((id) => TABLE.map((r) => [id, ...r] as const)))("%s asked %s -> rows %s, estimate %s, header %s", (id, asked, rows, estimate, header) => {
    const r = request(id, icy(asked));
    expect([r.rows, r.estimate, r.header]).toEqual([rows, estimate, header]);
    if (asked !== undefined) expect(JSON.parse(r.sealed).pagination.size).toBe(rows);
  });
  it("the loss on a 1-row page is one block (0.019 USD), not 1/50 of it: the old estimate 0.00038 is gone", () => {
    for (const id of ICY) expect(R6(estimateCallUsd(ep(id), sealBillRows(ep(id), icy(1)), catalog))).toBe(0.019);
  });
});

describe("R16-T4 limadata: the three corrections exactly (one-credit minimum, 0.02 USD a call)", () => {
  it.each(LIMA)("%s", (id) => {
    const c = CORR.corrections.find((x) => x.id === id)!;
    expect({ was: c.was, now: c.now, sinceRev: c.sinceRev, quoteFloor: c.quoteFloor }).toEqual({
      was: { unit: "record", usd: 0.002 },
      now: { unit: "record", usd: 0.002, basis: { min_call_usd: 0.02 } },
      sinceRev: 16,
      quoteFloor: true,
    });
    expect(c.why).toMatch(/D-0807/);
    expect(QUOTE_FLOOR_IDS.has(id)).toBe(true);
    expect(PINNED_PRICE_IDS.has(id)).toBe(true);
  });
  it("the loaded catalog: 0.002 USD a record with a 0.02 USD minimum per call, no sealed rows (the request is left as the customer wrote it)", () => {
    for (const id of LIMA) {
      const c = ep(id).cost!;
      expect([c.unit, c.usd, c.min_call_usd], id).toEqual(["record", 0.002, 0.02]);
    }
  });
});

describe("R16-T5 limadata: the estimate and the header at every page size", () => {
  const TABLE: Array<[number | undefined, number, number]> = [
    [1, 0.02, 0.4],
    [9, 0.02, 0.4],
    [10, 0.02, 0.4],
    [11, 0.022, 0.44],
    [100, 0.2, 1],
    [undefined, 0.02, 0.4],
  ];
  it.each(LIMA.flatMap((id) => TABLE.map((r) => [id, ...r] as const)))("%s asked %s -> estimate %s, header %s", (id, asked, estimate, header) => {
    const r = request(id, lima(asked));
    expect([r.estimate, r.header]).toEqual([estimate, header]);
  });
  it("10000 and 20000 rows stay refused for budget, free (unchanged from main)", () => {
    for (const id of LIMA) for (const n of [10000, 20000]) expect(request(id, lima(n)), `${id} ${n}`).toMatchObject({ estimate: 20, header: null });
  });
});

describe("R16-T6 influencersclub: the entries exactly (`paging.limit`, default 15, max 33, nothing sent)", () => {
  it.each(INF)("%s", (id) => {
    expect(entryOf(id)).toEqual({
      id,
      was: entryOf(id).was,
      now: { unit: "result", usd: 0.03, bill: { rows: { path: "paging.limit", default: 15, max: 33 } }, quote_floor: true },
      since: "2026-12-24",
      sinceRev: 16,
    });
    expect((entryOf(id).now.bill!.rows as Record<string, unknown>).send).toBeUndefined();
  });
  it("the unit price is 0.03 USD a creator in the entry and in the loaded catalog (`was` is the pre-sync baseline tuple)", () => {
    for (const id of INF) {
      const b = ep(id, baseline).cost;
      expect(entryOf(id).was, id).toEqual({ unit: b?.unit, usd: b?.usd });
      expect([entryOf(id).now.unit, entryOf(id).now.usd, ep(id).cost?.unit, ep(id).cost?.usd], id).toEqual(["result", 0.03, "result", 0.03]);
    }
  });
});

describe("R16-T7 influencersclub: the estimate with the real `paging.limit` request shape", () => {
  const TABLE: Array<[number | undefined, number | null, number, number]> = [
    [1, 1, 0.03, 0.6],
    [15, 15, 0.45, 1],
    [33, 33, 0.99, 1],
    [34, 33, 0.99, 1],
    [50, 33, 0.99, 1],
    [200, 33, 0.99, 1],
    [201, 33, 0.99, 1],
    [undefined, 15, 0.45, 1],
  ];
  it.each(INF.flatMap((id) => TABLE.map((r) => [id, ...r] as const)))("%s asked %s -> rows %s, estimate %s, header %s", (id, asked, rows, estimate, header) => {
    const r = request(id, inf(asked));
    expect([r.rows, r.estimate, r.header]).toEqual([rows, estimate, header]);
    // a limit is sent clamped; with no limit nothing is written (TREG's own default applies, HoCR P2-4)
    if (asked === undefined) expect(JSON.parse(r.sealed).paging).toEqual({});
    else expect(JSON.parse(r.sealed).paging.limit).toBe(rows);
  });
});

describe("R16-T8 the header is never below what TREG holds and never above the 1 USD gate", () => {
  it("every id and every page in the tables: header >= estimate, header <= 1, and the estimate is at most 1 where the call is allowed", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ...ICY.flatMap((id) => [1, 49, 50, 51, 100, 200, 201, undefined].map((n) => [id, icy(n)] as [string, Record<string, unknown>])),
      ...LIMA.flatMap((id) => [1, 9, 10, 11, 100, undefined].map((n) => [id, lima(n)] as [string, Record<string, unknown>])),
      ...INF.flatMap((id) => [1, 15, 33, 34, 50, 200, 201, undefined].map((n) => [id, inf(n)] as [string, Record<string, unknown>])),
    ];
    for (const [id, params] of cases) {
      const r = request(id, params);
      expect(r.header, `${id} ${JSON.stringify(params)}`).not.toBeNull();
      expect(r.header!, `${id} ${JSON.stringify(params)}`).toBeGreaterThanOrEqual(r.estimate - 1e-9);
      expect(r.header!, `${id} ${JSON.stringify(params)}`).toBeLessThanOrEqual(1);
    }
  });
  it("the two maxima are the largest that fit: icypeas 200 rows = 4 blocks = 0.076 and influencersclub 33 creators = 0.99 (34 would hold 1.02 USD, above the gate)", () => {
    expect(R6(0.019 * Math.ceil(200 / 50))).toBe(0.076);
    expect(R6(0.03 * 33)).toBe(0.99);
    expect(R6(0.03 * 34)).toBeGreaterThan(1);
  });
});

describe("R16-T9 the customer price per delivered row: the unit price of the 7 ids did not move", () => {
  const rowUsd = (id: string, page: number, planned?: number) => R6(declaredRowUsd(ep(id), unitCost(ep(id), catalog)!, page, planned));
  it("icypeas: P50, P100, P200 stay 0.00038; P1/N1 is the whole block 0.019; P10 0.0019", () => {
    for (const id of ICY) {
      for (const p of [50, 100, 200]) expect(rowUsd(id, p, p), `${id} P${p}`).toBe(0.00038);
      expect([rowUsd(id, 1, 1), rowUsd(id, 5, 5), rowUsd(id, 10, 10), rowUsd(id, 25, 25)], id).toEqual([0.019, 0.0038, 0.0019, 0.00076]);
    }
  });
  it("limadata: P10 and above stay 0.002; P1/N1 is the minimum 0.02; P5 0.004", () => {
    for (const id of LIMA) {
      for (const p of [10, 100]) expect(rowUsd(id, p, p), `${id} P${p}`).toBe(0.002);
      expect([rowUsd(id, 1, 1), rowUsd(id, 5, 5)], id).toEqual([0.02, 0.004]);
    }
  });
  it("influencersclub: 0.03 at every page size", () => {
    for (const id of INF) for (const p of [1, 5, 10, 33, 100]) expect(rowUsd(id, p, p), `${id} P${p}`).toBe(0.03);
  });
});

describe("R16-T10 quote floors: the 7 ids are floored, the 5 new ones at revision 16", () => {
  it("QUOTE_FLOOR_IDS holds all 7 ids (54 in total, 49 before)", () => {
    for (const id of SEVEN) expect(QUOTE_FLOOR_IDS.has(id), id).toBe(true);
    expect(QUOTE_FLOOR_IDS.size).toBe(54);
  });
  it("declaredFloorRowUsd at planned rows 1 / 3 / 10 / 50 / 100 / 1000", () => {
    const floor = (id: string) => [1, 3, 10, 50, 100, 1000].map((n) => R6(declaredFloorRowUsd(id, n, catalog)));
    for (const id of ICY) expect(floor(id), id).toEqual([0.019, 0.006333, 0.0019, 0.00038, 0.00038, 0.00038]);
    for (const id of LIMA) expect(floor(id), id).toEqual([0.02, 0.006667, 0.002, 0.002, 0.002, 0.002]);
    for (const id of INF) expect(floor(id), id).toEqual([0.03, 0.03, 0.03, 0.03, 0.03, 0.03]);
  });
});

describe("R16-T11 counters: nothing outside the 7 ids moved (digests pinned from main's own functions)", () => {
  it("the 851 price_sync entries outside the 4 changed ids and the 17 older corrections are byte-identical to main's", () => {
    // OPS-TREG-price-rev17 CHANGED (D-0838): the revision-17 ids are left out too (851 -> 837 entries); the digest is main's over the same 837 entries.
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the revision-18 ids are left out too; the count and the digest stay as they were.
    // DT-20261229-RETIRED-41: measured on the entries with the withdrawal undone; the old pin must come back unchanged
    // DT-20261230-TREG-DRIFT (revision 19): measured with revision 19 undone first; the old pin must come back unchanged
    const keep = undoRetired41(undoRev19(SYNC.entries)).filter((e) => !FOUR.includes(e.id) && e.sinceRev !== 17 && e.sinceRev !== 18);
    expect(keep).toHaveLength(837);
    expect(digest(keep)).toBe("802b2b19b954dc0cb322a15513f32244ea02eb543018ef06700c57d4c2bc0627");
    expect(digest(CORR.corrections.slice(0, 17))).toBe("fc4275b288d5134eb29a79c9cc342259e9ca40eb7d71417fe7e6a9322f588b96");
  });
  it("the cost and inputs of the 3274 endpoints outside the 7, and their /services replay (production cap), equal main's", () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    try {
      const before19 = catalogWithoutRev19(); // DT-20261230-TREG-DRIFT (revision 19): both digests keep their pins with revision 19 undone
      // OPS-TREG-price-rev17 CHANGED (D-0838): the ids revision 17 moves are left out too (3274 -> 3242: its 29 entries plus treg.web.map, findymail.search.employees and treg.people.phone.find); both digests are main's over the same 3242.
      const moved17 = new Set([...SYNC.entries.filter((e) => e.sinceRev === 17).map((e) => e.id), "treg.web.map", "findymail.search.employees", "treg.people.phone.find"]);
      const rest = [...before19.endpoints].filter((e) => !SEVEN.includes(e.id) && !moved17.has(e.id) && !REV18_MOVED.has(e.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
      expect(rest).toHaveLength(3215); // DT-20261229-PRICE-REV18 CHANGED (D-0982): 3242 -> 3215 (27 more ids left out).
      // the digests main gives are over the concatenated JSON of each `[id, ...]` row (one `update` per endpoint)
      const stream = (rows: unknown[][]) => rows.reduce((h, r) => h.update(JSON.stringify(r)), createHash("sha256")).digest("hex");
      expect(stream(rest.map((e) => [e.id, e.cost, historicalInputs(e.id, e.inputs)]))).toBe("bdb982a8f910fdc432027d440d8a403967587efea4ee8d6b098b3be231a66fd6"); // DT-20261229-PRICE-REV18 CHANGED (D-0982): main's value over the same 3215 ids. O-CATALOG-INPUT-SCHEMA puts the frozen inputs back in memory.
      expect(
        stream(
          rest.map((e) => {
            let r: unknown;
            try { r = routeReplay(e, before19); } catch { r = "x"; }
            return [e.id, r];
          }),
        ),
      ).toBe("84a5fdc018a795c6b5f8af9d8a1fe30148c47f5f774cb34dba2b7a1ddaeeb6a2"); // DT-20261229-PRICE-REV18 CHANGED (D-0982): main's value over the same 3215 ids.
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("R16-T12 cards: an unapproved card priced under revision 15 on one of the 7 ids is re-quoted (0 money calls); a revision-16 card is not", () => {
  it.each(SEVEN)("%s", (id) => {
    expect(planNeedsRequote(plan(id, 15), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 10), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 16), catalog)).toBe(false);
  });
  it("an id outside the 7 is not re-quoted by revision 16 (a card priced under 15 on an untouched id keeps its price)", () => {
    for (const id of ["hunter.x.multi-domain-search", "akta.companies.enrich", "dataforseo.google.domain.ranked_keywords"]) expect(planNeedsRequote(plan(id, 15), catalog), id).toBe(false);
  });
});

describe("R16-T13 the /services page (production cap 25,000, tolerance 0.5 point): one-item card `n` and per-item rate `r`", () => {
  const PINS: Array<[string[], number, number]> = [
    [ICY, 208, 12.3],
    [LIMA, 215, 13.0],
    [INF, 286, 214.5],
  ];
  it.each(PINS.flatMap(([ids, n, r]) => ids.map((id) => [id, n, r] as const)))("%s n %s r %s", (id, n, r) => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    try {
      const x = routeReplay(ep(id), catalog);
      expect(x.overCap).toBe(false);
      expect(Math.abs(x.n - n)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(displayRate(x.r) - r)).toBeLessThanOrEqual(0.5);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("R16-T14 the cost drift against TREG's own published blocks (inline, no network): the 4 reasons this revision removes are gone", () => {
  const icyCost = { type: "per_result", value: 1, currency: "credit", per: 50, unit: "result", reserve: { rows: { param: "body.pagination.size", default: { value: 100, source: "docs" }, max: 200 } }, settle: { count: { path: "leads" } }, usd: 0.00038 };
  const icyInput = { body: { query: { type: "object", required: true }, pagination: { type: "object", required: false, properties: { size: { type: "integer", required: false, min: 1, max: 200, note: "rows to return, 1-200, default 100" } } } } };
  const limaCost = { type: "per_result", value: 0.1, currency: "credit", per: 1, unit: "record", reserve: { rows: { param: "body.limit", default: { value: 10, source: "docs" }, max: 10000 } }, settle: { count: { path: "results" } }, usd: 0.002 };
  const limaInput = { bodyType: "json", body: { limit: { type: "integer", required: false, min: 1, max: 10000, default: 10 }, offset: { type: "integer", required: false, min: 0, max: 10000, default: 0 } } };
  const infCost = { type: "per_result", value: 0.03, currency: "USD", per: 1, unit: "result", reserve: { rows: { param: "body.paging.limit", max: 200 } }, usd: 0.03 };
  const infInput = { body: { platform: { type: "string", required: true }, paging: { type: "object", required: true, properties: { limit: { type: "integer", required: true, min: 1, max: 200 }, page: { type: "integer", required: true, min: 0 } } } } };
  it.each(ICY)("%s: no drift reason (`block_changed` gone)", (id) => {
    const r = costDriftOf(ep(id), { cost: icyCost, input: icyInput });
    expect(r.reasons).toEqual([]);
  });
  it.each(INF)("%s: no drift reason (`reserve_param_changed` gone)", (id) => {
    const r = costDriftOf(ep(id), { cost: infCost, input: infInput });
    expect(r.reasons).toEqual([]);
  });
  it.each(LIMA)("%s: no drift reason; the live-only settle path is `unobserved` (D-0812 rule, D-0830)", (id) => {
    const r = costDriftOf(ep(id), { cost: limaCost, input: limaInput });
    expect(r.reasons).toEqual([]);
    expect(r.unobserved).toContain("settle_count");
  });
  it("a block of 10 or a reserve param left at `page_size` would raise the reason again (the detector is not blind)", () => {
    expect(costDriftOf(ep(ICY[0]), { cost: { ...icyCost, per: 10 }, input: icyInput }).reasons).toContain("block_changed");
    expect(costDriftOf(ep(INF[0]), { cost: { ...infCost, reserve: { rows: { param: "body.paging.page_size", max: 200 } } }, input: infInput }).reasons).not.toEqual([]);
  });
});

describe("R16-T15 registry parity: only the 2 icypeas rows of data/capabilities/registry.json moved (`usd_per_row` 0.00038 -> 0.0038)", () => {
  const REG = readFileSync("data/capabilities/registry.json", "utf8");
  const rowOf = (id: string) => JSON.parse(REG.split("\n").find((l) => l.includes(`"id":"${id}"`))!.trim().replace(/,$/, "")) as { usd_per_row: number; pricing: { usd: number; unit: string } };
  it("the 2 icypeas rows carry 0.0038 a row (one 50-row block over the old 10-row estimate of 5) and an unchanged per-result price", () => {
    for (const id of ICY) {
      const r = rowOf(id);
      expect([r.usd_per_row, r.pricing.usd, r.pricing.unit], id).toEqual([0.0038, 0.00038, "result"]);
    }
  });
  it("every other registry line, the limadata and influencersclub rows included, is byte-identical to main's (pinned digest)", () => {
    // OPS-TREG-price-rev17 CHANGED (D-0838): the 12 rows revision 17 moves are left out too; the digest is main's over the same lines.
    const rest = REG.split("\n").filter((l) => !/"id":"icypeas\.(companies|people)\.search"/.test(l) && !/"id":"(branddev\.brand\.retrieve(-by-(email|isin|name|ticker))?|branddev\.web\.(scrape|search)|findymail\.search\.(company|domain|employees)|firecrawl\.web\.(scrape|search))"/.test(l)).map(putBackRev20).map(putBackRev18).join("\n");
    expect(createHash("sha256").update(restoreRegistrySources(rest)).digest("hex")).toBe("4ef7aaad4cc59d1c8c7d68311322735d57c295b7640d568a0a3ca78c7d0c44c8"); // O-RETIRED-HOLD-2 (D-0828): the registry carries the new policy digest and the 2 blocked rows (was 16486d84…). O-CATALOG-INPUT-SCHEMA puts the two source digests back in memory.
  });
});

describe("R16-T16 (HoCR P2-7) the customer charge covers what TREG bills for the rows one call delivers, markup included", () => {
  const usdPerPoint = DEFAULT_PRICING_BASIS.creditValueEgp / DEFAULT_PRICING_BASIS.usdToEgp;
  /** TREG's published bill of one call that delivers `rows` rows. */
  const tregBill = (id: string, rows: number): number =>
    ICY.includes(id) ? 0.019 * Math.max(1, Math.ceil(rows / 50)) : LIMA.includes(id) ? Math.max(0.02, 0.02 * Math.ceil(rows / 10)) : 0.03 * rows;
  /** The customer price of a one-call job of `rows` rows: the larger of the endpoint's row price and the declared floor at that count (what every quoting path takes, plan.ts `stageOwnCostPerRowUsd`). */
  const charge = (id: string, rows: number): number => {
    const per = Math.max(expectedCost(ep(id), catalog, undefined).usdPerItem ?? 0, declaredFloorRowUsd(id, rows, catalog));
    return priceMissionByCode([{ rows, costPerRowUsd: per, deliver: true }]).unitPricePoints * rows * usdPerPoint;
  };
  const cells = SEVEN.flatMap((id) => [1, 3, 10, 49, 51].map((n) => ({ id, rows: INF.includes(id) ? Math.min(n, 33) : n })));
  it.each(cells)("$id delivers $rows rows: charge >= TREG's bill", ({ id, rows }) => {
    expect(charge(id, rows) + 1e-9, `${id} ${rows}`).toBeGreaterThanOrEqual(tregBill(id, rows));
  });
  it("the bill helper matches the estimate at the block edges (TREG's own rounding, from the tables above)", () => {
    expect([1, 50, 51, 100].map((n) => R6(tregBill(ICY[0], n)))).toEqual([0.019, 0.019, 0.038, 0.038]);
    expect([1, 10, 11, 49].map((n) => R6(tregBill(LIMA[0], n)))).toEqual([0.02, 0.02, 0.04, 0.1]);
  });
  it("HoCR P2-1: a limadata page that is not a multiple of 10 is quoted by the row, so it can sit under TREG's whole-credit bill by at most 0.018 USD a call (21 rows: 0.042 against 0.06); the customer markup is not counted here", () => {
    for (const id of LIMA) {
      for (let n = 1; n <= 100; n++) {
        const ours = Math.max(0.02, 0.002 * n);
        expect(tregBill(id, n) - ours, `${id} ${n}`).toBeLessThanOrEqual(0.018 + 1e-9);
      }
    }
    expect([R6(Math.max(0.02, 0.002 * 21)), R6(tregBill(LIMA[0], 21))]).toEqual([0.042, 0.06]);
  });
});
