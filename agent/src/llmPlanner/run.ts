import { getValidatedAdditions } from "../../../src/lib/treg/blockList";
import { listInputShapeOf, sampleListParams } from "../../../src/lib/agentMission/listInputs";
import { PER_RECORD_UNITS } from "../../../src/lib/treg/billRows";
import { MODEL_SONNET } from "../../../src/lib/agentMission/constants";
import { isPeopleOfCompanyStep, PEOPLE_OF_COMPANY_CAPABILITIES } from "../../../src/lib/agentMission/childSources";
import { isOtherOperationCapability, operationOfCapability } from "../../../src/lib/agentMission/capabilities/registry";
import { cairoDayOf } from "../../../src/lib/agentMission/cairoTime";
import { RAW_PATH, type FundedSchedule, type Gateway, type GatewayCallResult } from "../gateway";
import { callTregWithAsync } from "../asyncTreg";
import type { WebGateway } from "../webGateway";
import { webRequestOf } from "../engine/sourceGateway";
import { capabilityOf, directParserEndpoints, directWebEndpoints, hasSupportedAsync, peopleOfCompanyCapabilitiesOf, usableEndpoint } from "./catalogView";
import type { AgentStore, MissionRecord } from "../types";
import type { StoredCustomerWords } from "../../../src/lib/agentMission/customerWords";
import type { TregCatalog } from "../../../src/lib/treg/catalog";
import type { AccountAccess } from "../../../src/lib/treg/dataPolicy";
import { fundedOfferDigest, planWithLlm, type ClosedChoice, type ClosedPick, type FundedOffer, type LlmPlanResult, type PlannerModel, type Understanding, type PriorScoutStepSnapshot } from "./planner";
import { REQUESTED_CONDITIONS_PATH } from "../companyPeopleRecovery";
import { CONDITION_KIND_OF_FILTER } from "../../../src/lib/agentMission/refusal";
import { COUNT_QUESTIONS_MAX, COUNT_TERMINAL_BOTH_AR, COUNT_TERMINAL_COMPANY_AR, confirmFromAgreement, confirmFromAnswer, overLimitQuestion, questionWasShown, requestDigestOf, scopeOfConfirmation, validCount, type CountAsk, type CountProof, type CountScope } from "../../../src/lib/agentMission/countEvidence";
import { normalizeDigits } from "../../../src/lib/arabicDigits";
import { scopedFlagOn } from "../../../src/lib/agentMission/scopedFlag";

/**
 * THE LLM PLANNER INSIDE THE WORKER: the model, the customer's words and the question it asked, and which requests it plans. The switch is `llm_planner_v1` (src/lib/agentMission/llmPlannerFlag.ts).
 */
export { LLM_PLANNER_SETTING_KEY, llmPlannerOn } from "../../../src/lib/agentMission/llmPlannerFlag";
/** The model that understands the request and chooses the tools (owner decision 15 Nov 2026). */
export const LLM_PLANNER_MODEL = MODEL_SONNET;
/** What this planner remembers between runs of one mission (the question it asked), in the mission's private folder. */
export const LLM_PLANNER_STATE_FILE = "state/llm_planner.json";
/**
 * The families the earlier, live-proven company and people path plans (finders of e-mails and phones, verification, decision makers): a request the model reads as one of them goes there.
 * Everything else the catalog collects (every social platform, forums, video sites, maps, reviews, news, the web catalog …) is planned here.
 */
export const B2B_PLATFORMS: ReadonlySet<string> = new Set(["companies", "people"]);
/** Company and people research goes on to its own path: a step on a B2B platform key OR a step whose tool is a people-of-company capability (the catalog files those under «linkedin» too). */
/**
 * DT-20261206-realestate-news-refusal: a step belongs to the B2B path by what it DOES, not by the platform key alone: the catalog files company news (and other non-company data) under the `companies` platform, and a news step handed over was read as a company list and refused by the plan check
 * (a live request). A step on a B2B platform whose capability the registry maps to another operation (registry.ts `isOtherOperationCapability`) stays here, with the planner that plans everything else; a capability with no operation is handed over as before.
 */
/**
 * O-NOPLAN-ROUTE r2 (PLAN-AMENDMENT-RCA2 "The rule (r2)"): a ROOT people step whose capability is a CUSTOMER-LIST LOOKUP is not a B2B step: it stays with this planner.
 * `lookup` says whether a capability is a list lookup (`isListLookupCapability`); without it (no catalog) the rule is today's.
 */
export const isB2BStep = (s: { platform: string; capability?: string | null; parent?: string | null }, lookup?: (capability: string | null | undefined) => boolean): boolean => {
  if (lookup && s.parent === null && s.platform === "people" && lookup(s.capability)) return false;
  return isPeopleOfCompanyStep(s) || (B2B_PLATFORMS.has(s.platform) && !isOtherOperationCapability(s.capability));
};
export const handsOverToB2B = (u: { steps: ReadonlyArray<{ platform: string; capability?: string | null; parent?: string | null }>; people_of_companies?: { asked: boolean } | null }, catalogHasPeople = false, lookup?: (capability: string | null | undefined) => boolean): boolean =>
  u.steps.some((s) => isB2BStep(s, lookup)) || (catalogHasPeople && u.people_of_companies?.asked === true);
/**
 * O-NOPLAN-ROUTE r2: a capability is a customer-list lookup when it is not a people-of-company tool (3a, 3b) and EVERY usable endpoint of it (at least one) is billed per record (4a), takes one
 * required list input (4b) and answers its items by structure (4c: a list path, or a job/async config whose poll is usable). Catalog structure only: no words, no provider or endpoint names.
 */
export function isListLookupCapability(capability: string, catalog: TregCatalog, access: AccountAccess | null): boolean {
  if (PEOPLE_OF_COMPANY_CAPABILITIES.has(capability)) return false;
  if (operationOfCapability(capability) !== null) return false;
  const usable = catalog.endpoints.filter((e) => capabilityOf(e) === capability && usableEndpoint(e, catalog, access));
  return usable.length > 0 && usable.every((e) =>
    PER_RECORD_UNITS.has(String(e.cost?.unit ?? "").toLowerCase())
    && listInputShapeOf(e) !== null
    && ((Boolean(e.list_path) && e.list_path !== "NOT FOUND") || (e.async_config != null && hasSupportedAsync(e, catalog))));
}
/** Whether the planner plans what the model understood: not a company-and-people request, and not a request whose required answer says the people of the companies were asked while this catalog can give them (DT-20261118-08: code acts on the answer even when the model wrote no people step). */
export function acceptOf(catalog: TregCatalog, access: AccountAccess | null): (u: Understanding) => boolean {
  const catalogHasPeople = peopleOfCompanyCapabilitiesOf(catalog, access).length > 0;
  // G1 P2-4: a memo that lives as long as this planning run (one acceptOf per run); nothing grows across missions
  const seen = new Map<string, boolean>();
  const lookup = (cap: string | null | undefined): boolean => typeof cap === "string" && (seen.get(cap) ?? (seen.set(cap, isListLookupCapability(cap, catalog, access)), seen.get(cap)!));
  return (u) => !handsOverToB2B(u, catalogHasPeople, lookup);
}

/** DT-20261205-size-one-pr: a count question as stored, with what the customer's answer confirmed (validated before it is stored). */
export type StoredCountAsk = CountAsk & { confirmed?: { companies: number; per_company: number | null; scope?: CountScope } };
interface PlannerState {
  asked: Array<{ question_ar: string; answer: string | null; scout?: boolean; count?: StoredCountAsk; /** A4a: the closed choices of this question, cleared once the pick is written */ choices?: ClosedChoice[]; /** A4a: the one value the customer's answer matched */ choicePick?: ClosedPick; /** A4a: the pick was written onto a plan */ choiceApplied?: boolean; /** A4a: this question had fewer than two options */ thin?: boolean; /** A4a P0: a typed number fills this step when the question had no options */ freeCountStep?: string }>;
  scoutSnapshot?: PriorScoutStepSnapshot[];
  /** D-0308 R1: the held values offered with the last funded card or short-result question (released only by the exact option answer). */
  fundedOffer?: FundedOffer;
  /** DT-20261212-r6-oldpath: checked unavailable parts handed over so a later recovery turn (pickedCtx) still carries them. */
  disclosedUnavailable?: Array<{ what_ar: string; reason_ar: string }>;
}

export async function readPlannerState(store: AgentStore, missionId: string): Promise<PlannerState> {
  try {
    const text = await store.getFile(missionId, LLM_PLANNER_STATE_FILE);
    const v = text ? (JSON.parse(text) as { asked?: unknown; scoutSnapshot?: unknown; fundedOffer?: unknown; disclosedUnavailable?: unknown }) : null;
    const asked = Array.isArray(v?.asked) ? (v!.asked as Array<Record<string, unknown>>).filter((a) => typeof a?.question_ar === "string").map((a) => {
      const count = storedCountAskOf(a.count);
      const choices = storedClosedChoicesOf(a.choices);
      const choicePick = storedClosedPickOf(a.choicePick);
      return {
        question_ar: String(a.question_ar),
        answer: typeof a.answer === "string" ? a.answer : null,
        ...(a.scout === true ? { scout: true as const } : {}),
        ...(count ? { count } : {}),
        ...(choices ? { choices } : {}),
        ...(choicePick ? { choicePick } : {}),
        ...(a.choiceApplied === true ? { choiceApplied: true as const } : {}),
        ...(a.thin === true ? { thin: true as const } : {}),
        ...(typeof a.freeCountStep === "string" && a.freeCountStep !== "" ? { freeCountStep: a.freeCountStep } : {}),
      };
    }) : [];
    const scoutSnapshot = Array.isArray(v?.scoutSnapshot) ? (v!.scoutSnapshot as PriorScoutStepSnapshot[]) : undefined;
    const offer = v?.fundedOffer as FundedOffer | undefined;
    const fundedOffer = offer && typeof offer.label === "string" && offer.held && typeof offer.held === "object" && offer.digest === fundedOfferDigest(offer.held) ? offer : undefined;
    const disclosedUnavailable = Array.isArray(v?.disclosedUnavailable)
      ? (v!.disclosedUnavailable as Array<{ what_ar?: unknown; reason_ar?: unknown }>)
        .filter((d) => d && typeof d.what_ar === "string" && typeof d.reason_ar === "string")
        .map((d) => ({ what_ar: String(d.what_ar), reason_ar: String(d.reason_ar) }))
      : undefined;
    return { asked, ...(scoutSnapshot ? { scoutSnapshot } : {}), ...(fundedOffer ? { fundedOffer } : {}), ...(disclosedUnavailable && disclosedUnavailable.length > 0 ? { disclosedUnavailable } : {}) };
  } catch { return { asked: [] }; }
}
export async function writePlannerState(store: AgentStore, missionId: string, state: PlannerState): Promise<void> {
  try { await store.putFile(missionId, LLM_PLANNER_STATE_FILE, JSON.stringify(state), "application/json"); } catch { /* the next run asks again at worst */ }
}

const CLOSED_DAY = /^\d{4}-\d{2}-\d{2}$/;

function storedClosedValue(kind: string, target: string, raw: unknown): ClosedChoice["value"] | null {
  if (kind === "period" || target === "period") {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const v = raw as { from?: unknown; to?: unknown };
    if (typeof v.from !== "string" || typeof v.to !== "string" || !CLOSED_DAY.test(v.from) || !CLOSED_DAY.test(v.to)) return null;
    return { from: v.from, to: v.to };
  }
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
}

/** A stored closed choice, kept only when the kind, the target and the value have their shape. */
function storedClosedChoicesOf(raw: unknown): ClosedChoice[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ClosedChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    const stepKey = typeof c.stepKey === "string" ? c.stepKey : "";
    const kind = c.kind === "count" || c.kind === "period" || c.kind === "batch" ? c.kind : null;
    const target = c.target === "total" || c.target === "per_parent" || c.target === "period" ? c.target : (kind === "period" ? "period" : null);
    const label = typeof c.label === "string" ? c.label : "";
    if (!stepKey || !kind || !target || !label) continue;
    const value = storedClosedValue(kind, target, c.value);
    if (value === null) continue;
    out.push({ stepKey, kind, value, label, target: kind === "period" ? "period" : target });
    if (out.length === 4) break;
  }
  return out.length > 0 ? out : undefined;
}

function storedClosedPickOf(raw: unknown): ClosedPick | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const stepKey = typeof c.stepKey === "string" ? c.stepKey : "";
  const kind = c.kind === "count" || c.kind === "period" || c.kind === "batch" ? c.kind : null;
  const target = c.target === "total" || c.target === "per_parent" || c.target === "period" ? c.target : (kind === "period" ? "period" : null);
  if (!stepKey || !kind || !target) return null;
  const value = storedClosedValue(kind, target, c.value);
  if (value === null) return null;
  return { stepKey, kind, value, target: kind === "period" ? "period" : target };
}

function answerMatchesChoice(answer: string, choice: ClosedChoice): boolean {
  const text = answer.trim();
  if (text === choice.label.trim()) return true;
  if (typeof choice.value !== "number") return false;
  const folded = normalizeDigits(text);
  if (!/^[0-9]+$/.test(folded)) return false;
  return Number(folded) === choice.value;
}

/** The customer's answer that matches one stored choice becomes the one pick. The set stays until that pick is written. A label or a numeric value wins over an index. */
function matchClosedPick(state: PlannerState): boolean {
  let changed = false;
  for (const row of state.asked) {
    if (!row.choices || row.choices.length === 0 || row.choicePick || !row.answer) continue;
    let hit = row.choices.find((c) => answerMatchesChoice(row.answer!, c));
    if (!hit) {
      const folded = normalizeDigits(row.answer.trim());
      if (/^[0-9]+$/.test(folded)) {
        const n = Number(folded);
        const valueHit = row.choices.some((c) => typeof c.value === "number" && c.value === n);
        if (!valueHit && Number.isInteger(n) && n >= 1 && n <= row.choices.length) hit = row.choices[n - 1];
      }
    }
    if (!hit) continue;
    row.choicePick = { stepKey: hit.stepKey, kind: hit.kind, value: hit.value, target: hit.target };
    changed = true;
  }
  return changed;
}

/** A question with no options accepts one number, the whole answer, as a total on the open step. No other text is read. */
function matchFreeCount(state: PlannerState): boolean {
  let changed = false;
  for (const row of state.asked) {
    if (!row.freeCountStep || row.choicePick || !row.answer) continue;
    const folded = normalizeDigits(row.answer.trim());
    if (!/^[0-9]+$/.test(folded)) continue;
    const n = Number(folded);
    if (!Number.isInteger(n) || n <= 0) continue;
    row.choicePick = { stepKey: row.freeCountStep, kind: "count", value: n, target: "total" };
    changed = true;
  }
  return changed;
}

function closedPickLanded(u: Understanding | null, pick: ClosedPick): boolean {
  const step = u?.steps.find((s) => s.key === pick.stepKey);
  if (!step) return false;
  if (pick.target === "per_parent") return typeof pick.value === "number" && step.count.per_parent === pick.value;
  if (pick.target === "period" || pick.kind === "period") {
    const v = pick.value;
    return Boolean(v && typeof v === "object" && step.period?.from === v.from && step.period?.to === v.to);
  }
  return typeof pick.value === "number" && step.count.total === pick.value;
}

/** A stored count question, read back only when every field has its shape (a damaged entry confirms nothing). */
function storedCountAskOf(raw: unknown): StoredCountAsk | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const isNum = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);
  if ((c.kind !== "company" && c.kind !== "combined") || typeof c.question_ar !== "string" || typeof c.request_digest !== "string" || typeof c.open !== "boolean" || typeof c.over_limit !== "boolean") return null;
  if (!Array.isArray(c.options_ar) || !c.options_ar.every((o) => typeof o === "string") || !Array.isArray(c.values)) return null;
  const values = (c.values as unknown[]).map((v) => (v && typeof v === "object" ? v as Record<string, unknown> : {})).map((v) => ({ companies: v.companies, per_company: v.per_company ?? null }));
  if (values.length !== c.options_ar.length || !values.every((v) => isNum(v.companies) && (v.per_company === null || isNum(v.per_company)))) return null;
  const p = c.person as Record<string, unknown> | null | undefined;
  const person = p && typeof p.singular === "string" && typeof p.plural === "string" && Array.isArray(p.forms) && p.forms.every((f) => typeof f === "string") ? { singular: p.singular, plural: p.plural, forms: p.forms as string[] } : null;
  if (c.kind === "combined" && !person) return null;
  const k = c.confirmed as Record<string, unknown> | undefined;
  // Gate 2 r2 P0-2: the scope is read back only in its exact shape (a stored confirmation without one, such as every one stored before it existed, has an unknown scope)
  const kScope = k && (k.scope === "companies" ? (c.kind === "company" && k.per_company === null ? "companies" : null) : k.scope === undefined ? undefined : null);
  const confirmed = k && kScope !== null && isNum(k.companies) && (k.per_company === null || isNum(k.per_company)) && validCount(k.companies, k.per_company ?? null) ? { companies: k.companies, per_company: (k.per_company ?? null) as number | null, ...(kScope ? { scope: kScope as CountScope } : {}) } : undefined;
  return { kind: c.kind, question_ar: c.question_ar, options_ar: c.options_ar as string[], values: values as Array<{ companies: number; per_company: number | null }>, open: c.open, over_limit: c.over_limit, person, request_digest: c.request_digest, ...(c.kind === "company" && c.scope === "companies" ? { scope: "companies" as const } : {}), ...(c.kind === "company" && isNum(c.replaces) && c.replaces > 0 ? { replaces: c.replaces } : {}), ...(confirmed ? { confirmed } : {}) };
}

/** The counts the customer confirmed for THIS request (the newest confirmation whose request digest matches), or null. */
function confirmedOf(state: PlannerState, requestText: string): CountProof | null {
  const digest = requestDigestOf(requestText);
  for (let i = state.asked.length - 1; i >= 0; i -= 1) {
    const c = state.asked[i].count;
    if (c?.confirmed && c.request_digest === digest) return { companies: c.confirmed.companies, ...(c.confirmed.per_company !== null ? { per_company: c.confirmed.per_company } : {}), ...(c.confirmed.scope ? { scope: c.confirmed.scope } : {}), ...(c.replaces && c.confirmed.per_company === null && c.values.some((v) => v.companies === c.confirmed!.companies && v.per_company === null) ? { replaces: c.replaces } : {}) };
  }
  return null;
}

export type CountTurn = { kind: "go"; proof: CountProof | null } | { kind: "ask"; ask: CountAsk } | { kind: "terminal"; text: string };

/**
 * DT-20261205-size-one-pr (D-0468 3): THE CUSTOMER'S ANSWER TO OUR LAST COUNT QUESTION, read once, before any model call or send. A tap or an exactly-shaped typed reply within the allowed range is the
 * confirmation; a reply outside the range is asked again with the limit line; any other reply is asked again as it was. Every retry counts toward COUNT_QUESTIONS_MAX; past it the request ends honestly (0 held).
 * A failed state read confirms nothing (it returns the empty state).
 */
export async function settleCountAnswer(store: AgentStore, mission: Pick<MissionRecord, "id" | "request_text" | "answer_text"> & { plan_public?: unknown }, plainYes?: RegExp): Promise<CountTurn> {
  const state = await readPlannerState(store, mission.id);
  const last = state.asked[state.asked.length - 1];
  const answer = typeof mission.answer_text === "string" && mission.answer_text.trim() !== "" ? mission.answer_text.trim() : null;
  if (last?.count && last.answer === null && answer) {
    last.answer = answer;
    const sameRequest = last.count.request_digest === requestDigestOf(mission.request_text);
    let read: ReturnType<typeof confirmFromAnswer> = sameRequest ? confirmFromAnswer(last.count, answer) : { kind: "none" };
    // NP-13 (D-0661): a plain typed yes to OUR one-option question is the tap of that option, only if that question was really shown (HoCR G1 P2-1); every other reply keeps the path above (asked again)
    const shown = questionWasShown(last.count, (mission.plan_public as { question_options?: unknown } | null | undefined)?.question_options);
    if (read.kind === "none" && sameRequest && shown && plainYes) read = confirmFromAgreement(last.count, answer, plainYes);
    if (read.kind === "confirmed") {
      const scope = scopeOfConfirmation(last.count);
      last.count = { ...last.count, confirmed: { companies: read.companies, per_company: read.per_company, ...(scope ? { scope } : {}) } };
      await writePlannerState(store, mission.id, state);
    } else {
      const again: CountAsk = read.kind === "invalid" ? overLimitQuestion(last.count) : { ...last.count, confirmed: undefined } as CountAsk;
      const { confirmed: _drop, ...clean } = again as StoredCountAsk; void _drop;
      return pushCountAsk(store, mission.id, state, clean as CountAsk);
    }
  }
  return { kind: "go", proof: confirmedOf(state, mission.request_text) };
}

async function pushCountAsk(store: AgentStore, missionId: string, state: PlannerState, ask: CountAsk): Promise<Exclude<CountTurn, { kind: "go" }>> {
  if (state.asked.filter((a) => a.count).length >= COUNT_QUESTIONS_MAX) {
    await writePlannerState(store, missionId, state);
    return { kind: "terminal", text: ask.kind === "combined" ? COUNT_TERMINAL_BOTH_AR : COUNT_TERMINAL_COMPANY_AR };
  }
  state.asked.push({ question_ar: ask.question_ar, answer: null, count: ask });
  await writePlannerState(store, missionId, state);
  return { kind: "ask", ask };
}

/** The worker's own count question (a refused company send, a code-built plan without a proof): stored with the same cap as the planner's. */
export async function recordCountQuestion(store: AgentStore, missionId: string, ask: CountAsk): Promise<Exclude<CountTurn, { kind: "go" }>> {
  return pushCountAsk(store, missionId, await readPlannerState(store, missionId), ask);
}

/** The stored company-size conditions' own words: [] when none are stored, null when they could not be read (the count gate then treats the request as a size request). */
export async function storedSizeSaidOf(store: AgentStore, missionId: string): Promise<string[] | null> {
  try {
    const text = await store.getFile(missionId, REQUESTED_CONDITIONS_PATH);
    if (text === null || text === undefined || text === "") return [];
    const v = JSON.parse(text) as { conditions?: Array<{ key?: unknown; said?: unknown }> };
    return (Array.isArray(v?.conditions) ? v.conditions : []).filter((c) => typeof c?.key === "string" && CONDITION_KIND_OF_FILTER[c.key as string] === "company_size" && typeof c.said === "string" && c.said.trim() !== "").map((c) => String(c.said));
  } catch { return null; }
}

/** The same key as semantic_normalization_v1. This file does not import that module: the import scan allows only the existing doors. Off when the store has no settings. */
async function semanticFlagOn(store: AgentStore, userId: string | null | undefined): Promise<boolean> {
  try {
    if (typeof store.readSettings !== "function") return false;
    const settings = await store.readSettings();
    return scopedFlagOn(settings?.semantic_normalization_v1, userId ?? null);
  } catch {
    return false;
  }
}

/** The most questions the planner may ask for one mission before it plans with what it has. */
export const MAX_PLANNER_QUESTIONS = 2;
/** The most times one mission may stop to tell the customer what the real search found and ask what to do (take it, or widen). */
export const MAX_SCOUT_QUESTIONS = 2;
/** Samples of one source the planner's gateway allows (the default is 2): measuring what a source holds reads a few pages, and the planning runs again after the customer answers. The planning budget cap still bounds the spend. */
export const LLM_PLANNER_MAX_SAMPLES_PER_SOURCE = 12;

export interface RunLlmPlanningInput {
  mission: MissionRecord;
  store: AgentStore;
  gateway: Gateway;
  /** The direct web tools (Firecrawl, Context.dev) of this planning, and which of them the worker holds a key for. Absent: only the catalog's tools are offered. */
  web?: Pick<WebGateway, "parsePage" | "webSearch" | "webScrape" | "peopleSearch">;
  createWebForUnderstanding?: (u: Understanding) => RunLlmPlanningInput["web"];
  webAvailable?: { firecrawl?: boolean; contextdev?: boolean };
  catalog: TregCatalog;
  access: AccountAccess | null;
  model: PlannerModel;
  words: StoredCustomerWords | null;
  pricingSettings?: unknown;
  availablePoints?: () => Promise<number | null>;
  fundedCaller?: (scope: FundedSchedule) => ReturnType<Gateway["fundedCaller"]>;
  now: number;
  log?: (line: string) => void;
  /** DT-20261205-size-one-pr: the counts the customer confirmed for this request (settleCountAnswer), and where the gate's proof goes. */
  countProof?: CountProof | null;
  onCountProof?: (proof: CountProof, scope?: CountScope) => void;
}

/** Plans one mission with the model. The caller stores the result (plan card, question, or the honest end). */
export async function runLlmPlanning(input: RunLlmPlanningInput): Promise<LlmPlanResult & { asked: number }> {
  const { mission, store } = input;
  const state = await readPlannerState(store, mission.id);
  // the customer's answer to the planner's last question is kept with it (a later run reads every question and answer)
  const last = state.asked[state.asked.length - 1];
  const answer = typeof mission.answer_text === "string" && mission.answer_text.trim() !== "" ? mission.answer_text.trim() : null;
  const words = input.words && input.words.current.length > 0 ? input.words.current : [mission.request_text];
  // Amendment A2: PriorScoutStepSnapshot is used ONLY when the customer's reply answers the LAST scout question of this same mission, and only once.
  // Clear it immediately after use, and when the customer sends a new or changed request instead of answering.
  // A turn answers the last scout question when: the last asked is scout, it was unanswered, and this turn carries the customer's answer (mission.answer_text).
  // Do NOT compare request text at all (remove requestText equality condition).
  const answeredLastScoutThisTurn = Boolean(
    last
    && last.scout === true
    && last.answer === null
    && answer !== null
    && state.scoutSnapshot
    && state.scoutSnapshot.length > 0
  );
  const priorScoutForTurn = answeredLastScoutThisTurn ? state.scoutSnapshot : undefined;
  let stateDirty = false;
  if (last && last.answer === null && answer) {
    last.answer = answer;
    stateDirty = true;
  }
  if (matchClosedPick(state) || matchFreeCount(state)) stateDirty = true;
  if (state.scoutSnapshot !== undefined) {
    delete state.scoutSnapshot;
    stateDirty = true;
  }
  if (stateDirty) {
    await writePlannerState(store, mission.id, state);
  }
  // the count question and its answer are read by code only (settleCountAnswer → countConfirmed); the model and the number checks never see them as the customer's words (a confirmed «٢٥ شركة» is not a second 25)
  const qa = state.asked.filter((a) => a.answer !== null && !a.count);
  const lastIsCount = Boolean(state.asked[state.asked.length - 1]?.count);
  let web = input.web;
  const schemas = new Map<string, Promise<GatewayCallResult>>();
  const fundedProbe = input.fundedCaller && ((scope: FundedSchedule, endpointId: string, params: Record<string, unknown>) => {
    const manifest = getValidatedAdditions();
    if (manifest.byId.get(endpointId)?.contract.role !== "schema") {
      return probeAny(input, undefined, endpointId, params, input.fundedCaller!(scope));
    }
    const key = `${manifest.version}:${endpointId}`;
    const known = schemas.get(key);
    if (known) return known;
    const loading = probeAny(input, undefined, endpointId, params, input.fundedCaller!(scope));
    schemas.set(key, loading);
    return loading;
  });
  const semantic = await semanticFlagOn(store, mission.user_id);
  const result = await planWithLlm(
    {
      words,
      ...(semantic ? { semantic: true } : {}),
      earlier: input.words?.earlier ?? [],
      request: mission.request_text,
      question: qa.length > 0 ? qa.map((a) => a.question_ar).join(" | ") : null,
      answer: qa.length > 0 ? qa.map((a) => a.answer).join(" | ") : lastIsCount ? null : answer,
      exchanges: qa.map((a) => ({ question: a.question_ar, answer: String(a.answer) })),
      scoutAllowed: state.asked.filter((a) => a.scout).length < MAX_SCOUT_QUESTIONS,
      ownWords: Boolean(input.words && input.words.current.length > 0),
      storedSizeSaid: await storedSizeSaidOf(store, mission.id),
      countConfirmed: input.countProof ? { companies: input.countProof.companies, per_company: input.countProof.per_company ?? null, ...(input.countProof.replaces ? { replaces: input.countProof.replaces } : {}) } : null,
      countRequestText: mission.request_text,
      ...((() => {
        const pending = [...state.asked].reverse().find((a) => a.choicePick && !a.choiceApplied);
        const closedEmptyAsked = state.asked.some((a) => a.thin === true && a.answer !== null && !a.scout && !a.count);
        return { ...(pending?.choicePick ? { closedPick: pending.choicePick } : {}), ...(closedEmptyAsked ? { closedEmptyAsked: true } : {}) };
      })()),
      ...(priorScoutForTurn ? { priorScout: priorScoutForTurn } : {}),
      ...(state.fundedOffer ? { fundedOffer: state.fundedOffer } : {}),
    },
    {
      model: input.model,
      catalog: input.catalog,
      access: input.access,
      // O-FIBER-NOPLAN PR-2 (HoCR G1-r1 P2-3): a probe of a customer list sends its first items only (the planner's own option keeps the whole list for the recipe)
      probe: plannerProbeOf(input, () => web),
      ...((input.web || input.createWebForUnderstanding) && input.webAvailable ? { webTools: directWebEndpoints(input.webAvailable), parserTools: directParserEndpoints(input.webAvailable) } : {}),
      ...(input.createWebForUnderstanding ? {
        onUnderstanding: (u: Understanding) => { web = input.createWebForUnderstanding!(u); },
      } : {}),
      readPage: async (callId) => { const raw = await store.getFile(mission.id, RAW_PATH(callId)); if (raw === null) return null; try { return JSON.parse(raw) as unknown; } catch { return null; } },
      pricingSettings: input.pricingSettings,
      availablePoints: input.availablePoints,
      ...(fundedProbe ? { fundedProbe } : {}),
      today: cairoDayOf(input.now),
      onProgress: async (lineAr, counts) => { await store.addEvent(mission.id, { kind: "progress", message_ar: lineAr, ...(counts ? { counts } : {}) }); },
      accept: acceptOf(input.catalog, input.access),
      ...(input.onCountProof ? { onCountProof: input.onCountProof } : {}),
      ...(input.log ? { log: input.log } : {}),
    },
  );
  // O-NOPLAN-ROUTE r2 2b: a handed-over request logs its steps' shape only (root/child, platform key, capability id, a 0/1 flag): never the request's words
  if (result.kind === "cannot" && result.detail === "handed_over" && result.understanding) input.log?.(`llm_planner_handed_over ${mission.id} steps=${result.understanding.steps.map((s) => `${s.parent === null ? "root" : "child"}:${s.platform}:${s.capability ?? "-"}`).join(",") || "none"} asked=${result.understanding.people_of_companies?.asked === true ? 1 : 0}`);
  // a request that did not enter the funded route while reviewed paid rows are active says why (admin only: the event carries an internal count key, never customer text)
  if (result.kind === "cannot" && result.fundedSkip && getValidatedAdditions().byId.size > 0) {
    input.log?.(`llm_planner_funded_skip ${mission.id} reason=${result.fundedSkip}`);
    await store.addEvent(mission.id, { kind: "call", message_ar: "قياس داخلي: الطلب لم يدخل مسار الشركات المدفوع.", counts: { adm_flag: 0, funded_skip: 1, [`skip_${result.fundedSkip}`]: 1 } }).catch(() => undefined);
  }
  // D-0308 R1: the offer of THIS result replaces the last one (any change of the offered set is a new offer); no offer: none is kept
  const offer = result.kind === "plan" || result.kind === "question" ? result.fundedOffer : undefined;
  if (offer || state.fundedOffer) {
    if (offer) state.fundedOffer = offer; else delete state.fundedOffer;
    if (result.kind !== "question") await writePlannerState(store, mission.id, state);
  }
  // D-0304 C: the conditions the funded tool choice mapped before it handed over, for the old path's closed question
  if (result.kind === "cannot" && result.requestedConditions && result.requestedConditions.length > 0) {
    await store.putFile(mission.id, REQUESTED_CONDITIONS_PATH, JSON.stringify({ conditions: result.requestedConditions }), "application/json").catch(() => undefined);
  }
  if (result.kind === "plan") {
    const applied = [...state.asked].reverse().find((a) => a.choicePick && !a.choiceApplied);
    if (applied?.choicePick && closedPickLanded(result.understanding, applied.choicePick)) {
      applied.choiceApplied = true;
      delete applied.choices;
      delete applied.freeCountStep;
      await writePlannerState(store, mission.id, state);
    }
  }
  if (result.kind === "cannot" && result.detail === "choice_unwritten" && result.understanding) {
    const slots = state.asked.filter((a) => !a.scout && !a.count).length;
    if (slots >= MAX_PLANNER_QUESTIONS) return { kind: "cannot", reason_ar: "", understanding: result.understanding, costUsd: result.costUsd, detail: "too_many_questions", asked: slots };
    const pending = [...state.asked].reverse().find((a) => a.choicePick && !a.choiceApplied);
    const choices = pending?.choices ?? [];
    const question_ar = pending?.question_ar ?? result.understanding.question_ar ?? "";
    state.asked.push({ question_ar, answer: null, ...(choices.length > 0 ? { choices } : { thin: true as const }) });
    await writePlannerState(store, mission.id, state);
    return { kind: "question", question_ar, options_ar: choices.map((c) => c.label), understanding: result.understanding, costUsd: result.costUsd, ...(choices.length > 0 ? { choices } : { thin: true }), asked: state.asked.length };
  }
  if (result.kind === "question" && result.countAsk) {
    // DT-20261205-size-one-pr: the count question has its own cap; past it the request ends honestly (no hand-over, nothing held)
    const turn = await pushCountAsk(store, mission.id, state, result.countAsk);
    if (turn.kind === "terminal") return { kind: "cannot", reason_ar: turn.text, understanding: null, costUsd: result.costUsd, detail: "count_unconfirmed", asked: state.asked.length };
    return { ...result, asked: state.asked.length };
  }
  if (result.kind === "question") {
    const answeredThin = state.asked.some((a) => a.thin === true && a.answer !== null && !a.scout && !a.count);
    if (!result.scout && !result.countAsk && answeredThin && (result.thin || result.options_ar.length === 0)) {
      return { kind: "cannot", reason_ar: "", understanding: result.understanding, costUsd: result.costUsd, detail: "too_many_questions", asked: state.asked.length };
    }
    // a question beyond the limit is not asked: the planner is told to plan with sensible assumptions (one more understanding call)
    if (!result.scout && state.asked.filter((a) => !a.scout && !a.count).length >= MAX_PLANNER_QUESTIONS) return { kind: "cannot", reason_ar: "", understanding: result.understanding, costUsd: result.costUsd, detail: "too_many_questions", asked: state.asked.length };
    state.asked.push({ question_ar: result.question_ar, answer: null, ...(result.scout ? { scout: true as const } : {}), ...(result.choices && result.choices.length > 0 ? { choices: result.choices } : {}), ...(result.thin ? { thin: true as const } : {}), ...(result.freeCountStep ? { freeCountStep: result.freeCountStep } : {}) });
    if (result.scout && result.scoutSnapshot && result.scoutSnapshot.length > 0) {
      state.scoutSnapshot = result.scoutSnapshot;
    }
    await writePlannerState(store, mission.id, state);
  }
  // DT-20261212-r6-oldpath: persist checked unavailable parts across a recovery closed-question turn so pickedCtx carries them too
  const nextDisclosed = (result.kind === "plan" || (result.kind === "cannot" && result.detail === "handed_over"))
    ? result.disclosed_unavailable
    : undefined;
  if ((nextDisclosed && nextDisclosed.length > 0) || state.disclosedUnavailable) {
    if (nextDisclosed && nextDisclosed.length > 0) state.disclosedUnavailable = nextDisclosed;
    else delete state.disclosedUnavailable;
    if (result.kind !== "question") await writePlannerState(store, mission.id, state);
  }
  return { ...result, asked: state.asked.length };
}

/** True when the model read the request as company or people research, which the earlier live-proven path plans (no paid call was made for it here). */
export const handedOver = (r: LlmPlanResult): boolean => r.kind === "cannot" && r.detail === "handed_over";

/** Direct web and catalog probes use their respective gateways and return the same answer shape. */
/**
 * O-FIBER-NOPLAN PR-2 (HoCR G1-r1 P2-3; G2 P2-2 pins it): the llm planner's probe. A probe of a customer list sends its first items only (the planner's own option keeps the whole list for the
 * recipe). `webOf` reads the web tools at call time (they are made when the request is understood).
 */
export function plannerProbeOf(input: Pick<RunLlmPlanningInput, "catalog" | "store" | "mission" | "gateway" | "createWebForUnderstanding">, webOf: () => RunLlmPlanningInput["web"]): (endpointId: string, params: Record<string, unknown>) => Promise<GatewayCallResult> {
  return (endpointId, params) => probeAny(input, webOf(), endpointId, sampleListParams(input.catalog.byId.get(endpointId), params).sent);
}

async function probeAny(input: Pick<RunLlmPlanningInput, "catalog" | "store" | "mission" | "gateway" | "createWebForUnderstanding">, web: RunLlmPlanningInput["web"], endpointId: string, params: Record<string, unknown>, funded?: ReturnType<Gateway["fundedCaller"]>): Promise<GatewayCallResult> {
  if (funded) return funded({ endpoint_id: endpointId, params });
  const req = webRequestOf(endpointId, params);
  if (req && input.createWebForUnderstanding && !web) throw new Error("Web planning budget was not initialized");
  if (req && web) {
    const w = await web[req.method]({ ...req.args, why: "llm planner probe" } as never);
    if (w.ok) return { ok: true, call_id: w.call_id, http_status: 200, rows_in_page: w.rows_in_page, has_more: false, next_cursor: null, shape: w.shape, first_rows: w.first_rows, warnings: [], saved: w.saved } as unknown as GatewayCallResult;
    if ("refused" in w) return { ok: false, call_id: w.call_id, refused: w.refused as never, message: w.message };
    return { ok: false, call_id: w.call_id, failed: true, http_status: 0, message: w.message };
  }
  return callTregWithAsync(
    { catalog: input.catalog, store: input.store, missionId: input.mission.id },
    (id, p) => input.gateway.tregCall({ endpoint_id: id, params: p, purpose: "planning sample", why: "llm planner probe" }),
    endpointId,
    params
  );
}
