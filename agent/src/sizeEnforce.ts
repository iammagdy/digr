import { normalizeDigits } from "../../src/lib/arabicDigits";
import { CONDITION_KIND_OF_FILTER } from "../../src/lib/agentMission/refusal";
import { bucketRangeOf, sampleContradicts, samplePagesOf, sizeProofOf, type SizeCallInfo, type SizeInput, type SizeStage } from "../../src/lib/agentMission/sizeWire";
import type { RequestedCondition } from "./companyPeopleRecovery";
import type { AgentStore } from "./types";
import { foldForSpan, spansOf } from "./llmPlanner/planner";

/**
 * D-0371 SIZE ENFORCEMENT (DT-20261130-size-enforce), provenance (A2). The range is read ONLY from the located quote of the ONE `company_size` condition the
 * conditions call stated (stored with the hand-over): the quote must still be in the customer's own words and hold exactly two different positive whole numbers.
 * The D-0327 stop placeholder (no quote) never triggers anything; one-sided, ambiguous or several size quotes give nothing. No words are read, only digits.
 */
export interface SizeAsk { quote: string; min: number; max: number }

const isSizeKey = (key: string): boolean => CONDITION_KIND_OF_FILTER[key] === "company_size";

export function sizeAskOf(conditions: ReadonlyArray<RequestedCondition>, said: ReadonlyArray<string>): SizeAsk | null {
  const quotes = conditions.filter((c) => isSizeKey(c.key) && typeof c.said === "string" && c.said.trim() !== "").map((c) => (c.said as string).trim());
  const distinct = [...new Map(quotes.map((q) => [foldForSpan(q).trim(), q])).values()];
  if (distinct.length !== 1) return null;
  const quote = distinct[0];
  const folded = foldForSpan(quote).trim();
  // D-0371 FIX-1 (F2): located as a WHOLE numeric span only (the shared planner locator: never inside a longer digit run at either end)
  if (folded.length < 2 || spansOf(said.map(foldForSpan).join("\u0001"), quote).length === 0) return null;
  const nums = (normalizeDigits(quote).match(/\d+/g) ?? []).map(Number);
  if (nums.length !== 2 || !nums.every((n) => Number.isSafeInteger(n) && n > 0) || nums[0] === nums[1]) return null;
  const min = Math.min(nums[0], nums[1]);
  const max = Math.max(nums[0], nums[1]);
  // D-0371 FIX-1 F3: the range must agree with the conditions call's own values for that condition (no direction words are read)
  const values = conditions.filter((c) => isSizeKey(c.key) && typeof c.said === "string" && foldForSpan(c.said).trim() === folded).flatMap((c) => c.said_values ?? []);
  return valuesFormRange(values, min, max) ? { quote, min, max } : null;
}

/** A value label of the size vocabulary as a closed range: the existing bucket grammar (sizeWire.ts bucketRangeOf), with the vocabulary's «A to B» spelling read as «A-B». */
const valueRangeOf = (value: string): { lo: number; hi: number | null } | null => bucketRangeOf(normalizeDigits(value).replace(/,/g, "").replace(/\s+to\s+/gi, "-"));

/** Whether the values form ONE contiguous closed range [min, max]: every value a closed range, no hole, no open bucket, ends equal to the quote's two numbers. No values → false. */
export function valuesFormRange(values: ReadonlyArray<string>, min: number, max: number): boolean {
  if (values.length === 0) return false;
  const ranges = values.map(valueRangeOf);
  if (ranges.some((r) => r === null || r.hi === null)) return false;
  const sorted = (ranges as Array<{ lo: number; hi: number }>).sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  if (sorted[0].lo !== min) return false;
  let reach = sorted[0].hi;
  for (const r of sorted.slice(1)) { if (r.lo > reach + 1) return false; reach = Math.max(reach, r.hi); }
  return reach === max;
}

/** Whether the stored conditions hold a size identity at all (a located quote or the D-0327 placeholder): the card then runs in strict size mode (A1). */
export const sizeAskedIn = (conditions: ReadonlyArray<RequestedCondition>): boolean => conditions.some((c) => isSizeKey(c.key));

/** What the card audit needs in strict size mode: the customer's range when A2 gives one, and the deterministic proof of a range over every recipe of the final plan. */
export interface SizeCard { strict: true; ask: SizeAsk | null; proofOf: (min: number, max: number) => boolean }

/**
 * D-0371 FIX-1 (F1): the size is proven only by the exact marked wire on every recipe AND no contradiction in the plan's measured pages (read at the headcount cell the marker declares). The same proof serves every
 * audit outcome (valid, valid-empty, skipped, outage): it never depends on what the audit model listed.
 */
export function sizeCardOf(conditions: ReadonlyArray<RequestedCondition>, said: ReadonlyArray<string>, stages: ReadonlyArray<SizeStage>, markerOf: (endpointId: string) => SizeInput | null, pageOf: (fileId: string) => unknown = () => undefined, callOf: (fileId: string) => SizeCallInfo | undefined = () => undefined): SizeCard | null {
  if (!sizeAskedIn(conditions)) return null;
  return { strict: true, ask: sizeAskOf(conditions, said), proofOf: (min, max) => sizeProofOf(stages, { min, max }, markerOf).proven && !sampleContradicts(stages, { min, max }, markerOf, pageOf, callOf) };
}

/** The measured pages the sample check may read (only of endpoints whose marker declares a headcount cell); the caller loads them once before the card audit. */
export const sizeSampleFilesOf = (stages: ReadonlyArray<SizeStage>, markerOf: (endpointId: string) => SizeInput | null): string[] =>
  [...new Set(samplePagesOf(stages).filter((p) => (p.cited ? p.cited.some((e) => markerOf(e)?.headcount) : markerOf(p.endpointId)?.headcount)).map((p) => p.fileId))];

/** D-0415 (HoCR gate2 r1 P0): the mission row keeps only the CURRENT clarification answer (`answer_text` is replaced by each answer), so the worker records every answer it plans with, in order, in the
 * mission's own folder. Each answer re-queues planning once, so each one is seen; a re-plan with the same current answer adds nothing. Kept: the newest MISSION_ANSWERS_MAX, each one line, clipped.
 * A failed read or write never breaks planning. A failed or untrusted read returns the current answer alone and writes nothing (EX1 P0-1); a failed write returns the list read plus the current
 * answer. Never the chat rewrite. */
export const MISSION_ANSWERS_PATH = "state/answers.json";
export const MISSION_ANSWERS_MAX = 8;
const ANSWER_MAX_CHARS = 1000;
export async function recordMissionAnswer(store: Pick<AgentStore, "getFile" | "putFile">, missionId: string, current: string | null | undefined, log?: (line: string) => void): Promise<string[]> {
  const one = (a: unknown): string => String(a ?? "").replace(/\s+/g, " ").trim().slice(0, ANSWER_MAX_CHARS);
  const now = one(current);
  let earlier: string[] = [];
  // EX1 P0-1 (D-0417, HoCR gate2 r2): only a read the store answered is trusted (null = the store said the file does not exist; text = a {answers: string[]} object). A failed read or an
  // object of another shape is NOT trusted: this run uses the current answer only, read-only, and the stored file is never written (a write after a failed read would erase the saved history)
  let trusted = true;
  try {
    const text = await store.getFile(missionId, MISSION_ANSWERS_PATH);
    if (text !== null && text !== undefined) {
      const v = JSON.parse(text) as { answers?: unknown } | null;
      if (v !== null && typeof v === "object" && Array.isArray(v.answers) && v.answers.every((a) => typeof a === "string")) earlier = (v.answers as string[]).map(one).filter((a) => a !== "");
      else trusted = false;
    }
  } catch { trusted = false; }
  if (!trusted) { log?.(`mission_answers_unread ${missionId}`); return now === "" ? [] : [now]; }
  if (now === "") return earlier.slice(-MISSION_ANSWERS_MAX);
  if (earlier[earlier.length - 1] === now) return earlier.slice(-MISSION_ANSWERS_MAX);
  const answers = [...earlier, now].slice(-MISSION_ANSWERS_MAX);
  try { await store.putFile(missionId, MISSION_ANSWERS_PATH, JSON.stringify({ answers }), "application/json"); } catch { log?.(`mission_answers_unsaved ${missionId}`); }
  return answers;
}
