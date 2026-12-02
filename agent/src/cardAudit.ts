import type { PricedPlan, PricedStage } from "../../src/lib/agentMission/plan";
import type { TregCatalog } from "../../src/lib/treg/catalog";
import { checkCustomerText } from "../../src/lib/agentMission/text";
import { foldArabicIndicDigits, foldSeparatorMarks } from "../../src/lib/arabicNormalize";
import { numberOfToken } from "../../src/lib/agentMission/arabicNumberWords";
import type { PlannerModel } from "./llmPlanner/planner";
import { B2B_PLATFORMS } from "./llmPlanner/run";
import { deliveryRecipesOf, type AskedKind } from "../../src/lib/agentMission/sizeWire";
import { PR5_COPY } from "../../src/lib/agentMission/refusal";
import type { SizeCard } from "./sizeEnforce";

export type SizeCardWithConditions = SizeCard & { openConditions?: ReadonlyArray<AskedKind> };

/** Honest Arabic face line for an unconfirmed asked condition (existing PR5_COPY.KINDS + NOT_SURE_AR pieces only). */
export function conditionNotSureLineAr(kind: AskedKind): string {
  return `${PR5_COPY.KINDS[kind]}: ${NOT_SURE_AR}.`;
}

/**
 * CARD AUDIT (DT-20261129-route-card-truth, problem 2). A company card said «الشركات خارج نطاق ٥١ لـ٢٠٠ موظف تُستبعد» while the plan neither filtered nor kept the rows in range (live replay: the source ignored the headcount filter,
 * the sample showed 15, 22 and 29 employees, the card promised the range). THE CARD STATES A NUMERIC CONDITION AS APPLIED ONLY WHEN THE PLAN BACKS IT:
 *   - a SENT filter: every number of the condition is in the first-page inputs of a delivered company stage (`engine.params`), and no sampled row of that stage contradicts it; or
 *   - a CODE filter: every number is in the stage's mapping code, the condition's column is a column of the stage, and the sampled rows of that column are all inside the range.
 * Otherwise code drops the card lines that claim it and writes the honest line «مش متأكدين منه» for that condition. The model only READS (one forced call: which numeric conditions the customer stated, with their own words, and which card lines claim them);
 * every decision is code's, on checked answers (the quote must be in the customer's words, each number in the quote, each line index real). Nothing here reads the customer's words with a pattern.
 */
export const AUDIT_TOOL = "card_audit";
/** The approved wording (Designer, D-0348 R3, Approach A): ONE line per unconfirmed numeric condition, the customer's own words inside «». */
export const NOT_SURE_AR = "مش متأكدين منه ولا نقدر نضمنه";
/** Final outage wording (D-0350 addendum §3): shown once when the audit fails twice and tagged model lines are dropped, or when a condition has no verified customer quote. */
export const OUTAGE_LINE_AR = "شروط الأرقام في طلبك: مش متأكدين منها ولا نقدر نضمنها.";
/** Approved Designer fallback copy (D-0356 / ORDER 738-EX1) when an unbacked condition remains in the headline or deliver-stage title: never carries digits or condition text. */
export const FALLBACK_HEADLINE_AR = "قائمة بالشركات المطلوبة وبياناتها المتاحة.";
export const FALLBACK_STAGE_TITLE_AR = "شركات وبياناتها المتاحة";
const DEFAULT_PAGINATION_KEYS = new Set(["size", "limit", "offset", "page", "per_page", "perPage", "pageSize", "page_size", "cursor", "after", "before", "count", "Count", "num", "display_limit", "display_offset", "next_offset", "start", "startingRow"]);
const MAX_CONDITIONS = 4;

export interface RangeCondition { quote: string; column: string; kind: "between" | "at_least" | "at_most"; min: number | null; max: number | null; matched?: boolean }

export const AUDIT_SYSTEM = `You audit the plan card a customer is about to read. You get the customer's own messages, the numbered lines of the card (the headline sentence, the assumptions, the notes) and the columns of each delivered stage.

1. "conditions": every condition the customer stated that restricts a NUMBER each wanted item has to a range or a threshold (a company's number of employees or its revenue, a rating, a founding year, a price, a number of followers...). Not the number of items wanted, not a place, not a topic, not a period of dates. For each: "quote" is the customer's own words that state it, copied EXACTLY from the messages; "kind" is "between" (both limits), "at_least" or "at_most"; "min" and "max" are the numbers (use 0 for the limit that does not apply); "column" is the key of the stage column that holds that number, or an empty string when no column does. A request with no such condition has an empty list.
2. "claim_lines": the numbers of the card lines that say or imply this kind of condition is APPLIED, kept, enforced, or that items outside it are left out (in any wording). A line that only says the customer asked for it, or that it is not applied, is not a claim.`;

export const AUDIT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    conditions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          quote: { type: "string" }, column: { type: "string" },
          kind: { type: "string", enum: ["between", "at_least", "at_most"] },
          min: { type: "number" }, max: { type: "number" },
        },
        required: ["quote", "column", "kind", "min", "max"],
      },
    },
    claim_lines: { type: "array", items: { type: "integer" } },
  },
  required: ["conditions", "claim_lines"],
};

const fold = (text: string): string => foldSeparatorMarks(foldArabicIndicDigits(String(text ?? ""))).replace(/(\d),(?=\d{3})/g, "$1").replace(/\s+/g, " ").trim().toLowerCase();

/** Whether the number is written as a whole number token in the text (digits folded). */
export const hasNumberToken = (text: string, n: number): boolean => new RegExp(`(?<![0-9.])${String(n).replace(".", "\\.")}(?![0-9])`).test(fold(text));

/** The numbers a text writes, as digits or as number words. */
function numbersOfQuote(quote: string): Set<number> {
  const out = new Set<number>((fold(quote).match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  for (const token of fold(quote).split(/[\s\u060C,]+/)) { const w = numberOfToken(token); if (w !== null) out.add(w); }
  return out;
}

/** Whether text writes ALL non-zero numeric limits (min and/or max) of a condition, using the same digit/Arabic-digit/number-word reader as numbersOfQuote. */
export function writesAllLimits(text: string, c: RangeCondition): boolean {
  const limits = [c.min, c.max].filter((n): n is number => n !== null && n !== 0);
  if (limits.length === 0) return false;
  const written = numbersOfQuote(text);
  return limits.every((n) => written.has(n));
}

export interface Checked { conditions: RangeCondition[]; claimLines: number[] }

/** The model's answer made safe: every condition whose quote writes its finite limits stays; quotes missing from what the customer said stay as unmatched conditions without a customer quote instead of being silently discarded; line numbers must be real lines. Null when the answer has not the shape. */
export function checkAudit(answer: unknown, said: ReadonlyArray<string>, lineCount: number, columnKeys: ReadonlySet<string>): Checked | null {
  if (typeof answer !== "object" || answer === null) return null;
  const a = answer as Record<string, unknown>;
  if (!Array.isArray(a.conditions) || !Array.isArray(a.claim_lines)) return null;
  const allSaid = said.map(fold).join(" \n ");
  const conditions: RangeCondition[] = [];
  for (const raw of a.conditions.slice(0, MAX_CONDITIONS)) {
    if (typeof raw !== "object" || raw === null) continue;
    const c = raw as Record<string, unknown>;
    const quote = typeof c.quote === "string" ? c.quote.trim() : "";
    const kind = c.kind === "between" || c.kind === "at_least" || c.kind === "at_most" ? c.kind : null;
    if (quote.length < 3 || !kind) continue;
    const min = kind !== "at_most" && typeof c.min === "number" && Number.isFinite(c.min) ? c.min : null;
    const max = kind !== "at_least" && typeof c.max === "number" && Number.isFinite(c.max) ? c.max : null;
    if ((kind === "between" && (min === null || max === null || min > max)) || (kind === "at_least" && min === null) || (kind === "at_most" && max === null)) continue;
    const written = numbersOfQuote(quote);
    if (![min, max].filter((n): n is number => n !== null).every((n) => written.has(n))) continue;
    const column = typeof c.column === "string" && columnKeys.has(c.column) ? c.column : "";
    const matched = allSaid.includes(fold(quote));
    conditions.push({ quote: matched ? quote : "", column, kind, min, max, ...(matched ? {} : { matched: false }) });
  }
  const claimLines = [...new Set(a.claim_lines.filter((n): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < lineCount))];
  return { conditions, claimLines };
}

/** The [low, high] a cell says: a number, or the numbers a text writes («51-200», «500+»). Null when it holds none. */
function cellRange(value: unknown): [number, number] | null {
  if (typeof value === "number") return Number.isFinite(value) ? [value, value] : null;
  if (typeof value !== "string") return null;
  const nums = (fold(value).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  return nums.length === 0 ? null : [Math.min(...nums), Math.max(...nums)];
}
/** true: the cell is inside; false: it cannot be inside (no overlap); null: it overlaps the limit or says nothing. */
function insideOf(c: RangeCondition, value: unknown): boolean | null {
  const r = cellRange(value);
  if (!r) return null;
  const lo = c.min ?? -Infinity;
  const hi = c.max ?? Infinity;
  if (r[1] < lo || r[0] > hi) return false;
  return r[0] >= lo && r[1] <= hi ? true : null;
}

export type Backing = { backed: true; how: "sent" | "code" } | { backed: false; why: "no_mechanism" | "sample_violates" | "unproven_code" | "size_unproven" };

function paramsWithoutPagination(params: unknown, endpointId: string, catalog?: TregCatalog): Record<string, unknown> {
  if (!params || typeof params !== "object" || Array.isArray(params)) return {};
  const metaPaging = catalog?.byId.get(endpointId)?.pagination;
  const paging = new Set(metaPaging && metaPaging.length > 0 ? [...metaPaging, ...DEFAULT_PAGINATION_KEYS] : DEFAULT_PAGINATION_KEYS);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (paging.has(k) || paging.has(`params.${k}`)) continue;
    out[k] = v;
  }
  return out;
}

/** Whether the plan backs the condition (see the header). Deterministic; reads only the plan's stages. */
export function backingOf(c: RangeCondition, stages: ReadonlyArray<PricedStage>, catalog?: TregCatalog, size?: SizeCard | null): Backing {
  // D-0371 A1 (strict size mode: the customer's request holds a size identity): a numeric condition is SENT only when the exact marked wire is on EVERY recipe that can supply rows; numbers anywhere in the params, the mapping code or an in-range sample prove nothing
  if (size?.strict) {
    if (c.kind !== "between" || c.min === null || c.max === null || !size.proofOf(c.min, c.max)) return { backed: false, why: "size_unproven" };
    const inColumn = c.column ? stages.filter((s) => s.deliver && s.columns.some((col) => col.key === c.column)) : [];
    return inColumn.some((s) => s.sample_rows.some((row) => insideOf(c, row[c.column]) === false)) ? { backed: false, why: "sample_violates" } : { backed: true, how: "sent" };
  }
  const limits = [c.min, c.max].filter((n): n is number => n !== null);
  const delivered = stages.filter((s) => s.deliver);
  const sent = delivered.some((s) => s.engine && limits.every((n) => hasNumberToken(JSON.stringify(paramsWithoutPagination(s.engine!.params, s.endpoint_id, catalog)), n)));
  const withColumn = c.column ? delivered.filter((s) => s.columns.some((col) => col.key === c.column)) : [];
  const code = withColumn.some((s) => s.engine && limits.every((n) => hasNumberToken(s.engine!.map_code ?? "", n)));
  if (!sent && !code) return { backed: false, why: "no_mechanism" };
  const verdicts = withColumn.flatMap((s) => s.sample_rows.map((row) => insideOf(c, row[c.column])));
  if (verdicts.some((v) => v === false)) return { backed: false, why: "sample_violates" };
  if (sent) return { backed: true, how: "sent" };
  return verdicts.some((v) => v === true) ? { backed: true, how: "code" } : { backed: false, why: "unproven_code" };
}

const linesOf = (plan: PricedPlan): string[] => [plan.summary_ar, ...(plan.assumptions_ar ?? []), ...(plan.notes_ar ?? [])];

/** The honest line for a condition the plan does not back. The customer's own words in it must pass the customer-text check, else the generic line. */
export function notSureLineAr(quote: string): string {
  const line = `شرط «${quote.trim()}»: ${NOT_SURE_AR}.`;
  return checkCustomerText(line, { maxChars: 200 }).issues.length === 0 ? line : `أحد شروطك: ${NOT_SURE_AR}.`;
}

/** The headline when the model's one is a claim: what the stages deliver, in the stages' own titles. */
export function neutralSummaryAr(plan: PricedPlan): string | null {
  const titles = plan.stages.filter((s) => s.deliver).map((s) => s.title_ar).filter((t) => t.trim() !== "");
  const line = titles.length > 0 ? `قائمة ${titles.join(" و")}.` : "";
  return line && checkCustomerText(line, { maxChars: 200 }).issues.length === 0 ? line : null;
}

/** Applies a checked audit: model-tagged assumption/note lines, model summary headline, and deliver-stage titles that claim or write ALL limits of an unbacked condition leave the card; each unbacked condition gets its honest line (or the generic outage line when the quote was not verified in what the customer said). Code-written lines and backed conditions never change. */
export function applyAudit(plan: PricedPlan, checked: Checked, catalog?: TregCatalog, size?: SizeCard | null): { plan: PricedPlan; unbacked: RangeCondition[]; dropped: number; honest: string[] } {
  const unbacked = checked.conditions.filter((c) => !backingOf(c, plan.stages, catalog, size).backed);
  if (unbacked.length === 0) return { plan, unbacked, dropped: 0, honest: [] };
  const drop = new Set(checked.claimLines);
  if (unbacked.some((c) => writesAllLimits(plan.summary_ar, c))) drop.add(0);
  const model = new Set(plan.model_assumptions_ar ?? []);
  const nA = (plan.assumptions_ar ?? []).length;
  const out: PricedPlan = { ...plan };
  let removedLines = 0;
  if (plan.assumptions_ar) {
    out.assumptions_ar = plan.assumptions_ar.filter((l, i) => {
      const doDrop = model.has(l) && (drop.has(1 + i) || unbacked.some((c) => writesAllLimits(l, c)));
      if (doDrop) removedLines += 1;
      return !doDrop;
    });
  }
  const notes = (plan.notes_ar ?? []).filter((l, i) => {
    const doDrop = model.has(l) && (drop.has(1 + nA + i) || unbacked.some((c) => writesAllLimits(l, c)));
    if (doDrop) removedLines += 1;
    return !doDrop;
  });
  const honest: string[] = [];
  for (const c of unbacked) {
    const line = c.matched === false ? OUTAGE_LINE_AR : notSureLineAr(c.quote);
    if (!notes.includes(line)) notes.push(line);
    if (!honest.includes(line)) honest.push(line);
  }
  out.notes_ar = notes;
  if (out.assumptions_ar?.length === 0) delete out.assumptions_ar;
  let stageChanged = false;
  const nextStages = plan.stages.map((s) => {
    if (!s.deliver || s.title_ar === FALLBACK_STAGE_TITLE_AR || !unbacked.some((c) => writesAllLimits(s.title_ar, c))) return s;
    stageChanged = true;
    return { ...s, title_ar: FALLBACK_STAGE_TITLE_AR };
  });
  if (stageChanged) { out.stages = nextStages; removedLines += 1; }
  if (drop.has(0)) {
    const neutral = neutralSummaryAr(plan);
    const nextSummary = neutral && !unbacked.some((c) => writesAllLimits(neutral, c)) ? neutral : FALLBACK_HEADLINE_AR;
    if (nextSummary !== plan.summary_ar) { out.summary_ar = nextSummary; removedLines += 1; }
  }
  return { plan: out, unbacked, dropped: removedLines, honest };
}

/**
 * D-0371 G1 (CTO ruling after Gate 1 r2): in strict size mode with a failed size proof the card copy FAILS CLOSED, whatever the audit said about which lines claim it and whatever numbers they write:
 * the existing neutral headline, the existing neutral title on every company stage that supplies the rows, no assumption line the model wrote, and the existing honest line. No new customer text.
 */
export function sizeFailClosed(plan: PricedPlan, size: SizeCardWithConditions, face?: { added: ReadonlyArray<string>; sizeOpen: boolean }): PricedPlan {
  const model = new Set(plan.model_assumptions_ar ?? []);
  const out: PricedPlan = { ...plan, summary_ar: FALLBACK_HEADLINE_AR };
  if (plan.assumptions_ar) { out.assumptions_ar = plan.assumptions_ar.filter((l) => !model.has(l)); if (out.assumptions_ar.length === 0) delete out.assumptions_ar; }
  const rowStages = new Set(deliveryRecipesOf(plan.stages).map((r) => r.stageKey));
  if (plan.stages.some((s) => rowStages.has(s.key) && s.title_ar !== FALLBACK_STAGE_TITLE_AR)) out.stages = plan.stages.map((s) => (rowStages.has(s.key) ? { ...s, title_ar: FALLBACK_STAGE_TITLE_AR } : s));
  const notes = [...(plan.notes_ar ?? [])];
  const condLines = (size.openConditions ?? []).map(conditionNotSureLineAr);
  const sizeOpen = face ? face.sizeOpen : true;
  const honest = !sizeOpen ? null : size.ask ? notSureLineAr(size.ask.quote) : (condLines.length > 0 || (face?.added.length ?? 0) > 0 || notes.some((l) => l.includes(NOT_SURE_AR)) || notes.includes(OUTAGE_LINE_AR)) ? null : OUTAGE_LINE_AR;
  if (honest && !notes.includes(honest)) notes.push(honest);
  for (const l of condLines) if (!notes.includes(l)) notes.push(l);
  // DT-20261202-size-next (S6) + size-next2 (RC1-proof, G4): while size or any asked condition is unconfirmed, list the honest lines on the face; the size line is gated strictly on sizeOpen.
  if (face && (face.sizeOpen || condLines.length > 0)) {
    const sizeLine = !face.sizeOpen ? null : size.ask ? notSureLineAr(size.ask.quote) : face.added.length > 0 ? null : OUTAGE_LINE_AR;
    const lines = [...new Set([...face.added, ...condLines, ...(sizeLine ? [sizeLine] : [])])];
    for (const l of lines) if (!notes.includes(l)) notes.push(l);
    out.unconfirmed_ar = lines;
  }
  out.notes_ar = notes;
  return out;
}

/** The audit could not run (after its one retry): no line the MODEL wrote about the items reaches the customer unaudited. The model's assumption lines (tagged `model_assumptions_ar` where the card is built) leave; code's own lines stay; one generic honest line says the extra conditions could not be checked. */
export function withoutModelClaims(plan: PricedPlan): PricedPlan {
  const model = new Set(plan.model_assumptions_ar ?? []);
  const out: PricedPlan = { ...plan };
  if (plan.assumptions_ar) { out.assumptions_ar = plan.assumptions_ar.filter((l) => !model.has(l)); if (out.assumptions_ar.length === 0) delete out.assumptions_ar; }
  const notes = plan.notes_ar ?? [];
  out.notes_ar = notes.includes(OUTAGE_LINE_AR) ? notes : [...notes, OUTAGE_LINE_AR];
  return out;
}

export interface AuditRun { plan: PricedPlan; outcome: "skipped" | "clean" | "fixed" | "unverified"; unbacked: number; costUsd: number }

/** The customer's own words of the mission: stored customer messages (`customerWords.current`) and optional customer answer (`answer_text`) only; never `mission.request_text` (model brief summary). Empty when none exist. */
export const saidOfMission = (mission: { request_text?: string | null; answer_text?: string | null }, stored: { current: string[] } | null): string[] =>
  [...(stored?.current ?? []), ...(typeof mission.answer_text === "string" && mission.answer_text.trim() !== "" ? [mission.answer_text.trim()] : [])];

/**
 * The audit of one card before it is stored. Runs only for a plan that delivers a company stage (catalog structure), when a model is wired (a compiled funded plan too: its assumption lines are the model's); a plan without one passes unchanged (planner off = main). One retry on an unusable answer; when the
 * model still gives none (D-0348 R5: never fail open) the model-written assumption lines leave the card, code's own stay, one generic honest line is added, and the outcome «unverified» is logged and counted for the admin.
 */
export async function withCardAudit(input: { plan: PricedPlan; said: ReadonlyArray<string>; model: PlannerModel | undefined; catalog: TregCatalog; log?: (line: string) => void; size?: SizeCardWithConditions | null; unaskedDropped?: boolean }): Promise<AuditRun> {
  const { plan, said, model, catalog, log } = input;
  const size = input.size?.strict ? input.size : null;
  // D-0371 G1 + size-next2 RC1-proof / G4: strict size mode with unproven size or any unconfirmed asked condition fails closed on skipped, applied, and outage paths.
  const sizeOpen = size !== null && (!size.ask || !size.proofOf(size.ask.min, size.ask.max));
  const condOpen = (size?.openConditions?.length ?? 0) > 0;
  const hasOpen = size !== null && (sizeOpen || condOpen);
  const company = plan.stages.some((s) => s.deliver && B2B_PLATFORMS.has(catalog.byId.get(s.endpoint_id)?.platform ?? ""));
  if (!model || !company) {
    if (hasOpen) { log?.("card_audit size_unproven skipped"); return { plan: sizeFailClosed(plan, size!, { added: [], sizeOpen }), outcome: "fixed", unbacked: 1, costUsd: 0 }; }
    return { plan, outcome: "skipped", unbacked: 0, costUsd: 0 };
  }
  const lines = linesOf(plan);
  const columns = plan.stages.filter((s) => s.deliver).map((s) => ({ stage: s.key, columns: s.columns.map((c) => ({ key: c.key, title_ar: c.title_ar })) }));
  const columnKeys = new Set(plan.stages.filter((s) => s.deliver).flatMap((s) => s.columns.map((c) => c.key)));
  const user = [
    "The customer's own messages, oldest first:", ...said.map((w, i) => `${i + 1}. ${w}`), "",
    "The card lines (number: text):", ...lines.map((l, i) => `${i}: ${l}`), "",
    "The columns of each delivered stage:", JSON.stringify(columns),
  ].join("\n");
  let costUsd = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let got: Awaited<ReturnType<PlannerModel>> = null;
    try { got = await model({ system: AUDIT_SYSTEM, user, tool: { name: AUDIT_TOOL, description: "The numeric conditions and the card lines that claim them.", schema: AUDIT_SCHEMA }, maxTokens: 900 }); } catch { got = null; }
    if (got) costUsd += Math.max(0, Number(got.costUsd) || 0);
    const checked = got && got.refused !== true ? checkAudit(got.input, said, lines.length, columnKeys) : null;
    if (!checked) continue;
    const applied0 = applyAudit(plan, checked, catalog, size);
    // size-next3 (2, D-0389): a child stage the understanding never asked for was dropped by code; when the audit left no honest line, the card still says ONCE that the condition is not confirmed:
    // explicit with the customer's words when the audit named a condition no delivered column holds (not the size quote), else the existing generic wording. Approved copy only.
    const extraLine = input.unaskedDropped === true && applied0.honest.length === 0 ? (() => {
      const sizeQuote = size?.ask?.quote?.trim() ?? "";
      const named = checked.conditions.find((c) => c.column === "" && c.matched !== false && !(sizeQuote !== "" && (c.quote.includes(sizeQuote) || sizeQuote.includes(c.quote.trim()))));
      return named ? notSureLineAr(named.quote) : OUTAGE_LINE_AR;
    })() : null;
    const applied = extraLine === null ? applied0 : { ...applied0, honest: [extraLine], plan: (applied0.plan.notes_ar ?? []).includes(extraLine) ? applied0.plan : { ...applied0.plan, notes_ar: [...(applied0.plan.notes_ar ?? []), extraLine] } };
    log?.(`card_audit conditions=${checked.conditions.length} unbacked=${applied.unbacked.length} dropped=${applied.dropped}${extraLine ? " unasked_line=1" : ""}`);
    // D-0371 G1 + RC1-proof: in strict size mode any unbacked condition, unproven size, or unconfirmed asked condition fails the copy closed.
    const failClosed = size !== null && (sizeOpen || applied.unbacked.length > 0 || condOpen || extraLine !== null);
    return { plan: failClosed ? sizeFailClosed(applied.plan, size!, { added: applied.honest, sizeOpen }) : applied.plan, outcome: applied.unbacked.length > 0 || failClosed || extraLine !== null ? "fixed" : "clean", unbacked: Math.max(applied.unbacked.length, failClosed || extraLine !== null ? 1 : 0), costUsd };
  }
  log?.("card_audit unverified");
  if (hasOpen) return { plan: sizeFailClosed(withoutModelClaims(plan), size!, { added: [OUTAGE_LINE_AR], sizeOpen }), outcome: "unverified", unbacked: 0, costUsd };
  return { plan: withoutModelClaims(plan), outcome: "unverified", unbacked: 0, costUsd };
}
