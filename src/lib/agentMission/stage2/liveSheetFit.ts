import type { ColKind } from "./liveSheetView";

/** Estimated width of one header letter at 12px semibold, and the cell's padding: a column is never narrower than its header (no mid-word clip). */
export const HEADER_PX_PER_CHAR = 7;
export const HEADER_PAD_PX = 20;
export const headerFloorWidth = (h: string): number => (h ? Math.min(220, Math.ceil(h.length * HEADER_PX_PER_CHAR) + HEADER_PAD_PX) : 0);

/** The narrowest a shrinkable column may get. Long text and id have the lowest floors relative to their width, so they give way first. */
export const KIND_FLOOR: Readonly<Record<ColKind, number>> = { long: 120, short: 88, latin: 104, date: 104, id: 76, link: 72, number: 84, emptycol: 72 };

const PHONE_CHARS_RE = /^[\d\s+\-()]+$/;

/** True when a single non-empty cell looks like a phone number (digits, spaces, +, -, parentheses, 7-16 digits). */
export function isPhoneValue(v: string): boolean {
  const t = v.trim();
  if (!t || !PHONE_CHARS_RE.test(t)) return false;
  const digits = t.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 16;
}

/** True when every non-empty visible value in the column is a phone number (never judged by header words). */
export function isPhoneColumn(values: readonly string[]): boolean {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  return filled.length > 0 && filled.every(isPhoneValue);
}

/** A column's floor: its kind's floor or its header, whichever is wider, never above its natural width `base`. Numbers, empty columns, and phone columns never shrink. */
export function colFloorWidth(kind: ColKind, h: string, base: number, phone = false): number {
  if (kind === "number" || kind === "emptycol" || phone) return base;
  return Math.min(base, Math.max(KIND_FLOOR[kind], headerFloorWidth(h)));
}

/** The longest value seen so far per column, and what it was measured for. */
export interface MaxLensMemo { key: string; lens: number[] }
/** A column's measured length only GROWS while the sheet stays the same (same key, same column count); another sheet or other headers start fresh (narrow). */
export function nextMaxLens(prev: MaxLensMemo | null, key: string, current: readonly number[]): MaxLensMemo {
  if (!prev || prev.key !== key || prev.lens.length !== current.length) return { key, lens: [...current] };
  return { key, lens: current.map((n, i) => Math.max(n, prev.lens[i])) };
}
