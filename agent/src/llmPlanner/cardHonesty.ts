import { classOfField, FIELD_LABEL_AR } from "../../../src/lib/agentMission/fields";
import type { UnderstoodStep } from "./planner";

/**
 * DT-20261209-card-honesty: two things the plan card tells the customer BEFORE approval must be true.
 *  (a) a step the plan cannot run is never dropped silently: when `bindLookups` leaves a delivered step out (its parent is a resolved lookup whose row cannot bind it), the card says so with the
 *      same «not added» line every other unserved step has (`plan.unserved_steps` → `unservedStepLineAr`);
 *  (b) the «the source does not filter by …» note names only conditions the STEP itself carries: the model's `conditions_not_carried` is its own claim and was never limited to the step's conditions.
 * Both read the structure of the step and of the built plan only: no word, no platform, no tool name.
 */

/** The reason a child step is not added when the step before it could not be read (the words the planner always used for it, now one constant). */
export const STEP_UNREAD_REASON_AR = "لم نتمكن من قراءة الخطوة التي تسبقها، فلن تُضاف هذه الخطوة ولن تُحسب في السعر.";

type ConditionStep = Pick<UnderstoodStep, "source" | "topic" | "period" | "language" | "country" | "order">;

/** The conditions (of the closed list the model's `conditions_not_carried` uses) that the step really carries. */
export function stepConditionsOf(s: ConditionStep): ReadonlySet<string> {
  const out = new Set<string>();
  if (s.source && String(s.source.value ?? "").trim() !== "") out.add("source");
  if (s.topic && String(s.topic).trim() !== "") out.add("topic");
  if (s.period) out.add("period");
  if (s.language) out.add("language");
  if (s.country && String(s.country).trim() !== "") out.add("country");
  if (s.order) out.add("order");
  return out;
}

/** The tool's not-carried conditions that the step asked for, in the model's order; a condition the step does not carry is not the customer's. */
export function askedNotCarried(notCarried: ReadonlyArray<string>, step: ConditionStep): string[] {
  const asked = stepConditionsOf(step);
  return notCarried.filter((c) => asked.has(c));
}

interface BuiltLike { step: { key: string; title_ar: string; deliver?: boolean }; lookup?: true }

/** The delivered steps that were built but are no stage of the plan (and are not the lookup that is folded on purpose), each as the card's own «not added» entry; a step that already has one is not told twice. */
export function droppedStepsOf(original: ReadonlyArray<BuiltLike>, bound: ReadonlyArray<{ step: { key: string } }>, already: ReadonlyArray<{ key?: string }>): Array<{ key: string; what_ar: string; reason_ar: string }> {
  const kept = new Set(bound.map((b) => b.step.key));
  const told = new Set(already.map((u) => u.key).filter((k): k is string => typeof k === "string"));
  return original
    .filter((b) => !b.lookup && b.step.deliver === true && !kept.has(b.step.key) && !told.has(b.step.key))
    .map((b) => ({ key: b.step.key, what_ar: b.step.title_ar, reason_ar: STEP_UNREAD_REASON_AR }));
}

/**
 * A7 (DT-20261227-trust-data): A CONTACT COLUMN IS NAMED BY WHAT THE SOURCE'S OWN DATA CARRIES.
 * The source's own path and its values say what the column really is (classOfField); the model's `kind` says what kind of value the customer asked for.
 * When the source's own field does NOT name that kind, the column is titled by what the source really gives and the stage owes the card ONE honest line. When the source's own field DOES name that kind, the column keeps the model's title and the card says nothing.
 * The classification looks THROUGH the array indexes and the members of an array cell and scans every mapped row, because a real source gives an indexed path (phones.0), an array of phones, or a first row whose value is empty: reading only the last path component and only the first row would call all of them "unknown" and drop the warning (the CR's P0, proved in scratch).
 * No word, no brand, no platform and no tool is read here: the only comparison is between the source's own field path and the one word the model gave.
 */

/** The field's own name: the array indexes are not part of it (the path "phones.0" names the field "phones"). */
const fieldPathOf = (path: string): string => path.split(".").filter((p) => !/^\d+$/.test(p)).join(".");

/** The scalar values of a mapped cell: the cell itself, or the scalar members of an array cell. */
const scalarsOf = (value: unknown): unknown[] => (Array.isArray(value) ? value.flatMap((v) => (Array.isArray(v) ? scalarsOf(v) : [v])) : [value]);

/** The class the source's own data proves (a phone or an e-mail), looking through the array indexes and the members of an array cell; null for every other class. */
export const contactClassOf = (path: string, value: unknown): "phone" | "email" | null => {
  const p = fieldPathOf(path);
  for (const v of scalarsOf(value)) {
    const cls = classOfField(p, typeof v === "number" ? String(v) : v);
    if (cls === "phone" || cls === "email") return cls;
  }
  return null;
};

/** TRUE when the source's OWN field names that kind (the source's field path contains the kind word): a source whose field really is that kind keeps its own wording. The ORIGINAL path is the evidence (its indexes are part of it). */
export const kindNamedByPath = (path: string, kind: string): boolean => {
  const k = kind.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (k.length < 3) return false;
  return path.toLowerCase().replace(/[^a-z0-9]/g, "").includes(k);
};

export interface ContactColumn { key: string; title_ar: string; kind?: string; path: string[] }
export interface ContactDecision { columns: Array<{ key: string; title_ar: string }>; unmet: boolean; given_ar: string }

/** The title of every extra column of the stage, and whether the stage owes the customer an honest line.
 *  `sampleRows` are the MAPPED rows (runMap, planner.ts:2243): their keys are the COLUMN keys (x_phone), so the value of a column is read with r[e.key] — the same way placeColumns.ts:15 reads it.
 *  The classification scans the rows until a contact class is found: the first row's value can be empty, N/A or a member of an array. */
export function contactColumnsDecision(extra: ReadonlyArray<ContactColumn>, sampleRows: ReadonlyArray<Record<string, unknown>>): ContactDecision {
  const columns: Array<{ key: string; title_ar: string }> = [];
  let unmet = false;
  let given_ar = "";
  for (const e of extra) {
    const kind = (e.kind ?? "").trim();
    let real: "phone" | "email" | null = null;
    if (kind) {
      for (const r of sampleRows) {
        const v = r[e.key];
        if (v === null || v === undefined) continue;
        real = contactClassOf(e.path.join("."), v);
        if (real) break;
      }
    }
    if (!real || !kind || kindNamedByPath(e.path.join("."), kind)) { columns.push({ key: e.key, title_ar: e.title_ar }); continue; }
    unmet = true;
    given_ar = FIELD_LABEL_AR[real];
    columns.push({ key: e.key, title_ar: FIELD_LABEL_AR[real] });
  }
  return { columns, unmet, given_ar };
}

/** The longest a model's phrase may be: a longer one is REJECTED (never truncated) and the generic line is used. */
export const MAX_PHRASE_CHARS = 60;

/** The generic honest line: what the source really gives, and that the exact kind asked for is not promised. */
export const contactKindUnmetAr = (given_ar: string): string => `ملفك فيه ${given_ar} من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.`;

/** The phrase without its punctuation and spaces, lowercased. */
const normPhrase = (s: string): string => s.replace(/[\s\p{P}]+/gu, "").toLowerCase();

/** The words of a phrase, without their punctuation. */
const tokensOf = (s: string): string[] => s.split(/\s+/).map((t) => t.replace(/[\p{P}]+/gu, "").toLowerCase()).filter((t) => t !== "");

/**
 * TRUE when the GIVEN phrase says the same kind as the ASKED one: the source would then be promised to give what it does not give.
 * The check is on the two phrases only, never on a list of words: one contains the other (the asked kind inside the given one, or the other way round), they carry the same words in any order, or they end with the same word (the singular and the plural of one kind).
 * A wording that cannot be shown to be about another kind is NOT used: the code's own generic line (the class the source's own data proves) is used instead.
 */
export const phrasesClaimSameKind = (given: string, asked: string): boolean => {
  const g = normPhrase(given);
  const a = normPhrase(asked);
  if (!g || !a) return false;
  if (g.includes(a) || a.includes(g)) return true;
  const gt = tokensOf(given);
  const at = tokensOf(asked);
  if (gt.length === at.length && gt.length > 0 && gt.every((t) => at.includes(t))) return true;
  return gt.length > 0 && at.length > 0 && gt[gt.length - 1] === at[at.length - 1];
};

/** The ONE honest line the card shows before approval: what the source's own data really gives, and that the kind the customer asked for is not promised.
 *  The model's two phrases are used only when they are usable: both present, each at most MAX_PHRASE_CHARS (a longer one is rejected, never cut), and the given phrase must NOT say the same kind as the asked one (that would be an affirmative guarantee, not an honesty). Otherwise the generic line is used: it names the class the source's own data PROVES, never the kind that was asked for. */
export const unmetContactLineAr = (given_ar: string, asked_ar?: string, given_phrase?: string): string => {
  const asked = (asked_ar ?? "").trim();
  const given = (given_phrase ?? "").trim();
  const usable = asked.length > 0 && given.length > 0 && asked.length <= MAX_PHRASE_CHARS && given.length <= MAX_PHRASE_CHARS && !phrasesClaimSameKind(given, asked);
  return usable ? `ملفك فيه ${given} من بيانات المصدر؛ ما نقدرش نضمن ${asked}.` : contactKindUnmetAr(given_ar);
}

/** EXP: the model's two phrases say the asked kind is not what the source gives, and a column's own data proves a contact class: the stage owes the line too. */
export function phrasesUnmetDecision(extra: ReadonlyArray<ContactColumn>, sampleRows: ReadonlyArray<Record<string, unknown>>, asked?: string, given?: string): { unmet: boolean; given_ar: string } {
  const a = (asked ?? "").trim(); const g = (given ?? "").trim();
  if (!a || !g || phrasesClaimSameKind(g, a)) return { unmet: false, given_ar: "" };
  for (const e of extra) for (const r of sampleRows) { const v = r[e.key]; if (v === null || v === undefined) continue; const c = contactClassOf(e.path.join("."), v); if (c) return { unmet: true, given_ar: FIELD_LABEL_AR[c] }; }
  return { unmet: false, given_ar: "" };
};
