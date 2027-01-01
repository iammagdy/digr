import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { buildLiveServicesCatalog, listedParsers } from "../src/lib/liveServicesCatalog";
import { callMoney } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { displayRate, routeReplay } from "../src/lib/servicePagePrice";
import { billRequestCapUsd, billRowsOf, sealBillRows } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, holdUsdOf, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { undoRetired41 } from "./helpers/retired41";
import { catalogWithoutRev19, undoRev19, undoRev19InPlace } from "./helpers/rev19";

/**
 * DT-20261223-DFS-PER-RESULT (revision 15; Tier A; D-0796; Megz picked option A': a default page of 10 items).
 * TREG now bills 22 DataForSEO ids as `call_fee + value x returned items` (the hold covers `limit` items). Until revision 14 they were sold as ONE flat price per call (0.012 to 0.1224 USD) with the 1.2 x request cap.
 * Revision 15 rewrites those 22 entries in place to a per-record price with a call fee: `now {unit record, usd per item, bill {rows {path limit, default 10, max M, send true}, call_fee_usd, request_cap_x 1.2}}`, `sinceRev 15`.
 * The header the gateway sends is ceil(1.2 x estimate); TREG refuses (free 402) any call whose hold is above the header, so the risk of a wrong price is a refused call, never an under-charged one.
 * No TREG call is made here (0 USD): the rates below are pinned literals of the published TREG data (scout run 2026-12-22), never read from a live call.
 */
const PREFIX = "dataforseo.";
type Group = { usd: number; fee: number; max: number; n: number; r: number };
// n / r: the one-item card (points) and the per-item rate (points) of the /services page under A' (PLAN section 7.2)
const G1: Group = { usd: 0.00012, fee: 0.012, max: 1000, n: 166, r: 8.6 };
const G2: Group = { usd: 0.00036, fee: 0.012, max: 1000, n: 184, r: 10.1 };
const G3: Group = { usd: 0.001, fee: 0.1, max: 700, n: 858, r: 71.5 };
const G4: Group = { usd: 0.0012, fee: 0.012, max: 600, n: 244, r: 15.6 };
const G5: Group = { usd: 0.0012, fee: 0.12, max: 500, n: 1016, r: 85.8 };
/** [id, group, the flat price per call of revision 14 (`was`), clickstream input (the provider doubles the charge)]. */
const TABLE: Array<[string, Group, number, boolean]> = [
  ["google.domain.ranked_keywords", G1, 0.012, false],
  ["x.dataforseo-labs-amazon-ranked-keywords-live", G1, 0.01548, false],
  ["x.dataforseo-labs-apple-keywords-for-app-live", G1, 0.0132, false],
  ["x.dataforseo-labs-google-competitors-domain-live", G1, 0.01236, true],
  ["x.dataforseo-labs-google-domain-intersection-live", G1, 0.01236, true],
  ["x.dataforseo-labs-google-keyword-ideas-live", G1, 0.01236, true],
  ["x.dataforseo-labs-google-keyword-suggestions-live", G1, 0.01212, true],
  ["x.dataforseo-labs-google-keywords-for-site-live", G1, 0.01236, true],
  ["x.dataforseo-labs-google-page-intersection-live", G1, 0.01236, true],
  ["x.dataforseo-labs-google-relevant-pages-live", G1, 0.01236, true],
  ["x.dataforseo-labs-google-serp-competitors-live", G1, 0.0126, false],
  ["x.business-data-business-listings-search-live", G2, 0.01308, false],
  ["x.ai-optimization-llm-mentions-search-mentions-live", G3, 0.103, false],
  ["x.ai-optimization-llm-mentions-top-mentioned-brands-live", G3, 0.103, false],
  ["x.ai-optimization-llm-mentions-top-mentioned-domains-lite-live", G3, 0.103, false],
  ["x.ai-optimization-llm-mentions-top-mentioned-domains-live", G3, 0.103, false],
  ["x.ai-optimization-llm-mentions-top-mentioned-pages-lite-live", G3, 0.103, false],
  ["x.ai-optimization-llm-mentions-top-mentioned-pages-live", G3, 0.103, false],
  ["x.app-data-google-app-listings-search-live", G3, 0.11, false],
  ["x.domain-analytics-technologies-domains-by-html-terms-live", G4, 0.024, false],
  ["x.domain-analytics-technologies-domains-by-technology-live", G4, 0.0384, false],
  ["x.domain-analytics-whois-overview-live", G5, 0.1224, false],
];
const IDS = TABLE.map((r) => PREFIX + r[0]).sort();
const CLICKSTREAM = TABLE.filter((r) => r[3]).map((r) => PREFIX + r[0]);

type Entry = { id: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; bill?: { request_cap_x?: number; call_fee_usd?: number; rows?: unknown } }; since: string; sinceRev?: number };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as { revision: number; entries: Entry[] };
const entryOf = (id: string) => SYNC.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;
const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
const rowsOf = (c: TregCatalog) => {
  const live = buildLiveServicesCatalog(c, listedParsers());
  return live.sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => ({ slug: (v as { slug: string }).slug, v: v as unknown as Record<string, unknown>, json: JSON.stringify([s.id, p.slug, v]) }))));
};
/** The money of ONE request as the gateway builds it: the estimate of the SEALED request, the cap ceil(1.2 x estimate), the hold TREG sees, the call bound. */
const header = (id: string, params: Record<string, unknown> = {}, pool = 10, attempts = 1): number => {
  const e = ep(id);
  const sealed = sealBillRows(e, params);
  const estimate = estimateCallUsd(e, sealed, catalog);
  const hold = holdUsdOf(e);
  const cap = billRequestCapUsd(e, estimate);
  const minBound = Math.max(tregCallBoundUsd(estimate), hold);
  return callMoney(pool, estimate, attempts, { ...(cap !== null ? { perRequestCapUsd: Math.max(cap, minBound) } : {}), ...(hold > 0 ? { holdUsd: hold } : {}) })!.perRequestUsd;
};
/** What TREG holds for a request that asks `limit` items: call_fee + value x limit (its published note). */
const tregHold = (g: Group, limit: number) => g.fee + g.usd * limit;
const ceil6 = (x: number) => Math.ceil(x * 1e6 - 1e-6) / 1e6;

describe("R15-T1 the data file: revision 15, 855 entries", () => {
  it("revision 15 in the file and the pins, the sha pin matches, 855 entries sorted and unique, the validator accepts the file", () => {
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 CHANGED (D-0838): the pins moved 16 -> 17, the count 855 -> 870; OPS-TREG-price-rev16 CHANGED (D-0810): the pins moved 15 -> 16 (4 other entries edited in place); the 22 revision-15 entries below are byte-identical (T2, T6)
    expect(createHash("sha256").update(RAW).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(RAW).toBe(`${JSON.stringify(SYNC, null, 2)}\n`);
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): +25 entries, 870 -> 895 (count only).
    expect(SYNC.entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
    const ids = SYNC.entries.map((e) => e.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(validatePriceSyncFile(structuredClone(SYNC), baseline, PINNED_PRICE_IDS).entries).toHaveLength(971 /* DT-20261229-RETIRED-41: +40 withdrawal-only entries */); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion)
  });
  it("exactly the 22 DFS ids carry sinceRev 15", () => {
    expect(TABLE).toHaveLength(22);
    expect(SYNC.entries.filter((e) => e.sinceRev === 15).map((e) => e.id)).toEqual(IDS);
  });
});

describe("R15-T2 the 22 entries exactly: record price, call fee, sent rows with default 10, cap 1.2, sinceRev 15", () => {
  it.each(TABLE)("%s", (name, g, flat) => {
    const id = PREFIX + name;
    expect(entryOf(id)).toEqual({
      id,
      was: { unit: "call", usd: flat },
      now: { unit: "record", usd: g.usd, bill: { rows: { path: "limit", default: 10, max: g.max, send: true }, call_fee_usd: g.fee, request_cap_x: 1.2 } },
      since: "2026-12-23",
      sinceRev: 15,
    });
  });
  it("the pre-sync baseline of each id is the flat per-call price of revision 14 (`was`), so the loader checked the old tuple", () => {
    for (const [name, , flat] of TABLE) {
      const b = ep(PREFIX + name, baseline).cost;
      expect([b?.unit, b?.usd], name).toEqual(["call", flat]);
    }
  });
  it("the loaded catalog prices each id per record with TREG's rates (usd, call fee), the rows bound and the cap", () => {
    for (const [name, g] of TABLE) {
      const c = ep(PREFIX + name).cost!;
      expect([c.unit, c.usd, c.bill?.call_fee_usd, c.bill?.rows?.default, c.bill?.rows?.max, c.bill?.rows?.send, c.bill?.request_cap_x], name).toEqual(["record", g.usd, g.fee, 10, g.max, true, 1.2]);
    }
  });
});

describe("R15-T3 the header: at the most rows it is at most 1 USD (the spend gate bound), and the loss on an empty reply is at most the call fee", () => {
  it.each(TABLE)("%s: 1.2 x (fee + usd x max) <= 1 USD and the header at limit = max is inside (0, 1]", (name, g) => {
    const id = PREFIX + name;
    expect(1.2 * tregHold(g, g.max)).toBeLessThanOrEqual(1);
    const h = header(id, { limit: g.max });
    expect(h).toBeGreaterThan(0);
    expect(h).toBeLessThanOrEqual(1);
    expect(h).toBeCloseTo(ceil6(1.2 * tregHold(g, g.max)), 5);
  });
  it("`max` is the largest round page that fits: a larger page would take G3 and G5 above the 1 USD bound", () => {
    expect(1.2 * tregHold(G3, G3.max + 100)).toBeGreaterThan(0.96);
    expect(1.2 * tregHold(G3, 1000)).toBeGreaterThan(1);
    expect(1.2 * tregHold(G5, 1000)).toBeGreaterThan(1);
  });
  it("the 7 clickstream ids: the provider doubles the charge, and 2 x 1.2 x (fee + usd x max) is still <= 1 USD (today 0.317)", () => {
    expect(CLICKSTREAM).toHaveLength(7);
    for (const id of CLICKSTREAM) {
      const g = TABLE.find((r) => PREFIX + r[0] === id)![1];
      expect(g).toBe(G1);
      expect(2 * 1.2 * tregHold(g, g.max), id).toBeLessThanOrEqual(1);
      expect(2 * 1.2 * tregHold(g, g.max), id).toBeCloseTo(0.3168, 4);
    }
  });
  it("the loss on an empty or short reply is at most the call fee (0.012 to 0.12 USD), never above today's flat price per call: the same exposure class as before", () => {
    for (const [name, g, flat] of TABLE) {
      expect(g.fee, name).toBeGreaterThanOrEqual(0.012);
      expect(g.fee, name).toBeLessThanOrEqual(0.12);
      expect(g.fee, name).toBeLessThanOrEqual(flat);
    }
  });
});

describe("R15-T4 no free refusal at the page we send: the header is not below TREG's hold (fee + value x limit)", () => {
  it.each(TABLE)("%s: with no `limit` the request is sealed to limit 10; for limit 1, 10, 50, 100 and max the header >= the hold", (name, g) => {
    const id = PREFIX + name;
    expect(sealBillRows(ep(id), {})).toEqual({ limit: 10 });
    expect(billRowsOf(ep(id), {})).toBe(10);
    expect(header(id)).toBeGreaterThanOrEqual(tregHold(g, 10) - 1e-9);
    for (const limit of [1, 10, 50, 100, g.max]) expect(header(id, { limit }), `${name} limit ${limit}`).toBeGreaterThanOrEqual(tregHold(g, limit) - 1e-9);
  });
  it("the header at the default page is 1.2 x the hold at 10 items (0.0144 to 0.144 USD): the check TREG makes is on the page we SEND, not on its own default of 100 (700 for keyword ideas)", () => {
    for (const [name, g] of TABLE) expect(header(PREFIX + name), name).toBeCloseTo(ceil6(1.2 * tregHold(g, 10)), 5);
    expect(tregHold(G1, 700)).toBeCloseTo(0.096, 6);
    expect(1.2 * tregHold(G1, 10)).toBeLessThan(tregHold(G1, 700));
  });
});

describe("R15-T5 an oversized `limit` is CLAMPED to rows.max, not refused (HoCR G1 P2-1): the request TREG receives asks `max` and the header at max is at most 1 USD", () => {
  it.each(TABLE)("%s: limit 99999 -> max; limit 0, null, '' or a word -> default 10; a limit inside the bound is kept", (name, g) => {
    const id = PREFIX + name;
    expect(billRowsOf(ep(id), { limit: 99999 })).toBe(g.max);
    expect((sealBillRows(ep(id), { limit: 99999 }) as { limit: number }).limit).toBe(g.max);
    expect(header(id, { limit: 99999 })).toBeLessThanOrEqual(1);
    expect(header(id, { limit: 99999 })).toBe(header(id, { limit: g.max }));
    for (const bad of [0, null, "", "abc"]) expect((sealBillRows(ep(id), { limit: bad }) as { limit: number }).limit, `${name} ${String(bad)}`).toBe(10);
    expect((sealBillRows(ep(id), { limit: 37 }) as { limit: number }).limit).toBe(37);
  });
});

describe("R15-T6 byte guard: every entry outside the 22 is the main head's, byte for byte", () => {
  it("a pinned digest of the 829 entries outside the 22 revision-15 ids and the 4 revision-16 ids (the digest main gives over the same entries; no git is run)", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the 4 revision-16 ids are left out too (833 -> 829 entries); the digest is main's over the same 829 entries (computed on main's file and on this file with the same id sets: equal).
    // OPS-TREG-price-rev17 CHANGED (D-0838): the revision-17 ids are left out too (829 -> 815 entries); the digest is main's over the same 815 entries.
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the revision-18 ids are left out too; the count and the digest stay as they were.
    // DT-20261229-RETIRED-41: measured on the entries with the withdrawal undone; the old pin must come back unchanged
    // DT-20261230-TREG-DRIFT (revision 19): measured with revision 19 undone first; the old pin must come back unchanged
    const keep = undoRetired41(undoRev19(SYNC.entries)).filter((e) => !IDS.includes(e.id) && e.sinceRev !== 16 && e.sinceRev !== 17 && e.sinceRev !== 18);
    expect(keep).toHaveLength(815);
    expect(createHash("sha256").update(JSON.stringify(keep)).digest("hex")).toBe("c62b92417833355924c85dc2f9e9335efd594787bebcdb4b6cd5e81a47baf196");
  });
});

describe("R15-T7 the capability registry does not move: none of the 22 ids is a registry row", () => {
  it("data/capabilities/registry.json names none of the 22 ids (build-registry.ts gives no diff, checked at the PR head)", () => {
    const reg = readFileSync("data/capabilities/registry.json", "utf8");
    for (const id of IDS) expect(reg.includes(`"${id}`), id).toBe(false);
  });
});

describe("R15-T8 cards: an unapproved card priced under revision 14 or older on one of the 22 ids is re-quoted (0 money calls); a revision-15 card is not", () => {
  it.each(TABLE)("%s", (name) => {
    const id = PREFIX + name;
    expect(planNeedsRequote(plan(id, 14), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 10), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 15), catalog)).toBe(false);
  });
});

describe("R15-T9 the /services page: only a few rows move, only their page price, and only because of the 22 ids (row by row, HoCR G1 P2-6, G2-r1 P1-1): at the TEST cap of 600 points exactly 4 rows, at the PRODUCTION cap of 25,000 exactly 8 rows", () => {
  /** The world BEFORE revision 15: the committed file with each of the 22 entries put back to its cap-only flat form (as main had it), the same withdrawals as production. */
  const beforeRev15 = (): TregCatalog => {
    const sync = JSON.parse(RAW) as { entries: Entry[] };
    sync.entries = undoRev19(sync.entries).map((e) => (e.sinceRev === 15 ? { id: e.id, was: e.was, now: { unit: e.was.unit, usd: e.was.usd, bill: { request_cap_x: 1.2 } }, since: "2026-12-19" } : e));
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "rev15-rows-")), "price_sync.json");
    writeFileSync(file, `${JSON.stringify(sync, null, 2)}\n`);
    const before = loadTregCatalog({ syncFile: file });
    undoRev19InPlace(before); // revision 19 is out of both worlds: these rows are revision 15's own
    return before;
  };
  type Moved = Record<string, { name: string; was: unknown; is: unknown }>;
  /** The same 1013 rows in the same order (O-RETIRED-HOLD-2, D-0828: the 3 withdrawn cards leave the list, 1016 -> 1013); exactly the rows of `moved` differ, each in `pagePrice` only with the stated numbers; every other row is byte-identical. */
  const proveRows = (moved: Moved) => {
    const was = rowsOf(beforeRev15());
    const is = rowsOf(catalogWithoutRev19());
    expect(is.map((r) => r.slug)).toEqual(was.map((r) => r.slug));
    expect(is).toHaveLength(1011); // DT-20261229-RETIRED-41: 2 rows of retired tools leave on both sides (1013 -> 1011). Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn cards leave the list (1016 -> 1013)
    const differing = is.filter((r, i) => r.json !== was[i].json);
    expect(differing.map((r) => r.slug).sort()).toEqual(Object.keys(moved).sort());
    for (const r of differing) {
      const w = was[is.findIndex((x) => x.slug === r.slug)];
      expect(r.v.nameAr).toBe(moved[r.slug].name);
      expect(w.v.pagePrice, r.slug).toEqual(moved[r.slug].was);
      expect(r.v.pagePrice, r.slug).toEqual(moved[r.slug].is);
      expect({ ...w.v, pagePrice: 0 }, r.slug).toEqual({ ...r.v, pagePrice: 0 });
    }
  };
  const est = (n: number, r: number) => ({ kind: "estimate", n, r });
  // At the test cap (vitest.config.mts sets JOB_MAX_POINTS_CAP=600) the rows of G3 and G5 are over the cap, so these rows show another route.
  const MOVED_TEST_CAP_600: Moved = {
    "54e4a3c": { name: "استخراج كلمات مفتاحية ونتائج حسب الدولة", was: est(159, 8.7), is: est(166, 8.6) },
    "60e3fe3": { name: "استخراج كلمات مفتاحية ونتائج بالكلمة المفتاحية", was: est(347, 27.5), is: est(283, 21.1) },
    "82e3451": { name: "كلمات يظهر بها منتج برمز المنتج", was: est(183, 11.1), is: est(166, 8.6) },
    "5d19709": { name: "كلمات يظهر بها تطبيق بمعرّف التطبيق", was: est(166, 9.4), is: est(166, 8.6) },
  };
  // The production cap (src/lib/jobPointsCap.ts, 25,000; an empty JOB_MAX_POINTS_CAP means the default). 54e4a3c and 60e3fe3 do NOT move here (1144 / 107.3 and 1359 / 128.7 on both sides). HoCR G2-r1 P1-1 table, exactly.
  const MOVED_PRODUCTION_CAP_25000: Moved = {
    "9ca4911": { name: "البحث في حالات الذكر ضمن إجابات الذكاء الاصطناعي", was: est(808, 73.6), is: est(858, 71.5) },
    "05162ef": { name: "أكثر العلامات التجارية ذكرًا", was: est(808, 73.6), is: est(858, 71.5) },
    "f9019c8": { name: "أكثر النطاقات ذكرًا", was: est(808, 73.6), is: est(858, 71.5) },
    "5064457": { name: "أكثر الصفحات ذكرًا", was: est(808, 73.6), is: est(858, 71.5) },
    "4971e3e": { name: "استخراج كلمات مفتاحية ونتائج", was: est(947, 87.5), is: est(1016, 85.8) },
    "82e3451": { name: "كلمات يظهر بها منتج برمز المنتج", was: est(183, 11.1), is: est(166, 8.6) },
    "5d19709": { name: "كلمات يظهر بها تطبيق بمعرّف التطبيق", was: est(166, 9.4), is: est(166, 8.6) },
    "9af685c": { name: "البحث عن تطبيقات مع التقييم وعدد المراجعات والسعر", was: est(858, 78.6), is: est(858, 71.5) },
  };
  it("at the test cap 600: the same 1013 rows in the same order; exactly 4 rows differ; each differs in `pagePrice` only; the other 1009 rows are byte-identical", () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "600");
    try { proveRows(MOVED_TEST_CAP_600); } finally { vi.unstubAllEnvs(); }
  });
  it("at the production cap 25,000 (the real page): exactly 8 rows differ, each in `pagePrice` only, the group numbers of option A' (G3 808 -> 858, G5 947 -> 1016); the other 1005 rows are byte-identical", () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    try { proveRows(MOVED_PRODUCTION_CAP_25000); } finally { vi.unstubAllEnvs(); }
  });
});

describe("R15-T10 customer impact (points; one-item card `n` and per-item rate `r`, option A'): the card of every id stays near today's", () => {
  it.each(TABLE)("%s", (name, g) => {
    const r = routeReplay(ep(PREFIX + name), catalog);
    // `overCap` is unchanged from main AT THE TEST CAP 600 that vitest sets (probe at b489a400: true for G3 and G5, whose one-call reserve is already above the card's job cap there, false for G1/G2/G4): revision 15 neither adds nor removes it.
    expect(r.overCap).toBe(g === G3 || g === G5);
    expect(Math.abs(r.n - g.n)).toBeLessThanOrEqual(0.5);
    expect(displayRate(r.r)).toBe(g.r);
  });
});
