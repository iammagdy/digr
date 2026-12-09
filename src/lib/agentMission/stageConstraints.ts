import { boundLevel, mappedFieldsOf, stageLevel, type Level, type RecipeKeys, type StageShape } from "./enforcement";
import { resolveFilters, type FilterKind, type StageFilter } from "./filters";
import { placeEntry, placeKeyKind, placeKeysOfValues, placeLabelsAr } from "./places";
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
  value: string | { from: string; to: string } | { days: number } | string[] | true;
  level: Level;
  recipes: number;
  /** D-0502 fix 4: the customer switched this condition OFF on the ready card: nothing is promised, enforced or stated as a gap for it. */
  waived?: true;
}

type DeclaredItem = {
  kind: FilterKind;
  cls: Gap["cls"];
  value: StageConstraint["value"];
  buildFilter: (level: "full" | "partial") => StageFilter;
};

/**
 * DT-20261209-place-filter-v3 (D-0522): THE PLACE FILTER OF A MODEL-FIRST STAGE, from the row's OWN trusted place keys (recorded per recipe by the planner from the catalog's place-field data), never from a key's name.
 * One filter bound to the place keys EVERY runnable recipe has (a fallback's keys never prove place for the primary); a city asked needs a city or address key (a country-only key cannot prove a city). Null: nothing trusted
 * on some recipe, the place is outside the table, or the stage is a child: the place is then not enforced and the card says so.
 */
export function trustedPlaceFilter(country: string | null, recipes: ReadonlyArray<RecipeKeys>, shape: Pick<StageShape, "isChild">): StageFilter | null {
  if (!country || shape.isChild || recipes.length === 0) return null;
  const entries = placeKeysOfValues([country]).map((k) => placeEntry(k)).filter((e): e is NonNullable<typeof e> => e !== null);
  if (entries.length === 0) return null;
  const lists = recipes.map((r) => (r.placeKeys ?? []).filter((k) => placeKeyKind(k) !== null));
  if (lists.some((l) => l.length === 0)) return null;
  const common = lists[0].filter((k) => lists.every((l) => l.includes(k)));
  const usable = entries.some((e) => e.kind === "city") ? common.filter((k) => placeKeyKind(k) !== "country") : common;
  if (usable.length === 0) return null;
  return { kind: "place", field: usable[0], fields: usable, places: entries.map((e) => e.key), values: placeLabelsAr(entries) };
}

export function compileStageConstraints(
  ask: StepAsk,
  recipes: ReadonlyArray<RecipeKeys>,
  shape: StageShape & { unitAr: string },
  primaryKeys: ReadonlyArray<string>,
  options?: { allowFundedPlace?: boolean },
): { filters: StageFilter[]; gaps: Gap[]; constraints: StageConstraint[] } {
  const out = compileWith(ask, recipes, shape, primaryKeys, options);
  if (!ask.exclude.includes("replies")) return out;
  // DT-20261209-x-replies fix 2 (Gate 2 r2 P0): main's compilation (without the mapper's prefixed flag) is computed on every requested replies condition, also when the opt-in emits
  // no reply filter. When main's binding is STRONGER (a fallback maps main's titled field but neither the text nor the prefixed flag), main's whole result stands: its filter,
  // constraint and gap together. The flag touches only the reply binding, so every other condition is the same in both results.
  const main = compileWith(ask, recipes, { ...shape, prefixedReplyFlag: false }, primaryKeys, options);
  if (REPLY_RANK[replyLevelOf(main)] > REPLY_RANK[replyLevelOf(out)]) return main;
  // DT-20261209-x-replies fix 1 (Gate 2 r1 P0-1): the plan was priced without reading the reply flag. When the opt-in is equally strong or stronger but changes main's binding,
  // the filter keeps main's binding for the edit's yield read only (`yield_filter`: main's filter, or null when main had none); delivery, level, card and gaps use the new binding. Same binding: nothing is added.
  const reply = out.filters.find((f) => f.kind === "exclude_replies");
  if (reply) {
    const before = main.filters.find((f) => f.kind === "exclude_replies") ?? null;
    if (before === null || before.field !== reply.field || before.level !== reply.level) reply.yield_filter = before;
  }
  return out;
}

const REPLY_RANK: Record<Level, number> = { none: 0, partial: 1, full: 2 };
function replyLevelOf(r: { constraints: StageConstraint[] }): Level {
  return r.constraints.find((c) => c.kind === "exclude_replies")?.level ?? "none";
}

function compileWith(
  ask: StepAsk,
  recipes: ReadonlyArray<RecipeKeys>,
  shape: StageShape & { unitAr: string },
  primaryKeys: ReadonlyArray<string>,
  options: { allowFundedPlace?: boolean } | undefined,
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

  // D-0502 fix 1: the binding reads only keys the primary recipe really maps (card columns never add a key)
  const primaryFields = mappedFieldsOf(primaryKeys, shape);

  const filters: StageFilter[] = [];
  const gaps: Gap[] = [];
  const constraints: StageConstraint[] = [];

  for (const item of declared) {
    // D-0512 / D-0514: a place is never bound by a key's NAME on the ordinary model-first path (a key named like a place or a URL is not one); a verified funded country binding (allowFundedPlace) keeps the existing place compilation.
    // D-0522 (v3): there the place is enforced only from the row's own trusted place keys (trustedPlaceFilter, recorded per recipe from the catalog's place-field data); otherwise it stays `none` with the honest gap line.
    const trusted = item.kind === "place" && !options?.allowFundedPlace ? trustedPlaceFilter(ask.country, recipes, shape) : null;
    let level: Level = item.kind === "place" && !options?.allowFundedPlace ? (trusted ? "full" : "none") : stageLevel(item.kind, ask.language, recipes, shape);
    const constraint: StageConstraint = { kind: item.kind, value: item.value, level, recipes: recipes.length };
    constraints.push(constraint);

    if (trusted) {
      constraint.value = [...(trusted.values ?? [])];
      filters.push({ ...trusted, level: "full" });
    } else if (level !== "none") {
      const bound = resolveFilters([item.buildFilter(level)], primaryFields, "stage");
      let first = bound.filters[0];
      if (bound.issues.length > 0 || !first) {
        level = "none";
      } else {
        // D-0502 fix 1: FULL only when every runnable recipe maps the exact field this one binding reads; otherwise the level drops (partial: the text check still runs)
        level = boundLevel(item.kind, ask.language, recipes, shape, first);
        if (level !== "none") {
          const rebuilt = resolveFilters([item.buildFilter(level)], primaryFields, "stage").filters[0];
          if (rebuilt) first = rebuilt;
          if (item.kind === "place" && Array.isArray(first.values)) constraint.value = [...first.values];
          filters.push({ ...first, level });
        }
      }
      constraint.level = level;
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
