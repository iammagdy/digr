import { executionBudgetUsd, priceMissionByCode, type MissionPriceResult } from "./agentMission/price";
import { AGENT_MAX_DELIVERED_ROWS } from "./agentMission/constants";
import type { MissionPricingSettings } from "./missionPricing";

/**
 * DT-20261212-r6-followup F-A1 (D-0539): THE FUNDED COMPANY ROUTE'S MONEY CHECK, and the largest count it lets through.
 * Pure: no sends, no store, no new prices. The price is the route's own (priceMissionByCode over the route's maxTotalMicros for that count).
 */

/** The route's price for `rows` delivered rows whose schedule may cost `maxTotalMicros` (the same input as agent/src/llmPlanner/planner.ts `priceOf`). */
export function fundedPriceOf(rows: number, maxTotalMicros: number, settings: MissionPricingSettings, capPoints: number): MissionPriceResult {
  return priceMissionByCode([{ rows, deliver: true, costPerRowUsd: maxTotalMicros / 1_000_000 / rows }], { settings, capPoints });
}

/**
 * The 4 conditions of the funded route (planner.ts `funded`), exactly: a positive whole balance, not over the cap, the reserve within min(cap, balance),
 * and the reserve's execution budget covers the whole schedule.
 */
export function fundedFits(price: MissionPriceResult, points: number | null | undefined, capPoints: number, maxTotalMicros: number): boolean {
  return typeof points === "number" && Number.isSafeInteger(points) && points > 0 && !price.overCap
    && price.reservePoints <= Math.min(capPoints, points)
    && executionBudgetUsd(price.reservePoints) >= maxTotalMicros / 1_000_000;
}

export interface FundedFitInput {
  /** The largest count to try (the asked count minus one when the asked count did not fit). Counts 1..maxRows are tried. */
  maxRows: number;
  capPoints: number;
  balance: number | null | undefined;
  settings: MissionPricingSettings;
  /** The route's maxTotalMicros for this count (its page size, pages and per-call cost), or null when the route has no valid schedule for it. */
  scheduleMicros: (rows: number) => number | null;
}

export interface FundedFit {
  rows: number;
  maxTotalMicros: number;
  price: MissionPriceResult;
}

/**
 * The LARGEST count in 1..maxRows that passes `fundedFits`, or null (no positive balance, or not even one row fits).
 * Every count is checked from the top down, so the answer is exact even where the price is not monotone in the count (page rounding).
 */
export function largestFundedRows(input: FundedFitInput): FundedFit | null {
  const { capPoints, balance, settings } = input;
  if (typeof balance !== "number" || !Number.isSafeInteger(balance) || balance <= 0) return null;
  if (!Number.isSafeInteger(input.maxRows) || input.maxRows < 1) return null;
  for (let rows = Math.min(input.maxRows, AGENT_MAX_DELIVERED_ROWS); rows >= 1; rows -= 1) {
    const maxTotalMicros = input.scheduleMicros(rows);
    if (maxTotalMicros === null || !Number.isSafeInteger(maxTotalMicros) || maxTotalMicros < 0) continue;
    const price = fundedPriceOf(rows, maxTotalMicros, settings, capPoints);
    if (fundedFits(price, balance, capPoints, maxTotalMicros)) return { rows, maxTotalMicros, price };
  }
  return null;
}
