import type { PricedPlan } from "../../../src/lib/agentMission/plan";
import { isEnabled } from "../../../src/lib/agentMission/filters";
import { MARK_FILTER_KINDS, savedMarkExclusion } from "../../../src/lib/agentMission/rawMarks";
import type { SavedRowFence } from "./itemStore";

/**
 * THE FENCE OF A PLAN'S SAVED ROWS (D-0485 item 4, amendment 1). For each TOP-LEVEL stage of the plan that has an enabled reply, repost, language or period condition, a saved row whose own marks say the condition excludes it is read as excluded
 * (itemStore.ts SavedRowFence). A plan with no such condition, a child stage and a row with no marks have no fence: the log is read exactly as it was saved. Pure: no I/O.
 */
export function markFenceOf(plan: Pick<PricedPlan, "stages"> | null | undefined): SavedRowFence | undefined {
  const byStage = new Map<string, NonNullable<PricedPlan["stages"][number]["filters"]>>();
  for (const s of plan?.stages ?? []) {
    if (s.parent_key !== null) continue;
    const on = (s.filters ?? []).filter((f) => isEnabled(f) && MARK_FILTER_KINDS.includes(f.kind));
    if (on.length > 0) byStage.set(s.key, on);
  }
  if (byStage.size === 0) return undefined;
  return (stageKey, row) => { const filters = byStage.get(stageKey); return filters ? savedMarkExclusion(filters, row) : null; };
}
