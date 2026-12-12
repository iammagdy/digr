import { filterLineAr, isEnabled, type FilterKind, type StageFilter } from "./filters";
import type { StageConstraint } from "./stageConstraints";

/**
 * D-0506 P0-3 (HoCR G2 r1 item 3): THE ONE STRUCTURED LAYOUT OF A MODEL-FIRST CARD'S ENFORCED CONDITIONS. A condition line with no stage name (a shared line, «دون الردود.») is
 * a promise about EVERY delivered stage, so it is allowed for a kind only when every delivered stage has that kind as an enabled FULL constraint (not waived) with the SAME canonical
 * value, backed by an enabled full filter of that value. Any delivered stage that lacks it, waived it, has it partial, or has another value forces a stage-scoped line for each
 * stage that does enforce it, with the bound value (language, dates, place). The renderer (plan.ts `assumptionLinesOf`, the seal's scoped notes) and the validator (cardParity
 * `cardParityIssues`) read this one layout. A plan without `compiled.llm` and `compiled.constraints` has no layout (null): its card is built exactly as before. Pure: no I/O.
 */
export const CONSTRAINED_KINDS: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "language", "period", "place"];

interface LayoutStage { key: string; deliver: boolean; filters?: ReadonlyArray<StageFilter> }
interface LayoutPlan { stages: ReadonlyArray<LayoutStage>; compiled?: { llm?: unknown; constraints?: Record<string, ReadonlyArray<StageConstraint>> } | null }

export interface ConditionEntry { stageKey: string; kind: FilterKind; filter: StageFilter }
export interface ConditionLayout {
  /** Kinds whose ONE unscoped line is true of every delivered stage (one filter of the shared value). */
  shared: ConditionEntry[];
  /** Kinds enforced on some stages only, or with different values: one stage-scoped line per enforcing stage. */
  scoped: ConditionEntry[];
}

export function canonicalFilterValue(f: StageFilter): string {
  switch (f.kind) {
    case "language": return JSON.stringify(f.lang ?? null);
    case "period": return JSON.stringify(f.days !== undefined ? { days: f.days } : { from: f.from ?? "", to: f.to ?? "" });
    case "place": return JSON.stringify([...(f.values ?? [])].sort());
    case "exclude_replies":
    case "exclude_reposts": return "true";
    default: return "null";
  }
}

export function canonicalConstraintValue(c: StageConstraint): string {
  if (c.kind === "place" && Array.isArray(c.value)) return JSON.stringify([...c.value].sort());
  if (c.kind === "exclude_replies" || c.kind === "exclude_reposts") return "true";
  return JSON.stringify(c.value);
}

/** The enabled FULL filter that backs a full, not-waived constraint of `kind` on this stage (same canonical value); null when the stage does not enforce the kind in full. */
function fullEntryOf(plan: LayoutPlan, stage: LayoutStage, kind: FilterKind): ConditionEntry | null {
  const c = (plan.compiled?.constraints?.[stage.key] ?? []).find((x) => x.kind === kind && x.level === "full" && !x.waived);
  if (!c) return null;
  const value = canonicalConstraintValue(c);
  const f = (stage.filters ?? []).find((x) => x.kind === kind && isEnabled(x) && x.level !== "partial" && canonicalFilterValue(x) === value);
  return f ? { stageKey: stage.key, kind, filter: f } : null;
}

export function conditionLayoutOf(plan: LayoutPlan): ConditionLayout | null {
  if (!plan.compiled?.llm || !plan.compiled.constraints) return null;
  const delivered = plan.stages.filter((s) => s.deliver);
  const shared: ConditionEntry[] = [];
  const scoped: ConditionEntry[] = [];
  for (const kind of CONSTRAINED_KINDS) {
    const entries = delivered.map((s) => fullEntryOf(plan, s, kind));
    const present = entries.filter((e): e is ConditionEntry => e !== null);
    if (present.length === 0) continue;
    const oneValue = new Set(present.map((e) => canonicalFilterValue(e.filter))).size === 1;
    if (present.length === delivered.length && oneValue) shared.push(present[0]);
    else scoped.push(...present);
  }
  return { shared, scoped };
}

/** The constrained kinds that may NOT be stated by an unscoped line on this card (every constrained kind except the shared ones); empty for a plan with no layout. */
export function unsharedKindsOf(plan: LayoutPlan): Set<FilterKind> {
  const layout = conditionLayoutOf(plan);
  if (!layout) return new Set();
  const shared = new Set(layout.shared.map((e) => e.kind));
  return new Set(CONSTRAINED_KINDS.filter((k) => !shared.has(k)));
}

/** True when every delivered stage has a not-waived constraint of `kind` with the same level and the same value: one unscoped gap line then describes them all. */
export function uniformKind(plan: LayoutPlan, kind: FilterKind): boolean {
  const delivered = plan.stages.filter((s) => s.deliver);
  if (delivered.length === 0) return true;
  const sigs = delivered.map((s) => {
    const c = (plan.compiled?.constraints?.[s.key] ?? []).find((x) => x.kind === kind && !x.waived);
    return c ? `${c.level}|${canonicalConstraintValue(c)}` : "absent";
  });
  return !sigs.includes("absent") && new Set(sigs).size === 1;
}

/** The bound value the scoped line names: the language, the dates, the places (the reply and repost exclusions have no value beyond their noun). */
export function conditionWithValueAr(noun: string, f: StageFilter): string {
  switch (f.kind) {
    case "language": return `${noun} ${f.lang === "en" ? "الإنجليزية" : "العربية"}`;
    case "period": return `${noun} ${filterLineAr(f).replace(/[.\s]+$/u, "")}`;
    case "place": return `${noun}: ${(f.values ?? []).join("، ")}`;
    default: return noun;
  }
}
