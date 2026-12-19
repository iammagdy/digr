import { countAr, GENERIC_ITEM_NOUN, type ItemNoun } from "./itemNoun";
import { isEmailColumn, type ContactStep } from "./contactFinders";
import { contactShape } from "./contactShape";
import type { StageCounts } from "./stageUnits";

/**
 * A PEOPLE ROW IS CHARGED ONLY IF IT CARRIES A CONTACT THE CUSTOMER ASKED FOR (DT-20261119-06 PART B, owner decision D-0117).
 *
 * When the customer asked for the contacts of the people (the plan has person-level contact steps: one per asked kind, contactFinders.ts buildContactSteps), a delivered person
 * counts for the CHARGE only if a cell of an asked kind holds a real value. The row is still DELIVERED (file, delivered count and hold are unchanged: «verification decides a cell, never a person»).
 * Nothing is asked → every named person is charged as today. Pure: the runner computes the numbers before the ownership check and hands the lower count to the existing settlement functions (no SQL, no price rule).
 *
 * A cell holds a value when it has the SHAPE of one (contactShape.ts: the same rule the ingest applies before it normalises a native cell: an address, or a phone written with phone characters, 7 to 15 digits, not a date or a labelled id), and
 * (the placeholders code writes, «غير متوفر» and «لم يكتمل البحث», have no such shape). A value a finder returned but that is «غير موثّق» or labelled (a private mailbox, the company's line) still counts: it is delivered.
 * D-0126: the customer pays ONLY for the billable rows, through the existing settlement functions, and never for a padded minimum.
 */
export type ContactKindAsked = "email" | "phone";

const KIND_OF: Record<ContactKindAsked, "work_email" | "phone"> = { email: "work_email", phone: "phone" };

/** Whether a cell is a contact of this kind: by shape (contactShape.ts), never by a word list. */
export function hasContact(kind: ContactKindAsked, value: unknown): boolean {
  return contactShape(kind, value);
}

export interface BillablePlanLike {
  stages: ReadonlyArray<{ key: string; deliver: boolean; columns?: ReadonlyArray<{ key: string; kind?: string; status_of?: string; type_of?: string; computed?: string }> }>;
  contact_steps?: ReadonlyArray<Pick<ContactStep, "stage_key" | "column_key" | "kind" | "level">>;
}

export interface UnbilledPeople {
  /** The people rows that carry none of the asked contacts, per delivered people stage (capped by the rows of the stage in the file). */
  byStage: Record<string, number>;
  total: number;
  /** The kinds the customer asked for, over the stages counted (for the customer's line). */
  kinds: ContactKindAsked[];
  /** NP-14 (D-0661): how many of `total` are rows our own checks marked unconfirmed (unconfirmedRowIds); absent when none, so every other delivery reads exactly as before. */
  unconfirmed?: number;
}

/**
 * The people rows of each delivered people stage that carry none of the asked contact kinds. `rowsByStage` are the rows the file is built from (the first `planned_rows` of each stage, in file order);
 * `inFile` is the count of each stage's rows in the file: a stage never has more unbilled rows than the file holds. A column counts when it is the step's own column OR another column of the stage
 * marked/keyed as that kind (a native e-mail or phone column of the source), never a status or type column.
 */
export function peopleWithoutRequestedContact(plan: BillablePlanLike, rowsByStage: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>, inFile?: Readonly<Record<string, number>> | null): UnbilledPeople {
  const out: UnbilledPeople = { byStage: {}, total: 0, kinds: [] };
  const kinds = new Set<ContactKindAsked>();
  for (const stage of plan.stages) {
    if (!stage.deliver) continue;
    const steps = (plan.contact_steps ?? []).filter((s) => s.stage_key === stage.key && s.level === undefined);
    if (steps.length === 0) continue;
    const asked = new Set<ContactKindAsked>(steps.map((s) => s.kind as ContactKindAsked));
    const columns: Array<{ kind: ContactKindAsked; key: string }> = [];
    for (const kind of asked) {
      const keys = new Set<string>(steps.filter((s) => s.kind === kind).map((s) => s.column_key));
      for (const c of stage.columns ?? []) {
        if (c.status_of || c.type_of || c.computed) continue;
        if (kind === "email" ? isEmailColumn({ key: c.key, kind: c.kind }) : c.kind === KIND_OF.phone) keys.add(c.key);
      }
      for (const key of keys) columns.push({ kind, key });
      kinds.add(kind);
    }
    const rows = rowsByStage[stage.key] ?? [];
    const without = rows.filter((r) => !columns.some((c) => hasContact(c.kind, r[c.key]))).length;
    const capped = Math.min(without, inFile && typeof inFile[stage.key] === "number" ? Math.max(0, Math.floor(inFile[stage.key])) : without);
    if (capped > 0) { out.byStage[stage.key] = capped; out.total += capped; }
  }
  out.kinds = [...kinds].sort();
  return out;
}

export interface BilledInput {
  /** The rows in the file, capped at the volume sold (what is charged today). */
  delivered: number;
  /** The unbilled people rows: all, and those inside the estimated group (0 when there is no estimated group). */
  unbilledTotal: number;
  unbilledInGroup: number;
  /** Today's delivered rows per group on the per-stage path (DT-01); null on the one-unit path. */
  stageCounts: StageCounts | null;
}

export interface Billed {
  /** The number handed to the settlement as the delivered units (the job's `delivered_units`): the BILLABLE rows, nothing added. */
  deliveredUnits: number;
  /** The per-stage counts handed to the per-stage settlement; null on the one-unit path. */
  counts: StageCounts | null;
  /** Rows delivered but not charged (delivered − billable): the number of the customer's line. */
  reduced: number;
}

/**
 * The count the settlement charges: the billable rows and no others (Megz D-0126: no minimum padding, a card of 2 rows at 100 points with 1 billable row delivered charges 100). The charge is monotone in the count, so it is never above today's;
 * no billable row → 0 units → nothing is charged and the hold is released whole (the file stays).
 */
export function billedUnits(input: BilledInput): Billed {
  const delivered = Math.max(0, Math.floor(input.delivered));
  const total = Math.max(0, Math.floor(input.unbilledTotal));
  if (!input.stageCounts) {
    const units = delivered - Math.min(total, delivered);
    return { deliveredUnits: units, counts: null, reduced: delivered - units };
  }
  const today = input.stageCounts;
  const inGroup = Math.min(Math.max(0, Math.floor(input.unbilledInGroup)), today.estimated);
  const outside = Math.min(Math.max(0, total - Math.max(0, Math.floor(input.unbilledInGroup))), today.base);
  const est = today.estimated - inGroup;
  const base = today.base - outside;
  return { deliveredUnits: base + est, counts: { base, estimated: est }, reduced: today.base + today.estimated - (base + est) };
}

const PEOPLE_NOUN: ItemNoun = { key: "person", singular: "شخص", dual: "شخصان", dualGen: "شخصين", plural: "أشخاص", tamyiz: "شخصًا", feminine: false };
const kindsPhraseAr = (kinds: ReadonlyArray<ContactKindAsked>, both: string): string => (kinds.length > 1 ? both : kinds[0] === "email" ? "إيميل" : "تليفون");

/** The customer's line after a delivery whose charge was lowered (n = delivered − billable): what was not charged and why; the people stay in the file. */
export function unbilledLineAr(n: number, kinds: ReadonlyArray<ContactKindAsked>): string {
  const c = Math.max(1, Math.floor(n));
  const who = c === 1 ? "له" : c === 2 ? "لهما" : "لهم";
  const stay = c === 1 ? "وهو باقٍ" : c === 2 ? "وهما باقيان" : "وهم باقون";
  return `لم يُحتسب عليك ${countAr(c, PEOPLE_NOUN)} لأنه لم يظهر ${who} ${kindsPhraseAr(kinds, "إيميل ولا تليفون")}، ${stay} في الملف دون مقابل.`;
}

/** The reason stored with the release when a delivered file has no billable row at all (the whole hold returns, the people stay in the file). */
export function noBillableReasonAr(kinds: ReadonlyArray<ContactKindAsked>): string {
  return `لم يظهر لأي شخص ما طلبته من ${kindsPhraseAr(kinds, "إيميل أو تليفون")}، فلم يُخصم شيء وعاد الحجز كاملًا.`;
}

/**
 * NP-14 (D-0661, DT-20261219-np14-unconfirmed-no-charge): A DELIVERED ROW OUR OWN CHECKS MARK UNCONFIRMED IS NOT CHARGED. It stays in the file with its note (honest); only the BILLABLE count is lowered, through the
 * same path as D-0117 (readDeliveredWorkbook -> billedUnits -> the existing settlement functions). No price, hold, SQL or e-mail rule changes: an e-mail «غير موثّق» alone never makes a row unconfirmed (D-0117 stays).
 * The signals are identity and affiliation facts the file itself shows:
 *  - a company row whose identity its own description or LinkedIn page contradicts (companyQuality.ts CompanyQualityReport.uncertain, «الهوية غير مؤكدة»), or that is stored as a possible branch/copy (`_company_uncertain = "yes"`, runMission.ts dedupeCompanyStages);
 *  - a person row whose «صانع قرار» cell says «لا» on a stage that asked for decision makers (role_preference manager);
 *  - every delivered row under an unconfirmed row (the people of an unconfirmed company).
 */
export const UNCONFIRMED_ROW_KEY = "__unconfirmed_row";

export interface UnconfirmedSignals {
  /** By delivered company stage: the ids of the company rows our company check marked. */
  companies: Readonly<Record<string, ReadonlyArray<string>>>;
  /** By delivered people stage that asked for decision makers: the ids of the rows whose «صانع قرار» cell says «لا». */
  notDecisionMakers: Readonly<Record<string, ReadonlyArray<string>>>;
}

/** The ids of the unconfirmed rows of each delivered stage, in file order, each once: a signal of the stage itself, or a parent row that is unconfirmed. Only rows in `rowsByStage` (the rows of the file) count. */
export function unconfirmedRowIds(
  stages: ReadonlyArray<{ key: string; deliver: boolean; parent_key: string | null }>,
  rowsByStage: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>,
  signals: UnconfirmedSignals,
): Record<string, string[]> {
  const byKey = new Map(stages.map((s) => [s.key, s]));
  const resolved = new Map<string, Set<string>>();
  const idOf = (row: Record<string, unknown>): string => (row.id === null || row.id === undefined ? "" : String(row.id));
  const resolve = (key: string, depth: number): Set<string> => {
    const done = resolved.get(key);
    if (done) return done;
    const stage = byKey.get(key);
    const out = new Set<string>();
    if (!stage || !stage.deliver || depth > stages.length) return out;
    const direct = new Set<string>([...(signals.companies[key] ?? []), ...(signals.notDecisionMakers[key] ?? [])]);
    const parents = stage.parent_key !== null ? resolve(stage.parent_key, depth + 1) : new Set<string>();
    for (const row of rowsByStage[key] ?? []) {
      const id = idOf(row);
      if (id === "") continue;
      const parentId = row.parent_id === null || row.parent_id === undefined ? "" : String(row.parent_id);
      if (direct.has(id) || (parentId !== "" && parents.has(parentId))) out.add(id);
    }
    resolved.set(key, out);
    return out;
  };
  const result: Record<string, string[]> = {};
  for (const stage of stages) {
    const ids = resolve(stage.key, 0);
    if (ids.size > 0) result[stage.key] = [...ids];
  }
  return result;
}

/**
 * The rows of the file that are not charged: the rows the layout marked unconfirmed (`UNCONFIRMED_ROW_KEY`), then, among the OTHER rows, the people without a requested contact (D-0117, unchanged). A row is counted once.
 * With no unconfirmed row it returns exactly `peopleWithoutRequestedContact` (same object shape, no `unconfirmed` key).
 */
export function unbilledRowsOf(plan: BillablePlanLike, rowsByStage: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>): UnbilledPeople {
  const delivered = new Set(plan.stages.filter((s) => s.deliver).map((s) => s.key));
  const rest: Record<string, ReadonlyArray<Record<string, unknown>>> = {};
  const byStage: Record<string, number> = {};
  let unconfirmed = 0;
  for (const [key, rows] of Object.entries(rowsByStage)) {
    const n = delivered.has(key) ? rows.filter((r) => r[UNCONFIRMED_ROW_KEY] === true).length : 0;
    if (n > 0) { byStage[key] = n; unconfirmed += n; }
    rest[key] = n > 0 ? rows.filter((r) => r[UNCONFIRMED_ROW_KEY] !== true) : rows;
  }
  const people = peopleWithoutRequestedContact(plan, rest);
  if (unconfirmed === 0) return people;
  for (const [key, n] of Object.entries(people.byStage)) byStage[key] = (byStage[key] ?? 0) + n;
  return { byStage, total: people.total + unconfirmed, kinds: people.kinds, unconfirmed };
}

/** The customer's line for the rows not charged because our checks did not confirm them (n of them); the rows stay in the file with their notes. */
export function unconfirmedLineAr(n: number): string {
  const c = Math.max(1, Math.floor(n));
  const it = c === 1 ? "مطابقته" : c === 2 ? "مطابقتهما" : "مطابقتها";
  const stay = c === 1 ? "وهو باقٍ" : c === 2 ? "وهما باقيان" : "وهي باقية";
  return `لم يُحتسب عليك ${countAr(c, GENERIC_ITEM_NOUN, { subject: true })} لأن فحوصنا لم تؤكد ${it} لطلبك (هوية شركة غير مؤكدة أو شخص ليس صانع قرار)، ${stay} في الملف دون مقابل.`;
}

/** The customer's lines after a delivery whose charge was lowered: the unconfirmed rows first, then the people without a requested contact. With no `unconfirmed`, exactly today's one line. */
export function unbilledLinesAr(unbilled: { total: number; kinds: ReadonlyArray<ContactKindAsked>; unconfirmed?: number }): string[] {
  const total = Math.max(0, Math.floor(unbilled.total));
  if (total === 0) return [];
  const unconfirmed = Math.min(total, Math.max(0, Math.floor(unbilled.unconfirmed ?? 0)));
  const lines: string[] = [];
  if (unconfirmed > 0) lines.push(unconfirmedLineAr(unconfirmed));
  if (total - unconfirmed > 0) lines.push(unbilledLineAr(total - unconfirmed, unbilled.kinds));
  return lines;
}

/** The reason stored with the release when NO delivered row is billable and some are unconfirmed (`mixed`: the others had none of the asked contacts). */
export function noBillableUnconfirmedReasonAr(kinds: ReadonlyArray<ContactKindAsked>, mixed: boolean): string {
  return mixed
    ? `لم تؤكد فحوصنا مطابقة بعض ما سُلّم لطلبك، ولم يظهر للباقي ما طلبته من ${kindsPhraseAr(kinds, "إيميل أو تليفون")}، فلم يُخصم شيء، ورجع الحجز لمحفظتك كاملًا.`
    : "لم تؤكد فحوصنا مطابقة ما سُلّم لطلبك (هوية الشركة أو صفة صانع القرار)، فلم يُخصم شيء، ورجع الحجز لمحفظتك كاملًا.";
}
