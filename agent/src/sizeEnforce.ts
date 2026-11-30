import { normalizeDigits } from "../../src/lib/arabicDigits";
import { CONDITION_KIND_OF_FILTER } from "../../src/lib/agentMission/refusal";
import { sizeProofOf, type SizeInput, type SizeStage } from "../../src/lib/agentMission/sizeWire";
import type { RequestedCondition } from "./companyPeopleRecovery";
import { foldForSpan } from "./llmPlanner/planner";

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
  if (folded.length < 2 || !said.map(foldForSpan).join("\u0001").includes(folded)) return null;
  const nums = (normalizeDigits(quote).match(/\d+/g) ?? []).map(Number);
  if (nums.length !== 2 || !nums.every((n) => Number.isSafeInteger(n) && n > 0) || nums[0] === nums[1]) return null;
  return { quote, min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]) };
}

/** Whether the stored conditions hold a size identity at all (a located quote or the D-0327 placeholder): the card then runs in strict size mode (A1). */
export const sizeAskedIn = (conditions: ReadonlyArray<RequestedCondition>): boolean => conditions.some((c) => isSizeKey(c.key));

/** What the card audit needs in strict size mode: the customer's range when A2 gives one, and the deterministic proof of a range over every recipe of the final plan. */
export interface SizeCard { strict: true; ask: SizeAsk | null; proofOf: (min: number, max: number) => boolean }

export function sizeCardOf(conditions: ReadonlyArray<RequestedCondition>, said: ReadonlyArray<string>, stages: ReadonlyArray<SizeStage>, markerOf: (endpointId: string) => SizeInput | null): SizeCard | null {
  if (!sizeAskedIn(conditions)) return null;
  return { strict: true, ask: sizeAskOf(conditions, said), proofOf: (min, max) => sizeProofOf(stages, { min, max }, markerOf).proven };
}
