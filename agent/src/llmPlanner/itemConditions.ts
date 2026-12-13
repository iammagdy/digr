import { WRITTEN_BODY_KEY } from "../items/writtenBody";
/** DT-20261213-reviews-few P0-1: what the customer asked of the ITEMS of ONE found thing. The model splits the customer's words into spans; code trusts the answer only when every word is covered, every subject value sits inside its own subject span, and nothing contradicts the step's typed fields. Anything else: null (today's path). */
export const ITEM_SPAN_ROLES = ["thing", "item_kind", "platform", "place", "order", "count", "period", "language", "about", "text_only", "filler", "other"] as const;
export const ITEM_CONDITIONS_SYSTEM = "The customer asked for items (reviews, comments, posts, answers…) of ONE thing that has already been found: «THING». Every item already belongs to it. Split ALL of the customer's messages, word for word, into spans: every word in exactly one span, each quote copied exactly as written. Roles: thing = names the found thing; item_kind = the kind of items; platform = where (an app, a site, a map); place = a city, country or area; order = latest/newest/top/oldest; count = how many; period = a time range; language = a language; about = words that ask the items THEMSELVES to talk about a subject (a dish, the service, prices, delivery…); text_only = words that ask for written items only, as opposed to ratings with no text (not merely the usual word for the items); filler = a greeting, a request verb or a polite or joining word that adds no condition; other = anything else, or when you are not sure. about: for each about span, the subject in the customer's own words (a part of that span) and that span's exact quote. text_only.asked is true only with a text_only span, and its quote is that span.";
export const ITEM_CONDITIONS_TOOL = { name: "item_conditions", description: "The customer's words split into spans, and what they ask of the items.", schema: {
  type: "object",
  properties: {
    spans: { type: "array", items: { type: "object", properties: { quote: { type: "string" }, role: { type: "string", enum: [...ITEM_SPAN_ROLES] } }, required: ["quote", "role"] } },
    about: { type: "array", items: { type: "object", properties: { value: { type: "string" }, quote: { type: "string" } }, required: ["value", "quote"] } },
    text_only: { type: "object", properties: { asked: { type: "boolean" }, quote: { type: "string" } }, required: ["asked", "quote"] },
  },
  required: ["spans", "about", "text_only"],
} as Record<string, unknown> };
export type ItemConditions = { about: string[]; textOnly: boolean };
export type StepTypedFields = { order: boolean; count: boolean; period: boolean; language: boolean };
const norm = (s: string): string => s.normalize("NFKC").replace(/[\u064B-\u0652\u0640]/g, "").replace(/\s+/g, " ").trim();
const tokensOf = (s: string): string[] => norm(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const sameTokens = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => a.length === b.length && a.every((t, i) => t === b[i]);
const runAt = (hay: ReadonlyArray<string>, needle: ReadonlyArray<string>, from: number): boolean => needle.every((t, k) => hay[from + k] === t);
/** Marks the first not-yet-covered run of `toks` in any message; false when there is none. */
function cover(msgs: string[][], covered: boolean[][], toks: string[]): boolean {
  for (let i = 0; i < msgs.length; i++) for (let j = 0; j + toks.length <= msgs[i].length; j++) {
    if (!runAt(msgs[i], toks, j) || covered[i].slice(j, j + toks.length).some(Boolean)) continue;
    for (let k = 0; k < toks.length; k++) covered[i][j + k] = true;
    return true;
  }
  return false;
}
export type CheckedConditions = { ok: true; value: ItemConditions } | { ok: false; why: string };
/** Pure: the whole trust decision (unit-tested on its own). */
export function checkItemConditions(raw: unknown, said: ReadonlyArray<string>, typed: StepTypedFields): CheckedConditions {
  const no = (why: string): CheckedConditions => ({ ok: false, why });
  if (!raw || typeof raw !== "object") return no("no_answer");
  const r = raw as Record<string, unknown>;
  const t = r.text_only as Record<string, unknown> | undefined;
  if (!Array.isArray(r.spans) || !Array.isArray(r.about) || !t || typeof t !== "object" || typeof t.asked !== "boolean" || typeof t.quote !== "string") return no("shape");
  const msgs = said.map(tokensOf);
  if (msgs.every((m) => m.length === 0)) return no("no_words");
  const covered = msgs.map((m) => m.map(() => false));
  const spans: Array<{ role: string; toks: string[] }> = [];
  for (const s of r.spans) {
    const q = (s as Record<string, unknown> | null)?.quote, role = (s as Record<string, unknown> | null)?.role;
    if (typeof q !== "string" || typeof role !== "string" || !(ITEM_SPAN_ROLES as ReadonlyArray<string>).includes(role)) return no("shape");
    if (role === "other") return no("other");
    const toks = tokensOf(q);
    if (toks.length === 0) return no("empty_span");
    if (!cover(msgs, covered, toks)) return no("quote_not_in_words");
    spans.push({ role, toks });
  }
  if (covered.some((c) => c.some((x) => !x))) return no("uncovered");
  const aboutSpans = spans.filter((s) => s.role === "about");
  const bound = new Set<number>();
  const values: string[] = [];
  for (const a of r.about) {
    const v = (a as Record<string, unknown> | null)?.value, q = (a as Record<string, unknown> | null)?.quote;
    if (typeof v !== "string" || typeof q !== "string") return no("shape");
    const vt = tokensOf(v), qt = tokensOf(q);
    if (vt.length === 0 || qt.length === 0) return no("empty_about");
    const k = aboutSpans.findIndex((s, i) => !bound.has(i) && sameTokens(s.toks, qt));
    if (k < 0) return no("about_quote_not_an_about_span");
    if (!qt.some((_, j) => j + vt.length <= qt.length && runAt(qt, vt, j))) return no("about_value_not_in_its_quote");
    bound.add(k);
    values.push(vt.join(" "));
  }
  if (bound.size !== aboutSpans.length) return no("about_span_without_value");
  const textSpans = spans.filter((s) => s.role === "text_only");
  if (t.asked !== (textSpans.length > 0)) return no("text_only_contradiction");
  if (t.asked && !textSpans.some((s) => sameTokens(s.toks, tokensOf(String(t.quote))))) return no("text_only_quote");
  for (const role of ["order", "count", "period", "language"] as const) if (spans.some((s) => s.role === role) && !typed[role]) return no(`${role}_not_typed`);
  return { ok: true, value: { about: values, textOnly: t.asked } };
}
export async function itemConditionsOf(thing: string, said: ReadonlyArray<string>, typed: StepTypedFields, ask: (system: string, user: string, tool: typeof ITEM_CONDITIONS_TOOL, maxTokens: number) => Promise<unknown | null>, log?: (line: string) => void): Promise<ItemConditions | null> {
  if (!thing.trim() || said.length === 0) return null;
  const raw = await ask(ITEM_CONDITIONS_SYSTEM.replace("THING", thing), `The customer's messages:\n${said.map((s, i) => `${i + 1}. ${s}`).join("\n")}`, ITEM_CONDITIONS_TOOL, 600);
  const got = checkItemConditions(raw, said, typed);
  log?.(`llm_planner_item_conditions ${got.ok ? `about=${got.value.about.length} text_only=${got.value.textOnly}` : `legacy why=${got.why}`}`);
  return got.ok ? got.value : null;
}
/** The card notes (customer Arabic, signed in COPY.md). */
export const WRITTEN_ONLY_NOTE_AR = "نسلّم المكتوب فقط؛ ما كان تقييمًا بالنجوم بلا نص لا يُسلَّم ولا يُحسب عليك.";
export const RATINGS_INCLUDED_NOTE_AR = "بعض التقييمات بالنجوم بلا نص، وتُسلَّم وتُحسب ضمن التكلفة؛ إن أردت المكتوب فقط اطلبه عبر «عدّل الطلب».";

/** BUILD-CONDITIONS B2: positive evidence that the mapped `text` column holds what the review's AUTHOR wrote (never the owner's reply, a title or a label). One typed model call on a few written rows; code checks the quote against the real cell. Any doubt = not proven. */
export const BODY_CHECK_SYSTEM = "Below are sample rows of reviews, each showing the value of ONE column, «text». Decide whether that column holds the words the REVIEWER (the customer who wrote the review) wrote about the place, as opposed to a reply by the owner or business, a title, a label, a name or any other field. author_written is true only when you are sure every value is the reviewer's own words. quote = one value copied exactly as shown.";
export const BODY_CHECK_TOOL = { name: "body_check", description: "Whether the text column is the reviewer's own words.", schema: {
  type: "object",
  properties: { author_written: { type: "boolean" }, quote: { type: "string" } },
  required: ["author_written", "quote"],
} as Record<string, unknown> };
/**
 * P0 fix F3 (D-0590): the AUTHORSHIP of the text column comes from the TRUSTED SCHEMA, never from a model's say-so. The endpoint's own catalog item schema must document a string field at the path the review body is read from (the planner's body key); a path the model chose that the schema does not document as that field (an owner's reply mapped to «text», say) is not the body.
 * Returns that documented path, or null when the schema documents none (then the written-only part is not served and nothing is billed). The model's body_check stays as a veto on top of it, never as the proof.
 */
export function trustedBodyPath(itemFields: Record<string, { type?: unknown }> | null | undefined): string[] | null {
  const f = itemFields ? itemFields[WRITTEN_BODY_KEY] : undefined;
  return f && typeof f === "object" && f.type === "string" ? [WRITTEN_BODY_KEY] : null;
}
export const BODY_CHECK_SAMPLE = 5;
/** Pure: trusts the answer only when author_written is true AND the quote is a real non-blank value from the sample. */
export function checkBodyAnswer(raw: unknown, values: ReadonlyArray<string>): boolean {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  if (r.author_written !== true || typeof r.quote !== "string") return false;
  const q = norm(r.quote);
  return q.length > 0 && values.some((v) => norm(v) === q);
}
export async function bodyProvenBy(values: ReadonlyArray<string>, ask: (system: string, user: string, tool: typeof BODY_CHECK_TOOL, maxTokens: number) => Promise<unknown | null>, log?: (line: string) => void): Promise<boolean> {
  const sample = values.filter((v) => v.trim() !== "").slice(0, BODY_CHECK_SAMPLE);
  if (sample.length === 0) return false;
  const raw = await ask(BODY_CHECK_SYSTEM, sample.map((v, i) => `${i + 1}. ${v}`).join("\n"), BODY_CHECK_TOOL, 300);
  const ok = checkBodyAnswer(raw, sample);
  log?.(`llm_planner_body_check ${ok ? "proven" : "not_proven"}`);
  return ok;
}
