import { CHILD_RAW_FILTER_KINDS, findFilterFields, type FilterKind, type StageFilter } from "./filters";

/**
 * DT-20261206-card-filter-parity (D-0500, PLAN v2 §C1): THE ONE ENFORCEMENT TABLE SHARED BY PLANNING AND RAW INGEST.
 * Pure: no I/O.
 */
export const RAW_ROOT_ENFORCED_KINDS: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "language", "period", "place"];
export const RAW_CHILD_ENFORCED_KINDS: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "period"];

export type Level = "full" | "partial" | "none";

export interface RecipeKeys {
  mappedKeys: ReadonlyArray<string> | null;
  /**
   * DT-20261209-place-filter-v3: the mapped keys that carry the ROW'S OWN trusted place on this recipe (recorded by the planner from the catalog's place-field data, per recipe).
   * Absent: the recipe predates the record (legacy/funded reading by key names). `[]`: this recipe has no trusted place. Never inferred from a key's name.
   */
  placeKeys?: ReadonlyArray<string> | null;
}

export interface StageShape {
  columns: ReadonlyArray<{ key: string; title_ar: string }>;
  textColumns?: ReadonlyArray<string>;
  isChild: boolean;
  /** DT-20261209-x-replies fix 1: `false` only to rebuild the reply binding main gave (the mapper's prefixed flag not read), for the edit's yield read (stageConstraints.ts `yield_filter`). Absent: read. */
  prefixedReplyFlag?: false;
}

const LEVEL_RANK: Record<Level, number> = { none: 0, partial: 1, full: 2 };

/**
 * D-0502 fix 1 (HoCR G1 r2 item 1): THE FIELDS ONE RECIPE REALLY MAPS. Only the keys the recipe's mapping gives can be evidence; the stage's card columns never add a key
 * (a column the primary recipe fills says nothing about a fallback). Column titles only LABEL keys the recipe maps (a mapped key titled «هل هو رد» is the reply flag).
 */
export function mappedFieldsOf(mappedKeys: ReadonlyArray<string>, shape: Pick<StageShape, "columns" | "textColumns" | "prefixedReplyFlag">) {
  const mapped = new Set(mappedKeys);
  return findFilterFields({
    mappedKeys,
    columnKeys: [],
    textColumns: shape.textColumns?.filter((k) => mapped.has(k)),
    columnTitles: Object.fromEntries(shape.columns.filter((c) => mapped.has(c.key)).map((c) => [c.key, c.title_ar])),
    // DT-20261209-x-replies: only the model-first recipe mapper reads the mapper's `x_is_reply`; the legacy validator and the engine refit keep the old default (their price is measured from it)
    prefixedReplyFlag: shape.prefixedReplyFlag !== false,
  });
}

/** Level of ONE kind on ONE recipe (PLAN §C1 table). */
export function recipeLevel(kind: FilterKind, lang: "ar" | "en" | "other" | null, keys: RecipeKeys, shape: StageShape): Level {
  if (keys.mappedKeys === null) return "none";
  const f = mappedFieldsOf(keys.mappedKeys, shape);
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
      if (keys.placeKeys !== undefined) return keys.placeKeys !== null && keys.placeKeys.length > 0 ? "full" : "none";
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

/** The exact fields an enabled filter reads on a row (the flag, the language tag, the date; the place evidence fields). Empty when it reads only the text. */
export function fieldsReadBy(f: StageFilter): string[] {
  return [...new Set([...(f.field ? [f.field] : []), ...(f.fields ?? [])])];
}

/**
 * D-0502 fix 1: THE LEVEL OF A BOUND FILTER over every runnable recipe. The stage keeps ONE filter, bound to ONE field; ingest reads that field on the rows of whichever recipe
 * the engine is running (engine/run.ts maps with the selected recipe and calls ingest with the same stage filter). So FULL needs every recipe to MAP the exact field the filter
 * reads (place: at least one of its evidence fields), on top of the per-recipe kind level. A recipe that maps the kind under another key (a fallback's own reply field) cannot be
 * served by the primary's binding: the level drops to partial (the text check still runs) or none, and the card shows the gap instead of the condition line.
 */
export function boundLevel(kind: FilterKind, lang: "ar" | "en" | "other" | null, recipes: ReadonlyArray<RecipeKeys>, shape: StageShape, bound: StageFilter): Level {
  const level = stageLevel(kind, lang, recipes, shape);
  if (level !== "full") return level;
  const reads = fieldsReadBy(bound);
  const mapsExact = (r: RecipeKeys): boolean => {
    if (r.mappedKeys === null || reads.length === 0) return false;
    const keys = new Set(r.mappedKeys);
    if (kind === "place" && r.placeKeys !== undefined) return reads.some((k) => r.placeKeys?.includes(k) === true && keys.has(k));
    return kind === "place" ? reads.some((k) => keys.has(k)) : reads.every((k) => keys.has(k));
  };
  if (recipes.every(mapsExact)) return "full";
  const textEverywhere = (kind === "exclude_replies" || kind === "exclude_reposts" || kind === "language")
    && recipes.every((r) => r.mappedKeys !== null && mappedFieldsOf(r.mappedKeys, shape).text !== null);
  return textEverywhere ? "partial" : "none";
}

/** One runnable recipe as stored on the plan: what its mapping gives (`mapped_keys`, recorded by the planner from the recipe's own measured rows) and how to tell it apart. */
interface StoredRecipe { endpoint_id?: string; params?: unknown; map_code?: string; mapped_keys?: ReadonlyArray<string>; place_keys?: ReadonlyArray<string> }
interface RecipeStage {
  engine?: (StoredRecipe & { sources?: ReadonlyArray<{ params?: unknown }>; alternatives?: ReadonlyArray<StoredRecipe> }) | null;
  paid_sources?: { free_only?: { alternatives?: ReadonlyArray<StoredRecipe> }; with_paid?: { alternatives?: ReadonlyArray<StoredRecipe> } } | null;
  pinned_rows?: ReadonlyArray<Record<string, unknown>>;
  spare_rows?: ReadonlyArray<Record<string, unknown>>;
}

/**
 * D-0502 fix 1: EVERY RECIPE A STAGE CAN RUN, from the stored plan: the primary recipe, its named-source variants (`engine.sources`: the same mapping), the alternatives of the
 * recipe in force AND of both sides of the paid sources switch (the customer can switch sides before approval), and the stored pinned/spare rows (the pinned run delivers them
 * without a new read). A recipe whose mapped keys were not recorded is `{ mappedKeys: null }`: no evidence, never full.
 */
export function runnableRecipesOf(stage: RecipeStage): RecipeKeys[] {
  const out: RecipeKeys[] = [];
  const seen = new Set<string>();
  const add = (r: StoredRecipe | null | undefined): void => {
    if (!r) return;
    const id = JSON.stringify([r.endpoint_id ?? "", r.map_code ?? "", r.params ?? null]);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ mappedKeys: Array.isArray(r.mapped_keys) ? [...r.mapped_keys] : null, ...(Array.isArray(r.place_keys) ? { placeKeys: [...r.place_keys] } : {}) });
  };
  const engine = stage.engine ?? null;
  if (engine) {
    add(engine);
    for (const src of engine.sources ?? []) add({ ...engine, params: src.params });
    for (const alt of engine.alternatives ?? []) add(alt);
  }
  for (const alt of stage.paid_sources?.free_only?.alternatives ?? []) add(alt);
  for (const alt of stage.paid_sources?.with_paid?.alternatives ?? []) add(alt);
  // stored rows: the keys EVERY stored row carries (a key only some rows have is no evidence for the others)
  const stored = [...(stage.pinned_rows ?? []), ...(stage.spare_rows ?? [])];
  if (stored.length > 0) {
    const common = stored.slice(1).reduce<string[]>((keys, row) => keys.filter((k) => Object.prototype.hasOwnProperty.call(row, k)), Object.keys(stored[0]));
    // the stored rows were read with the stage's own recipe: its trusted place keys that every stored row carries (absent record: absent)
    const enginePlace = Array.isArray(engine?.place_keys) ? engine!.place_keys!.filter((k) => common.includes(k)) : undefined;
    out.push({ mappedKeys: common, ...(enginePlace ? { placeKeys: enginePlace } : {}) });
  }
  return out;
}
