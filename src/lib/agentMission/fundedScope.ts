import { createHash } from "node:crypto";
import type { PricedPlan } from "./plan";

/** Where the schedule of a paid company card is stored: one object per digest of the card. Written by planning (worker) and by the server's own edit (site); read by the worker before it sends anything. */
export const FUNDED_PLAN_PATH = "state/funded-plan";
/** The worker's refusal of a paid card whose stored schedule does not match it. */
export const FUNDED_SCOPE_REFUSED = "admin: funded_scope_unavailable";

const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v !== null && typeof v === "object"
  ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, canon((v as Record<string, unknown>)[k])]))
  : v);

export function fundedPlanScope(plan: PricedPlan, userId: string): string {
  const scope = { userId, stages: plan.stages.map(({ key, endpoint_id, planned_rows, parent_key, deliver, columns, filters, engine, max_pages }) =>
    ({ key, endpoint_id, planned_rows, parent_key, deliver, columns, filters, engine, max_pages })),
    unit: plan.price.unitPricePoints, reserve: plan.price.reservePoints };
  return createHash("sha256").update(JSON.stringify(canon(scope))).digest("hex").slice(0, 32);
}
