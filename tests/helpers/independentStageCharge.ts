/**
 * DT-20261203-blended-settle (D-0429): an INDEPENDENT re-computation of the per-stage charge for the test pins. It does not call stageWeightsOf, planStageWeights, stagePriceInputs or
 * weightedSettlementCharge; it reads the stored plan's raw stage fields and the stored price's model cost and follows the written rule (docs/diger-team/DT-20261203-blended-settle.md):
 *   cost per row of a stage = max(measured, pages x page cost / people per parent) [depth] + every contact step of the stage + the names step (a delivered child stage of managers)
 *   w_k = round(1e9 x (cost_k / yield_k + S / D)), S = non-delivered stages' rows / yield x cost + model cost, D = delivered rows
 *   charge = min(ceil(unit x D x sum(n_k w_k) / sum(rows_k w_k)), ceil(billed x unit), hold)
 */
const NAMES_STEP_USD = 0.00007; // the names step's price per person (constants.ts NAMES_STEP_USD_PER_PERSON), restated here on purpose

type Stage = { key: string; planned_rows: number; deliver: boolean; measured_cost_per_row_usd: number; yield_share?: number; parent_key: string | null;
  pages_per_parent?: number; page_cost_usd?: number; per_parent_rows?: number; role_preference?: { role?: string } };
type Plan = { stages: Stage[]; contact_steps?: Array<{ stage_key: string; per_person_usd: number }>; price: { modelCostUsd?: number } };

export function independentStageCharge(plan: Plan, unitPricePoints: number, reservedPoints: number, billable: Record<string, number>): number {
  const costOf = (s: Stage) => {
    const pages = Math.floor(Number(s.pages_per_parent ?? 1));
    const depth = pages > 1 && Number(s.page_cost_usd) > 0 && Number(s.per_parent_rows) > 0 ? Math.max(s.measured_cost_per_row_usd, (pages * Number(s.page_cost_usd)) / Number(s.per_parent_rows)) : s.measured_cost_per_row_usd;
    const steps = (plan.contact_steps ?? []).filter((c) => c.stage_key === s.key).reduce((n, c) => n + Math.max(0, c.per_person_usd), 0);
    const names = s.deliver && s.parent_key !== null && s.role_preference?.role === "manager" ? NAMES_STEP_USD : 0;
    return depth + steps + names;
  };
  const y = (s: Stage) => (s.yield_share !== undefined && s.yield_share !== null && s.yield_share > 0 ? Math.min(1, s.yield_share) : 1);
  const delivered = plan.stages.filter((s) => s.deliver);
  const D = delivered.reduce((n, s) => n + Math.floor(s.planned_rows), 0);
  const S = plan.stages.filter((s) => !s.deliver).reduce((n, s) => n + s.planned_rows / y(s) * costOf(s), 0) + Number(plan.price.modelCostUsd ?? 0);
  let num = BigInt(0), den = BigInt(0), billed = 0;
  for (const s of delivered) {
    const w = BigInt(Math.round(1e9 * (costOf(s) / y(s) + S / D)));
    const n = billable[s.key] ?? 0;
    billed += n;
    num += BigInt(n) * w;
    den += BigInt(Math.floor(s.planned_rows)) * w;
  }
  const unit = BigInt(Math.round(unitPricePoints * 1e6));
  const byStage = (unit * BigInt(D) * num + BigInt(1e6) * den - BigInt(1)) / (BigInt(1e6) * den);
  const oneUnit = (unit * BigInt(billed) + BigInt(999_999)) / BigInt(1e6);
  return Number([byStage, oneUnit, BigInt(reservedPoints)].reduce((a, b) => (b < a ? b : a)));
}
