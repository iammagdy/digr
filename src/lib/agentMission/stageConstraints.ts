import { stageLevel, type Level, type RecipeKeys, type StageShape } from "./enforcement";
import { findFilterFields, resolveFilters, type FilterKind, type StageFilter } from "./filters";
import type { Gap } from "./toolInput";

/**
 * DT-20261206-card-filter-parity (D-0500, PLAN v2 §C1–C2): COMPILES CUSTOMER-DECLARED CONSTRAINTS FOR ONE STAGE.
 * Pure: no I/O.
 */
export interface StepAsk {
  period: { from: string; to: string } | null;
  language: "ar" | "en" | "other" | null;
  country: string | null;
  exclude: ReadonlyArray<"replies" | "reposts">;
}

export interface StageConstraint {
  kind: FilterKind;
  value: string | { from: string; to: string } | string[] | true;
  level: Level;
  recipes: number;
}

type DeclaredItem = {
  kind: FilterKind;
  cls: Gap["cls"];
  value: StageConstraint["value"];
  buildFilter: (level: "full" | "partial") => StageFilter;
};

export function compileStageConstraints(
  ask: StepAsk,
  recipes: ReadonlyArray<RecipeKeys>,
  shape: StageShape & { unitAr: string },
  primaryKeys: ReadonlyArray<string>,
): { filters: StageFilter[]; gaps: Gap[]; constraints: StageConstraint[] } {
  const declared: DeclaredItem[] = [];
  if (ask.exclude.includes("replies")) {
    declared.push({ kind: "exclude_replies", cls: "replies", value: true, buildFilter: () => ({ kind: "exclude_replies" }) });
  }
  if (ask.exclude.includes("reposts")) {
    declared.push({ kind: "exclude_reposts", cls: "reposts", value: true, buildFilter: () => ({ kind: "exclude_reposts" }) });
  }
  if (ask.language !== null) {
    const lang = ask.language;
    declared.push({
      kind: "language",
      cls: "language",
      value: lang,
      buildFilter: (lv) => ({
        kind: "language",
        lang: lang === "en" ? "en" : "ar",
        ...(lang === "en" && lv === "full" ? { require_tag: true as const } : {}),
      }),
    });
  }
  if (ask.period !== null) {
    const period = ask.period;
    declared.push({
      kind: "period",
      cls: "date",
      value: period,
      buildFilter: () => ({ kind: "period", from: period.from, to: period.to }),
    });
  }
  if (ask.country !== null) {
    const country = ask.country;
    declared.push({
      kind: "place",
      cls: "country",
      value: [country],
      buildFilter: () => ({ kind: "place", values: [country] }),
    });
  }

  const primaryFields = findFilterFields({
    mappedKeys: primaryKeys,
    columnKeys: shape.columns.map((c) => c.key),
    textColumns: shape.textColumns,
    columnTitles: Object.fromEntries(shape.columns.map((c) => [c.key, c.title_ar])),
  });

  const filters: StageFilter[] = [];
  const gaps: Gap[] = [];
  const constraints: StageConstraint[] = [];

  for (const item of declared) {
    let level = stageLevel(item.kind, ask.language, recipes, shape);
    const constraint: StageConstraint = { kind: item.kind, value: item.value, level, recipes: recipes.length };
    constraints.push(constraint);

    if (level !== "none") {
      const bound = resolveFilters([item.buildFilter(level)], primaryFields, "stage");
      const first = bound.filters[0];
      if (bound.issues.length > 0 || !first) {
        level = "none";
        constraint.level = "none";
      } else {
        filters.push({ ...first, level });
      }
    }

    if (level !== "full") {
      gaps.push({
        cls: item.cls,
        reason: level === "partial" ? "not_enforced" : "no_field",
        level,
        ...(shape.isChild ? { unit_ar: shape.unitAr } : {}),
      });
    }
  }

  return { filters, gaps, constraints };
}
