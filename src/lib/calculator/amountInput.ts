import { normalizeDigits, toArabicDigits } from "../arabicDigits";
import { foldSeparatorMarks } from "../arabicNormalize";

/**
 * What a visitor types in the calculator's budget box, in one place (screen and tests). Digits may be Latin, Arabic-Indic or Persian; «.» and «٫» are the
 * decimal mark; «,» and «٬» group thousands and are ignored; every other character (letters, spaces, currency words) is ignored. This only reads what was
 * typed: the price is still worked out by the same functions from the number it returns (egpToPoints, then the server price route).
 */
export const AMOUNT_MAX_INTEGER_DIGITS = 7;
export const AMOUNT_MAX_FRACTION_DIGITS = 2;
/** The most points the price route takes for an amount (its own MAX_PARAM_INT, pinned equal by a test); the screen refuses a larger amount itself instead of sending a call that answers 400. */
export const AMOUNT_MAX_POINTS = 10_000_000;
/** What the box lets a visitor type before it stops taking digits (a typing limit only: an amount above AMOUNT_MAX_INTEGER_DIGITS is refused, never cut). */
export const AMOUNT_MAX_TYPED_DIGITS = 20;

const MINUS_SIGNS = /^\s*[-−‐-―]/;

function foldAmount(raw: string): string {
  return foldSeparatorMarks(normalizeDigits(String(raw ?? "")));
}

/** The text the box shows: Arabic-Indic digits, «٫» as the only decimal mark, no grouping marks, at most 2 fraction digits. Whole digits are shown as typed (up to the typing limit) so an oversized amount is seen and refused, never silently cut. A leading minus is kept so the box says why the amount is refused. */
export function sanitizeAmountInput(raw: string): string {
  const folded = foldAmount(raw);
  const parts = folded.replace(/[^0-9.]/g, "").split(".");
  const kept = parts.map((part, i) => part.slice(0, i === 0 ? AMOUNT_MAX_TYPED_DIGITS : AMOUNT_MAX_FRACTION_DIGITS)).join(".");
  return `${MINUS_SIGNS.test(folded) ? "-" : ""}${toArabicDigits(kept).replace(/\./g, "٫")}`;
}

/** The amount in EGP as a finite number ≥ 0, or null for an entry that is not an amount (empty, no digits, negative, more than one decimal mark, more than 7 whole digits). */
export function parseAmountInput(raw: string): number | null {
  const folded = foldAmount(raw);
  if (MINUS_SIGNS.test(folded)) return null;
  const parts = folded.replace(/[^0-9.]/g, "").split(".");
  if (parts.length > 2) return null;
  const whole = parts[0].replace(/^0+(?=\d)/, "");
  if (whole.length > AMOUNT_MAX_INTEGER_DIGITS) return null;
  const fraction = (parts[1] ?? "").slice(0, AMOUNT_MAX_FRACTION_DIGITS);
  if (!whole && !fraction) return null;
  const value = Number(`${whole || "0"}.${fraction || "0"}`);
  return Number.isFinite(value) ? value : null;
}

/** True for a well-formed, non-negative amount whose whole part is over AMOUNT_MAX_INTEGER_DIGITS: parseAmountInput refuses it, and the screen then says «too large» instead of «write more than zero». Negative, malformed and empty entries are false. */
export function isAmountTooLarge(raw: string): boolean {
  const folded = foldAmount(raw);
  if (MINUS_SIGNS.test(folded)) return false;
  const parts = folded.replace(/[^0-9.]/g, "").split(".");
  if (parts.length > 2) return false;
  return parts[0].replace(/^0+(?=\d)/, "").length > AMOUNT_MAX_INTEGER_DIGITS;
}

/** The text the target-count box shows: a whole number, Arabic-Indic digits, at most 7 digits. A decimal mark ends the number, every other character is ignored (same reading as parseTopupPointsInput). */
export function sanitizeCountInput(raw: string): string {
  const whole = foldAmount(raw).split(".")[0];
  return toArabicDigits(whole.replace(/\D/g, "").slice(0, AMOUNT_MAX_INTEGER_DIGITS));
}
