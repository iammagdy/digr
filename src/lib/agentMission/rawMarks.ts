import { NAMED_MARK_KEY, NAMED_UNAVAILABLE_MARK_AR } from "./foundation/namedShortfall";
import { arabicShare, flagIsSet, isEnabled, startsWithHandle, filterVerdict, type FilterContext, type FilterKind, type FilterReason, type StageFilter } from "./filters";

/**
 * THE MARKS OF A RAW ROW (docs/REDESIGN.md section 5, S1 items 1.1 and 1.2; owner decisions D7, D8). In raw delivery nothing is removed because of what it says; instead the row carries what is true of it, computed ONCE here and read by the
 * file builder: whether it is a reply or an original, a repost, the language of its text, whether it is inside the period asked, and whether it is from the source the customer named. A mark the request did not ask about and nothing in the row shows is `null`
 * (written «غير محدد»). Pure: no I/O.
 */
export const MARKS_KEY = "__marks";
export interface RowMarks { reply: boolean | null; repost: boolean | null; lang: "ar" | "other" | null; inPeriod: boolean | null; named: boolean | null }
/** ROUND 17: the marks of a row; `namedUnavailable` is set only when the row carries NO author, so `named` is unknown and the cell says «غير متاح من المصدر». */
export type RowMarksNote = RowMarks & { namedUnavailable?: true };

const REPLY_FIELD = /^(is_?reply|reply|in_?reply_?to.*|is_?comment_?reply)$/i;
const REPOST_FIELD = /^(is_?repost|is_?retweet|retweeted|is_?share|reposted)$/i;
const LANG_FIELD = /^(lang|language|comment_?language|lang_?code)$/i;

const fieldOf = (row: Record<string, unknown>, re: RegExp): string | null => Object.keys(row).find((k) => re.test(k)) ?? null;
const langCode = (v: unknown): string | null => { const t = String(v ?? "").trim().toLowerCase(); return /^[a-z]{2,3}(-[a-z]{2,4})?$/.test(t) ? t.slice(0, 2) : null; };

/** What is true of one mapped row, from the stage's typed filters (their fields and values) and from the row itself when the stage declares no filter for it. Never removes anything. */
export function markVerdict(filters: ReadonlyArray<StageFilter> | undefined, mapped: Record<string, unknown>, ctx: { textKey: string | null; now: number; listing?: boolean }): RowMarksNote {
  const on = (filters ?? []).filter(isEnabled);
  const text = ctx.textKey ? String(mapped[ctx.textKey] ?? "") : "";
  const replyFilter = on.find((f) => f.kind === "exclude_replies");
  const replyField = replyFilter?.field ?? fieldOf(mapped, REPLY_FIELD);
  const reply = startsWithHandle(text) || (replyField ? flagIsSet(mapped[replyField]) : false);
  const repostFilter = on.find((f) => f.kind === "exclude_reposts");
  const repostField = repostFilter?.field ?? fieldOf(mapped, REPOST_FIELD);
  const repost = repostField ? flagIsSet(mapped[repostField]) : /^\s*RT\s+@/.test(text);
  const langFilter = on.find((f) => f.kind === "language");
  const langField = langFilter?.field ?? fieldOf(mapped, LANG_FIELD);
  const fromField = langField ? langCode(mapped[langField]) : null;
  let lang: RowMarks["lang"] = null;
  if (fromField) lang = fromField === "ar" ? "ar" : "other";
  else { const share = arabicShare(text); if (share !== null) lang = share >= 0.5 ? "ar" : "other"; }
  const period = on.find((f) => f.kind === "period");
  const inPeriod = period ? filterVerdict([period], mapped, { textKey: ctx.textKey, now: ctx.now, cairoDays: true }) === null : null;
  const account = on.find((f) => f.kind === "account" && (f.values ?? []).length > 0);
  // A source named by a page the compiler chose among the pool rows (Facebook): the row carries its own verdict («» = the named page, else the mismatch text), set by code when the plan was made
  const own = mapped[NAMED_MARK_KEY];
  const named = account ? filterVerdict([account], mapped, { textKey: ctx.textKey, now: ctx.now, ...(ctx.listing ? { listing: true } : {}) }) === null : typeof own === "string" ? (own === NAMED_UNAVAILABLE_MARK_AR ? null : own === "") : null;
  return { reply, repost, lang, inPeriod, named, ...(!account && own === NAMED_UNAVAILABLE_MARK_AR ? { namedUnavailable: true as const } : {}) };
}

/**
 * The filter kinds whose marks become filters: a row one of them excludes is never delivered (D-0485 item 4). THE NAMED SOURCE IS NOT HERE: a post of another page that fills the count is the plan's own design (decision 7.5, «fill from other pages»),
 * so its mark stays what it is today (open decision for the owner, PLAN.md Q1).
 */
export const MARK_FILTER_KINDS: ReadonlyArray<FilterKind> = ["exclude_replies", "exclude_reposts", "language", "period"];

/**
 * THE MARKS ACT AS A FILTER (D-0485 item 4, reversing D7/D8). A mark is no column of the customer's file: a row that the customer's enabled reply, repost, language or period condition excludes is not delivered and not counted
 * (the delivered count is the rows of the file); it is kept with its reason, exactly as the non-raw rows are. A condition the customer did not ask for excludes nothing. Returns the reason, or null when the row stays. Pure: no I/O.
 */
export function markExclusion(filters: ReadonlyArray<StageFilter> | undefined, mapped: Record<string, unknown>, ctx: FilterContext): FilterReason | null {
  const on = (filters ?? []).filter((f) => isEnabled(f) && MARK_FILTER_KINDS.includes(f.kind));
  return on.length > 0 ? filterVerdict(on, mapped, ctx) : null;
}

/**
 * THE SAME RULE READ FROM THE MARKS A ROW CARRIES (D-0485 item 4, amendment 1): the customer's enabled reply, repost, language or period condition against the row's OWN marks (`__marks`, written when the row was read: the period mark is judged at the moment of reading,
 * never at delivery). Two readers use it and nobody else: the ingest, as a second look after `markExclusion` (so a row it accepts is never cut again), and the saved-row fence (agent/src/items/fence.ts), which cuts a row an OLDER worker saved while it still marked what it now excludes.
 * A row with no marks, a mark that is unknown (null) or a condition the customer did not ask for is never excluded. Language «en»: the mark says only Arabic or other, so a text marked Arabic is the one it excludes. Pure: no I/O.
 */
export function marksExclusion(filters: ReadonlyArray<StageFilter> | undefined, marks: Partial<RowMarks> | null | undefined): FilterReason | null {
  if (!marks || typeof marks !== "object") return null;
  for (const f of filters ?? []) {
    if (!isEnabled(f) || !MARK_FILTER_KINDS.includes(f.kind)) continue;
    if (f.kind === "exclude_replies" && marks.reply === true) return "filter_reply";
    if (f.kind === "exclude_reposts" && marks.repost === true) return "filter_repost";
    if (f.kind === "language" && (f.lang === "en" ? marks.lang === "ar" : marks.lang === "other")) return "filter_language";
    if (f.kind === "period" && marks.inPeriod === false) return "filter_period";
  }
  return null;
}
/** A saved row's verdict under the customer's mark conditions (see `marksExclusion`). */
export const savedMarkExclusion = (filters: ReadonlyArray<StageFilter> | undefined, row: Record<string, unknown>): FilterReason | null => marksExclusion(filters, row[MARKS_KEY] as Partial<RowMarks> | undefined);

/** The titles of the five mark columns, in the order they are added to the first sheet. */
export const MARK_COLUMNS_AR = { reply: "رد أم أصلي", repost: "إعادة نشر", lang: "لغة النص", inPeriod: "ضمن الفترة المطلوبة", named: "المصدر المسمّى" } as const;
export const MARK_COLUMN_ORDER: ReadonlyArray<keyof RowMarks> = ["reply", "repost", "lang", "inPeriod", "named"];

/**
 * WHICH MARK COLUMNS A RAW SHEET SHOWS (live, 16 Nov 2026: 40 Google Maps restaurants came with «رد أم أصلي = أصلي», «إعادة نشر = لا», «لغة النص = لغة أخرى» and two «غير محدد» columns on every row). The five marks describe posts and comments;
 * a stage whose catalog capability names another kind of item (places, products, prices, repositories, jobs …) shows only the marks the request asked for (the delivery contract checks those), the language of a REVIEW's text,
 * and a period or named-source verdict some row actually holds. A stage with no capability, or one of posts, comments, videos …, keeps all five (S1 items 1.1 and 1.2).
 */
const CONVERSATION_WORD = /^(posts?|comments?|repl(y|ies)|tweets?|retweets?|quotes?|videos?|reels?|stor(y|ies)|threads?|messages?|answers?|questions?|captions?|status(es)?|feeds?|timeline|mentions?|shorts?|clips?|pins?|lives?|notes?)$/i;
const isConversation = (capability: string): boolean => capability.split(/[._\-]+/).some((w) => CONVERSATION_WORD.test(w));
export function markColumnsOf(capability: string | null | undefined, rows: ReadonlyArray<Record<string, unknown>>, conditions?: { named?: boolean; period?: boolean; language?: boolean } | null): Array<keyof RowMarks> {
  if (!capability || isConversation(capability)) return [...MARK_COLUMN_ORDER];
  const asked: Partial<Record<keyof RowMarks, boolean>> = { named: Boolean(conditions?.named), inPeriod: Boolean(conditions?.period), lang: Boolean(conditions?.language) };
  const held = (k: keyof RowMarks): boolean => rows.some((r) => { const m = r[MARKS_KEY] as (Partial<RowMarks> & { namedUnavailable?: true }) | undefined; return m !== undefined && m[k] !== null && m[k] !== undefined; });
  return MARK_COLUMN_ORDER.filter((k) => {
    if (asked[k]) return true;
    if (k === "reply" || k === "repost") return false;
    if (k === "lang") return /review/i.test(capability) && held(k);
    return held(k);
  });
}
/**
 * THE ONLY MARK COLUMN THAT STAYS (D-0485 item 4; the owner's decision on it is open, PLAN.md Q1): «المصدر المسمّى», because a post of another page may fill the count by design (decision 7.5) and the file must say which post is the named source's.
 * It is shown when the request named a source, or when some row holds a verdict. The reply, repost, language and period marks are filters and no columns.
 */
export function namedMarkColumnShown(rows: ReadonlyArray<Record<string, unknown>>, conditions?: { named?: boolean } | null): boolean {
  if (conditions?.named) return true;
  return rows.some((r) => { const m = r[MARKS_KEY] as (Partial<RowMarks> & { namedUnavailable?: true }) | undefined; return m !== undefined && ((m.named !== null && m.named !== undefined) || m.namedUnavailable === true); });
}
const UNKNOWN_AR = "غير محدد";
const yesNo = (v: boolean | null): string => (v === null ? UNKNOWN_AR : v ? "نعم" : "لا");

/** The cell a mark column shows for a row's marks. */
export function markCellAr(key: keyof RowMarks, marks: (Partial<RowMarks> & { namedUnavailable?: true }) | null | undefined): string {
  const m = marks ?? {};
  switch (key) {
    case "reply": return m.reply === null || m.reply === undefined ? UNKNOWN_AR : m.reply ? "رد" : "أصلي";
    case "lang": return m.lang === "ar" ? "العربية" : m.lang === "other" ? "لغة أخرى" : UNKNOWN_AR;
    // THE NAMED SOURCE reads «مطابق» / «غير مطابق» on every platform (round 14); the other yes-or-no marks keep «نعم» / «لا»
    case "named": return m.named === null || m.named === undefined ? (m.namedUnavailable === true ? NAMED_UNAVAILABLE_MARK_AR : UNKNOWN_AR) : m.named ? "مطابق" : "غير مطابق";
    default: return yesNo((m[key] as boolean | null | undefined) ?? null);
  }
}
