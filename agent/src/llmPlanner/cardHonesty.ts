import type { UnderstoodStep } from "./planner";

/**
 * DT-20261209-card-honesty: two things the plan card tells the customer BEFORE approval must be true.
 *  (a) a step the plan cannot run is never dropped silently: when `bindLookups` leaves a delivered step out (its parent is a resolved lookup whose row cannot bind it), the card says so with the
 *      same «not added» line every other unserved step has (`plan.unserved_steps` → `unservedStepLineAr`);
 *  (b) the «the source does not filter by …» note names only conditions the STEP itself carries: the model's `conditions_not_carried` is its own claim and was never limited to the step's conditions.
 * Both read the structure of the step and of the built plan only: no word, no platform, no tool name.
 */

/** The reason a child step is not added when the step before it could not be read (the words the planner always used for it, now one constant). */
export const STEP_UNREAD_REASON_AR = "لم نتمكن من قراءة الخطوة التي تسبقها، فلن تُضاف هذه الخطوة ولن تُحسب في السعر.";

type ConditionStep = Pick<UnderstoodStep, "source" | "topic" | "period" | "language" | "country" | "order">;

/** The conditions (of the closed list the model's `conditions_not_carried` uses) that the step really carries. */
export function stepConditionsOf(s: ConditionStep): ReadonlySet<string> {
  const out = new Set<string>();
  if (s.source && String(s.source.value ?? "").trim() !== "") out.add("source");
  if (s.topic && String(s.topic).trim() !== "") out.add("topic");
  if (s.period) out.add("period");
  if (s.language) out.add("language");
  if (s.country && String(s.country).trim() !== "") out.add("country");
  if (s.order) out.add("order");
  return out;
}

/** The tool's not-carried conditions that the step asked for, in the model's order; a condition the step does not carry is not the customer's. */
export function askedNotCarried(notCarried: ReadonlyArray<string>, step: ConditionStep): string[] {
  const asked = stepConditionsOf(step);
  return notCarried.filter((c) => asked.has(c));
}

interface BuiltLike { step: { key: string; title_ar: string; deliver?: boolean }; lookup?: true }

/** The delivered steps that were built but are no stage of the plan (and are not the lookup that is folded on purpose), each as the card's own «not added» entry; a step that already has one is not told twice. */
export function droppedStepsOf(original: ReadonlyArray<BuiltLike>, bound: ReadonlyArray<{ step: { key: string } }>, already: ReadonlyArray<{ key?: string }>): Array<{ key: string; what_ar: string; reason_ar: string }> {
  const kept = new Set(bound.map((b) => b.step.key));
  const told = new Set(already.map((u) => u.key).filter((k): k is string => typeof k === "string"));
  return original
    .filter((b) => !b.lookup && b.step.deliver === true && !kept.has(b.step.key) && !told.has(b.step.key))
    .map((b) => ({ key: b.step.key, what_ar: b.step.title_ar, reason_ar: STEP_UNREAD_REASON_AR }));
}
