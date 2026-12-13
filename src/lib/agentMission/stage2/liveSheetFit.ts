import type { ColKind } from "./liveSheetView";

/** Estimated width of one header letter at 12px semibold, and the cell's padding: a column is never narrower than its header (no mid-word clip). */
export const HEADER_PX_PER_CHAR = 7;
export const HEADER_PAD_PX = 20;
export const headerFloorWidth = (h: string): number => (h ? Math.min(220, Math.ceil(h.length * HEADER_PX_PER_CHAR) + HEADER_PAD_PX) : 0);

/** The narrowest a shrinkable column may get. Long text has the lowest floor relative to its width, so it gives way first. */
export const KIND_FLOOR: Readonly<Record<ColKind, number>> = { long: 140, short: 88, latin: 104, date: 104, id: 96, link: 72, number: 84, emptycol: 72 };

/** A column's floor: its kind's floor or its header, whichever is wider, never above its natural width `base`. Numbers and empty columns never shrink. */
export function colFloorWidth(kind: ColKind, h: string, base: number): number {
  if (kind === "number" || kind === "emptycol") return base;
  return Math.min(base, Math.max(KIND_FLOOR[kind], headerFloorWidth(h)));
}

/** The longest value seen so far per column, and what it was measured for. */
export interface MaxLensMemo { key: string; lens: number[] }
/** A column's measured length only GROWS while the sheet stays the same (same key, same column count); another sheet or other headers start fresh (narrow). */
export function nextMaxLens(prev: MaxLensMemo | null, key: string, current: readonly number[]): MaxLensMemo {
  if (!prev || prev.key !== key || prev.lens.length !== current.length) return { key, lens: [...current] };
  return { key, lens: current.map((n, i) => Math.max(n, prev.lens[i])) };
}
