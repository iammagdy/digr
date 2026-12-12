// DT-20261212-r6-followup F-A1 (D-0539): the funded route's money check and the largest count it lets through (pure; fakes only).
import { describe, expect, it } from "vitest";
import { executionBudgetUsd, type MissionPriceResult } from "../src/lib/agentMission/price";
import { AGENT_MAX_DELIVERED_ROWS } from "../src/lib/agentMission/constants";
import { effectiveJobPointsCap } from "../src/lib/jobPointsCap";
import { normalizeMissionPricingSettings } from "../src/lib/missionPricing";
import { fundedFits, fundedPriceOf, largestFundedRows } from "../src/lib/fundedFit";

const settings = normalizeMissionPricingSettings(undefined);
const CAP = effectiveJobPointsCap({});
// the route's schedule (planner.ts fundedCompanyRoute): page size min(max, max(min, min(10, rows))), pages ceil(rows / size), one priced call per page ($0.0009 per record)
const schedule = (rows: number): number | null => {
  const size = Math.min(100, Math.max(1, Math.min(10, rows)));
  return Math.ceil(rows / size) * Math.ceil(0.0009 * size * 1_000_000 - 1e-7);
};
const priceAt = (rows: number, cap = CAP) => fundedPriceOf(rows, schedule(rows)!, settings, cap);
const fitsAt = (rows: number, balance: number, cap = CAP) => fundedFits(priceAt(rows, cap), balance, cap, schedule(rows)!);
const fit = (maxRows: number, balance: number | null | undefined, cap = CAP) => largestFundedRows({ maxRows, capPoints: cap, balance, settings, scheduleMicros: schedule });
// the literal expression of planner.ts:1257–1260 (`funded`), kept here so a drift of the helper from the route shows
const plannerFunded = (price: MissionPriceResult, points: number | null | undefined, cap: number, maxTotalMicros: number): boolean =>
  typeof points === "number" && Number.isSafeInteger(points) && points > 0 && !price.overCap
  && price.reservePoints <= Math.min(cap, points)
  && executionBudgetUsd(price.reservePoints) >= maxTotalMicros / 1_000_000;
const bruteLargest = (maxRows: number, balance: number, cap = CAP): number | null => {
  for (let n = maxRows; n >= 1; n -= 1) if (plannerFunded(priceAt(n, cap), balance, cap, schedule(n)!)) return n;
  return null;
};

describe("F-A1 largestFundedRows", () => {
  it("balance 0 (and any non-positive or non-whole balance) → null, nothing priced", () => {
    let calls = 0;
    for (const balance of [0, -5, 1.5, null, undefined, Number.NaN]) {
      expect(largestFundedRows({ maxRows: 200, capPoints: CAP, balance, settings, scheduleMicros: (n) => { calls += 1; return schedule(n); } })).toBeNull();
    }
    expect(calls).toBe(0);
  });

  it("1 row does not fit → null (the honest refusal, no offer)", () => {
    const one = priceAt(1).reservePoints;
    expect(one).toBeGreaterThan(1);
    expect(fit(200, one - 1)).toBeNull();
    expect(fit(200, 1)).toBeNull();
  });

  it("no valid schedule for any count → null; a count without a schedule is skipped, never priced", () => {
    expect(largestFundedRows({ maxRows: 50, capPoints: CAP, balance: 100_000, settings, scheduleMicros: () => null })).toBeNull();
    const r = largestFundedRows({ maxRows: 50, capPoints: CAP, balance: 100_000, settings, scheduleMicros: (n) => n > 30 ? null : schedule(n) });
    expect(r?.rows).toBe(30);
  });

  it("live Case A shape: 200 and 500 companies @229 → the largest count whose reserve is ≤ 229, every larger count refused", () => {
    expect(fitsAt(200, 229)).toBe(false);
    for (const asked of [200, 500]) {
      const r = fit(asked - 1, 229)!;
      expect(r).not.toBeNull();
      expect(r.rows).toBe(bruteLargest(asked - 1, 229));
      expect(r.price.reservePoints).toBeLessThanOrEqual(229);
      expect(r.price.overCap).toBe(false);
      for (let n = r.rows + 1; n <= asked - 1; n += 1) expect(fitsAt(n, 229)).toBe(false);
    }
  });

  it("over cap @100000: 5000 rows over the cap → the offer is within the cap (reserve ≤ cap, not overCap), every larger count refused", () => {
    expect(fitsAt(AGENT_MAX_DELIVERED_ROWS, 100_000)).toBe(false);
    const r = fit(AGENT_MAX_DELIVERED_ROWS, 100_000)!;
    expect(r).not.toBeNull();
    expect(r.price.reservePoints).toBeLessThanOrEqual(Math.min(CAP, 100_000));
    expect(r.price.overCap).toBe(false);
    expect(r.rows).toBe(bruteLargest(AGENT_MAX_DELIVERED_ROWS, 100_000));
    for (let n = r.rows + 1; n <= AGENT_MAX_DELIVERED_ROWS; n += 1) expect(fitsAt(n, 100_000)).toBe(false);
  });

  it("boundary on the balance: reserve(N) == balance fits; balance − 1 does not fit N", () => {
    const N = 25;
    const B = priceAt(N).reservePoints;
    expect(B).toBeLessThan(CAP);
    expect(fitsAt(N, B)).toBe(true);
    expect(fit(N, B)!.rows).toBe(N);
    expect(fitsAt(N, B - 1)).toBe(false);
    const below = fit(N, B - 1)!;
    expect(below.rows).toBeLessThan(N);
    expect(below.price.reservePoints).toBeLessThanOrEqual(B - 1);
  });

  it("boundary on the cap: reserve(N) == cap (balance far above) fits; cap − 1 does not fit N", () => {
    const N = 40;
    const cap = priceAt(N, CAP).reservePoints;
    expect(fitsAt(N, 100_000, cap)).toBe(true);
    expect(fit(N, 100_000, cap)!.rows).toBe(N);
    expect(fitsAt(N, 100_000, cap - 1)).toBe(false);
    expect(fit(N, 100_000, cap - 1)!.rows).toBeLessThan(N);
  });

  it("never offers above maxRows (the asked count minus one) nor above the engine limit", () => {
    expect(fit(7, 100_000)!.rows).toBe(7);
    let highest = 0;
    largestFundedRows({ maxRows: AGENT_MAX_DELIVERED_ROWS + 500, capPoints: CAP, balance: 100_000, settings, scheduleMicros: (n) => { highest = Math.max(highest, n); return schedule(n); } });
    expect(highest).toBe(AGENT_MAX_DELIVERED_ROWS);
    expect(fit(0, 100_000)).toBeNull();
  });
});

describe("F-A1 fundedFits = the route's 4 conditions", () => {
  it("equals planner.ts `funded` over a grid of counts, balances and caps", () => {
    for (const rows of [1, 5, 9, 10, 11, 25, 99, 200, 1000, 5000]) {
      for (const balance of [0, 1, 100, 111, 229, 253, 1000, 100_000]) {
        for (const cap of [CAP, 300, 111]) {
          const price = priceAt(rows, cap);
          expect(fundedFits(price, balance, cap, schedule(rows)!)).toBe(plannerFunded(price, balance, cap, schedule(rows)!));
        }
      }
    }
  });

  it("each condition refuses on its own", () => {
    const base = priceAt(5);
    const micros = schedule(5)!;
    expect(fundedFits(base, 100_000, CAP, micros)).toBe(true);
    expect(fundedFits({ ...base, overCap: true }, 100_000, CAP, micros)).toBe(false);
    expect(fundedFits(base, base.reservePoints - 1, CAP, micros)).toBe(false);
    expect(fundedFits(base, 100_000, base.reservePoints - 1, micros)).toBe(false);
    expect(fundedFits(base, 100_000, CAP, Math.ceil(executionBudgetUsd(base.reservePoints) * 1_000_000) + 1)).toBe(false);
  });

  it("fundedPriceOf is the route's own price input (one delivered stage, cost per row = schedule / rows)", () => {
    const p = fundedPriceOf(25, schedule(25)!, settings, CAP);
    expect(p.deliveredRows).toBe(25);
    expect(p.reservePoints).toBeGreaterThanOrEqual(p.maxChargePoints);
  });
});
