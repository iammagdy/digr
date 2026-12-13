/**
 * DT-20261213-reviews-few P0-2: THE ONE «written by its author» predicate. The planning judge input, the planning counts and ingest all call this, and nothing else.
 * A row is written when its mapped `text` column (the author's body) is a string with a visible character.
 * Never the title, never another column, never a number or an object turned into text: a star-only review whose row carries the place's title, or an owner's reply, is NOT written.
 */
export const WRITTEN_BODY_KEY = "text";
export function hasWrittenBody(row: Readonly<Record<string, unknown>>): boolean {
  const v = row[WRITTEN_BODY_KEY];
  return typeof v === "string" && v.replace(/[\s\u200B-\u200F\u2060\uFEFF]/g, "") !== "";
}
