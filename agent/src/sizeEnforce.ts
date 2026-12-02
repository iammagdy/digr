import { normalizeDigits } from "../../src/lib/arabicDigits";
import { CONDITION_KIND_OF_FILTER } from "../../src/lib/agentMission/refusal";
import { placeEntry, placeKeysOfValues, type PlaceEntry } from "../../src/lib/agentMission/places";
import { bucketRangeOf, deliveryRecipesOf, sampleContradicts, samplePagesOf, sizeProofOf, valueAtPath, type AskedKind, type ConditionInputSpec, type SizeCallInfo, type SizeInput, type SizeStage } from "../../src/lib/agentMission/sizeWire";
import type { RequestedCondition } from "./companyPeopleRecovery";
import { DEFAULT_COUNT, foldForSpan, spansOf } from "./llmPlanner/planner";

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
export interface SizeCard { strict: true; ask: SizeAsk | null; proofOf: (min: number, max: number) => boolean; openConditions?: AskedKind[] }

/**
 * D-0371 FIX-1 (F1): the size is proven only by the exact marked wire on every recipe AND no contradiction in the plan's measured pages (read at the headcount cell the marker declares). The same proof serves every
 * audit outcome (valid, valid-empty, skipped, outage): it never depends on what the audit model listed.
 */
export function sizeCardOf(
  conditions: ReadonlyArray<RequestedCondition>,
  said: ReadonlyArray<string>,
  stages: ReadonlyArray<SizeStage>,
  markerOf: (endpointId: string) => SizeInput | null,
  pageOf: (fileId: string) => unknown = () => undefined,
  callOf: (fileId: string) => SizeCallInfo | undefined = () => undefined,
  inputsOf?: (endpointId: string) => Partial<Record<AskedKind, ConditionInputSpec>> | null,
): SizeCard | null {
  if (!sizeAskedIn(conditions)) return null;
  const openConditions = inputsOf
    ? conditionProofsOf(conditions, stages, inputsOf, undefined, markerOf).filter((p) => !p.confirmed).map((p) => p.kind)
    : undefined;
  return {
    strict: true,
    ask: sizeAskOf(conditions, said),
    proofOf: (min, max) => sizeProofOf(stages, { min, max }, markerOf).proven && !sampleContradicts(stages, { min, max }, markerOf, pageOf, callOf),
    ...(openConditions !== undefined ? { openConditions } : {}),
  };
}

/** The measured pages the sample check may read (only of endpoints whose marker declares a headcount cell); the caller loads them once before the card audit. */
export const sizeSampleFilesOf = (stages: ReadonlyArray<SizeStage>, markerOf: (endpointId: string) => SizeInput | null): string[] =>
  [...new Set(samplePagesOf(stages).filter((p) => (p.cited ? p.cited.some((e) => markerOf(e)?.headcount) : markerOf(p.endpointId)?.headcount)).map((p) => p.fileId))];

/**
 * DT-20261202-size-next E1 (P07a): the customer's typed turns with every located span of the size quotes blanked (spaces of the same length), so the count reader never reads a
 * number of the size range as the count of items. The span is located on the folded text by the shared digit-boundary locator and mapped back to the raw turn by folding prefixes
 * (the fold drops marks and collapses spaces, so it is not length-preserving). No words are read.
 */
export function maskedSizeTurns(turns: ReadonlyArray<string>, quotes: ReadonlyArray<string>): string[] {
  const firstIndex = (lo: number, hi: number, hit: (i: number) => boolean): number => {
    while (lo < hi) { const mid = (lo + hi) >> 1; if (hit(mid)) hi = mid; else lo = mid + 1; }
    return lo;
  };
  return turns.map((turn) => {
    const text = String(turn ?? "");
    const chars = Array.from(text);
    const folded = foldForSpan(text);
    const foldedLen = (n: number): number => foldForSpan(chars.slice(0, n).join("")).length;
    const out = [...chars];
    for (const quote of quotes) {
      for (const [s, e] of spansOf(folded, quote)) {
        const from = firstIndex(0, chars.length, (i) => foldedLen(i + 1) > s);
        const to = firstIndex(0, chars.length, (j) => foldedLen(j) >= e);
        for (let k = from; k < Math.max(from, to); k += 1) out[k] = " ";
      }
    }
    return out.join("");
  });
}

/**
 * DT-20261202-size-next (P07, M3, FIX-1 K1; money): what the plan check needs to keep a size number out of the count, or null. Present whenever a `company_size` quote is stored and the
 * customer's typed turns were read (FIX-1: even when no stored quote is a valid two-number quote).
 * - `numbers`: the digits of EVERY stored size quote plus the bounds of that condition's structured values («51 to 200» → 51, 200);
 * - `maskedWords`: the typed turns with the VALID two-number quotes blanked (M3: a quote that swallowed the count, «١٠ شركات من ٥١ لـ٢٠٠ موظف», never masks); with no valid quote,
 *   the typed turns as they are, and `refuse` = the structured size bounds: a named count equal to one of them may be the size, so it is not taken.
 */
export function sizeCountOf(conditions: ReadonlyArray<RequestedCondition>, turns: ReadonlyArray<string> | null | undefined, defaultRows: number = DEFAULT_COUNT): { numbers: number[]; maskedWords: string[]; defaultRows: number; refuse?: number[] } | null {
  if (!turns || turns.length === 0) return null;
  const size = conditions.filter((c) => isSizeKey(c.key) && typeof c.said === "string" && c.said.trim() !== "");
  if (size.length === 0) return null;
  const digitsOf = (text: string): number[] => (normalizeDigits(text).match(/\d+/g) ?? []).map(Number);
  const quotes = size.map((c) => (c.said as string).trim());
  const valid = quotes.filter((q) => {
    const nums = digitsOf(q);
    return nums.length === 2 && nums.every((n) => Number.isSafeInteger(n) && n > 0) && nums[0] !== nums[1];
  });
  const bounds = [...new Set(size.flatMap((c) => [...(c.values ?? []), ...(c.said_values ?? [])]).map(valueRangeOf).flatMap((r) => (r ? [r.lo, ...(r.hi === null ? [] : [r.hi])] : [])))];
  const numbers = [...new Set([...quotes.flatMap(digitsOf).filter((n) => Number.isSafeInteger(n) && n > 0), ...bounds])];
  if (valid.length > 0) return { numbers, maskedWords: maskedSizeTurns(turns, valid), defaultRows };
  return { numbers, maskedWords: [...turns], defaultRows, refuse: bounds };
}

/** DT-20261202-size-next (S2, F-N7): the other condition kinds the customer asked (place, industry, city), from the stored condition KEYS whatever their values (a located condition with no resolved value still needs the input). */
export function sizeKindsOf(conditions: ReadonlyArray<RequestedCondition>): AskedKind[] {
  const kinds = conditions.map((c) => CONDITION_KIND_OF_FILTER[c.key] as string | undefined).filter((k): k is AskedKind => k === "location" || k === "industry" || k === "city");
  return [...new Set(kinds)];
}

export type ConditionProofWhy = "confirmed" | "undeclared" | "missing" | "wrong_type" | "value_mismatch" | "unresolved" | "no_customer_value" | "no_recipe";
export interface ConditionProof { kind: AskedKind; confirmed: boolean; why: ConditionProofWhy }

const normIndustry = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const sameOverrideVal = (a: unknown, b: unknown): boolean => a === b;

/**
 * DT-20261202-size-next2 (RC1-proof, A2, CTO G2): deterministic proof of each asked non-size condition across EVERY delivery recipe.
 * Every recipe must declare the kind, send a non-empty value of the declared type, pass whole-query override checks (G2), and send only values matching the customer's stored values (subset rule).
 */
export function conditionProofsOf(
  conditions: ReadonlyArray<RequestedCondition>,
  stages: ReadonlyArray<SizeStage>,
  inputsOf: (endpointId: string) => Partial<Record<AskedKind, ConditionInputSpec>> | null,
  places: { keysOf: (values: ReadonlyArray<unknown>) => string[]; entryOf: (key: string) => PlaceEntry | null } = { keysOf: placeKeysOfValues, entryOf: placeEntry },
  markerOf?: (endpointId: string) => SizeInput | null,
): ConditionProof[] {
  const kinds = sizeKindsOf(conditions);
  const recipes = deliveryRecipesOf(stages);
  return kinds.map((kind): ConditionProof => {
    const customerValues = conditions
      .filter((c) => CONDITION_KIND_OF_FILTER[c.key] === kind)
      .flatMap((c) => c.values ?? [])
      .map((v) => String(v ?? "").trim())
      .filter(Boolean);
    if (customerValues.length === 0) return { kind, confirmed: false, why: "no_customer_value" };
    if (recipes.length === 0) return { kind, confirmed: false, why: "no_recipe" };

    const custIndustries = kind === "industry" ? new Set(customerValues.map(normIndustry)) : null;
    const custCountries = kind === "location"
      ? new Set(places.keysOf(customerValues).map((k) => places.entryOf(k)?.country).filter((c): c is string => Boolean(c)))
      : null;
    const custCityKeys = kind === "city"
      ? new Set(places.keysOf(customerValues).filter((k) => places.entryOf(k)?.kind === "city"))
      : null;

    for (const recipe of recipes) {
      const overrides = (markerOf?.(recipe.endpointId)?.overrides ?? []).filter((o) => !(o as { size_only?: boolean }).size_only);
      if (overrides.some((o) => { const got = valueAtPath(recipe.params, o.path); return got !== undefined && !o.allowed.some((a) => sameOverrideVal(got, a)); })) {
        return { kind, confirmed: false, why: "value_mismatch" };
      }
      const spec = inputsOf(recipe.endpointId)?.[kind];
      if (!spec) return { kind, confirmed: false, why: "undeclared" };
      const got = valueAtPath(recipe.params, spec.path);
      if (got === undefined || got === null) return { kind, confirmed: false, why: "missing" };
      let sentValues: string[];
      if (spec.value_type === "string_list") {
        if (!Array.isArray(got)) return { kind, confirmed: false, why: "wrong_type" };
        if (got.length === 0) return { kind, confirmed: false, why: "missing" };
        if (!got.every((x) => typeof x === "string" && x.trim() !== "")) return { kind, confirmed: false, why: "wrong_type" };
        sentValues = got.map((x) => x.trim());
      } else {
        if (typeof got !== "string") return { kind, confirmed: false, why: "wrong_type" };
        if (got.trim() === "") return { kind, confirmed: false, why: "missing" };
        sentValues = [got.trim()];
      }

      if (kind === "industry") {
        if (!sentValues.every((sv) => custIndustries!.has(normIndustry(sv)))) return { kind, confirmed: false, why: "value_mismatch" };
      } else if (kind === "location") {
        for (const sv of sentValues) {
          const keys = places.keysOf([sv]);
          if (keys.length === 0) return { kind, confirmed: false, why: "unresolved" };
          if (!keys.every((k) => { const e = places.entryOf(k); return e !== null && custCountries!.has(e.country); })) {
            return { kind, confirmed: false, why: "value_mismatch" };
          }
        }
      } else {
        for (const sv of sentValues) {
          const keys = places.keysOf([sv]);
          if (keys.length === 0) return { kind, confirmed: false, why: "unresolved" };
          if (!keys.every((k) => { const e = places.entryOf(k); return e !== null && e.kind === "city" && custCityKeys!.has(k); })) {
            return { kind, confirmed: false, why: "value_mismatch" };
          }
        }
      }
    }
    return { kind, confirmed: true, why: "confirmed" };
  });
}
