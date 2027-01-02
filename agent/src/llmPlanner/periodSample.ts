import { parseMoment } from "../../../src/lib/agentMission/dateCells";
import { findFilterFields } from "../../../src/lib/agentMission/filters";
import type { PlanColumn } from "../../../src/lib/agentMission/plan";
import { parseRelativeAge } from "../../../src/lib/agentMission/relativeDates";

const keysOfRows = (rows: ReadonlyArray<Record<string, unknown>>): string[] => [
  ...new Set(rows.flatMap((r) => Object.keys(r))),
];

const titlesOf = (columns: ReadonlyArray<Pick<PlanColumn, "key" | "title_ar">>): Record<string, string> =>
  Object.fromEntries(columns.map((c) => [c.key, c.title_ar]));

/** True when at least one row carries a readable timestamp or relative age under `key`. */
export function hasReadableDateAt(
  rows: ReadonlyArray<Record<string, unknown>>,
  key: string,
  nowMs = Date.now(),
): boolean {
  return rows.some((r) => parseMoment(r[key]) !== null || parseRelativeAge(r[key], nowMs) !== null);
}

function scanDateKeys(
  keys: ReadonlyArray<string>,
  columns: ReadonlyArray<Pick<PlanColumn, "key" | "title_ar">>,
  keepDateKey: (k: string) => boolean,
): { keptKeys: string[]; keptDateKeys: string[] } {
  const columnTitles = titlesOf(columns);
  let remaining = [...keys];
  const keptDates = new Set<string>();
  while (true) {
    const candidate = remaining.filter((k) => !keptDates.has(k));
    const k = findFilterFields({ mappedKeys: candidate, columnKeys: [], columnTitles }).date;
    if (!k) break;
    if (keepDateKey(k)) keptDates.add(k);
    else remaining = remaining.filter((x) => x !== k);
  }
  return { keptKeys: remaining, keptDateKeys: [...keptDates] };
}

/** First mapped date key in `rows` whose values contain at least one readable date, or null. */
export function readableDateFieldOf(
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<Pick<PlanColumn, "key" | "title_ar">> = [],
  nowMs = Date.now(),
): string | null {
  const { keptDateKeys } = scanDateKeys(keysOfRows(rows), columns, (k) => hasReadableDateAt(rows, k, nowMs));
  return keptDateKeys[0] ?? null;
}

/** Strips every date key whose values in `ownRows` carry no readable date, keeping all non-date keys untouched. */
export function mappedKeysForPeriod(
  keys: ReadonlyArray<string>,
  ownRows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<Pick<PlanColumn, "key" | "title_ar">> = [],
  nowMs = Date.now(),
): string[] {
  return scanDateKeys(keys, columns, (k) => hasReadableDateAt(ownRows, k, nowMs)).keptKeys;
}

/** Returns only the date keys in `ownRows` whose values contain at least one readable date. */
export function ownDateKeysOf(
  ownRows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<Pick<PlanColumn, "key" | "title_ar">> = [],
  nowMs = Date.now(),
): string[] {
  return scanDateKeys(keysOfRows(ownRows), columns, (k) => hasReadableDateAt(ownRows, k, nowMs)).keptDateKeys;
}

/**
 * Single stage reader for `mapped_keys`: keeps every non-date key in `b.sampleRows` unchanged,
 * and strips any date key not present in `b.ownDateKeys` when `b.ownDateKeys` is recorded.
 */
export function stageMappedKeysOf(b: {
  sampleRows: ReadonlyArray<Record<string, unknown>>;
  columns: ReadonlyArray<Pick<PlanColumn, "key" | "title_ar">>;
  ownDateKeys?: ReadonlyArray<string>;
}): string[] {
  const allKeys = keysOfRows(b.sampleRows);
  if (b.ownDateKeys === undefined) return allKeys;
  const allowed = new Set(b.ownDateKeys);
  return scanDateKeys(allKeys, b.columns, (k) => allowed.has(k)).keptKeys;
}
