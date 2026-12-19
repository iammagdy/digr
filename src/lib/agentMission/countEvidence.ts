import { createHash } from "node:crypto";
import { AGENT_MAX_DELIVERED_ROWS } from "./constants";
import { formatAr } from "../arabicDigits";
import { GENERIC_ITEM_NOUN } from "./itemNoun";
import { wholeWordNumber } from "./numberWords";
import { foldAlefForms, foldAlefMaqsura, foldArabicComma, foldDigits, foldSeparatorMarks, foldTaMarbuta, isArabicComma, isArabicQuestionMark, removeGroupingMarks, stripHarakatDaggerTatweel, trimEdges } from "../arabicNormalize";

/**
 * DT-20261205-size-one-pr (D-0452, D-0468): THE COUNT OF COMPANIES (and of the people of each company) IS PROVEN OR CONFIRMED, NEVER GUESSED. Pure.
 * A count reaches a company send, a plan or a hold only when
 *   (a) EVIDENCE: the customer's words hold exactly ONE number in total, it sits directly before the CATALOG's company noun, and the model's value (and quote) agree; or
 *   (b) CONFIRMATION: the customer answered our one code-built count question (a tap on the exact option we printed, or a typed reply of the exact shape §D-0468 3).
 * Everything else is the count question. No number words, no unit words, no provider names: the only nouns are the catalog's own (`item_noun_ar`) and the labels our own question printed.
 */

export interface NounForms { singular: string; dual: string; dual_gen: string; plural: string; tamyiz: string; aliases?: string[] }
export interface PersonLabel { singular: string; plural: string; forms: string[] }
/** The company noun the customer copy prints when the catalog gives none (display only, never evidence: COPY.md). */
/** The joiner our open combined question prints between its two counts («… شركة وكام …»); a typed pair may use it between the two slots. A single display constant, not a word list. */
export const PAIR_JOINER_AR = "و";
export const COMPANY_DISPLAY_NOUN: NounForms = { singular: "شركة", dual: "شركتان", dual_gen: "شركتين", plural: "شركات", tamyiz: "شركة" };
/** The people label when no safe role noun is known (COPY.md). */
export const PERSON_DISPLAY_LABEL: PersonLabel = { singular: "شخص", plural: "أشخاص", forms: ["شخص", "أشخاص", "شخصين", "شخصان", "شخصًا"] };
/** The company count offered when the customer gave no number at all (shown in the question, never applied without the tap). */
export const ABSENT_COUNT_PROPOSAL = 20;
/** The count questions one request may get (taps, typed retries and over-limit retries together); one more ends the request honestly with nothing held. */
export const COUNT_QUESTIONS_MAX = 2;

// ---- folding (orthography only) -------------------------------------------------------------------------------------------------------------------------
export function foldForCount(s: string): string {
  // the one normaliser's orthography folds (design guard D-0228/D-0232: no Arabic character class outside src/lib/arabicNormalize.ts): digits, the Arabic decimal/thousands marks,
  // harakat + dagger alef + tatweel, alef forms, alef maqsura, ta marbuta
  return foldTaMarbuta(foldAlefMaqsura(foldAlefForms(stripHarakatDaggerTatweel(foldSeparatorMarks(foldDigits(String(s ?? "")))))));
}
const LOOSE = /\d{1,3}(?:,\d{3})+(?!\d)|\d+/g;
const STRICT = /(?<![\p{L}\p{N}.,\/+\-–—])(\d{1,3}(?:,\d{3})+|\d+)(?![.,]\d)(?!\d)/gu;
const GAP = /^[\s()[\]{}«»"'“”‌-‏]{0,4}/u;
const LETTER_AFTER = /^\p{L}/u;
const LETTER_BEFORE = /\p{L}$/u;
const valueOf = (digits: string): number => Number(removeGroupingMarks(digits));
const formsOf = (noun: NounForms): string[] => [...new Set([noun.singular, noun.plural, noun.tamyiz, noun.dual, noun.dual_gen, ...(noun.aliases ?? [])].map(foldForCount).filter((f) => f.length > 0))].sort((a, b) => b.length - a.length);

/** Every number written in digits (a loose scan: «و٣» and «لـ٥٠٠» are numbers). */
export function numbersIn(text: string): Array<{ value: number; index: number; end: number }> {
  const t = foldForCount(text);
  return [...t.matchAll(LOOSE)].map((m) => ({ value: valueOf(m[0]), index: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
}

/** The number written DIRECTLY before a catalog noun form («٢٥ شركة», «٢٥ ( شركة )», «٢٥شركة»): its value and its folded text. */
export function companyHitsIn(text: string, noun: NounForms | null): Array<{ value: number; text: string; index: number; end: number }> {
  if (!noun) return [];
  const t = foldForCount(text);
  const forms = formsOf(noun);
  const out: Array<{ value: number; text: string; index: number; end: number }> = [];
  for (const m of t.matchAll(STRICT)) {
    const after = (m.index ?? 0) + m[0].length;
    const gap = GAP.exec(t.slice(after))?.[0] ?? "";
    const rest = t.slice(after + gap.length);
    const form = forms.find((f) => rest.startsWith(f) && !LETTER_AFTER.test(rest.slice(f.length)));
    if (form) out.push({ value: valueOf(m[1]), text: t.slice(m.index ?? 0, after + gap.length + form.length), index: m.index ?? 0, end: after + gap.length + form.length });
  }
  return out;
}

/** Mentions of the noun not attached to a preceding letter («الشركات», «وشركة» are not mentions). */
export function bareMentionsIn(text: string, noun: NounForms | null): number {
  if (!noun) return 0;
  const t = foldForCount(text);
  const taken: Array<[number, number]> = [];
  for (const f of formsOf(noun)) {
    let i = t.indexOf(f);
    while (i >= 0) {
      const end = i + f.length;
      if (!LETTER_BEFORE.test(t.slice(0, i)) && !LETTER_AFTER.test(t.slice(end)) && !taken.some(([a, b]) => i < b && end > a)) taken.push([i, end]);
      i = t.indexOf(f, i + 1);
    }
  }
  return taken.length;
}

/** The located folded spans of the size words in one folded message. */
function spansIn(t: string, sizeSpans: ReadonlyArray<string>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const s of sizeSpans) {
    const f = foldForCount(s).trim();
    if (!f) continue;
    let i = t.indexOf(f);
    while (i >= 0) { out.push([i, i + f.length]); i = t.indexOf(f, i + 1); }
  }
  return out;
}

/** A count we may plan: a safe integer from 1 to the job limit; a pair also keeps companies × people per company within the limit. Checked BEFORE any confirmation or acceptance. */
export function validCount(n: unknown, per?: unknown): boolean {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > AGENT_MAX_DELIVERED_ROWS) return false;
  if (per === undefined || per === null) return true;
  return typeof per === "number" && Number.isSafeInteger(per) && per >= 1 && n * per <= AGENT_MAX_DELIVERED_ROWS;
}

// ---- the decisions --------------------------------------------------------------------------------------------------------------------------------------
export type CompanyDecision =
  | { kind: "accept"; value: number; by: "evidence" | "confirmed" }
  | { kind: "ask"; candidates: number[]; state: "candidates" | "absent" | "unreadable" };

export interface CompanyCountInput {
  /** The customer's own words only (typed turns read from storage, then their answers); never the chat rewrite. */
  said: ReadonlyArray<string>;
  noun: NounForms | null;
  model: { value: number; quote: string } | null;
  sizeSpans: ReadonlyArray<string>;
  sizeRequest: boolean;
  confirmed: number | null;
  /** p0push2 F1: the counts the planner's structured understanding gives to OTHER items (every step that is not the company root or the people under it: news, posts, reviews…). A number of the
   * customer's words that is one of them, and is not written directly before the company noun, is never offered as a companies count. */
  otherItemCounts?: ReadonlyArray<number>;
}

export function decideCompanyCount(a: CompanyCountInput): CompanyDecision {
  if (a.confirmed !== null && validCount(a.confirmed)) return { kind: "accept", value: a.confirmed, by: "confirmed" };
  const nums: Array<{ value: number; inSize: boolean }> = [];
  const hits: Array<{ value: number; text: string }> = [];
  let mentions = 0;
  for (const msg of a.said) {
    const t = foldForCount(msg);
    const spans = spansIn(t, a.sizeSpans);
    const inSize = (i: number, e: number): boolean => spans.some(([s, f]) => i >= s && e <= f);
    for (const n of numbersIn(msg)) nums.push({ value: n.value, inSize: inSize(n.index, n.end) });
    for (const h of companyHitsIn(msg, a.noun)) if (!inSize(h.index, h.end)) hits.push({ value: h.value, text: h.text });
    mentions += bareMentionsIn(msg, a.noun);
  }
  const model = a.model && Number.isSafeInteger(a.model.value) && a.model.value > 0 ? a.model : null;
  // (a) EVIDENCE (D-0468 2): one number in all the customer's words, directly before the catalog noun, the only mention of the noun, the model's value and quote agree
  if (a.noun && model && nums.length === 1 && hits.length === 1 && hits[0].value === nums[0].value && model.value === hits[0].value
    && foldForCount(model.quote).includes(hits[0].text) && mentions === 1 && validCount(hits[0].value)) {
    return { kind: "accept", value: hits[0].value, by: "evidence" };
  }
  // (b) the question: every number is a candidate; in a size request a number that is not directly before the company noun may be a size and is never offered (COPY: no ready answer with the size number)
  // p0push2 F1: a number the structured understanding gives to another item is that item's count, never a companies candidate (unless the customer wrote it directly before the company noun)
  const other = new Set(a.otherItemCounts ?? []);
  const plain = new Set(nums.filter((n) => !n.inSize && !other.has(n.value)).map((n) => n.value));
  const hitValues = new Set(hits.map((h) => h.value));
  const modelAllowed = model !== null && !(a.sizeRequest && nums.some((n) => n.value === model.value) && !hitValues.has(model.value));
  const ordered = [...hitValues, ...(modelAllowed ? [model!.value] : []), ...(a.sizeRequest ? [] : [...plain])];
  const candidates = [...new Set(ordered)].filter((v) => validCount(v)).slice(0, 3).sort((x, y) => x - y);
  if (candidates.length > 0) return { kind: "ask", candidates, state: "candidates" };
  if (nums.length === 0 && model === null) return { kind: "ask", candidates: [ABSENT_COUNT_PROPOSAL], state: "absent" };
  return { kind: "ask", candidates: [], state: "unreadable" };
}

/** The text right after a number starts with one of the printed people label's forms (the same gap a company hit allows). */
function personFollows(rest: string, person: PersonLabel): boolean {
  const after = rest.slice((GAP.exec(rest)?.[0] ?? "").length);
  return [...new Set(person.forms.map(foldForCount))].some((f) => f.length > 0 && after.startsWith(f) && !LETTER_AFTER.test(after.slice(f.length)));
}

export type PerCompanyDecision = { kind: "accept"; value: number } | { kind: "ask"; proposal: number | null; isDefault: boolean };

/** The people of each company are ALWAYS confirmed (D-0467); the customer's own typed number is the first option, a number found only inside a size span never is. */
export function decidePerCompany(a: { said: ReadonlyArray<string>; model: number | null; sizeSpans: ReadonlyArray<string>; confirmedPer: number | null; companies: number | null; defaultPer: number; person?: PersonLabel | null }): PerCompanyDecision {
  if (a.confirmedPer !== null && validCount(a.companies ?? 1, a.confirmedPer)) return { kind: "accept", value: a.confirmedPer };
  const m = a.model !== null && Number.isSafeInteger(a.model) && a.model > 0 ? a.model : null;
  if (m === null) return { kind: "ask", proposal: validCount(a.companies ?? 1, a.defaultPer) ? a.defaultPer : null, isDefault: true };
  let outside = false;
  let anywhere = false;
  for (const msg of a.said) {
    const spans = spansIn(foldForCount(msg), a.sizeSpans);
    for (const n of numbersIn(msg)) {
      if (n.value !== m) continue;
      anywhere = true;
      if (spans.some(([s, f]) => n.index >= s && n.end <= f)) continue;
      // with the label our question prints known, the typed number counts only directly before it («و٣ مديرين»; «٢٠٠ موظف» under another label is a condition, not people per company)
      if (a.person && !personFollows(foldForCount(msg).slice(n.end), a.person)) continue;
      outside = true;
    }
  }
  const ok = (outside || !anywhere) && validCount(a.companies ?? 1, m);
  return { kind: "ask", proposal: ok ? m : null, isDefault: false };
}

// ---- the question (COPY.md, sha 5ca8f040) ---------------------------------------------------------------------------------------------------------------
export interface CountAsk {
  kind: "company" | "combined";
  /** Gate 2 r2 P0-2: set on a company question only when the planner's structured understanding says the request wants companies only (a combined question is always the pair); missing = unknown. */
  scope?: "companies";
  question_ar: string;
  options_ar: string[];
  /** The values each option confirms, in the order of `options_ar`. */
  values: Array<{ companies: number; per_company: number | null }>;
  open: boolean;
  over_limit: boolean;
  /** The people label this question printed (the only label a typed reply may bind a people count to). */
  person: PersonLabel | null;
  /** The request this question was asked for; a confirmation never carries over to a changed request. */
  request_digest: string;
  /** DT-20261212-r6-followup F-A2 (D-0539): set only on the funded route's smaller offer: the larger count it replaces (the number the customer wrote stays explained after the answer). */
  replaces?: number;
}

const countWord = (n: number, singular: string, plural: string): string => `${formatAr(n)} ${n >= 3 && n <= 10 ? plural : singular}`;
export const companiesAr = (n: number, noun: NounForms | null): string => countWord(n, (noun ?? COMPANY_DISPLAY_NOUN).singular, (noun ?? COMPANY_DISPLAY_NOUN).plural);
export const peopleAr = (n: number, person: PersonLabel): string => `${countWord(n, person.singular, person.plural)} من كل شركة`;
export const requestDigestOf = (requestText: string): string => createHash("sha256").update(foldForCount(requestText).replace(/\s+/g, " ").trim()).digest("hex").slice(0, 32);

export const COUNT_TERMINAL_COMPANY_AR = "الطلب وقف لأن عدد الشركات ما اتأكدش. ما اتخصمش منك أي نقاط.";
export const COUNT_TERMINAL_BOTH_AR = "الطلب وقف لأن الأعداد المطلوبة ما اتأكدتش. ما اتخصمش منك أي نقاط.";

export function countQuestion(a: { company: CompanyDecision; per: PerCompanyDecision | null; noun: NounForms | null; person: PersonLabel | null; requestText: string }): CountAsk {
  const digest = requestDigestOf(a.requestText);
  if (a.per === null) {
    const cands = a.company.kind === "accept" ? [a.company.value] : a.company.candidates;
    if (cands.length === 0) return { kind: "company", question_ar: "عايز كام شركة؟ اكتب العدد بالأرقام.", options_ar: [], values: [], open: true, over_limit: false, person: null, request_digest: digest };
    if (cands.length === 1) {
      const label = companiesAr(cands[0], a.noun);
      return { kind: "company", question_ar: `يناسبك ${label}؟ لو عايز عدد تاني، اكتبه بالأرقام.`, options_ar: [label], values: [{ companies: cands[0], per_company: null }], open: false, over_limit: false, person: null, request_digest: digest };
    }
    return { kind: "company", question_ar: "تقصد كام شركة؟", options_ar: cands.map((c) => companiesAr(c, a.noun)), values: cands.map((c) => ({ companies: c, per_company: null })), open: false, over_limit: false, person: null, request_digest: digest };
  }
  const person = a.person ?? PERSON_DISPLAY_LABEL;
  const per = a.per.kind === "accept" ? a.per.value : a.per.proposal;
  // the per-company number the customer typed is offered in the same option (its own place in the pair), so it is not also a companies candidate
  const companyCands = a.company.kind === "accept" ? [a.company.value] : a.company.candidates.filter((c) => !(a.per!.kind === "ask" && !a.per!.isDefault && c === per));
  const company = companyCands.length === 1 ? companyCands[0] : null;
  if (company !== null && per !== null && validCount(company, per)) {
    const label = `${companiesAr(company, a.noun)}، ${peopleAr(per, person)}`;
    return { kind: "combined", question_ar: `يناسبك ${label}؟ لو الأعداد مختلفة، اكتبها بالأرقام.`, options_ar: [label], values: [{ companies: company, per_company: per }], open: false, over_limit: false, person, request_digest: digest };
  }
  return { kind: "combined", question_ar: `عايز كام شركة وكام ${person.singular} من كل شركة؟ اكتب العددين بالأرقام.`, options_ar: [], values: [], open: true, over_limit: false, person, request_digest: digest };
}

/** The retry when a reply is outside the allowed range (COPY.md r2 additions); the scope (company count or both) stays the same. */
export function overLimitQuestion(prev: Pick<CountAsk, "kind" | "person" | "request_digest" | "scope">): CountAsk {
  return { kind: prev.kind, question_ar: `لازم العدد الإجمالي يكون من ١ لحد ${formatAr(AGENT_MAX_DELIVERED_ROWS)}. اكتب إجابتك تاني بالأرقام.`, options_ar: [], values: [], open: true, over_limit: true, person: prev.person, request_digest: prev.request_digest, ...(prev.kind === "company" && prev.scope === "companies" ? { scope: "companies" as const } : {}) };
}

const squash = (s: string): string => foldForCount(s).replace(/\s+/g, " ").trim();

/**
 * THE CUSTOMER'S ANSWER TO OUR COUNT QUESTION (D-0468 3). A tap: the exact text of one option we printed. A typed reply to a company question: exactly one number. A typed reply to the combined question:
 * exactly two numbers, the second followed by the people label our question printed and our own «من كل شركة»; a number that is only a condition («بحد أقصى ٢٠٠ موظف») never binds. Ranges are checked
 * BEFORE anything is confirmed: a reply outside them is `invalid` (the over-limit retry). Anything else is `none` (asked again).
 */
export function confirmFromAnswer(entry: Pick<CountAsk, "kind" | "options_ar" | "values" | "person"> | null, answer: string | null | undefined): { kind: "none" } | { kind: "invalid" } | { kind: "confirmed"; companies: number; per_company: number | null } {
  if (!entry || typeof answer !== "string" || answer.trim() === "") return { kind: "none" };
  const said = squash(answer);
  const tapped = entry.options_ar.findIndex((o) => squash(o) === said);
  if (tapped >= 0) {
    const v = entry.values[tapped];
    if (!v) return { kind: "none" };
    return validCount(v.companies, v.per_company) ? { kind: "confirmed", companies: v.companies, per_company: v.per_company } : { kind: "invalid" };
  }
  // D-0468 fix 1 (P0-1): a typed reply confirms only in the exact shape we printed, each slot on its own; any other word, a negation, a size or a range confirms nothing (asked again)
  // Gate 2 r2 P0-1: the reply starts with the integer itself (only blanks before it: a decimal or any other mark before or inside the number confirms nothing); sentence punctuation is trimmed only AFTER the integer and its label
  const t = trimEdges(trimEdges(foldArabicComma(foldForCount(answer)).replace(/\s+/g, " "), (ch) => /\s/.test(ch), "start"), (ch) => /[\s.,!?]/.test(ch) || isArabicComma(ch) || isArabicQuestionMark(ch), "end");
  const alt = (forms: string[]): string => forms.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const NUM = "(\\d{1,3}(?:[,٬]\\d{3})+|\\d+)";
  const companyForms = alt(formsOf(COMPANY_DISPLAY_NOUN));
  if (entry.kind === "company") {
    // a bare number, or a number and our printed company noun (B16: «١٠٠ موظف» is a size, never a company count)
    const m = new RegExp(`^${NUM}(?: ?(?:${companyForms}))?$`, "u").exec(t);
    if (!m) {
      // NP-12: the same slot with the number in words («خمس شركات», «شركة واحدة», «عشرين»)
      const w = slotNumber(tokensOfReply(t), formsOf(COMPANY_DISPLAY_NOUN), false);
      if (w === null) return { kind: "none" };
      return validCount(w) ? { kind: "confirmed", companies: w, per_company: null } : { kind: "invalid" };
    }
    const n = valueOf(m[1]);
    return validCount(n) ? { kind: "confirmed", companies: n, per_company: null } : { kind: "invalid" };
  }
  if (!entry.person) return { kind: "none" };
  const pair = (): { kind: "none" } | { kind: "invalid" } | { kind: "confirmed"; companies: number; per_company: number } => {
    const w = wordPair(t, entry.person!);
    if (w === null) return { kind: "none" };
    return validCount(w.companies, w.per) ? { kind: "confirmed", companies: w.companies, per_company: w.per } : { kind: "invalid" };
  };
  // our printed pair: «N <company noun>», then a comma and/or the pair joiner our open question prints, then «M [<the people label our question printed>] من كل شركة»; every slot is checked on its own
  const personForms = alt([...new Set(entry.person.forms.map(foldForCount))].filter((f) => f.length > 0).sort((x, y) => y.length - x.length));
  const tail = alt([foldForCount("من كل شركة")]);
  const first = new RegExp(`^${NUM} ?(?:${companyForms})`, "u").exec(t);
  if (!first) return pair();
  const rest = t.slice(first[0].length);
  const second = new RegExp(`${NUM}(?: ?(?:${personForms}))? ${tail}$`, "u").exec(rest);
  if (!second) return pair();
  // between the slots: nothing but blanks, one comma and at most the joiner (no word, no number)
  const between = rest.slice(0, second.index).replace(/^ ?,? ?/, "").trim();
  if (between !== "" && between !== PAIR_JOINER_AR) return pair();
  const m = [first[0], first[1], second[1]];
  const companies = valueOf(m[1]);
  const per = valueOf(m[2]);
  return validCount(companies, per) ? { kind: "confirmed", companies, per_company: per } : { kind: "invalid" };
}

// ---- NP-13 (D-0661): a plain typed «yes» to OUR one-option count question is the tap of that option (this module holds no word) --------------------------------------------------------------
export type CountConfirmation = { kind: "none" } | { kind: "invalid" } | { kind: "confirmed"; companies: number; per_company: number | null };
/** The most plain-yes words one agreement may be made of («نعم تمام»); a longer reply is not a plain yes. */
const PLAIN_YES_MAX_WORDS = 3;
/** The marks a plain yes may carry around it: blanks, a full stop, a comma, an exclamation mark. A question mark is not one (a «yes?» asks, it does not answer). */
const isReplyMark = (ch: string): boolean => /[\s.,!]/.test(ch) || isArabicComma(ch);
/**
 * True when the WHOLE reply is nothing but plain-yes words and sentence marks. `yes` is the ONE plain-yes reader the worker already has (`CAPABILITY_SCOPE_YES`, runMission.ts), passed in: no word is written here.
 * That reader matches a yes word at the START of a reply and ignores the rest («<yes> بس ٣ شركات» matches), so it is used one word at a time: the match must be ONE word (its other alternative is a two-word
 * phrase of another question), and everything after it must be more yes words, blanks and sentence marks. A number, a «but», a question or a negation after the yes: not a plain yes.
 */
export function isWholeReplyPlainYes(answer: string, yes: RegExp): boolean {
  const reader = new RegExp(yes.source, yes.flags.replace(/[gy]/g, ""));
  let rest = String(answer ?? "");
  let words = 0;
  for (;;) {
    rest = trimEdges(rest, isReplyMark, "start");
    if (rest === "") return words > 0;
    if (words >= PLAIN_YES_MAX_WORDS) return false;
    const m = reader.exec(rest);
    if (!m || m.index !== 0 || /\s/.test(m[0].trim())) return false;
    rest = rest.slice(m[0].length);
    words += 1;
  }
}
/**
 * NP-13 (HoCR G1 P2-1): was the stored question really SHOWN to the customer? `answerForCustomer` clears the mission's `question_ar` on every answer, but `plan_public.question_options` (written with the question when it
 * is sent) stays: it is the chip(s) the customer saw. The stored question counts as shown only when those chips are exactly its own options, so a yes given to an EARLIER question (the new one was stored but its send failed)
 * is never read as the agreement to a question nobody saw. Equal chips print equal numbers: the agreement can only confirm numbers the customer saw.
 */
export function questionWasShown(entry: Pick<CountAsk, "options_ar"> | null, shownOptions: unknown): boolean {
  return entry !== null && Array.isArray(shownOptions) && shownOptions.length === entry.options_ar.length && entry.options_ar.every((o, i) => shownOptions[i] === o);
}
/**
 * A typed plain yes confirms the numbers OUR question printed, only when it printed exactly ONE option (a tap of that option is the same answer): the numbers are the stored option's, never read from the reply.
 * Several options (which one?), no option (the open or over-limit question) or no plain yes confirm nothing here (`none`: the existing path asks again). The range check is the tap's.
 */
export function confirmFromAgreement(entry: Pick<CountAsk, "options_ar" | "values"> | null, answer: string | null | undefined, yes: RegExp): CountConfirmation {
  if (!entry || typeof answer !== "string" || entry.options_ar.length !== 1 || entry.values.length !== 1) return { kind: "none" };
  if (!isWholeReplyPlainYes(answer, yes)) return { kind: "none" };
  const v = entry.values[0];
  return validCount(v.companies, v.per_company) ? { kind: "confirmed", companies: v.companies, per_company: v.per_company } : { kind: "invalid" };
}

// ---- NP-12: the same printed shape, a number in words or our generic people label (no new word list: the one number-word reader, the catalog/printed nouns, our own labels) ----------------------
const DIGITS_TOKEN = /^(?:\d{1,3}(?:,\d{3})+|\d+)$/;
/** The folded reply as tokens; a comma is its own token («٥ شركات، شخص» → [5, شركات, ",", شخص]). */
function tokensOfReply(t: string): string[] {
  return t.replace(/,(?!\d{3}(?!\d))/g, " , ").split(" ").filter((x) => x !== "");
}
/** One number token run: digits (one token) or a whole number in words; else null. */
function numberOfTokens(tokens: ReadonlyArray<string>): number | null {
  if (tokens.length === 0) return null;
  if (tokens.length === 1 && DIGITS_TOKEN.test(tokens[0])) return valueOf(tokens[0]);
  return tokens.some((x) => /\d/.test(x) || x === ",") ? null : wholeWordNumber(tokens.join(" "));
}
/**
 * One slot: exactly ONE number and at most ONE of the allowed noun forms, nothing else: «N», «N <noun>» (digits or words), or «<noun> N» with N in words (the Arabic order of «واحد/اتنين» after the noun).
 * A noun with no number («شخصين», «شركة») is not a stated number: null.
 */
function slotNumber(tokens: ReadonlyArray<string>, nouns: ReadonlyArray<string>, needNoun: boolean): number | null {
  if (tokens.length === 0) return null;
  const isNoun = (x: string | undefined): boolean => x !== undefined && nouns.includes(x);
  if (isNoun(tokens[tokens.length - 1])) {
    const n = numberOfTokens(tokens.slice(0, -1));
    if (n !== null) return n;
  }
  if (isNoun(tokens[0])) {
    const rest = tokens.slice(1);
    if (rest.length > 0 && !(rest.length === 1 && DIGITS_TOKEN.test(rest[0]))) {
      const n = numberOfTokens(rest);
      if (n !== null) return n;
    }
  }
  return needNoun ? null : numberOfTokens(tokens);
}
/** HoCR G1 P2-1: true when the number words that end `left` and the first word of `right` (with the joiner alone, the word after it) read as ONE number. */
function splitsOneNumber(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  const next = right[0] === PAIR_JOINER_AR && right.length > 1 ? `${PAIR_JOINER_AR}${right[1]}` : right[0];
  if (next === undefined) return false;
  for (let j = left.length - 1; j >= 0; j -= 1) {
    const tail = left.slice(j);
    if (wholeWordNumber(tail.join(" ")) === null) continue;
    if (wholeWordNumber([...tail, next].join(" ")) !== null) return true;
  }
  return false;
}
/**
 * The combined reply «<companies slot>[,][ و]<people slot> من كل شركة»: the companies slot must name our company noun; the people slot may name the label our question printed or our generic people label
 * (PERSON_DISPLAY_LABEL, the label our own question prints when no role is known). Every split of the reply is tried; one reading or several that agree confirm, readings that differ confirm nothing.
 */
function wordPair(t: string, person: PersonLabel): { companies: number; per: number } | null {
  const tail = foldForCount("من كل شركة").split(" ");
  const all = tokensOfReply(t);
  if (all.length <= tail.length || all.slice(-tail.length).join(" ") !== tail.join(" ")) return null;
  const body = all.slice(0, -tail.length);
  const companyNouns = formsOf(COMPANY_DISPLAY_NOUN);
  const personNouns = [...new Set([...person.forms, ...PERSON_DISPLAY_LABEL.forms].map(foldForCount))].filter((f) => f.length > 0);
  const found = new Set<string>();
  for (let k = 1; k < body.length; k += 1) {
    const left = body.slice(0, k);
    let right = body.slice(k);
    const commaCut = left[left.length - 1] === "," || right[0] === ",";
    if (left[left.length - 1] === ",") left.pop();
    if (right[0] === ",") right = right.slice(1);
    const rawRight = right;
    // the joiner our open question prints, alone or on the first word of the people slot
    if (right[0] === PAIR_JOINER_AR) right = right.slice(1);
    else if (right.length > 0 && right[0].startsWith(PAIR_JOINER_AR) && right[0].length > PAIR_JOINER_AR.length + 1 && !DIGITS_TOKEN.test(right[0])) {
      const cut = right[0].slice(PAIR_JOINER_AR.length);
      if (numberOfTokens([cut]) !== null || personNouns.includes(cut)) right = [cut, ...right.slice(1)];
    }
    if (left.includes(",") || right.includes(",")) continue;
    // HoCR G1 P2-1: no cut inside ONE number («شركات خمسة وعشرين من كل شركة» is never 5 × 20); a comma ends a number, so a cut at a comma stays
    if (!commaCut && splitsOneNumber(left, rawRight)) continue;
    const companies = slotNumber(left, companyNouns, true);
    const per = slotNumber(right, personNouns, false);
    if (companies !== null && per !== null) found.add(`${companies}:${per}`);
  }
  if (found.size !== 1) return null;
  const [c, p] = [...found][0].split(":").map(Number);
  return { companies: c, per: p };
}

// ---- the proof the worker carries -----------------------------------------------------------------------------------------------------------------------
/** Gate 2 r2 P0-2: the scope a confirmation of this question proves: «companies» only for a company question that carries that scope (a combined question proves the pair through its per-company number); else unknown. */
export const scopeOfConfirmation = (ask: Pick<CountAsk, "kind" | "scope">): CountScope | undefined => (ask.kind === "company" && ask.scope === "companies" ? "companies" : undefined);
/** Gate 2 r2 P0-2: what a proof WITHOUT a per-company number covers, stored with it from what created it (our count question or the planner's structured understanding): «companies» = the request wants companies only.
 * A proof with its per-company number is the pair. Missing = unknown (fails closed on the legacy path). */
export type CountScope = "companies";
export interface CountProof { companies: number; per_company?: number; scope?: CountScope; /** F-A2 (D-0539): the count our smaller offer replaced */ replaces?: number }

/**
 * THE PLAN MAY BE PUBLISHED (D-0468 1, 4): a plan whose root stage is a company list is published only with a proof, its priced companies equal to the proof, and, when it has a people stage
 * under that root, the proof's people per company with the stage priced exactly from it. Anything else is refused (the caller asks the count question; nothing is held).
 */
export function countPublicationIssue(stages: ReadonlyArray<{ key: string; parent_key: string | null; planned_rows: number; per_parent_rows?: number; endpoint_id?: string }>, proof: CountProof | null, isCompanyList: (endpointId: string) => boolean, isPeople: (stage: { key: string; parent_key: string | null; endpoint_id?: string }) => boolean, options: { measuredShort?: boolean; quantity?: { stage_key: string; requested: number; target: number; reason_ar?: string } | null } = {}): null | "no_proof" | "several_roots" | "companies_differ" | "people_unconfirmed" | "people_differ" {
  const roots = stages.filter((s) => (s.parent_key === null || s.parent_key === undefined || s.parent_key === "") && typeof s.endpoint_id === "string" && isCompanyList(s.endpoint_id));
  if (roots.length === 0) return null;
  if (!proof) return "no_proof";
  if (roots.length > 1) return "several_roots";
  const root = roots[0];
  // never more than proven; fewer only when the planner itself measured that the source holds fewer (its own priced card, `measuredShort`): a stale or re-read count is never «short»
  // D-0468 r4b: or the model's own proposal whose plan check kept its source-shortage reason (the plan's quantity: this root, asked = the proof, planned = the target, a non-empty reason)
  const q = options.quantity;
  const reasonedShort = Boolean(q && q.stage_key === root.key && q.requested === proof.companies && q.target === root.planned_rows && typeof q.reason_ar === "string" && q.reason_ar.trim() !== "");
  if (root.planned_rows > proof.companies || (root.planned_rows < proof.companies && options.measuredShort !== true && !reasonedShort)) return "companies_differ";
  const people = stages.filter((s) => s.parent_key === root.key && isPeople(s));
  if (people.length === 0) return null;
  if (proof.per_company === undefined) return "people_unconfirmed";
  for (const p of people) if (p.per_parent_rows !== proof.per_company || p.planned_rows !== root.planned_rows * proof.per_company) return "people_differ";
  return null;
}

// ---- trusted catalog identity (D-0468 1: keyed on the catalog's platform / capability ids, never on the Arabic noun) ----------------------------------------
/** The catalog capabilities whose rows ARE companies (a list of companies the count prices). A named-company enrichment is not one. */
export const COMPANY_LIST_CAPABILITIES: ReadonlySet<string> = new Set(["companies.search", "companies.similar", "companies.businesses.search", "companies.businesses.search.ids", "linkedin.search.companies"]);
/** A catalog endpoint that lists companies; a companies endpoint with no capability id is treated as one (fail closed). */
export function isCompanyListEntry(ep: { platform?: string | null; capability?: string | null } | null | undefined): boolean {
  if (!ep) return false;
  const cap = typeof ep.capability === "string" && ep.capability.trim() !== "" ? ep.capability.trim() : null;
  if (cap === null) return ep.platform === "companies";
  return COMPANY_LIST_CAPABILITIES.has(cap);
}
/** An understanding step that lists companies (platform + capability ids the catalog check already accepted). */
export const isCompanyListStep = (s: { platform?: string | null; capability?: string | null }): boolean => isCompanyListEntry(s);
/** The catalog's ONE company noun (the `item_noun_ar` of its company-search endpoints, the placeholder noun aside); none or several distinct → null (no evidence path; every count is asked). */
export function companyNounOf(endpoints: ReadonlyArray<{ capability?: string | null; item_noun_ar?: unknown }>): NounForms | null {
  const seen = new Map<string, NounForms>();
  for (const e of endpoints) {
    if (e.capability !== "companies.search") continue;
    const n = e.item_noun_ar as Partial<NounForms> | undefined;
    if (!n || typeof n.singular !== "string" || typeof n.plural !== "string" || typeof n.tamyiz !== "string" || typeof n.dual !== "string" || typeof n.dual_gen !== "string") continue;
    // the catalog's own placeholder noun (an endpoint whose items have no noun of their own) names nothing: it is not a second company noun
    if (n.singular === GENERIC_ITEM_NOUN.singular) continue;
    seen.set(n.singular, { singular: n.singular, dual: n.dual, dual_gen: n.dual_gen, plural: n.plural, tamyiz: n.tamyiz });
  }
  return seen.size === 1 ? [...seen.values()][0] : null;
}
