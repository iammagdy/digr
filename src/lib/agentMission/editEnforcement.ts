import { boundLevel, runnableRecipesOf, type Level } from "./enforcement";
import { isEnabled, type FilterKind, type StageFilter } from "./filters";
import { applyGapNotes, gapLinesAr } from "./gapLines";
import { gapsOfConstraints } from "./cardParity";
import type { PricedPlan } from "./plan";
import type { StageConstraint } from "./stageConstraints";

/**
 * D-0502 fix 4 (HoCR G1 r2 item 4): A READY-CARD EDIT RE-DERIVES WHAT IS ENFORCED. The customer's editor changes a stage filter in place (the language, the period, a switch, the paid
 * sources side); the level, `require_tag`, the stage-keyed constraints and the gap lines were computed when the plan was made and would otherwise go stale (an Arabic filter edited to
 * English kept `full` with no tag requirement, and a French row with no tag passed on Latin script). For a model-first plan (`compiled.llm` with `compiled.constraints`), every
 * constraint is rebuilt from the stage's NEW effective filter and the recipe evidence stored on the plan (`runnableRecipesOf`), exactly as planning computed it:
 *  - a filter switched OFF: the constraint is kept as `waived` (the customer's choice; nothing promised, enforced or stated as a gap);
 *  - a filter on: level from the bound field over every runnable recipe; English at full requires a usable tag; a level of `none` (the edit asks what no recipe can show) refuses the edit.
 * The gap lines the old constraints added are removed and the new ones added. A plan of another kind is returned unchanged. Pure: the plan given is not mutated.
 */
const CONSTRAINED: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "language", "period", "place"];

const valueOf = (f: StageFilter): StageConstraint["value"] => {
  switch (f.kind) {
    case "language": return f.lang === "en" ? "en" : "ar";
    case "period": return f.days !== undefined ? { days: f.days } : { from: f.from ?? "", to: f.to ?? "" };
    case "place": return [...(f.values ?? [])];
    default: return true;
  }
};

export function reenforceEditedPlan(planIn: PricedPlan): { ok: true; plan: PricedPlan } | { ok: false; refused: string[] } {
  const constraints = planIn.compiled?.constraints;
  if (!planIn.compiled?.llm || !constraints) return { ok: true, plan: planIn };
  const plan = JSON.parse(JSON.stringify(planIn)) as PricedPlan;
  const refused: string[] = [];
  const next: Record<string, StageConstraint[]> = {};
  for (const [stageKey, list] of Object.entries(constraints)) {
    const stage = plan.stages.find((s) => s.key === stageKey);
    if (!stage) { next[stageKey] = list; continue; }
    const recipes = runnableRecipesOf(stage);
    const shape = { columns: [...stage.columns, ...(stage.hidden_columns ?? [])], textColumns: stage.relevance?.text_columns, isChild: stage.parent_key !== null };
    next[stageKey] = list.map((c) => {
      if (!CONSTRAINED.includes(c.kind)) return c;
      // D-0512 / D-0514: a place filter stored by an earlier build (25ad1c83) is removed on any edit, EXCEPT a verified funded recipe whose place filter is already bound (funded_recipe_version === 1).
      // D-0522 (v3): and EXCEPT a place filter bound from the recipes' own trusted place keys (every runnable recipe recorded `place_keys`): that one is re-derived below like any other filter.
      if (c.kind === "place") {
        const placeBound = (stage.filters ?? []).some((x) => x.kind === "place");
        const isFundedBound = stage.engine?.funded_recipe_version === 1 && placeBound;
        const isTrustedBound = placeBound && recipes.length > 0 && recipes.every((r) => r.placeKeys !== undefined);
        if (!isFundedBound && !isTrustedBound) {
          stage.filters = (stage.filters ?? []).filter((x) => x.kind !== "place");
          return { kind: c.kind, value: c.value, level: "none" as Level, recipes: recipes.length };
        }
      }
      const f = (stage.filters ?? []).find((x) => x.kind === c.kind);
      // declared but never compiled (no recipe could show it): the gap stays exactly as planned
      if (!f) return c;
      if (!isEnabled(f)) return { kind: c.kind, value: c.value, level: c.level, recipes: c.recipes, waived: true as const };
      const lang = f.kind === "language" ? (f.lang === "en" ? "en" : "ar") : null;
      let level: Level = boundLevel(f.kind, lang, recipes, shape, f);
      // DT-20261209-x-replies-p1 (HoCR P1 on #804): the quote kept main's reply binding where it was stronger (stageConstraints.ts), read WITHOUT the mapper's prefixed flag. The edit reads it the
      // same way, only when the opt-in reading gives none (otherwise it is never weaker than main's: the opt-in only adds a reply flag), so every edit accepted before is unchanged.
      if (level === "none" && f.kind === "exclude_replies") level = boundLevel(f.kind, lang, recipes, { ...shape, prefixedReplyFlag: false }, f);
      if (level === "none") { refused.push(`${stageKey}:${f.kind}`); return c; }
      f.level = level;
      if (f.kind === "language") { if (f.lang === "en" && level === "full") f.require_tag = true; else delete f.require_tag; }
      return { kind: c.kind, value: valueOf(f), level, recipes: recipes.length };
    });
  }
  if (refused.length > 0) return { ok: false, refused };
  // the gap lines of the old constraints leave the notes; the new ones are added (the closing choice line comes back only when a gap remains)
  const stale = new Set(gapLinesAr(gapsOfConstraints(constraints, planIn.stages)));
  const box = { notes_ar: (plan.notes_ar ?? []).filter((l) => !stale.has(l)) };
  applyGapNotes(box, gapsOfConstraints(next, plan.stages));
  plan.notes_ar = box.notes_ar;
  plan.compiled = { ...plan.compiled!, constraints: next };
  return { ok: true, plan };
}
