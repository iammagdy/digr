import { toArabicDigits } from "../arabicDigits";

/**
 * What the customer reads is Arabic only, with Arabic-Indic digits, and never a provider name, an endpoint id, a dollar amount or an internal id. The agent's instructions say so
 * (agent/prompts/system.md); this is the same rule IN CODE, applied to every line the agent writes for the customer (progress lines, the plan, the question, the summary), so a
 * model that slips is told to rephrase instead of the line being stored.
 */
const LATIN_WORD = /[A-Za-z]{2,}/;
const USD_WORDS = /\$|USD|دولار|دولارات|دولارا/i;
const INTERNAL_ID = /\b(?:msn|call|out|job|quote|res|chg|rel|exp|stg)_[A-Za-z0-9]+/i;
/** snake_case technical names («rows_tweets», «charged_points»): never a customer word. */
const SNAKE_CASE = /[A-Za-z0-9]+_[A-Za-z0-9_]+/;
/** The sources' names written in Arabic letters: a customer never reads who the source is. */
const PROVIDER_AR = /تريغ|تريج|فاير\s?كراول|كونتكست\s?(?:دوت)?\s?دي?\s?في?|ابولو|أبولو|داتاجم|أبيفاي|ابيفاي/;

/** «صف» and «سجل» are spreadsheet words: a customer text names its items («تغريدات»، «تعليقات»، «شركات»), never rows or records. */
const SPREADSHEET_WORD = /(?<![ء-ي])(?:ب|ل|ال|وال|بال|لل)?(?:صفوف|صفا|سجلات|سجلا)(?![ء-ي])|[0-9٠-٩]\s*(?:سجل|صف)(?![ء-ي])|(?<![ء-ي])(?:ال|بال|لل|وال)(?:سجل|صف)(?![ء-ي])/;

/** The issue a Latin word gives (DT-20261205-front-door-2: the chat's reply guard lets through the Latin words the customer typed, and only those). */
export const LATIN_WORD_ISSUE = "no Latin words: provider names, endpoint ids and English are never shown to the customer";
/** True when the text has a Latin word (the same rule as checkCustomerText). */
export const hasLatinWord = (text: string): boolean => LATIN_WORD.test(text);

export interface CustomerTextCheck {
  /** The text with every ASCII digit turned into an Arabic-Indic digit. */
  text: string;
  /** Empty when the text may be shown. */
  issues: string[];
}

export function checkCustomerText(raw: unknown, options: { maxChars?: number } = {}): CustomerTextCheck {
  const source = String(raw ?? "").replace(/\s+/g, " ").trim();
  const text = toArabicDigits(source);
  const issues: string[] = [];
  if (!source) issues.push("the text is empty");
  if (source.length > (options.maxChars ?? 400)) issues.push(`the text is longer than ${options.maxChars ?? 400} characters`);
  if (!/[؀-ۿ]/.test(source)) issues.push("the text must be Arabic");
  if (LATIN_WORD.test(source)) issues.push(LATIN_WORD_ISSUE);
  if (USD_WORDS.test(source)) issues.push("no dollar amounts: the customer sees points only");
  if (INTERNAL_ID.test(source)) issues.push("no internal ids");
  if (SNAKE_CASE.test(source)) issues.push("no technical names (snake_case)");
  if (PROVIDER_AR.test(source)) issues.push("no source or provider names, in any script");
  if (SPREADSHEET_WORD.test(source.replace(/[\u064B-\u065F]/g, ""))) issues.push("do not say «صف» or «سجل»: name the items by the noun of the request (تغريدات، تعليقات، منشورات، شركات ...)");
  return { text, issues };
}

/** Same, for a value that must never carry a price or a technical id but may be short (a stage title, a column title). */
export const checkCustomerLabel = (raw: unknown): CustomerTextCheck => checkCustomerText(raw, { maxChars: 80 });

// ------------------------------------------------------------------------------------------------------ the render-time guard

/** Phrases the system itself wrote in English into a stored field before every customer text was Arabic (a release reason, an error): each has its Arabic meaning. */
const KNOWN_INTERNAL_PHRASES: ReadonlyArray<[RegExp, string]> = [
  [/delivered nothing/i, "لم نجد ما يطابق طلبك."],
  [/could not be saved/i, "تعذّر حفظ ملفات النتيجة."],
  [/could not be (?:completed|locked)|not be locked/i, "تعذّر إكمال المهمة."],
];
/** What a customer reads in place of an internal phrase when nothing more exact is known. */
export const NEUTRAL_CUSTOMER_TEXT_AR = "تعذّر عرض تفاصيل هذه الخطوة، ولم يُخصم منك شيء.";
const ARABIC_ANY = /[؀-ۿ]/;

/** True when a text meant for the customer is an internal phrase: Latin words with no Arabic at all («agent mission delivered nothing»), or an id, a technical name or an «admin:» note anywhere in it. */
export function isInternalPhrase(raw: unknown): boolean {
  const t = String(raw ?? "").trim();
  if (!t) return false;
  if (INTERNAL_ID.test(t) || SNAKE_CASE.test(t) || /^admin\s*:/i.test(t)) return true;
  return !ARABIC_ANY.test(t) && LATIN_WORD.test(t);
}

/**
 * THE LAST LINE OF DEFENCE for customer text, applied when a text is RENDERED (so it also covers what older missions stored): an internal phrase is replaced by its Arabic meaning when it is a known one, else by the neutral sentence the caller
 * gives. Any other text is returned as it is, with Arabic-Indic digits. Null and empty stay empty.
 */
export function customerSafeText(raw: unknown, neutralAr: string = NEUTRAL_CUSTOMER_TEXT_AR): string {
  const t = String(raw ?? "").trim();
  if (!t) return "";
  if (!isInternalPhrase(t)) return toArabicDigits(t);
  for (const [re, ar] of KNOWN_INTERNAL_PHRASES) if (re.test(t)) return ar;
  return neutralAr;
}
