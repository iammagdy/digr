import { CHILD_RAW_FILTER_KINDS, findFilterFields, type FilterKind } from "./filters";

/**
 * DT-20261206-card-filter-parity (D-0500, PLAN v2 §C1): THE ONE ENFORCEMENT TABLE SHARED BY PLANNING AND RAW INGEST.
 * Pure: no I/O.
 */
export const RAW_ROOT_ENFORCED_KINDS: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "language", "period", "place"];
export const RAW_CHILD_ENFORCED_KINDS: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "period"];

export type Level = "full" | "partial" | "none";

export interface RecipeKeys {
  mappedKeys: ReadonlyArray<string> | null;
}

export interface StageShape {
  columns: ReadonlyArray<{ key: string; title_ar: string }>;
  textColumns?: ReadonlyArray<string>;
  isChild: boolean;
}

const LEVEL_RANK: Record<Level, number> = { none: 0, partial: 1, full: 2 };

/** Level of ONE kind on ONE recipe (PLAN §C1 table). */
export function recipeLevel(kind: FilterKind, lang: "ar" | "en" | "other" | null, keys: RecipeKeys, shape: StageShape): Level {
  if (keys.mappedKeys === null) return "none";
  const f = findFilterFields({
    mappedKeys: keys.mappedKeys,
    columnKeys: shape.columns.map((c) => c.key),
    textColumns: shape.textColumns,
    columnTitles: Object.fromEntries(shape.columns.map((c) => [c.key, c.title_ar])),
  });
  switch (kind) {
    case "exclude_replies":
      return f.replyFlag ? "full" : f.text ? "partial" : "none";
    case "exclude_reposts":
      return f.repostFlag ? "full" : f.text ? "partial" : "none";
    case "language":
      if (lang === "other" || lang === null) return "none";
      return f.lang ? "full" : f.text ? "partial" : "none";
    case "period":
      return f.date ? "full" : "none";
    case "place":
      return f.place !== null || f.placeFields.length > 0 ? "full" : "none";
    default:
      return "none";
  }
}

/** Minimum over every recipe; `none` when the kind is not in the stage's raw mode table or (child && CHILD_RAW_FILTER_KINDS.includes(kind)). */
export function stageLevel(kind: FilterKind, lang: "ar" | "en" | "other" | null, recipes: ReadonlyArray<RecipeKeys>, shape: StageShape): Level {
  const modeKinds = shape.isChild ? RAW_CHILD_ENFORCED_KINDS : RAW_ROOT_ENFORCED_KINDS;
  if (!modeKinds.includes(kind)) return "none";
  if (shape.isChild && CHILD_RAW_FILTER_KINDS.includes(kind)) return "none";
  if (recipes.length === 0) return "none";
  let min: Level = "full";
  for (const r of recipes) {
    const lv = recipeLevel(kind, lang, r, shape);
    if (LEVEL_RANK[lv] < LEVEL_RANK[min]) min = lv;
    if (min === "none") return "none";
  }
  return min;
}
