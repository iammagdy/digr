import { AGENT_MAX_DELIVERED_ROWS } from "../agentMission/constants";
import type { ItemNoun } from "../agentMission/itemNoun";
import { priceMissionByCode, type StagePriceInput } from "../agentMission/price";
import { pointsPerCostUsd, type MissionPricingSettings } from "../missionPricing";
import { egpToPoints, pointsToEgp } from "../topupAmount";

export interface CalculatorStageSpec {
  costPerRowUsd: number;
  listedUnitPoints?: number;
}

export interface CalculatorExampleRow {
  id: string;
  labelAr: string;
  scopeAr: string;
  noun: ItemNoun;
  stage: CalculatorStageSpec;
  rowsAtCapture: number;
}

export interface CalculatorContext {
  settings: MissionPricingSettings;
  capPoints: number;
  ceilingRows: number;
  cv: number;
  minTopupPoints: number;
  presets: ReadonlyArray<number>;
}

export interface CalculatorPriceResult {
  maxChargePoints: number;
  reservePoints: number;
  overCap: boolean;
  aboveCeiling: boolean;
  largestAllowed: number;
}

export interface CalculatorPackageFit {
  points: number;
  egp: number;
  times: number;
}

export function pointsOf(egp: number, cv: number): number {
  if (!Number.isFinite(egp) || egp <= 0 || !Number.isFinite(cv) || cv <= 0) return 0;
  return egpToPoints(egp, cv);
}

export function egpOf(points: number, cv: number): number {
  if (!Number.isFinite(points) || points <= 0 || !Number.isFinite(cv) || cv <= 0) return 0;
  return pointsToEgp(points, cv);
}

export function stageOf(row: CalculatorExampleRow, n: number, ctx: Pick<CalculatorContext, "settings">): StagePriceInput[] {
  const rows = Math.max(1, Math.floor(n));
  if (typeof row.stage.listedUnitPoints === "number" && Number.isFinite(row.stage.listedUnitPoints) && row.stage.listedUnitPoints > 0) {
    return [{
      rows,
      deliver: true,
      costPerRowUsd: row.stage.listedUnitPoints / pointsPerCostUsd(ctx.settings),
      listedRate: { unitPoints: row.stage.listedUnitPoints, nounAr: row.noun.singular },
    }];
  }
  return [{ rows, deliver: true, costPerRowUsd: row.stage.costPerRowUsd }];
}

export function holdOf(row: CalculatorExampleRow, n: number, ctx: Pick<CalculatorContext, "settings" | "capPoints" | "ceilingRows">): number {
  const rows = Math.floor(n);
  if (!Number.isFinite(rows) || rows <= 0) return 0;
  const p = priceMissionByCode(stageOf(row, rows, ctx), { settings: ctx.settings, capPoints: ctx.capPoints });
  return p.overCap ? Number.POSITIVE_INFINITY : p.reservePoints;
}

export function largestFitting(row: CalculatorExampleRow, points: number, ctx: Pick<CalculatorContext, "settings" | "capPoints" | "ceilingRows">): number {
  const p = Math.floor(points);
  const ceiling = Math.min(AGENT_MAX_DELIVERED_ROWS, Math.max(1, Math.floor(ctx.ceilingRows)));
  if (!Number.isFinite(p) || p <= 0) return 0;
  if (holdOf(row, 1, ctx) > p) return 0;
  if (holdOf(row, ceiling, ctx) <= p) return ceiling;
  let lo = 1;
  let hi = ceiling;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (holdOf(row, mid, ctx) <= p) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function maxAllowed(row: CalculatorExampleRow, ctx: Pick<CalculatorContext, "settings" | "capPoints" | "ceilingRows">): number {
  return largestFitting(row, ctx.capPoints, ctx);
}

export function priceFor(row: CalculatorExampleRow, n: number, ctx: Pick<CalculatorContext, "settings" | "capPoints" | "ceilingRows">): CalculatorPriceResult {
  const rows = Math.floor(n);
  const ceiling = Math.min(AGENT_MAX_DELIVERED_ROWS, Math.max(1, Math.floor(ctx.ceilingRows)));
  const allowed = maxAllowed(row, ctx);
  if (!Number.isFinite(rows) || rows <= 0) {
    return { maxChargePoints: 0, reservePoints: 0, overCap: false, aboveCeiling: false, largestAllowed: allowed };
  }
  const priced = priceMissionByCode(stageOf(row, rows, ctx), { settings: ctx.settings, capPoints: ctx.capPoints });
  return {
    maxChargePoints: priced.maxChargePoints,
    reservePoints: priced.reservePoints,
    overCap: priced.overCap,
    aboveCeiling: rows > ceiling,
    largestAllowed: allowed,
  };
}

/** D4 (P0-2 guard): null when min <= 0, non-finite, or min > cap; never NaN or Infinity. */
export function minRequests(points: number, minChargePoints: number, capPoints: number): number | null {
  if (!Number.isFinite(minChargePoints) || minChargePoints <= 0 || !Number.isFinite(capPoints) || minChargePoints > capPoints) {
    return null;
  }
  if (!Number.isFinite(points) || points < 0) return null;
  return Math.floor(points / minChargePoints);
}

export function packageFor(reservePoints: number, presets: ReadonlyArray<number>, cv: number): CalculatorPackageFit | null {
  if (!Number.isFinite(reservePoints) || reservePoints <= 0 || !Number.isFinite(cv) || cv <= 0) return null;
  const sorted = [...presets].filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    const presetPoints = sorted[i];
    if (presetPoints >= reservePoints) {
      return {
        points: presetPoints,
        egp: egpOf(presetPoints, cv),
        times: Math.floor(presetPoints / reservePoints),
      };
    }
  }
  return null;
}
