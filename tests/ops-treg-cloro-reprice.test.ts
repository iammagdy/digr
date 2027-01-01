import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { DEFAULT_PRICING_BASIS, unitPricePointsFromCost } from "../src/lib/recordPricing";
import { CATALOG_PRICE_REV, loadTregCatalog, loadTregPriceBaseline, type TregCatalog } from "../src/lib/treg/catalog";

/**
 * OPS-TREG-cloro-reprice (Tier A, revision 11; D-0648 provider price update): TREG removed Cloro's 2-credit sync surcharge (cloro.com/docs/guides/providers.md
 * "There is no sync surcharge"; TREG metadata checked 2026-12-18, seen 2026-12-20). Each of the five Cloro ids we sell drops by exactly 2 credits (0.0008 USD) and
 * keeps every add-on it was declared with (chatgpt: shopping estimate; organic: AI Overview). Ids are named here only as test pins of the data. 0 USD: no TREG call.
 */
const NEW: ReadonlyArray<[string, number, number]> = [
  ["cloro.ai-search.chatgpt.scrape", 0.0036, 0.0028],
  ["cloro.ai-search.gemini.scrape", 0.0024, 0.0016],
  ["cloro.google.serp.ai_mode", 0.0024, 0.0016],
  ["cloro.google.serp.news", 0.002, 0.0012],
  ["cloro.google.serp.organic", 0.0028, 0.002],
];
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();
const usdPerPoint = DEFAULT_PRICING_BASIS.creditValueEgp / DEFAULT_PRICING_BASIS.usdToEgp;
const SYNC = JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { revision: number; entries: Array<{ id: string; sinceRev?: number; now?: Record<string, unknown> }> };
const plan = (endpoint: string, pricedUnder: number) => ({ stages: [{ endpoint_id: endpoint }], price: { rule: 2, unitPricePoints: 1, reservePoints: 1, deliveredRows: 1, pricedUnder } }) as never;
const callCharge = (c: TregCatalog, id: string) => {
  const ec = expectedCost(c.byId.get(id)!, c, undefined);
  const rows = Math.max(1, Math.round(ec.rowsPerCall));
  return priceMissionByCode([{ rows, costPerRowUsd: ec.usdPerItem as number, deliver: true }]).unitPricePoints * rows * usdPerPoint;
};

describe("OPS-TREG-cloro-reprice: the five Cloro ids at TREG's price without the sync surcharge", () => {
  it("revision 11; exactly these five entries carry sinceRev 11, each a per-call price and nothing else", () => {
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 CHANGED (D-0838): revision 17 (stamp only for this assertion); OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries: icypeas block of 50, influencersclub paging.limit; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: the file is at revision 12 now; this test still proves the five Cloro rows (sinceRev 11)
    const r11 = SYNC.entries.filter((e) => e.sinceRev === 11);
    expect(r11.map((e) => e.id)).toEqual(NEW.map(([id]) => id));
    for (const [id, , now] of NEW) expect(r11.find((e) => e.id === id)!.now).toEqual({ unit: "call", usd: now });
  });
  it.each(NEW)("%s: the snapshot holds the old price, the loaded catalog and the gateway estimate the new one (2 credits less)", (id, was, now) => {
    expect(baseline.byId.get(id)!.cost).toMatchObject({ unit: "call", usd: was });
    expect(catalog.byId.get(id)!.cost).toMatchObject({ unit: "call", usd: now });
    expect(estimateCallUsd(catalog.byId.get(id)!, {}, catalog)).toBe(now);
    expect(Math.round((was - now) * 1e6)).toBe(800); // 2 credits x 0.0004 USD
  });
  it.each(NEW)("%s: the customer charge for one call stays above its new cost", (id, _was, now) => {
    expect(callCharge(catalog, id)).toBeGreaterThanOrEqual(now);
  });
  it("the math for chatgpt.scrape and gemini.scrape: points = usd x 5500, charge = points x 0.1/55 USD, at least the cost", () => {
    expect(unitPricePointsFromCost(0.0028)).toBe(15.4);
    expect(unitPricePointsFromCost(0.0016)).toBe(8.8);
    expect(15.4 * usdPerPoint).toBeCloseTo(0.028, 9);
    expect(8.8 * usdPerPoint).toBeCloseTo(0.016, 9);
    expect(15.4 * usdPerPoint).toBeGreaterThanOrEqual(0.0028);
    expect(8.8 * usdPerPoint).toBeGreaterThanOrEqual(0.0016);
  });
  it("counter-cases: a non-Cloro id and an untouched Cloro id keep their exact old price", () => {
    for (const [id, usd] of [["limadata.google.serp.organic", 0.002], ["cloro.ai-search.perplexity.answer", 0.0024]] as const) {
      expect(baseline.byId.get(id)!.cost).toMatchObject({ unit: "call", usd });
      expect(catalog.byId.get(id)!.cost).toMatchObject({ unit: "call", usd });
      // DT-20261229-RETIRED-41: TREG retired the Perplexity one, so it now has a withdrawal-only entry (no `now`: nothing about its price changes)
      const entry = SYNC.entries.find((e) => e.id === id);
      expect(entry !== undefined).toBe(id === "cloro.ai-search.perplexity.answer");
      expect(entry?.now).toBeUndefined();
    }
  });
  it("a card priced under revision 10 that reads a repriced id is re-quoted; one that reads none is not; a card priced now is not", () => {
    expect(planNeedsRequote(plan("cloro.ai-search.chatgpt.scrape", 10), catalog)).toBe(true);
    expect(planNeedsRequote(plan("cloro.google.serp.news", 10), catalog)).toBe(true);
    expect(planNeedsRequote(plan("limadata.google.serp.organic", 10), catalog)).toBe(false);
    expect(planNeedsRequote(plan("cloro.ai-search.chatgpt.scrape", 11), catalog)).toBe(false);
  });
});
