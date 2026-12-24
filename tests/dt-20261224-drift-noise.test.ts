import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import corrections from "../data/treg/declared_price_corrections.json";
import { loadTregCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { compareCostBasis, costDriftOf, liveCostBasis, storedCostBasis } from "../src/lib/treg/costDrift";
import { declaredBodyChargeMicro } from "../src/lib/treg/reportedCharge";

// DT-20261224-drift-noise (D-0808): a charge or settle path that only TREG's live answer states (the snapshot never stated one) is unobserved, not drift; a path we READ still compares exactly as before.
// REPORT ONLY: no hold, estimate, bill or settlement moves. Never mock the detector or the readers.
const catalog = loadTregCatalog();
const clone = (id: string): CatalogEndpoint => structuredClone(catalog.byId.get(id)!);
const drift = (endpoint: CatalogEndpoint, answer: Record<string, unknown>) => {
  const viaOf = costDriftOf(endpoint, answer);
  const viaCompare = compareCostBasis(storedCostBasis(endpoint), liveCostBasis(answer));
  expect({ verdict: viaOf.verdict, reasons: viaOf.reasons, unobserved: viaOf.unobserved }).toEqual({ verdict: viaCompare.verdict, reasons: viaCompare.reasons, unobserved: viaCompare.unobserved });
  return viaOf;
};

/** The recorded live answer of akta.companies.reviews on 2026-12-24 (a free public GET), trimmed to input and cost. */
const AKTA_LIVE: Record<string, unknown> = {
  id: "akta.companies.reviews",
  input: { queryParams: { company: { type: "string", required: true }, limit: { type: "integer", required: false, note: "reviews to return, default 10, max 100", example: 10 }, offset: { type: "integer", required: false } } },
  cost: { type: "per_result", value: 1.5, currency: "credit", per: 50, unit: "review", reserve: { rows: { param: "queryParams.limit", default: { value: 10, source: "docs" }, max: 100 } },
    reported_charge: { path: "credits_consumed", unit: "credit" }, checked: "2026-12-22", usd: 0.0015 },
};
const withCost = (answer: Record<string, unknown>, cost: Record<string, unknown>): Record<string, unknown> => ({ ...answer, cost: { ...(answer.cost as Record<string, unknown>), ...cost } });

describe("a live-only charge or settle path is unobserved, not drift", () => {
  it("N1. akta.companies.reviews: no reported_charge_changed, its hold_above_estimate shows again", () => {
    const result = drift(clone("akta.companies.reviews"), AKTA_LIVE);
    expect(result.reasons).toEqual(["hold_above_estimate"]);
    expect(result.reasons).not.toContain("reported_charge_changed");
    expect(result.unobserved).toContain("reported_charge");
  });

  it("N2. with no other reason the verdict is incomplete: never drift, never proven unchanged", () => {
    const result = drift(clone("fiber-ai.people.search"), withCost(AKTA_LIVE, {}));
    expect(result.reasons).not.toContain("reported_charge_changed");
    expect(result.verdict).not.toBe("proven_unchanged");
  });

  it("N3. a live settle path with no stored count and no usable list path is unobserved", () => {
    const endpoint = clone("spyfu.google.domain.overview");
    const result = drift(endpoint, withCost(AKTA_LIVE, { settle: { count: { path: "results" } }, reported_charge: null }));
    expect(result.reasons).not.toContain("settle_count_changed");
    expect(result.unobserved).toContain("settle_count");
  });
});

describe("counter-cases: what we READ or state still alarms", () => {
  const crawl = (): CatalogEndpoint => clone("anyapi.web.crawl");
  const crawlLive = (charge: unknown): Record<string, unknown> =>
    ({ id: "anyapi.web.crawl", input: {}, cost: { type: "per_call", unit: "call", currency: "USD", usd: 0.0045, reported_charge: charge, failed_or_empty_billed: "billed on failure/miss" } });

  it("C1. a stored path that matches live (unit usd) adds no charge reason", () => {
    const result = drift(crawl(), crawlLive({ path: "costUsd", unit: "usd" }));
    expect(result.reasons).not.toContain("reported_charge_changed");
    expect(result.reasons).not.toContain("reported_charge_not_usd");
  });
  it("C2. a stored path that moved or vanished live is reported_charge_changed", () => {
    expect(drift(crawl(), crawlLive({ path: "otherUsd", unit: "usd" })).reasons).toContain("reported_charge_changed");
    expect(drift(crawl(), crawlLive(null)).reasons).toContain("reported_charge_changed");
  });
  it("C3. a stored path whose live unit is not usd is reported_charge_not_usd (the gateway reads it as USD)", () => {
    expect(drift(crawl(), crawlLive({ path: "costUsd", unit: "credit" })).reasons).toContain("reported_charge_not_usd");
  });
  it("C4. a stored path with no live unit stated is unobserved, never proven", () => {
    const result = drift(crawl(), crawlLive({ path: "costUsd" }));
    expect(result.unobserved).toContain("reported_charge_unit");
    expect(result.reasons).not.toContain("reported_charge_not_usd");
  });
  it("C5. an explicit stored null beside a live path is still reported_charge_changed", () => {
    const endpoint = clone("akta.companies.reviews");
    (endpoint.cost as unknown as Record<string, unknown>).reported_charge = null;
    expect(drift(endpoint, AKTA_LIVE).reasons).toContain("reported_charge_changed");
  });
  it("C6. a stored list path that differs from the live settle path is still settle_count_changed", () => {
    const endpoint = clone("spyfu.google.domain.overview");
    endpoint.list_path = "other.rows";
    expect(drift(endpoint, withCost(AKTA_LIVE, { settle: { count: { path: "results" } }, reported_charge: null })).reasons).toContain("settle_count_changed");
  });
});

describe("every stored reported-charge path is USD, and the runtime is untouched", () => {
  const stored = (corrections.corrections as Array<{ id: string; now?: { basis?: { reported_charge?: { path?: string } } } }>).filter((c) => c.now?.basis?.reported_charge);
  it("P1. tripwire: exactly one stored path, anyapi.web.crawl costUsd (USD per TREG's live unit); a new one needs its own USD proof", () => {
    expect(stored.map((c) => [c.id, c.now?.basis?.reported_charge?.path])).toEqual([["anyapi.web.crawl", "costUsd"]]);
  });
  it("P2. the reader still reads USD at the stored path and nowhere else", () => {
    expect(declaredBodyChargeMicro("anyapi.web.crawl", { costUsd: 0.01 }, null)).toBe(10_000);
    expect(declaredBodyChargeMicro("akta.companies.reviews", { credits_consumed: 1 }, null)).toBeNull();
    expect(declaredBodyChargeMicro("fiber-ai.people.search", { chargeInfo: { creditsCharged: 1 } }, 1)).toBeNull();
  });
  it("P3. no billing-path file imports the detector", () => {
    for (const file of ["src/lib/treg/reportedCharge.ts", "src/functions/shared/tregClient.ts", "src/lib/modelPlanner/pricing.ts", "src/lib/treg/billRows.ts"]) {
      expect(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).not.toMatch(/costDrift/);
    }
  });
});
