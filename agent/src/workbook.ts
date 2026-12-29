import { isLanguageColumn, languageLabelAr, languageOfTextAr, textColumnKeyOf } from "../../src/lib/agentMission/languageLabel";
import { MARKS_KEY, MARK_COLUMNS_AR, markCellAr, namedMarkColumnShown, type RowMarks } from "../../src/lib/agentMission/rawMarks";
import { columnSpec, headerHeightOf, rowHeightOf } from "./sheetLayout";
import ExcelJS from "exceljs";
import { requestedContactKinds, workbookThreadKey, type WorkbookBillingLayout, type WorkbookBillingSheet } from "./workbookBilling";
import { SUMMARY_SHEET_AR } from "../../src/lib/modelPlanner/missionWorkbook";
import { csvText } from "../../src/lib/agentMission/csvText";
import { wordBoundarySheetName } from "../../src/lib/agentMission/fileNames";
import { REASON_AR, type RelevanceReason } from "../../src/lib/agentMission/relevance";
import { promisedTotalOf } from "../../src/lib/agentMission/promisedNumbers";
import { deliveredBreakdownAr, entityStagesOfPriced } from "../../src/lib/agentMission/entityCount";
import { promisedRowsOf } from "../../src/lib/agentMission/promisedTotal";
import { customerMissionView, stagesView } from "../../src/lib/agentMission/customerView";
import { checkDeliveryContract, parseDeliveredLine, precisionHeaderOf, NO_LIMITS_AR, type Completion, type ContractInput, type ContractSheet, type ContractViolation } from "../../src/lib/agentMission/foundation/deliveryContract";
import { FILTER_REASON_LABEL_AR, type FilterReason } from "../../src/lib/agentMission/filters";
import { cairoCellDate, cairoText, DATE_NUMBER_FORMAT, DATE_ONLY_NUMBER_FORMAT, dateOnlyCellDate, dateOnlyText, isDateValues, parseDateOnly, parseMoment } from "../../src/lib/agentMission/dateCells";
import { reconcileParentColumns, type ParentColumnFix } from "../../src/lib/agentMission/parentColumns";
import { NAMED_MARK_KEY } from "../../src/lib/agentMission/foundation/namedShortfall";
import { APPROX_DATES_NOTE_AR, APPROX_DATE_NUMBER_FORMAT, APPROX_WORD_AR, DATE_PRECISION_APPROX_AR, DATE_PRECISION_EXACT_AR, DATE_PRECISION_TITLE_AR, approxColumnsOf, dateUnreadColumnsOf } from "../../src/lib/agentMission/relativeDates";
import { customerPlanView, isInternalColumn, type PricedPlan, type PricedStage } from "../../src/lib/agentMission/plan";
import { deliveredOfAr, itemNounOfPlan } from "../../src/lib/agentMission/itemNoun";
import { formatAr, toArabicDigits } from "../../src/lib/arabicDigits";
import { parentCountsOf } from "../../src/lib/agentMission/parents";
import { isTextItemStage, textKeyOf } from "../../src/lib/agentMission/contract";
import { buildMethodology, routesOfFacts, type MissionFacts } from "./methodology";
import { methodologyOfWorkbook, type WorkbookMethodology } from "../../src/lib/agentMission/methodology/readWorkbook";
import { B2B_NOT_SEARCHED_AR, COMMENT_KIND_COMMENT_AR, COMMENT_KIND_KEY, COMMENT_KIND_REPLY_AR, COMMENT_KIND_TITLE_AR, DECISION_MAKER_FLAG_TITLE_AR, DECISION_MAKER_NO_AR, DECISION_MAKER_YES_AR, NOT_AVAILABLE_AR, NO_DECISION_MAKERS_NOTE_AR, PERSON_NAME_TITLE_AR, PERSON_TITLE_TITLE_AR, REPLY_TO_KEY, REPLY_TO_TITLE_AR, ROW_NUMBER_TITLE_AR, contractTypeOf } from "../../src/lib/agentMission/taskContracts";
import { bilingualActivity, bilingualName, bilingualTitle } from "../../src/lib/agentMission/titleLexicon";
import { titleFieldOf, titleTierOf } from "../../src/lib/agentMission/roles";
import { isPeopleStage } from "../../src/lib/agentMission/people";
import { isCompanyStage } from "../../src/lib/agentMission/entities";
import { COMPANY_UNCERTAIN_KEY, VERIFICATION_NOTE_KEY, withCompanyQuality, type CompanyQualityReport } from "../../src/lib/agentMission/companyQuality";
import { unconfirmedRowIds } from "../../src/lib/agentMission/billableRows";
import { companiesWithoutDecisionMakers } from "./perParentLimits";
import { ACTIVITY_AR_KEY, NAME_AR_KEY, TITLE_AR_KEY } from "./namesAr";
import { cleanRowsForCustomer, isProviderUrl, providerContext, withoutProviderNames, withoutProviderUrls, type ProviderCleanReport } from "../../src/lib/agentMission/providerHosts";
import { emailStatusKeysOf } from "../../src/lib/agentMission/contactFinders";
import { linkIdentifiesItem } from "../../src/lib/agentMission/fields";
import { phoneMayBeIncomplete, PHONE_MAY_BE_INCOMPLETE_AR } from "../../src/lib/phoneDisplay";

type Row = Record<string, unknown>;

/**
 * THE FILES OF A MISSION, readable first. One sheet per delivered stage, built for a person:
 *   - the sheet starts with the HUMAN columns: the context of the parent row (the company's name next to each employee, the post's text and link next to each comment) and then the stage's own readable columns;
 *   - the internal ids come LAST, under Arabic headers («المعرّف» and «معرّف الأصل»): they are how the sheets join (the parent id is a link to the parent's row);
 *   - no duplicated column (the same title, or the same values as another column of the sheet, appears once);
 *   - numbers are stored as numbers (a phone, a value with a leading zero or a very long id stays text), links are links;
 *   - headers are frozen and filters are on; the first sheet «ملخص المهمة» says what each sheet holds.
 * The CSV is the deepest delivered stage with the same columns as its sheet.
 */
const NAVY = "FF1B365D";
const WHITE = "FFFFFFFF";
const ZEBRA = "FFF8FAFC";
const GREY = "FF6B7280";
const BORDER = { top: { style: "thin" as const, color: { argb: "FFD0D7DE" } }, left: { style: "thin" as const, color: { argb: "FFD0D7DE" } }, bottom: { style: "thin" as const, color: { argb: "FFD0D7DE" } }, right: { style: "thin" as const, color: { argb: "FFD0D7DE" } } };
export const ID_HEADER_AR = "المعرّف";
export const PARENT_HEADER_AR = "معرّف الأصل";
export const PERSONAL_EMAIL_EXTRA_TITLE_AR = "إيميل شخصي";
const ADDRESS_SHAPE_G = /[^\s@\u200E\u200F"<>,;]+@[^\s@"<>,;]+\.[^\s@"<>,;]+/g;
const MAX_PARENT_CONTEXT_COLUMNS = 2;

const text = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const isUrl = (v: unknown) => /^https?:\/\//i.test(text(v).trim());
const projectValue = (key: string, value: unknown): unknown => key === "link" && isUrl(value) && !linkIdentifiesItem(value) ? null : value;
// the CSV formula mark (a leading apostrophe) lives in src/lib/agentMission/csvText.ts, shared with the customer's CSV download; the XLSX writes NO mark (a string cell is never run as a formula)
const textCell = (v: string): string => v;

export interface SheetColumn { title: string; get: (row: Row, parent: Row | null) => unknown; kind?: "context" | "own"; contact?: boolean; phone?: true; link?: boolean; /** The stage column's key (the date columns are recognised by it and by the title). */ key?: string; /** ROUND 27: a counter or a field the source may not give: a missing value reads «غير متاح» and the column is never merged into another. */ availability?: boolean }
export interface SheetLayout { stageIndex: number; stage: PricedStage; rows: Row[]; columns: SheetColumn[]; hasParent: boolean }

/**
 * INVISIBLE DIRECTION MARKS IN A NAME CELL (live: a person's name written between U+202A, U+202C and U+200F, which a spreadsheet shows as stray squares or reverses next to Arabic): the embedding and override marks U+202A-U+202E, the left and right marks
 * U+200E and U+200F and the isolates U+2066-U+2069 are removed from the cells of the columns that hold a NAME (a person, a company, an author, a channel, a page), in the workbook and in the CSV alike; the text between them is untouched. Only names: the
 * words of a post or a comment are delivered as the source gave them.
 */
const DIRECTION_MARKS = /[\u202a-\u202e\u200e\u200f\u2066-\u2069]/g;
export const withoutDirectionMarks = (v: unknown): unknown => (typeof v === "string" ? v.replace(DIRECTION_MARKS, "") : v);
const NAME_KEY = /(^|_)(name|full_?name|first_?name|last_?name|display_?name|person|person_?name|author|author_?name|username|user_?name|parent_company|company|company_?name|channel|channel_?name|page|page_?name|owner|publisher|uploader|creator|poster|contact)$/i;
const isNameColumn = (c: SheetColumn): boolean => c.key !== undefined && NAME_KEY.test(c.key);

const readableColumns = (stage: PricedStage) => stage.columns.filter((c) => !isInternalColumn(c));

/**
 * A COUNTER THE SOURCE DOES NOT GIVE IS «غير متاح», NEVER 0 (live round 11, Instagram: «عدد الردود» read 0 on every comment while 9 replies were delivered; the Instagram comments tools carry no reply counter). Compiled plans only (the old path writes what it always wrote): a
 * counter column's cell with no value (nothing, an empty text) says so in words; a number that is there, a real 0 included, is written as it is.
 */
export const COUNTER_UNAVAILABLE_AR = "غير متاح";
const COUNTER_KEYS: ReadonlySet<string> = new Set(["likes", "comments", "shares", "views", "saves", "followers", "subscribers", "replies_count"]);
/** ROUND 27 (item 4): on a compiled TikTok video sheet the country is a field the chosen search tool may not give (the same columns for every tool): a missing value reads «غير متاح» too. The language column is never empty by itself: the writer reads the text's language when the tool gave none. */
const TIKTOK_FIELD_KEYS: ReadonlySet<string> = new Set(["country"]);
const isAvailabilityKey = (plan: PricedPlan, stage: PricedStage, key: string): boolean =>
  plan.compiled?.by === "compiler" && (COUNTER_KEYS.has(key) || (stage.parent_key === null && (plan.compiled.fields ?? []).some((f) => f.key === key && (f.status === "unavailable" || f.status === "partial"))) || (stage.parent_key === null && /tiktok\./.test(stage.endpoint_id) && TIKTOK_FIELD_KEYS.has(key)));
const isBlankCell = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

export const MISSING_LABELS: ReadonlySet<string> = new Set([COUNTER_UNAVAILABLE_AR, NOT_AVAILABLE_AR, B2B_NOT_SEARCHED_AR]);

export const isMetaColumnKey = (c: { availability?: boolean; key?: string; kind?: string }): boolean =>
  c.availability === true ||
  c.kind === "context" ||
  c.key === undefined ||
  c.key === "__row_number" ||
  c.key === VERIFICATION_NOTE_KEY ||
  c.key === COMMENT_KIND_KEY ||
  c.key === REPLY_TO_KEY ||
  c.key.startsWith("__") ||
  /_status$|_type$/i.test(c.key);

export function displayMissingValue(
  stageKey: string,
  rowId: string,
  c: { availability?: boolean; key?: string },
  rawVal: unknown,
  keepBlank: boolean,
  markMissing: boolean,
  incompleteKeys?: ReadonlySet<string>,
): unknown {
  if (!markMissing || c.availability || isMetaColumnKey(c) || keepBlank) return rawVal;
  if (c.key && incompleteKeys?.has(`${stageKey}|${rowId}|${c.key}`)) return B2B_NOT_SEARCHED_AR;
  if (rawVal === B2B_NOT_SEARCHED_AR) return B2B_NOT_SEARCHED_AR;
  if (isBlankCell(rawVal) || rawVal === COUNTER_UNAVAILABLE_AR) return NOT_AVAILABLE_AR;
  return rawVal;
}

/** True when a column's values are numbers and nothing else (no leading zero, at most 15 digits): only then it is stored as a number. */
function numericColumn(values: unknown[], contact: boolean): boolean {
  if (contact) return false;
  const filled = values.map((v) => text(v).trim()).filter((v) => Boolean(v) && !MISSING_LABELS.has(v));
  return filled.length > 0 && filled.every((v) => /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v));
}

/**
 * Two columns are TWINS only when they say the same thing on EVERY row (D-0485 item 6): the same value (after trimming) in every row, and at least two different values in it (a column that reads the same on every row,
 * e.g. one country, or a file of one row, is data, not a copy). Two columns equal on all rows but one are NOT twins: both stay.
 */
export function sameValues(a: unknown[], b: unknown[], minDistinct = 2): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const distinct = new Set<string>();
  for (let i = 0; i < a.length; i += 1) {
    const x = text(a[i]).trim();
    if (x !== text(b[i]).trim()) return false;
    if (x !== "") distinct.add(x);
  }
  return distinct.size >= minDistinct;
}

/**
 * DT-20261209-grid-twins: a column that repeats the row key is dropped when the rows say so on every row (at least two different values). A file of ONE row keeps its columns (D-0485), but a live sheet that is still
 * filling and holds one row so far must not show the column for that row and hide it from the second row on (the grid's headers moved while rows landed): while running, a single row is judged as the rows that follow
 * will be. Row keys are different from row to row, so with two rows or more the answer is the same as the file's. The finished sheet and the file use the file's rule.
 */
export const keyTwinMinDistinct = (rowCount: number, running: boolean): number => (running && rowCount === 1 ? 1 : 2);

/**
 * A POST, TWEET OR COMMENT WITH NO TEXT (a picture, a video, a sticker) shows a clear Arabic marker in the file instead of an empty cell, so nobody thinks data is missing. The marker is for the file only: the item itself, its id and its de-duplication are untouched.
 * A top-level item says «منشور بصورة أو فيديو دون نص»; a child item (a comment, a reply) says «تعليق بصورة أو ملصق دون نص».
 */
export const MEDIA_ONLY_POST_AR = "منشور بصورة أو فيديو دون نص";
export const MEDIA_ONLY_COMMENT_AR = "تعليق بصورة أو ملصق دون نص";
const isBlankText = (v: unknown): boolean => v === null || v === undefined || (typeof v !== "object" && String(v).replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, "").trim() === "");
function textGetter(stage: PricedStage, key: string): ((row: Row) => unknown) | null {
  if (!isTextItemStage(stage) || textKeyOf(stage) !== key) return null;
  const marker = stage.parent_key === null ? MEDIA_ONLY_POST_AR : MEDIA_ONLY_COMMENT_AR;
  return (row) => (isBlankText(row[key]) ? marker : row[key]);
}

/** `running` (DT-20261209-grid-twins): the layout is for a LIVE sheet that is still filling. Only the row-key twin check reads it (see `keyTwinMinDistinct`); the file and the finished sheet pass nothing. */
export function layoutOf(plan: PricedPlan, rowsByStage: Record<string, Row[]>, running = false): SheetLayout[] {
  const stageByKey = new Map(plan.stages.map((s, i) => [s.key, { s, i }]));
  const layouts: SheetLayout[] = [];
  // THE REFERENCE'S SHEETS (taskContracts.ts, audit 2026-11 reference A): for «companies and their decision makers» each sheet starts with «م» (a running number of its rows), the decision-maker marker and the per-company notes are computed from the delivered people's titles, and the title and name cells read «العربية (English)»
  const referenced = contractTypeOf(plan.stages) === "companies_people";
  const managerStages = referenced ? plan.stages.filter((s) => s.deliver && isPeopleStage(s) && s.role_preference?.role === "manager" && plan.stages.some((p) => p.key === s.parent_key && p.deliver && isCompanyStage(p))) : [];
  const referencedKeys = new Set<string>([...managerStages.map((s) => s.key), ...managerStages.map((s) => s.parent_key ?? "")]);
  const noDecisionMaker = new Set<string>();
  for (const ms of managerStages) for (const id of companiesWithoutDecisionMakers((rowsByStage[ms.parent_key ?? ""] ?? []).map((r) => text(r.id)), rowsByStage[ms.key] ?? [], "manager")) noDecisionMaker.add(id);
  plan.stages.forEach((stage, stageIndex) => {
    const rows = rowsByStage[stage.key] ?? [];
    if (!stage.deliver || rows.length === 0) return;
    const parentInfo = stage.parent_key !== null ? stageByKey.get(stage.parent_key) : undefined;
    const parentRows = parentInfo ? rowsByStage[parentInfo.s.key] ?? [] : [];
    const parentById = new Map(parentRows.map((r) => [text(r.id), r]));
    // the named-source verdict of a row is the mark column of the raw sheet («مطابق» / «غير مطابق»): the plan's own column of that key is not repeated beside it
    const rawMarked = stage.parent_key === null && rows.some((r) => r[MARKS_KEY] !== undefined);
    const rawSheet = rawMarked;
    const emailStatusKeys = emailStatusKeysOf(plan.contact_steps, stage);
    const own = readableColumns(stage).filter((c) => !(rawMarked && c.key === NAMED_MARK_KEY) && !emailStatusKeys.has(c.key));
    const columns: SheetColumn[] = [];
    const titles = new Set<string>();
    const sample = (get: (row: Row, parent: Row | null) => unknown) => rows.map((r) => get(r, parentById.get(text(r.parent_id)) ?? null));
    // 0. «م»: the running number of the rows of this sheet (one rule for every sheet: per row, in the order of the sheet)
    if (referencedKeys.has(stage.key)) {
      const numberOf = new Map<Row, number>(rows.map((r, i) => [r, i + 1] as const));
      titles.add(ROW_NUMBER_TITLE_AR);
      columns.push({ title: ROW_NUMBER_TITLE_AR, get: (r) => numberOf.get(r) ?? "", kind: "own", key: "__row_number" });
    }
    // 1. the context of the parent row, so a child row is understood on its own
    if (parentInfo && parentRows.length > 0) {
      const parentCols = readableColumns(parentInfo.s);
      const firstText = parentCols.find((c) => !c.kind && !rows.every((r) => isUrl((parentById.get(text(r.parent_id)) ?? {})[c.key])));
      const firstLink = parentCols.find((c) => c !== firstText && rows.some((r) => isUrl((parentById.get(text(r.parent_id)) ?? {})[c.key])));
      for (const pc of [firstText, firstLink].filter((c): c is NonNullable<typeof c> => Boolean(c)).slice(0, MAX_PARENT_CONTEXT_COLUMNS)) {
        const parentText = textGetter(parentInfo.s, pc.key);
        const get = (_r: Row, parent: Row | null) => {
          if (!parent) return "";
          const value = parentText ? parentText(parent) : parent[pc.key] ?? "";
          return projectValue(pc.key, value) ?? NOT_AVAILABLE_AR;
        };
        const values = sample(get);
        const twin = own.find((c) => sameValues(values, rows.map((r) => projectValue(c.key, r[c.key]))));
        if (twin) continue;
        const title = titles.has(pc.title_ar) || own.some((c) => c.title_ar === pc.title_ar) ? `${pc.title_ar} (${parentInfo.s.title_ar})` : pc.title_ar;
        titles.add(title);
        columns.push({ title, get, kind: "context", key: pc.key, link: isUrl(values.find((v) => text(v) && v !== NOT_AVAILABLE_AR) ?? "") });
      }
    }
    // 2. the stage's own readable columns, without a repeated title or a copy of another column
    const taken: unknown[][] = columns.map((c) => sample(c.get));
    // DT-20261207 (D-0485 item 6): the row key «المعرّف» is a SYSTEM column the writer appends after this layout, so a plan column that holds the very same values on every row (a company's domain IS its id) was never compared with it and the file showed both.
    // The data column that repeats the key goes; the key stays (the review and edit tools, the reply threads and the sheet links read it by its header). Not on the reference's own sheets (the owner's fixed columns), not for a contact column. A column of web links (http/https, the writer's own link check) is never dropped, even on a mixed column: it is the clickable link, the id cell is plain text. The PARENT key «معرّف الأصل» is not compared: a child's column that repeats it (the company's website on a person row) describes the parent and stays.
    const keyVectors: unknown[][] = referencedKeys.has(stage.key) ? [] : [rows.map((r) => r.id)];
    // the reference's computed and bilingual columns (taskContracts.ts): the marker and the notes from the delivered people's titles, a decision maker's title and name as «العربية (English)»
    const isManagerStage = managerStages.includes(stage);
    const ACTIVITY_COLUMN_TITLE_AR = "النشاط والتخصص";
    const specialGet = (c: (typeof own)[number]): ((r: Row) => unknown) | null => {
      if (!referencedKeys.has(stage.key)) return null;
      if (c.computed === "decision_maker" && isManagerStage) return (r) => { const f = titleFieldOf(r); return f && titleTierOf(r[f], "manager") === 0 ? DECISION_MAKER_YES_AR : DECISION_MAKER_NO_AR; };
      if (c.computed === "notes") return (r) => (noDecisionMaker.has(text(isManagerStage ? r.parent_id : r.id)) ? NO_DECISION_MAKERS_NOTE_AR : "");
      if (isManagerStage && c.title_ar === PERSON_TITLE_TITLE_AR) return (r) => bilingualTitle(r[c.key], r[TITLE_AR_KEY]);
      if (!isManagerStage && c.title_ar === ACTIVITY_COLUMN_TITLE_AR) return (r) => bilingualActivity(r[c.key], r[ACTIVITY_AR_KEY]);
      if (isManagerStage && c.title_ar === PERSON_NAME_TITLE_AR) return (r) => bilingualName(r[c.key], r[NAME_AR_KEY]);
      return null;
    };
    const retainedContacts = new Set<string>();
    for (const c of own) {
      const askedKinds = requestedContactKinds(plan, stage, c);
      const onlyContactOfKind = askedKinds.some((kind) => !retainedContacts.has(kind));
      if (titles.has(c.title_ar)) {
        if (onlyContactOfKind) throw new Error("ambiguous workbook contact header");
        continue;
      }
      const special = specialGet(c);
      const projected = (r: Row) => projectValue(c.key, r[c.key]);
      const values = rows.map(special ?? projected);
      // a status column («موثّق» / «غير موثّق») says the same words on every row by nature: it is never merged into a twin; neither is a computed column of the reference
      // ROUND 27 (item 4): a counter (or a field the tool may not give) is never merged into another column because their numbers coincide («0» shares and «0» saves on nine of ten videos dropped «الحفظ»)
      const availability = isAvailabilityKey(plan, stage, c.key);
      // Identical missing-contact markers make no claim that two contact fields are the same.
      const unavailableContact = (c.kind === "work_email" || c.kind === "phone") && values.some((value) => value === NOT_AVAILABLE_AR);
      if (!onlyContactOfKind && c.key !== COMMENT_KIND_KEY && !availability && !unavailableContact && c.status_of === undefined && c.type_of === undefined && c.computed === undefined && (taken.some((t) => sameValues(t, values)) || (c.kind === undefined && !values.some((v) => isUrl(v)) && keyVectors.some((t) => sameValues(t, values, keyTwinMinDistinct(values.length, running)))))) continue;
      titles.add(c.title_ar);
      taken.push(values);
      for (const kind of askedKinds) retainedContacts.add(kind);
      const ownText = textGetter(stage, c.key);
      const counterWords = availability;
      columns.push({ title: c.title_ar, get: special ? (r) => special(r) : ownText ? (r) => ownText(r) : counterWords ? (r) => (isBlankCell(r[c.key]) ? COUNTER_UNAVAILABLE_AR : r[c.key]) : projected, kind: "own", contact: c.kind !== undefined, ...(c.kind === "phone" || c.display_phone ? { phone: true as const } : {}), link: values.some((v) => isUrl(v)), key: c.key, ...(availability ? { availability: true } : {}) });
      // EVERY APPROXIMATE DATE SAYS SO IN THE FILE (round 14): a date column that holds any date computed from a relative time gets a column beside it, «دقة التاريخ»: «تقريبي» for a computed day, «دقيق» for a real moment, empty when there is no date. The date cell itself stays a date (sortable, filterable);
      // the word «تقريبًا» in its number format stays too, but a reader of values never saw it
      // DT-20261209-grid-headers-2: «دقة التاريخ» exists only when some row holds a computed date, so on a LIVE sheet it appeared with the first such row: a running sheet is laid out without it, the finished sheet and the file as before
      if (!running && rows.some((r) => approxColumnsOf(r).includes(c.key))) {
        const several = own.filter((x) => rows.some((r) => approxColumnsOf(r).includes(x.key))).length > 1;
        const title = several ? `${DATE_PRECISION_TITLE_AR} (${c.title_ar})` : DATE_PRECISION_TITLE_AR;
        if (!titles.has(title)) { titles.add(title); columns.push({ title, get: (r) => (isBlankCell(r[c.key]) ? "" : approxColumnsOf(r).includes(c.key) ? DATE_PRECISION_APPROX_AR : DATE_PRECISION_EXACT_AR), kind: "own", key: `__acc_${columns.length}` }); }
      }
    }
    if (!running) {
      for (const step of (plan.contact_steps ?? []).filter((x) => x.stage_key === stage.key && x.kind === "email" && x.level === undefined)) {
        const extraOf = (r: Row): string => { const ownVal = text(r[step.column_key]).trim().toLowerCase(); return (text(r[step.status_key]).match(ADDRESS_SHAPE_G) ?? []).find((a) => a.toLowerCase() !== ownVal) ?? ""; };
        if (!rows.some((r) => extraOf(r) !== "") || titles.has(PERSONAL_EMAIL_EXTRA_TITLE_AR)) continue;
        titles.add(PERSONAL_EMAIL_EXTRA_TITLE_AR);
        columns.push({ title: PERSONAL_EMAIL_EXTRA_TITLE_AR, get: (r) => extraOf(r), kind: "own", key: `__extra_${step.column_key}` });
      }
    }
    // D-0485 item 4: the reply, repost, language and period marks are NOT columns of the customer's file: they are enforced as filters when the row is read (ingest.ts), so the file is data only. The named-source mark is the one that stays (rawMarks.ts namedMarkColumnShown)
    if (rawSheet && namedMarkColumnShown(rows, plan.compiled?.conditions)) columns.push({ title: MARK_COLUMNS_AR.named, get: (r) => markCellAr("named", r[MARKS_KEY] as Partial<RowMarks> | undefined), kind: "own", key: "__mark_named" });
    layouts.push({ stageIndex, stage, rows, columns: columns.map((c) => (isNameColumn(c) ? { ...c, get: (row: Row, parent: Row | null) => withoutDirectionMarks(c.get(row, parent)) } : c)), hasParent: stage.parent_key !== null });
  });
  return layouts;
}

/** The generic mailboxes found for the companies: by the key of the stage whose rows are the companies, then by the company row's id. */
export type CompanyMailboxes = Record<string, Map<string, string[]>>;
export const COMPANY_MAILBOXES_KEY = "company_mailboxes";
export const COMPANY_MAILBOXES_HEADER_AR = "إيميلات عامة للشركة";

/** Adds the «إيميلات عامة للشركة» column to each stage that has companies' mailboxes (one cell per company, one address per line), on a copy: the plan and the rows the settlement counts are untouched. */
function withCompanyMailboxes(plan: PricedPlan, rowsIn: Record<string, Row[]>, mailboxes: CompanyMailboxes | undefined): { rowsByStage: Record<string, Row[]>; layoutPlan: PricedPlan } {
  const rowsByStage: Record<string, Row[]> = { ...rowsIn };
  let layoutPlan = plan;
  for (const [stageKey, byParent] of Object.entries(mailboxes ?? {})) {
    const rows = rowsByStage[stageKey];
    if (!rows || ![...byParent.values()].some((v) => v.length > 0)) continue;
    // A COMPANY STEP EXISTS FOR THIS STAGE (the company's e-mail is a column of the reference, taskContracts.ts): these addresses ARE its candidates, so there is no second column. A company whose e-mail cell is still empty (the step did not reach it) keeps the first one it was given, «غير موثّق»: a found value is never dropped.
    const step = (plan.contact_steps ?? []).find((x) => x.level === "company" && x.kind === "email" && x.stage_key === stageKey);
    if (step) {
      const filled = rows.map((r) => {
        const have = text(r[step.column_key]).trim();
        const first = (byParent.get(text(r.id)) ?? [])[0];
        return have === "" && first ? { ...r, [step.column_key]: first, [step.status_key]: "غير موثّق" } : r;
      });
      // the company's e-mail is ONE address (the best role mailbox); any other mailbox found for it stays in the old column, one per line: a found value is never dropped
      const extras = new Map(filled.map((r) => [text(r.id), (byParent.get(text(r.id)) ?? []).filter((m) => m.toLowerCase() !== text(r[step.column_key]).trim().toLowerCase())] as const));
      if (![...extras.values()].some((v) => v.length > 0)) { rowsByStage[stageKey] = filled; continue; }
      rowsByStage[stageKey] = filled.map((r) => ({ ...r, [COMPANY_MAILBOXES_KEY]: (extras.get(text(r.id)) ?? []).join("\n") }));
      layoutPlan = { ...layoutPlan, stages: layoutPlan.stages.map((st) => (st.key === stageKey ? { ...st, columns: [...st.columns, { key: COMPANY_MAILBOXES_KEY, title_ar: COMPANY_MAILBOXES_HEADER_AR }] } : st)) };
      continue;
    }
    rowsByStage[stageKey] = rows.map((r) => ({ ...r, [COMPANY_MAILBOXES_KEY]: (byParent.get(text(r.id)) ?? []).join("\n") }));
    layoutPlan = { ...layoutPlan, stages: layoutPlan.stages.map((s) => (s.key === stageKey ? { ...s, columns: [...s.columns, { key: COMPANY_MAILBOXES_KEY, title_ar: COMPANY_MAILBOXES_HEADER_AR }] } : s)) };
  }
  return { rowsByStage, layoutPlan };
}

/** A row the relevance check left out of a stage (never delivered, never charged), with the reason. */
export interface ExcludedRow { id: string; reason: RelevanceReason | FilterReason; row: Row }

/**
 * THE ADMIN'S VIEW OF WHAT WAS LEFT OUT: a CSV (the stage, the reason in Arabic, the readable columns of the row, its id) kept in the mission's own storage folder, NEVER in the customer's files. Customer files hold only items that were
 * delivered and charged. Null when nothing was left out.
 */
export function buildExcludedAdminCsv(plan: PricedPlan, excludedByStage: Record<string, ExcludedRow[]>): string | null {
  const lines: string[] = [];
  const esc = (v: unknown) => `"${csvText(text(v)).replace(/"/g, '""')}"`;
  for (const stage of plan.stages) {
    const rows = excludedByStage[stage.key] ?? [];
    if (rows.length === 0) continue;
    const cols = readableColumns(stage).filter((c) => !c.kind);
    if (lines.length > 0) lines.push("");
    lines.push(["المرحلة", "سبب الاستبعاد", ...cols.map((c) => c.title_ar), ID_HEADER_AR].map(esc).join(","));
    for (const e of rows) lines.push([stage.title_ar, (REASON_AR as Record<string, string>)[e.reason] ?? (FILTER_REASON_LABEL_AR as Record<string, string>)[e.reason] ?? e.reason, ...cols.map((c) => e.row[c.key]), e.id].map(esc).join(","));
  }
  return lines.length > 0 ? `\uFEFF${lines.join("\r\n")}` : null;
}

/** ADMIN ONLY: every e-mail status cell next to its address, per delivered stage (the customer's file has no such column). Null when no stage has an e-mail status. */
export function buildContactStatusAdminCsv(plan: PricedPlan, rowsIn: Record<string, Row[]>, companyMailboxes?: CompanyMailboxes): string | null {
  const esc = (v: unknown) => `"${csvText(text(v)).replace(/"/g, '""')}"`;
  const { rowsByStage, layoutPlan } = companyMailboxes ? withCompanyMailboxes(plan, rowsIn, companyMailboxes) : { rowsByStage: rowsIn, layoutPlan: plan };
  const lines: string[] = [];
  for (const stage of layoutPlan.stages) {
    const emailSteps = (layoutPlan.contact_steps ?? []).filter((s) => s.stage_key === stage.key && s.kind === "email");
    const keys = [...emailStatusKeysOf(layoutPlan.contact_steps, stage)].filter((k) => stage.columns.some((c) => c.key === k) || emailSteps.some((s) => s.status_key === k));
    const rows = rowsByStage[stage.key] ?? [];
    if (keys.length === 0 || rows.length === 0) continue;
    for (const k of keys) {
      const col = stage.columns.find((c) => c.key === k);
      const step = emailSteps.find((s) => s.status_key === k);
      const valueKey = col?.status_of ?? step?.column_key ?? k.replace(/_status$/, "");
      const colTitle = col?.title_ar ?? "حالة توثيق الإيميل";
      if (!rows.some((r) => text(r[k]) !== "" || text(r[valueKey]) !== "")) continue;
      if (lines.length > 0) lines.push("");
      lines.push(["المرحلة", "العمود", "الإيميل", "الحالة", ID_HEADER_AR].map(esc).join(","));
      for (const r of rows) lines.push([stage.title_ar, colTitle, r[valueKey], r[k], r.id].map(esc).join(","));
    }
  }
  return lines.length > 0 ? `\uFEFF${lines.join("\r\n")}` : null;
}

/** What the first sheet's closing note may say about the file: only what the file really has. */
export interface WorkbookFacts { sheets: number; hasParentColumn: boolean; parentLinked: boolean; hasDateColumn: boolean; /** The sheets start with «م», the running number of their rows. */ hasRowNumber?: boolean; /** Some date of the file was computed from a relative time the source gave («قبل ٣ أيام»). */ hasApproxDates?: boolean; /** ROUND 27: the columns whose value the source did not give for some rows (their cells say «غير متاح»). */ unavailable?: UnavailableFact[] }
export interface UnavailableFact { sheetAr: string; columnAr: string; missing: number; total: number }

/** The closing note of the summary sheet, built from the sheets and columns the file REALLY has: a link between sheets is described only when a parent column and its target sheet exist; the time zone only when a date column exists. */
export function workbookNoteAr(f: WorkbookFacts): string {
  const where = f.sheets > 1 ? "كل ورقة" : "الورقة";
  const parts = [`الأعمدة الأولى في ${where} مقروءة؛ وفي آخرها «${ID_HEADER_AR}»${f.hasParentColumn ? ` و«${PARENT_HEADER_AR}»` : ""}${f.sheets > 1 && f.hasParentColumn ? " للربط بين الأوراق" : ""}${f.parentLinked ? ` (اضغط على «${PARENT_HEADER_AR}» للانتقال إلى صفّه)` : ""}.`];
  if (f.hasRowNumber) parts.push(`العمود «${ROW_NUMBER_TITLE_AR}» رقم تسلسلي لصفوف كل ورقة.`);
  if (f.hasDateColumn) parts.push("التواريخ والأوقات بتوقيت القاهرة.");
  if (f.hasApproxDates) parts.push(APPROX_DATES_NOTE_AR);
  // ROUND 27 (item 4): EVERY GAP STATED. A column the source did not fill says «غير متاح» in its cells; the summary names the column and how many rows.
  for (const u of f.unavailable ?? []) parts.push(u.missing >= u.total ? `العمود «${u.columnAr}» في ورقة «${u.sheetAr}» لم يوفّره المصدر لهذا الطلب؛ كُتب «${COUNTER_UNAVAILABLE_AR}» في كل صفوفه.` : `العمود «${u.columnAr}» في ورقة «${u.sheetAr}» لم يوفّر المصدر قيمته في ${toArabicDigits(u.missing)} من ${toArabicDigits(u.total)}؛ كُتب «${COUNTER_UNAVAILABLE_AR}» في هذه الصفوف.`);
  return parts.join(" ");
}

/**
 * THE «المنهجية» SECTION, written BELOW the summary in the FIRST sheet (never a sheet of its own: the settlement counts the items of every sheet after the first). A title bar, then one labelled block per fact, the counts of every stage as a small table
 * and the reasons for what was left out. Text only: nothing here is a number the settlement could read.
 */
function addMethodologySection(sheet: ExcelJS.Worksheet, model: ReturnType<typeof buildMethodology>): void {
  const WIDTH = 104; // the characters a merged B:E block shows on a line (14 + 14 + 24 + 52)
  const heightOf = (lines: string[]): number => Math.max(20, lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / WIDTH)), 0) * 15 + 6);
  sheet.addRow([]);
  const title = sheet.addRow([model.title]);
  sheet.mergeCells(title.number, 1, title.number, 5);
  title.height = 26;
  title.alignment = { horizontal: "right", vertical: "middle", readingOrder: "rtl" as any };
  title.font = { name: "Calibri", size: 12, bold: true, color: { argb: WHITE } };
  title.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
  const block = (label: string, values: string[]) => {
    const row = sheet.addRow([label, values.join("\n")]);
    sheet.mergeCells(row.number, 2, row.number, 5);
    row.height = heightOf(values);
    row.alignment = { vertical: "top", wrapText: true, horizontal: "right", readingOrder: "rtl" as any };
    row.getCell(1).font = { name: "Calibri", size: 10, bold: true };
    row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA } };
    row.getCell(2).font = { name: "Calibri", size: 10 };
    [1, 2].forEach((c) => { row.getCell(c).border = BORDER; });
  };
  for (const item of model.items) {
    block(item.label, item.values);
    if (item.label !== model.tableAfterLabel) continue;
    block("الأعداد في كل مرحلة", ["قراءة ما أعطاه المصدر، وما استُبعد ولماذا، وما سُلّم في ملفك."]);
    const head = sheet.addRow(model.table.head);
    head.eachCell((cell) => { cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: WHITE } }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREY } }; cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });
    for (const r of model.table.rows) {
      const row = sheet.addRow(r);
      row.alignment = { vertical: "middle", wrapText: true, horizontal: "center", readingOrder: "rtl" as any };
      row.getCell(1).alignment = { vertical: "middle", wrapText: true, horizontal: "right", readingOrder: "rtl" as any };
      row.eachCell((cell) => { cell.border = BORDER; cell.font = { name: "Calibri", size: 10 }; });
    }
    if (model.reasons.length) block("أسباب الاستبعاد", model.reasons);
  }
}

/**
 * THE THREAD SHEET (the replies PR, owner decision: researchers analyse FULL threads): the replies are rows of the SAME sheet as their comments, each right under its comment, with «نوع التعليق» («تعليق» / «رد») and, on a reply, «معرّف التعليق الأصلي». A reply keeps the parent video's id as its own
 * parent, so the video's title and link are on every row. Done on a copy for the layout only: the plan, the stages' rows and the counts the settlement reads are untouched (the rows of the file are still the delivered count).
 */
function withThreads(plan: PricedPlan, rowsIn: Record<string, Row[]>): { rowsByStage: Record<string, Row[]>; layoutPlan: PricedPlan; /** The replies stages that were merged into their comments' sheet. */ threaded: ReadonlySet<string> } {
  // only the replies to COMMENTS are rows of the comments' sheet; the replies to a top-level item (a tweet: live D5) are a sheet of their own, each reply beside its tweet's text and link
  const replyStages = plan.stages.filter((s) => s.deliver && s.replies_of !== undefined && plan.stages.find((x) => x.key === s.replies_of)?.parent_key !== null);
  if (replyStages.length === 0) return { rowsByStage: rowsIn, layoutPlan: plan, threaded: new Set() };
  const rowsByStage: Record<string, Row[]> = { ...rowsIn };
  let stages = plan.stages;
  for (const r of replyStages) {
    const commentsKey = r.replies_of!;
    const comments = rowsIn[commentsKey] ?? [];
    const replies = rowsIn[r.key] ?? [];
    const byComment = new Map<string, Row[]>();
    for (const x of replies) { const k = text(x.parent_id); byComment.set(k, [...(byComment.get(k) ?? []), x]); }
    const used = new Set<string>();
    const merged: Row[] = [];
    for (const c of comments) {
      merged.push({ ...c, [COMMENT_KIND_KEY]: COMMENT_KIND_COMMENT_AR, [REPLY_TO_KEY]: "" });
      for (const x of byComment.get(text(c.id)) ?? []) { used.add(text(c.id)); merged.push({ ...x, parent_id: c.parent_id, [COMMENT_KIND_KEY]: COMMENT_KIND_REPLY_AR, [REPLY_TO_KEY]: text(c.id) }); }
    }
    // a reply whose comment is not in the file is still delivered (a found value is never dropped): it names the comment it answers and has no video
    for (const [k, list] of byComment) if (!used.has(k)) for (const x of list) merged.push({ ...x, parent_id: "", [COMMENT_KIND_KEY]: COMMENT_KIND_REPLY_AR, [REPLY_TO_KEY]: k });
    rowsByStage[commentsKey] = merged;
    rowsByStage[r.key] = [];
    stages = stages.filter((x) => x.key !== r.key).map((x) => (x.key === commentsKey ? { ...x, columns: [...x.columns.filter((c) => c.key !== COMMENT_KIND_KEY && c.key !== REPLY_TO_KEY), { key: COMMENT_KIND_KEY, title_ar: COMMENT_KIND_TITLE_AR }, { key: REPLY_TO_KEY, title_ar: REPLY_TO_TITLE_AR }] } : x));
  }
  return { rowsByStage, layoutPlan: { ...plan, stages }, threaded: new Set(replyStages.map((r) => r.key)) };
}

/**
 * RUNS THE DELIVERY CONTRACT on the layouts about to be written (round 14). Builds the contract's input from the REAL layouts, the real methodology lines and the production functions of every surface that states the promised number (the summary line's formula, the chat's result line,
 * the orders page's promised number), checks the four rules, and, when `complete`, applies the completions that only complete the description. Rows and values are never touched.
 */
function runContract(a: { requestText?: string; plan: PricedPlan; rowsByStage: Record<string, Row[]>; layouts: SheetLayout[]; methodology: ReturnType<typeof buildMethodology>; repliesJudged: boolean; approvedPlan?: PricedPlan; now: number; complete: boolean; /** The alternative routes that answered, per stage and parent, from the item store (round 16). */ routes?: Readonly<Record<string, Readonly<Record<string, number>>>> }): { violations: ContractViolation[]; completed: Completion[] } {
  const { plan, rowsByStage, layouts, methodology } = a;
  const limitsItem = methodology.items.find((i) => i.label === "حدود هذا التسليم");
  const limitLines = (limitsItem?.values ?? []).filter((l) => l !== NO_LIMITS_AR);
  const sheets: ContractSheet[] = layouts.map((lay) => {
    const parentByIdRow = new Map((rowsByStage[lay.stage.parent_key ?? ""] ?? []).map((r) => [text(r.id), r]));
    return { stageKey: lay.stage.key, title: lay.stage.title_ar, headers: lay.columns.map((c) => c.title), rows: lay.rows.map((record) => {
      const parent = parentByIdRow.get(text(record.parent_id)) ?? null;
      const cells: Record<string, string> = {};
      lay.columns.forEach((c) => { const v = c.get(record, parent); cells[c.title] = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v); });
      return { id: text(record.id), parentId: text(record.parent_id) || null, cells };
    }) };
  });
  const deliveredByStage = Object.fromEntries(plan.stages.map((st) => [st.key, (rowsByStage[st.key] ?? []).length]));
  const { delivered, promised } = promisedTotalOf(plan, deliveredByStage, a.repliesJudged);
  const publicPlan = customerPlanView(plan);
  const compiled = plan.compiled?.by === "compiler";
  const chatLine = customerMissionView({ requestText: a.requestText ?? "", mission: { id: "contract", status: "completed", question_ar: null, plan_public: publicPlan as never, reserved_points: null, unit_price_points: null, delivered_units: delivered, charged_points: null, summary_ar: null, files: null, created_at: new Date(a.now).toISOString() }, events: [] }).resultLinesAr.find((l) => l.startsWith("تم تسليم")) ?? null;
  const chat = parseDeliveredLine(chatLine);
  // THE CARD'S NUMBER (customerView.stagesView: the card's own «المجموع في ملفك»), plus what the stages that PROMISED NO NUMBER delivered (comments of videos with no counter: judged to what the source gave): that is the number every surface must say after the run
  const card = a.approvedPlan && compiled ? stagesView(customerPlanView(a.approvedPlan)).total + a.approvedPlan.stages.filter((st) => st.deliver && st.children_open === true && !st.per_parent_asked).reduce((n, st) => n + (rowsByStage[st.key] ?? []).length, 0) : null;
  const input: ContractInput = {
    plan, rowsByStage, sheets, limitLines, now: a.now, ...(a.routes && Object.keys(a.routes).length > 0 ? { routes: a.routes } : {}),
    numbers: { card, file: promised, chat: chat ? chat.y : null, notice: promised, orders: compiled ? promisedRowsOf(publicPlan.stages as never, 0, true) || null : null, fileDelivered: delivered, deliveredRows: plan.stages.filter((st) => st.deliver).reduce((n, st) => n + (rowsByStage[st.key] ?? []).length, 0) },
  };
  const violations = checkDeliveryContract(input);
  const completed: Completion[] = [];
  if (!a.complete) return { violations, completed };
  const overrides = new Map<string, string>();
  const lines: string[] = [];
  for (const v of violations) {
    const f = v.fix;
    if (!f) continue;
    if (f.kind === "limit_line") { if (!lines.includes(f.text)) { lines.push(f.text); completed.push(f); } continue; }
    if (f.kind === "precision") {
      const lay = layouts.find((l) => l.stage.key === f.stageKey) ?? layouts.find((l) => l.stage.replies_of === undefined && plan.stages.some((x) => x.key === f.stageKey && x.replies_of === l.stage.key));
      if (!lay) continue;
      const dateCol = lay.columns.find((c) => c.kind !== "context" && c.key === f.dateKey);
      if (!dateCol) continue;
      const header = precisionHeaderOf(lay.columns.map((c) => c.title), dateCol.title);
      if (header === null) {
        const at = lay.columns.indexOf(dateCol);
        lay.columns.splice(at + 1, 0, { title: DATE_PRECISION_TITLE_AR, get: (r) => (isBlankCell(r[f.dateKey]) ? "" : DATE_PRECISION_EXACT_AR), kind: "own", key: "__acc_completed" });
      }
      overrides.set(`${lay.stage.key}|${f.rowId}|${DATE_PRECISION_TITLE_AR}`, DATE_PRECISION_APPROX_AR);
      completed.push(f);
      continue;
    }
    if (f.kind === "mark") { overrides.set(`${f.stageKey}|${f.rowId}|${f.header}`, f.value); completed.push(f); }
  }
  if (overrides.size > 0) {
    for (const lay of layouts) lay.columns = lay.columns.map((c) => (c.title === DATE_PRECISION_TITLE_AR || c.title.startsWith(`${DATE_PRECISION_TITLE_AR} (`) || [...overrides.keys()].some((k) => k.startsWith(`${lay.stage.key}|`) && k.endsWith(`|${c.title}`)))
      ? { ...c, get: (row: Row, parent: Row | null) => overrides.get(`${lay.stage.key}|${text(row.id)}|${c.title}`) ?? overrides.get(`${lay.stage.key}|${text(row.id)}|${DATE_PRECISION_TITLE_AR}`) ?? c.get(row, parent) }
      : c);
  }
  if (lines.length > 0 && limitsItem) limitsItem.values = [...limitsItem.values.filter((l) => l !== NO_LIMITS_AR), ...lines];
  return { violations, completed };
}

/**
 * THE SHEETS OF A DELIVERY, laid out before any cell is written (the first steps of `buildMissionFiles`, moved here unchanged): the parent columns reconciled, the provider addresses taken out,
 * the companies' own e-mails as a column, the replies under their comments, and the layout of every sheet. Exported so the Stage 2 live sheet (`agent/src/stage2/liveSnapshot.ts`) lays out
 * the rows a customer watches with the SAME code as the file they download. Pure.
 */
export function fileLayoutsOf(plan: PricedPlan, rowsIn: Record<string, Row[]>, companyMailboxes?: CompanyMailboxes, running = false) {
  // BEFORE THE FILE IS WRITTEN: every value of a child row that describes its parent must be its OWN parent's (parentColumns.ts); a mapping that copied the first company's website onto every person is repaired here and reported to the admin
  // A person's contact field has its own evidence and must not inherit an address or phone from the parent.
  const personContactFields = new Map<string, Set<string>>();
  for (const step of plan.contact_steps ?? []) {
    if (step.level !== undefined) continue;
    const keys = personContactFields.get(step.stage_key) ?? new Set<string>();
    keys.add(step.column_key);
    personContactFields.set(step.stage_key, keys);
  }
  const readableKeys = (key: string) => {
    const stage = plan.stages.find((candidate) => candidate.key === key);
    return stage ? readableColumns(stage).map((column) => column.key) : [];
  };
  const reconciled = reconcileParentColumns(plan.stages, rowsIn,
    (key) => readableKeys(key).filter((column) => !personContactFields.get(key)?.has(column)), readableKeys);
  // NO DATA PROVIDER IN A CUSTOMER FILE (providerHosts.ts): its addresses are taken out of every cell and an id built from one is replaced by a neutral id, the same wherever it is written
  const providers = providerContext();
  const cleaned = cleanRowsForCustomer(reconciled.rowsByStage, providers);
  // THE COMPANIES' OWN E-MAILS (role and generic mailboxes the people source gave: info@, customer_care@, webmaster@) are a COLUMN of the company's sheet, never rows of the people sheet: they add no row, so they are not counted and not charged
  const mailed = withCompanyMailboxes(plan, cleaned.rowsByStage, companyMailboxes);
  // ROUND 59: THE COMPANY ROWS ARE CHECKED (companyQuality.ts): a conflicting identity or a duplicate site is flagged in «ملاحظات التحقق», an unusable address is left out, a city written twice is said once; never a row removed or a value invented
  const quality = withCompanyQuality(mailed.layoutPlan, mailed.rowsByStage);
  // DT-20261209-grid-headers-2: «ملاحظات التحقق» is added the first time a company holds a note (a duplicate site on row 2, a company the details step has not reached yet), so on a LIVE sheet the headers moved while rows landed
  // (and the column could vanish again when the details arrived). A running sheet is laid out WITHOUT it; the finished sheet and the file keep the rule as it was (the column when some company holds a note). Rows, notes and the delivery lines are untouched.
  const { rowsByStage, layoutPlan } = running ? { rowsByStage: quality.rowsByStage, layoutPlan: mailed.layoutPlan } : quality;
  // the replies sit in their comments' sheet (withThreads); everything else below (the counts, the summary, the methodology) reads the stages' own rows
  const threaded = withThreads(layoutPlan, rowsByStage);
  const layouts = layoutOf(threaded.layoutPlan, threaded.rowsByStage, running);
  return { providers, reconciled, cleaned, rowsByStage, threaded, layouts, qualityLines: quality.limitLines, qualityReports: quality.reports };
}

/**
 * THE SHEETS OF A DELIVERY AS THEY ARE WRITTEN: `fileLayoutsOf`, then the methodology and the delivery contract, whose completions fill a missing mark or precision cell from data already in
 * the row (moved here unchanged from `buildMissionFiles`). Exported for the Stage 2 live sheet: what the customer watches is laid out and completed by the same code as the file.
 */
export function deliveredSheetsOf(plan: PricedPlan, rowsIn: Record<string, Row[]>, facts?: MissionFacts, companyMailboxes?: CompanyMailboxes, options: { repliesJudged?: boolean; approvedPlan?: PricedPlan; completeContract?: boolean; now?: number; incompleteCells?: ReadonlyArray<{ stage: string; rowId: string; column: string }>; markMissingCells?: boolean; /** The live sheet is still filling (liveSnapshot.ts): see `keyTwinMinDistinct`. */ running?: boolean } = {}) {
  const { providers, reconciled, cleaned, rowsByStage, threaded, layouts, qualityLines, qualityReports } = fileLayoutsOf(plan, rowsIn, companyMailboxes, options.running === true);
  // THE DELIVERY CONTRACT (round 14, foundation/deliveryContract.ts): it checks the four rules on the file as it is about to be written. It is not a filter: it never removes a row or changes a value. R2, R3 and R4 only COMPLETE the description (a missing limits line, a precision cell, a mark cell
  // filled from data already in the row); R1 only reports. What it found is returned for the worker to record.
  const factsWithIncomplete = facts
    ? { ...facts, ...(options.incompleteCells ? { incompleteCells: options.incompleteCells } : {}) }
    : (options.incompleteCells ? { incompleteCells: options.incompleteCells } : undefined);
  const methodology = buildMethodology({ plan, layouts, rowsByStage, facts: factsWithIncomplete });
  // ROUND 59: what the company check found (and that no site was visited) joins the summary's «حدود هذا التسليم»
  if (qualityLines.length > 0) {
    const limits = methodology.items.find((i) => i.label === "حدود هذا التسليم");
    if (limits) limits.values = [...limits.values.filter((l) => l !== NO_LIMITS_AR), ...qualityLines.filter((l) => !limits.values.includes(l))];
  }
  // the contract never blocks or delays a delivery: if it cannot run (a plan shape it does not know), the file is written as it would have been
  let contract: { violations: ContractViolation[]; completed: Completion[]; error?: string } = { violations: [], completed: [] };
  try { contract = runContract({ requestText: String(facts?.requestText ?? ""), plan, rowsByStage, layouts, methodology, repliesJudged: options.repliesJudged === true, approvedPlan: options.approvedPlan, now: options.now ?? Date.now(), complete: options.completeContract !== false && plan.compiled?.by === "compiler", routes: routesOfFacts(facts) }); } catch (e) { contract = { violations: [], completed: [], error: String((e as Error)?.message ?? e).slice(0, 200) }; /* the file is delivered without the contract */ }
  return { providers, reconciled, cleaned, rowsByStage, threaded, layouts, methodology, contract, qualityReports };
}

export async function buildMissionFiles(plan: PricedPlan, rowsIn: Record<string, Row[]>, facts?: MissionFacts, companyMailboxes?: CompanyMailboxes, options: { repliesJudged?: boolean; /** The plan as the customer approved it (the card's number): the contract checks the promised number against it. */ approvedPlan?: PricedPlan; /** Complete the description (a missing limits line, a precision cell, a mark cell) where the delivery contract finds it missing. Default true; tests run with false to see the violations of the code itself. */ completeContract?: boolean; now?: number; /** STAGE 3 S2: lines added to the summary's «حدود هذا التسليم» (a B2B delivery's gaps, marks and removed exact duplicates, `stage3/b2bDelivery.ts`). Absent or empty: the file is exactly what it was. */ extraLimitLines?: ReadonlyArray<string>; incompleteCells?: ReadonlyArray<{ stage: string; rowId: string; column: string }>; markMissingCells?: boolean; /** D-0499: keep the summary sheet in the xlsx (the shape of a workbook delivered before the data-only change). Default false: the delivered workbook holds data sheets only. Only tests of the older shape set it. */ keepSummarySheet?: boolean } = {}): Promise<{ /** The methodology the workbook states, read from its own summary sheet before the sheet is taken out (D-0499): the worker stores it beside the delivered file. */ methodology: WorkbookMethodology | null; xlsx: Buffer; csv: string; billingLayout: WorkbookBillingLayout; /** The delivery contract (round 14): what it found before any completion, and what was completed. */ contract: { violations: ContractViolation[]; completed: Completion[]; error?: string }; /** Wrong parent-describing values of a child sheet that were replaced from the row's own parent (for the admin only). */ parentFixes: ParentColumnFix[]; /** What was taken out of the customer's cells because it named a data provider (for the admin only). */ providerFixes: ProviderCleanReport & { final: number }; /** ROUND 59: what the company check found (companyQuality.ts), for the delivery line. */ companyQuality: CompanyQualityReport[] }> {
  const { providers, reconciled, cleaned, rowsByStage, threaded, layouts, methodology, contract, qualityReports } = deliveredSheetsOf(plan, rowsIn, facts, companyMailboxes, options);
  // STAGE 3 S2: the lines a B2B delivery states (each gap, each mark, the exact duplicates removed) join the limits row of the summary; with none, nothing changes
  if (options.extraLimitLines && options.extraLimitLines.length > 0) {
    const limits = methodology.items.find((i) => i.label === "حدود هذا التسليم");
    if (limits) {
      const extraTitles = new Set(options.extraLimitLines.map((l) => l.split(":")[0].replace(/[«»]/g, "").trim()));
      const filteredExisting = limits.values.filter((l) => {
        if (l === NO_LIMITS_AR) return false;
        const title = l.split(":")[0].replace(/[«»]/g, "").trim();
        return !extraTitles.has(title);
      });
      limits.values = [...filteredExisting, ...options.extraLimitLines.filter((l) => !filteredExisting.includes(l))];
    }
  }
  const wb = new ExcelJS.Workbook();
  wb.creator = "Diger";
  const used = new Set<string>([SUMMARY_SHEET_AR.toLowerCase()]);
  const summary = wb.addWorksheet(SUMMARY_SHEET_AR, { views: [{ state: "frozen", ySplit: 1, rightToLeft: true }] });
  const sheetNameOf = new Map<string, string>();
  // where each row's id cell is, so a parent id can link to it
  const idCell = new Map<string, Map<string, string>>();
  // a mission of the new pipeline: some row carries the marks of the raw delivery (items 1.1 and 1.2)
  const newPipeline = Object.values(rowsByStage).some((rows) => rows.some((r) => r[MARKS_KEY] !== undefined));
  let hasDateColumn = false;
  let hasApproxDates = false;

  const incompleteList = options.incompleteCells ?? facts?.incompleteCells ?? [];
  const incompleteKeys = new Set(incompleteList.map((x) => `${x.stage}|${x.rowId}|${x.column}`));
  const markMissing =
    options.markMissingCells ??
    (newPipeline || plan.compiled?.by === "compiler" || plan.stages.some((s) => s.engine?.built_by === "code"));

  for (const lay of layouts) sheetNameOf.set(lay.stage.key, wordBoundarySheetName(lay.stage.title_ar, used, `مرحلة ${lay.stageIndex + 1}`));
  // the replies stage has no sheet of its own: its row of the first sheet points to the thread sheet
  for (const st of plan.stages) if (st.replies_of !== undefined && threaded.threaded.has(st.key) && sheetNameOf.has(st.replies_of)) sheetNameOf.set(st.key, sheetNameOf.get(st.replies_of)!);

  const billingLayout: WorkbookBillingLayout = [];
  // NP-14 (D-0661): the rows our own checks mark unconfirmed (billableRows.ts unconfirmedRowIds), read from what the file itself shows: the company check's «الهوية غير مؤكدة» or a possible branch, and «صانع قرار: لا» on a decision-maker ask
  const unconfirmed = unconfirmedRowIds(plan.stages, Object.fromEntries(layouts.map((l) => [l.stage.key, l.rows])), {
    companies: Object.fromEntries(layouts.filter((l) => isCompanyStage(l.stage)).map((l) => [l.stage.key, [
      ...(qualityReports.find((q) => q.stageKey === l.stage.key)?.uncertain ?? []),
      ...l.rows.filter((r) => r[COMPANY_UNCERTAIN_KEY] === "yes").map((r) => text(r.id)),
    ]])),
    notDecisionMakers: Object.fromEntries(layouts.filter((l) => l.stage.role_preference?.role === "manager").map((l) => {
      const flag = l.columns.find((c) => c.kind === "own" && c.title === DECISION_MAKER_FLAG_TITLE_AR);
      const parentById = new Map((rowsByStage[l.stage.parent_key ?? ""] ?? []).map((r) => [text(r.id), r]));
      return [l.stage.key, flag ? l.rows.filter((r) => flag.get(r, parentById.get(text(r.parent_id)) ?? null) === DECISION_MAKER_NO_AR).map((r) => text(r.id)) : []];
    })),
  });
  for (const lay of layouts) {
    const name = sheetNameOf.get(lay.stage.key)!;
    const parentLayout = lay.stage.parent_key !== null ? layouts.find((l) => l.stage.key === lay.stage.parent_key) : undefined;
    const parentByIdRow = new Map((rowsByStage[lay.stage.parent_key ?? ""] ?? []).map((r) => [text(r.id), r]));
    const headers = [...lay.columns.map((c) => c.title), ID_HEADER_AR, ...(lay.hasParent ? [PARENT_HEADER_AR] : [])];
    const billingStage = (options.approvedPlan ?? plan).stages.find((stage) => stage.key === lay.stage.key);
    const binding: WorkbookBillingSheet = { name, headers, stageKey: lay.stage.key, contacts: [] };
    lay.columns.forEach((col, index) => {
      const sourceColumn = billingStage?.columns.find((candidate) => candidate.key === col.key);
      if (col.kind === "own" && billingStage && sourceColumn &&
          requestedContactKinds(options.approvedPlan ?? plan, billingStage, sourceColumn).length > 0) {
        binding.contacts.push({ column: index + 1, key: sourceColumn.key });
      }
    });
    const mergedReplies = plan.stages.filter((stage) => stage.replies_of === lay.stage.key && threaded.threaded.has(stage.key));
    if (mergedReplies.length > 0) {
      const column = lay.columns.findIndex((col) => col.key === COMMENT_KIND_KEY) + 1;
      if (!column) throw new Error("missing comment type in workbook");
      const stageByLabel: Record<string, string> = { [COMMENT_KIND_COMMENT_AR]: lay.stage.key };
      if (mergedReplies.length === 1) {
        stageByLabel[COMMENT_KIND_REPLY_AR] = mergedReplies[0].key;
        binding.thread = { column, stageByLabel };
      } else {
        const stageByKindAndId: Record<string, string> = {};
        for (const replyStage of mergedReplies) {
          for (const row of rowsIn[replyStage.key] ?? []) {
            const key = workbookThreadKey(COMMENT_KIND_REPLY_AR, text(row.id));
            if (Object.hasOwn(stageByKindAndId, key)) throw new Error("ambiguous reply stage in workbook");
            stageByKindAndId[key] = replyStage.key;
          }
        }
        binding.thread = { column, stageByLabel, idColumn: lay.columns.length + 1, stageByKindAndId };
      }
    }
    const unconfirmedIds = unconfirmed[lay.stage.key];
    if (unconfirmedIds && unconfirmedIds.length > 0 && !binding.thread) binding.unconfirmed = { idColumn: lay.columns.length + 1, ids: unconfirmedIds };
    billingLayout.push(binding);
    const sheet = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1, rightToLeft: true }] });
    const columnValues = lay.columns.map((c) => lay.rows.map((r) => c.get(r, parentByIdRow.get(text(r.parent_id)) ?? null)));
    const dateAt = lay.columns.map((c, k) => isDateValues(c.title, c.kind === "context" ? undefined : c.key, columnValues[k]));
    if (dateAt.some(Boolean)) hasDateColumn = true;
    const languageAt = lay.columns.map((c) => isLanguageColumn(c.title, c.key));
    const phoneAt = lay.columns.map((c) => c.phone === true);
    const numericAt = lay.columns.map((c, k) => !dateAt[k] && numericColumn(columnValues[k], Boolean(c.contact)));
    // ROUND 35: the width, the wrap and the row height come from what each column HOLDS (sheetLayout.ts), not from a word of its header
    const specs = headers.map((h, j) => (j >= lay.columns.length ? columnSpec({ title: h, values: [], id: true }) : columnSpec({ title: h, values: columnValues[j], date: dateAt[j], numeric: numericAt[j] })));
    sheet.columns = specs.map((spec) => ({ width: spec.width }));
    const head = sheet.addRow(headers);
    head.eachCell((cell, col) => {
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: col > lay.columns.length ? GREY : NAVY } };
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    });
    head.height = headerHeightOf(headers, specs);
    const ids = new Map<string, string>();
    lay.rows.forEach((record, r) => {
      const parent = parentByIdRow.get(text(record.parent_id)) ?? null;
      const cellFormat: Array<string | null> = [];
      const values: ExcelJS.CellValue[] = lay.columns.map((c, k) => {
        const got = c.get(record, parent);
        // A LANGUAGE CODE IS NEVER A CUSTOMER VALUE (S1 live findings fix 4): in a mission of the new pipeline the language cells are Arabic words
        // the source's own word first; when it gives none (an empty cell), the language of the text by its script; a source that says it cannot tell keeps «غير محددة», its own word (S4: the comment language column of the comments sheet, a mark, nothing is removed)
        const labelled = newPipeline && languageAt[k] ? languageLabelAr(got) : got;
        const textKey = newPipeline && languageAt[k] ? textColumnKeyOf(lay.columns.filter((x) => x.kind !== "context").map((x) => ({ key: x.key ?? "", title: x.title }))) : null;
        const textAt = textKey !== null ? lay.columns.findIndex((x) => x.kind !== "context" && x.key === textKey) : -1;
        const v = newPipeline && languageAt[k] && (labelled === null || labelled === undefined || (typeof labelled === "string" && labelled.trim() === "")) && textAt >= 0 ? languageOfTextAr(lay.columns[textAt].get(record, parent)) : labelled;
        if (dateAt[k]) {
          // a date with no time stays a date (no time of day, no zone shift); only a real timestamp is written in Cairo time
          const day = parseDateOnly(v);
          if (day) {
            // a date computed from a relative time the source gave («قبل ٣ أيام») is written with the word «تقريبًا» before it
            const approx = c.key !== undefined && approxColumnsOf(record).includes(c.key);
            if (approx) hasApproxDates = true;
            cellFormat[k] = approx ? APPROX_DATE_NUMBER_FORMAT : DATE_ONLY_NUMBER_FORMAT;
            return dateOnlyCellDate(day);
          }
          const moment = parseMoment(v);
          if (moment) { cellFormat[k] = DATE_NUMBER_FORMAT; return cairoCellDate(moment); }
        }
        const keepBlank = (newPipeline && languageAt[k]) || (c.key !== undefined && dateUnreadColumnsOf(record).includes(c.key));
        const shown = displayMissingValue(lay.stage.key, text(record.id), c, v, keepBlank, markMissing, incompleteKeys);
        if (shown === null || shown === undefined || (typeof shown === "string" && shown.trim() === "")) { cellFormat[k] = null; return null; }
        if (typeof shown === "number" && Number.isFinite(shown)) return shown;
        if (typeof shown === "boolean") return shown ? "نعم" : "لا";
        const t = text(shown);
        if (MISSING_LABELS.has(t)) return textCell(t);
        if (numericAt[k]) return Number(t.trim());
        if (isUrl(t)) return { text: t.trim(), hyperlink: t.trim(), tooltip: t.trim() };
        return textCell(t);
      });
      values.push(textCell(text(record.id)));
      if (lay.hasParent) values.push(textCell(text(record.parent_id)));
      const row = sheet.addRow(values);
      ids.set(text(record.id), `${sheet.getColumn(lay.columns.length + 1).letter}${r + 2}`);
      // a tall row keeps every cell at its top (the short cells beside a long text are read from the first line); the row's height is set from the longest wrapped cell
      const height = rowHeightOf(values.map((value, i) => ({ value, spec: specs[i] })));
      if (height !== undefined) row.height = height;
      const vertical = height !== undefined && height > 36 ? ("top" as const) : ("middle" as const);
      row.alignment = { vertical, wrapText: true };
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.border = BORDER;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: r % 2 ? ZEBRA : WHITE } };
        cell.alignment = { vertical, wrapText: specs[col - 1]?.wrap ?? true, ...(typeof cell.value === "string" && cell.value.includes("إيميل شخصي: \u200E") ? { readingOrder: "rtl" as any } : {}) };
        if (col <= lay.columns.length && dateAt[col - 1] && cellFormat[col - 1]) { cell.numFmt = cellFormat[col - 1]!; cell.alignment = { horizontal: "center", vertical }; }
        if (phoneAt[col - 1] && phoneMayBeIncomplete(cell.value)) cell.note = PHONE_MAY_BE_INCOMPLETE_AR;
        if (cell.hyperlink) cell.font = { name: "Calibri", size: 10, color: { argb: "FF0563C1" }, underline: true };
        else if (col > lay.columns.length) cell.font = { name: "Calibri", size: 9, color: { argb: GREY } };
      });
    });
    idCell.set(lay.stage.key, ids);
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: lay.rows.length + 1, column: headers.length } };
    void parentLayout;
  }

  // the parent id is a link to the parent's row, where the parent stage has its own sheet
  for (const lay of layouts) {
    if (!lay.hasParent) continue;
    const parentName = sheetNameOf.get(lay.stage.parent_key!);
    const targets = idCell.get(lay.stage.parent_key!);
    if (!parentName || !targets) continue;
    const sheet = wb.getWorksheet(sheetNameOf.get(lay.stage.key)!)!;
    const parentColumn = lay.columns.length + 2;
    lay.rows.forEach((record, r) => {
      const target = targets.get(text(record.parent_id));
      if (!target) return;
      const cell = sheet.getRow(r + 2).getCell(parentColumn);
      cell.value = { text: text(record.parent_id), hyperlink: `#'${parentName.replace(/'/g, "''")}'!${target}`, tooltip: parentName };
      cell.font = { name: "Calibri", size: 9, color: { argb: "FF0563C1" }, underline: true };
    });
  }

  // the first sheet: what each sheet holds, and how they connect
  summary.columns = [{ width: 30 }, { width: 24 }, { width: 14 }, { width: 14 }, { width: 52 }];
  const sh = summary.addRow(["المرحلة", "الورقة", "العدد", "المتوقع", "ملاحظة"]);
  sh.eachCell((cell) => { cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: WHITE } }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; cell.alignment = { horizontal: "center", vertical: "middle" }; });
  // THE TRUTH ABOUT A PARENT STAGE, from the items themselves: how many parents were read and how many of them have items in this file (never the number the plan allowed)
  const parentCounts = parentCountsOf(plan, rowsByStage);
  plan.stages.forEach((stage, index) => {
    const rows = (rowsByStage[stage.key] ?? []).length;
    const parent = stage.parent_key !== null ? plan.stages.find((p) => p.key === stage.parent_key) : undefined;
    const child = plan.stages.find((c) => c.parent_key === stage.key && c.deliver);
    const sheetName = sheetNameOf.get(stage.key);
    const read = parentCounts[`stage_${index + 1}_read`];
    const used = parentCounts[`stage_${index + 1}_used`];
    const link = parent ? `كل عنصر هنا تابع لعنصر في مرحلة «${parent.title_ar}»` : "لا ترتبط بمرحلة سابقة";
    if (child && read !== undefined && !stage.deliver) {
      // an intermediate stage is not in the file: it says what it read and how many of what it read have results in the file
      summary.addRow([stage.title_ar, "لم تُسلَّم (مرحلة وسيطة)", `قُرئ ${formatAr(read)}، ومنها ${formatAr(used ?? 0)} لها نتائج في الملف`, `حتى ${formatAr(stage.planned_rows)}`, link]);
    } else {
      const inSheet = stage.replies_of !== undefined && threaded.threaded.has(stage.key) ? "ردود التعليقات في ورقة التعليقات نفسها، كل رد تحت تعليقه" : plan.stages.some((x) => x.replies_of === stage.key && x.deliver && threaded.threaded.has(x.key)) ? "ومعها ردودها في الورقة نفسها، كل رد تحت تعليقه" : "";
      summary.addRow([stage.title_ar, sheetName ?? (stage.deliver ? "—" : "لم تُسلَّم (مرحلة وسيطة)"), rows, stage.planned_rows, [child && used !== undefined && stage.replies_of === undefined ? `${link}؛ ومنها ${formatAr(used)} لها عناصر تابعة في الملف` : link, inSheet].filter(Boolean).join("؛ ")]);
    }
  });
  summary.addRow([]);
  // the one sentence about the delivery is built from the real counts (never from the agent's own words, which may name the requested number): «تم تسليم ٢٥٠ من ٣٠٠ تغريدة.»
  const deliveredCount = plan.stages.filter((st) => st.deliver).reduce((n, st) => n + (rowsByStage[st.key] ?? []).length, 0);
  // a delivery short of the CARD the customer approved is told against the card's total (the same number the final line and the notice say); one that fills a card with a lowered target is told against the request
  // the replies come in addition (replies.ts): the delivery is told against the top-level rows the customer asked for, the replies delivered are added to both sides
  // the replies JUDGED against the counters of the delivered comments (S9: the run applied withRepliesJudged) are told as the site and the notice tell them: against their counters (live D3: «٦٣ من ٦٦» on the site, «٦٣ من ٦٣» here). Otherwise exactly as before.
  const requestedCount = promisedTotalOf(plan, Object.fromEntries(plan.stages.map((st) => [st.key, (rowsByStage[st.key] ?? []).length])), options.repliesJudged === true).promised;
  // ROUND 58: a delivery of companies with their contacts says how many COMPANIES it holds (the priced total is «عنصر», never that many companies)
  const breakdown = deliveredBreakdownAr(entityStagesOfPriced(plan.stages), Object.fromEntries(plan.stages.map((st) => [st.key, (rowsByStage[st.key] ?? []).length])));
  const intro = summary.addRow([`تم تسليم ${deliveredOfAr(deliveredCount, requestedCount, itemNounOfPlan(plan))}.${breakdown ? ` ${breakdown}` : ""}`]);
  summary.mergeCells(intro.number, 1, intro.number, 5);
  intro.alignment = { wrapText: true, readingOrder: "rtl" as any, vertical: "middle" };
  intro.height = 32;
  intro.font = { name: "Calibri", size: 11, bold: true };
  const parentLinked = layouts.some((l) => l.hasParent && sheetNameOf.has(l.stage.parent_key!) && (idCell.get(l.stage.parent_key!)?.size ?? 0) > 0);
  // ROUND 27 (item 4): the columns whose cells say «غير متاح» (the counters and fields the source did not give), counted per sheet from the real cells
  const unavailable: UnavailableFact[] = layouts.flatMap((lay) => lay.columns.filter((c) => c.availability).flatMap((c) => {
    const parentOf = new Map((rowsByStage[lay.stage.parent_key ?? ""] ?? []).map((r) => [text(r.id), r]));
    const missing = lay.rows.filter((r) => c.get(r, parentOf.get(text(r.parent_id)) ?? null) === COUNTER_UNAVAILABLE_AR).length;
    return missing > 0 ? [{ sheetAr: lay.stage.title_ar, columnAr: c.title, missing, total: lay.rows.length }] : [];
  }));
  const note = summary.addRow([workbookNoteAr({ sheets: layouts.length, hasParentColumn: layouts.some((l) => l.hasParent), parentLinked, hasDateColumn, hasApproxDates, hasRowNumber: layouts.some((l) => l.columns[0]?.key === "__row_number"), ...(unavailable.length > 0 ? { unavailable } : {}) })]);
  summary.mergeCells(note.number, 1, note.number, 5);
  note.alignment = { wrapText: true, readingOrder: "rtl" as any };
  note.height = unavailable.length > 0 ? 34 + 17 * unavailable.length : 34;
  addMethodologySection(summary, methodology);
  summary.autoFilter = { from: { row: 1, column: 1 }, to: { row: plan.stages.length + 1, column: 5 } };
  // THE LAST LOOK, at every cell of every sheet: an address of a provider is taken out; in the texts we write (the first sheet and the headings) a provider's name is taken out too
  let finalFixes = 0;
  wb.eachSheet((sheet) => {
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const v = cell.value;
        const ours = sheet.name === SUMMARY_SHEET_AR || rowNumber === 1;
        const fix = (t: string): string => { const a = withoutProviderUrls(t, providers); return ours ? withoutProviderNames(a, providers) : a; };
        if (typeof v === "string") { const f = fix(v); if (f !== v) { cell.value = f === "" ? null : f; finalFixes += 1; } }
        else if (v && typeof v === "object" && "hyperlink" in v && typeof (v as { hyperlink?: unknown }).hyperlink === "string") {
          const link = String((v as { hyperlink: string }).hyperlink);
          if (isProviderUrl(link, providers)) { cell.value = null; finalFixes += 1; }
        }
      });
    });
  });
  for (const binding of billingLayout) {
    const sheet = wb.getWorksheet(binding.name)!;
    binding.headers = binding.headers.map((_, index) => sheet.getCell(1, index + 1).text);
  }
  // D-0499: THE CUSTOMER'S EXCEL HOLDS DATA ONLY. The summary sheet (what each sheet holds, the counts, the methodology, the limits) is read once, here, by the very reader the methodology PDF used to read the delivered file with, and the sheet is taken out; the
  // data sheets are written exactly as they were (nothing in them points at the summary). What the reader gave is returned for the worker to store beside the file.
  const methodologyStated = methodologyOfWorkbook(wb);
  if (options.keepSummarySheet !== true) wb.removeWorksheet(summary.id);
  const xlsx = Buffer.from(await wb.xlsx.writeBuffer());

  // the CSV: the deepest delivered stage, the same columns as its sheet
  const last = layouts[layouts.length - 1];
  const esc = (v: unknown) => `"${csvText(text(v)).replace(/"/g, '""')}"`;
  const lines: string[] = [];
  if (last) {
    const parentByIdRow = new Map((rowsByStage[last.stage.parent_key ?? ""] ?? []).map((r) => [text(r.id), r]));
    lines.push([...last.columns.map((c) => c.title), ID_HEADER_AR, ...(last.hasParent ? [PARENT_HEADER_AR] : [])].map(esc).join(","));
    const lastDates = last.columns.map((c) => isDateValues(c.title, c.kind === "context" ? undefined : c.key, last.rows.map((r) => c.get(r, parentByIdRow.get(text(r.parent_id)) ?? null))));
    for (const r of last.rows) {
      lines.push([
        ...last.columns.map((c, k) => {
          const v = c.get(r, parentByIdRow.get(text(r.parent_id)) ?? null);
          if (lastDates[k]) {
            const day = parseDateOnly(v);
            if (day) return approxColumnsOf(r).includes(c.key ?? "") ? `${dateOnlyText(day)} (${APPROX_WORD_AR})` : dateOnlyText(day);
            const moment = parseMoment(v);
            if (moment) return cairoText(moment);
          }
          const keepBlank = (newPipeline && isLanguageColumn(c.title, c.key)) || (c.key !== undefined && dateUnreadColumnsOf(r).includes(c.key));
          const shown = displayMissingValue(last.stage.key, text(r.id), c, v, keepBlank, markMissing, incompleteKeys);
          return shown;
        }),
        r.id,
        ...(last.hasParent ? [r.parent_id] : []),
      ].map(esc).join(","));
    }
  }
  // the CSV gets the same last look
  const csvOut = withoutProviderUrls(`﻿${lines.join("\r\n")}`, providers);
  if (csvOut !== `﻿${lines.join("\r\n")}`) finalFixes += 1;
  return { methodology: methodologyStated, xlsx, csv: csvOut, billingLayout, contract, parentFixes: reconciled.fixes, providerFixes: { ...cleaned.report, final: finalFixes }, companyQuality: qualityReports };
}
