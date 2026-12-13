import { PLAN_STOP_COUNT_KEY } from "../../../src/lib/agentMission/customerView";

/** The planning step (1 understood, 2 sources, 3 sample, 4 price) the card's four fixed titles are about. */
export type PlanStopStep = 1 | 2 | 3 | 4;

/** What this planning run itself did, counted in run.ts: never read back from the customer's card or the model's words. */
export interface PlanRunFacts {
  /** The planner's own failure word (`LlmPlanResult.detail` of a `cannot`). */
  detail: string;
  /** The planner wrote its price-step line ({planning_price: 1}) in THIS run. */
  priceMarked: boolean;
  /** Source reads (probes) THIS run attempted, successful or not. */
  probes: number;
}

/**
 * The planning step a terminal `cannot` stopped at, or null when it is not known for sure (the card then keeps its old generic end).
 *  - the request could not be turned into an understanding at all: step 1 (a model refusal is not a «did not understand»: null);
 *  - no step could be served: step 4 when the run reached its price step, else step 3 when it read at least one sample, else step 2 (it never got a source to read);
 *  - every other word (hand-over, the model's own «cannot», too many questions, a funded-route word, an unknown future word): null.
 */
export function planningStopOf(f: PlanRunFacts): PlanStopStep | null {
  if (f.detail.startsWith("understand_failed: ") && f.detail !== "understand_failed: refused") return 1;
  if (f.detail === "no_step_served") return f.priceMarked ? 4 : f.probes > 0 ? 3 : 2;
  return null;
}

/** The `counts` of the terminal `result` event that carries the stop step (customerView.ts reads this one key). */
export const planStopCounts = (step: PlanStopStep): Record<string, number> => ({ [PLAN_STOP_COUNT_KEY]: step });
