import { AGENT_JOB_POINTS_CAP } from "./constants";
import { stagePriceInputs, type PricedPlan } from "./plan";
import { stageWeightsOf, type StageWeight } from "./price";
import { estimatedGroupKeys } from "./stageUnits";

/**
 * SETTLEMENT BY STAGE WEIGHTS (DT-20261203-blended-settle, D-0429). A card with two or more delivered stages is sold at ONE blended unit (price.ts). When one stage delivers less than the others, the blended
 * unit makes the customer pay that stage's cost share on the other stages' rows. The weights (price.ts `stageWeightsOf`) are sealed in the accepted quote at approval; the worker states the billable rows of
 * each stage (`stage_billable`); the database charges
 *
 *   min( ceil(unit x D x sum(n_k x w_k) / sum(rows_k x w_k)),  ceil(billed x unit),  the hold,  the cap )      D = sum(rows_k), the rows sold
 *
 * so the charge is never above the one-unit charge, the hold or the cap, equals it exactly on a full delivery (and whenever every stage delivers the same share), and a stage that delivered nothing costs
 * nothing. The database function (settle_job_by_weights_atomic, 20261204010000) does the same integer arithmetic; the tests run both on the same scenarios.
 * Not used (the card settles on the one unit exactly as before): one delivered stage, an estimated people group (its own two-unit path, stageUnits.ts), a card priced before the one rule.
 */
export type StageWeights = Record<string, StageWeight>;

export function planStageWeights(plan: Pick<PricedPlan, "stages" | "contact_steps"> & { price?: Pick<PricedPlan["price"], "rule"> | null }): StageWeights | null {
  if (!plan?.stages?.length || plan.price?.rule !== 2) return null;
  if (estimatedGroupKeys(plan.stages).size > 0) return null;
  return stageWeightsOf(stagePriceInputs(plan.stages, plan.contact_steps), plan.stages.map((stage) => stage.key));
}

/**
 * The billable rows of each weighted stage: the stage's rows in the file less its rows not billed (people without the asked contact). Every weighted stage is listed (0 when it delivered nothing).
 * null when a counted stage is not a weighted one, or the sum is not the billed rows (the caller refuses the delivery: it never guesses a split).
 */
export function stageBillableOf(weights: StageWeights, counts: Readonly<Record<string, number>>, unbilledByStage: Readonly<Record<string, number>>, billedUnits: number): Record<string, number> | null {
  const keys = Object.keys(weights);
  if (Object.keys(counts).some((key) => !Object.hasOwn(weights, key))) return null;
  const out: Record<string, number> = {};
  for (const key of keys) {
    const n = Math.max(0, Math.floor(counts[key] ?? 0)) - Math.max(0, Math.floor(unbilledByStage[key] ?? 0));
    if (!Number.isSafeInteger(n) || n < 0) return null;
    out[key] = n;
  }
  return Object.values(out).reduce((sum, n) => sum + n, 0) === billedUnits ? out : null;
}

const UNIT_MICRO = BigInt(1_000_000);
const min = (...values: bigint[]): bigint => values.reduce((a, b) => (b < a ? b : a));

/** The two terms before the hold and the cap: by weight, ceil(unit x D x sum(n x w) / sum(rows x w)), and the one unit, ceil(billed x unit), in whole points (exact integer arithmetic). */
function weightedTerms(unitPricePoints: number, weights: StageWeights, billable: Readonly<Record<string, number>>): { byStage: bigint; blended: bigint } {
  const unit = BigInt(Math.round(unitPricePoints * 1_000_000));
  let billed = BigInt(0), sold = BigInt(0), num = BigInt(0), den = BigInt(0);
  for (const [key, { w, rows }] of Object.entries(weights)) {
    const n = BigInt(Math.max(0, Math.floor(billable[key] ?? 0)));
    billed += n; sold += BigInt(rows); num += n * BigInt(w); den += BigInt(rows) * BigInt(w);
  }
  if (billed === BigInt(0) || den === BigInt(0)) return { byStage: BigInt(0), blended: BigInt(0) };
  const ceilDiv = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;
  return { byStage: ceilDiv(unit * sold * num, UNIT_MICRO * den), blended: ceilDiv(unit * billed, UNIT_MICRO) };
}

/**
 * Does the weighted charge LOWER this delivery's charge? Only then is the split stated and the weighted settlement used; otherwise (a full delivery, every stage the same share, or the cheaper stage short)
 * the delivery is settled exactly as before, byte for byte: the same manifest, the same functions, the same ledger.
 */
export function weightedChargeIsLower(unitPricePoints: number, weights: StageWeights, billable: Readonly<Record<string, number>>): boolean {
  if (!(unitPricePoints > 0)) return false;
  const { byStage, blended } = weightedTerms(unitPricePoints, weights, billable);
  return byStage < blended;
}

/** What the database charges for a weighted delivery (the same integer arithmetic as settle_job_by_weights_atomic); nothing when nothing billable was delivered. */
export function weightedSettlementCharge(input: { unitPricePoints: number; weights: StageWeights; billable: Readonly<Record<string, number>>; reservedPoints: number; capPoints?: number }): number {
  const { byStage, blended } = weightedTerms(input.unitPricePoints, input.weights, input.billable);
  return Number(min(byStage, blended, BigInt(Math.max(0, Math.floor(input.reservedPoints))), BigInt(Math.max(0, Math.floor(input.capPoints ?? AGENT_JOB_POINTS_CAP)))));
}
