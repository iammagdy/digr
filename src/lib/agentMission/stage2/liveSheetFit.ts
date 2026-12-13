import type { ColKind } from "./liveSheetView";

/** Estimated width of one header letter at 12px semibold, and the cell's padding: a column is never narrower than its header (no mid-word clip). */
export const HEADER_PX_PER_CHAR = 7;
export const HEADER_PAD_PX = 20;
export const headerFloorWidth = (h: string): number => (h ? Math.min(220, Math.ceil(h.length * HEADER_PX_PER_CHAR) + HEADER_PAD_PX) : 0);

/** The narrowest a shrinkable column may get. Long text and id have the lowest floors relative to their width, so they give way first. */
export const KIND_FLOOR: Readonly<Record<ColKind, number>> = { long: 120, short: 88, latin: 104, date: 104, id: 76, link: 72, number: 84, emptycol: 72 };

const PHONE_CHARS_RE = /^[\d\s+\-()]+$/;
export const PHONE_MIN_DIGITS = 7;
export const PHONE_MAX_DIGITS = 16;
/** The share of filled values that must be phones for the column to count as a phone column (one odd cell must not flip it). */
export const PHONE_SHARE = 0.8;
/** THE LEAD COLUMN: in a sheet that has a phone column (a places-like sheet), the first column when it is short text (the place's name). Its own estimate per character (px), its widest natural width, and the floor it keeps (about 14 characters whole). */
export const LEAD_CHAR_PX = 8.5;
export const LEAD_MAX_WIDTH = 212;
export const LEAD_FLOOR_PX = 144;
/** Maximum width (px) a phone column may claim so long formatted numbers never stretch the grid. */
export const PHONE_MAX_WIDTH = 220;

/** Arabic-Indic and Persian digits as ASCII digits; every other character is kept. Code-point arithmetic, no Arabic regex. */
export function asciiDigitsOf(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x660 && c <= 0x669) out += String(c - 0x660);
    else if (c >= 0x6f0 && c <= 0x6f9) out += String(c - 0x6f0);
    else out += ch;
  }
  return out;
}

/** True when a single non-empty cell looks like a phone number (digits of any script, spaces, +, -, parentheses, 7-16 digits). */
export function isPhoneValue(v: string): boolean {
  const t = asciiDigitsOf(v.trim());
  if (!t || !PHONE_CHARS_RE.test(t)) return false;
  const digits = t.replace(/\D/g, "").length;
  return digits >= PHONE_MIN_DIGITS && digits <= PHONE_MAX_DIGITS;
}

/** True when at least PHONE_SHARE of the non-empty visible values are phones (never judged by header words). */
export function isPhoneColumn(values: readonly string[]): boolean {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  return filled.length > 0 && filled.filter(isPhoneValue).length / filled.length >= PHONE_SHARE;
}

/** This render's phone verdict for one column: only latin or short columns can be phones (a number, date, link, id or long column never is). */
export function phoneNowOf(kind: ColKind, values: readonly string[]): boolean {
  return (kind === "latin" || kind === "short") && isPhoneColumn(values);
}

/** Phone flags per column, and what they were judged for. */
export interface PhoneMemo { key: string; flags: boolean[] }
/** A column flagged phone stays phone while the sheet stays the same (same key and column count); another sheet starts fresh. */
export function nextPhoneFlags(prev: PhoneMemo | null, key: string, current: readonly boolean[]): PhoneMemo {
  if (!prev || prev.key !== key || prev.flags.length !== current.length) return { key, flags: [...current] };
  return { key, flags: current.map((f, i) => f || prev.flags[i]) };
}

/** THE SHEET'S MEMO KEY: mission, stage and headers. A different mission, stage or header list starts the width and phone memos fresh. */
export const memoKeyOf = (missionId: string | undefined, stageKey: string | undefined, headers: readonly string[]): string =>
  `${missionId ?? ""}\u0001${stageKey ?? ""}\u0001${headers.join("\u0001")}`;

/** A column's floor: its kind's floor or its header, whichever is wider, never above its natural width `base`. Numbers, empty columns, and phone columns never shrink. */
export function colFloorWidth(kind: ColKind, h: string, base: number, phone = false, lead = false): number {
  if (kind === "number" || kind === "emptycol" || phone) return base;
  if (lead) return Math.min(base, Math.max(LEAD_FLOOR_PX, headerFloorWidth(h)));
  return Math.min(base, Math.max(KIND_FLOOR[kind], headerFloorWidth(h)));
}

/** The longest value seen so far per column, and what it was measured for. */
export interface MaxLensMemo { key: string; lens: number[] }
/** A column's measured length only GROWS while the sheet stays the same (same key, same column count); another sheet or other headers start fresh (narrow). */
export function nextMaxLens(prev: MaxLensMemo | null, key: string, current: readonly number[]): MaxLensMemo {
  if (!prev || prev.key !== key || prev.lens.length !== current.length) return { key, lens: [...current] };
  return { key, lens: current.map((n, i) => Math.max(n, prev.lens[i])) };
}

/**
 * THE OVERFLOW CUE (a grid wider than its panel, DT-20261213-grid-1280): which side of the horizontally scrolling box still hides columns. The grid is RTL: scrollLeft is 0 at rest (the
 * first column at the right edge) and goes negative towards the left. `right`: columns are scrolled out at the right edge; `left`: columns still wait at the left edge. A gap of EDGE_EPS_PX
 * or less (sub-pixel rounding) is no gap.
 */
export const EDGE_EPS_PX = 2;
export interface HiddenEdges { left: boolean; right: boolean }
export function hiddenEdgesOf(scrollLeft: number, scrollWidth: number, clientWidth: number): HiddenEdges {
  const max = Math.max(0, scrollWidth - clientWidth);
  const off = Math.min(max, Math.abs(scrollLeft));
  return { right: off > EDGE_EPS_PX, left: max - off > EDGE_EPS_PX };
}
/** How far one press of the «more columns» button scrolls: 60 % of the box, at least 120 px. */
export const scrollStepOf = (clientWidth: number): number => Math.max(120, Math.round(clientWidth * 0.6));
