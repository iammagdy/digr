import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { CONTEXTDEV_USD_PER_CREDIT, FIRECRAWL_USD_PER_CREDIT } from "../src/lib/multiProvider/catalog";
import { callMoney } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { routeReplay } from "../src/lib/servicePagePrice";
import { billRequestCapUsd, sealBillRows } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, holdUsdOf, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { SYNC_BOUNDS, validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { readHoldFixture } from "../scripts/capabilities/request-cap-b2";
import { undoRetired41 } from "./helpers/retired41";
import { historicalInputs, restoreRegistrySources } from "./helpers/catalogInputSchema";
import { catalogWithoutRev19, undoRev19 } from "./helpers/rev19";
import { putBackRev20, undoRev20InPlace } from "./helpers/rev20"; // DT-20270101-PRICE-REV20 CHANGED: the 4 registry rows revision 20 regenerates are put back, so the digest stays as pinned

/**
 * DT-20261230-PRICE-REV17 (revision 17; Tier A; D-0838 one price-lowering revision, D-0842 plan frozen, D-0975 gate v2).
 * TREG's published cost fell for firecrawl (credit 0.001 USD), Context.dev / branddev (credit 0.002 USD) and, in variant A, FindyMail (finder credit 0.0198 USD).
 * Every price below is TREG's published credit x credits, pinned as a literal; no TREG call is made here (0 USD).
 * WITH_FINDYMAIL is the one switch between the gate's two variants (A = true, B = false).
 */
const WITH_FINDYMAIL = true;
const fm = <T,>(rows: T[]): T[] => (WITH_FINDYMAIL ? rows : []);
const pick = <T,>(a: T, b: T): T => (WITH_FINDYMAIL ? a : b);

const FC_CREDIT = 0.001;
const BD_CREDIT = 0.002;
const FM_CREDIT = 0.0198;
const BRAND10 = ["retrieve", "retrieve-by-email", "retrieve-by-isin", "retrieve-by-name", "retrieve-by-ticker", "retrieve-simplified", "styleguide", "naics", "ai.products", "ai.query", "transaction-identifier"].map((s) => `branddev.brand.${s}`);
const EMP = "findymail.search.employees";

/** A price_sync id of revision 17: main's price (`before`), TREG's credit and credits, and the header of one request at a 1 USD pool (`capped` = an entry that keeps the 1.2 request cap). */
interface Row { id: string; before: number; credit: number; credits: number; after: number; header: number; capped: boolean }
const row = (id: string, before: number, credit: number, credits: number, after: number, header: number, capped: boolean): Row => ({ id, before, credit, credits, after, header, capped });
const FIRECRAWL: Row[] = [
  row("firecrawl.web.batch-scrape", 0.05, FC_CREDIT, 10, 0.01, 0.012, true),
  row("firecrawl.web.crawl", 0.05, FC_CREDIT, 10, 0.01, 0.012, true),
  row("firecrawl.web.map", 0.005, FC_CREDIT, 1, 0.001, 0.05, false),
  row("firecrawl.web.scrape", 0.005, FC_CREDIT, 1, 0.001, 0.05, false),
  row("firecrawl.web.search", 0.01, FC_CREDIT, 2, 0.002, 0.0024, true),
];
const BRANDDEV: Row[] = [
  row("branddev.web.crawl", 0.02534, BD_CREDIT, 10, 0.02, 0.024, true),
  row("branddev.web.map", 0.002534, BD_CREDIT, 1, 0.002, 0.0024, true),
  row("branddev.web.scrape", 0.002534, BD_CREDIT, 1, 0.002, 0.0024, true),
  row("branddev.web.search", 0.002534, BD_CREDIT, 1, 0.002, 0.0024, true),
  ...BRAND10.map((id) => row(id, 0.02534, BD_CREDIT, 10, 0.02, 0.4, false)),
  row("branddev.brand.fonts", 0.01267, BD_CREDIT, 5, 0.01, 0.2, false),
  row("branddev.brand.screenshot", 0.002534, BD_CREDIT, 1, 0.002, 0.05, false),
];
const FINDYMAIL: Row[] = [
  ...["search.business-profile", "search.company", "search.domain", "search.name", "search.reverse-email"].map((s) => row(`findymail.${s}`, 0.049, FM_CREDIT, 1, 0.0198, 0.02376, true)),
  row("findymail.search.phone", 0.49, FM_CREDIT, 10, 0.198, 0.2376, true),
  row("findymail.technologies", 0.049, FM_CREDIT, 1, 0.0198, 0.02376, true),
];
const ROWS = [...FIRECRAWL, ...BRANDDEV, ...fm(FINDYMAIL)];
const ids = (rows: Row[]) => rows.map((r) => r.id).sort();
const CAPPED = ROWS.filter((r) => r.capped);
const NEW15 = ["firecrawl.web.map", "firecrawl.web.scrape", ...BRAND10, "branddev.brand.fonts", "branddev.brand.screenshot"].sort();
/** Moves with no price_sync entry: the routed ids (priced at the worst sibling) and, in A, the pinned employees row. */
const DERIVED = ["treg.web.map", ...fm([EMP, "treg.people.phone.find"])];
const CHANGED = new Set([...ids(ROWS), ...DERIVED]);

type Entry = { id: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; bill?: { request_cap_x?: number } }; since: string; sinceRev?: number };
type Sync = { revision: number; entries: Entry[] };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as Sync;
const REG = readFileSync("data/capabilities/registry.json", "utf8");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const digest = (v: unknown) => sha(JSON.stringify(v));
const R6 = (x: number) => Number(x.toFixed(6));
const entryOf = (id: string, s: Sync = SYNC) => s.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;

/** The money of ONE request as the gateway builds it (same chain as tests/ops-treg-price-rev16.test.ts). */
const request = (id: string, params: Record<string, unknown>, c: TregCatalog = catalog) => {
  const e = ep(id, c);
  const estimate = estimateCallUsd(e, sealBillRows(e, params), c);
  const hold = holdUsdOf(e);
  const cap = billRequestCapUsd(e, estimate);
  const minBound = Math.max(tregCallBoundUsd(estimate), hold);
  const m = callMoney(1, estimate, 1, { ...(cap !== null ? { perRequestCapUsd: Math.max(cap, minBound) } : {}), ...(hold > 0 ? { holdUsd: hold } : {}) });
  return { estimate: R6(estimate), header: m ? m.perRequestUsd : null };
};
/** A copy of the loaded catalog with one price changed (mutants only). */
const priced = (id: string, usd: number): TregCatalog => {
  const e = { ...ep(id), cost: { ...ep(id).cost!, usd } };
  return { ...catalog, byId: new Map(catalog.byId).set(id, e), endpoints: catalog.endpoints.map((x) => (x.id === id ? e : x)) };
};

/* The checks the data must pass; R17-T6 runs each of them on a mutant and expects it to report. */
const basisViolations = (s: Sync) => ROWS.filter((r) => entryOf(r.id, s).now.usd !== R6(r.credit * r.credits)).map((r) => r.id);
const revisionIds = (s: Sync) => s.entries.filter((e) => e.sinceRev === 17).map((e) => e.id);
const billedNewIds = (s: Sync) => NEW15.filter((id) => entryOf(id, s).now.bill !== undefined);
const outsideEntries = (s: Sync) => undoRetired41(undoRev19(s.entries)).filter((e) => !CHANGED.has(e.id) && e.sinceRev !== 18); // DT-20261229-PRICE-REV18 CHANGED (D-0982): revision-18 entries are left out too.
const OUTSIDE = pick(
  // DT-20261229-PRICE-REV18 CHANGED (D-0982): variant A (live) re-measured on main 77ef4c03 without the 27 revision-18 ids; variant B is not used.
  { entries: 841, sync: "2ce0757c5ec8dc76a06acd12dee214452cda2cea29e727e33f7b26301a42cea0", endpoints: 3222, costInputs: "2f499ed1fb75fa27ccf6b03d8182448484bd40497a354a4c4d4a1594f25cd6f6", replay25000: "db64455cfc8a9d23a4b516d11881f99fa5694d2b878f8a8894da709893c0545c", replay600: "fa22a1ba18541f79f8e371f774dfbc9a38d3f2c053e6f1324cd67a4116112d25" },
  { entries: 848, sync: "aa9ebfe28f575c1d660aadac3fa93eacf91a811d6fbf1f1d85966193d5b210b6", endpoints: 3258, costInputs: "296990dc13ecb2e43e883429d5a87415a62a4ba746b61757dd2f0168e3f112d3", replay25000: "cedad39a26bdacc3b086d165bc738c74f7c49450db50afb0b7937d736bc773f8", replay600: "f5b5ca71bd9f1439d75dee5102f9f5a91df15deaacdd47d0e1b171801c32b04d" },
);

// DT-20261229-PRICE-REV18 CHANGED (D-0982): the one registry row revision 18 moves (X search timeline, 0.001 -> 0.003 USD) is put back, so the pinned digest stays main's.
const putBackRev18 = (line: string) => (line.includes('"key":"tikhub.x.twitter-web-fetch-search-timeline#social.parents"') ? line.replace('"usd":0.003,', '"usd":0.001,').replace('"usd_per_row":0.0006,', '"usd_per_row":0.0002,') : line);

// DT-20261229-PRICE-REV18 CHANGED (D-0982): the 25 revision-18 ids and the 2 routed ids priced at their worst sibling; endpoint digests leave them out, as on main.
const REV18_MOVED = new Set(["crawl4ai.amazon.product.reviews", "crawl4ai.glassdoor.company.reviews", "crawl4ai.hackernews.jobs.hiring", "crawl4ai.research.search.papers", "crawl4ai.stocks.company.profile", "crawl4ai.stocks.quote.live", "crawl4ai.web.feed.read", "justoneapi.x.jd-get-item-detail-v3", "justoneapi.x.taobao-get-item-detail-v2", "tikhub.x.douyin-xingtu-v2-get-author-base-info", "tikhub.x.douyin-xingtu-v2-get-author-business-card-info", "tikhub.x.douyin-xingtu-v2-get-author-cp-info", "tikhub.x.douyin-xingtu-v2-get-author-link-info", "tikhub.x.douyin-xingtu-v2-get-author-show-items", "tikhub.x.douyin-xingtu-v2-get-author-spread-info", "tikhub.x.douyin-xingtu-v2-search-creator", "tikhub.x.linkedin-web-v2-get-company-posts", "tikhub.x.linkedin-web-v2-get-company-profile", "tikhub.x.linkedin-web-v2-get-job-detail", "tikhub.x.linkedin-web-v2-get-post-detail", "tikhub.x.linkedin-web-v2-get-user-posts", "tikhub.x.linkedin-web-v2-get-user-profile", "tikhub.x.linkedin-web-v2-search-jobs", "tikhub.x.twitter-web-fetch-search-timeline", "tikhub.x.youtube-web-v2-get-video-streams-v2", "treg.linkedin.post.detail", "treg.linkedin.user.posts"]);

describe("R17-T1 the data files: the revision-17 set, today's revision, count and sha pin", () => {
  it("the file and the pin agree, the sha matches, the entries are sorted and unique, the validator accepts the file, exactly the listed ids carry sinceRev 17", () => {
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (stamp only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18 (stamp only).
    // DT-20261229-RETIRED-41 CHANGED: the sha moved with the 41 withdrawals (revision stays 18); the file with them undone is still main's.
    expect(createHash("sha256").update(`${JSON.stringify({ ...SYNC, revision: 18, entries: undoRetired41(undoRev19(SYNC.entries)) }, null, 2)}\n`).digest("hex")).toBe("2f2224ab787b83af6a93c27465a5ce97c2435febe4aabb186fc47bf0ab668ba4");
    expect(PRICE_SYNC_SHA256).toBe(pick("9a9efb129ab1779aa343f0467971f32586cf3676d4c1df8f70f24af2661436b5" /* DT-20270101-PRICE-REV20 CHANGED (revision 20): sha pin only; earlier: DT-20261230-TREG-DRIFT, revision 19 */, "82992ad92760458ed63eadf3da0421c9378a07186ce3a33a517a5fdb5ff3a09b")); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (sha pin only, the 11 old and 15 new entries for this assertion)
    expect(sha(RAW)).toBe(PRICE_SYNC_SHA256);
    expect(RAW).toBe(`${JSON.stringify(SYNC, null, 2)}\n`);
    const all = SYNC.entries.map((e) => e.id);
    expect(all).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): +25 entries (count only).
    expect(all).toEqual([...all].sort());
    expect(new Set(all).size).toBe(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(revisionIds(SYNC)).toEqual(ids(ROWS));
    expect(revisionIds(SYNC)).toHaveLength(pick(29, 22));
    for (const id of revisionIds(SYNC)) expect(entryOf(id).since, id).toBe("2026-12-30");
  });
  it("the pinned employees row (catalog.ts) is at 0.0198 from revision 17 (A), else it keeps revision 13's 0.049 (B)", () => {
    const c = DECLARED_PRICE_CORRECTIONS.find((x) => x.id === EMP)!;
    expect([c.now.usd, c.sinceRev, ep(EMP).cost?.usd]).toEqual(pick([0.0198, 17, 0.0198], [0.049, 13, 0.049]));
    expect(c.why.endsWith("; back to 0.0198 USD on 2026-12-30 (revision 17, D-0838)")).toBe(WITH_FINDYMAIL);
  });
});

describe("R17-T2 per-id shape: `was` is the baseline tuple, the 1.2 cap stays where it was, no new cap", () => {
  it("every revision-17 entry keeps its unit and states the baseline tuple as `was`", () => {
    for (const r of ROWS) {
      const b = ep(r.id, baseline).cost!;
      expect(entryOf(r.id).was, r.id).toEqual({ unit: b.unit, usd: b.usd });
      expect(entryOf(r.id).now.unit, r.id).toBe(b.unit);
    }
  });
  it("the 1.2 request cap is on exactly the existing capped entries; the 15 new entries carry no bill", () => {
    expect(ROWS.filter((r) => entryOf(r.id).now.bill?.request_cap_x === 1.2).map((r) => r.id).sort()).toEqual(ids(CAPPED));
    expect(CAPPED).toHaveLength(pick(14, 7));
    expect(NEW15).toHaveLength(15);
    expect(billedNewIds(SYNC)).toEqual([]);
  });
});

describe("R17-T3 no under-quote: each lowered price is TREG's published credit x credits", () => {
  it.each(ROWS)("$id: $credits credits x $credit = $after", (r) => {
    expect(R6(r.credit * r.credits)).toBe(r.after);
    expect([entryOf(r.id).now.usd, ep(r.id).cost?.usd]).toEqual([r.after, r.after]);
    expect(r.after).toBeLessThan(r.before);
  });
});

describe("R17-T4 the estimate and the header of one request (1.2 x the estimate when capped, else max(0.05, 20 x the estimate))", () => {
  it.each(ROWS)("$id -> estimate $after, header $header", (r) => {
    expect(request(r.id, {})).toEqual({ estimate: r.after, header: r.header });
    expect(r.header).toBe(R6(r.capped ? 1.2 * r.after : Math.max(0.05, 20 * r.after)));
  });
  it("the derived moves: treg.web.map and, in A, employees and treg.people.phone.find", () => {
    expect(request("treg.web.map", {})).toEqual({ estimate: 0.002, header: 0.05 });
    expect(request(EMP, {})).toEqual(pick({ estimate: 0.0198, header: 0.396 }, { estimate: 0.049, header: 0.98 }));
    expect(request("treg.people.phone.find", {})).toEqual({ estimate: pick(0.25, 0.49), header: 1 });
    expect(unitCost(ep("treg.web.map"), catalog)).toMatchObject({ usd: 0.002, basis: "routed_worst_sibling" });
    expect(unitCost(ep("treg.people.phone.find"), catalog)).toMatchObject({ usd: pick(0.25, 0.49), basis: "routed_worst_sibling" });
  });
});

describe("R17-T5 firecrawl crawl and batch-scrape: TREG holds 10 credits (0.01 USD) and the header covers it", () => {
  it.each(["firecrawl.web.crawl", "firecrawl.web.batch-scrape"])("%s: header 0.012 >= hold 0.01; a price of 0.001 would be refused", (id) => {
    const hold = R6(10 * FC_CREDIT);
    expect(request(id, {}).header).toBe(0.012);
    expect(request(id, {}).header!).toBeGreaterThanOrEqual(hold);
    expect(request(id, {}, priced(id, 0.001)).header!).toBeLessThan(hold);
  });
});

/** The request of one hold-fixture cell: every required input from the registry's example, then the cell's row count at the limit input. */
const cellParams = (e: CatalogEndpoint, rowCase: string): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const i of e.inputs as Array<{ name: string; required: boolean; example: unknown; default: unknown }>) if (i.required) out[i.name] = i.example ?? i.default ?? "x";
  if (rowCase !== "absent") out[e.cost?.bill?.rows?.path ?? "limit"] = Number(rowCase);
  return out;
};
/** Every hold-fixture cell of the capped revision-17 ids where the header is under TREG's new published hold (credits x credit). The FindyMail ids have no cells. */
const underHeld = (c: TregCatalog) => {
  const fixture = readHoldFixture().candidates;
  const bad: string[] = [];
  let cells = 0;
  for (const r of CAPPED.filter((x) => !x.id.startsWith("findymail."))) {
    for (const [rowCase] of fixture[r.id].cells) {
      cells++;
      const header = request(r.id, cellParams(ep(r.id, c), String(rowCase)), c).header;
      if (header === null || header + 1e-9 < r.credit * r.credits) bad.push(`${r.id} ${rowCase}`);
    }
  }
  return { cells, bad };
};

describe("R17-T5b TREG's new hold <= the header, per request cell", () => {
  it("all 13 frozen cells of the 7 capped firecrawl and branddev ids", () => {
    expect(underHeld(catalog)).toEqual({ cells: 13, bad: [] });
  });
  it("a price whose header falls under the hold is reported", () => {
    expect(underHeld(priced("firecrawl.web.crawl", 0.005)).bad).toEqual(["firecrawl.web.crawl absent", "firecrawl.web.crawl 10", "firecrawl.web.crawl 50", "firecrawl.web.crawl 100"]);
  });
  it.skipIf(!WITH_FINDYMAIL)("FindyMail per-call basis: 1 finder credit 0.0198 <= header 0.02376, phone 10 credits 0.198 <= 0.2376, employees 0.0198 <= 0.396", () => {
    for (const r of FINDYMAIL) expect(request(r.id, {}).header!, r.id).toBeGreaterThanOrEqual(R6(r.credit * r.credits));
    expect([request("findymail.search.company", {}).header, request("findymail.search.phone", {}).header]).toEqual([0.02376, 0.2376]);
    expect(request(EMP, {}).header!).toBeGreaterThanOrEqual(FM_CREDIT);
  });
});

describe("R17-T6 mutants: each one is reported", () => {
  const mutate = (id: string, change: (e: Entry) => void): Sync => {
    const s = structuredClone(SYNC);
    change(entryOf(id, s));
    return s;
  };
  it("a price below TREG's basis", () => {
    expect(basisViolations(SYNC)).toEqual([]);
    expect(basisViolations(mutate("firecrawl.web.crawl", (e) => { e.now.usd = 0.001; }))).toEqual(["firecrawl.web.crawl"]);
  });
  it("an unlisted id changed", () => {
    const other = outsideEntries(SYNC)[0].id;
    expect(digest(outsideEntries(mutate(other, (e) => { e.now.usd = e.now.usd / 2; })))).not.toBe(OUTSIDE.sync);
  });
  it("a wrong `was`", () => {
    expect(() => validatePriceSyncFile(mutate("branddev.brand.naics", (e) => { e.was.usd = 0.02; }), baseline, PINNED_PRICE_IDS)).toThrow("baseline differs for branddev.brand.naics");
  });
  it("a missing sinceRev", () => {
    expect(revisionIds(mutate("branddev.web.map", (e) => { delete e.sinceRev; }))).not.toContain("branddev.web.map");
    expect(revisionIds(SYNC)).toContain("branddev.web.map");
  });
  it("a cap added to a new entry", () => {
    expect(billedNewIds(mutate("firecrawl.web.scrape", (e) => { e.now.bill = { request_cap_x: 1.2 }; }))).toEqual(["firecrawl.web.scrape"]);
  });
  it("the pinned employees id in price_sync", () => {
    const s = structuredClone(SYNC);
    s.entries.push({ id: EMP, was: { unit: "call", usd: 0.0198 }, now: { unit: "call", usd: 0.0198 }, since: "2026-12-30", sinceRev: 17 });
    s.entries.sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(() => validatePriceSyncFile(s, baseline, PINNED_PRICE_IDS)).toThrow(`ineligible endpoint ${EMP}`);
  });
});

describe("R17-T7 nothing outside the listed ids moved (digests measured on main 2ae3b0f3)", () => {
  // DT-20261230-TREG-DRIFT (revision 19): every digest here keeps its pin with revision 19 undone
  const before19 = catalogWithoutRev19();
  const rest = () => [...before19.byId.values()].filter((e) => !CHANGED.has(e.id) && !REV18_MOVED.has(e.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const replayAt = (cap: string) => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", cap);
    try {
      return digest(rest().map((e) => { try { return [e.id, unitCost(e, before19), routeReplay(e, before19)]; } catch { return [e.id, null]; } }));
    } finally {
      vi.unstubAllEnvs();
    }
  };
  it("the price_sync entries and the endpoints' cost and inputs", () => {
    expect([outsideEntries(SYNC).length, digest(outsideEntries(SYNC))]).toEqual([OUTSIDE.entries, OUTSIDE.sync]);
    expect([rest().length, digest(rest().map((e) => [e.id, e.cost, historicalInputs(e.id, e.inputs)]))]).toEqual([OUTSIDE.endpoints, OUTSIDE.costInputs]);
  });
  it("their unit cost and /services replay at the production cap (25,000)", () => {
    expect(replayAt("")).toBe(OUTSIDE.replay25000);
  }, 120_000);
  it("their unit cost and /services replay at cap 600", () => {
    expect(replayAt("600")).toBe(OUTSIDE.replay600);
  }, 120_000);
});

describe("R17-T8 the /services rows at cap 600 and cap 25,000: smallest request `n`, per item `r`", () => {
  type Pin = [`${string}/${string}`, number | undefined, number | undefined];
  const SAME_AT_BOTH: Pin[] = [
    ["web/24af058", 140, 6.8],
    ["companies/0ccc1d0", 215, 14.3],
    ["companies/2fa0e02", 86, 1.4],
    ["companies/7caebd2", 215, 14.3],
    ["companies/b354fe4", 215, 14.3],
    ["companies/c87d6d1", 143, 7.2],
    ["companies/fa8bacb", 215, 14.3],
  ];
  const AT: Array<[string, Pin[]]> = [
    ["600", [...SAME_AT_BOTH, ["web/40602a3", 215, 14.3], ["companies/d704c92", pick(358, 422), pick(28.6, 35)], ["people/595c730", pick(358, 422), pick(28.6, 35)]]],
    ["", [...SAME_AT_BOTH, ["web/40602a3", 1502, 143], ["companies/d704c92", pick(358, 422), pick(28.6, 35)], ["people/595c730", 1859, 178.7]]],
  ];
  it.each(AT)("cap %j", async (cap, pins) => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", cap);
    vi.resetModules();
    try {
      const { loadTregCatalog: load } = await import("../src/lib/treg/catalog");
      undoRev20InPlace(load()); // DT-20270101-PRICE-REV20 CHANGED: revision 20 changes rows of its own (tests/dt-20270101-treg-price-rev20.test.ts): every pin here is taken without it
      const { getLiveServicesCatalog } = await import("../src/lib/liveServicesCatalog");
      const rows = new Map(getLiveServicesCatalog().sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => [`${p.slug}/${v.slug}`, v.pagePrice] as const))));
      const shown = pins.map(([k]) => {
        const price = rows.get(k);
        return price && price.kind !== "over_cap" ? [k, price.n, price.r] : [k, undefined, undefined];
      });
      expect(shown).toEqual(pins);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);
});

describe("R17-T9 cards: an unapproved card priced under 16 on an id whose price moved is re-quoted (pure check, 0 money calls)", () => {
  const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
  const REQUOTED = [...ids(ROWS), "treg.web.map", ...fm([EMP])].sort();
  it.each(REQUOTED)("%s", (id) => {
    expect([planNeedsRequote(plan(id, 16), catalog), planNeedsRequote(plan(id, 17), catalog)]).toEqual([true, false]);
  });
  it("revision 17 names exactly these ids", () => {
    expect([...priceChangedSince(catalog)].filter(([, rev]) => rev === 17).map(([id]) => id).sort()).toEqual(REQUOTED);
  });
  it("an untouched id keeps its card", () => {
    for (const id of ["hunter.x.multi-domain-search", "dataforseo.google.domain.ranked_keywords", "treg.amazon.search.products"]) expect(planNeedsRequote(plan(id, 16), catalog), id).toBe(false);
  });
  it.skipIf(!WITH_FINDYMAIL)("treg.people.phone.find is back at its baseline price, so it has no re-quote entry: a card on it alone keeps the price the customer saw", () => {
    expect(planNeedsRequote(plan("treg.people.phone.find", 16), catalog)).toBe(false);
  });
});

describe("R17-T10 registry parity: only the rows of the listed ids moved", () => {
  const MOVED: Array<[string, number, number]> = [
    ...["retrieve", "retrieve-by-email", "retrieve-by-isin", "retrieve-by-name", "retrieve-by-ticker"].map((s) => [`branddev.brand.${s}`, 0.004, 0.02] as [string, number, number]),
    ["branddev.web.scrape", 0.0004, 0.002],
    ["branddev.web.search", 0.0004, 0.002],
    ["firecrawl.web.scrape", 0.0002, 0.001],
    ["firecrawl.web.search", 0.0002, 0.002],
    ...fm<[string, number, number]>([["findymail.search.company", 0.00396, 0.0198], ["findymail.search.domain", 0.00396, 0.0198], [EMP, 0.0198, 0.0198]]),
  ];
  const lineOf = (id: string) => REG.split("\n").filter((l) => l.includes(`"id":"${id}"`));
  it.each(MOVED)("%s: usd_per_row %s, price %s", (id, perRow, usd) => {
    const lines = lineOf(id);
    expect(lines).toHaveLength(1);
    const r = JSON.parse(lines[0].trim().replace(/,$/, "")) as { usd_per_row: number; pricing: { usd: number } };
    expect([r.usd_per_row, r.pricing.usd]).toEqual([perRow, usd]);
  });
  it("every other registry line is byte-identical to main's", () => {
    const moved = MOVED.map(([id]) => `"id":"${id}"`);
    expect(MOVED).toHaveLength(pick(12, 9));
    expect(sha(restoreRegistrySources(REG.split("\n").filter((l) => !moved.some((m) => l.includes(m))).map(putBackRev20).map(putBackRev18).join("\n")))).toBe(pick("cb7180f94020bf139ad62522f731ed3387722f9248fdce89adceb626a02c6c99", "e65331e000105174cfeef78c5ab6d86446c50d41b6f383d56f69b5d1ce989a7b"));
  });
});

describe("R17-T11 check-price-sync: exactly the declared routed moves pass", () => {
  const check = (dir: string) => spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", dir], { encoding: "utf8" });
  const checkWith = (id: string, usd: number) => {
    const dir = mkdtempSync(path.join(tmpdir(), "rev17-"));
    try {
      for (const f of readdirSync("data/treg")) if (f !== "price_sync.json") symlinkSync(path.resolve("data/treg", f), path.join(dir, f));
      const s = structuredClone(SYNC);
      entryOf(id, s).now.usd = usd;
      writeFileSync(path.join(dir, "price_sync.json"), `${JSON.stringify(s, null, 2)}\n`);
      return check(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it("the repository files pass", () => {
    const run = check("data/treg");
    expect([run.status, run.stderr]).toEqual([0, ""]);
  }, 60_000);
  it.each([
    // A: phone.find is at its baseline 0.25 again, so the revision-13 move to 0.49 is no longer declared. B: any value but 0.49 is refused.
    ["findymail.search.phone", pick(0.49, 0.6), "treg.people.phone.find"],
    ["branddev.web.map", 0.003, "treg.web.map"],
  ])("%s at %s is refused as a changed routed estimate", (id, usd, routed) => {
    const run = checkWith(id, usd);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(`changed routed estimate: ${routed}`);
  }, 60_000);
});

describe("R17-T12 amazon is unchanged", () => {
  it("treg.amazon.search.products 0.015, crawl4ai.amazon.search.products 0.0135", () => {
    expect([unitCost(ep("treg.amazon.search.products"), catalog)?.usd, unitCost(ep("crawl4ai.amazon.search.products"), catalog)?.usd]).toEqual([0.015, 0.0135]);
  });
});

describe("R17-T13 the direct Context.dev / Firecrawl rates are not part of this revision", () => {
  it("the constants and web-sources.json keep main's values", () => {
    expect([CONTEXTDEV_USD_PER_CREDIT, FIRECRAWL_USD_PER_CREDIT]).toEqual([0.00254, 0.005]);
    expect(sha(readFileSync("data/capabilities/web-sources.json", "utf8"))).toBe("efa1956e6c6c6f88ce6948822b788a51e553adc7741846736e97a682d200e813");
  });
});

describe("R17-T14 the sync tool's bounds are unchanged; this hand revision falls further than 50% on the listed ids only", () => {
  it("SYNC_BOUNDS and the exception list", () => {
    expect(SYNC_BOUNDS).toEqual({ maxRisePct: 200, maxFallPct: 50 });
    const falls = [...ROWS.map((r) => ({ id: r.id, before: r.before, after: ep(r.id).cost!.usd! })), ...fm([{ id: EMP, before: 0.049, after: ep(EMP).cost!.usd! }])];
    const beyond = falls.filter((f) => ((f.before - f.after) / f.before) * 100 > SYNC_BOUNDS.maxFallPct).map((f) => f.id).sort();
    // firecrawl: TREG's credit fell 80%; FindyMail: the finder credit went back from 0.049 to the baseline 0.0198
    expect(beyond).toEqual([...ids(FIRECRAWL), ...fm([...ids(FINDYMAIL), EMP])].sort());
  });
});

describe.skipIf(!WITH_FINDYMAIL)("R17-T15 findymail reverse-email with_profile stays a free refusal (D3): TREG holds 2 credits, the header covers 1.2", () => {
  it("header 0.02376 < 0.0396, with or without the profile flag", () => {
    for (const params of [{ email: "a@b.co" }, { email: "a@b.co", with_profile: true }]) expect(request("findymail.search.reverse-email", params).header).toBe(0.02376);
    expect(request("findymail.search.reverse-email", { email: "a@b.co", with_profile: true }).header!).toBeLessThan(R6(2 * FM_CREDIT));
  });
});
