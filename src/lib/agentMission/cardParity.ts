import { RAW_CHILD_ENFORCED_KINDS, RAW_ROOT_ENFORCED_KINDS } from "./enforcement";
import { filterLineAr, isEnabled, type FilterKind, type StageFilter } from "./filters";
import { COPY, CONDITION_NOUN_AR, applyGapNotes, fillCopy, gapLinesAr, stageLabelOf } from "./gapLines";
import { CONSTRAINED_KINDS, conditionLayoutOf, conditionWithValueAr, uniformKind, unsharedKindsOf } from "./conditionLayout";
import { countAr, itemNounOf, type ItemNoun } from "./itemNoun";
import { assumptionLinesOf, customerPlanView, unservedStepLineAr, type PricedPlan } from "./plan";
import type { StageConstraint } from "./stageConstraints";
import type { Gap } from "./toolInput";

/**
 * DT-20261206-card-filter-parity (D-0500, PLAN v2 §C3–C4): CODE-OWNED NEUTRAL CARD AND PUBLICATION GATE BEFORE EVERY `plan_ready` WRITE.
 * Pure: no I/O.
 */
const stageNounOf = (s: PricedPlan["stages"][number]): ItemNoun => {
  const u = (s as { unit_noun_ar?: unknown }).unit_noun_ar;
  if (u && typeof u === "object" && "singular" in u && "plural" in u) return u as ItemNoun;
  if (typeof u === "string" && u.trim()) return itemNounOf(u);
  return itemNounOf(s.title_ar);
};

const unitStr = (s: PricedPlan["stages"][number]): string => stageNounOf(s).plural;

/** D-0505: render-time neutral stage title with proper Arabic count agreement (e.g. «جمع ١٤ خبرًا», «جمع ١٠ شركات»). */
export function neutralStageTitleAr(s: PricedPlan["stages"][number]): string {
  return `جمع ${countAr(Number(s.planned_rows) || 0, stageNounOf(s))}`;
}

/** D-0505 + D-0510: code-owned neutral headline with proper Arabic count agreement per distinct plural noun. */
export function neutralHeadlineAr(plan: PricedPlan): string {
  const delivered = plan.stages.filter((s) => s.deliver);
  if (delivered.length === 0) return "جمع العناصر";
  const byPlural = new Map<string, { count: number; noun: ItemNoun }>();
  for (const s of delivered) {
    const noun = stageNounOf(s);
    const n = Number(s.planned_rows) || 0;
    const prev = byPlural.get(noun.plural);
    if (prev) prev.count += n;
    else byPlural.set(noun.plural, { count: n, noun });
  }
  return `جمع ${[...byPlural.values()].map((g) => countAr(g.count, g.noun)).join(" و")}`;
}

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
      // D-0506 P0-3: an unscoped gap line describes every delivered stage; any stage without the same constraint (absent, waived, other level or value) scopes it
      const scoped = !uniformKind({ stages, compiled: { llm: true, constraints } }, c.kind);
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

/** D-0506 P0-3: the stage-scoped enforced lines of the one layout (a kind not true of every delivered stage), each naming its stage and the bound value. */
function scopedEnforcedLinesOf(plan: PricedPlan): string[] {
  const layout = conditionLayoutOf(plan);
  if (!layout) return [];
  const stageUnits = plan.stages.map((s) => ({ key: s.key, unit: unitStr(s) }));
  const lines: string[] = [];
  for (const e of layout.scoped) {
    const cls = CLS_OF_KIND[e.kind];
    if (!cls) continue;
    const line = fillCopy("ENFORCED_SCOPED", { stage: stageLabelOf(e.stageKey, stageUnits), condition: conditionWithValueAr(CONDITION_NOUN_AR[cls] ?? CONDITION_NOUN_AR.other, e.filter) });
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

/** Any note written from the ENFORCED_SCOPED template (our own copy, never the customer's text): the seal rewrites them all from the current layout, so an edit leaves none stale. */
const escapeRe = (t: string): string => t.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
const SCOPED_TEMPLATE = new RegExp("^" + COPY.ENFORCED_SCOPED.split(/\{stage\}|\{condition\}/).map(escapeRe).join(".+") + "$", "u");
const isScopedEnforcedLine = (line: string): boolean => SCOPED_TEMPLATE.test(line);

/** PLAN §C3 + HoCR fix 2 + D-0505: neutral headline only; stage card_title_ar is computed at render time in customerPlanView so stage/money objects stay identical. */
export function neutralModelFirstCard(plan: PricedPlan, _platformAr?: string): PricedPlan {
  if (!plan.compiled?.llm) return plan;
  return { ...plan, summary_ar: neutralHeadlineAr(plan) };
}

/** PLAN §C4 (a)–(f); only (b) and (e) without `compiled.llm`. */
export function cardParityIssues(plan: PricedPlan): string[] {
  const issues: string[] = [];
  const hasLlm = Boolean(plan.compiled?.llm);
  const constraints = plan.compiled?.constraints;

  // (a) every declared constraint in compiled.llm.steps has a compiled.constraints entry for its stage
  if (hasLlm && plan.compiled?.llm) {
    // D-0506 P0-4: coverage is checked on the stages actually built. An understood step with no stage is accepted ONLY when its exact key has an unavailable-step entry that the public
    // card shows (the card's own unserved lines); an absent step with no such entry (unknown, silently omitted) still fails closed below
    const built = new Set(plan.stages.map((s) => s.key));
    const shownUnserved = new Set(customerPlanView(plan).unserved_ar ?? []);
    const disclosed = new Set((plan.unserved_steps ?? []).filter((u) => typeof (u as { key?: unknown }).key === "string" && shownUnserved.has(unservedStepLineAr(u))).map((u) => (u as { key?: string }).key!));
    for (const st of plan.compiled.llm.steps) {
      if (!built.has(st.key) && disclosed.has(st.key)) continue;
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

  // (c) D-0506 P0-3: one layout validates every condition line. An unscoped filter line is allowed only for a SHARED kind (every delivered stage, full, same value) and only with that value;
  // every scoped line of the layout is on the card, and no note written from the scoped template is left that the layout no longer gives (a stale line after an edit)
  if (hasLlm) {
    const layout = conditionLayoutOf(plan);
    const sharedLines = new Set((layout?.shared ?? []).map((e) => filterLineAr(e.filter)));
    const constrainedLines = new Map<string, FilterKind>();
    for (const st of plan.stages) for (const f of st.filters ?? []) if (CONSTRAINED_KINDS.includes(f.kind)) constrainedLines.set(filterLineAr(f), f.kind);
    for (const line of assumptionLinesOf(plan)) {
      const kind = constrainedLines.get(line);
      if (kind && !sharedLines.has(line)) issues.push(`unscoped_condition_line:${kind}`);
    }
    const scopedNow = scopedEnforcedLinesOf(plan);
    const notes = new Set(plan.notes_ar ?? []);
    for (const line of scopedNow) if (!notes.has(line)) issues.push("missing_scoped_enforced_line");
    for (const line of plan.notes_ar ?? []) if (isScopedEnforcedLine(line) && !scopedNow.includes(line)) issues.push("stale_scoped_enforced_line");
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

  // (f) model-first headline matches neutral C3 code text (stage titles are computed at render time in customerPlanView)
  if (hasLlm) {
    const expected = neutralModelFirstCard(plan);
    if (plan.summary_ar !== expected.summary_ar) issues.push("non_neutral_headline");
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
    // D-0506 P0-3: the scoped lines are rewritten from the one layout (old ones leave: an edit never keeps a stale one); an unscoped line of a kind that is not shared leaves the assumptions
    const scopedLines = scopedEnforcedLinesOf(plan);
    const unshared = unsharedKindsOf(plan);
    if (unshared.size > 0 && plan.assumptions_ar && plan.assumptions_ar.length > 0) {
      const drop = new Set(plan.stages.flatMap((st) => (st.filters ?? []).filter((f) => unshared.has(f.kind)).map((f) => filterLineAr(f))));
      const nextAssumptions = plan.assumptions_ar.filter((l) => !drop.has(l));
      if (nextAssumptions.length !== plan.assumptions_ar.length) {
        fixed += plan.assumptions_ar.length - nextAssumptions.length;
        plan = { ...plan, assumptions_ar: nextAssumptions };
      }
    }
    const kept = box.notes_ar.filter((l) => !isScopedEnforcedLine(l) || scopedLines.includes(l));
    if (kept.length !== box.notes_ar.length) { fixed += box.notes_ar.length - kept.length; box.notes_ar = kept; plan = { ...plan, notes_ar: kept }; }
    const have = new Set(box.notes_ar);
    for (const line of scopedLines) {
      if (!have.has(line)) {
        have.add(line);
        box.notes_ar.push(line);
      }
    }
    if (box.notes_ar.length > before || JSON.stringify(box.notes_ar) !== JSON.stringify(plan.notes_ar ?? [])) {
      fixed += Math.max(0, box.notes_ar.length - before);
      plan = { ...plan, notes_ar: box.notes_ar };
    }
  }

  return { plan, issues: cardParityIssues(plan), fixed };
}
