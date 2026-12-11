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

const ID = "sixtyfour.people.email.reverse";
const catalog = loadTregCatalog();
const SNAPSHOT = "data/treg/treg_catalog_sellable.json";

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
    expect(CATALOG_PRICE_REV).toBe(4);
    const card = (rev: number) => ({ stages: [{ endpoint_id: ID }], price: { pricedUnder: rev } }) as never;
    expect(planNeedsRequote(card(3))).toBe(true);
    expect(planNeedsRequote(card(4))).toBe(false);
  });
  it("the pinned snapshot bytes are untouched (the index's sha still matches)", () => {
    const index = JSON.parse(readFileSync("data/treg/treg_catalog_index.json", "utf8")) as { source?: { sha256?: string } };
    expect(createHash("sha256").update(readFileSync(SNAPSHOT)).digest("hex")).toBe(index.source?.sha256);
    const raw = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
    const row = (Array.isArray(raw) ? raw : raw.endpoints).find((x: { id: string }) => x.id === ID);
    expect(row.cost).toMatchObject({ usd: 0.12, failed_or_empty_billed: "not billed on failure (billed on success only)" });
  });
  it("a correction whose billing words do not match the snapshot stops the load", () => {
    const fresh = parseCatalog(JSON.parse(readFileSync(SNAPSHOT, "utf8")));
    const c = DECLARED_PRICE_CORRECTIONS.find((x) => x.id === ID)!;
    const wrong: PriceCorrection = { ...c, was: { ...c.was, failed_or_empty_billed: "billed" } };
    expect(() => applyPriceCorrections(fresh, [wrong])).toThrow(/expected/);
    expect(applyPriceCorrections(parseCatalog(JSON.parse(readFileSync(SNAPSHOT, "utf8"))), [c])).toEqual([{ id: ID, state: "applied" }]);
  });
});

describe("case 5: no other price changes", () => {
  it("a sample of rows is identical to main (all Sixtyfour rows, the routed helpers, one row per billing group, every earlier correction)", () => {
    const pin = JSON.parse(readFileSync("tests/fixtures/r6-price-pin-main.json", "utf8")) as Record<string, { cost: unknown; inputs: unknown }>;
    expect(Object.keys(pin).length).toBeGreaterThanOrEqual(30);
    expect(pin[ID]).toBeUndefined();
    for (const [id, want] of Object.entries(pin)) {
      const e = catalog.byId.get(id)!;
      expect({ cost: e.cost ?? null, inputs: e.inputs }, id).toStrictEqual(want);
    }
  });
  it("every other endpoint's cost and inputs hash to main's value", () => {
    const rows = [...catalog.byId.values()].filter((e) => e.id !== ID).sort((a, b) => a.id.localeCompare(b.id)).map((e) => [e.id, e.cost ?? null, e.inputs]);
    expect(rows).toHaveLength(3280);
    expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe("8f40f38b0da7617cc650cf75f44183424067b4e6acdaf7f37eb1d524e506e1bb");
  });
});
