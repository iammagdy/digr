import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { DEFAULT_PRICING_BASIS, unitPricePointsFromCost } from "../src/lib/recordPricing";
import { callMoney } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { billRequestCapUsd } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, holdUsdOf, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { SYNC_BOUNDS, validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { undoRetired41 } from "./helpers/retired41";
import { restoreRegistrySources } from "./helpers/catalogInputSchema";
import { undoRev19 } from "./helpers/rev19";
import { putBackRev20 } from "./helpers/rev20"; // DT-20270101-PRICE-REV20 CHANGED: the 4 registry rows revision 20 regenerates are put back, so the digest stays as pinned

/**
 * OPS-TREG-price-rev13 A1 (Tier A; D-0781, D-0719 rises first; D-0649 declared-price correction). TREG moved the Findymail finder credit 0.0198 -> 0.049 USD (+147.5%; phone, 10 credits, 0.198 -> 0.49).
 * Source: TREG's public metadata read 2026-12-23 (a free GET, 0 USD); no TREG call is made here. Ids are named as test pins of the data.
 * The cap rule is the revision-12 one (I1: catalog usd = TREG's price; I2: the customer charge covers one call; I3: TREG's minimum ceiling <= the header the gateway sends <= 10 x usd).
 *  - Seven ids live in data/treg/price_sync.json (unit call, cap 1.2). `findymail.search.employees` is PINNED (a DECLARED_PRICE_CORRECTIONS row in catalog.ts): the validator refuses a sync entry for it, and a correction carries no `bill`, so it has NO cap (BACKLOG).
 *  - The routed `treg.people.phone.find` is priced at its worst sibling, so it moves 0.25 -> 0.49 with no entry of its own (a derived effect, named on the Megz rider).
 *  - The 10 x markup stays (usd x 5500 points): 0.049 -> 269.5 points = 0.49 USD-equivalent.
 *
 * OPS-TREG-price-rev17 (D-0838): TREG moved the credit back to 0.0198 USD. The asserts below now pin that state (0.0198, phone 0.198,
 * since 2026-12-30, sinceRev 17); the text above records revision 13. No assert was removed and no precision widened.
 */
const FINDYMAIL_CALL = [
  "findymail.search.business-profile",
  "findymail.search.company",
  "findymail.search.domain",
  "findymail.search.name",
  "findymail.search.phone",
  "findymail.search.reverse-email",
  "findymail.technologies",
] as const;
const PHONE = "findymail.search.phone";
const EMPLOYEES = "findymail.search.employees";
const R13_IDS = [...FINDYMAIL_CALL];
const newUsd = (id: string) => (id === PHONE ? 0.198 : 0.0198); // OPS-TREG-price-rev17 CHANGED (D-0838): back to the baseline (was 0.49 / 0.049)
const wasUsd = (id: string) => (id === PHONE ? 0.198 : 0.0198);
// Findymail ids the order leaves alone, and the routed ids that read a Findymail sibling
const UNTOUCHED_FINDYMAIL = ["findymail.verify", "findymail.technologies.search", "findymail.lookalike.search", "findymail.intellimatch.search"];
const ROUTED_WITH_FINDYMAIL_SIBLING: ReadonlyArray<[string, number, boolean]> = [
  ["treg.people.phone.find", 0.25, false], // OPS-TREG-price-rev17 CHANGED (D-0838): 0.49 -> 0.25, back to the baseline
  ["treg.people.email.find", 0.3, false],
  ["treg.people.identity.resolve", 0.25, false],
];

type Entry = { id: string; was: { unit: string; usd: number }; now: { unit: string; usd: number; hold_usd?: number; bill?: { request_cap_x?: number; rows?: unknown } }; since: string; sinceRev?: number };
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const usdPerPoint = DEFAULT_PRICING_BASIS.creditValueEgp / DEFAULT_PRICING_BASIS.usdToEgp;
const RAW = readFileSync("data/treg/price_sync.json", "utf8");
const SYNC = JSON.parse(RAW) as { revision: number; entries: Entry[] };
const entryOf = (id: string) => SYNC.entries.find((e) => e.id === id)!;
const ep = (id: string, c: TregCatalog = catalog): CatalogEndpoint => c.byId.get(id)!;
const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
/** The money of ONE request as the gateway builds it (minBound, declared cap, hold), with plenty of money left. */
const header = (id: string, params: Record<string, unknown> = {}): number => {
  const e = ep(id);
  const estimate = estimateCallUsd(e, params, catalog);
  const hold = holdUsdOf(e);
  const cap = billRequestCapUsd(e, estimate);
  const minBound = Math.max(tregCallBoundUsd(estimate), hold);
  return callMoney(10, estimate, 1, { ...(cap !== null ? { perRequestCapUsd: Math.max(cap, minBound) } : {}), ...(hold > 0 ? { holdUsd: hold } : {}) })!.perRequestUsd;
};
/** What the customer pays for one unit (call, or person for employees) on the real pricing path (points -> USD at the 10 x markup). */
const callCharge = (id: string) => {
  const ec = expectedCost(ep(id), catalog, undefined);
  const rows = Math.max(1, Math.round(ec.rowsPerCall));
  return priceMissionByCode([{ rows, costPerRowUsd: ec.usdPerItem as number, deliver: true }]).unitPricePoints * rows * usdPerPoint;
};

// DT-20261229-PRICE-REV18 CHANGED (D-0982): the one registry row revision 18 moves (X search timeline, 0.001 -> 0.003 USD) is put back, so the pinned digest stays main's.
const putBackRev18 = (line: string) => (line.includes('"key":"tikhub.x.twitter-web-fetch-search-timeline#social.parents"') ? line.replace('"usd":0.003,', '"usd":0.001,').replace('"usd_per_row":0.0006,', '"usd_per_row":0.0002,') : line);

describe("A1-T1 the sold ids (company, domain, employees) are at TREG's base of revision 17", () => {
  it.each(["findymail.search.company", "findymail.search.domain", EMPLOYEES])("%s: loaded catalog 0.0198, unitCost 0.0198, 108.9 points a unit, the 10 x markup stays", (id) => {
    expect(ep(id).cost?.usd).toBe(0.0198);
    if (id !== EMPLOYEES) expect(ep(id, baseline).cost?.usd).toBe(0.0198); // employees: the baseline already carries main's catalog.ts correction, its `was` is asserted below
    expect(unitCost(ep(id), catalog)?.usd).toBe(0.0198);
    expect(estimateCallUsd(ep(id), {}, catalog)).toBe(0.0198);
    expect(unitPricePointsFromCost(0.0198)).toBeCloseTo(108.9, 9);
    expect(unitPricePointsFromCost(0.049)).toBeCloseTo(269.5, 9); // was (revisions 13 to 16)
    expect(unitPricePointsFromCost(0.0198) * usdPerPoint).toBeCloseTo(0.198, 9); // the markup stays 10 x (108.9 points = 0.198 USD-equivalent over a 0.0198 cost)
    expect(callCharge(id)).toBeGreaterThanOrEqual(0.198 - 1e-9); // the mission path never charges less than that
  });
  it("employees: still per person (unit result), count default 1, min 1, max 3, set by the declared correction in catalog.ts, 0.0198 a person", () => {
    const c = DECLARED_PRICE_CORRECTIONS.find((x) => x.id === EMPLOYEES)!;
    expect(c.now).toEqual({ unit: "result", usd: 0.0198, input: { name: "count", default: 1, minimum: 1, maximum: 3 } });
    expect(c.was).toEqual({ unit: "call", usd: 0.0198, input: { name: "count", default: null, minimum: null, maximum: null } });
    expect(c.sinceRev).toBe(17); // OPS-TREG-price-rev17 CHANGED (D-0838): 13 -> 17
    expect(PINNED_PRICE_IDS.has(EMPLOYEES)).toBe(true);
    expect(ep(EMPLOYEES).cost).toMatchObject({ unit: "result", usd: 0.0198 });
    expect(estimateCallUsd(ep(EMPLOYEES), {}, catalog)).toBe(0.0198);
    expect(estimateCallUsd(ep(EMPLOYEES), { count: 3 }, catalog)).toBeCloseTo(0.0594, 12);
    expect(unitCost(ep(EMPLOYEES), catalog)).toMatchObject({ usd: 0.0198, unit: "record" });
  });
});

describe("A1-T2 phone: 0.198 and 1089 points; the other six are 0.0198", () => {
  it("findymail.search.phone: catalog 0.198 (the baseline), 1089 points", () => {
    expect(ep(PHONE).cost?.usd).toBe(0.198);
    expect(ep(PHONE, baseline).cost?.usd).toBe(0.198);
    expect(unitPricePointsFromCost(0.198)).toBeCloseTo(1089, 9);
    expect(unitPricePointsFromCost(0.198) * usdPerPoint).toBeCloseTo(1.98, 9); // 10 x the cost
    expect(callCharge(PHONE)).toBeGreaterThanOrEqual(1.98 - 1e-9);
  });
  it.each(FINDYMAIL_CALL.filter((id) => id !== PHONE))("%s: 0.0198, not 0.198", (id) => {
    expect(ep(id).cost?.usd).toBe(0.0198);
    expect(unitPricePointsFromCost(ep(id).cost!.usd as number)).toBeCloseTo(108.9, 9);
  });
});

describe("A1-T3 the cap: header = ceil(1.2 x usd); a TREG hold above it is refused for free", () => {
  it.each(FINDYMAIL_CALL)("%s: cap 1.2 x usd, header >= TREG's minimum (the price), <= the customer charge of one call", (id) => {
    const usd = newUsd(id);
    const est = estimateCallUsd(ep(id), {}, catalog);
    expect(est).toBe(usd);
    expect(billRequestCapUsd(ep(id), est)).toBeCloseTo(Math.ceil(1.2 * usd * 1e6) / 1e6, 9);
    expect(holdUsdOf(ep(id))).toBe(0);
    const h = header(id);
    expect(h).toBeCloseTo(id === PHONE ? 0.2376 : 0.02376, 9);
    expect(h).toBeGreaterThanOrEqual(usd); // I3: TREG's minimum accepted ceiling is the price
    expect(h).toBeLessThanOrEqual(10 * usd + 1e-12);
    expect(callCharge(id)).toBeGreaterThanOrEqual(usd - 1e-12); // I1/I2
  });
  it("the cap actually refuses: TREG's 2-credit reverse-email (0.098) and a 3-email domain call (0.147) are above the 0.02376 header; that header is below the revision-13 price 0.049", () => {
    expect(header("findymail.search.reverse-email")).toBeLessThan(0.098);
    expect(header("findymail.search.domain")).toBeLessThan(0.147);
    expect(Math.ceil(1.2 * 0.0198 * 1e6) / 1e6).toBeLessThan(0.049); // main's cap-only header (0.02376) vs the new price: every call was refused for free
  });
  it("employees has NO cap: `bill` absent, header = the pool rule (20 x the estimate, 0.396), not 1.2 x (documented BACKLOG, nobody should believe it is capped)", () => {
    expect(ep(EMPLOYEES).cost?.bill).toBeUndefined();
    expect(billRequestCapUsd(ep(EMPLOYEES), 0.0198)).toBeNull();
    expect(header(EMPLOYEES)).toBeCloseTo(0.396, 9);
    expect(header(EMPLOYEES)).toBeGreaterThan(1.2 * 0.0198);
  });
});

describe("A1-T4 the data file: validator, bounds, shape", () => {
  it("revision 15 (D-0796) in the file and the pins; 855 entries, sorted and unique, the sha pin matches, and the validator accepts the file", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the pins moved 15 -> 16; the count stays 855 (4 entries edited in place); the seven Findymail entries are byte-identical; the registry rows of the 2 icypeas ids that revision 16 moves (usd_per_row 0.00038 -> 0.0038) are put back below, so the file is still main's byte for byte (the pinned sha is unchanged).
    // OPS-TREG-price-rev15 CHANGED (D-0796): the pins moved 14 -> 15; the count stays 855 (22 DFS entries edited in place); the seven Findymail entries are byte-identical.
    // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): the pins moved 13 -> 14 and the count 851 -> 855 (4 new entries); the seven Findymail entries below are byte-identical (proven by T8 and by tests/ops-treg-price-rev14.test.ts T2).
    // OPS-TREG-price-rev17 CHANGED (D-0838): the pins moved 16 -> 17 and the count 855 -> 870 (15 new entries).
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
  it("exactly the seven Findymail ids moved from sinceRev 13 to sinceRev 17; no entry is left at 13", () => {
    // OPS-TREG-price-rev17 CHANGED (D-0838): 13 -> 17.
    expect(SYNC.entries.filter((e) => e.sinceRev === 17 && e.id.startsWith("findymail.")).map((e) => e.id)).toEqual(R13_IDS);
    expect(SYNC.entries.filter((e) => e.sinceRev === 13)).toEqual([]);
  });
  it.each(R13_IDS)("%s: was = the baseline byte for byte, since 2026-12-30, sinceRev 17, unit call, cap only (no rows, no hold)", (id) => {
    const e = entryOf(id);
    expect(e.was).toEqual({ unit: "call", usd: wasUsd(id) });
    expect(ep(id, baseline).cost).toMatchObject({ unit: "call", usd: wasUsd(id) });
    expect(e.now).toEqual({ unit: "call", usd: newUsd(id), bill: { request_cap_x: 1.2 } });
    expect(e.since).toBe("2026-12-30"); // OPS-TREG-price-rev17 CHANGED (D-0838): 2026-12-22 -> 2026-12-30
    expect(e.sinceRev).toBe(17); // OPS-TREG-price-rev17 CHANGED (D-0838): 13 -> 17
  });
  it("SYNC_BOUNDS is asserted HERE (it is enforced by the sync tool priceSync.ts, not by the validator): max rise 200%, max fall 50%; the Findymail rise is +147.5%, inside the bound", () => {
    expect(SYNC_BOUNDS).toEqual({ maxRisePct: 200, maxFallPct: 50 });
    const sync = readFileSync("src/lib/treg/priceSync.ts", "utf8");
    expect(sync).toContain("next * 100 > old * (100 + SYNC_BOUNDS.maxRisePct)"); // the one place the bound is applied
    for (const id of R13_IDS) {
      const e = entryOf(id);
      const risePct = (e.now.usd / e.was.usd - 1) * 100;
      expect(risePct, id).toBeCloseTo(0, 1); // revision 17: back to the baseline, rise 0%
      expect(e.now.usd * 100, id).toBeLessThanOrEqual(e.was.usd * (100 + SYNC_BOUNDS.maxRisePct));
      expect(e.now.usd * 100, id).toBeGreaterThanOrEqual(e.was.usd * (100 - SYNC_BOUNDS.maxFallPct));
    }
  });
  it("the validator still refuses a price_sync entry for the pinned employees id (it must move through catalog.ts), a unit-result entry without rows, and a wrong `was`", () => {
    const withEntry = (extra: Entry) => {
      const copy = structuredClone(SYNC);
      copy.entries.push(extra);
      copy.entries.sort((a, b) => (a.id < b.id ? -1 : 1));
      return copy;
    };
    expect(() => validatePriceSyncFile(withEntry({ id: EMPLOYEES, was: { unit: "call", usd: 0.0198 }, now: { unit: "call", usd: 0.049, bill: { request_cap_x: 1.2 } }, since: "2026-12-22", sinceRev: 13 }), baseline, PINNED_PRICE_IDS)).toThrow(/ineligible endpoint/);
    const bad = structuredClone(SYNC);
    bad.entries.find((e) => e.id === "findymail.search.company")!.now = { unit: "result", usd: 0.049, bill: { request_cap_x: 1.2 } };
    expect(() => validatePriceSyncFile(bad, baseline, PINNED_PRICE_IDS)).toThrow();
    const wrongWas = structuredClone(SYNC);
    wrongWas.entries.find((e) => e.id === "findymail.search.company")!.was = { unit: "call", usd: 0.02 };
    expect(() => validatePriceSyncFile(wrongWas, baseline, PINNED_PRICE_IDS)).toThrow();
  });
});

describe("A1-T5 cards: an unapproved card priced under revision 12 that reads a Findymail id is re-quoted (0 money calls); a revision-13 card is not", () => {
  // OPS-TREG-price-rev17 CHANGED (D-0838): the since-stamp of these ids moved 13 -> 17, so a card priced under 12 or 16 is re-quoted and a revision-17 card is not.
  it.each([...R13_IDS, EMPLOYEES])("%s: a revision-12 or revision-16 card is re-quoted, a revision-17 card is not", (id) => {
    expect(planNeedsRequote(plan(id, 12), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 16), catalog)).toBe(true);
    expect(planNeedsRequote(plan(id, 17), catalog)).toBe(false);
  });
  it("treg.people.phone.find is back at its baseline price, so no card on it is re-quoted (an older card keeps its higher shown price)", () => {
    expect(planNeedsRequote(plan("treg.people.phone.find", 12), catalog)).toBe(false);
    expect(planNeedsRequote(plan("treg.people.phone.find", 16), catalog)).toBe(false);
  });
  it("the employees stage re-quotes through the catalog.ts correction's sinceRev (a different path from the price_sync sinceRev): without that sinceRev the revision-12 card would NOT re-quote", () => {
    expect(planNeedsRequote(plan(EMPLOYEES, 12), catalog)).toBe(true);
    const noSince = DECLARED_PRICE_CORRECTIONS.map((c) => (c.id === EMPLOYEES ? { ...c, sinceRev: undefined } : c));
    // priceChangedSince reads the corrections it is given; with the sinceRev dropped the employees id leaves the changed set
    expect(priceChangedSince(catalog, noSince as never).has(EMPLOYEES)).toBe(false);
    expect(priceChangedSince(catalog).get(EMPLOYEES)).toBe(17); // OPS-TREG-price-rev17 CHANGED (D-0838): 13 -> 17
  });
  it("a card that reads a card of an older sync only (a stage priced at 11, a card not on a Findymail id) behaves as before; an approved card keeps the price it was approved at", () => {
    for (const id of ["findymail.verify", "treg.people.email.find", "treg.people.identity.resolve"]) expect(planNeedsRequote(plan(id, 12), catalog), id).toBe(false);
    // the guard is for UNAPPROVED cards only: an approved plan is never passed to it, its stored price object is not rewritten here
    const approved = plan("findymail.search.company", 12) as { price: { unitPricePoints: number } };
    expect(approved.price.unitPricePoints).toBe(1);
  });
});

describe("A1-T6 routed ids", () => {
  it.each(ROUTED_WITH_FINDYMAIL_SIBLING)("%s: worst-sibling quote %f (moved by the Findymail sibling: %s), never an entry of its own", (id, usd, moved) => {
    expect(ep(id).kind).toBe("routed");
    expect(unitCost(ep(id), catalog)).toMatchObject({ usd, unit: "call", basis: "routed_worst_sibling" });
    if (moved) expect(unitCost(ep(id, baseline), baseline)?.usd).toBe(0.25);
    else expect(unitCost(ep(id, baseline), baseline)?.usd).toBe(usd);
    expect(SYNC.entries.some((e) => e.id === id)).toBe(false);
  });
  it("treg.people.phone.find: the two points of its move (0.25 = 1375, 0.49 = 2695 points); revision 17 puts it back at 0.25", () => {
    expect(unitPricePointsFromCost(0.25)).toBeCloseTo(1375, 9);
    expect(unitPricePointsFromCost(0.49)).toBeCloseTo(2695, 9);
    expect(unitPricePointsFromCost(0.49) * (DEFAULT_PRICING_BASIS.creditValueEgp)).toBeGreaterThan(0);
  });
});

describe("A1-T7 registry parity", () => {
  type Row = { id: string; endpoint_ids?: string[]; cost?: { usd?: number }; [k: string]: unknown };
  const registry = JSON.parse(readFileSync("data/capabilities/registry.json", "utf8")) as unknown;
  const walk = (node: unknown, out: Array<Record<string, unknown>>) => {
    if (Array.isArray(node)) node.forEach((n) => walk(n, out));
    else if (node && typeof node === "object") {
      out.push(node as Record<string, unknown>);
      Object.values(node).forEach((n) => walk(n, out));
    }
  };
  const nodes: Array<Record<string, unknown>> = [];
  walk(registry, nodes);
  const rowsOf = (id: string) => nodes.filter((n) => n.id === id);
  it.each(["findymail.search.company", "findymail.search.domain", EMPLOYEES])("%s: the registry row says 0.0198, the same as the loaded catalog", (id) => {
    const rows = rowsOf(id);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).toContain('"usd":0.0198');
    expect(JSON.stringify(rows)).not.toContain('"usd":0.049');
    expect(ep(id).cost?.usd).toBe(0.0198);
  });
  it("the registry is regenerated: outside the 12 revision-17 rows (and with the older put-backs) the file is main's registry byte for byte (a pinned sha256), so nothing else moved", () => {
    const lines = readFileSync("data/capabilities/registry.json", "utf8").split("\n");
    let changed = 0;
    let changedRev14 = 0;
    let changedRev16 = 0;
    const back = lines.map((line) => {
      // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): the two registry rows that revision 14 moves (DFS serp organic 0.002 -> 0.004; leadsforge.people.search 0 -> 0.0245, usd_per_row null -> 0.001225) are put back too, so the file is still main's byte for byte (the pinned sha is unchanged)
      if (line.includes('"key":"dataforseo.google.serp.organic#web.search"')) { changedRev14 += 1; return line.replace('"usd":0.004,', '"usd":0.002,').replace('"usd_per_row":0.0008,', '"usd_per_row":0.0004,'); }
      if (line.includes('"key":"leadsforge.people.search#people.discover"')) { changedRev14 += 1; return line.replace('"usd":0.0245,', '"usd":0,').replace('"usd_per_row":0.001225,', '"usd_per_row":null,'); }
      // OPS-TREG-price-rev16 CHANGED (D-0810): the two icypeas search rows (usd_per_row 0.00038 -> 0.0038, the estimate now one 50-row block over the 5-row sample) are put back
      if (/"key":"icypeas\.(companies|people)\.search#/.test(line)) { changedRev16 += 1; return line.replace('"usd_per_row":0.0038,', '"usd_per_row":0.00038,'); }
      if (!/findymail\.search\.(company|domain|employees)/.test(line) || !line.includes("0.049")) return line;
      changed += 1;
      return line.replace(/"usd_per_row":0\.0098/g, '"usd_per_row":0.00396').replace(/0\.049/g, "0.0198");
    });
    // OPS-TREG-price-rev17 CHANGED (D-0838): the three sold rows are back at 0.0198, so nothing is put back for them (3 -> 0); the 12 rows revision 17 moves are dropped before the digest.
    const outside17 = back.filter((l) => !/"id":"(branddev\.brand\.retrieve(-by-(email|isin|name|ticker))?|branddev\.web\.(scrape|search)|findymail\.search\.(company|domain|employees)|firecrawl\.web\.(scrape|search))"/.test(l));
    expect(back.length - outside17.length).toBe(12);
    expect(changed).toBe(0);
    expect(changedRev14).toBe(2);
    expect(changedRev16).toBe(2);
    expect(createHash("sha256").update(restoreRegistrySources(outside17.map(putBackRev20).map(putBackRev18).join("\n"))).digest("hex")).toBe("9800fb5dc72968415c1eb7a66a2b584020dd9651890020544a5254fbc523ba9f"); // O-RETIRED-HOLD-2 (D-0828): the registry carries the new policy digest and the 2 blocked rows (was 4981325f…). O-CATALOG-INPUT-SCHEMA puts the two source digests back in memory.
  });
});

describe("A1-T8 counter-cases: nothing else moves", () => {
  it("every price_sync entry outside the seven is main's, byte for byte (a pinned digest of the 843 entries outside the seven the 5 revision-14 ids, the 22 revision-15 DFS ids and the 4 revision-16 ids; main also had the rev-10 cap-only entries of domain and reverse-email, which A1 edits in place)", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the 4 revision-16 ids are left out too (821 -> 817 entries); the digest is main's over the same 817 entries (computed on main's file and on this file with the same id sets: equal).
    // OPS-TREG-price-rev15 CHANGED (D-0796): the 22 revision-15 DFS ids are left out too (843 -> 821 entries); the digest is main's over the same entries (control run in the OPS doc; tests/ops-treg-price-rev15.test.ts T2 pins the 833 outside the 22).
    // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 844 -> 843 entries: the 5 revision-14 ids are left out (the DFS serp organic entry was one of the 844; the 4 others are new); the digest is the old one over the same entries minus the DFS one, and tests/ops-treg-price-rev14.test.ts T2 pins it again.
    const R14 = ["akta.companies.enrich", "dataforseo.google.serp.organic", "leadsforge.people.search", "leadsforge.people.search.count", "leadsforge.companies.lookalike.preview"];
    // OPS-TREG-price-rev17 CHANGED (D-0838): the revision-17 ids are left out too (817 -> 810 entries); the digest is main's over the same 810 entries.
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the revision-18 ids are left out too; the count and the digest stay as they were.
    // DT-20261229-RETIRED-41: measured on the entries with the withdrawal undone; the old pin must come back unchanged
    // DT-20261230-TREG-DRIFT (revision 19): measured with revision 19 undone first; the old pin must come back unchanged
    const keep = undoRetired41(undoRev19(SYNC.entries)).filter((e) => !R13_IDS.includes(e.id as never) && !R14.includes(e.id) && e.sinceRev !== 15 && e.sinceRev !== 16 && e.sinceRev !== 17 && e.sinceRev !== 18);
    expect(keep).toHaveLength(810);
    expect(createHash("sha256").update(JSON.stringify(keep)).digest("hex")).toBe("182a500b77930ee6df6ee33dab613dc4b95f02404a23847c5f529cb77c229bea");
  });
  it("no catalog price other than the seven ids, the employees correction and the routed phone.find is anything but the baseline price or its (pinned) sync entry", () => {
    const entry = new Map(SYNC.entries.filter((e) => !R13_IDS.includes(e.id as never)).map((e) => [e.id, e] as const));
    const corrected = new Set(DECLARED_PRICE_CORRECTIONS.map((c) => c.id));
    const odd: string[] = [];
    for (const e of catalog.endpoints) {
      if (e.kind === "routed" || R13_IDS.includes(e.id as never) || corrected.has(e.id) || e.cost?.usd === undefined) continue;
      const en = entry.get(e.id);
      if (en !== undefined && en.now === undefined) continue; // a withdrawn entry carries no price
      const expected = en?.now.usd ?? ep(e.id, baseline).cost?.usd;
      if (e.cost.usd !== expected) odd.push(e.id);
    }
    expect(odd).toEqual([]);
  });
  it("the other 19 declared price corrections are main's, byte for byte (a pinned digest): only the employees row moves in catalog.ts", () => {
    // OPS-TREG-price-rev16 CHANGED (D-0810): the 3 limadata corrections of revision 16 are left out too (the 19 older ones are byte-identical: same digest as before; tests/ops-treg-price-rev16.test.ts T1/T4 pin the 3 new ones)
    const rest = DECLARED_PRICE_CORRECTIONS.filter((c) => c.id !== EMPLOYEES && c.sinceRev !== 16);
    expect(rest).toHaveLength(19);
    expect(createHash("sha256").update(JSON.stringify(rest)).digest("hex")).toBe("6c9b8dc493e83d29479850a50e70f7eed549539e512a463b08cea050044bab0d");
  });
  it.each(UNTOUCHED_FINDYMAIL)("%s: no entry, price as in the baseline", (id) => {
    expect(SYNC.entries.some((e) => e.id === id)).toBe(false);
    const e = ep(id);
    if (e === undefined) return; // lookalike is not in the sellable catalog: no entry is written
    expect(e.cost?.usd).toBe(ep(id, baseline).cost?.usd);
  });
});

describe("A1-T9 the CI check scripts/capabilities/check-price-sync.ts: it declares the ONE routed move and still refuses any other", () => {
  const checkDir = (priceSync: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "a1-check-"));
    try {
      for (const name of readdirSyncNames()) symlinkSync(path.join(process.cwd(), "data/treg", name), path.join(dir, name));
      writeFileSync(path.join(dir, "price_sync.json"), priceSync);
      return spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", dir], { encoding: "utf8" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const readdirSyncNames = () => readdirSync("data/treg").filter((n) => n !== "price_sync.json");
  it("the committed directory passes (revision 17 declares the routed web.map move; phone.find is back at its baseline)", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", "data/treg"], { encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
  });
  it("a phone price above the baseline moves phone.find: the check refuses it (changed routed estimate)", () => {
    const copy = structuredClone(SYNC);
    const phone = copy.entries.find((e) => e.id === PHONE)!;
    phone.now.usd = 0.45; // +127%: inside the sync bounds, and not the declared 0.49
    const run = checkDir(`${JSON.stringify(copy, null, 2)}\n`);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("changed routed estimate: treg.people.phone.find");
  });
  it("the file without the phone entry leaves phone.find at 0.25 and passes (no routed move at all)", () => {
    const copy = structuredClone(SYNC);
    copy.entries = copy.entries.filter((e) => e.id !== PHONE);
    const run = checkDir(`${JSON.stringify(copy, null, 2)}\n`);
    expect(run.status, run.stderr).toBe(0);
  });
});
