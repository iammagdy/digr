import { classOfField, FIELD_LABEL_AR } from "../../../src/lib/agentMission/fields";
import { contactAskKey, contactPhraseTokens as tokensOf, PHONE_COPY_AR } from "../../../src/lib/agentMission/contactResult";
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
 * The source path and mapped values prove the contact class. The mapper's kind claims are checked against that evidence.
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

export interface ContactColumn { key: string; title_ar: string; kind?: string; alsoAsked?: readonly string[]; path: string[] }
export interface ContactDecision { columns: Array<{ key: string; title_ar: string }>; unmet: boolean; given_ar: string; /** a wrong claim was corrected and no line was owed for it */ corrected?: true }

export function provenClass(e: ContactColumn, rows: ReadonlyArray<Record<string, unknown>>): "phone" | "email" | null {
  const path = e.path.join(".");
  for (const row of rows) {
    const cls = contactClassOf(path, row[e.key]);
    if (cls) return cls;
  }
  return null;
}

export type ContactKind = "phone" | "email";

/** An e-mail address inside a value; a link is never one («…/@30.1,31.1»). The lengths are the longest a real address can have: a long text stays fast to read. */
const ADDRESS = /[^\s@/:]{1,64}@[^\s@/:]{1,253}\.\p{L}{2,}/u;
const textOf = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const isLink = (t: string): boolean => t.includes("://");
/** An address written against a link, not a picture's size suffix («logo@2x.png») or a link's own handle («/@name»). */
const ADDRESS_IN_LINK = /[^\s@/:]{1,64}@(?!\p{Nd}{1,2}(?:\.\p{Nd})?x\.)[^\s@/:]{1,253}\.\p{L}{2,}/u;
/** The marks of any script that part the values of a list, by their Unicode property; a dot, a colon and the marks a link itself may carry are not one. */
const SEPARATOR = /(?![.:!?])\p{Terminal_Punctuation}|\|/gu;
/** A link ends where a separator, a bracket or a quote starts the next value. Read for an address only, after every separator became a comma. */
const LINK = /\p{L}{2,12}:\/\/[^\s,()<>"'«»]*/gu;
const DATE = /(?<!\p{Nd}|\p{Nd}[-/.])(?:\p{Nd}{4}([-/.])\p{Nd}{1,2}\1\p{Nd}{1,2}|\p{Nd}{1,2}([-/.])\p{Nd}{1,2}\2\p{Nd}{4})(?!\p{Nd}|[-/.]\p{Nd})(?:[T\s]\p{Nd}{1,2}(?::\p{Nd}{2}){1,2}(?:\.\p{Nd}{1,9})?(?:Z|[+-]\p{Nd}{2}:?\p{Nd}{2})?(?!\p{Nd}))?/gu;
/** A map coordinate or another long decimal; «010.00010001» and «+20.1000010001» are not one. */
const COORDINATE = /(?<![\d+(]|\d[-./:]|\+\d{1,3} )(?:0|[1-9]\d?|1[0-8]\d)\.\d{4,}(?!\d|[-./]\d)/g;
/** Digits in any script, joined by any sign people write inside a number, but not by a list separator. */
const NUMBER = /\p{Nd}(?:[^\p{L}\p{Nd},:]{0,4}\p{Nd})*/gu;
/** Reads loosely on purpose: a doubt means «may be a phone», and the card stays as it is today. The digits of a link or an address are read too: a number can be written against either, or be part of it, in more ways than a pattern can list. Two numbers in one text can read as one long formatted number; one long id does not. */
const looksLikePhone = (t: string): boolean =>
  (t.replace(DATE, " ").replace(COORDINATE, " ").match(NUMBER) ?? []).some((n) => { const digits = n.replace(/\P{Nd}/gu, "").length; return digits >= 7 && (digits <= 15 || digits < n.length); });
/** A field whose class is a moment or a count holds no phone. */
const COUNT_CLASSES: ReadonlySet<string> = new Set(["date", "like", "reply", "comment", "share", "view", "rating", "followers", "review_count"]);
/** Every scalar inside a mapped cell, through arrays and objects. */
const leavesOf = (value: unknown): unknown[] => (value !== null && typeof value === "object" ? Object.values(value).flatMap(leavesOf) : [value]);

/** What the mapped columns PROVE they carry: the source's own field, a value that is one e-mail address, or an address inside a contact field's own value (one field can hold both kinds). Only this may correct a title without a line. */
export function deliveredContactKindsOf(columns: ReadonlyArray<ContactColumn>, rows: ReadonlyArray<Record<string, unknown>>): Set<ContactKind> {
  const out = new Set<ContactKind>();
  for (const e of columns) {
    const cls = provenClass(e, rows);
    if (cls) out.add(cls);
    if (rows.some((row) => scalarsOf(row[e.key]).map(textOf).some((t) => !isLink(t) && (cls ? ADDRESS.test(t) : ADDRESS.exec(t)?.[0] === t)))) out.add("email");
  }
  return out;
}

/** What the mapped columns MAY carry, proven or not: the card never says one of these is missing. Every value of every column is read, a proven one too: its other rows can hold the other kind. */
export function possibleContactKindsOf(columns: ReadonlyArray<ContactColumn>, rows: ReadonlyArray<Record<string, unknown>>): Set<ContactKind> {
  const out = deliveredContactKindsOf(columns, rows);
  for (const e of columns) {
    if (e.key === "id" || e.key === "parent_id") continue;
    for (const value of rows.flatMap((row) => leavesOf(row[e.key]))) {
      const raw = textOf(value).normalize("NFKC").replace(SEPARATOR, ",");
      if (!raw) continue;
      if (ADDRESS.test(raw.replace(LINK, " ")) || ADDRESS_IN_LINK.test(raw)) out.add("email");
      if (COUNT_CLASSES.has(classOfField(fieldPathOf(e.path.join(".")), value) ?? "")) continue;
      if (looksLikePhone(raw)) out.add("phone");
    }
  }
  return out;
}

/**
 * The contact kind the customer asked for and this stage's file certainly does not carry. The evidence is the model's own: the class it says is missing, a claim on a column whose field proves the other class, or a claimed path that reads nothing under a title the customer asked for.
 * The code checks it: the other class is proven, and no mapped column may carry the kind.
 */
export function missingContactKindOf(columns: ReadonlyArray<ContactColumn>, rows: ReadonlyArray<Record<string, unknown>>, said: ContactKind | undefined, unread: ReadonlyArray<{ kind: ContactKind; title_ar: string }>, fieldsWanted: readonly string[]): ContactKind | null {
  const proven = columns.map((e) => ({ e, real: provenClass(e, rows) })).filter((x) => x.real !== null);
  const possible = possibleContactKindsOf(columns, rows);
  const absent = (kind: ContactKind): boolean => !possible.has(kind) && proven.some((x) => x.real !== kind);
  if (said && absent(said)) return said;
  const claimed = (["email", "phone"] as const).find((kind) => absent(kind) && proven.some(({ e }) => contactClaimsOf(e).has(kind) && !kindNamedByPath(e.path.join("."), kind)));
  return claimed ?? unread.find((u) => absent(u.kind) && fieldsWanted.some((w) => normPhrase(w) !== "" && normPhrase(w) === normPhrase(u.title_ar)))?.kind ?? null;
}

/** TRUE when a contact column claims a narrower kind than phone or e-mail and its own field does not name it: that ask is unmet whatever the broad class says. */
export const subtypeUnmet = (columns: ReadonlyArray<ContactColumn>, rows: ReadonlyArray<Record<string, unknown>>): boolean =>
  columns.some((e) => provenClass(e, rows) !== null && [...contactClaimsOf(e)].some((kind) => kind !== "phone" && kind !== "email" && !kindNamedByPath(e.path.join("."), kind)));

function contactClaimsOf(e: ContactColumn): Set<string> {
  return new Set([e.kind ?? "", ...(e.alsoAsked ?? [])]
    .map((kind) => kind.trim().toLowerCase())
    .filter(Boolean));
}

/** The title of every extra column of the stage, and whether the stage owes the customer an honest line.
 *  `sampleRows` are the MAPPED rows (runMap, planner.ts:2243): their keys are the COLUMN keys (x_phone), so the value of a column is read with r[e.key] — the same way placeColumns.ts:15 reads it.
 *  A claimed kind that another column of the stage provably delivers (`delivered`) only corrects the title: nothing is missing, so no line is owed.
 *  The classification scans the rows until a contact class is found: the first row's value can be empty, N/A or a member of an array. */
export function contactColumnsDecision(extra: ReadonlyArray<ContactColumn>, sampleRows: ReadonlyArray<Record<string, unknown>>, delivered: ReadonlySet<string> = new Set()): ContactDecision {
  const columns: Array<{ key: string; title_ar: string }> = [];
  let unmet = false;
  let given_ar = "";
  let corrected = false;
  for (const e of extra) {
    const claims = contactClaimsOf(e);
    const real = claims.size ? provenClass(e, sampleRows) : null;
    const path = e.path.join(".");
    if (!real || [...claims].every((kind) => kind === real || kindNamedByPath(path, kind))) {
      columns.push({ key: e.key, title_ar: e.title_ar });
      continue;
    }
    const label = FIELD_LABEL_AR[real];
    columns.push({ key: e.key, title_ar: label });
    if ([...claims].every((kind) => kind === real || delivered.has(kind) || kindNamedByPath(path, kind))) { corrected = true; continue; }
    if (!unmet) given_ar = label;
    unmet = true;
  }
  return { columns, unmet, given_ar, ...(corrected ? { corrected } : {}) };
}

/** The longest a model's phrase may be: a longer one is REJECTED (never truncated) and the generic line is used. */
export const MAX_PHRASE_CHARS = 60;

/** The generic honest line: what the source really gives, and that the exact kind asked for is not promised. */
export const contactKindUnmetAr = (given_ar: string): string => `ملفك فيه ${given_ar} من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.`;

/** The phrase without its punctuation and spaces, lowercased. */
const normPhrase = (s: string): string => s.replace(/[\s\p{P}]+/gu, "").toLowerCase();

/** The words of a phrase, without their punctuation. */
const EMAIL_COPY_AR = FIELD_LABEL_AR.email;
const PHONE_SINGULAR_AR = [FIELD_LABEL_AR.phone.split(" ")[0], ...PHONE_COPY_AR.split(" ").slice(1)].join(" ");

const displayTokens = (phrase: string): string[] => {
  const tokens = tokensOf(phrase);
  return tokens.join(" ") === PHONE_SINGULAR_AR ? tokensOf(PHONE_COPY_AR) : tokens;
};

/** Silence requires equivalent complete phrases, including the two rendered forms of the phone label. */
export const phrasesClaimSameKind = (given: string, asked: string): boolean => {
  const givenTokens = displayTokens(given).sort();
  const askedTokens = displayTokens(asked).sort();
  return givenTokens.length > 0
    && givenTokens.length === askedTokens.length
    && givenTokens.every((token, index) => token === askedTokens[index]);
};

const shareNonLeadingToken = (a: string[], b: string[]): boolean =>
  a.slice(1).some((token) => b.slice(1).includes(token));

/** Overlap can rule out wording even when it cannot prove two phrases equivalent. */
function unsafeContactCopy(given: string, asked: string): boolean {
  const g = normPhrase(given);
  const a = normPhrase(asked);
  if (!g || !a || g.includes(a) || a.includes(g) || phrasesClaimSameKind(given, asked)) return true;
  const givenTokens = tokensOf(given);
  const askedTokens = tokensOf(asked);
  return givenTokens.at(-1) === askedTokens.at(-1) || shareNonLeadingToken(givenTokens, askedTokens);
}

/** Frame a disclosure when both phrases are usable. Reject a long or ambiguous phrase in full. */
export const unmetContactLineAr = (given_ar: string, asked_ar?: string, given_phrase?: string): string => {
  const asked = (asked_ar ?? "").trim();
  const given = (given_phrase ?? "").trim();
  const usable = asked.length > 0 && given.length > 0 && asked.length <= MAX_PHRASE_CHARS && given.length <= MAX_PHRASE_CHARS && !unsafeContactCopy(given, asked);
  return usable ? `ملفك فيه ${given} من بيانات المصدر؛ ما نقدرش نضمن ${asked}.` : contactKindUnmetAr(given_ar);
};

/** What the stage's file is known to carry, for the one line of the card. */
export interface ContactNoteEvidence {
  /** The contact kind certainly missing from the stage (missingContactKindOf): the line names it by the code's own label. */
  missing?: ContactKind | null;
  /** The model said the customer asked for a class the file may carry: its phrase is not evidence of anything missing. */
  contradicted?: boolean;
  /** The titles the file lists: the card never says one of them is missing. */
  titles?: readonly string[];
}

/** Publish a framed disclosure only when the affirmative copy matches the proven class's fixed rendering. A kind that is certainly missing is named by its own label; two free phrases alone never prove one (a synonym of the delivered kind reads as different). */
export function contactNoteForCard(label: string, asked?: string, given?: string, evidence: ContactNoteEvidence = {}): string {
  const copy = label === FIELD_LABEL_AR.phone ? PHONE_COPY_AR : label === FIELD_LABEL_AR.email ? EMAIL_COPY_AR : null;
  if (!copy) return contactKindUnmetAr(label);
  const listed = [label, ...(evidence.titles ?? [])].some((t) => normPhrase(t) === normPhrase(asked ?? ""));
  const line = given?.trim() === copy && !listed && !evidence.contradicted ? unmetContactLineAr(label, asked, copy) : contactKindUnmetAr(label);
  return evidence.missing && line === contactKindUnmetAr(label) ? unmetContactLineAr(label, FIELD_LABEL_AR[evidence.missing], copy) : line;
}

const GENERIC_ASK_AR = "النوع اللي طلبته بالظبط";

function contactAskOf(line: string, label: string): string | null {
  if (line === contactKindUnmetAr(label)) return GENERIC_ASK_AR;
  const head = `ملفك فيه ${label === FIELD_LABEL_AR.phone ? PHONE_COPY_AR : label} من بيانات المصدر؛ ما نقدرش نضمن `;
  return line.startsWith(head) && line.endsWith(".") ? line.slice(head.length, -1) : null;
}

/** Read the ask from the stage's validated, unmerged plan copy. */
export function contactResultAskOf(line: string, label: string): string | null {
  const ask = contactAskOf(line, label);
  return ask === GENERIC_ASK_AR ? `${ask} من ${label}` : ask;
}

/**
 * The plan's contact lines, ONE per given class: a second near-identical line would be lost on the page, so one line names every ask.
 * As before A7d, a customer's phrase replaces the generic ask (the same stage kind, told better). A kind named by the code's own label does not: the generic ask is another stage's and stays beside it.
 */
export function addContactLine(notes: string[], told: Map<string, { at: number; asks: string[] }>, line: string, label: string): void {
  const head = `ملفك فيه ${label === FIELD_LABEL_AR.phone ? PHONE_COPY_AR : label} من بيانات المصدر؛ ما نقدرش نضمن `;
  const ask = contactAskOf(line, label);
  if (ask === null) { if (!notes.includes(line)) notes.push(line); return; }
  const entry = told.get(label);
  if (!entry) { told.set(label, { at: notes.length, asks: [ask] }); notes.push(line); return; }
  const ownLabel = (a: string): boolean => a === FIELD_LABEL_AR.phone || a === FIELD_LABEL_AR.email;
  const isPhrase = (a: string): boolean => a !== GENERIC_ASK_AR && !ownLabel(a);
  if (entry.asks.some((a) => contactAskKey(a) === contactAskKey(ask)) || (ask === GENERIC_ASK_AR && entry.asks.some(isPhrase))) return;
  const asks = [...entry.asks.filter((a) => !(isPhrase(ask) && a === GENERIC_ASK_AR)), ask];
  asks.sort((a, b) => Number(a === GENERIC_ASK_AR) - Number(b === GENERIC_ASK_AR));
  const merged = `${head}${asks.join(" ولا ")}.`;
  if (merged.length > 240) { notes.push(line); return; }
  entry.asks = asks;
  notes[entry.at] = merged;
}

/** Different phrases can identify a missing subtype on a proven ordinary contact column. */
export function phrasesUnmetDecision(extra: ReadonlyArray<ContactColumn>, sampleRows: ReadonlyArray<Record<string, unknown>>, asked?: string, given?: string): { unmet: boolean; given_ar: string; key?: string } {
  const a = (asked ?? "").trim();
  const g = (given ?? "").trim();
  if (!a || !g || phrasesClaimSameKind(g, a)) return { unmet: false, given_ar: "" };

  let candidates = extra.flatMap((column) => {
    const cls = provenClass(column, sampleRows);
    if (!cls) return [];
    const path = column.path.join(".");
    const provenSubtype = [...contactClaimsOf(column)].some((kind) => kind !== cls && kindNamedByPath(path, kind));
    return provenSubtype ? [] : [{ column, cls }];
  });

  const resultFor = ({ column, cls }: (typeof candidates)[number]) =>
    ({ unmet: true, given_ar: FIELD_LABEL_AR[cls], key: column.key });

  if (a.length <= MAX_PHRASE_CHARS && g.length <= MAX_PHRASE_CHARS) {
    const copyClass = g === PHONE_COPY_AR || g === FIELD_LABEL_AR.phone ? "phone" : g === EMAIL_COPY_AR ? "email" : null;
    if (copyClass) candidates = candidates.filter(({ cls }) => cls === copyClass);
    const exactTitles = candidates.filter(({ column }) => normPhrase(column.title_ar) === normPhrase(a));
    if (exactTitles.length === 1) return resultFor(exactTitles[0]);
    const askedTokens = tokensOf(a);
    const matchingTitles = candidates.filter(({ column }) => shareNonLeadingToken(tokensOf(column.title_ar), askedTokens));
    if (matchingTitles.length === 1) return resultFor(matchingTitles[0]);
  }

  return candidates[0] ? resultFor(candidates[0]) : { unmet: false, given_ar: "" };
}
