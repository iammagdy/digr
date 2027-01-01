import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createGateway, estimateCallUsd } from "../agent/src/gateway";
import { candidatesFor } from "../agent/src/llmPlanner/catalogView";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { AGENT_PRICING_BASIS } from "../src/lib/agentMission/constants";
import { executionBudgetUsd, priceMissionByCode, settlementCharge } from "../src/lib/agentMission/price";
import { priorRowsPerCall } from "../src/lib/agentMission/sourceRanking";
import { declaredRowUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { routeReplay } from "../src/lib/servicePagePrice";
import { callMoneyCapUsd, createJobCallBudget } from "../src/lib/server/callBudget";
import { billRequestCapUsd, sealBillRows } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, holdUsdOf, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { SYNC_BOUNDS, validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { executeTregCall, type TregCallOptions, type TregCallResult } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, USER_ID, tregResult } from "./helpers/agentHarness";
import { undoRetired41, undoRetired41InPlace } from "./helpers/retired41";
import { historicalInputs, restoreRegistrySources } from "./helpers/catalogInputSchema";
import { catalogWithoutRev19, undoRev19, undoRev19InPlace } from "./helpers/rev19";
import { putBackRev20 } from "./helpers/rev20"; // DT-20270101-PRICE-REV20 CHANGED: the 4 registry rows revision 20 regenerates are put back, so the digest stays as pinned

/**
 * DT-20261229-PRICE-REV18 (revision 18; Tier A; D-0940 price plan, PLAN v2 frozen 7b5f988b, D-0982 Gate 1 r2 GREEN).
 * TREG's published price moved for 25 ids we sell (24 dearer, 1 cheaper). Each revision-18 price below is the live figure of TREG's public /catalog/pricing, pinned as a literal; no TREG call is made here (0 USD).
 * The pins of "everything else" were measured on main 77ef4c03 (revision 17 merged, variant A), with this file's own functions.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

/** [id, our cost before (USD), TREG's live price (USD)] */
const TABLE: Array<[string, number, number]> = [
  ["crawl4ai.amazon.product.reviews", 0.00015, 0.00139],
  ["crawl4ai.glassdoor.company.reviews", 0.00015, 0.00208],
  ["crawl4ai.hackernews.jobs.hiring", 0.00015, 0.00219],
  ["crawl4ai.research.search.papers", 0.00015, 0.00149],
  ["crawl4ai.stocks.company.profile", 0.00015, 0.00164],
  ["crawl4ai.stocks.quote.live", 0.00015, 0.00108],
  ["crawl4ai.web.feed.read", 0.00015, 0.00164],
  ["justoneapi.x.jd-get-item-detail-v3", 0.0369, 0.05904],
  ["justoneapi.x.taobao-get-item-detail-v2", 0.0738, 0.02214],
  ["tikhub.x.douyin-xingtu-v2-get-author-base-info", 0.001, 0.002],
  ["tikhub.x.douyin-xingtu-v2-get-author-business-card-info", 0.001, 0.01],
  ["tikhub.x.douyin-xingtu-v2-get-author-cp-info", 0.002, 0.004],
  ["tikhub.x.douyin-xingtu-v2-get-author-link-info", 0.002, 0.004],
  ["tikhub.x.douyin-xingtu-v2-get-author-show-items", 0.001, 0.0035],
  ["tikhub.x.douyin-xingtu-v2-get-author-spread-info", 0.001, 0.002],
  ["tikhub.x.douyin-xingtu-v2-search-creator", 0.001, 0.002],
  ["tikhub.x.linkedin-web-v2-get-company-posts", 0.001, 0.05],
  ["tikhub.x.linkedin-web-v2-get-company-profile", 0.001, 0.008],
  ["tikhub.x.linkedin-web-v2-get-job-detail", 0.001, 0.05],
  ["tikhub.x.linkedin-web-v2-get-post-detail", 0.001, 0.008],
  ["tikhub.x.linkedin-web-v2-get-user-posts", 0.001, 0.05],
  ["tikhub.x.linkedin-web-v2-get-user-profile", 0.001, 0.008],
  ["tikhub.x.linkedin-web-v2-search-jobs", 0.001, 0.05],
  ["tikhub.x.twitter-web-fetch-search-timeline", 0.001, 0.003],
  ["tikhub.x.youtube-web-v2-get-video-streams-v2", 0.003, 0.004],
];
const IDS = TABLE.map((r) => r[0]);
const LIVE = new Map(TABLE.map(([id, , usd]) => [id, usd]));
const DEAR = ["company-posts", "job-detail", "user-posts"].map((s) => `tikhub.x.linkedin-web-v2-get-${s}`).concat("tikhub.x.linkedin-web-v2-search-jobs").sort();
/** Routed ids with no price_sync entry: a routed id is priced at its worst sibling. [id, before, after] */
const ROUTED: Array<[string, number, number]> = [["treg.linkedin.post.detail", 0.004, 0.008], ["treg.linkedin.user.posts", 0.02952, 0.05]];
const MOVED = new Set([...IDS, ...ROUTED.map((r) => r[0])]);
/** Left out on purpose: four videos priced PER SECOND by TREG (ours is one price per video) and one deprecated unpriced id. */
const EXCLUDED = ["openrouter.x.heygen-avatar-iv", "openrouter.x.minimax-hailuo-2-3", "openrouter.x.runway-aleph-2", "openrouter.x.runway-gen-4-5", "justoneapi.x.taobao-get-item-sale-v1"];
const REV17_PIN = "e58d1751e508dc62c45969e60ca9db765e9ce03ff0c06fd4aa9cb93f9ecfd4e9";

type Entry = { id: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; bill?: { request_cap_x?: number } }; since: string; sinceRev?: number };
type Sync = { revision: number; entries: Entry[] };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as Sync;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const digest = (v: unknown) => sha(JSON.stringify(v));
const R6 = (x: number) => Number(x.toFixed(6));
const entryOf = (id: string, s: Sync = SYNC) => s.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;
/** The catalog with one price changed back (the old approved card, and mutants). */
const priced = (id: string, usd: number): TregCatalog => {
  const e = { ...ep(id), cost: { ...ep(id).cost!, usd } };
  return { ...catalog, byId: new Map(catalog.byId).set(id, e), endpoints: catalog.endpoints.map((x) => (x.id === id ? e : x)) };
};
/** A card for `rows` rows of one direct source, priced by main's own functions. */
const card = (id: string, rows: number, c: TregCatalog = catalog) => {
  const e = ep(id, c);
  const out = priceMissionByCode([{ rows, costPerRowUsd: declaredRowUsd(e, unitCost(e, c)!, priorRowsPerCall(e), rows), deliver: true }]);
  return { unit: out.unitPricePoints, reserve: out.reservePoints, budget: R6(executionBudgetUsd(out.reservePoints)) };
};

/* The checks the data must pass; R18-T5 runs each of them on a mutant and expects it to report. */
const priceViolations = (s: Sync) => IDS.filter((id) => entryOf(id, s)?.now.usd !== LIVE.get(id));
const revisionIds = (s: Sync) => s.entries.filter((e) => e.sinceRev === 18).map((e) => e.id);
const billedIds = (s: Sync) => IDS.filter((id) => entryOf(id, s)?.now.bill !== undefined);
// DT-20261229-RETIRED-41 CHANGED: the 41 withdrawals are undone first, so the pin of "everything else" stays main's.
const outside = (s: Sync) => undoRetired41(undoRev19(s.entries)).filter((e) => e.sinceRev !== 18);
const OUTSIDE = { entries: 870, sync: "befec3e6c14c0b0c9c6f792f940cc2b3ed08fa665f65e4b7257a1c0909402a9a" };
const pinOk = (s: Sync, pin: string) => sha(`${JSON.stringify(s, null, 2)}\n`) === pin;

describe("R18-T1 the data file: revision 18, 895 entries, the sha pin", () => {
  it("revision 18 in the file and the pin, the sha matches, 895 entries sorted and unique, the validator accepts the file, exactly the 25 carry sinceRev 18", () => {
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (stamp only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    // DT-20261229-RETIRED-41 CHANGED: the sha moved with the 41 withdrawals (revision stays 18); the file with them undone is still main's.
    expect(PRICE_SYNC_SHA256).toBe("9a9efb129ab1779aa343f0467971f32586cf3676d4c1df8f70f24af2661436b5"); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (sha pin only, the 11 old and 15 new entries for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED (revision 19): sha pin only
    expect(sha(`${JSON.stringify({ ...SYNC, revision: 18, entries: undoRetired41(undoRev19(SYNC.entries)) }, null, 2)}\n`)).toBe("2f2224ab787b83af6a93c27465a5ce97c2435febe4aabb186fc47bf0ab668ba4");
    expect(sha(RAW)).toBe(PRICE_SYNC_SHA256);
    expect(RAW).toBe(`${JSON.stringify(SYNC, null, 2)}\n`);
    const all = SYNC.entries.map((e) => e.id);
    expect(all).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(all).toEqual([...all].sort());
    expect(new Set(all).size).toBe(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    expect(IDS).toHaveLength(25);
    expect(revisionIds(SYNC)).toEqual([...IDS].sort());
    for (const id of IDS) expect(entryOf(id).since, id).toBe("2026-12-31");
  });
});

describe("R18-T2 per-id shape: `was` is the baseline tuple, `now` is a per-call price with no bill", () => {
  it.each(TABLE)("%s", (id, before, after) => {
    const b = ep(id, baseline).cost!;
    expect([b.unit, b.usd]).toEqual(["call", before]);
    expect(entryOf(id)).toEqual({ id, was: { unit: "call", usd: before }, now: { unit: "call", usd: after }, since: "2026-12-31", sinceRev: 18 });
  });
});

describe("R18-T3 no under-quote: the stored price is TREG's live price, 10 x our cost in points", () => {
  it.each(TABLE)("%s: %s -> %s", (id, _before, after) => {
    expect([entryOf(id)?.now.usd, ep(id).cost?.usd]).toEqual([after, after]);
    // points = usd x 5500 for one provider call: their value in money is exactly 10 x our cost
    expect((after * 5500 * AGENT_PRICING_BASIS.creditValueEgp) / AGENT_PRICING_BASIS.usdToEgp).toBeCloseTo(10 * after, 9);
  });
  it("none of the five left out is in price_sync at revision 18", () => {
    expect(revisionIds(SYNC).filter((id) => EXCLUDED.includes(id))).toEqual([]);
    expect(revisionIds(SYNC)).toHaveLength(25);
  });
});

describe("R18-T4 estimate, hold, header ceiling, and a 0.05 call fits a card priced after the deploy", () => {
  it.each(TABLE)("%s: estimate = %s -> %s, no hold, no cap, ceiling max(0.05, 20 x the estimate)", (id, _before, after) => {
    const e = ep(id);
    const estimate = estimateCallUsd(e, sealBillRows(e, {}), catalog);
    expect([R6(estimate), holdUsdOf(e), billRequestCapUsd(e, estimate)]).toEqual([after, 0, null]);
    expect(R6(callMoneyCapUsd(estimate))).toBe(R6(Math.max(0.05, 20 * Math.max(after, 0.001))));
  });
  it.each(DEAR)("%s: the 1-row card is 126.5 / 146 points, its budget 0.106182 admits the 0.05 call", (id) => {
    expect(card(id, 1)).toEqual({ unit: 126.5, reserve: 146, budget: 0.106182 });
    expect(createJobCallBudget({ ceilingUsd: card(id, 1).budget, spentUsd: 0 }).reserve(0.05)).toBe(true);
  });
  it("jd and taobao 1-row cards fund one call too", () => {
    expect([card("justoneapi.x.jd-get-item-detail-v3", 1), card("justoneapi.x.taobao-get-item-detail-v2", 1)]).toEqual([{ unit: 136.444, reserve: 157, budget: 0.114182 }, { unit: 95.854, reserve: 111, budget: 0.080727 }]);
  });
});

describe("R18-T5 mutants: each one is reported", () => {
  const POSTS = "tikhub.x.linkedin-web-v2-get-user-posts";
  const mutate = (change: (s: Sync) => void): Sync => {
    const s = structuredClone(SYNC);
    change(s);
    return s;
  };
  const edit = (id: string, change: (e: Entry) => void) => mutate((s) => change(entryOf(id, s)));
  it("a price below the live price", () => {
    expect(priceViolations(SYNC)).toEqual([]);
    expect(priceViolations(edit(POSTS, (e) => { e.now.usd = 0.001; }))).toEqual([POSTS]);
  });
  it("a wrong `was`", () => {
    expect(() => validatePriceSyncFile(edit(POSTS, (e) => { e.was.usd = 0.002; }), baseline, PINNED_PRICE_IDS)).toThrow(`baseline differs for ${POSTS}`);
  });
  it("sinceRev missing, or 17", () => {
    expect(revisionIds(SYNC)).toContain(POSTS);
    expect(revisionIds(edit(POSTS, (e) => { delete e.sinceRev; }))).not.toContain(POSTS);
    expect(revisionIds(edit(POSTS, (e) => { e.sinceRev = 17; }))).not.toContain(POSTS);
  });
  it("a bill added", () => {
    expect(billedIds(SYNC)).toEqual([]);
    expect(billedIds(edit(POSTS, (e) => { e.now.bill = { request_cap_x: 1.2 }; }))).toEqual([POSTS]);
  });
  it("an unlisted id changed", () => {
    expect(digest(outside(SYNC))).toBe(OUTSIDE.sync);
    const other = outside(SYNC)[0].id;
    expect(digest(outside(edit(other, (e) => { e.now.usd = e.now.usd / 2; })))).not.toBe(OUTSIDE.sync);
  });
  it("a listed id left out", () => {
    const s = mutate((x) => { x.entries = x.entries.filter((e) => e.id !== POSTS); });
    expect(priceViolations(s)).toEqual([POSTS]);
    expect(revisionIds(s)).toHaveLength(24);
  });
  it("revision 18 with the revision-17 sha", () => {
    expect(pinOk(SYNC, PRICE_SYNC_SHA256)).toBe(true);
    expect(pinOk(SYNC, REV17_PIN)).toBe(false);
  });
});

describe("R18-T6 nothing else moved (pins measured on main 77ef4c03)", () => {
  // DT-20261230-TREG-DRIFT (revision 19): every digest here keeps its pin with revision 19 undone
  const before19 = catalogWithoutRev19();
  const sorted = () => [...before19.byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  it("the other 870 price_sync entries", () => {
    expect([outside(SYNC).length, digest(outside(SYNC))]).toEqual([OUTSIDE.entries, OUTSIDE.sync]);
  });
  it("cost and inputs of every endpoint outside the 25", () => {
    const rest = sorted().filter((e) => !IDS.includes(e.id));
    expect([rest.length, digest(rest.map((e) => [e.id, e.cost, historicalInputs(e.id, e.inputs)]))]).toEqual([3256, "c49d1c58360c5bbafdad0a86533efc4bee2513263ef8bfc57ff92f56d4ac6ed6"]);
  });
  it("the estimates that move are exactly the 25 and the 2 routed ids", () => {
    const uc = (e: CatalogEndpoint) => { try { return unitCost(e, before19); } catch { return null; } };
    const rest = sorted().filter((e) => !MOVED.has(e.id));
    expect([rest.length, digest(rest.map((e) => [e.id, uc(e)]))]).toEqual([3254, "a1ead0b8299935f2c984a709e443191289dfee44a7485b759e8d791bb0e10de3"]);
    for (const [id, before, after] of ROUTED) {
      expect(unitCost(ep(id), catalog), id).toEqual({ usd: after, unit: "call", basis: "routed_worst_sibling" });
      expect(after).toBeGreaterThan(before);
      expect(routeReplay(ep(id), catalog), id).not.toBeNull();
    }
    for (const [id, before, after] of TABLE) {
      expect(after, id).not.toBe(before);
      expect(unitCost(ep(id), catalog)?.usd, id).toBe(after);
    }
  });
});

describe("R18-T7 the /services rows at cap 600 and cap 25,000: 12 rows move, every other row is byte-identical to revision 17", () => {
  /** [row, smallest request `n`, per item `r`]; revision 17 showed 73/0.11, 101/2.9, 101/2.9, 283/21.1, 295/22.3, 79/0.71, 93/2.1, 73/0.11, 336/26.4, 73/0.11, 73/0.11, 73/0.11. */
  const PINS: Array<[string, number, number]> = [
    ["web/7938af9", 84, 1.2],
    ["linkedin/58cae2a", 429, 35.7],
    ["linkedin/9715051", 129, 5.7],
    ["linkedin/09d1edf", 429, 35.7],
    ["linkedin/4b98a59", 429, 35.7],
    ["linkedin/efdaefd", 429, 35.7],
    ["youtube/ae30353", 101, 2.9],
    ["amazon/c428f0e", 82, 0.99],
    ["jd/2ea8662", 494, 42.2],
    ["glassdoor/052c668", 87, 1.5],
    ["hackernews/e2f98b7", 88, 1.6],
    ["research/92d63a3", 83, 1.1],
  ];
  // DT-20261229-RETIRED-41 CHANGED: two passes. With the 41 withdrawals undone every pin is revision 18's own; as committed, the 2 rows with no tool left are gone.
  it.each([
    ["600", "651ffd0ea4ca8c159f29c8350ea78f44e12c2a7b7108b6335e7ec8098254ff57", "80d003196169191d9c894b0de6e0f19eb1c5e62d84164633afa5208269abcaee"],
    ["", "ee7ba2a50fb459ada7ddecfa379c9ac68281968862fd5714f1500d6523b25f19", "0f75b8674385147cea1781342c8909ae987ea65d6142bfaf4a0f178b9a09c6f3"],
  ])("cap %j", async (cap, restPinBefore, restPinNow) => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", cap);
    try {
      for (const [undone, count, keys, restPin] of [
        [true, 1013, "ef2b11af9b18e940e1f42cc66de8c45e9e56f04c35db9297a9ddfff9a63f0885", restPinBefore],
        [false, 1011, "94c3060dffe49c8468d2373637186b61547140860e0bf628e96b9720a8761846", restPinNow],
      ] as const) {
        vi.resetModules();
        const { loadTregCatalog: load } = await import("../src/lib/treg/catalog");
        undoRev19InPlace(load()); // revision 19 changes rows of its own (tests/dt-20261230-treg-drift-rev19.test.ts): every pin here is taken without it
        if (undone) undoRetired41InPlace(load());
        const { getLiveServicesCatalog } = await import("../src/lib/liveServicesCatalog");
        const rows = getLiveServicesCatalog().sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => ({ k: `${p.slug}/${v.slug}`, pp: v.pagePrice, j: JSON.stringify([s.id, p.slug, v]) }))));
        expect(rows).toHaveLength(count);
        expect(sha(rows.map((r) => r.k).join())).toBe(keys);
        const moved = new Set(PINS.map((p) => p[0]));
        expect(sha(rows.filter((r) => !moved.has(r.k)).map((r) => r.j).join("\n"))).toBe(restPin);
        expect(PINS.map(([k]) => {
          const price = rows.find((r) => r.k === k)?.pp;
          return price && price.kind !== "over_cap" ? [k, price.n, price.r] : [k, undefined, undefined];
        })).toEqual(PINS);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);
});

describe("R18-T8 cards: an unapproved card priced before revision 18 on an id whose price moved is re-quoted (pure check, 0 money calls)", () => {
  const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
  const asAlternative = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: "zz", engine: { endpoint_id: "zz", alternatives: [{ endpoint_id: endpoint }] } }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
  const REQUOTED = [...MOVED].sort();
  it.each(REQUOTED)("%s", (id) => {
    // DT-20261230-TREG-DRIFT CHANGED (revision 19): treg.linkedin.user.posts moved again at revision 19 (a retired sibling), so its revision-18 card is re-quoted too
    const again = id === "treg.linkedin.user.posts";
    expect([16, 17, 18].map((u) => planNeedsRequote(plan(id, u), catalog))).toEqual([true, true, again]);
    expect([planNeedsRequote(asAlternative(id, 17), catalog), planNeedsRequote(asAlternative(id, 18), catalog)]).toEqual([true, again]);
  });
  it("revision 18 names exactly the 25 ids and the 1 routed id revision 19 did not move again", () => {
    expect([...priceChangedSince(catalog)].filter(([, rev]) => rev === 18).map(([id]) => id).sort()).toEqual(REQUOTED.filter((id) => id !== "treg.linkedin.user.posts"));
  });
  it("an untouched id keeps its card", () => {
    for (const id of ["hunter.x.multi-domain-search", "dataforseo.google.domain.ranked_keywords", "treg.amazon.search.products"]) expect(planNeedsRequote(plan(id, 17), catalog), id).toBe(false);
  });
});

describe("R18-T8b a card APPROVED at the old 0.001 keeps its price: the charge never passes its reserve, and its old budget bounds the dearer calls", () => {
  const POSTS = "tikhub.x.linkedin-web-v2-get-user-posts";
  const OLD = priced(POSTS, 0.001);
  /** rows on the card, its frozen unit and reserve, its execution budget, and how many 0.05 calls that budget admits (HoCR Gate 1 r2 P2-2: more than one on a large card). */
  const CARDS: Array<[number, number, number, number, number]> = [
    [1, 72.6, 84, 0.061091, 1],
    [100, 1.815, 209, 0.152, 3],
    [1000, 1.1715, 1348, 0.980364, 19],
  ];
  it.each(CARDS)("%i rows: unit %s, reserve %i, budget %s admits %i calls of 0.05", (rows, unit, reserve, budget, calls) => {
    expect(card(POSTS, rows, OLD)).toEqual({ unit, reserve, budget });
    const job = createJobCallBudget({ ceilingUsd: budget, spentUsd: 0 });
    let admitted = 0;
    while (admitted <= calls && job.reserve(0.05)) {
      job.settle(0.05, 0.05);
      admitted++;
    }
    expect([admitted, job.refusals()]).toEqual([calls, 1]);
    expect(job.spentUsd()).toBeLessThanOrEqual(budget);
    for (const delivered of [0, 1, rows, rows * 3]) {
      expect(settlementCharge({ deliveredUnits: delivered, unitPricePoints: unit, reservedPoints: reserve }).chargedPoints, `delivered ${delivered}`).toBeLessThanOrEqual(reserve);
    }
  });
  it("through the gateway, 1-row card: the 0.05 call is sent once, the second is refused over_budget with nothing sent", async () => {
    const e = ep(POSTS);
    const params = Object.fromEntries((e.inputs as Array<{ name: string; required: boolean; example: unknown; default: unknown }>).filter((i) => i.required).map((i) => [i.name, i.example ?? i.default ?? "x"]));
    const MISSION = "msn_r18";
    const store = createMemoryStore();
    store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_r18" }));
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const call = vi.fn(async (_o: TregCallOptions): Promise<TregCallResult> => tregResult([{ text: "a post" }], 0.05));
    const budget = createJobCallBudget({ ceilingUsd: card(POSTS, 1, OLD).budget, spentUsd: 0 });
    const client = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
    const gateway = createGateway({ store, client, missionId: MISSION, userId: USER_ID, jobId: "job_r18", phase: "execution", access: NOT_ADMIN, catalog, budget, recorder: rec.recorder, commit: rec.commit, call: call as unknown as typeof executeTregCall, defaultPurpose: "test", counter: { seq: 0 } });
    const first = await gateway.tregCall({ endpoint_id: POSTS, params });
    expect(first).toMatchObject({ ok: true });
    const second = await gateway.tregCall({ endpoint_id: POSTS, params: { ...params, page: 2 } });
    expect(second).toMatchObject({ ok: false, refused: "over_budget" });
    expect(call).toHaveBeenCalledTimes(1);
    expect(Number(call.mock.calls[0][0].routeMaxCostUsd)).toBeLessThanOrEqual(0.061091);
    expect(budget.spentUsd()).toBeCloseTo(0.05, 6);
  });
});

describe("R18-T9 registry parity: only the X search timeline row moved", () => {
  const ID = "tikhub.x.twitter-web-fetch-search-timeline";
  const lines = readFileSync("data/capabilities/registry.json", "utf8").split("\n");
  it("its row says what the loaded catalog says: 0.003", () => {
    const own = lines.filter((l) => l.includes(`"id":"${ID}"`));
    expect(own).toHaveLength(1);
    const r = JSON.parse(own[0].trim().replace(/,$/, "")) as { usd_per_row: number; pricing: { usd: number } };
    expect([r.pricing.usd, r.usd_per_row, ep(ID).cost?.usd]).toEqual([0.003, 0.0006, 0.003]);
  });
  it("every other registry line is byte-identical to main's", () => {
    const rest = lines.filter((l) => !l.includes(`"id":"${ID}"`)).map(putBackRev20);
    expect([rest.length, sha(restoreRegistrySources(rest.join("\n")))]).toEqual([555, "5f8e88439b7365eca5ae1fde92b57b456dc6a8d23fe141f7c0ee7b1a5fb0543d"]);
  });
});

describe("R18-T10 check-price-sync: the two new routed moves are declared, and needed", () => {
  const SCRIPT = readFileSync("scripts/capabilities/check-price-sync.ts", "utf8");
  const run = (script: string, dir: string) => spawnSync(process.execPath, ["--import", "tsx", script, dir], { encoding: "utf8" });
  /** A copy of the script with one declaration removed, its imports pointed back at the repository. */
  const without = (declaration: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "rev18-"));
    try {
      expect(SCRIPT).toContain(declaration);
      const file = path.join(dir, "check.ts");
      writeFileSync(file, SCRIPT.replace(declaration, "").replaceAll('"../../src/', `"${path.resolve("src")}/`));
      const data = path.join(dir, "treg");
      symlinkSync(path.resolve("data/treg"), data);
      return run(file, data);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it("the repository files pass", () => {
    const out = run("scripts/capabilities/check-price-sync.ts", "data/treg");
    expect([out.status, out.stderr]).toEqual([0, ""]);
  }, 60_000);
  it.each(ROUTED)("without the declared move of %s the check throws", (id, before, after) => {
    const out = without(`, "${id}": { from: ${before}, to: ${after} }`);
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain(`changed routed estimate: ${id}`);
  }, 60_000);
  it("a sibling priced above the declared value is refused", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rev18-"));
    try {
      for (const f of readdirSync("data/treg")) if (f !== "price_sync.json") symlinkSync(path.resolve("data/treg", f), path.join(dir, f));
      const s = structuredClone(SYNC);
      entryOf("tikhub.x.linkedin-web-v2-get-post-detail", s).now.usd = 0.009;
      writeFileSync(path.join(dir, "price_sync.json"), `${JSON.stringify(s, null, 2)}\n`);
      const out = run("scripts/capabilities/check-price-sync.ts", dir);
      expect(out.status).not.toBe(0);
      expect(out.stderr).toContain("changed routed estimate: treg.linkedin.post.detail");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("R18-T11 the sync tool's bounds are unchanged; this hand revision is outside them on the listed ids only", () => {
  it("SYNC_BOUNDS and the exceptions", () => {
    expect(SYNC_BOUNDS).toEqual({ maxRisePct: 200, maxFallPct: 50 });
    // Literals only (T3 ties the data to them), so this control is green before and after the data change.
    const move = ([id, before, live]: [string, number, number]) => ({ id, pct: ((live - before) / before) * 100 });
    const beyond = TABLE.map(move).filter((m) => m.pct > SYNC_BOUNDS.maxRisePct + 1e-9 || -m.pct > SYNC_BOUNDS.maxFallPct).map((m) => m.id).sort();
    expect(beyond).toEqual([
      ...TABLE.filter(([id]) => id.startsWith("crawl4ai.")).map((r) => r[0]),
      "justoneapi.x.taobao-get-item-detail-v2",
      "tikhub.x.douyin-xingtu-v2-get-author-business-card-info",
      "tikhub.x.douyin-xingtu-v2-get-author-show-items",
      "tikhub.x.linkedin-web-v2-get-company-posts",
      "tikhub.x.linkedin-web-v2-get-company-profile",
      "tikhub.x.linkedin-web-v2-get-job-detail",
      "tikhub.x.linkedin-web-v2-get-post-detail",
      "tikhub.x.linkedin-web-v2-get-user-posts",
      "tikhub.x.linkedin-web-v2-get-user-profile",
      "tikhub.x.linkedin-web-v2-search-jobs",
    ].sort());
  });
});

describe("R18-T12 amazon reviews keeps its first source", () => {
  it("crawl4ai.amazon.product.reviews is still the first candidate", () => {
    expect(candidatesFor(catalog, null, "amazon", "amazon.product.reviews", 8)[0]?.id).toBe("crawl4ai.amazon.product.reviews");
  });
});
