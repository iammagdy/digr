import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { DEFAULT_PRICING_BASIS, unitPricePointsFromCost } from "../src/lib/recordPricing";
import { callMoney } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { billRequestCapUsd } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, holdUsdOf, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { cappedCallOf } from "../src/lib/treg/requestCap";
import { undoRetired41 } from "./helpers/retired41";
import { R19_A, R19_RETIRED, undoRev19 } from "./helpers/rev19";
import { R20_IDS } from "./helpers/rev20";

/**
 * OPS-TREG-price-rev12 (Tier A, revision 12; D-0719/D-0722/D-0723; D-0648 provider price update). Source of every TREG number below: ProvAn run_20261221_1300 treg_diff_summary.json (TREG's public docs, seen 2026-12-21)
 * and run_20261220_1500 for the SpyFu row maximum; no TREG call was made (0 USD). Ids are named here only as test pins of the data.
 *
 * The cap rule (HoCR Gate 1 r1, P2-1/P2-2): the invariant for every id below is TREG's minimum accepted ceiling <= the header the gateway sends <= the customer charge of one call (10 x usd).
 *  - I1 (price rises only): the catalog usd is TREG's new price. The two hold-only ids (a transcript, a keyword list) keep their price and are protected by I2 and I3.
 *  - I2: the customer charge covers min(TREG's worst charge, the header): a dearer source is refused for free by the header, so it is never billed.
 *  - I3: the header is not below what TREG refuses below.
 */
// [id, was (rev 11 price), new usd, TREG's minimum accepted ceiling, TREG's worst charge (null = its new price)]
type Row = readonly [string, number, number, number, number | null];
const RISES: ReadonlyArray<Row> = [
  ["anyapi.instagram.hashtag_top_posts", 0.0015, 0.00187, 0.00187, null],
  ["anyapi.instagram.search.reels", 0.0015, 0.00186, 0.00186, null],
  ["anyapi.instagram.search_locations", 0.0011, 0.0024, 0.0024, null],
  ["anyapi.instagram.stories_thin", 0.0015, 0.00183, 0.00183, null],
  ["anyapi.linkedin.article", 0.00569, 0.00616, 0.00616, null],
  ["anyapi.linkedin.email.work.find", 0.011, 0.012, 0.012, null],
  ["anyapi.linkedin.search.jobs.full", 0.0286, 0.0312, 0.0312, null],
  ["anyapi.reddit.trending_posts", 0.0002, 0.0003, 0.0003, null],
  ["anyapi.tiktok.ad_transparency_search", 0.0005, 0.0008, 0.0008, null],
  ["anyapi.tiktok_shop.creator", 0.0055, 0.006, 0.006, null],
  ["anyapi.twitter.community", 0.0001, 0.00012, 0.00012, 0.0032],
  ["anyapi.twitter.community_tweets", 0.00045, 0.00049, 0.00049, null],
  ["anyapi.youtube.channel_contact", 0.0718, 0.11, 0.11, 0.452],
];
// hold-only ids: the price is kept, `hold_usd` is added. [id, usd, hold, TREG minimum ceiling, TREG worst]
const HOLDS: ReadonlyArray<Row> = [
  ["anyapi.tiktok.video_transcript_full", 0.0176, 0.095, 0.095, 0.0995],
];
// DT-20261230-TREG-DRIFT CHANGED (revision 19): keywords-for-app left revision 12 (revision 19 prices it per record, with no hold).
const LEFT_AT_19 = "dataforseo.x.dataforseo-labs-google-keywords-for-app-live";
const SPYFU = ["spyfu.google.domain.competitors", "spyfu.google.domain.ppc_competitors"] as const;
// OPS-TREG-price-rev13 CHANGED (A1, D-0781): revision 13 adds 7 Findymail entries (sinceRev 13); two of them (domain, reverse-email) were main's revision-10 cap-only entries. They are not revision-12 ids: they are left out of the "rest" digest below, which is the revision-12 file's rest of 827 entries (it was 829 with those two).
const R13_FINDYMAIL = ["findymail.search.business-profile", "findymail.search.company", "findymail.search.domain", "findymail.search.name", "findymail.search.phone", "findymail.search.reverse-email", "findymail.technologies"];
const R14_IDS = ["akta.companies.enrich", "dataforseo.google.serp.organic", "leadsforge.people.search", "leadsforge.people.search.count", "leadsforge.companies.lookalike.preview"]; // OPS-TREG-price-rev14 (PART 2, D-0788): the 5 ids of revision 14, proven in tests/ops-treg-price-rev14.test.ts
const CHANGED = [...RISES.map((r) => r[0]), ...HOLDS.map((r) => r[0]), ...SPYFU].sort();
const ROUTED: ReadonlyArray<[string, number]> = [
  ["treg.instagram.search.reels", 0.01476],
  ["treg.instagram.post.comments", 0.01476],
  ["treg.tiktok.search.videos", 0.01476],
  ["treg.facebook.user.profile", 0.015],
  ["treg.x.search.posts", 0.01476],
];

type Entry = { id: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; hold_usd?: number; bill?: { request_cap_x?: number; rows?: { path: string; default: number; max: number; send?: boolean } } }; since: string; sinceRev?: number };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const usdPerPoint = DEFAULT_PRICING_BASIS.creditValueEgp / DEFAULT_PRICING_BASIS.usdToEgp;
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as { revision: number; entries: Entry[] };
const R16_IDS = SYNC.entries.filter((e) => e.sinceRev === 16).map((e) => e.id); // OPS-TREG-price-rev16 (D-0810): the 4 price_sync ids of revision 16 (2 icypeas, 2 influencersclub), proven in tests/ops-treg-price-rev16.test.ts
const R15_IDS = SYNC.entries.filter((e) => e.sinceRev === 15).map((e) => e.id); // OPS-TREG-price-rev15 (D-0796): the 22 DFS per_result ids of revision 15, proven in tests/ops-treg-price-rev15.test.ts
const entryOf = (id: string) => SYNC.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;
const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
/** The money of ONE request exactly as the gateway builds it (agent/src/gateway.ts: minBound, declared cap, hold), with plenty of money left. */
const header = (id: string, params: Record<string, unknown> = {}): number => {
  const e = ep(id);
  const estimate = estimateCallUsd(e, params, catalog);
  const hold = holdUsdOf(e);
  const cap = billRequestCapUsd(e, estimate);
  const minBound = Math.max(tregCallBoundUsd(estimate), hold);
  return callMoney(10, estimate, 1, { ...(cap !== null ? { perRequestCapUsd: Math.max(cap, minBound) } : {}), ...(hold > 0 ? { holdUsd: hold } : {}) })!.perRequestUsd;
};
/** What the customer pays for one call of the id, on the real pricing path (points -> USD at the 10 x markup). */
const callCharge = (id: string) => {
  const ec = expectedCost(ep(id), catalog, undefined);
  const rows = Math.max(1, Math.round(ec.rowsPerCall));
  return priceMissionByCode([{ rows, costPerRowUsd: ec.usdPerItem as number, deliver: true }]).unitPricePoints * rows * usdPerPoint;
};

// DT-20261229-PRICE-REV18 CHANGED (D-0982): revisions 17 and 18 are bound to literal ids, like the older revisions (REV17 G2 follow-up, D-1000).
const R17_IDS = ["branddev.brand.ai.products", "branddev.brand.ai.query", "branddev.brand.fonts", "branddev.brand.naics", "branddev.brand.retrieve", "branddev.brand.retrieve-by-email", "branddev.brand.retrieve-by-isin", "branddev.brand.retrieve-by-name", "branddev.brand.retrieve-by-ticker", "branddev.brand.retrieve-simplified", "branddev.brand.screenshot", "branddev.brand.styleguide", "branddev.brand.transaction-identifier", "branddev.web.crawl", "branddev.web.map", "branddev.web.scrape", "branddev.web.search", "findymail.search.business-profile", "findymail.search.company", "findymail.search.domain", "findymail.search.name", "findymail.search.phone", "findymail.search.reverse-email", "findymail.technologies", "firecrawl.web.batch-scrape", "firecrawl.web.crawl", "firecrawl.web.map", "firecrawl.web.scrape", "firecrawl.web.search"];
const R18_IDS = ["crawl4ai.amazon.product.reviews", "crawl4ai.glassdoor.company.reviews", "crawl4ai.hackernews.jobs.hiring", "crawl4ai.research.search.papers", "crawl4ai.stocks.company.profile", "crawl4ai.stocks.quote.live", "crawl4ai.web.feed.read", "justoneapi.x.jd-get-item-detail-v3", "justoneapi.x.taobao-get-item-detail-v2", "tikhub.x.douyin-xingtu-v2-get-author-base-info", "tikhub.x.douyin-xingtu-v2-get-author-business-card-info", "tikhub.x.douyin-xingtu-v2-get-author-cp-info", "tikhub.x.douyin-xingtu-v2-get-author-link-info", "tikhub.x.douyin-xingtu-v2-get-author-show-items", "tikhub.x.douyin-xingtu-v2-get-author-spread-info", "tikhub.x.douyin-xingtu-v2-search-creator", "tikhub.x.linkedin-web-v2-get-company-posts", "tikhub.x.linkedin-web-v2-get-company-profile", "tikhub.x.linkedin-web-v2-get-job-detail", "tikhub.x.linkedin-web-v2-get-post-detail", "tikhub.x.linkedin-web-v2-get-user-posts", "tikhub.x.linkedin-web-v2-get-user-profile", "tikhub.x.linkedin-web-v2-search-jobs", "tikhub.x.twitter-web-fetch-search-timeline", "tikhub.x.youtube-web-v2-get-video-streams-v2"];

describe("OPS-TREG-price-rev12: the data", () => {
  it("revision 15 (D-0796) in the file and the pins; 855 entries, sorted and unique, and the validator accepts the file", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the pins moved 15 -> 16; the entry count stays 855 (4 entries edited in place).
    // OPS-TREG-price-rev15 CHANGED (D-0796): the pins moved 14 -> 15; the entry count stays 855 (the 22 DFS per_result entries were edited in place).
    // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): the pins moved 13 -> 14 and the entry count 851 -> 855 (4 new entries: Akta cap-only, 3 leadsforge; the DFS serp organic entry was edited in place).
    // OPS-TREG-price-rev13 CHANGED (A1, D-0781): the pins moved 12 -> 13 and the entry count 846 -> 851 (5 new Findymail entries; 2 more were edited in place).
    // OPS-TREG-price-rev17 CHANGED (D-0838): the pins moved 16 -> 17 and the count 855 -> 870 (15 new entries) (the exact 29 revision-17 ids are pinned in tests/ops-treg-price-rev17.test.ts R17-T1).
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion);
    expect(createHash("sha256").update(RAW).digest("hex")).toBe(PRICE_SYNC_SHA256);
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): +25 entries, 870 -> 895 (count only).
    expect(SYNC.entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    for (const e of SYNC.entries) expect(e.sinceRev === undefined || e.sinceRev <= 12 || (e.sinceRev === 13 && R13_FINDYMAIL.includes(e.id)) || (e.sinceRev === 14 && R14_IDS.includes(e.id)) || (e.sinceRev === 15 && R15_IDS.includes(e.id)) || (e.sinceRev === 16 && R16_IDS.includes(e.id)) || (e.sinceRev === 17 && R17_IDS.includes(e.id)) || (e.sinceRev === 18 && R18_IDS.includes(e.id)) || (e.sinceRev === 19 && (R19_A.includes(e.id) || R19_RETIRED.includes(e.id))) || (e.sinceRev === 20 && R20_IDS.includes(e.id)), e.id).toBe(true); // DT-20270101-PRICE-REV20 CHANGED: revision 20 stamps its 26 ids (allowed by exact id only). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19 stamps the 20 A ids and the 51 retired ids
  });
  it("exactly 16 entries carry sinceRev 12: 13 price rises, 1 hold, 2 SpyFu row maxima", () => {
    const r12 = SYNC.entries.filter((e) => e.sinceRev === 12).map((e) => e.id);
    expect(r12).toEqual(CHANGED);
    expect(r12).toHaveLength(16);
  });
  it("every other entry is main's, byte for byte: a pinned digest of the entries outside the 17, the 7 revision-13 Findymail ids, the 5 revision-14 ids, the 22 revision-15 DFS ids and the 4 revision-16 ids (T3)", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the 4 revision-16 ids are left out too (804 -> 800 entries; they are the only entries that moved); the digest is main's over the same 800 entries (computed on main's file and on this file with the same id sets: equal; proven again in tests/ops-treg-price-rev16.test.ts T11).
    // OPS-TREG-price-rev15 CHANGED (D-0796): the 22 revision-15 DFS ids are left out too (they are the only entries that moved); the digest is main's over the same entries (proven by the control run in the OPS doc and tests/ops-treg-price-rev15.test.ts T2).
    // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 827 -> 826 entries; the DFS serp organic entry (a cap-only entry before) is one of the 5 revision-14 ids now, the 4 other new ids are not in main's file; the digest is the old one over the same entries minus that one.
    // OPS-TREG-price-rev17 CHANGED (D-0838): the revision-17 ids are left out too (800 -> 793 entries); the digest is main's over the same 793 entries.
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the revision-18 ids are left out too; the count and the digest stay as they were.
    // DT-20261229-RETIRED-41: measured on the entries with the withdrawal undone; the old pin must come back unchanged
    // DT-20261230-TREG-DRIFT (revision 19): measured with revision 19 undone first; the old pin must come back unchanged
    const rest = undoRetired41(undoRev19(SYNC.entries)).filter((e) => !CHANGED.includes(e.id) && e.id !== LEFT_AT_19 /* with revision 19 undone it is a revision-12 entry again, as it was when this digest was pinned */ && !R13_FINDYMAIL.includes(e.id) && !R14_IDS.includes(e.id) && !R15_IDS.includes(e.id) && !R16_IDS.includes(e.id) && e.sinceRev !== 17 && e.sinceRev !== 18);
    expect(rest).toHaveLength(793);
    expect(createHash("sha256").update(JSON.stringify(rest)).digest("hex")).toBe("07825ea8fb74c3166d31a8fc7ec0027a24cd66481c8a6cbd8742f0db301a2749");
  });
});

describe("T1 the 13 price rises: TREG's new price, header and customer charge (I1, I2, I3)", () => {
  it.each(RISES)("%s: snapshot holds the old price, the loaded catalog the new one; the entry keeps cap 1.2 and says why", (id, was, now) => {
    expect(ep(id, baseline).cost).toMatchObject({ unit: "call", usd: was });
    expect(ep(id).cost).toMatchObject({ unit: "call", usd: now });
    expect(ep(id).cost?.hold_usd).toBeUndefined();
    expect(estimateCallUsd(ep(id), {}, catalog)).toBe(now);
    expect(entryOf(id)).toMatchObject({ was: { unit: "call", usd: was }, now: { unit: "call", usd: now, bill: { request_cap_x: 1.2 } }, since: "2026-12-21", sinceRev: 12 });
    expect(Object.keys(entryOf(id).now).sort()).toEqual(["bill", "unit", "usd"]);
    expect(now).toBeGreaterThan(was);
  });
  it.each(RISES)("%s: points = usd x 5500; I3 header >= TREG's minimum ceiling; I2 customer charge >= min(TREG worst, header)", (id, _was, now, minCeiling, worst) => {
    expect(unitPricePointsFromCost(now)).toBeCloseTo(now * 5500, 6);
    const h = header(id);
    expect(h).toBeGreaterThanOrEqual(minCeiling);
    expect(callCharge(id)).toBeGreaterThanOrEqual(Math.min(worst ?? now, h) - 1e-12);
    expect(callCharge(id)).toBeGreaterThanOrEqual(now - 1e-12); // I1
  });
  it("the four cheap ids sit on the gateway's 0.001 floor, not on 1.2 x usd (HoCR P2-3): the real header is the larger one", () => {
    for (const id of ["anyapi.reddit.trending_posts", "anyapi.tiktok.ad_transparency_search", "anyapi.twitter.community", "anyapi.twitter.community_tweets"]) {
      expect(header(id), id).toBe(0.001);
      expect(billRequestCapUsd(ep(id), estimateCallUsd(ep(id), {}, catalog)), id).toBeLessThan(0.001);
    }
  });
  it("the biggest rise, instagram.search_locations: 0.0011 -> 0.0024 (+118%), 6.05 -> 13.2 points, header 0.00288", () => {
    expect(unitPricePointsFromCost(0.0011)).toBeCloseTo(6.05, 9);
    expect(unitPricePointsFromCost(0.0024)).toBeCloseTo(13.2, 9);
    expect(header("anyapi.instagram.search_locations")).toBe(0.00288);
  });
  it("only linkedin.email.work.find moves a pinned company-world quote (+1.7%, D-0722 ruling 2); its customer charge covers the new cost", () => {
    expect(unitPricePointsFromCost(0.012) / unitPricePointsFromCost(0.011)).toBeCloseTo(12 / 11, 9);
    expect(callCharge("anyapi.linkedin.email.work.find")).toBeGreaterThanOrEqual(0.012);
  });
});

describe("T2 the cap is part of the proof (mutant: cap 1.2 -> 1.0 must fail here, HoCR P2-4)", () => {
  it.each(RISES)("%s: request_cap_x is 1.2 and the declared cap is 1.2 x the new price (rounded up to the micro-dollar)", (id, _was, now) => {
    expect(ep(id).cost?.bill?.request_cap_x).toBe(1.2);
    expect(billRequestCapUsd(ep(id), now)).toBe(Math.ceil(now * 1.2 * 1e6 - 1e-6) / 1e6);
  });
});

describe("T5 the two hold-only ids: the price is kept, the hold covers TREG's worst call", () => {
  it.each(HOLDS)("%s: usd %f unchanged, hold_usd %f, header >= TREG's minimum ceiling and the hold, customer charge >= min(worst, header)", (id, usd, hold, minCeiling, worst) => {
    expect(ep(id, baseline).cost).toMatchObject({ unit: "call", usd });
    expect(ep(id).cost).toMatchObject({ unit: "call", usd, hold_usd: hold });
    expect(hold).toBeGreaterThan(usd);
    expect(hold).toBeLessThanOrEqual(1);
    expect(holdUsdOf(ep(id))).toBe(hold);
    expect(entryOf(id)).toMatchObject({ now: { unit: "call", usd, hold_usd: hold, bill: { request_cap_x: 1.2 } }, since: "2026-12-21", sinceRev: 12 });
    expect(header(id)).toBeGreaterThanOrEqual(Math.max(minCeiling, hold));
    expect(callCharge(id)).toBeGreaterThanOrEqual(Math.min(worst ?? usd, header(id)) - 1e-12);
    expect(estimateCallUsd(ep(id), {}, catalog)).toBe(usd); // the quote does not move
  });
  it("the transcript: today's header 0.02112 is below AnyAPI's minimum 0.095, so every call was refused; now the header is 0.095 and the customer pays 0.176 (>= the worst real charge 0.0995)", () => {
    expect(billRequestCapUsd(ep("anyapi.tiktok.video_transcript_full"), 0.0176)).toBe(0.02112);
    expect(header("anyapi.tiktok.video_transcript_full")).toBe(0.095);
    expect(unitPricePointsFromCost(0.0176) * usdPerPoint).toBeCloseTo(0.176, 9); // the pure markup of the price: 10 x
    expect(unitPricePointsFromCost(0.0176) * usdPerPoint).toBeGreaterThanOrEqual(0.0995);
    expect(callCharge("anyapi.tiktok.video_transcript_full")).toBeGreaterThanOrEqual(0.176); // the real pricing path adds to it, never less
  });
  it("keywords-for-app-live: with no limit the header carries the default 100 rows (0.0288), and the customer charge is never below it", () => {
    // DT-20261230-TREG-DRIFT CHANGED (revision 19): 0.132 -> 0.0288
    expect(header("dataforseo.x.dataforseo-labs-google-keywords-for-app-live")).toBe(0.0288);
    expect(unitPricePointsFromCost(0.0132) * usdPerPoint).toBeCloseTo(0.132, 9); // the pure markup of the price: 10 x; D-0701: CTO re-reads the live markup before merge
    expect(callCharge("dataforseo.x.dataforseo-labs-google-keywords-for-app-live")).toBeGreaterThanOrEqual(0.0288);
  });
  it("a planning call may hold at most half of what is left: on a small budget the 0.095 hold is refused (availability only, nothing is spent)", () => {
    expect(callMoney(0.1, 0.0176, 1, { maxShare: 0.5, holdUsd: 0.095 })).toBeNull();
    expect(callMoney(0.3, 0.0176, 1, { maxShare: 0.5, holdUsd: 0.095 })?.perRequestUsd).toBeGreaterThanOrEqual(0.095);
  });
  it("R7 (residual, HoCR P2-7): the STAGE path (requestCap.ts) does not carry hold_usd, so its header stays 1.2 x usd; those two ids are still refused for free there, never under-charged", () => {
    expect(cappedCallOf("anyapi.tiktok.video_transcript_full", {})?.capUsd).toBe(0.02112);
    expect(cappedCallOf("dataforseo.x.dataforseo-labs-google-keywords-for-app-live", {})?.capUsd).toBe(0.0288); // DT-20261230-TREG-DRIFT CHANGED (revision 19): 0.01584 -> 0.0288
  });
});

describe("T6 SpyFu: the row maximum 1000 -> 550 only; estimate and header only go down; the price is untouched", () => {
  it.each(SPYFU)("%s: rows max 550, price 0.0002 per row unchanged, sinceRev 12", (id) => {
    expect(entryOf(id)).toMatchObject({ now: { unit: "row", usd: 0.0002, bill: { rows: { path: "pageSize", default: 10, max: 550, send: true }, request_cap_x: 1.2 }, quote_floor: true }, since: "2026-12-21", sinceRev: 12 });
    expect(ep(id).cost).toMatchObject({ unit: "row", usd: 0.0002 });
    expect(ep(id, baseline).cost).toMatchObject({ unit: "row", usd: 0.0002 });
  });
  it.each(SPYFU)("%s: 10 rows is 0.002, 550 rows 0.11; a request for 551..1000 rows is sealed at 550 (estimate 0.11, header 0.132; it was 0.2 and 0.24 at 1000)", (id) => {
    expect(estimateCallUsd(ep(id), {}, catalog)).toBeCloseTo(0.002, 9);
    for (const pageSize of [550, 551, 1000]) {
      expect(estimateCallUsd(ep(id), { pageSize }, catalog), `${pageSize}`).toBeCloseTo(0.11, 9);
      expect(header(id, { pageSize }), `${pageSize}`).toBeCloseTo(0.132, 9);
    }
  });
  it("no SpyFu price of 0.0005 exists in the file: that price waits for CTO's real-charge proof (out of this PR)", () => {
    expect(SYNC.entries.filter((e) => e.id.startsWith("spyfu.") && e.now.usd === 0.0005)).toEqual([]);
    expect(entryOf("spyfu.google.domain.competitors").now.usd).toBe(0.0002);
  });
});

describe("T7 counter-cases: what TREG's diff touched but this PR must leave alone", () => {
  it("the DataForSEO trio is priced per result since revision 19, with cap 1.2 and no hold", () => {
    // DT-20261230-TREG-DRIFT CHANGED (revision 19): call 0.024072 -> record 0.000036 (+ call fee 0.024); call 0.0015 -> review 0.0000375
    for (const [id, unit, usd] of [["dataforseo.x.backlinks-bulk-pages-summary-live", "record", 0.000036], ["dataforseo.x.business-data-trustpilot-reviews-task-post", "review", 0.0000375]] as const) {
      expect(ep(id).cost).toMatchObject({ unit, usd, bill: { request_cap_x: 1.2 } });
      expect(holdUsdOf(ep(id))).toBe(0);
      expect(entryOf(id).sinceRev).toBe(19);
    }
    expect(ep("dataforseo.x.backlinks-bulk-pages-summary-live").cost?.bill?.call_fee_usd).toBe(0.024);
    expect(ep("dataforseo.x.dataforseo-labs-google-keywords-for-app-live").cost?.unit).toBe("record");
  });
  it("backlinks and trustpilot: the worst real charge a request can reach stays below what the customer pays", () => {
    expect(header("dataforseo.x.backlinks-bulk-pages-summary-live")).toBeLessThan(callCharge("dataforseo.x.backlinks-bulk-pages-summary-live"));
    expect(header("dataforseo.x.business-data-trustpilot-reviews-task-post")).toBeLessThan(callCharge("dataforseo.x.business-data-trustpilot-reviews-task-post"));
  });
  it("apify.linkedin.search.jobs: TREG's price and call fee are unchanged (only the note moved): the entry is main's", () => {
    expect(ep("apify.linkedin.search.jobs").cost).toMatchObject({ unit: "result", usd: 0.001, bill: { call_fee_usd: 0.001 } });
    expect(entryOf("apify.linkedin.search.jobs").sinceRev).not.toBe(12);
  });
  it("the five note-only ids and the five untouched neighbours keep their price", () => {
    for (const id of ["anyapi.facebook.page_contact", "anyapi.google.search_100", "treg.companies.search", "treg.companies.similar", "treg.people.search", "anyapi.facebook.ad_details", "anyapi.tiktok.audience_demographics"]) {
      const e = ep(id);
      expect(e, id).toBeDefined();
      expect(e.cost?.usd, id).toBe(ep(id, baseline).cost?.usd);
      expect(SYNC.entries.find((x) => x.id === id)?.sinceRev, id).not.toBe(12);
    }
  });
});

describe("T8 routed ids: TREG's drops (and the reels rise) move no customer price", () => {
  it.each(ROUTED)("%s: priced at its worst sibling %f before and after (routed_worst_sibling), never an entry of its own", (id, usd) => {
    expect(ep(id).kind).toBe("routed");
    expect(unitCost(ep(id), catalog)).toMatchObject({ usd, unit: "call", basis: "routed_worst_sibling" });
    expect(unitCost(ep(id, baseline), baseline)).toMatchObject({ usd, unit: "call", basis: "routed_worst_sibling" });
    expect(SYNC.entries.some((e) => e.id === id)).toBe(false);
  });
  it("a price-sync entry for a routed id still fails loudly (ineligible endpoint), so the drops cannot be written by mistake", () => {
    const copy = structuredClone(SYNC);
    copy.entries.push({ id: "treg.x.search.posts", was: { unit: "call", usd: 0.00075 }, now: { unit: "call", usd: 0.00065 }, since: "2026-12-21", sinceRev: 12 });
    copy.entries.sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(() => validatePriceSyncFile(copy, baseline, PINNED_PRICE_IDS)).toThrow(/ineligible endpoint/);
  });
});

describe("T4 cards: an unapproved card priced before revision 12 on a changed id is re-quoted; others are not", () => {
  it.each(CHANGED)("%s: a revision-11 card is re-quoted (0 money calls), a revision-12 card is not", (id) => {
    expect(planNeedsRequote(plan(id, 11), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 12), catalog)).toBe(false);
  });
  it("a card that reads only untouched ids (a DFS id without a hold, a routed id, the apify id) is not re-quoted", () => {
    for (const id of ["treg.x.search.posts", "apify.linkedin.search.jobs", "anyapi.facebook.page_contact"]) expect(planNeedsRequote(plan(id, 11), catalog), id).toBe(false);
  });
});
