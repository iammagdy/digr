/**
 * DT-20261209-grid-headers-2. THE LIVE SCREEN'S ROW CACHE, the two rules that decide when a cached row may be drawn again (moved out of `useLiveRows.ts` so they are pure and tested without a DOM).
 * A row is cached by its index and its cells are in the column order of the layout it was received under. When a sheet is laid out again with other columns (a column joined when the sheet
 * finished, a column a later row decided), the id of every row is the same, so the older rule «drop a sheet's rows when an id at a known index differs» kept them, and a row received before the change
 * was drawn under the new headers (cells shifted by one column, the id column in the wrong place). Pure: no React, no clock.
 */
export interface CachedRow { id: string }

/** The layout a sheet's rows were received under: its header list, as the route sends it. */
export const layoutKeyOf = (headers: ReadonlyArray<string>): string => JSON.stringify(headers);

/**
 * Every sheet whose headers differ from the ones its cached rows were received under loses those rows; the new layout is remembered. A sheet seen for the first time, or with the same headers,
 * keeps its rows. Returns the keys of the sheets that were emptied (the caller drops what it derived from those rows, e.g. the column kinds). `laidOutAs` is updated in place.
 */
export function dropStaleLayouts<R extends CachedRow>(caches: Map<string, Map<number, R>>, laidOutAs: Map<string, string>, sheets: ReadonlyArray<{ stageKey: string; headers: ReadonlyArray<string> }>): string[] {
  const emptied: string[] = [];
  for (const s of sheets) {
    const key = layoutKeyOf(s.headers);
    const before = laidOutAs.get(s.stageKey);
    laidOutAs.set(s.stageKey, key);
    if (before === undefined || before === key) continue;
    const m = caches.get(s.stageKey);
    if (m && m.size > 0) { m.clear(); emptied.push(s.stageKey); }
  }
  return emptied;
}

/** Puts a window of rows into a sheet's cache: a row at a known index with another id means the sheet was laid out again (the final file's order), so what was held is dropped first. */
export function takeInWindow<R extends CachedRow>(m: Map<number, R>, offset: number, rows: ReadonlyArray<R>): void {
  if (rows.some((r, i) => { const old = m.get(offset + i); return old !== undefined && old.id !== r.id; })) m.clear();
  rows.forEach((r, i) => m.set(offset + i, r));
}
