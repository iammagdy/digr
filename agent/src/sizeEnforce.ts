import { normalizeDigits } from "../../src/lib/arabicDigits";
import { CONDITION_KIND_OF_FILTER } from "../../src/lib/agentMission/refusal";
import { placeEntry, placeKeysOfValues } from "../../src/lib/agentMission/places";
import type { ConditionInputs } from "../../src/lib/treg/catalog";
import { bucketRangeOf, deliveryRecipesOf, overrideSent, sampleContradicts, samplePagesOf, sizeProofOf, valueAtPath, type AskedKind, type SizeCallInfo, type SizeInput, type SizeStage } from "../../src/lib/agentMission/sizeWire";
import type { RequestedCondition } from "./companyPeopleRecovery";
import type { AgentStore } from "./types";
import { DEFAULT_COUNT } from "./llmPlanner/planner";
import { blankQuoteSpans, foldForSpan, quotesLocated, spansOf } from "../../src/lib/agentMission/quoteSpan";
import { bindQuantityDetailed } from "../../src/lib/agentMission/quantity";
import endpointMetadataOverlay from "../../data/treg/endpoint_metadata_overlay.json";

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
export interface SizeCard {
  strict: true;
  ask: SizeAsk | null;
  proofOf: (min: number, max: number) => boolean;
  /** DT-20261202-size-next2: the asked conditions the card cannot confirm (strict size mode only); each gets its own honest line on the face (cardAudit.ts, SD). */
  openConditions?: AskedKind[];
}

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
  inputsOf?: (endpointId: string) => ConditionInputs | null,
): SizeCard | null {
  if (!sizeAskedIn(conditions)) return null;
  const base: SizeCard = { strict: true, ask: sizeAskOf(conditions, said), proofOf: (min, max) => sizeProofOf(stages, { min, max }, markerOf).proven && !sampleContradicts(stages, { min, max }, markerOf, pageOf, callOf) };
  if (!inputsOf) return base;
  return { ...base, openConditions: conditionProofsOf(conditions, stages, inputsOf, markerOf).filter((p) => !p.confirmed).map((p) => p.kind) };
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
  return turns.map((turn) => blankQuoteSpans(String(turn ?? ""), quotes));
}

/** EX1 P0-2 (D-0417, HoCR gate2 r2): the reviewed catalog item noun forms (overlay item_noun_ar) of every size-marked endpoint: the nouns that count the company-size delivery stage (plan.ts
 * stageCountNouns adds the same set to that stage). Catalog data only, no word list. An employee bound («٢٠ موظف») is never named by them. */
const SIZE_STAGE_NOUNS: string = (() => {
  const meta = endpointMetadataOverlay as Record<string, any>;
  const forms = Object.keys(meta).filter((id) => meta[id]?.size_input !== undefined).flatMap((id) => {
    const noun = meta[id]?.item_noun_ar;
    return noun && typeof noun === "object" ? (["singular", "dual", "dual_gen", "plural", "tamyiz"] as const).map((k) => noun[k]).filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  });
  return [...new Set(forms)].join(" ");
})();

/** The count phrase («٢٥ شركة») of a quote that names a count with the size stage's catalog noun: the number token and the word after it, checked by the same binding; null when the quote names none. */
function namedCountPhraseOf(quote: string): string | null {
  if (SIZE_STAGE_NOUNS === "") return null;
  const ref = [{ index: 0, title_ar: SIZE_STAGE_NOUNS, deliver: true }];
  const named = bindQuantityDetailed(quote, ref);
  if (!named || !named.named) return null;
  const tokens = String(quote).trim().split(/\s+/);
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const phrase = `${tokens[i]} ${tokens[i + 1]}`;
    const b = bindQuantityDetailed(phrase, ref);
    if (b && b.named && b.value === named.value) return phrase;
  }
  return null;
}

/** EX1 P0-2: `text` with every located span of `quotes` blanked, then the named company count of each blanked quote put back (only inside what was blanked); every other number of the quote stays blanked. */
function keepNamedCount(text: string, quotes: ReadonlyArray<string>): string {
  const raw = Array.from(text);
  const out = Array.from(blankQuoteSpans(text, quotes));
  for (const q of quotes) {
    const phrase = namedCountPhraseOf(q);
    if (phrase === null) continue;
    const marked = Array.from(blankQuoteSpans(text, [phrase]));
    for (let k = 0; k < raw.length; k += 1) if (marked[k] !== raw[k]) out[k] = raw[k];
  }
  return out.join("");
}

/**
 * DT-20261202-size-next (P07, M3, FIX-1 K1; money): what the plan check needs to keep a size number out of the count, or null. Present whenever a `company_size` quote is stored and the
 * customer's typed turns were read (FIX-1: even when no stored quote is a valid two-number quote).
 * - `numbers`: the digits of EVERY stored size quote plus the bounds of that condition's structured values («51 to 200» → 51, 200);
 * - `maskedWords`: the typed turns with the VALID two-number quotes blanked (M3: a quote that swallowed the count, «١٠ شركات من ٥١ لـ٢٠٠ موظف», never masks); with no valid quote,
 *   the typed turns as they are, and `refuse` = the structured size bounds: a named count equal to one of them may be the size, so it is not taken.
 * - `quotes`: the stored size quotes (trimmed); `perParentWords` (size-next3): the typed turns with every located quote span blanked, [] when a quote is in none of the customer's own words.
 * - `answerPerParentWords` (D-0415): EVERY same-mission answer, oldest first, each with every located quote span blanked, for the per-parent read (the newest answer that states a per-parent
 *   count wins; an answer with no count never erases an earlier one). `answer` may be the single current answer or that ordered list.
 * - `answerWords` (NEXT4, D-0408): the same-mission clarification answer with every located quote span blanked (only when there is an answer) except a quote that swallowed the count (M3, D-0412: two
 *   or more numbers that are not one valid range, «٢٠ شركة من ٣ لـ٢٠ موظف»): that one never blanks, as for `maskedWords`; a word or one-number quote («شركات صغيرة», «الحد الأقصى ٢٠٠ موظف») blanks. The answer is the customer's own word too: a size quote
 *   located in it counts as located (HoCR gate2 r2 P0: «شركات صغيرة» said only in the answer emptied the per-company read of the typed «و٣ مديرين من كل شركة»). Never the chat rewrite.
 */
export function sizeCountOf(conditions: ReadonlyArray<RequestedCondition>, turns: ReadonlyArray<string> | null | undefined, defaultRows: number = DEFAULT_COUNT, answer?: string | ReadonlyArray<string> | null): { numbers: number[]; quotes: string[]; perParentWords: string[]; answerWords?: string; answerPerParentWords?: string[]; maskedWords: string[]; defaultRows: number; refuse?: number[] } | null {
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
  const quoteNumbers = [...new Set(quotes.flatMap(digitsOf).filter((n) => Number.isSafeInteger(n) && n > 0))];
  const numbers = [...new Set([...quoteNumbers, ...bounds])];
  // size-next3 (1, D-0389, money): the typed turns with EVERY located size-quote span blanked (number + unit/range as one span), for the per-parent read when the request text does not carry the quotes;
  // a quote located in NO typed turn → no word evidence at all ([]): nothing in the words is read as a per-parent count (the understanding or the proposal stands)
  // NEXT4 (D-0408, money): the customer's own words are the typed turns AND the same-mission answer; each quote must be located in one of them
  // D-0415 (HoCR gate2 r1 P0): EVERY same-mission answer, oldest first (the worker's recorded list, recordMissionAnswer); the newest is the current answer
  const answers = (typeof answer === "string" ? [answer] : [...(answer ?? [])]).filter((a): a is string => typeof a === "string" && a.trim() !== "");
  const own = answers.length > 0 ? answers[answers.length - 1] : null;
  const said = [...turns, ...answers];
  const located = quotes.every((q) => said.some((t) => quotesLocated(String(t ?? ""), [q])));
  const perParentWords = located ? turns.map((t) => blankQuoteSpans(String(t ?? ""), quotes)) : [];
  // D-0415: the per-parent read takes every answer, each with every located quote span blanked (the count read keeps the M3 rule above, on the current answer only)
  // EX1 P0-2 (D-0417): the count reads (answerWords, maskedWords) blank fully, then keep a count the quote names with the size stage's catalog noun («٢٥ شركة بحد أقصى ٢٠ موظف» keeps «٢٥ شركة»)
  const answerWords = own === null ? {} : { answerWords: keepNamedCount(own, quotes.filter((q) => digitsOf(q).length <= 1 || valid.includes(q))), answerPerParentWords: answers.map((a) => blankQuoteSpans(a, quotes)) };
  if (valid.length > 0) return { numbers, quotes, perParentWords, ...answerWords, maskedWords: turns.map((t) => keepNamedCount(String(t ?? ""), valid)), defaultRows };
  return { numbers, quotes, perParentWords, ...answerWords, maskedWords: [...turns], defaultRows, refuse: bounds };
}

/** DT-20261202-size-next (S2, F-N7): the other condition kinds the customer asked (place, industry, city), from the stored condition KEYS whatever their values (a located condition with no resolved value still needs the input). */
export function sizeKindsOf(conditions: ReadonlyArray<RequestedCondition>): AskedKind[] {
  const kinds = conditions.map((c) => CONDITION_KIND_OF_FILTER[c.key] as string | undefined).filter((k): k is AskedKind => k === "location" || k === "industry" || k === "city");
  return [...new Set(kinds)];
}

export type ConditionWhy = "confirmed" | "undeclared" | "missing" | "wrong_type" | "value_mismatch" | "unresolved" | "no_customer_value" | "no_recipe" | "query_override";
export interface ConditionProof { kind: AskedKind; confirmed: boolean; why: ConditionWhy }

/**
 * DT-20261202-size-next2 RC1-proof (A2 + G2): each asked location/city/industry is CONFIRMED only when EVERY delivery recipe (primary, engine.sources, engine.alternatives) sends, at the
 * endpoint's DECLARED path (catalog condition_inputs), a value of the declared type whose every value matches the customer's stored values. Before any comparison, the same
 * whole-query override check as the size proof (`overrideSent` over the recipe endpoint's reviewed size-marker overrides, e.g. a seeded next_token): if it fires, every condition of
 * that recipe is unconfirmed (no catalog entry marks an override as size-only today, so every fired override counts). Fail closed: anything unproven is not confirmed.
 */
export function conditionProofsOf(
  conditions: ReadonlyArray<RequestedCondition>,
  stages: ReadonlyArray<SizeStage>,
  inputsOf: (endpointId: string) => ConditionInputs | null,
  markerOf: (endpointId: string) => SizeInput | null,
): ConditionProof[] {
  const kinds = sizeKindsOf(conditions);
  const recipes = deliveryRecipesOf(stages);
  const fold = (v: string): string => v.normalize("NFKC").toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
  const customerValues = (kind: AskedKind): string[] =>
    conditions.filter((c) => CONDITION_KIND_OF_FILTER[c.key] === kind).flatMap((c) => (Array.isArray(c.values) ? c.values : [])).map((v) => String(v ?? "").trim()).filter(Boolean);
  return kinds.map((kind): ConditionProof => {
    const wanted = customerValues(kind);
    if (wanted.length === 0) return { kind, confirmed: false, why: "no_customer_value" };
    if (recipes.length === 0) return { kind, confirmed: false, why: "no_recipe" };
    // the customer's places as keys of the existing place table
    const wantedKeys = placeKeysOfValues(wanted);
    const wantedCountries = new Set(wantedKeys.map((k) => placeEntry(k)?.country).filter((c): c is string => Boolean(c)));
    const wantedCities = new Set(wantedKeys.filter((k) => placeEntry(k)?.kind === "city"));
    for (const r of recipes) {
      if (overrideSent(r.params, markerOf(r.endpointId)?.overrides)) return { kind, confirmed: false, why: "query_override" };
      const input = inputsOf(r.endpointId)?.[kind];
      if (!input) return { kind, confirmed: false, why: "undeclared" };
      const got = valueAtPath(r.params, input.path);
      if (got === undefined || got === null || got === "" || (Array.isArray(got) && got.length === 0)) return { kind, confirmed: false, why: "missing" };
      const sent = input.value_type === "string_list"
        ? (Array.isArray(got) && got.every((x) => typeof x === "string" && x.trim() !== "") ? (got as string[]) : null)
        : (typeof got === "string" && got.trim() !== "" ? [got] : null);
      if (!sent) return { kind, confirmed: false, why: "wrong_type" };
      if (kind === "industry") {
        const want = new Set(wanted.map(fold));
        if (!sent.every((v) => want.has(fold(v)))) return { kind, confirmed: false, why: "value_mismatch" };
        continue;
      }
      // location / city: every sent value must resolve in the place table (subset rule, per value)
      for (const v of sent) {
        const keys = placeKeysOfValues([v]);
        if (keys.length === 0) return { kind, confirmed: false, why: "unresolved" };
        const ok = kind === "location"
          ? keys.every((k) => { const c = placeEntry(k)?.country; return Boolean(c) && wantedCountries.has(c!); })
          : keys.every((k) => placeEntry(k)?.kind === "city" && wantedCities.has(k));
        if (!ok) return { kind, confirmed: false, why: "value_mismatch" };
      }
    }
    return { kind, confirmed: true, why: "confirmed" };
  });
}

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
