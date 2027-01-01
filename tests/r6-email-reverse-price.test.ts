import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * DT-20261212-r6-oldpath (D-0535): the reverse e-mail lookup is billed also on a miss (TREG live 2026-12-10: 0.5 credit = 0.15 USD a call). Our estimate
 * costs every call of it at that price; no other endpoint's price moves (case 5). The pinned snapshot is not edited: the declared correction layer carries it.
 */
import { applyPriceCorrections, CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, loadTregCatalog, parseCatalog, PINNED_PRICE_IDS, type PriceCorrection } from "../src/lib/treg/catalog";
import { tregPricingOf } from "../src/lib/agentMission/capabilities/registry";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { tregCallBoundOf } from "../agent/src/gateway";
import { rev9Catalog, REV9_SYNC_FILE } from "./helpers/rev9Catalog";
import { historicalInputs } from "./helpers/catalogInputSchema";
import { catalogWithoutRev19 } from "./helpers/rev19";
import { undoRev20 } from "./helpers/rev20";

const ID = "sixtyfour.people.email.reverse";
const catalog = loadTregCatalog();
const SNAPSHOT = "data/treg/treg_catalog_sellable.json";

/**
 * DT-20261218-treg-price-holds (revision 7, D-0649): a row with a revision-7 change is compared as it was before it (tested in tests/dt-20261218-treg-price-holds.test.ts): a synced entry with `sinceRev: 7` at its `was`
 * unit and price without its `bill`, the crawl correction without its new `min_call_usd`. Key order is kept, so every other row hashes exactly as before.
 */
// DT-20270101-PRICE-REV20 CHANGED: revision 20 moves 11 revision-7 entries to sinceRev 20, so the list is read with it undone (they are hashed without their revision-7 bill, as before)
const REV7_SYNC = new Map(undoRev20((JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number; was: { unit: string | null; usd: number | null } }> }).entries)
  .filter((e) => e.sinceRev === 7 || e.sinceRev === 8 || e.sinceRev === 9 || (e.sinceRev === 16 && e.id.startsWith("icypeas."))).map((e) => [e.id, e.was])); // OPS-TREG-price-rev16 (D-0810): the 2 icypeas search entries (revision 8's bill, hashed without it as before) moved to sinceRev 16 (they add the 50-row block), so they are named here; the 2 influencersclub entries are hashed at their revision-9 cost (AT_REV10); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9): the 2 sinceRev-9 entries add only `request_cap_x` inside the bill (unit and price as before), compared the same way; DT-20261218-treg-rev8-holds (revision 8): the 3 sinceRev-8 entries add only a `bill` (unit and price as before), compared the same way, so the row hash below is unchanged
/**
 * DT-20261219-treg-undercharge-sweep (revision 10, D-0651): a row whose price-sync entry is new or changed at revision 10 (113 re-priced rows, 622 cap-only rows) is compared as origin/main loaded it
 * (tests/helpers/rev9Catalog.ts: main's own file and corrections); tests/dt-20261219-treg-undercharge-sweep.test.ts checks each of those rows against its revision-10 entry.
 */
const REV9_ENTRIES = new Map((JSON.parse(readFileSync(REV9_SYNC_FILE, "utf8")) as { entries: Array<{ id: string }> }).entries.map((e) => [e.id, JSON.stringify(e)]));
const AT_REV10 = new Set((JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string }> }).entries.filter((e) => REV9_ENTRIES.get(e.id) !== JSON.stringify(e)).map((e) => e.id));
const REV9 = rev9Catalog();
/**
 * OPS-TREG-price-rev13 (A1, D-0781): findymail.search.employees (pinned, one declared correction in catalog.ts) moved 0.0198 -> 0.049 at revision 13 with no price_sync entry,
 * so rev9Catalog() (which applies today's corrections) cannot give main's value; it is put back here by its one amount, so the row still hashes as main loaded it.
 * tests/ops-treg-price-rev13.test.ts proves the new 0.049 and that nothing else about the row moved.
 */
const REV13_MAIN_USD: Record<string, number> = { "findymail.search.employees": 0.0198 };
/**
 * OPS-TREG-price-rev16 (D-0810): the three limadata search rows gained one declared correction each (sinceRev 16: min_call_usd 0.02, nothing else) with no price_sync entry,
 * so rev9Catalog() cannot give main's value; the one field is put back here, so the row still hashes as main loaded it.
 * (The two influencersclub rows have a price_sync entry that moved after revision 9, so AT_REV10 already hashes them at their revision-9 cost; the two icypeas rows stay in REV7_SYNC below.)
 * tests/ops-treg-price-rev16.test.ts proves the new min_call_usd and that nothing else about the three rows moved.
 */
const REV16_LIMADATA = new Set(["limadata.companies.search", "limadata.people.search", "limadata.people.employees.search"]);
function withoutRev7<T>(id: string, cost: T): T {
  if (cost && REV16_LIMADATA.has(id)) { const { min_call_usd: _floor, ...rest } = cost as Record<string, unknown>; cost = rest as T; }
  if (AT_REV10.has(id)) cost = (REV9.byId.get(id)!.cost ?? cost) as T;
  if (cost && REV13_MAIN_USD[id] !== undefined) cost = { ...(cost as Record<string, unknown>), usd: REV13_MAIN_USD[id] } as T;
  if (!cost) return cost;
  const was = REV7_SYNC.get(id);
  if (id !== "crawl4ai.web.crawl" && !was) return cost;
  const out = { ...(cost as Record<string, unknown>) };
  if (was) { delete out.bill; out.unit = was.unit; out.usd = was.usd; } else delete out.min_call_usd;
  return out as T;
}

describe("case 5: the reverse e-mail lookup counts the miss", () => {
  it("costs 0.15 USD a call, billed on a miss, still labelled per_success", () => {
    const e = catalog.byId.get(ID)!;
    expect(e.cost).toMatchObject({ unit: "call", usd: 0.15, type: "per_success" });
    expect(tregPricingOf(e).billedOnFailure).toBe(true);
    expect(PINNED_PRICE_IDS.has(ID)).toBe(true);
  });
  it("the estimate and the call bound price every call at the billed price, with no hit discount", () => {
    const est = expectedCost(catalog.byId.get(ID)!, catalog, undefined);
    expect(est.usdPerItem! * est.rowsPerCall).toBeCloseTo(0.15, 10);
    expect(tregCallBoundOf(ID, { lead: "x" }, catalog)).toBe(0.15);
  });
  it("an older card that uses it is priced again at approval (revision 4)", () => {
    // DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): the current revision is 5 (it corrects three other sources); this row changed in revision 4, so a revision-4 or revision-5 card is not re-quoted for it
    expect(CATALOG_PRICE_REV).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649: 47 TREG billing entries with sinceRev 7, the crawl minimum per call); DT-20261216-treg-repricing: revision 6 (44 crawl4ai prices rose to TREG's live price)
    const card = (rev: number) => ({ stages: [{ endpoint_id: ID }], price: { pricedUnder: rev } }) as never;
    expect(planNeedsRequote(card(3))).toBe(true);
    expect(planNeedsRequote(card(4))).toBe(false);
    expect(planNeedsRequote(card(5))).toBe(false);
  });
  it("the pinned snapshot bytes are untouched (the index's sha still matches)", () => {
    const index = JSON.parse(readFileSync("data/treg/treg_catalog_index.json", "utf8")) as { source?: { sha256?: string } };
    expect(createHash("sha256").update(readFileSync(SNAPSHOT)).digest("hex")).toBe(index.source?.sha256);
    const raw = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
    const row = (Array.isArray(raw) ? raw : raw.endpoints).find((x: { id: string }) => x.id === ID);
    expect(row.cost).toMatchObject({ usd: 0.12, failed_or_empty_billed: "not billed on failure (billed on success only)" });
  });
  it("a correction whose billing words do not match the snapshot stops the load", () => {
    const fresh = parseCatalog(JSON.parse(readFileSync(SNAPSHOT, "utf8")), []);
    const c = DECLARED_PRICE_CORRECTIONS.find((x) => x.id === ID)!;
    const wrong: PriceCorrection = { ...c, was: { ...c.was, failed_or_empty_billed: "billed" } };
    expect(() => applyPriceCorrections(fresh, [wrong])).toThrow(/expected/);
    expect(applyPriceCorrections(parseCatalog(JSON.parse(readFileSync(SNAPSHOT, "utf8")), []), [c])).toEqual([{ id: ID, state: "applied" }]);
  });
});

describe("case 5 (amendment 1): only the provider's twelve rows move, each by the new credit rate", () => {
  const pin = JSON.parse(readFileSync("tests/fixtures/r6-price-pin-main.json", "utf8")) as Record<string, { cost: Record<string, unknown> | null; inputs: unknown }>;
  const PREFIX = "sixtyfour.";
  // TREG live 2026-12-12 (sixtyfour-credit-sync-20261212): the same credits at 0.30 USD (was 0.24); two rows are billed on a miss
  const NOW: Record<string, { unit: string; usd: number; billedOnMiss?: true }> = {
    "sixtyfour.people.email.reverse": { unit: "call", usd: 0.15, billedOnMiss: true }, "sixtyfour.linkedin.enrich": { unit: "call", usd: 0.09, billedOnMiss: true },
    "sixtyfour.people.email.find.work": { unit: "call", usd: 0.15 }, "sixtyfour.people.email.find.personal": { unit: "call", usd: 0.6 }, "sixtyfour.people.email.verify": { unit: "call", usd: 0.03 },
    "sixtyfour.people.phone.find": { unit: "call", usd: 0.9 }, "sixtyfour.people.phone.reverse": { unit: "call", usd: 0.9 }, "sixtyfour.people.qualify.start": { unit: "call", usd: 0.15 },
    "sixtyfour.companies.intelligence.start": { unit: "call", usd: 0.3 }, "sixtyfour.people.intelligence.start": { unit: "call", usd: 0.3 },
    "sixtyfour.companies.search": { unit: "result", usd: 0.03 }, "sixtyfour.people.search": { unit: "result", usd: 0.03 },
  };
  it("the twelve rows are exactly the provider's priced rows, each at the new price and the same credits", () => {
    expect([...catalog.byId.keys()].filter((id) => id.startsWith(PREFIX)).sort()).toEqual(Object.keys(NOW).sort());
    for (const [id, want] of Object.entries(NOW)) {
      const e = catalog.byId.get(id)!;
      expect(e.cost, id).toMatchObject({ unit: want.unit, usd: want.usd });
      expect(tregPricingOf(e).billedOnFailure, id).toBe(want.billedOnMiss ? true : e.cost?.type === "per_result" ? true : false);
      const main = pin[id];
      if (main) {
        expect(want.usd / (main.cost!.usd as number), id).toBeCloseTo(1.25, 10); // the credit rate moved, not the credits
        const { usd: _a, failed_or_empty_billed: _b, ...restMain } = main.cost!;
        const { usd: _c, failed_or_empty_billed: _d, ...restNow } = e.cost as unknown as Record<string, unknown>;
        expect(restNow, id).toStrictEqual(restMain);
        expect(e.inputs, id).toStrictEqual(main.inputs);
      }
    }
  });
  it("a sample of other rows is identical to main (the routed helpers, one row per billing group, every earlier correction)", () => {
    const others = Object.entries(pin).filter(([id]) => !id.startsWith(PREFIX));
    expect(others.length).toBeGreaterThanOrEqual(20);
    for (const [id, want] of others) {
      const e = catalog.byId.get(id)!;
      expect({ cost: withoutRev7(id, e.cost) ?? null, inputs: e.inputs }, id).toStrictEqual(want);
    }
  });
  it("every non-Sixtyfour endpoint's cost and inputs hash to main's value", () => {
    // D-0563: scoped to revision 4. Revision 5's own corrections (sinceRev 5) are hashed at the snapshot row they replace, which is main's value; each of them is checked against its declared was/now, so no other row may move
    const raw = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
    const snap = new Map<string, { cost?: unknown; inputs: unknown }>((Array.isArray(raw) ? raw : raw.endpoints).map((x: { id: string }) => [x.id, x]));
    const rev5 = DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 5);
    expect(rev5.map((c) => c.id).sort()).toEqual(["aiark.people.search", "anyapi.web.crawl", "tomba.companies.search.reveal"]);
    for (const c of rev5) {
      expect(snap.get(c.id)!.cost, c.id).toMatchObject({ unit: c.was.unit, usd: c.was.usd });
      expect(catalog.byId.get(c.id)!.cost, c.id).toMatchObject({ unit: c.now.unit, usd: c.now.usd });
    }
    // DT-20261216-treg-repricing: revision 6's 44 rows (42 sync entries dated from 2026-12-16 and the sinceRev-6 corrections) are hashed at the snapshot row too; each is checked against its was/now in tests/dt-20261216-treg-repricing.test.ts
    const sync = JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; since: string; was: { usd: number }; now?: { usd: number }; sinceRev?: number }> };
    const rev6 = [...sync.entries.filter((e) => e.since >= "2026-12-16" && e.now !== undefined && e.now.usd !== e.was.usd && e.sinceRev === undefined) /* DT-20261229-RETIRED-41: a withdrawal-only entry (no `now`) re-prices nothing */.map((e) => e.id), ...DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 6).map((c) => c.id)];
    expect(rev6).toHaveLength(44);
    const isRev5 = new Set([...rev5.map((c) => c.id), ...rev6]);
    // DT-20261216-treg-hold-header: the loader now puts TREG's published per-call hold on the cost of exactly 3 ids; it is hashed without that one field (checked in tests/dt-20261216-treg-hold-header.test.ts)
    const held = [...catalog.byId.values()].filter((e) => e.cost?.hold_usd !== undefined).map((e) => e.id).sort();
    // DT-20261230-TREG-DRIFT CHANGED (revision 19): keywords-for-app is priced per record now and carries no hold_usd (6 -> 5)
    expect(held).toEqual(["anyapi.tiktok.video_transcript_full", "crawl4ai.web.extract.batch", "crawl4ai.web.extract.structured", "dataforseo.x.ai-optimization-chat-gpt-llm-responses-live", "openrouter.ai-judge.decide"] /* OPS-TREG-price-rev12 (revision 12): + the transcript hold 0.095 and the keywords-for-app hold 0.132 (both hold-only: no price moves) */); // DT-20261219-treg-undercharge-sweep: + the dataforseo ai-optimization row (revision 10; hashed at its revision-9 cost above)
    const noHold = <T extends { hold_usd?: number }>(cost: T | null | undefined) => { if (!cost) return null; const { hold_usd: _hold, ...rest } = cost; return rest; };
    const rows = [...catalogWithoutRev19().byId.values()] /* DT-20261230-TREG-DRIFT CHANGED: revision 19 undone, the old digest stays */.filter((e) => !e.id.startsWith(PREFIX)).sort((a, b) => a.id.localeCompare(b.id))
      .map((e) => (isRev5.has(e.id) ? [e.id, snap.get(e.id)!.cost ?? null, historicalInputs(e.id, snap.get(e.id)!.inputs)] : [e.id, noHold(withoutRev7(e.id, e.cost)), historicalInputs(e.id, e.inputs)]));
    expect(rows).toHaveLength(3269);
    // O-FIBER-NOPLAN PR-1: the same row's note (no cost changed); that row alone moves this hash (with it put back: cef5cb675608c1b462104189e46e7516c65e2290826284e4c48f224143b774ad, main's value).
    expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe("3b211f9f7dc1957150bb66a8744287de39098436a62dd995b212ff5576aff325");
  });
});
