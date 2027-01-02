import { formatAr, toArabicDigits } from "../arabicDigits";
import { cutListCopies } from "./listInputs";
import { AGENT_MAX_DELIVERED_ROWS, AGENT_PEOPLE_PAGES_MAX, AGENT_REPLIES_PER_COMMENT_DEFAULT, AGENT_REPLIES_PER_COMMENT_MAX } from "./constants";
import { textKeyOf } from "./contract";
import { FILTER_KINDS, filterVerdict, isEnabled, kindsPromisedBy, yieldReadOf, type FilterKind } from "./filters";
import { countAr, itemNounOf, itemNounOfPlan, type ItemNoun } from "./itemNoun";
import { editedHeadlineAr, entityStagesOfPriced } from "./entityCount";
import { PAID_SOURCES_NONE_AR, PAID_SOURCES_REQUIRED_AR, applyPaidSourcesSide, cheaperPaidSourcesDefault, lockedColumnKeys, pendingPaidStages, stagePriceInputs, targetStageKey, type PlanColumn, type PricedPlan, type PricedStage } from "./plan";
import { emailStatusKeysOf } from "./contactFinders";
import { carriedRevision, priceMissionByCode, type MissionPriceResult } from "./price";
import { classifyRows } from "./relevance";
import { countedQuantities } from "./quantity";
import { repliesEstimateFor } from "./replies";
import { childCountOf } from "./childCount";
import { splitPromise } from "./completeCount";
import { reenforceEditedPlan } from "./editEnforcement";
import { loadTregCatalog, type TregCatalog } from "../treg/catalog";
import { costFollowsRows, stageQuoteFloorCostUsd, unitCost } from "../modelPlanner/pricing";
import { ONE_SHOT_NOTE_MARK, oneShotNoteAr, oneShotSizeOf, sealJobCopies } from "../treg/asyncJobs";
import { storedPlanReplanReason, ZERO_MATCH_REPLAN_AR } from "./zeroMatch";
import { fundedCountSchedule, fundedPagesWithin, hasPaidSchedule, type FundedCount } from "./fundedScope";

/**
 * THE CUSTOMER EDITS THE PLAN ITSELF (the card's «عدّل الخطة»), without cancelling and retyping: the number of items, the period, the language, each exclusion the card shows (replies, reposts, accounts, places) on or off, and the main
 * columns. The edit is applied to the STORED plan by code, checked again against what the mapping really gives (a locked column cannot be switched off, a filter the mapping cannot enforce is not offered), and PRICED AGAIN BY CODE
 * with the same function that priced it (the model never decides a price); the result is shown again for approval. Pure: no I/O (the caller stores it).
 */
export interface PlanEdits {
  /** The number of items the customer wants: the target of the stage their quantity counts. */
  count?: number;
  stages?: Array<{
    key: string;
    /** For a stage that hangs on another (the people of each company): how many items per item of the parent. */
    per_parent?: number | "all";
    /** For a people stage read in depth: how many pages of the source are read for each parent (lower = cheaper). */
    pages?: number;
    /** For the COMMENTS stage: whether the replies of its comments are delivered too (off: the replies stage leaves the plan and the price falls to the comments' own; on: it comes back). */
    replies?: boolean;
    /** For the COMMENTS stage while its replies are on: the most replies read for each comment (1 to 50; the default is 10); the replies planned and the price follow it by code. */
    replies_per_comment?: number;
    /** The keys of the columns that stay in the file (the others are hidden; hidden ones may be switched back on). */
    columns?: string[];
    filters?: Array<{ kind: FilterKind; enabled?: boolean; lang?: "ar" | "en"; days?: number }>;
    /** A stage with a paid sources switch (A3, D-0440/D-0445): true = run the sealed side with the paid sources and confirm THIS stage's paid consent; false = the sealed proven-free side. Only the sealed sides are ever applied. */
    paid_sources?: boolean;
  }>;
}

/**
 * A refused edit; `code: "over_cap"` with the price that went over the cap (A3, HoCR note: the preview reads the over-cap reason from the type, not from a missing price);
 * `code: "zero_match_replan"` (DT-20261212 Bushehr PR-1, D-0574): the STORED plan carries a stage whose sample showed nothing on the subject, so no edit is priced; the customer plans again.
 */
export type PlanEditResult =
  | { ok: true; plan: PricedPlan }
  | { ok: false; errorAr: string; code: "zero_match_replan"; price?: undefined }
  | { ok: false; errorAr: string; code?: "over_cap"; price?: MissionPriceResult };
const fail = (errorAr: string): PlanEditResult => ({ ok: false, errorAr });
export const COUNT_REPLAN_AR = "حدّثنا حساب السعر بعد تجهيز هذه الخطة، فلا يمكن تغيير العدد فيها. يمكنك اعتمادها كما هي، أو الضغط على «اكتب الطلب من جديد» وإرساله بالعدد الذي تريده.";
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface EditContext {
  /** The mapped items of the page a stage's yield was measured on (null: unavailable, the measured yield stays). */
  yieldRows?: (stage: PricedStage) => Array<Record<string, unknown>> | null;
  now?: number;
  /** The catalog the one-shot sizes are read from (tests pass one; default: the loaded catalog). */
  catalog?: TregCatalog;
}

/** A count written in a sentence of the plan, moved to the new count (Arabic-Indic or Western digits, standing alone). */
function replaceCount(text: string, from: number, to: number): string {
  if (from === to) return text;
  const ar = toArabicDigits(from);
  return text.replace(new RegExp(`(?<![0-9٠-٩])(?:${ar}|${from})(?![0-9٠-٩])`, "g"), toArabicDigits(to));
}

const escapeRe = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A COUNT OF THIS NOUN IN A TEXT, MOVED TO THE NEW COUNT IN THE RIGHT FORM («أعلى ١٠ تعليقات» -> «أعلى تعليقين» -> «أعلى ٣ تعليقات»). Golden run round 2, G4: the customer edited the comments per video from 10 to 2 and the stage's title, which is the sheet's name and its line on the card,
 * kept saying ten. Only a number standing in front of THIS noun's own forms (or the noun's spelled count) is moved, so a number of another thing in the same sentence («٥ فيديوهات») is never touched.
 */
export function restateNounCount(text: string, from: number, to: number, noun: ItemNoun): string {
  if (from === to || !text) return text;
  const alternatives = [
    `(?<![0-9٠-٩])(?:${escapeRe(toArabicDigits(from))}|${from})\\s+(?:${[noun.plural, noun.tamyiz, noun.singular].map(escapeRe).join("|")})(?![\\p{L}])`,
    ...[countAr(from, noun), countAr(from, noun, { subject: true })].filter((x, i, a) => a.indexOf(x) === i).map((x) => `(?<![\\p{L}])${escapeRe(x)}(?![\\p{L}])`),
  ];
  return text.replace(new RegExp(alternatives.join("|"), "gu"), countAr(to, noun));
}

const isDigitOrSep = (ch: string | undefined): boolean =>
  ch !== undefined && ((ch >= "0" && ch <= "9") || (ch >= "٠" && ch <= "٩") || ch === "٬" || ch === ",");

const isSpace = (ch: string | undefined): boolean =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

export function capPhraseAr(n: number): string {
  return `بحد أقصى ${formatAr(n)}`;
}

function capPhraseFormsAr(n: number): string[] {
  const formatted = capPhraseAr(n);
  const digits = `بحد أقصى ${toArabicDigits(n)}`;
  return formatted === digits ? [formatted] : [formatted, digits];
}

function findCapPhrase(text: string, forms: string[], fromPos: number): { idx: number; end: number } | null {
  let pos = fromPos;
  while (pos < text.length) {
    let bestIdx = -1;
    let bestLen = 0;
    for (const form of forms) {
      const idx = text.indexOf(form, pos);
      if (idx >= 0 && (bestIdx < 0 || idx < bestIdx || (idx === bestIdx && form.length > bestLen))) {
        bestIdx = idx;
        bestLen = form.length;
      }
    }
    if (bestIdx < 0) return null;
    const end = bestIdx + bestLen;
    if (!isDigitOrSep(text[end])) return { idx: bestIdx, end };
    pos = bestIdx + 1;
  }
  return null;
}

export function replaceCapPhraseAr(text: string, from: number, to: number): string {
  if (!text || from === to) return text;
  const forms = capPhraseFormsAr(from);
  const replacement = capPhraseAr(to);
  let out = "";
  let last = 0;
  while (true) {
    const match = findCapPhrase(text, forms, last);
    if (!match) break;
    out += text.slice(last, match.idx) + replacement;
    last = match.end;
  }
  return last === 0 ? text : out + text.slice(last);
}

export function hasStaleCapNoteAr(text: string, oldCap: number): boolean {
  if (!text || oldCap <= 0) return false;
  const forms = capPhraseFormsAr(oldCap);
  let pos = 0;
  while (true) {
    const match = findCapPhrase(text, forms, pos);
    if (!match) return false;
    let j = match.end;
    while (j < text.length && isSpace(text[j])) j++;
    if (j > match.end && text.startsWith("لكل", j)) {
      const after = text[j + 3];
      if (after === undefined || isSpace(after)) return true;
    }
    pos = match.idx + 1;
  }
}

/** The count per item of the parent moved in every sentence of the plan that states it with the stage's noun: the stage's title, the headline, each explanation, the assumptions. */
function restatePerParent(plan: PricedPlan, stage: PricedStage, from: number, to: number): void {
  const noun = itemNounOf(stage.title_ar);
  if (noun.key === itemNounOf("").key) return;
  stage.title_ar = restateNounCount(stage.title_ar, from, to, noun);
  plan.summary_ar = restateNounCount(plan.summary_ar, from, to, noun);
  for (const s of plan.stages) if (s.how_ar) s.how_ar = restateNounCount(s.how_ar, from, to, noun);
  if (plan.assumptions_ar) plan.assumptions_ar = plan.assumptions_ar.map((a) => restateNounCount(a, from, to, noun));
  // the planner's cap note («... بحد أقصى ٥٠٠ لكل عنصر») is our own sentence: its number follows the customer's edit, never left saying the old cap (whole-number match only to avoid prefix collisions like 50 vs 500)
  if (plan.notes_ar) {
    plan.notes_ar = plan.notes_ar.map((n) => replaceCapPhraseAr(n, from, to));
  }
}

/** The sentences of the plan that carry a count, kept consistent with the new target; a sentence whose count cannot be moved is replaced by a sentence built here (never left saying the old number). */
function restateCounts(plan: PricedPlan, from: number, to: number): void {
  const targets = new Set<number>(plan.stages.flatMap((s) => [s.planned_rows, ...(s.per_parent_rows ? [s.per_parent_rows] : [])]));
  const titles = plan.stages.map((s) => s.title_ar);
  const stale = (text: string): boolean => countedQuantities(text, titles).some((q) => !targets.has(q.value));
  // ROUND 58 (live, msn_088c): the count is first restated with the target step's own noun in the right form («١٢ شركة» -> «٩ شركات», never «٩ شركة»); a bare number left after it is moved as before
  const targetKey = targetStageKey(plan);
  const noun = itemNounOf(plan.stages.find((s) => s.key === targetKey)?.title_ar ?? "");
  const restate = (text: string): string => replaceCount(noun.key === itemNounOf("").key ? text : restateNounCount(text, from, to, noun), from, to);
  plan.summary_ar = restate(plan.summary_ar);
  if (stale(plan.summary_ar)) plan.summary_ar = editedHeadlineAr(entityStagesOfPriced(plan.stages)) ?? `تجمع لك ${countAr(to, itemNounOfPlan(plan))} بحسب خطتك المعدّلة.`;
  for (const s of plan.stages) if (s.how_ar) { s.how_ar = restate(s.how_ar); if (stale(s.how_ar)) delete s.how_ar; }
  if (plan.assumptions_ar) plan.assumptions_ar = plan.assumptions_ar.map(restate).filter((a) => !stale(a));
}

/** A count the paid schedule of this card cannot carry: said at the edit, the card stays as it was. */
export const FUNDED_COUNT_REFUSED_AR = "لا يمكن تعديل العدد إلى هذا الرقم في هذه الخطة. اكتب طلبك من جديد بالعدد الذي تريده.";

export function applyPlanEdits(planIn: PricedPlan, editsIn: unknown, ctx: EditContext = {}): PlanEditResult {
  // DT-20261212 Bushehr PR-1 (D-0574): a stored stage whose sample showed nothing on the subject (0 matching, 0 to review) is never priced by an edit (with or without its measured page): re-plan
  if (storedPlanReplanReason(planIn)) return { ok: false, errorAr: ZERO_MATCH_REPLAN_AR, code: "zero_match_replan" };
  if (!isRecord(editsIn)) return fail("تعذّر قراءة تعديلك. حاول مرة أخرى.");
  const plan = JSON.parse(JSON.stringify(planIn)) as PricedPlan;
  const rowsAtStart = new Map(plan.stages.map((s) => [s.key, s.planned_rows] as const));
  // THE CUSTOMER'S EDIT SETS THE NUMBERS (S5): a promise fixed by the counters (`promise_total`) no longer caps a stage the customer changed
  for (const st of plan.stages) delete st.promise_total;
  const now = ctx.now ?? Date.now();

  // 0. THE PAID SOURCES SWITCH (A3, D-0440/D-0445), BEFORE the count, the filters and the replies of the same edit, so the one re-pricing at the end prices everything once. Only the stage named by the
  // edit changes, only to one of its two SEALED sides, and the consent written is that stage's own
  const sourceEdits = Array.isArray(editsIn.stages) ? editsIn.stages : [];
  for (const e of sourceEdits) {
    if (!isRecord(e) || !("paid_sources" in e)) continue;
    if (typeof e.paid_sources !== "boolean") return fail("تعذّر قراءة تعديلك. حاول مرة أخرى.");
    const key = String(e.key ?? "");
    const at = plan.stages.findIndex((x) => x.key === key);
    if (at < 0) return fail("هذه المرحلة غير موجودة في الخطة.");
    const sealed = plan.stages[at].paid_sources;
    if (!sealed) return fail(PAID_SOURCES_NONE_AR);
    if (e.paid_sources === false && sealed.paid_only === true) return fail(PAID_SOURCES_REQUIRED_AR);
    const next = applyPaidSourcesSide(plan, key, e.paid_sources ? sealed.with_paid : sealed.free_only);
    const st = next.stages[at];
    st.paid_sources = { ...sealed, on: e.paid_sources };
    if (e.paid_sources) st.paid_consent = "given"; else delete st.paid_consent;
    plan.stages = next.stages;
  }

  // 1. THE NUMBER OF ITEMS: the target of the stage the customer's quantity counts; what hangs on it follows in proportion, and a parent that cannot give that many grows
  if (editsIn.count !== undefined && editsIn.count !== null) {
    const asked = Number(editsIn.count);
    if (!Number.isInteger(asked) || asked < 1 || asked > AGENT_MAX_DELIVERED_ROWS) return fail(`العدد لازم يكون رقمًا صحيحًا من ${toArabicDigits(1)} إلى ${toArabicDigits(AGENT_MAX_DELIVERED_ROWS)}.`);
    const key = targetStageKey(plan);
    const target = plan.stages.find((s) => s.key === key);
    if (!target) return fail("لا توجد مرحلة يُعدَّل عددها.");
    // O-FIBER-NOPLAN PR-2: a stage that reads the customer's own list never grows past the items given
    const listTotal = target.engine?.list_input?.total;
    const count = typeof listTotal === "number" && listTotal >= 1 ? Math.min(asked, listTotal) : asked;
    const before = target.planned_rows;
    const rowsBefore = new Map(plan.stages.map((x) => [x.key, x.planned_rows] as const));
    const setRows = (s: PricedStage, rows: number) => { s.planned_rows = rows; s.expected_rows = rows; };
    setRows(target, count);
    // up: a parent must be able to give that many (parent rows x items per parent)
    let child = target;
    for (let guard = 0; child.parent_key !== null && guard < 8; guard += 1) {
      const parent = plan.stages.find((s) => s.key === child.parent_key);
      if (!parent) break;
      if (child.engine?.fill_total_across_parents === true && child.per_parent_rows === undefined) break;
      const per = Math.max(1, child.per_parent_rows ?? 1);
      if (parent.planned_rows * per < child.planned_rows) setRows(parent, Math.ceil(child.planned_rows / per));
      child = parent;
    }
    // down: what hangs on a stage whose rows changed follows in proportion (never above what its parent gives)
    const changed = new Map<string, number>([[target.key, target.planned_rows / Math.max(1, before)]]);
    for (const s of plan.stages) {
      if (s.parent_key === null || s.key === target.key) continue;
      const ratio = changed.get(s.parent_key);
      if (ratio === undefined) continue;
      const parent = plan.stages.find((p) => p.key === s.parent_key)!;
      const proportional = Math.round(s.planned_rows * ratio);
      const unbounded = s.engine?.fill_total_across_parents === true && s.per_parent_rows === undefined;
      const rows = Math.max(1, unbounded ? proportional : Math.min(parent.planned_rows * Math.max(1, s.per_parent_rows ?? 1), proportional));
      changed.set(s.key, rows / Math.max(1, s.planned_rows));
      setRows(s, rows);
    }
    // DT-20261208-crawl4ai-fix P0-4: a stage whose source reads at most N in one call (a job-only source's one-shot size) is planned at N; the asked count is kept and said before approval,
    // and the run's sealed size follows the planned count
    const catalog = ctx.catalog ?? loadTregCatalog();
    plan.notes_ar = (plan.notes_ar ?? []).filter((n) => !n.includes(ONE_SHOT_NOTE_MARK));
    for (const s of plan.stages) {
      const cap = oneShotSizeOf(catalog, s.endpoint_id);
      if (cap === null) continue;
      const asked = s.planned_rows;
      if (asked > cap) { s.requested_rows = asked; setRows(s, cap); plan.notes_ar.push(oneShotNoteAr(asked, cap)); } else delete s.requested_rows;
    }
    // Gate 2 P0-2: every runnable copy of a job-only source (the recipe, its alternatives, the side copies) follows the applied count
    sealJobCopies(plan.stages, catalog).forEach((sealed, i) => { if (sealed !== plan.stages[i]) Object.assign(plan.stages[i], sealed); });
    // O-FIBER-NOPLAN PR-2 (HoCR G1-r1 P0-2): every runnable copy of a customer-list stage reads exactly its new count of the list (the recipe, its alternatives, the named sources, both paid sides)
    cutListCopies(plan.stages).forEach((cut, i) => { if (cut !== plan.stages[i]) Object.assign(plan.stages[i], cut); });
    if (plan.notes_ar.length === 0) delete plan.notes_ar;
    const applied = target.planned_rows;
    plan.quantity = { requested: count, stage_key: target.key, target: applied, source: "edit" };
    restateCounts(plan, before, applied);
    // a title that carries the stage's own count follows it (it is the sheet's name and the stage's line on the card)
    for (const x of plan.stages) { const was = rowsBefore.get(x.key); if (was !== undefined && was !== x.planned_rows) x.title_ar = restateNounCount(x.title_ar, was, x.planned_rows, itemNounOf(x.title_ar)); }
  }

  // 2. THE COLUMNS AND THE FILTERS of each stage named in the edit (a filter whose value the customer changed makes the model's sentence about it stale: it is replaced by the code's own)
  const changedKinds = new Set<FilterKind>();
  let perEdited = false;
  const allEdited = new Set<string>();
  const repliesPer = new Map<string, number>();
  const stageEdits = Array.isArray(editsIn.stages) ? editsIn.stages : [];
  for (const e of stageEdits) {
    if (!isRecord(e)) return fail("تعذّر قراءة تعديلك. حاول مرة أخرى.");
    const stage = plan.stages.find((s) => s.key === String(e.key ?? ""));
    if (!stage) return fail("هذه المرحلة غير موجودة في الخطة.");
    // the replies stage is the comments' own: its number per comment, its columns and its filters are code's (replies.ts); the customer's choice is the switch on the comments stage
    if (stage.replies_of !== undefined && (e.per_parent !== undefined || e.pages !== undefined || e.columns !== undefined || e.filters !== undefined || e.replies_per_comment !== undefined)) return fail("الردود يحدّد برنامجنا عددها وأعمدتها؛ يمكنك إيقافها أو تشغيلها من خيار الردود في التعليقات.");
    if (e.replies !== undefined) {
      if (typeof e.replies !== "boolean") return fail("تعذّر قراءة تعديلك. حاول مرة أخرى.");
      const at = plan.stages.findIndex((x) => x.replies_of === stage.key);
      if (e.replies === false && at >= 0) {
        plan.replies_off = plan.stages[at];
        plan.stages.splice(at, 1);
        plan.replies_status = "off";
      } else if (e.replies === true && at < 0) {
        if (plan.replies_off?.replies_of !== stage.key) return fail("لا ردود متاحة في هذه الخطة.");
        const back = plan.stages.findIndex((x) => x.key === stage.key);
        plan.stages.splice(back + 1, 0, plan.replies_off);
        delete plan.replies_off;
        delete plan.replies_status;
      } else if (e.replies === false && at < 0 && plan.replies_off?.replies_of !== stage.key) return fail("لا ردود متاحة في هذه الخطة.");
    }
    if (e.replies_per_comment !== undefined) {
      // THE REPLIES READ FOR EACH COMMENT: a whole number from 1 to the cap, only while the stage's replies are in the plan; the replies planned and the price follow it below, by the same rule that built them
      const n = Number(e.replies_per_comment);
      if (!plan.stages.some((x) => x.replies_of === stage.key)) return fail("لا ردود متاحة في هذه الخطة.");
      if (!Number.isInteger(n) || n < 1 || n > AGENT_REPLIES_PER_COMMENT_MAX) return fail(`عدد الردود لكل تعليق لازم يكون رقمًا صحيحًا من ${toArabicDigits(1)} إلى ${toArabicDigits(AGENT_REPLIES_PER_COMMENT_MAX)}.`);
      repliesPer.set(stage.key, n);
    }
    if (e.per_parent !== undefined) {
      // THE COUNT PER ITEM OF THE PARENT («صناع القرار» of each company): a whole number from 1; the stage's rows follow (parent rows x count) and the plan is priced again below
      const parent = stage.parent_key === null ? undefined : plan.stages.find((s) => s.key === stage.parent_key);
      if (!parent) return fail("هذا العدد خاص بالمراحل التابعة لمرحلة أخرى.");
      // THE REAL COUNTERS OF THE CHOSEN PARENTS (S7): the plan keeps the rows of the parents it chose (`pinned_rows`), with their own comment counters; «all» and any number up to the largest counter are allowed (the limit of 100 contradicted «all comments»)
      const counters = (parent.pinned_rows ?? []).map((r) => childCountOf(r)).filter((c): c is number => c !== null && c > 0);
      const largest = counters.length > 0 ? Math.max(...counters) : 0;
      if (e.per_parent === "all") {
        if (counters.length === 0) return fail("لا نعرف عدّاد التعليقات لكل فيديو في هذه الخطة، فاكتب العدد المطلوب لكل فيديو.");
        const total = counters.reduce((a, b) => a + b, 0);
        const repliesStage = plan.stages.find((x) => x.replies_of === stage.key);
        const split = repliesStage ? splitPromise(total, repliesStage.replies_sample_counts) : { comments: total, replies: 0 };
        stage.per_parent_rows = largest;
        stage.planned_rows = split.comments;
        stage.expected_rows = split.comments;
        stage.all_children = true;
        if (repliesStage && split.replies > 0) {
          const est = repliesEstimateFor(repliesStage, split.comments, repliesStage.per_parent_rows ?? AGENT_REPLIES_PER_COMMENT_DEFAULT, 0);
          repliesStage.planned_rows = split.replies;
          repliesStage.expected_rows = split.replies;
          repliesStage.measured_cost_per_row_usd = est.costPerRowUsd * (est.rows / split.replies);
          repliesStage.promise_total = total;
          delete repliesStage.replies_open;
          stage.promise_total = total;
        }
        plan.assumptions_ar = [...(plan.assumptions_ar ?? []).filter((a) => !a.startsWith("اعتمدنا")), "اعتمدنا كل التعليقات على كل فيديو حسب تعديلك."];
        allEdited.add(stage.key);
        continue;
      }
      const per = Number(e.per_parent);
      const cap = Math.max(100, largest, Number(stage.per_parent_rows) || 0, Number(stage.children_cap_per_parent) || 0);
      if (!Number.isInteger(per) || per < 1 || per > cap) return fail(`العدد لكل ${itemNounOf(parent.title_ar).singular} لازم يكون رقمًا صحيحًا من ${toArabicDigits(1)} إلى ${toArabicDigits(cap)}${largest > 100 ? "، أو اكتب «كل»" : ""}.`);
      const perBefore = stage.per_parent_rows ?? per;
      stage.per_parent_rows = per;
      restatePerParent(plan, stage, perBefore, per);
      stage.planned_rows = parent.planned_rows * per;
      stage.expected_rows = stage.planned_rows;
      // the line that said the count was code's default is the customer's own now; a sentence that still carries the old count is dropped
      plan.assumptions_ar = [...(plan.assumptions_ar ?? []).filter((a) => !a.startsWith("لم تحدد عدد") && !a.startsWith("اعتمدنا")), `اعتمدنا ${toArabicDigits(per)} لكل ${itemNounOf(parent.title_ar).singular} حسب تعديلك.`];
      perEdited = true;
    }
    if (e.pages !== undefined) {
      // THE DEPTH of a people stage (pages of the source for each company): a whole number from 1 to the maximum; the plan is priced again below by the same function
      const pages = Number(e.pages);
      if (!(Number(stage.pages_per_parent) >= 1) || !stage.role_preference) return fail("هذا الخيار خاص بمرحلة صناع القرار في كل شركة.");
      if (!Number.isInteger(pages) || pages < 1 || pages > AGENT_PEOPLE_PAGES_MAX) return fail(`عدد صفحات البحث لازم يكون رقمًا صحيحًا من ${toArabicDigits(1)} إلى ${toArabicDigits(AGENT_PEOPLE_PAGES_MAX)}.`);
      stage.pages_per_parent = pages;
    }
    if (Array.isArray(e.columns)) {
      const all: PlanColumn[] = [...stage.columns, ...(stage.hidden_columns ?? [])];
      const on = new Set(e.columns.map((k) => String(k)));
      for (const k of on) if (!all.some((c) => c.key === k)) return fail("عمود غير موجود في هذه المرحلة.");
      // a field a check reads that is not a column of the file at all (a hidden reply flag) is not the customer's to switch
      for (const k of lockedColumnKeys(stage)) if (all.some((c) => c.key === k) && !on.has(k)) return fail("لا يمكن حذف هذا العمود؛ تعتمد عليه فحوص الخطة.");
      if (on.size < 1) return fail("اترك عمودًا واحدًا على الأقل في الملف.");
      const keepStatus = emailStatusKeysOf(plan.contact_steps, { key: stage.key, columns: all });
      stage.columns = all.filter((c) => on.has(c.key) || keepStatus.has(c.key));
      const hidden = all.filter((c) => !on.has(c.key) && !keepStatus.has(c.key));
      if (hidden.length > 0) stage.hidden_columns = hidden; else delete stage.hidden_columns;
    }
    if (Array.isArray(e.filters)) {
      for (const fe of e.filters) {
        if (!isRecord(fe) || !FILTER_KINDS.includes(fe.kind as FilterKind)) return fail("خيار غير معروف.");
        const f = (stage.filters ?? []).find((x) => x.kind === fe.kind);
        if (!f) return fail("هذا الخيار غير متاح لهذه الخطة.");
        if (fe.enabled !== undefined) { if (fe.enabled === false) f.enabled = false; else delete f.enabled; }
        if (fe.lang !== undefined) {
          if (f.kind !== "language" || (fe.lang !== "ar" && fe.lang !== "en")) return fail("اللغة المتاحة هي العربية أو الإنجليزية.");
          if (f.lang !== fe.lang) changedKinds.add("language");
          f.lang = fe.lang;
        }
        if (fe.days !== undefined) {
          const days = Number(fe.days);
          if (f.kind !== "period" || !Number.isInteger(days) || days < 1 || days > 3650) return fail("الفترة لازم تكون عدد أيام صحيحًا من ١ إلى ٣٦٥٠.");
          if (f.days !== days || f.from || f.to) changedKinds.add("period");
          f.days = days; delete f.from; delete f.to;
        }
      }
    }
  }

  if (perEdited) restateCounts(plan, 0, 0);
  // a sentence of the plan that promises what a filter the customer just switched OFF used to enforce is not left on the card: the headline becomes a sentence built here, the stage's explanation is dropped
  const offKinds = new Set(plan.stages.flatMap((s) => (s.filters ?? []).filter((f) => !isEnabled(f)).map((f) => f.kind)));
  const stalePromise = (text: string): boolean => kindsPromisedBy(text).some((k) => offKinds.has(k) || changedKinds.has(k));
  if (plan.assumptions_ar) plan.assumptions_ar = plan.assumptions_ar.filter((a) => !kindsPromisedBy(a).some((k) => changedKinds.has(k)));
  if (stalePromise(plan.summary_ar)) plan.summary_ar = editedHeadlineAr(entityStagesOfPriced(plan.stages)) ?? `تجمع لك ${countAr(plan.stages.filter((s) => s.deliver).reduce((n, s) => n + s.planned_rows, 0), itemNounOfPlan(plan))} بحسب خطتك المعدّلة.`;
  for (const s of plan.stages) if (s.how_ar && stalePromise(s.how_ar)) delete s.how_ar;

  // D-0502 fix 4: A MODEL-FIRST CARD'S ENFORCEMENT IS DERIVED AGAIN from the edited filters and the stored recipe evidence (level, English tag requirement, constraints, gap lines), before the yield reads the filters; an edit no recipe can enforce is refused, never saved as a promise
  {
    const re = reenforceEditedPlan(plan);
    if (!re.ok) return fail("هذا الخيار غير متاح لهذه الخطة.");
    plan.stages = re.plan.stages;
    if (re.plan.notes_ar) plan.notes_ar = re.plan.notes_ar;
    plan.compiled = re.plan.compiled;
  }

  // 3. THE YIELD again where the measured page is available: a filter switched on changes how many items of a page match, and the price rests on the cost per MATCHING item
  for (const s of plan.stages) {
    if (!s.relevance) continue;
    const mapped = ctx.yieldRows?.(s) ?? null;
    if (!mapped || mapped.length === 0) continue;
    // D-0532 (DT-20261209-place-filter-v3, Gate 1 P0-1): a place filter bound to the recipes' trusted place record (`engine.place_keys`) is NOT read for the yield: the plan was priced without it (assemblePlan, yield 1), so the edit
    // price stays the plan's rule and never follows the place pass rate. Funded-place and legacy plans carry no `engine.place_keys`: their filters are read exactly as before.
    const trustedPlace = Array.isArray((s.engine as { place_keys?: unknown } | null | undefined)?.place_keys);
    const enabled = (s.filters ?? []).filter((f) => isEnabled(f) && !(trustedPlace && f.kind === "place"));
    const textKey = textKeyOf(s, Object.keys(mapped[0] ?? {}));
    const passing = mapped.filter((r) => filterVerdict(enabled.flatMap(yieldReadOf), r, { textKey, now }) === null);
    const { counts } = classifyRows(s.relevance, passing);
    s.sample_examined = mapped.length;
    s.sample_matching = counts.match;
    s.yield_share = Math.min(1, Math.max(0.02, (counts.match + 0.5 * counts.review) / mapped.length));
    s.review_share = counts.review / mapped.length;
  }
  // DT-20261212 Bushehr PR-1 (D-0574): an edit whose measured page now shows nothing on the subject (0 matching, 0 to review) is refused, never priced at the 0.02 floor
  if (storedPlanReplanReason(plan)) return fail("هذا الخيار غير متاح لهذه الخطة.");

  // 3b. THE REPLIES FOLLOW THEIR COMMENTS: the replies planned are the expected replies per comment over the comments now planned (replies.ts), whatever changed the comments' number
  for (const r of plan.stages.filter((x) => x.replies_of !== undefined)) {
    const comments = plan.stages.find((x) => x.key === r.replies_of);
    if (!comments) continue;
    // «all»: comments + replies are the counters (promise_total), already split by code: not estimated again on top (S7)
    if (r.promise_total !== undefined && comments.promise_total !== undefined) { r.title_ar = `ردود ${comments.title_ar}`; continue; }
    const elsewhere = plan.stages.filter((x) => x.deliver && x.key !== r.key).reduce((n, x) => n + x.planned_rows, 0);
    const per = repliesPer.get(comments.key) ?? r.per_parent_rows ?? AGENT_REPLIES_PER_COMMENT_DEFAULT;
    const est = repliesEstimateFor(r, comments.planned_rows, per, elsewhere);
    // S9: with the counters of the chosen videos known and the comments no longer promised in full, the replies are «all of them», never a number from an estimate: the estimate only prices them, as a maximum
    const parent = comments.parent_key === null ? undefined : plan.stages.find((x) => x.key === comments.parent_key);
    const counters = (parent?.pinned_rows ?? []).map((row) => childCountOf(row)).filter((c): c is number => c !== null && c > 0);
    if (r.engine?.built_by === "code" && counters.length > 0) r.replies_open = true; else delete r.replies_open;
    r.per_parent_rows = per;
    r.planned_rows = est.rows;
    r.replies_per_comment_expected = est.perCommentExpected;
    r.measured_cost_per_row_usd = est.costPerRowUsd;
    r.expected_rows = r.planned_rows;
    r.title_ar = `ردود ${comments.title_ar}`;
  }

  // a replies stage switched off keeps its title in step with its comments' (it comes back under that title)
  if (plan.replies_off) { const c = plan.stages.find((x) => x.key === plan.replies_off!.replies_of); if (c) plan.replies_off = { ...plan.replies_off, title_ar: `ردود ${c.title_ar}` }; }

  // DT-20261212-catalog-cost-drift PR-2 fix 1 (Gate 2 r1 P0-2): a stage whose stored cost folds in a count-specific declared floor is costed again at its NEW count (the floor recomputed, only a higher OBSERVED cost kept), so an edit to N
  // prices exactly like a fresh card at N; a stage whose count did not move, or that carries no such floor, keeps its stored cost
  const floorCatalog = ctx.catalog ?? loadTregCatalog();
  for (const s of plan.stages) {
    if (rowsAtStart.get(s.key) === s.planned_rows) continue;
    const own = stageQuoteFloorCostUsd(s, s.planned_rows, floorCatalog);
    if (own !== null) { s.measured_cost_per_row_usd = own; continue; }
    // DT-20261230-edit-count-price: a model-planned card saved without the basis of a count-dependent price cannot be costed at another count: it is planned again, never guessed
    if (s.replies_of !== undefined || !plan.compiled?.llm) continue;
    const endpoint = floorCatalog.byId.get(s.endpoint_id ?? "");
    const uc = endpoint ? unitCost(endpoint, floorCatalog) : null;
    if (endpoint && uc && costFollowsRows(endpoint, uc)) return fail(COUNT_REPLAN_AR);
  }

  // A PAID COMPANY STAGE AT A NEW COUNT follows the planner's own schedule rule (page size, pages, cost per row), so the price and the schedule the worker is given stay one; an unchanged count keeps its stored values
  const funded = new Map<string, FundedCount>();
  for (const s of plan.stages) {
    if (!hasPaidSchedule(s) || rowsAtStart.get(s.key) === s.planned_rows) continue;
    const count = fundedCountSchedule(String(s.endpoint_id), s.planned_rows, floorCatalog);
    if (!count) return fail(FUNDED_COUNT_REFUSED_AR);
    if (count.sizeKey) s.engine = { ...s.engine!, params: { ...s.engine!.params, [count.sizeKey]: count.pageSize } };
    s.max_pages = count.pages;
    s.measured_cost_per_row_usd = (count.pages * count.perCallMicros) / 1_000_000 / s.planned_rows;
    funded.set(s.key, count);
  }

  // 4. PRICED AGAIN BY CODE (the same function that priced the plan; the model has no hand in it)
  const delivered = plan.stages.filter((s) => s.deliver).reduce((n, s) => n + s.planned_rows, 0);
  if (delivered > AGENT_MAX_DELIVERED_ROWS) return fail("العدد أكبر من الحد المسموح لمهمة واحدة.");
  // THE CHEAPER DEFAULT after the edit (D-0456): a split stage the customer did not choose runs the side whose price is the lower one at the new count, with the same pricing as below
  const priceOf = (stages: PricedStage[]) => priceMissionByCode(stagePriceInputs(stages, plan.contact_steps), { settings: plan.price.settings, ...carriedRevision(plan.price) });
  plan.stages = cheaperPaidSourcesDefault(plan, priceOf).stages;
  const price = priceOf(plan.stages);
  if (price.overCap) return { ok: false, errorAr: "هذا العدد يتجاوز الحد المسموح لحجز واحد. قلّله ثم أعد المحاولة.", code: "over_cap", price };
  if (!price.listedRate && plan.price.listedRate) {
    for (const stage of plan.stages) {
      delete stage.listed_rate;
      delete stage.execution_funding;
    }
  }
  plan.price = price;
  for (const s of plan.stages) {
    const count = funded.get(s.key);
    if (!count) continue;
    const pages = fundedPagesWithin(count, s.planned_rows, price.reservePoints);
    if (pages === null) return fail(FUNDED_COUNT_REFUSED_AR);
    s.max_pages = pages;
  }
  return { ok: true, plan };
}

/**
 * THE PRICE OF ONE PAID SOURCES CHOICE, before the customer makes it (A3, D-0445): a dry run of exactly the one edit the card would send, with the SAME context the submission uses (the caller passes the stored
 * plan and the yield rows it read; see `previewPaidSourcesForCustomer`). A stage waiting for its consent previews the AFFIRMATIVE confirmation (`paid_sources: true`), never the negated toggle; any other stage
 * previews the other side. Over the cap is read from the typed refusal. Pure.
 */
export function paidSourcesPreview(plan: PricedPlan, stageKey: string, ctx: EditContext = {}): { on: boolean; pending: boolean; asks: boolean; price: MissionPriceResult | null; overCap: boolean } {
  const stage = plan.stages.find((s) => s.key === stageKey);
  const on = stage?.paid_sources?.on === true;
  const pending = pendingPaidStages(plan).includes(stageKey);
  const asks = pending ? true : !on;
  const r = applyPlanEdits(plan, { stages: [{ key: stageKey, paid_sources: asks }] }, ctx);
  return { on, pending, asks, price: r.ok ? r.plan.price : (r.price ?? null), overCap: r.ok ? r.plan.price.overCap === true : r.code === "over_cap" };
}
