import { toArabicDigits } from "../arabicDigits";
import { RAW_CHILD_ENFORCED_KINDS, RAW_ROOT_ENFORCED_KINDS } from "./enforcement";
import { filterLineAr, isEnabled, type FilterKind, type StageFilter } from "./filters";
import { CONDITION_NOUN_AR, applyGapNotes, fillCopy, gapLinesAr, stageLabelOf } from "./gapLines";
import { itemNounOf } from "./itemNoun";
import { assumptionLinesOf, type PricedPlan } from "./plan";
import type { StageConstraint } from "./stageConstraints";
import type { Gap } from "./toolInput";

/**
 * DT-20261206-card-filter-parity (D-0500, PLAN v2 §C3–C4): CODE-OWNED NEUTRAL CARD AND PUBLICATION GATE BEFORE EVERY `plan_ready` WRITE.
 * Pure: no I/O.
 */
const unitStr = (s: PricedPlan["stages"][number]): string => {
  const u = (s as { unit_noun_ar?: unknown }).unit_noun_ar;
  if (typeof u === "string") return u;
  if (u && typeof u === "object" && "plural" in u && typeof (u as { plural?: unknown }).plural === "string") return (u as { plural: string }).plural;
  return itemNounOf(s.title_ar).plural;
};

const CLS_OF_KIND: Partial<Record<FilterKind, Gap["cls"]>> = {
  exclude_replies: "replies",
  exclude_reposts: "reposts",
  language: "language",
  period: "date",
  place: "country",
};

function canonicalFilterValue(f: StageFilter): unknown {
  switch (f.kind) {
    case "language":
      return f.lang ?? null;
    case "period":
      return f.days !== undefined ? { days: f.days } : { from: f.from ?? "", to: f.to ?? "" };
    case "place":
      return [...(f.values ?? [])].sort();
    case "exclude_replies":
    case "exclude_reposts":
      return true;
    default:
      return null;
  }
}

function canonicalConstraintValue(c: StageConstraint): unknown {
  if (c.kind === "place" && Array.isArray(c.value)) return [...c.value].sort();
  return c.value;
}

function constraintMatchesFilter(c: StageConstraint, f: StageFilter): boolean {
  if (c.kind !== f.kind) return false;
  return JSON.stringify(canonicalConstraintValue(c)) === JSON.stringify(canonicalFilterValue(f));
}

function differsAcrossStages(
  constraints: Record<string, StageConstraint[]> | undefined,
  stages: ReadonlyArray<PricedPlan["stages"][number]>,
  kind: FilterKind,
): boolean {
  if (!constraints) return false;
  const levels = new Set<string>();
  const deliveredKeys = new Set(stages.filter((s) => s.deliver).map((s) => s.key));
  for (const [stageKey, list] of Object.entries(constraints)) {
    if (deliveredKeys.size > 0 && !deliveredKeys.has(stageKey)) continue;
    for (const c of list) {
      if (c.kind === kind && !c.waived) levels.add(c.level);
    }
  }
  return levels.size > 1;
}

export function gapsOfConstraints(
  constraints: Record<string, StageConstraint[]> | undefined,
  stages: ReadonlyArray<PricedPlan["stages"][number]>,
): Gap[] {
  const gaps: Gap[] = [];
  const stageUnits = stages.map((s) => ({ key: s.key, unit: unitStr(s) }));
  for (const [stageKey, list] of Object.entries(constraints ?? {})) {
    const stage = stages.find((s) => s.key === stageKey);
    const isChild = stage ? stage.parent_key !== null : false;
    const unitAr = stage ? unitStr(stage) : "";
    for (const c of list) {
      if (c.level === "full" || c.waived) continue;
      const cls = CLS_OF_KIND[c.kind];
      if (!cls) continue;
      const scoped = differsAcrossStages(constraints, stages, c.kind);
      gaps.push({
        cls,
        reason: c.level === "partial" ? "not_enforced" : "no_field",
        level: c.level,
        ...(isChild ? { unit_ar: unitAr } : {}),
        ...(scoped ? { stage_ar: stageLabelOf(stageKey, stageUnits) } : {}),
      });
    }
  }
  return gaps;
}

function scopedEnforcedLinesOf(
  constraints: Record<string, StageConstraint[]> | undefined,
  stages: ReadonlyArray<PricedPlan["stages"][number]>,
): string[] {
  if (!constraints) return [];
  const stageUnits = stages.map((s) => ({ key: s.key, unit: unitStr(s) }));
  const lines: string[] = [];
  for (const s of stages) {
    if (!s.deliver) continue;
    for (const c of constraints[s.key] ?? []) {
      if (c.level !== "full" || c.waived) continue;
      if (!differsAcrossStages(constraints, stages, c.kind)) continue;
      const cls = CLS_OF_KIND[c.kind];
      if (!cls) continue;
      lines.push(fillCopy("ENFORCED_SCOPED", { stage: stageLabelOf(s.key, stageUnits), condition: CONDITION_NOUN_AR[cls] ?? CONDITION_NOUN_AR.other }));
    }
  }
  return lines;
}

/** PLAN §C3 + HoCR fix 2 (D-0502): neutral headline (no unchecked model topic prose) + neutral delivered stage titles from Designer COPY. */
export function neutralModelFirstCard(plan: PricedPlan, platformAr?: string): PricedPlan {
  if (!plan.compiled?.llm) return plan;
  const delivered = plan.stages.filter((s) => s.deliver);
  const totalCount = delivered.reduce((n, s) => n + (Number(s.planned_rows) || 0), 0);
  const first = delivered[0];
  const unit = first ? unitStr(first) : "";
  const platform = platformAr ?? plan.compiled.platform_ar ?? "";
  const summary_ar = fillCopy("HEADLINE_NEUTRAL_NO_TOPIC", { count: toArabicDigits(totalCount), unit, platform });

  const stages = plan.stages.map((s) => {
    if (!s.deliver) return s;
    const stageUnit = unitStr(s);
    return {
      ...s,
      card_title_ar: fillCopy("STAGE_TITLE_NEUTRAL", { count: toArabicDigits(Number(s.planned_rows) || 0), unit: stageUnit, platform }),
    };
  });

  return { ...plan, summary_ar, stages };
}

/** PLAN §C4 (a)–(f); only (b) and (e) without `compiled.llm`. */
export function cardParityIssues(plan: PricedPlan): string[] {
  const issues: string[] = [];
  const hasLlm = Boolean(plan.compiled?.llm);
  const constraints = plan.compiled?.constraints;

  // (a) every declared constraint in compiled.llm.steps has a compiled.constraints entry for its stage
  if (hasLlm && plan.compiled?.llm) {
    for (const st of plan.compiled.llm.steps) {
      const list = constraints?.[st.key] ?? [];
      if (st.exclude?.includes("replies") && !list.some((c) => c.kind === "exclude_replies")) issues.push(`missing_constraint:${st.key}:exclude_replies`);
      if (st.exclude?.includes("reposts") && !list.some((c) => c.kind === "exclude_reposts")) issues.push(`missing_constraint:${st.key}:exclude_reposts`);
      if (st.language && !list.some((c) => c.kind === "language")) issues.push(`missing_constraint:${st.key}:language`);
      if (st.period && !list.some((c) => c.kind === "period")) issues.push(`missing_constraint:${st.key}:period`);
      if (st.country && !list.some((c) => c.kind === "place")) issues.push(`missing_constraint:${st.key}:place`);
    }
  }

  // (b) every full/partial constraint has a matching enabled filter of the same kind and value on the same stage, allowed in that stage's mode
  if (constraints) {
    for (const [stageKey, list] of Object.entries(constraints)) {
      const stage = plan.stages.find((s) => s.key === stageKey);
      for (const c of list) {
        if ((c.level !== "full" && c.level !== "partial") || c.waived) continue;
        if (!stage) {
          issues.push(`missing_stage:${stageKey}:${c.kind}`);
          continue;
        }
        const allowedKinds = stage.parent_key !== null ? RAW_CHILD_ENFORCED_KINDS : RAW_ROOT_ENFORCED_KINDS;
        if (!allowedKinds.includes(c.kind)) {
          issues.push(`disallowed_kind:${stageKey}:${c.kind}`);
          continue;
        }
        const match = (stage.filters ?? []).some((f) => isEnabled(f) && constraintMatchesFilter(c, f));
        if (!match) issues.push(`missing_or_mismatched_filter:${stageKey}:${c.kind}`);
      }
    }
  }

  // (c) HoCR fix 3: validate condition lines by stage key, kind, and canonical value (no cross-stage string-equality check)
  if (hasLlm) {
    const shownLines = assumptionLinesOf(plan);
    const allStageFilters = plan.stages.flatMap((s) => (s.filters ?? []).map((f) => ({ stageKey: s.key, filter: f, line: filterLineAr(f) })));
    for (const line of shownLines) {
      const matching = allStageFilters.filter((x) => x.line === line);
      if (matching.length > 0) {
        const kind = matching[0].filter.kind;
        const mixed = differsAcrossStages(constraints, plan.stages, kind);
        const backed = !mixed && matching.some((x) => (constraints?.[x.stageKey] ?? []).some((c) => c.level === "full" && !c.waived && constraintMatchesFilter(c, x.filter)));
        if (!backed) issues.push(`unbacked_condition_line:${matching[0].stageKey}:${kind}`);
      }
    }
    const notes = new Set(plan.notes_ar ?? []);
    for (const line of scopedEnforcedLinesOf(constraints, plan.stages)) {
      if (!notes.has(line)) issues.push("missing_scoped_enforced_line");
    }
  }

  // (d) every partial/none constraint has its gap line on the card
  if (hasLlm && constraints) {
    const notes = new Set(plan.notes_ar ?? []);
    for (const g of gapsOfConstraints(constraints, plan.stages)) {
      const firstLine = gapLinesAr([g])[0];
      if (firstLine && !notes.has(firstLine)) issues.push(`missing_gap_line:${g.cls}`);
    }
  }

  // (e) compiled.conditions.<k> === true requires a full constraint of kind k on some delivered stage
  if (plan.compiled?.conditions && constraints) {
    const deliveredKeys = new Set(plan.stages.filter((s) => s.deliver).map((s) => s.key));
    const hasFull = (kind: FilterKind) => [...deliveredKeys].some((k) => (constraints[k] ?? []).some((c) => c.kind === kind && c.level === "full" && !c.waived));
    const cond = plan.compiled.conditions;
    if (cond.period && !hasFull("period")) issues.push("unbacked_condition_flag:period");
    if (cond.language && !hasFull("language")) issues.push("unbacked_condition_flag:language");
    if (cond.country && !hasFull("place")) issues.push("unbacked_condition_flag:country");
    if (cond.replies && !hasFull("exclude_replies")) issues.push("unbacked_condition_flag:replies");
    if (cond.reposts && !hasFull("exclude_reposts")) issues.push("unbacked_condition_flag:reposts");
  }

  // (f) model-first headline and delivered stage titles match neutral C3 code text
  if (hasLlm) {
    const expected = neutralModelFirstCard(plan);
    if (plan.summary_ar !== expected.summary_ar) issues.push("non_neutral_headline");
    for (let i = 0; i < plan.stages.length; i += 1) {
      if (plan.stages[i]?.deliver && (plan.stages[i].card_title_ar ?? plan.stages[i].title_ar) !== expected.stages[i]?.card_title_ar) {
        issues.push(`non_neutral_title:${plan.stages[i].key}`);
      }
    }
  }

  // (g) HoCR fix 2: model-written assumptions must never remain on the public card
  if (hasLlm && plan.model_assumptions_ar && plan.model_assumptions_ar.length > 0) {
    issues.push("unstripped_model_assumptions");
  }

  return issues;
}

export function sealCardParity(planIn: PricedPlan): { plan: PricedPlan; issues: string[]; fixed: number } {
  if (!planIn.compiled?.llm) {
    return { plan: planIn, issues: cardParityIssues(planIn), fixed: 0 };
  }

  let fixed = 0;
  let plan = neutralModelFirstCard(planIn);
  if (plan.summary_ar !== planIn.summary_ar) fixed += 1;

  // Step 2 (HoCR fix 2): ALWAYS remove model_assumptions_ar lines on EVERY audit outcome (clean, fixed, skipped, unverified)
  if (plan.model_assumptions_ar && plan.model_assumptions_ar.length > 0) {
    const drop = new Set(plan.model_assumptions_ar);
    const kept = (plan.assumptions_ar ?? []).filter((l) => !drop.has(l));
    plan = { ...plan, assumptions_ar: kept, model_assumptions_ar: [] };
    fixed += 1;
  }

  // Step 3: recompute compiled.conditions from compiled.constraints (full only)
  if (plan.compiled?.constraints) {
    const constraints = plan.compiled.constraints;
    const deliveredKeys = new Set(plan.stages.filter((s) => s.deliver).map((s) => s.key));
    const hasFull = (kind: FilterKind) => [...deliveredKeys].some((k) => (constraints[k] ?? []).some((c) => c.kind === kind && c.level === "full" && !c.waived));
    plan = {
      ...plan,
      compiled: {
        ...plan.compiled,
        conditions: {
          named: plan.compiled.conditions?.named ?? false,
          topic: plan.compiled.conditions?.topic ?? false,
          period: hasFull("period"),
          language: hasFull("language"),
          country: hasFull("place"),
          replies: hasFull("exclude_replies"),
          reposts: hasFull("exclude_reposts"),
        },
      },
    };
  }

  // Step 4: re-add gap lines and scoped enforced lines from stored constraints
  if (plan.compiled?.constraints) {
    const box = { notes_ar: [...(plan.notes_ar ?? [])] };
    const before = box.notes_ar.length;
    applyGapNotes(box, gapsOfConstraints(plan.compiled.constraints, plan.stages));
    const scopedLines = scopedEnforcedLinesOf(plan.compiled.constraints, plan.stages);
    if (scopedLines.length > 0 && plan.assumptions_ar && plan.assumptions_ar.length > 0) {
      const mixedDrop = new Set(
        plan.stages.flatMap((s) => (s.filters ?? []).filter((f) => differsAcrossStages(plan.compiled?.constraints, plan.stages, f.kind)).map((f) => filterLineAr(f))),
      );
      if (mixedDrop.size > 0) {
        const nextAssumptions = plan.assumptions_ar.filter((l) => !mixedDrop.has(l));
        if (nextAssumptions.length !== plan.assumptions_ar.length) {
          fixed += plan.assumptions_ar.length - nextAssumptions.length;
          plan = { ...plan, assumptions_ar: nextAssumptions };
        }
      }
    }
    const have = new Set(box.notes_ar);
    for (const line of scopedLines) {
      if (!have.has(line)) {
        have.add(line);
        box.notes_ar.push(line);
      }
    }
    if (box.notes_ar.length > before) {
      plan = { ...plan, notes_ar: box.notes_ar };
      fixed += box.notes_ar.length - before;
    }
  }

  return { plan, issues: cardParityIssues(plan), fixed };
}
