import { isOrdinaryPagingInput } from "../../src/lib/treg/pagingRole";
import { effectiveJobPointsCap } from "../../src/lib/jobPointsCap";
import { answerIsCountReply } from "./countReplyState";
import { carriesSeveralItems, settledForCompaniesOnly, type UnderstoodItemsInput } from "./understoodItems";
import { AGENT_COLLECT_MAX_PAGES, AGENT_INLINE_ROWS_MAX, SANDBOX_INLINE_RESULT_CHARS } from "../../src/lib/agentMission/constants";
import { LIST_CAP_REASON_AR, listPlannedRows, sampleListParams } from "../../src/lib/agentMission/listInputs";
import { normalizeText } from "../../src/lib/agentMission/relevance";
import type { MissionPricingSettings } from "../../src/lib/missionPricing";
import { isContactSource } from "../../src/lib/agentMission/contacts";
import { contactVerificationQuestionIssue } from "../../src/lib/agentMission/contactQuestion";
import { peopleAnswersOf, peopleEstimateOf } from "../../src/lib/agentMission/peopleEstimate";
import { PEOPLE_FALLBACK_LINE_AR, PEOPLE_PLATFORM, acceptedLinks, isPeopleOfCompanyStep, childStepSourcesFor, identifierTier, isPeopleNoun, linkableCompanySources, peopleSourcesForCompanies, rankedPeopleSources, PEOPLE_OF_COMPANY_CAPABILITIES } from "../../src/lib/agentMission/childSources";
import { peopleAndContactAdvice, phoneSourcesOf } from "../../src/lib/agentMission/peopleCheck";
import { alternateFinderSourcesOf, companyPhoneSourcesOf, finderSourcesOf, mailboxListerSourcesOf, profileLookupSourcesOf, validatorSourcesOf, verifierSourcesOf, withContactColumns } from "../../src/lib/agentMission/contactFinders";
import { bindCompanySteps, withContractColumns } from "../../src/lib/agentMission/taskContracts";
import { describeAgentSource, isAgentSourceId, searchAgentSources, SESSION_RESTRICTED_SOURCES, WEB_SOURCES, PARSERS, type ParserName, WEB_PROVIDERS, type WebProvider } from "../../src/lib/agentMission/sources";
import { usableSearchProvider, webSourceAvailable, type WebAvailability } from "../../src/lib/agentMission/webAvailability";
import { smallChildPlanningSampleParams } from "../../src/lib/agentMission/pageLimit";
import { sizeProofOf, sizeRangeIssue, validateAndPricePlan, type PricedPlan, type RecordedCall, type SavedEndpointCallDetail } from "../../src/lib/agentMission/plan";
import { checkCustomerText } from "../../src/lib/agentMission/text";
import { blockedEndpointReason } from "../../src/lib/treg/blockList";
import { declaredSizeInputOf, isSellable, type CatalogEndpoint, type TregCatalog } from "../../src/lib/treg/catalog";
import type { SizeAsk } from "./sizeEnforce";
import { validateInputShape } from "../../src/lib/treg/inputShape";
export { validateInputShape };
import { policyVerdict, type AccountAccess } from "../../src/lib/treg/dataPolicy";
import { operationOfCapability, planStageIssues, unplannedItemStages, type CapabilityDiscovery } from "../../src/lib/agentMission/capabilities";
import { toolHint } from "../../src/lib/agentMission/capabilities/prompt";
import { digestValue } from "../../src/lib/modelPlanner/digest";
import type { Gateway } from "./gateway";
import { RAW_PATH, clampOutgoingPageSize } from "./gateway";
import { callTregWithAsync } from "./asyncTreg";
import type { WebGateway } from "./webGateway";
import { runInSandbox, type SandboxResult } from "./sandbox";
import type { Reviewer } from "./review";
import { ItemStore, readSnapshot, type StopReason } from "./items/itemStore";
import { markFenceOf } from "./items/fence";
import { drainPending, ingestRows } from "./items/ingest";
import { mirrorLegacyFiles } from "./items/mirror";
import { codeRunPath, deriveEngineSpecsChecked, type CodeRun } from "./engine/spec";
import { alignedModelCall } from "./periodRequest";
import { tokenOverlayCode, withRepliesStages } from "../../src/lib/agentMission/replies";
import { ROW_KEY_FIELDS, textDedupeKey, titleDedupeKey, canonicalUrlKey } from "../../src/lib/agentMission/contract";
import type { AgentStore, CallPhase, CallRow, MissionRecord } from "./types";
import { PLAIN_PEOPLE_FALLBACK_OPTIONS_AR, inspectSavedCompanyAndPeople, recordQuestionOnce, recoverCompanyPeopleFromSavedEvidence, sanitizeCapIssuesForAdmin, type RecoveryResult, type SavedEvidenceInspection, type UnderstoodCompaniesSummary, type UnderstoodPeopleSummary } from "./companyPeopleRecovery";
import { catalogHitView } from "../../src/lib/modelPlanner/tools";
import { cheaperAlternatives, EMPTY_ONCE_FACTOR, SKIP_REASONS, sourceHealth, type StatsMap } from "../../src/lib/agentMission/sourceRanking";
import { applyReverseOrder } from "../../src/lib/treg/reverseOrder";
import { rankedCandidates } from "../../src/lib/agentMission/candidates";
import { perParentQuantities } from "../../src/lib/agentMission/quantity";
import { sourceNameMatches } from "../../src/lib/agentMission/namedSources";
import { modelPlanningForTests } from "../../src/lib/agentMission/testSeam";
import { isSocialPlatform, redesignActiveFor, redesignTypeOf, type PlatformFlags, type RedesignFlags, type SocialPlatform } from "../../src/lib/agentMission/redesignFlags";
import { applyGapNotes } from "../../src/lib/agentMission/gapLines";
import { askedTextOf } from "../../src/lib/agentMission/requestContract";
import { catalogDateKind } from "../../src/lib/agentMission/relativeDates";
import { giveUpRefusalText, GIVE_UP_NO_ROWS_REFUSALS_MAX, untriedBeforeGiveUp, type GiveUpUnderstandingInput } from "../../src/lib/agentMission/giveUp";
import { isCompanyListEntry, type CountProof } from "../../src/lib/agentMission/countEvidence";

/**
 * The tools the agent has, and the only ones: three gateway tools (catalog_search, describe_endpoint, treg_call), the sandboxed run_code, and the mission tools (report_progress,
 * ask_question, propose_plan, save_rows, finish). Each tool is a plain async function over a `ToolContext`, so the SDK server (sdkRuntime.ts) and the tests use the SAME handlers.
 * Every rule that matters is enforced here in code, not left to the prompt.
 */
export type ParamType = "string" | "number" | "boolean" | "object" | "array" | "string[]";
export interface ParamSpec { type: ParamType; description: string; optional?: boolean }
export interface ToolSpec {
  name: string;
  description: string;
  params: Record<string, ParamSpec>;
  phases: CallPhase[];
  handler: (args: Record<string, any>) => Promise<Record<string, unknown>>;
}

/** O-FIBER-NOPLAN PR-2: one sampled customer list (RunState.listTotals). */
export interface ListTotal { param: string; total: number; endpoint_id: string; file: string }
/** The mission file that keeps a sampled call's full list. */
export const listFileOf = (callId: string): string => `lists/${callId}.json`;

export interface RunState {
  proposedPlan: PricedPlan | null;
  /**
   * O-FIBER-NOPLAN PR-2 (HoCR G1-r1 P0-1, P2-4): the CUSTOMER LISTS this planning sampled, keyed by the sampling call's id: the list input, its full item count, the endpoint, and the mission file that keeps
   * every item (the planning snapshot cuts long values, so the items never live in it). The recipe reads the full list from the file (engine/spec.ts).
   */
  listTotals?: Map<string, ListTotal>;
  /** D-0371 A3: this planning run already sent back its ONE size-only rejection (a run flag, not a stage key the proposal controls). */
  sizeRejected?: true;
  /** D-0371 A3: the otherwise-valid plan kept at that rejection; used at once when the run ends with no plan and no question (never planning_failed because of the size). */
  sizeFallbackPlan?: PricedPlan;
  question: string | null;
  finish: { outcome: "delivered" | "cannot_serve"; summary_ar: string; /** What the model says is the reason of a cannot_serve: code checks the claim and decides the class. */ kind?: "unsupported" | "empty" } | null;
  outSeq: number;
  /** Set when the run has reached an end the model must stop at (a plan, a question, finish). */
  terminal: boolean;
  /** The ids of the last catalog_search, cheapest first (by code): a source ranked below one that was not tried needs a stated reason (`why`). */
  ranking: string[] | null;
  /** The sources this run has called (or been refused a call to). */
  tried: Set<string>;
  /** The endpoints whose description (describe_endpoint) this run has read: in the redesigned mode a source is not called before its inputs were read. */
  described: Set<string>;
  /** The full inputs of every treg_call of this run, by call id (the call log keeps short values only): the plan's execution recipe is derived from them. */
  callParams: Map<string, Record<string, unknown>>;
  /** The code of every run_code of this run, by output id: the plan's execution recipe is derived from the mapping code the agent ran on the measured page. */
  codeRuns: Map<string, CodeRun>;
  /** The sources the planner skipped on purpose, with the reason it gave (recorded in the call log of the source it chose instead). */
  skips: Map<string, string>;
  /** How many times finish was refused because matching items were still needed and the source had more (a limit: the model is never stuck for ever). */
  finishRefusals: number;
  /** How many times a PLANNING that had real rows in hand was told not to give up for the yield or the price of a source (a limit: the model is never stuck). */
  giveUpRefusals: number;
  /** DT-20261212-r6-oldpath: true once this planning run has sent back a cannot_serve that tried to refuse for already-disclosed unavailable parts (at most once per mission). */
  unavailableRefused?: true;
  /** How many times a PLANNING that no source had given a row to was told to reach more sources of the catalog before it gives up (a limit: the model is never stuck). */
  giveUpNoRowsRefusals: number;
  /** How many times a plan was sent back to try the people sources / the phone sources before it settles (a limit: the planner is never stuck). */
  peopleSendBacks: number;
  /** DT-20261205-mixed-items: how many times a proposal that left out an item of the request (one a validated source can serve) was sent back. */
  itemSendBacks?: number;
  /** Per source stream (a collect_pages source and its inputs): whether the last read says the source has more pages. */
  moreAvailable: Map<string, boolean>;
  /** What each source gave in the planning samples: the rows of every answered call and a key of its inputs (two samples of the same item are one). */
  samples: Map<string, Array<{ rows: number; key: string }>>;
  /** What each web search / page read gave in this run, by its input (round 56): Firecrawl is used for an input only after Context.dev gave nothing for it. */
  webOutcomes: Map<string, Array<{ rows: number; key: string }>>;
  /** Plans propose_plan refused, and what the last refusal was about («data»: no sampled row matches the stage's rule; else «formal»). Read when the planning ends without a card (refusal.ts). */
  planRejections?: { count: number; last: "formal" | "data"; categories?: Record<string, number>; lastCategories?: string[] };
  /** Consecutive/repeated refusals for declaring the people stage unserved while saved rows or an estimate exist (bounded repair limit). */
  unservedPeopleRejections?: number;
  /** C2: normalized repeat counter keyed by `issueCategories::evidenceDigest`. */
  formalIssueRepeats?: Map<string, number>;
  /** C3: how a terminal finish state originated (`model_finish`, `code_forced_cap`, or `sdk_stop` when unset). */
  finishOrigin?: "model_finish" | "code_forced_cap" | "sdk_stop";
  /** Where the rows of each answered sample are, as code (`rows_in_code` of its answer), by call id: an EMPTY run_code result over such a page is told where its rows are (round 52). */
  rowsAt?: Map<string, { rows: number; expr: string }>;
  /** Last root stage array seen from propose_plan in this run so finish(cannot_serve)/sdk_stop recovery can reuse it if valid. */
  lastRootStages?: Array<Record<string, unknown>>;
  /** Planning: the calls (endpoint + exact inputs) a provider already answered with a client-side failure (4xx other than 408/429): the same call is never sent again. */
  failedShapes?: Set<string>;
  /** DT-20261216-treg-hold-header (Gate 1 P2-3): sources refused in this planning because their TREG hold does not fit; they are not asked again in the same pass. */
  holdRefused?: Set<string>;
  /** DT-20261205-size-one-pr (D-0468): a company search was refused because the count is not proven, or a plan needed the proof: the run ends with the count question. */
  countUnproven?: boolean;
  /** Gate 2 r2 P0-3: a below-proof proposal with no reason stopped the planning for the count: nothing kept from earlier proposals is restored or published. */
  countStopped?: boolean;
}
/** The request's per-parent asks are read by words only when the planning model did NOT read the request; once it did, an implied people step comes from its understanding alone (a size condition such as «من ٥١ لـ٢٠٠ موظف» is not people). */
export const planningDecidedNoPeople = (ctx: { plannerUnderstanding?: unknown; understoodPeople?: unknown; forceCompaniesOnly?: boolean; isRecoveryRetry?: boolean }): boolean =>
  Boolean(ctx.plannerUnderstanding) && !ctx.understoodPeople && !ctx.forceCompaniesOnly && !ctx.isRecoveryRetry;
export const askedPerParent = (ctx: Parameters<typeof planningDecidedNoPeople>[0], text: string): ReturnType<typeof perParentQuantities> =>
  perParentQuantities(text).filter((q) => !(planningDecidedNoPeople(ctx) && q.implied === true));
const hasExplicitPeopleAsk = (text: string): boolean =>
  perParentQuantities(text).some((q) => isPeopleNoun(q.noun ?? "") && q.implied !== true);
const droppedImpliedPeopleAsk = (ctx: Parameters<typeof planningDecidedNoPeople>[0], text: string): boolean =>
  planningDecidedNoPeople(ctx) && !hasExplicitPeopleAsk(text) && perParentQuantities(text).some((q) => isPeopleNoun(q.noun ?? "") && q.implied === true);
const bestCandidateIsCompaniesSearch = (inspection: SavedEvidenceInspection, catalog: TregCatalog): boolean => {
  const best = inspection.companyCandidates.find((c) => c.usable && c.rawJson !== null);
  if (!best) return false;
  return operationOfCapability(catalog.byId.get(best.endpointId)?.capability) === "companies.discover";
};
export const BEST_EFFORT_NOTE_AR = "جهّزنا الخطة دي من أول نتائج وصلتنا؛ وأي شرط مقدرش المصدر يتحقق منه مش متأكدين منه، فراجع العيّنة قبل ما توافق.";
export const PEOPLE_DROPPED_NOTE_AR = "الخطة دي بتشمل الشركات بس؛ لو حابب نضيف مسؤولي الشركات دي (زي المديرين أو أصحاب القرار)، قول لنا قبل ما توافق.";
export const CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR = "الشركات بس ولا الشركات ومعاها مسؤولين؟";
export const newRunState = (outSeq = 0): RunState => ({ proposedPlan: null, question: null, finish: null, outSeq, terminal: false, ranking: null, tried: new Set(), described: new Set(), callParams: new Map(), codeRuns: new Map(), skips: new Map(), finishRefusals: 0, giveUpRefusals: 0, giveUpNoRowsRefusals: 0, peopleSendBacks: 0, moreAvailable: new Map(), samples: new Map(), webOutcomes: new Map() });
/** The redesigned mode of planning: any of the three social flags is active for this mission's account (planning does not know the request type yet; with every flag off this is false and nothing changes). */
export const socialRedesignActive = (ctx: { redesign?: { flags: RedesignFlags; isTest: boolean; platformFlags?: PlatformFlags; platform?: SocialPlatform | null } }): boolean =>
  ctx.redesign !== undefined && (["social_posts", "social_account", "social_comments"] as const).some((t) => redesignActiveFor(ctx.redesign!.flags, ctx.redesign!.platformFlags ?? {}, t, ctx.redesign!.platform ?? null, { isTest: ctx.redesign!.isTest }));
/** The most times finish is refused for the same reason in one run. */
export const FINISH_REFUSALS_MAX = 3;
/** The most times a planning that already holds real rows is told not to end with «cannot_serve» for a source's price or yield. */
export const GIVE_UP_REFUSALS_MAX = 2;
/** The most times a plan whose people stage reads a mailbox lister, or that drops the phones asked for, is sent back to try the people and phone sources (peopleCheck.ts). */
export const PEOPLE_SEND_BACKS_MAX = 3;
/** DT-20261205-mixed-items: a proposal that leaves out an item of the request (a source can serve it) is sent back this many times, then the request ends honestly. */
export const ITEM_SEND_BACKS_MAX = 2;

/** DT-20261205-size-one-pr (D-0468): what the plan check needs of the count proof (every planning lookup carries it). */
export const countLookupOf = (ctx: Pick<ToolContext, "countProof" | "catalog">): { companyCount?: number; confirmedPerCompany?: number; countGateActive?: boolean; isCompanyListEndpoint: (id: string) => boolean } => ({
  ...(ctx.countProof ? { companyCount: ctx.countProof.companies, ...(ctx.countProof.per_company !== undefined ? { confirmedPerCompany: ctx.countProof.per_company } : {}) } : {}),
  // the worker sets countProof (null = not proven) on every planning context; a context without the field is not count-gated
  ...(ctx.countProof !== undefined ? { countGateActive: true } : {}),
  isCompanyListEndpoint: (id: string) => isCompanyListEntry(ctx.catalog.byId.get(id)),
});
export interface ToolContext {
  /** DT-20261205-size-one-pr (D-0468): the proven / confirmed count (null: not proven; company list roots are then never planned or sent). */
  countProof?: CountProof | null;
  plannerUnderstanding?: GiveUpUnderstandingInput | null;
  /** D-0371 A2: the customer's size range, read from the located quote of the one size condition the planner stored (absent: nothing is enforced). */
  sizeAsk?: SizeAsk;
  /**
   * DT-20261128-treg-company-tools PR-5 (D-0306 B2, D-0308 R3): PROVEN company-only intent: the planner ran, its understanding has no people ask and no standalone or child people step, and the existing
   * parser finds no explicit per-company people number in the customer's words (companyOnlyIntentOf). Only then are the people sources (the catalog's people tools AND the direct people search) refused before
   * anything is reserved, an implied people ask is an optional offer instead of a step, and recovery never reads a saved people candidate as a request.
   */
  companyOnlyIntent?: boolean;
  /** D-0306 B6: this planning answers the closed question with no saved call picked (a generic answer or the people offer): no companies-only card is built from saved calls silently. */
  recoveryChoiceUnpicked?: boolean;
  /** D-0308 R2: the saved company call the customer picked in the closed question (the plan is built from it, with its conditions note). */
  selectedCompanyCall?: { callId: string; noteAr: string; applied: string[]; waived: string[] };
  /** The planner ran for this mission (it understood the request, or could not be read, or kept asking): the customer is NOT asked anything by this path (DT-20261119-03 R2). */
  plannerRan?: boolean;
  /** The planner understood a people step under a companies step (DT-20261118-03 PR-7): catalog_search offers the people sources of a company whatever words are typed. */
  peopleOfCompanies?: boolean;
  /** The people step the planner understood, with its own title and count (DT-20261118-05): the plan check treats it as a step the customer asked for, whatever the wording. */
  understoodPeople?: UnderstoodPeopleSummary;
  /** DT-20261212-r6-oldpath (Gate 1 r1 P0-1): the parts the planner confirmed unavailable (its checked disclosure), handed to every plan check of this run (proposal and recovery) before pricing. */
  disclosedUnavailable?: ReadonlyArray<{ what_ar: string; reason_ar: string }>;
  /** The companies parent step the planner understood (used to preserve scale count/title when recovering from saved evidence). */
  understoodCompanies?: UnderstoodCompaniesSummary;
  /** The Arabic title of the asked people role from the planner (e.g. «مدير»). */
  peopleRoleTitleAr?: string | null;
  phase: CallPhase;
  mission: MissionRecord;
  /** The approved plan (execution phase). */
  plan: PricedPlan | null;
  store: AgentStore;
  gateway: Gateway;
  /** The page parsers, web search / scrape and people search; absent when no provider key store is wired (the tools are then not offered). */
  web?: WebGateway;
  /** The web providers the worker has a key for (resolved once before the run); a source of any other provider is not offered. Absent with `web`: both. */
  webAvailable?: WebAvailability;
  catalog: TregCatalog;
  access: AccountAccess;
  state: RunState;
  /** The sandboxed code runner override (tests). */
  sandbox?: (code: string, inputs: Record<string, unknown>) => Promise<SandboxResult>;
  /** Customer explicitly chose companies-only on fallback question (or accounted planner dropped people after an answer). */
  forceCompaniesOnly?: boolean;
  /** Customer explicitly chose «نحاول تاني» on the people recovery fallback question. */
  isRecoveryRetry?: boolean;
  /** Optional diagnostic logger from runMission. */
  log?: (line: string) => void;
  /** The model review of uncertain rows (execution phase), within the review budget; absent: uncertain rows are not delivered. */
  review?: Reviewer;
  /** The markup and the minimum charge in force when the plan is priced. */
  pricingSettings?: MissionPricingSettings;
  /** The mission's one item store (execution phase). Opened on first use when the caller gave none. */
  items?: ItemStore;
  /** The measurement and the health of the sources, from the recorded calls of the missions (planning): the ranking is computed from it. Absent: the catalog alone decides. */
  stats?: StatsMap;
  /** «Now» for the health window (tests pass a fixed moment). */
  now?: number;
  /** The redesign flags in force for this mission and whether its account is a test account (redesignFlags.ts). Absent: the old behaviour. */
  /** UNIFIED CAPABILITY DISCOVERY (capability_discovery_v1 only, model-planned path): the validated capabilities of each stage; a proposed stage reading anything else is refused by code. Absent: today's behaviour. */
  capabilities?: CapabilityDiscovery;
  /** PHASE 5.3: the customer's approved exclusion list (execution of a plan that carries `customer_exclusion`); every save goes through it. Absent: no list. */
  exclusion?: import("../../src/lib/agentMission/customerExclusion").ExclusionMatcher;
  /** P0 (15 Nov 2026): the approved snapshot of what earlier missions of the conversation delivered (plan `prior_delivery`). Absent: none. */
  priorDelivered?: import("../../src/lib/agentMission/priorDelivery").PriorDeliveryMatcher;
  redesign?: { flags: RedesignFlags; isTest: boolean; /** Per-platform overrides (docs/ROOT-CAUSE.md, section 5.3): absent = every platform follows its type. */ platformFlags?: PlatformFlags; /** The platform the customer's words name (the request contract), null when none. */ platform?: SocialPlatform | null };
}

const FILE_ID = /^(call|out)_\d{4,6}$/;
const pathOfFile = (id: string) => (id.startsWith("call_") ? `raw/${id}.json` : `out/${id}.json`);
const ROWS_PATH = (stageKey: string) => `rows/${stageKey}.json`;
/** The rows of a stage that did not match the request (never delivered, never charged): kept with the reason for the review sheet of the files. */
export const EXCLUDED_PATH = (stageKey: string) => `excluded/${stageKey}.json`;
const outId = (n: number) => `out_${String(n).padStart(4, "0")}`;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const err = (error: string, extra: Record<string, unknown> = {}) => ({ ok: false, error, ...extra });
/**
 * D-0308 R3: company-only intent is PROVEN only when the planner's understanding asked no people (people_of_companies.asked is not true), wrote no step that is a people step (a standalone people root or a
 * people-of-company child), and the customer's words hold no explicit per-company people number the existing parser reads (an implied one is an offer, never proof of a people ask).
 */
export function companyOnlyIntentOf(u: { steps: ReadonlyArray<{ platform: string; capability?: string | null }>; people_of_companies?: { asked?: boolean } | null } | null | undefined, customerText: string): boolean {
  if (!u || u.steps.length === 0) return false;
  if (u.people_of_companies?.asked === true) return false;
  if (u.steps.some((step) => isPeopleOfCompanyStep(step))) return false;
  return !perParentQuantities(customerText).some((q) => q.implied !== true && (isPeopleNoun(q.noun ?? "") || isPeopleNoun(q.of ?? "")));
}
/** D-0308 R3: a people source of the catalog (a people platform tool or a people-of-company capability, by the catalog's own metadata). */
const isPeopleEndpoint = (endpoint: { platform: string; capability?: string | null } | undefined): boolean => Boolean(endpoint) && isPeopleOfCompanyStep(endpoint!);
export const PEOPLE_NOT_ASKED_MESSAGE = "the customer did not ask for people: plan the companies only (this people source was NOT called, nothing was reserved or charged)";

/** A refusal that is about the DATA (no sampled row matches the stage's own rule), not about the plan's form. */
const DATA_REJECTION = /none of the \d+ rows of the sample matches your relevance rule/;
const UNSERVED_PEOPLE_REPAIR_MAX = 1;
const FORMAL_ISSUE_REPEAT_MAX = 2;
const SAFE_ISSUE_CATEGORY_RULES: Array<[RegExp, string]> = [
  [/priced by an ESTIMATE and cannot be declared unserved|answered empty: a PEOPLE stage may be given/i, "people_estimate_unserved"],
  [/(?:CANNOT be declared in unserved_steps|CANNOT be omitted or re-sampled) because saved .* already returned rows/i, "people_saved_unserved"],
  [/CAN be served: the catalog has|catalog HAS sources for this step/i, "child_step_unserved"],
  [/measured_by must cite|no measured call/i, "missing_measured_call"],
  [/sample_rows|sampleRowsDiagnosis/i, "missing_sample_rows"],
  [/yield_from/i, "invalid_yield_from"],
  [/column «|mapping does not give|must give every row|missing field/i, "missing_column_or_mapping"],
  [DATA_REJECTION, "relevance_zero_match"],
  [/parent «|expected_rows|place|another country/i, "stage_or_filter_invalid"],
  [/none of the \d+ items of your measured page passes the stage's filters|carries evidence of/i, "filter_zero_match"],
  [/contact stage|contacts_note_ar|work_email|e-mails and phones|no stage of the plan gives one/i, "contacts_or_note_invalid"],
  [/unserved_steps/i, "unserved_steps_invalid"],
  [/relevance/i, "relevance_spec_invalid"],
  [/assumptions_ar|summary_ar|title_ar|how_ar|target_reason_ar|promises|not a target of the plan|at least one stage must be delivered/i, "customer_text_or_promise_invalid"],
  [/duplicate key|earlier stage|per_parent_rows|must be an object|whole number|limit of \d+|not available for this account|stages is required|1 to \d+ stages/i, "stage_structure_invalid"],
];
function classifyPlanIssue(issue: string): string {
  for (const [re, cat] of SAFE_ISSUE_CATEGORY_RULES) if (re.test(issue)) return cat;
  return "plan_validation_error";
}
/** propose_plan refuses a plan: the issues go back to the planner, and the run remembers the refusal and its kind (refusal.ts classifies an ending without a card from it). Bounded repair stops repeated formal/unserved loops without changing evidence. */
function rejectPlan(state: RunState, message: string, issues: ReadonlyArray<string>, evidenceDigest = "", hasSavedPeople = false): ReturnType<typeof err> {
  const cats = [...new Set(issues.map(classifyPlanIssue))];
  const counts: Record<string, number> = { ...(state.planRejections?.categories ?? {}) };
  for (const c of cats) counts[c] = (counts[c] ?? 0) + 1;
  const isData = issues.some((i) => DATA_REJECTION.test(i));
  state.planRejections = {
    count: (state.planRejections?.count ?? 0) + 1,
    last: isData ? "data" : "formal",
    categories: counts,
    lastCategories: cats,
  };
  if (cats.includes("people_estimate_unserved") || cats.includes("people_saved_unserved") || (hasSavedPeople && cats.includes("child_step_unserved"))) {
    state.unservedPeopleRejections = (state.unservedPeopleRejections ?? 0) + 1;
    if (state.unservedPeopleRejections > UNSERVED_PEOPLE_REPAIR_MAX) {
      state.finish = { outcome: "cannot_serve", summary_ar: "", kind: "unsupported" };
      state.finishOrigin = "code_forced_cap";
      state.terminal = true;
      return err("bounded repair limit reached for unserved people step; stop now", { issues: issues.slice(0, 12) });
    }
  }
  if (!isData) {
    const repeats = (state.formalIssueRepeats ??= new Map());
    const sig = `${[...cats].sort().join("+")}::${evidenceDigest}`;
    const seen = (repeats.get(sig) ?? 0) + 1;
    repeats.set(sig, seen);
    if (seen > FORMAL_ISSUE_REPEAT_MAX) {
      state.finish = { outcome: "cannot_serve", summary_ar: "", kind: "unsupported" };
      state.finishOrigin = "code_forced_cap";
      state.terminal = true;
      return err("bounded formal repair limit reached with unchanged evidence; stop now", { issues: issues.slice(0, 12) });
    }
  }
  return err(message, { issues: issues.slice(0, 12) });
}

function createPlanCoordinator(ctx: ToolContext) {
  const { store, mission, state } = ctx;
  const runSandbox = ctx.sandbox ?? ((code: string, inputs: Record<string, unknown>) => runInSandbox(code, inputs));
  const excludedParentAssumptions = new Set<string>();

  const loadEvidenceMap = async (stagesList: any[]): Promise<Map<string, string | null>> => {
    const ids = new Set<string>();
    for (const s of stagesList) {
      if (s && Array.isArray(s.measured_by)) for (const id of s.measured_by) ids.add(String(id));
      if (s && typeof s.yield_from === "string") ids.add(s.yield_from);
    }
    const ev = new Map<string, string | null>();
    for (const id of ids) ev.set(id, FILE_ID.test(id) ? await store.getFile(mission.id, pathOfFile(id)) : null);
    return ev;
  };

  const makeBuildContext = async (callsIn: CallRow[], stagesIn: Array<Record<string, unknown>>, inspectionIn?: SavedEvidenceInspection) => {
    const prefix = `${mission.id}:`;
    let currentCalls = callsIn;
    let currentInspection = inspectionIn ?? await inspectSavedCompanyAndPeople({ mission, store, catalog: ctx.catalog, calls: currentCalls, callParams: state.callParams, stagesIn });
    const estimateAllowed = (id: string): boolean => policyVerdict(id, ctx.access).allowed && !blockedEndpointReason(id) && isSellable(id, ctx.catalog);
    const peopleEstimate = (() => {
      if (!ctx.understoodPeople) return null;
      const ranked = peopleSourcesForCompanies(ctx.catalog, estimateAllowed);
      const answers = peopleAnswersOf(currentCalls, new Set(ranked.map((x) => x.id)));
      if (answers.gaveRows || answers.answeredEmpty.size === 0) return null;
      return peopleEstimateOf(ranked, answers.answeredEmpty);
    })();
    const noRelevance = modelPlanningForTests() && socialRedesignActive(ctx) && redesignTypeOf(stagesIn as never, { account: stagesIn.some((st) => Array.isArray(st?.filters) && st.filters.some((f: { kind?: string; values?: unknown[] }) => f?.kind === "account" && Array.isArray(f.values) && f.values.length > 0)) }, (id: string) => ctx.catalog.byId.get(id)?.capability ?? null).startsWith("social_");
    const proposalCompaniesOnlyAfterAnswer = (() => {
      if (ctx.forceCompaniesOnly) return true;
      const hasAnswer = Boolean(mission.answer_text && String(mission.answer_text).trim() !== "");
      if (!hasAnswer || ctx.isRecoveryRetry || ctx.recoveryChoiceUnpicked) return false;
      const proposalHasChild = stagesIn.some(
        (st) => isObject(st) && st.parent_key !== null && st.parent_key !== undefined && st.parent_key !== "",
      );
      return !ctx.understoodPeople && !proposalHasChild;
    })();
    const answerIsCountReplyNow = await answerIsCountReply(store, mission);
    const makeLookup = (evMap: Map<string, string | null>) => ({
      ...(noRelevance ? { noRelevance: true } : {}),
      ...(peopleEstimate && !proposalCompaniesOnlyAfterAnswer ? { peopleEstimate } : {}),
      call: (id: string): RecordedCall | null => {
        const row = currentCalls.find((c) => c.id === `${mission.id}:${id}`);
        return row ? { id, endpointId: row.endpoint_id, ok: row.status === "ok", costUsd: Number(row.cost_usd) || 0, rows: Number(row.rows_returned) || 0, durationMs: Number(row.duration_ms) || undefined, params: Object.fromEntries(Object.entries(row.params_digest ?? {}).filter(([k]) => !k.startsWith("__"))) } : null;
      },
      evidenceText: (id: string) => evMap.get(id) ?? null,
      endpointCapability: (endpointId: string) => ctx.catalog.byId.get(endpointId)?.capability ?? null,
      endpointAllowed: (endpointId: string) => (Boolean(ctx.web) && webSourceAvailable(endpointId, webAvailableOf(ctx))) || (isSellable(endpointId, ctx.catalog) && !blockedEndpointReason(endpointId) && policyVerdict(endpointId, ctx.access).allowed),
      requestText: askedTextOf(mission),
      ...(mission.answer_text ? { answerText: mission.answer_text } : {}),
      ...(answerIsCountReplyNow ? { answerIsCountReply: true, requestOnlyText: mission.request_text } : {}),
      isContactSource,
      pricingSettings: ctx.pricingSettings,
      // DT-20261205-mixed-items AMEND-1 (P0-1): a request with several understood items is priced item by item
      ...(carriesSeveralItems(ctx.plannerUnderstanding as UnderstoodItemsInput | null | undefined) ? { byItems: true } : {}),
      holdCapPoints: effectiveJobPointsCap(),
      ...(ctx.understoodPeople ? { understoodPeople: ctx.understoodPeople } : {}),
      ...(ctx.disclosedUnavailable && ctx.disclosedUnavailable.length > 0 ? { confirmedUnavailable: ctx.disclosedUnavailable } : {}),
      ...countLookupOf(ctx),
      ...(ctx.companyOnlyIntent === true ? { companyOnlyIntent: true } : {}),
      ...(planningDecidedNoPeople(ctx) ? { plannerDecidedNoPeople: true } : {}),
      childStepSources: (noun: string) => { if (proposalCompaniesOnlyAfterAnswer) return []; const ok = (id: string) => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed; return ctx.understoodPeople ? peopleSourcesForCompanies(ctx.catalog, ok) : childStepSourcesFor(noun, ctx.catalog, ok); },
      contactFinders: (kind: "email" | "phone") => finderSourcesOf(kind, ctx.catalog, (id: string) => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed, ctx.stats),
      mailboxListers: () => mailboxListerSourcesOf(ctx.catalog, (id: string) => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed, ctx.stats),
      contactAids: (kind: "email" | "phone") => {
        const allowedHelper = (id: string): boolean => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed;
        return kind === "email" ? { verifiers: verifierSourcesOf(ctx.catalog, allowedHelper, ctx.stats), alternates: alternateFinderSourcesOf("email", ctx.catalog, allowedHelper, ctx.stats) } : { validators: validatorSourcesOf(ctx.catalog, allowedHelper, ctx.stats), company_phone: companyPhoneSourcesOf(ctx.catalog, allowedHelper, ctx.stats), alternates: alternateFinderSourcesOf("phone", ctx.catalog, allowedHelper, ctx.stats), profile_lookup: profileLookupSourcesOf(ctx.catalog, allowedHelper, ctx.stats) };
      },
      endpointsCalled: () => { const m = new Map<string, { rows: number }>(); for (const c of currentCalls) m.set(c.endpoint_id, { rows: Math.max(m.get(c.endpoint_id)?.rows ?? 0, c.status === "ok" ? Number(c.rows_returned) || 0 : 0) }); return m; },
      savedCallsByEndpoint: () => {
        const m = new Map<string, Array<SavedEndpointCallDetail>>();
        for (const c of currentCalls) {
          if (c.status !== "ok") continue;
          const rows = Number(c.rows_returned) || 0;
          if (rows <= 0) continue;
          const callId = c.id.startsWith(prefix) ? c.id.slice(prefix.length) : c.id;
          const enriched = currentInspection.savedPeopleMap.get(c.endpoint_id)?.find((x) => x.callId === callId);
          const list = m.get(c.endpoint_id) ?? [];
          list.push(enriched ?? { callId, rows });
          m.set(c.endpoint_id, list);
        }
        return m;
      },
    });

    const finalizeAcceptedPlan = async (planIn: PricedPlan, evMap: Map<string, string | null>, options: { skipAdvice?: boolean; persist?: boolean; enforceSize?: boolean } = {}): Promise<{ ok: true; plan: PricedPlan; note: string } | { ok: false; advice?: string[]; issues?: string[]; sizeOnly?: true }> => {
      if (!options.skipAdvice && state.peopleSendBacks < PEOPLE_SEND_BACKS_MAX) {
        const allowedSource = (x: string): boolean => policyVerdict(x, ctx.access).allowed && !blockedEndpointReason(x) && isSellable(x, ctx.catalog);
        const lk = makeLookup(evMap);
        const advice = peopleAndContactAdvice({
          plan: planIn, requestText: lk.requestText, capabilityOf: lk.endpointCapability,
          peopleSources: peopleSourcesForCompanies(ctx.catalog, allowedSource).map((p) => p.id), phoneSources: phoneSourcesOf(ctx.catalog, allowedSource).map((p) => p.id),
          calls: lk.endpointsCalled(),
          evidenceOf: (stageKey: string) => { const st = planIn.stages.find((x) => x.key === stageKey); const texts = (st?.measured_by ?? []).map((id) => evMap.get(id)).filter((t): t is string => typeof t === "string"); return texts.length > 0 ? texts.join("\n") : null; },
        });
        if (advice.length > 0) return { ok: false, advice };
      }
      // O-FIBER-NOPLAN PR-2 (P0-1): the full lists of the sampled calls, read back from their mission files; a list that cannot be read refuses the plan (never a run on the sample)
      const listItems = new Map<string, { param: string; items: unknown[] }>();
      for (const [callId, lt] of state.listTotals ?? []) {
        const raw = await store.getFile(mission.id, lt.file).catch(() => null);
        let items: unknown = null;
        try { items = raw === null ? null : JSON.parse(raw); } catch { items = null; }
        if (!Array.isArray(items) || items.length !== lt.total) return { ok: false, issues: [`the full list of call ${callId} could not be read back: sample that call again`] };
        listItems.set(callId, { param: lt.param, items });
      }
      let derived: Awaited<ReturnType<typeof deriveEngineSpecsChecked>> | null = null;
      try {
        derived = await deriveEngineSpecsChecked(planIn, { store, missionId: mission.id, catalog: ctx.catalog, calls: currentCalls, codeRuns: state.codeRuns, callParams: state.callParams, listItems, sandbox: runSandbox });
      } catch { /* a plan without recipes is carried out by the model, through the same item store */ }
      if (derived && derived.issues.length > 0) return { ok: false, issues: derived.issues };
      if (derived) {
        for (const st of planIn.stages) {
          const spec = derived.specs.get(st.key);
          if (spec) st.engine = spec;
          const filters = derived.filters.get(st.key);
          if (filters) { if (filters.length > 0) st.filters = filters; else delete st.filters; }
          const missing = derived.unresolved.get(st.key);
          if (missing && missing.length > 0) st.unresolved_sources = missing;
          const stageGaps = derived.gaps.get(st.key);
          if (stageGaps && stageGaps.length > 0) applyGapNotes(planIn, stageGaps);
          const approxDates = derived.approx.get(st.key);
          if (approxDates && approxDates.length > 0) st.approx_dates = approxDates;
        }
      }
      // DT-20261230: a capped list never plans more than it reads (a rebuilt company plan scales the stage back to the confirmed count and carries no reason). The locked over-limit preview cannot be approved as it is, so it may be larger than one job
      if (!planIn.hold_cap_preview && planIn.stages.some((st) => st.engine?.list_input?.given !== undefined && st.planned_rows > st.engine.list_input.total)) return { ok: false, issues: ["a stage plans more rows than one job takes from the customer's list"] };
      if (planIn.contact_steps && planIn.contact_steps.length > 0) for (const st of planIn.stages) st.columns = withContactColumns(st.key, st.columns, planIn.contact_steps);
      {
        const contracted = withContractColumns(planIn.stages);
        planIn.stages.forEach((st, i) => { st.columns = contracted[i].columns as typeof st.columns; });
        if (planIn.contact_steps) planIn.contact_steps = bindCompanySteps(planIn.stages, planIn.contact_steps);
      }
      let finalized = planIn;
      if (derived) {
        const allowedReply = (id: string): boolean => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed;
        finalized = await withRepliesStages(finalized, {
          catalog: ctx.catalog, isAllowed: allowedReply, stats: ctx.stats,
          remapWithTokens: async (st, tokens) => {
            const sp = st.engine;
            if (!sp) return null;
            try {
              const page = await store.getFile(mission.id, `raw/${sp.map_file_id}.json`);
              if (page === null) return null;
              const code = tokenOverlayCode(sp.map_code, tokens);
              const [before, after] = await Promise.all([runSandbox(sp.map_code, { [sp.map_file_id]: JSON.parse(page) }), runSandbox(code, { [sp.map_file_id]: JSON.parse(page) })]);
              if (!before.ok || !after.ok || before.resultJson === null || after.resultJson === null) return null;
              const a1 = JSON.parse(before.resultJson) as unknown;
              const a2 = JSON.parse(after.resultJson) as unknown;
              if (!Array.isArray(a1) || !Array.isArray(a2) || a1.length !== a2.length || a2.length === 0) return null;
              if (!a2.every((r, i) => isObject(r) && String(r.id) === String((a1[i] as { id?: unknown }).id))) return null;
              return a2.some((r) => isObject(r) && tokens.every((t) => typeof r[t.key] === "string" && r[t.key] !== "")) ? code : null;
            } catch { return null; }
          },
          sampleRowsOf: async (st) => {
            const sp = st.engine;
            if (!sp) return null;
            try {
              const page = await store.getFile(mission.id, `raw/${sp.map_file_id}.json`);
              if (page === null) return null;
              const out = await runSandbox(sp.map_code, { [sp.map_file_id]: JSON.parse(page) });
              if (!out.ok || out.resultJson === null) return null;
              const rows = JSON.parse(out.resultJson) as unknown;
              return Array.isArray(rows) ? rows.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x)) : null;
            } catch { return null; }
          },
        });
      }
      if (derived && finalized.stages.some((st) => (st.engine?.parent_binding?.fallbacks?.length ?? 0) > 0)) {
        finalized.assumptions_ar = (finalized.assumptions_ar ?? []).filter((l) => !excludedParentAssumptions.has(l) && !excludedParentAssumptions.has(checkCustomerText(l, { maxChars: 160 }).text));
        if (finalized.assumptions_ar.length === 0) delete finalized.assumptions_ar;
        if (!(finalized.notes_ar ?? []).includes(PEOPLE_FALLBACK_LINE_AR)) finalized.notes_ar = [...(finalized.notes_ar ?? []), PEOPLE_FALLBACK_LINE_AR];
      }
      if (
        droppedImpliedPeopleAsk(ctx, askedTextOf(mission)) &&
        finalized.stages.every((st) => st.parent_key === null || st.parent_key === undefined || st.parent_key === "") &&
        !(finalized.assumptions_ar ?? []).includes(PEOPLE_DROPPED_NOTE_AR)
      ) {
        finalized.assumptions_ar = [...(finalized.assumptions_ar ?? []), PEOPLE_DROPPED_NOTE_AR];
      }
      // D-0371 A3: ONE size-only send-back per run, naming every recipe that can filter by the customer's range and does not send it; not a formal rejection (no count, no recovery). The plan is kept as the fallback.
      if (options.enforceSize && ctx.sizeAsk && !state.sizeRejected) {
        const issue = sizeRangeIssue(finalized.stages, ctx.sizeAsk, declaredSizeInputOf);
        if (issue) {
          state.sizeRejected = true;
          state.sizeFallbackPlan = finalized;
          ctx.log?.(`size_enforce_reject ${mission.id} recipes=${sizeProofOf(finalized.stages, ctx.sizeAsk, declaredSizeInputOf).missing.length}`);
          return { ok: false, issues: [issue], sizeOnly: true };
        }
      }
      if (options.persist !== false) {
        state.proposedPlan = finalized;
        state.terminal = true;
        await store.updateMission(mission.id, { plan: finalized as any });
      }
      return { ok: true, plan: finalized, note: "the plan was recorded; the site computes the price and shows it to the customer. Stop now." };
    };

    return {
      inspection: currentInspection,
      makeLookup,
      finalizeAcceptedPlan,
      refreshCalls: (freshCalls: CallRow[], freshInspection: SavedEvidenceInspection) => {
        currentCalls = freshCalls;
        currentInspection = freshInspection;
      },
    };
  };

  const recoverFromSaved = async (calls: CallRow[], opts: { stagesIn?: Array<Record<string, unknown>>; summaryHint?: string; assumptionsHint?: unknown; inspection?: SavedEvidenceInspection; log?: (line: string) => void; bestEffort?: boolean } = {}): Promise<RecoveryResult> => {
    const stagesIn = opts.stagesIn ?? state.lastRootStages ?? [];
    const build = await makeBuildContext(calls, stagesIn, opts.inspection);
    const noExplicitPeople = !hasExplicitPeopleAsk(askedTextOf(mission));
    const isCoSearch = bestCandidateIsCompaniesSearch(build.inspection, ctx.catalog);
    // BEST EFFORT: only when the planning BROKE DOWN while companies-search rows are saved (a code-forced stop, a refusal of ours such as the budget, or proposals refused for their form), never when an explicit people count was asked, never on non-companies sources (jobs), and never when the model judged the rows irrelevant
    const brokeDown = state.finishOrigin === "code_forced_cap" || state.planRejections?.last === "formal" || build.inspection.hasOwnLimit;
    const bestEffort = opts.bestEffort === true && planningDecidedNoPeople(ctx) && noExplicitPeople && brokeDown && state.planRejections?.last !== "data" && isCoSearch;
    const rec = await recoverCompanyPeopleFromSavedEvidence({
      mission, store, catalog: ctx.catalog, access: ctx.access, capabilities: ctx.capabilities,
      gateway: ctx.gateway, forceCompaniesOnly: ctx.forceCompaniesOnly || bestEffort, isRecoveryRetry: ctx.isRecoveryRetry,
      calls, callParams: state.callParams, codeRuns: state.codeRuns, outSeq: state.outSeq,
      stagesIn, summaryHint: opts.summaryHint, assumptionsHint: opts.assumptionsHint,
      understoodCompanies: ctx.understoodCompanies, understoodPeople: ctx.understoodPeople,
      peopleRoleTitleAr: ctx.peopleRoleTitleAr,
      ...(ctx.companyOnlyIntent === true ? { companyOnlyIntent: true } : {}),
      ...(ctx.selectedCompanyCall ? { selectedCompanyCall: ctx.selectedCompanyCall } : {}),
      ...(ctx.recoveryChoiceUnpicked ? { recoveryChoiceUnpicked: true } : {}),
      runSandbox, loadEvidenceMap, makeLookup: build.makeLookup,
      finalizePlan: (p, ev, o) => build.finalizeAcceptedPlan(p, ev, { ...o, persist: false }),
      onCallsRefreshed: build.refreshCalls,
      inspection: build.inspection, log: opts.log,
    });
    const hintLines = (Array.isArray(opts.assumptionsHint) ? opts.assumptionsHint : []).map((l) => checkCustomerText(String(l), { maxChars: 160 }).text);
    if (rec.kind === "plan") {
      const recPlan = bestEffort && !(rec.plan.assumptions_ar ?? []).includes(BEST_EFFORT_NOTE_AR)
        ? { ...rec.plan, assumptions_ar: [...(rec.plan.assumptions_ar ?? []), BEST_EFFORT_NOTE_AR] }
        : rec.plan;
      const modelHint = hintLines.filter((l) => (recPlan.assumptions_ar ?? []).includes(l));
      if (modelHint.length > 0) {
        return { ...rec, plan: { ...recPlan, model_assumptions_ar: [...new Set([...(recPlan.model_assumptions_ar ?? []), ...modelHint])] } };
      }
      return { ...rec, plan: recPlan };
    }
    return rec;
  };

  return { loadEvidenceMap, makeBuildContext, recoverFromSaved, excludedParentAssumptions };
}

/** Shared entry point for runMission.ts when the SDK ends without proposing or finishing cleanly. */
export async function recoverCompanyPeoplePlan(ctx: ToolContext, log?: (line: string) => void): Promise<RecoveryResult> {
  const calls = await ctx.store.listCalls(ctx.mission.id);
  const coord = createPlanCoordinator(ctx);
  const rec = await coord.recoverFromSaved(calls, { log, bestEffort: true });
  if (rec.kind === "plan") {
    ctx.state.outSeq = rec.outSeq;
    ctx.state.proposedPlan = rec.plan;
  } else if (rec.kind === "question") {
    const asked = await recordQuestionOnce({ store: ctx.store, missionId: ctx.mission.id, question_ar: rec.question_ar, options_ar: rec.options_ar, log });
    if (!asked) return { kind: "none" };
    ctx.state.question = rec.question_ar;
  }
  return rec;
}


function previewOf(value: unknown): unknown {
  if (Array.isArray(value)) return { type: "array", length: value.length, first_items: value.slice(0, 5).map((v) => digestValue(v)) };
  if (isObject(value)) return { type: "object", keys: Object.keys(value).slice(0, 30), sample: digestValue(value) };
  return value;
}

/**
 * Unique final rows of the delivered stages that were saved (each already linked to a real parent row by the check), never above the approved volume. Read FRESH from the item store (the log is listed and every segment read), never
 * from a copy in memory or from an object that may have been overwritten. A mission an older worker started (rows in `rows/<stage>.json`, no log) is read from that file.
 */
export async function countDeliveredRows(store: AgentStore, missionId: string, plan: PricedPlan): Promise<{ delivered: number; perStage: Record<string, number> }> {
  const snap = await readSnapshot(store, missionId, markFenceOf(plan));
  const perStage: Record<string, number> = {};
  let delivered = 0;
  for (const stage of plan.stages) {
    let n = snap.counts(stage.key).accepted;
    if (snap.stage(stage.key).items.size === 0) {
      const raw = await store.getFile(missionId, ROWS_PATH(stage.key));
      try { n = raw ? (JSON.parse(raw) as unknown[]).length : 0; } catch { n = 0; }
    }
    perStage[stage.key] = n;
    if (stage.deliver) delivered += n;
  }
  return { delivered: Math.min(delivered, plan.price.deliveredRows), perStage };
}

/** CHEAPEST SUITABLE SOURCE FIRST, in code: a source that ranks below one the last catalog_search listed above it (cheaper per row) and that was not tried needs a stated reason, kept in the call log for the admin. */
export function cheapestFirstMessage(state: RunState, id: string, why: unknown): string | null {
  const ranking = state.ranking;
  if (!ranking) return null;
  const at = ranking.indexOf(id);
  if (at <= 0) return null;
  if (String(why ?? "").trim().length >= 8) return null;
  const untried = ranking.slice(0, at).filter((x) => !state.tried.has(x));
  return untried.length > 0 ? `a cheaper source of the last catalog_search has not been tried (${untried.slice(0, 3).join(", ")}): sample it first, or pass \`why\` (at least 8 characters) saying why it is unsuitable` : null;
}

/** What a recorded reason for skipping a cheaper source looks like: a known word (`wrong_data`, `missing_input`, `too_few_rows`, `known_failing`, `other`), as the planner gives it in `skip`. */
const skipReasonOf = (v: unknown): string | null => { const t = String(v ?? "").trim().toLowerCase(); return (SKIP_REASONS as readonly string[]).includes(t) ? t : t.length >= 8 ? "other" : null; };

/**
 * THE SAME JOB, CHEAPER (planning): the sources of the catalog that do the same job as the one chosen (the same capability) and rank clearly cheaper by expected cost per delivered item, whatever the planner's last search listed.
 * Each one not yet tried must be sampled first or skipped with a recorded reason (`skip` {id: reason}, or a `why` of at least eight characters for the choice as a whole); a source skipped for its health is not asked about.
 * Returns the refusal sentence, or null; the skips it accepts are kept in the run's state and returned for the call log.
 */
export function cheaperSameJobMessage(ctx: Pick<ToolContext, "catalog" | "access" | "stats" | "now" | "state" | "phase">, id: string, why: unknown, skip: unknown): { refusal: string | null; recorded: string } {
  if (ctx.phase !== "planning") return { refusal: null, recorded: "" };
  const allowed = (x: string): boolean => policyVerdict(x, ctx.access).allowed && !blockedEndpointReason(x) && isSellable(x, ctx.catalog);
  const all = cheaperAlternatives(id, ctx.catalog, ctx.stats ?? new Map(), ctx.now ?? Date.now(), allowed);
  // ONE EMPTY ANSWER IS NOT A VERDICT ON A SOURCE: a cheaper source that gave nothing for a single input (one post, one page) is asked once more with another item before a source many times dearer is bought
  // (live: the comments of a Facebook video were bought at 0.02952 a call after one cheaper source (0.00188) answered empty for one reel; the same source gave ten comments for every other post)
  const emptyOnce = all.filter((r) => ctx.state.tried.has(r.id) && r.cheaperBy >= EMPTY_ONCE_FACTOR && (() => { const s = ctx.state.samples.get(r.id) ?? []; return s.length > 0 && s.every((x) => x.rows === 0) && new Set(s.map((x) => x.key)).size === 1; })());
  if (emptyOnce.length > 0) return { refusal: `a cheaper source that does the same job gave nothing for ONE input only: ${emptyOnce.map((r) => `${r.id} (${Math.round(r.cheaperBy)} times cheaper)`).join(", ")}. One empty answer says little about a source: ask it once more with ANOTHER item (another post, another page, another account) before a source this much dearer is chosen; if that gives rows too, choose the cheaper one`, recorded: "" };
  const alts = all.filter((r) => !ctx.state.tried.has(r.id));
  if (alts.length === 0) return { refusal: null, recorded: "" };
  const given = isObject(skip) ? (skip as Record<string, unknown>) : {};
  const unexplained = alts.filter((r) => skipReasonOf(given[r.id]) === null);
  const recorded = alts.filter((r) => skipReasonOf(given[r.id]) !== null).map((r) => `skip ${r.id}=${skipReasonOf(given[r.id])}`).join("; ");
  for (const r of alts) { const reason = skipReasonOf(given[r.id]); if (reason) ctx.state.skips.set(r.id, reason); }
  // A FREE SENTENCE (`why`) EXCUSES THE CHOICE AS A WHOLE only when the planner did not itemize: a call that skips some of the cheaper sources on purpose (`skip`) has shown it reads them one by one, so every other cheaper source must be sampled or skipped
  // too (live: a source 15 times dearer was bought after one cheaper source was skipped by name and another was never mentioned, all excused by one sentence)
  const itemized = alts.some((r) => skipReasonOf(given[r.id]) !== null);
  if (unexplained.length === 0 || (!itemized && String(why ?? "").trim().length >= 8)) return { refusal: null, recorded };
  return { refusal: `cheaper sources that do the same job have not been tried: ${unexplained.map((r) => `${r.id} (about ${r.usdPerItem.toFixed(5)} USD per item)`).join(", ")}. Sample the cheapest first, or skip it on purpose with \`skip\` {"<source id>": "wrong_data" | "missing_input" | "too_few_rows" | "known_failing" | "other"} (recorded for the admin)${itemized ? "; you skipped some cheaper sources by name, so every one of them needs its own skip or a sample" : ", or give \`why\` (at least 8 characters)"}`, recorded };
}

/**
 * WEB SEARCH AND PAGE READS, THE SAME JOB ON TWO PROVIDERS (round 56): Firecrawl and Context.dev search the web and read a page with the same inputs and the
 * same outputs (capabilities/registry.ts), and Context.dev is the cheaper of the two by the documented prices (sources.ts). In planning, Firecrawl is used for a
 * search or a read only when the code can see why: Context.dev has no key, its recorded calls are failing, or it was asked for THIS SAME query / page in this run
 * and gave nothing or failed. Not for a sentence (`why`), and never a second, dearer call for an input Context.dev already answered.
 * The execution phase follows the approved plan and is not changed here.
 */
export function dearerWebProviderMessage(ctx: Pick<ToolContext, "phase" | "stats" | "now" | "state">, avail: WebAvailability, op: "search" | "scrape", provider: WebProvider | string, input: unknown): string | null {
  if (ctx.phase !== "planning") return null;
  const price = (id: string) => WEB_SOURCES.find((s) => s.id === id)?.usdPerCall ?? null;
  const myId = `${provider}.${op}`;
  const mine = price(myId);
  if (mine === null) return null;

  const alternatives = WEB_PROVIDERS.filter((p) => p !== provider && avail[p]);
  let cheaperCandidate: { provider: WebProvider; id: string; price: number } | null = null;
  for (const alt of alternatives) {
    const altId = `${alt}.${op}`;
    const altPrice = price(altId);
    if (altPrice === null || altPrice >= mine) continue;
    if (sourceHealth(ctx.stats?.get(altId), ctx.now ?? Date.now()).state !== "ok") continue;
    if (!cheaperCandidate || altPrice < cheaperCandidate.price) {
      cheaperCandidate = { provider: alt as WebProvider, id: altId, price: altPrice };
    }
  }
  if (!cheaperCandidate) return null;

  const cheap = cheaperCandidate.id;
  const cheapProvider = cheaperCandidate.provider;
  const theirs = cheaperCandidate.price;

  const key = webInputKey(input);
  const same = (ctx.state.webOutcomes.get(cheap) ?? []).filter((o) => o.key === key);
  if (same.some((o) => o.rows === 0)) return null;
  if (same.some((o) => o.rows > 0)) return `${cheap} already answered this same ${op === "search" ? "query" : "page"} in this run: a second, dearer call for it is not made. Use the rows you have`;
  return `${cheap} does the same job for about ${theirs.toFixed(5)} USD a call (${myId}: ${mine.toFixed(5)}). Use provider "${cheapProvider}" first; ${provider} is used for this ${op === "search" ? "query" : "page"} only after ${cheapProvider} gave nothing or failed for it (a sentence in \`why\` does not excuse the dearer provider)`;
}

export function platformHintFromCatalog(catalog?: TregCatalog): string {
  const platforms = Array.from(
    new Set(
      (catalog?.endpoints ?? [])
        .map((e) => (typeof e.platform === "string" ? e.platform.trim() : ""))
        .filter((p) => p.length > 0),
    ),
  ).sort();
  const examples = platforms.slice(0, 2).map((p) => `"${p}"`).join(" or ");
  return examples.length > 0 ? `Platform filter, e.g. ${examples}` : "Platform filter";
}

/** The input that identifies a web search or read: the query (with its country) or the page address, normalized. */
export const webInputKey = (input: unknown): string => { const o = isObject(input) ? (input as Record<string, unknown>) : {}; return [normalizeText(String(o.query ?? o.url ?? "")), String(o.country ?? "").toLowerCase()].join("|"); };

/** A source that failed on its configuration or its inputs in recent calls is not sampled during planning (the health window of the recorded calls). */
export function unhealthyMessage(ctx: Pick<ToolContext, "stats" | "now" | "phase">, id: string): string | null {
  if (ctx.phase !== "planning") return null;
  const h = sourceHealth(ctx.stats?.get(id), ctx.now ?? Date.now());
  return h.state === "skipped" ? `this source is skipped for now: its recent calls failed on its ${h.reason === "config" ? "configuration (not configured or credentials refused)" : "inputs (repeated invalid-input errors)"}, ${h.failures} time(s), and no call of it has given rows since. Sample the next source of the ranking` : null;
}

/** The sources of the last catalog_search that have not been tried yet, cheapest first: what a failed sample moves on to. */
export const untriedSources = (state: RunState, except: string, n = 3): string[] => (state.ranking ?? []).filter((x) => x !== except && !state.tried.has(x)).slice(0, n);

/**
 * AN EMPTY MAPPING OF A PAGE THAT HAS ROWS (round 52, planner reliability): the real planner read a wrong path, got `[]`, cited it, and its plan was refused for its sample rows two or three times before it gave up (J3, Z16, Z35 of the
 * recorded runs). The run_code answer now says at once where the rows of its input pages are. It only informs: the output is saved as it is, and the plan checks are unchanged.
 */
export function emptyMappingWarning(files: ReadonlyArray<string>, inputs: Record<string, unknown>, rowsAt: ReadonlyMap<string, { rows: number; expr: string }> | undefined): string | null {
  const where: string[] = [];
  for (const f of files) {
    if (!f.startsWith("call_")) continue;
    const known = rowsAt?.get(f);
    if (known && known.rows > 0) { where.push(`${f} holds ${known.rows} rows at ${known.expr}`); continue; }
    const page = inputs[f];
    const rows = page && typeof page === "object" && !Array.isArray(page) ? (page as Record<string, unknown>).rows : undefined;
    if (Array.isArray(rows) && rows.length > 0) where.push(`${f} holds ${rows.length} rows at inputs.${f}.rows`);
  }
  return where.length === 0 ? null : `the result is an EMPTY array, but ${where.join("; ")}: read the rows there and map every one of them (an empty output measures nothing, and a stage that cites it is refused)`;
}

const valueAt = (value: unknown, path: string | null | undefined): unknown => {
  if (!path || path === "root") return value;
  let cur: any = value;
  for (const part of path.split(".")) { if (cur === null || cur === undefined) return undefined; cur = cur[part]; }
  return cur;
};
const rowKeyOf = (row: unknown): string => {
  if (row && typeof row === "object") {
    const r = row as Record<string, unknown>;
    // (a) the row's canonical platform id field if present (the stage's id column / post id)
    for (const k of ROW_KEY_FIELDS) {
      if (k === "url") continue;
      const v = r[k];
      if (typeof v === "string" && v.trim()) return `${k}:${v.trim()}`;
      if (typeof v === "number" && Number.isFinite(v)) return `${k}:${v}`;
    }
    // (b) canonical link/URL
    const link = canonicalUrlKey(r.canonical_url ?? r.url ?? r.link);
    if (link) return `link:${link}`;
    // (c) normalized title ONLY when the row has neither id nor link
    const rawTitle = r.title ?? r.headline;
    if (typeof rawTitle === "string") {
      const k = titleDedupeKey(rawTitle);
      if (k) return `title:${k}`;
    }
  }
  return JSON.stringify(row);
};

/**
 * THE POSITION OF A SOURCE READ (collect_pages) IS IN THE ITEM STORE'S LOG, never in an object that is overwritten: the cursor after the last page, the pages read and whether the source ended are page records of the pseudo stage
 * «_collect» (one per collect_pages call, create-only). A later call, in this run or after a restart, resumes from the newest record; an overwritten state object could be served stale and restart a source already paid for.
 */
const COLLECT_STAGE = "_collect";
interface CollectStream { cursor: string | null; ended: boolean; pages: number; seen: string[] }
/** A stable short key of the endpoint, the first-page inputs and the cursor input: the same source asked the same way is the same stream. */
function collectStreamKey(endpointId: string, params: Record<string, unknown>, cursorParam: string): string {
  const text = JSON.stringify([endpointId, cursorParam, Object.keys(params).filter((k) => k !== cursorParam).sort().map((k) => [k, params[k]])]);
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36).padStart(7, "0");
}

const stageLocks = new Map<string, Promise<void>>();
export async function withStageLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = stageLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const tail = before.then(() => mine);
  stageLocks.set(key, tail);
  await before;
  try { return await fn(); } finally { release(); if (stageLocks.get(key) === tail) stageLocks.delete(key); }
}

export function buildTools(ctx: ToolContext): ToolSpec[] {
  const { store, mission, gateway, state } = ctx;
  const runSandbox = ctx.sandbox ?? ((code: string, inputs: Record<string, unknown>) => runInSandbox(code, inputs));
  const coord = createPlanCoordinator(ctx);
  const applyRecoveryResult = async (res: RecoveryResult): Promise<Record<string, unknown> | null> => {
    if (res.kind === "plan") {
      state.finish = null;
      delete state.finishOrigin;
      state.outSeq = res.outSeq;
      state.proposedPlan = res.plan;
      state.terminal = true;
      await store.updateMission(mission.id, { plan: res.plan as any });
      return { ok: true, note: "the plan was assembled from verified saved evidence and recorded; stop now." };
    }
    if (res.kind === "question") {
      const asked = await recordQuestionOnce({ store, missionId: mission.id, question_ar: res.question_ar, options_ar: res.options_ar });
      if (!asked) return null;
      state.finish = null;
      delete state.finishOrigin;
      state.question = res.question_ar;
      state.terminal = true;
      return { ok: true, note: "the question was shown to the customer; stop now" };
    }
    return null;
  };

  const loadFileIds = async (ids: string[]): Promise<{ ok: true; inputs: Record<string, unknown> } | { ok: false; error: string }> => {
    const inputs: Record<string, unknown> = {};
    for (const id of ids) {
      if (!FILE_ID.test(id)) return { ok: false, error: `«${id}» is not a file id of this mission (call_0001, out_0001 ...)` };
      const text = await store.getFile(mission.id, pathOfFile(id));
      if (text === null) return { ok: false, error: `«${id}» does not exist in this mission` };
      try { inputs[id] = JSON.parse(text); } catch { return { ok: false, error: `«${id}» is not valid JSON` }; }
    }
    return { ok: true, inputs };
  };

  /** The mission's one item store, opened on first use (a mission an older worker started is imported from its `rows/` files once). */
  let itemsOpening: Promise<ItemStore> | null = null;
  const getItems = (): Promise<ItemStore> => {
    if (ctx.items) return Promise.resolve(ctx.items);
    itemsOpening ??= ItemStore.open(store, mission.id, { legacyStages: (ctx.plan?.stages ?? []).map((s) => s.key), fence: markFenceOf(ctx.plan) }).then((i) => (ctx.items = i));
    return itemsOpening;
  };
  /** The seen raw rows of the collect streams of THIS run (a later call returns only new rows); the position itself is in the log. */
  const collectSeen = new Map<string, Set<string>>();

  /**
   * THE CHECK AND SAVE OF ROWS OF ONE STAGE, for the model's save_rows and for finish: the same ingest the engine uses (de-duplicate, check by rule, review only the ambiguous within the budget, one atomic segment in the item store).
   * The older files (`rows/`, `excluded/`, `checks.json`) are rewritten from the store afterwards for the admin page and the older readers.
   */
  const checkAndSaveRows = async (stage: PricedPlan["stages"][number], incoming: unknown[]): Promise<Record<string, unknown>> => {
    const plan = ctx.plan!;
    const items = await getItems();
    const result = await ingestRows({ items, plan, reviewer: ctx.review, addEvent: (e) => store.addEvent(mission.id, e), ...(ctx.exclusion ? { exclusion: ctx.exclusion } : {}), ...(ctx.priorDelivered ? { priorDelivered: ctx.priorDelivered } : {}) }, stage, incoming);
    await mirrorLegacyFiles(items, store, plan, [stage.key]);
    const { counts: _counts, newlyAccepted: _n, ...visible } = result;
    return visible;
  };

  const tools: ToolSpec[] = [
    {
      name: "catalog_search",
      description: "Search the catalog of data sources by platform and English words (translate the customer's words). Returns candidates sorted by cost per record, cheapest first, with their required inputs. Use the ids exactly as returned.",
      phases: ["planning", "execution"],
      params: {
        words: { type: "string[]", description: "English keywords, e.g. [\"tweets\", \"search\"]" },
        platform: { type: "string", description: platformHintFromCatalog(ctx.catalog), optional: true },
        limit: { type: "number", description: "At most this many candidates (1 to 10)", optional: true },
      },
      handler: async (a) => {
        const words = Array.isArray(a.words) ? a.words.map(String) : [];
        const limit = Math.max(1, Math.min(10, Math.floor(Number(a.limit) || 8)));
        const platform = a.platform ? String(a.platform) : undefined;
        const found = gateway.catalogSearch({ words, platform, limit: 10 });
        const stats = ctx.stats ?? new Map();
        const now = ctx.now ?? Date.now();
        // THE CANDIDATES OF THE JOB, ranked by code by expected cost per delivered item (measured where the missions recorded calls, the catalog otherwise, health included): the sources that do the same job as the three
        // most relevant ones (the same capability: every post search, every company search, every comment source) join the ones the words matched, so a cheaper source the words did not name is still offered
        const matched = (found.hits as Array<Record<string, any>>).map((h) => ctx.catalog.byId.get(String(h.id))).filter((e): e is NonNullable<typeof e> => Boolean(e));
        const ranking = rankedCandidates({ catalog: ctx.catalog, access: ctx.access, words, platform, stats, now, matched });
        const fromCatalog = ranking.ranked.map((r) => ({ id: r.id, effective: r.effectiveUsd, view: { ...catalogHitView(ctx.catalog.byId.get(r.id)!, ctx.catalog, 0, r.effectiveUsd), expected_usd_per_item: Number(r.usdPerItem.toFixed(6)), rows_per_call: Math.round(r.rowsPerCall * 10) / 10, basis: r.basis, ...(catalogDateKind(ctx.catalog.byId.get(r.id)!) ? { dates: catalogDateKind(ctx.catalog.byId.get(r.id)!) } : {}), ...(r.health.state === "demoted" ? { health: "demoted: recent failures on its inputs" } : {}) } as Record<string, any> }));
        // the web sources (page parsers, web search / scrape, people search) are candidates too: ONE list for every provider, with the same health and measurement
        const web = ctx.web ? searchAgentSources({ words, platform, isAvailable: (id) => webSourceAvailable(id, webAvailableOf(ctx)) }) : [];
        const webRanked = web.map((c) => {
          const health = sourceHealth(stats.get(c.id), now);
          const s = stats.get(c.id);
          const rate = s && s.attempts > 0 ? Math.min(1, Math.max(0.1, (s.withRows + 1.6) / (s.attempts + 2))) : 0.8;
          return { c, health, effective: (c.usd_per_row / rate) * (health.state === "demoted" ? 5 : 1) };
        }).filter((x) => x.health.state !== "skipped");
        const skippedForHealth = [...ranking.skipped.map((x) => x.id), ...web.filter((c) => sourceHealth(stats.get(c.id), now).state === "skipped").map((c) => c.id)];
        const merged: Array<{ id: string; effective: number; view: Record<string, any> }> = [
          ...fromCatalog,
          ...webRanked.map(({ c, health, effective }) => ({ id: c.id, effective, view: { id: c.id, name: c.id, platform: c.platform, capability: c.kind, summary: c.summary.slice(0, 140), price: `about ${c.usd_per_call.toFixed(5)} USD a call, up to ${c.rows_per_call} rows`, costPerRecordUsd: Number(effective.toFixed(7)), expected_usd_per_item: Number(c.usd_per_row.toFixed(7)), requiredInputs: [], inputs: [c.inputs], ...(health.state === "demoted" ? { health: "demoted: recent failures on its inputs" } : {}) } })),
        ].sort((x, y) => x.effective - y.effective || x.id.localeCompare(y.id));
        // THE PEOPLE OF EACH COMPANY («ومن كل شركة اتنين من المديرين»): a company source whose rows a people source can take as input (the website, the page link, the name) ranks first; one that feeds none is demoted and says so
        if (askedPerParent(ctx, askedTextOf(mission)).some((q) => isPeopleNoun(q.noun ?? ""))) {
          const allowed = (id: string): boolean => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed;
          const linkable = new Map(linkableCompanySources(ctx.catalog, allowed, now).map((l) => [l.id, l]));
          for (const m of merged) {
            if (ctx.catalog.byId.get(m.id)?.capability !== "companies.search") continue;
            const l = linkable.get(m.id);
            if (l) m.view = { ...m.view, feeds_people_sources: l.feeds.slice(0, 3).map((f) => `${f.people} (takes the company's ${f.via})`) };
            else { m.effective *= 3; m.view = { ...m.view, link_note: "no people source takes a field of this source's rows as input: the people of each company could not be asked for" }; }
          }
          merged.sort((x, y) => x.effective - y.effective || x.id.localeCompare(y.id));
        }
        // THE PEOPLE OF EACH COMPANY, BY THE REQUEST'S STRUCTURE (DT-20261118-03 PR-7, Megz D-0086: never by the words typed; BH-2: «managers» gave 0 hits): when the planner understood a people step under a companies step, or the search is on the
        // people platform, the people sources of a company join the candidates, ranked by what their rows give the e-mail and phone finders (a profile, then a name, then nothing), then by price over rate. A search whose best matches are the companies themselves is left as it is.
        if ((ctx.peopleOfCompanies === true || platform === PEOPLE_PLATFORM) && !merged.slice(0, 3).some((m) => ctx.catalog.byId.get(m.id)?.capability === "companies.search")) {
          const allowedHere = (id: string): boolean => isSellable(id, ctx.catalog) && !blockedEndpointReason(id) && policyVerdict(id, ctx.access).allowed;
          const people = rankedPeopleSources(ctx.catalog, allowedHere, now);
          const givesOf = new Map(people.map((p) => [p.id, p.gives] as const));
          const have = new Set(merged.map((m) => m.id));
          for (const p of people) if (!have.has(p.id)) merged.push({ id: p.id, effective: p.effectiveUsd, view: catalogHitView(ctx.catalog.byId.get(p.id)!, ctx.catalog, 0, p.effectiveUsd) });
          for (const m of merged) { const gives = givesOf.get(m.id); if (gives) m.view = { ...m.view, person_gives: gives }; }
          merged.sort((x, y) => (givesOf.has(x.id) ? identifierTier(givesOf.get(x.id)!) : 3) - (givesOf.has(y.id) ? identifierTier(givesOf.get(y.id)!) : 3) || x.effective - y.effective || x.id.localeCompare(y.id));
        }
        const ordered = applyReverseOrder(merged, (x) => x.id);
        const top: Array<Record<string, any>> = ordered.slice(0, limit).map((m, i) => ({ ...m.view, rank: i + 1, ...(SESSION_RESTRICTED_SOURCES[m.id] ? { limit_note: SESSION_RESTRICTED_SOURCES[m.id].message } : {}) }));
        state.ranking = top.map((h) => String(h.id));
        return { ok: true, restrictedTop: found.restrictedTop, hidden: found.hidden, hits: top, ...(skippedForHealth.length ? { skipped_for_health: skippedForHealth.slice(0, 10), skipped_note: "these sources failed on their configuration or inputs in recent calls and are not offered for now" } : {}), note: "ranked by code, cheapest first by EXPECTED COST PER DELIVERED ITEM (measured where earlier calls recorded it); sample in this order. A source below one you have not tried is refused unless you give a reason: `skip` {sourceId: wrong_data | missing_input | too_few_rows | known_failing | other} or `why` (kept in the admin's trace). A third sample of one source is refused" };
      },
    },
    {
      name: "describe_endpoint",
      description: "The full description of one catalog endpoint: inputs (required, limits, enums), how its answer is paged, its fields, a trimmed example and how it is priced. Read it before calling an endpoint.",
      phases: ["planning", "execution"],
      params: { id: { type: "string", description: "Endpoint id exactly as catalog_search returned it" } },
      handler: async (a) => {
        const id = String(a.id ?? "");
        if (ctx.web && isAgentSourceId(id) && webSourceAvailable(id, webAvailableOf(ctx))) { const d = describeAgentSource(id); if (d) return { ok: true, endpoint: d }; }
        const described = await gateway.describeEndpoint({ id });
        if ((described as { ok?: boolean }).ok === true) {
          state.described.add(id);
        }
        return described;
      },
    },
    {
      name: "treg_call",
      description: "Make ONE real call to a catalog endpoint. The full answer is saved (its call id is returned) and you get a shape digest and the first rows only. Code refuses calls that are blocked, sensitive, over the mission's budget or over the provider's daily limit; a refused call costs nothing. Process the saved page with run_code.",
      phases: ["planning", "execution"],
      params: {
        endpoint_id: { type: "string", description: "Endpoint id exactly as catalog_search returned it" },
        params: { type: "object", description: "The endpoint's inputs as an object, e.g. {\"query\": \"...\", \"limit\": 20}. Page with the cursor input the description names." },
        purpose: { type: "string", description: "Only for a personal-data lookup: why the customer needs it", optional: true },
        why: { type: "string", description: "Only when this source is dearer than one the last catalog_search ranked above it: why that cheaper source was unsuitable (kept in the admin's trace)", optional: true },
        skip: { type: "object", description: "Only when a cheaper source that does the same job was not sampled: {\"<source id>\": \"wrong_data\" | \"missing_input\" | \"too_few_rows\" | \"known_failing\" | \"other\"} (recorded for the admin)", optional: true },
      },
      handler: async (a) => {
        const id = String(a.endpoint_id ?? "").trim();
        // a WEB PROVIDER's id is not a catalog endpoint (round 51, live evaluation): the refusal names the tool that calls it, so the planner does not drop that provider
        if (isAgentSourceId(id)) return err(`«${id}» is a web provider source, not a catalog endpoint: call it with ${toolHint(id) ?? "its own tool"} (nothing was called, nothing was charged)`);
        // D-0308 R3: proven company-only intent → a people source is refused before any check, reserve or call
        if (ctx.phase === "planning" && ctx.companyOnlyIntent === true && isPeopleEndpoint(ctx.catalog.byId.get(id))) return { ok: false, refused: "people_not_asked", message: PEOPLE_NOT_ASKED_MESSAGE };
        const refusal = cheapestFirstMessage(state, id, a.why);
        if (refusal) return { ok: false, refused: "choose_cheapest", message: refusal };
        const sick = unhealthyMessage(ctx, id);
        if (sick) return { ok: false, refused: "source_unhealthy", message: sick };
        const sameJob = cheaperSameJobMessage(ctx, id, a.why, a.skip);
        if (sameJob.refusal) return { ok: false, refused: "choose_cheapest", message: sameJob.refusal };
        // the model's own request carries the customer's Cairo days (live finding B), never its day-only operators
        const endpoint = ctx.catalog.byId.get(id);
        let sent = ctx.phase === "execution" ? alignedModelCall(ctx.plan, endpoint, a.params) : a.params;
        if (isObject(sent)) {
          sent = clampOutgoingPageSize(endpoint, sent as Record<string, unknown>);
        }
        // O-FIBER-NOPLAN PR-2 (P0-1): a planning sample of a customer list sends its first items only; the full list is kept for the recipe below (execution is never trimmed)
        let fullList: { param: string; items: unknown[]; total: number } | null = null;
        if (ctx.phase === "planning" && isObject(sent)) {
          const sampled = sampleListParams(endpoint, sent as Record<string, unknown>);
          if (sampled.list) { fullList = sampled.list; sent = sampled.sent; }
        }
        // C5: small planning samples for a child (people) stage using catalog metadata size input = asked per-parent count (default 1)
        const hasPeopleStructure = ctx.understoodPeople !== undefined || ctx.peopleOfCompanies === true;
        const textAsksPeople = ctx.companyOnlyIntent !== true && askedPerParent(ctx, askedTextOf(mission)).some((q) => isPeopleNoun(q.noun ?? ""));
        const isChildPeopleCall =
          ctx.phase === "planning" &&
          Boolean(endpoint?.capability && PEOPLE_OF_COMPANY_CAPABILITIES.has(endpoint.capability) && acceptedLinks(endpoint).length > 0) &&
          (hasPeopleStructure || textAsksPeople);
        if (isChildPeopleCall) {
          const explicitPer = askedPerParent(ctx, askedTextOf(mission)).find((q) => isPeopleNoun(q.noun ?? "") && q.implied !== true)?.value;
          const perParentSample = ctx.understoodPeople?.per_parent ?? explicitPer ?? 1;
          sent = smallChildPlanningSampleParams(endpoint, sent, {
            perParent: perParentSample,
            ...(hasPeopleStructure ? {} : { onlyWhenUnset: true }),
          });
        }
        const shapeIssue = validateInputShape(endpoint, sent);
        if (shapeIssue) return { ok: false, refused: "invalid_params", message: shapeIssue };
        const shapeKey = `${id}|${JSON.stringify(Object.entries((sent ?? {}) as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)))}`;
        if (ctx.phase === "planning" && state.holdRefused?.has(id)) return { ok: false, refused: "hold_above_money", message: "this source was already refused in this planning because its per-call hold is more than the planning money left (nothing was sent again, nothing was charged): sample the next source", next_sources: untriedSources(state, id) };
        if (ctx.phase === "planning" && state.failedShapes?.has(shapeKey)) return { ok: false, refused: "repeat_failed_shape", message: "the source already answered this exact request with an error (nothing was sent again, nothing was charged): change the inputs the error names, or sample the next source" };
        const result = await callTregWithAsync(
          { catalog: ctx.catalog, store, missionId: mission.id },
          (endpoint_id, params) => gateway.tregCall({ endpoint_id, params, purpose: a.purpose, why: [a.why, sameJob.recorded].filter(Boolean).join(" | ") || undefined }),
          a.endpoint_id,
          sent as Record<string, unknown>
        );
        // the full inputs of this call, kept for the plan's execution recipe (the call log keeps short values only)
        if (!result.ok && "refused" in result && result.refused === "count_unproven") state.countUnproven = true;
        if (isObject(sent) && typeof result.call_id === "string") state.callParams.set(result.call_id, { ...(sent as Record<string, unknown>) });
        // O-FIBER-NOPLAN PR-2 (P0-1, P2-4): the full list of a sampled call, kept by the call's id in a mission file (the recipe reads it; the planning snapshot never holds it)
        let listNote: string | undefined;
        if (fullList && result.ok === true && typeof result.call_id === "string") {
          const file = listFileOf(result.call_id);
          await store.putFile(mission.id, file, JSON.stringify(fullList.items), "application/json");
          (state.listTotals ??= new Map()).set(result.call_id, { param: fullList.param, total: fullList.total, endpoint_id: id, file });
          listNote = `list sample: only the first items of «${fullList.param}» were sent (${fullList.total} given); the plan runs ${listPlannedRows(fullList.total, ctx.catalog.byId.get(id))} of them, so its expected_rows is ${listPlannedRows(fullList.total, ctx.catalog.byId.get(id))}`;
        }
        if (result.ok === true && typeof result.rows_in_code === "string") (state.rowsAt ??= new Map()).set(result.call_id, { rows: Number(result.rows_in_page ?? 0) || 0, expr: result.rows_in_code });
        if (ctx.phase === "planning" && "failed" in result && result.failed === true) {
          const st = Number((result as { http_status?: unknown }).http_status);
          if (st >= 400 && st < 500 && st !== 408 && st !== 429) (state.failedShapes ??= new Set()).add(shapeKey);
        }
        // Gate 1 P2-3 (DT-20261216-treg-hold-header): a source refused because its TREG hold does not fit counts as tried (planning money only shrinks, so it would never fit again in this pass)
        if (!("refused" in result) || result.refused === "needs_login" || result.refused === "hold_above_money") state.tried.add(id);
        if (ctx.phase === "planning" && "refused" in result && result.refused === "hold_above_money") (state.holdRefused ??= new Set()).add(id);
        if (ctx.phase === "planning" && result.ok === true && isObject(a.params)) { const list = state.samples.get(id) ?? []; list.push({ rows: Number(result.rows_in_page ?? 0) || 0, key: JSON.stringify(Object.entries(a.params).filter(([k]) => !/^(?:limit|count|page|cursor|page_size|per_page)$/i.test(k)).sort(([x], [y]) => x.localeCompare(y)))}); state.samples.set(id, list); }
        // ONE OVER-BUDGET REFUSAL IS NOT THE END OF THE SEARCH (live, 2026-10-31: the only people call was a source dearer than the planning budget; it was refused once and the planner stopped, dropping the decision makers): the answer
        // names the cheapest sources that can do the step (the people sources of a company when the request asks for people), and says the search goes on
        if (ctx.phase === "planning" && "refused" in result && (result.refused === "over_budget" || result.refused === "stage_reserved" || result.refused === "hold_above_money")) {
          const wantsPeople = ctx.companyOnlyIntent !== true && askedPerParent(ctx, askedTextOf(mission)).some((q) => isPeopleNoun(q.noun ?? ""));
          const allowedSource = (x: string): boolean => policyVerdict(x, ctx.access).allowed && !blockedEndpointReason(x) && isSellable(x, ctx.catalog);
          const next = (wantsPeople ? peopleSourcesForCompanies(ctx.catalog, allowedSource).map((p) => p.id) : untriedSources(state, id, 6)).filter((x) => x !== id && !state.tried.has(x)).slice(0, 3);
          return { ...result, next_sources: next, next_step: "this call costs more than the planning budget that is left, so it was NOT made. One refusal does not end the search: sample the cheapest of next_sources (cheapest first) for this step, and give the step up only after two sources were really tried and gave no rows" };
        }
        // A SAMPLE THAT FAILS IS NOT THE END OF EXPLORATION: a failed call, an empty page or a source that refuses this search says which sources of the ranking are still untried, so the next one is sampled (within the budget)
        const unsuitable = ("failed" in result && result.failed === true) || ("refused" in result && result.refused === "needs_login") || (result.ok === true && result.rows_in_page === 0);
        if (!unsuitable) return { ...result, ...(listNote ? { list_note: listNote } : {}) };
        const msg422 = "failed" in result && (result as { http_status?: unknown }).http_status === 422 ? /\b([a-zA-Z_][a-zA-Z0-9_.]*)\s*:\s*Expected an array,\s*got a string/i.exec(String((result as { message?: unknown }).message ?? "")) : null;
        if (msg422) {
          return { ...result, next_sources: untriedSources(state, id), next_step: `input «${msg422[1]}» expects an array of strings, not a scalar string; wrap the value in [...] and retry this source or sample the next untried source` };
        }
        return { ...result, next_sources: untriedSources(state, id), next_step: "this sample did not give rows; sample the next untried source of the ranking (pass `why` only if you skip one), and stop only when the budget refuses or no suitable source is left" };
      },
    },
    ...(ctx.web ? webTools(ctx) : []),
    {
      name: "collect_pages",
      description: "Page through a catalog endpoint IN CODE, many pages in ONE call: it makes the endpoint's calls one after another (each one passes every check of treg_call: budget, daily limit, recording), follows the cursor the answers return, joins and de-duplicates the rows, and stops at the target, at the end of the source, at a refusal, or after max_pages. The joined raw rows are saved as an output file (output_id) for run_code and save_rows. Use it for missions of hundreds of rows instead of calling treg_call page by page.",
      phases: ["execution"],
      params: {
        endpoint_id: { type: "string", description: "Endpoint id exactly as catalog_search returned it" },
        params: { type: "object", description: "The inputs of the FIRST page (the cursor input is added by code for the next pages)" },
        target_rows: { type: "number", description: "Stop when this many unique rows are collected (at most the approved volume of the stage)" },
        cursor_param: { type: "string", description: "The name of the endpoint's cursor input; default: its own paging input", optional: true },
        max_pages: { type: "number", description: `At most this many pages (default and maximum ${AGENT_COLLECT_MAX_PAGES})`, optional: true },
        why: { type: "string", description: "Only when this source is dearer than one ranked above it: why", optional: true },
      },
      handler: async (a) => {
        const id = String(a.endpoint_id ?? "").trim();
        const endpoint = ctx.catalog.byId.get(id);
        if (!endpoint) return err("this endpoint is not in the catalog; use an id exactly as catalog_search returned it");
        const refusal = cheapestFirstMessage(state, id, a.why);
        if (refusal) return { ok: false, refused: "choose_cheapest", message: refusal };
        const cursorParam = String((a.cursor_param && !isOrdinaryPagingInput(endpoint,String(a.cursor_param)) ? a.cursor_param : "") || (endpoint.pagination ?? []).find((p) => !/^(limit|count|page_size|per_page|size|num|max_results|n)$/i.test(p) && !isOrdinaryPagingInput(endpoint,p)) || "");
        if (!cursorParam) return err("this endpoint has no cursor input; call treg_call once, or give cursor_param");
        const target = Math.max(1, Math.min(5000, Math.floor(Number(a.target_rows) || 0)));
        if (!Number.isFinite(target) || !(Number(a.target_rows) > 0)) return err("target_rows is required (a whole number of rows)");
        const maxPages = Math.max(1, Math.min(AGENT_COLLECT_MAX_PAGES, Math.floor(Number(a.max_pages) || AGENT_COLLECT_MAX_PAGES)));
        const first = isObject(a.params) ? clampOutgoingPageSize(endpoint, { ...a.params }) : {};
        // RESUME, NOT RESTART: a call with the same endpoint and the same inputs continues from where the last one stopped (its cursor) and skips the rows it already returned. Starting from the first page again re-bought the same
        // pages (the live run of 2026-10-28 paid for 60 pages to get 25 of new rows) and made the live count look frozen.
        const streamKey = collectStreamKey(id, first, cursorParam);
        const items = await getItems();
        const st = items.streamState(COLLECT_STAGE, streamKey);
        const prior: CollectStream | null = st ? { cursor: st.cursor, ended: st.ended, pages: st.pages, seen: [...st.seen] } : null;
        if (prior?.ended) return { ok: false, exhausted: true, error: `this source has no more pages for these inputs: it ended after ${prior.pages} pages, and the ${prior.seen.length} unique rows it gave were returned by earlier calls. Change the inputs (another search wording, another source) or finish with what is saved.` };
        const merged: unknown[] = [];
        const seen = new Set<string>(prior?.seen ?? collectSeen.get(streamKey) ?? []);
        const pagesBefore = prior?.pages ?? 0;
        const callIds: string[] = [];
        let cursor: string | null = prior?.cursor ?? null;
        let usedCursor: string | null = cursor;
        let nextCursor: string | null = cursor;
        let stopped = "max_pages";
        let pages = 0;
        let barren = 0;
        let lastFirstRows: unknown[] = [];
        while (pages < maxPages) {
          usedCursor = cursor;
          const result = await gateway.tregCall({ endpoint_id: id, params: cursor ? { ...first, [cursorParam]: cursor } : first, why: a.why });
          if (!result.ok) { stopped = "refused" in result ? `refused:${result.refused}` : "failed"; break; }
          state.tried.add(id);
          pages += 1;
          callIds.push(result.call_id);
          const raw = await store.getFile(mission.id, RAW_PATH(result.call_id));
          let list: unknown[] = [];
          try { const v = valueAt(raw ? JSON.parse(raw) : null, (result.shape as { list_path?: string | null } | null)?.list_path); const sh = result.shape as { list_path?: string | null; rows_in_page?: number } | null; list = Array.isArray(v) ? v : endpoint.record_path && sh?.list_path === endpoint.record_path && Number(sh?.rows_in_page) > 0 && isObject(v) ? [v] : []; } catch { list = []; }
          if (pages === 1) lastFirstRows = list.slice(0, 3).map((r) => digestValue(r));
          let added = 0;
          for (const row of list) { const k = rowKeyOf(row); if (seen.has(k)) continue; seen.add(k); merged.push(row); added += 1; }
          nextCursor = result.next_cursor;
          // the counts are CUMULATIVE over every call of this source (pages read, unique rows found): they only grow; a different source starts again from page 1, and the panel adds the earlier peak when the numbers fall
          await store.addEvent(mission.id, { kind: "progress", message_ar: "يجمع الوكيل الصفحات من المصدر صفحة بعد صفحة", counts: { pages: pagesBefore + pages, rows: seen.size, planned: target } });
          if (merged.length >= target) { stopped = "target_reached"; break; }
          cursor = result.next_cursor;
          if (!cursor || list.length === 0 || result.has_more === false) { stopped = "source_ended"; break; }
          barren = added === 0 ? barren + 1 : 0;
          if (barren >= 2) { stopped = "no_new_rows"; break; }
        }
        // what the next call resumes from: after the last page processed, or (rows beyond the target are cut from the output) from the last page again, so no row is skipped
        const cut = merged.length > Math.max(target, 1);
        if (pages > 0) {
          const keptKeys = cut ? new Set([...(prior?.seen ?? []), ...merged.slice(0, Math.max(target, 1)).map(rowKeyOf)]) : seen;
          collectSeen.set(streamKey, keptKeys);
          // the position goes into the log as ONE create-only record (never an overwritten object): the cursor after the last page processed, the pages, the rows' keys new to this stream, and whether the source ended
          const priorSeen = new Set(prior?.seen ?? []);
          const newKeys = [...keptKeys].filter((k) => !priorSeen.has(k));
          try { await items.exclusive(() => items.commit([{ t: "page", stage: COLLECT_STAGE, stream: streamKey, call_id: callIds[callIds.length - 1] ?? null, cursor_in: usedCursor, cursor_next: cut ? usedCursor : nextCursor, has_more: null, ended: stopped === "source_ended" && !cut, rows_in_page: merged.length, pages: pages - (cut ? 1 : 0), keys: newKeys }])); } catch { /* resuming is an economy, never a requirement */ }
        }
        state.moreAvailable.set(streamKey, stopped === "max_pages" || stopped === "target_reached" || (cut && stopped === "source_ended"));
        if (merged.length === 0) return { ok: false, error: `no rows were collected (${stopped})`, pages, call_ids: callIds.slice(0, 5) };
        const output = merged.slice(0, Math.max(target, 1));
        state.outSeq += 1;
        const outputId = outId(state.outSeq);
        await store.putFile(mission.id, `out/${outputId}.json`, JSON.stringify(output), "application/json");
        return { ok: true, output_id: outputId, pages, unique_rows: merged.length, saved_rows: output.length, pages_in_all: pagesBefore + pages, unique_in_all: seen.size, ...(prior ? { resumed_from_page: pagesBefore + 1 } : {}), stopped_because: stopped, call_ids: callIds.slice(0, 3).concat(callIds.length > 3 ? [`… ${callIds.length} pages in all`] : []), first_rows: lastFirstRows, note: "output_id holds the joined RAW rows: map them to final rows with run_code (files: [output_id]) and save_rows" };
      },
    },
    {
      name: "run_code",
      description: "Run JavaScript in an isolated sandbox on files of THIS mission (saved pages call_0001..., earlier outputs out_0001...). No network, no environment, no secrets, a time limit and a memory limit. Your code is the body of a function: the files arrive as the object `inputs` (inputs.call_0001 is the parsed page) and you `return` a JSON-serialisable value (rows, counts, ids). The returned value is saved as a new output file (id returned) that you can pass to later run_code calls or to save_rows.",
      phases: ["planning", "execution"],
      params: {
        code: { type: "string", description: "Function body. Read the rows where the call's answer says (`rows_in_code`; an answer saved as { rows }: inputs.call_0001.rows). Example: const rows = inputs.call_0001.items; return rows.map(r => ({id: String(r.id), text: r.text}));" },
        files: { type: "string[]", description: "Ids of the files to load into `inputs`, e.g. [\"call_0001\"]" },
      },
      handler: async (a) => {
        const code = String(a.code ?? "");
        if (!code.trim()) return err("code is empty");
        const files = Array.isArray(a.files) ? a.files.map(String) : [];
        if (files.length > 60) return err("at most 60 files per run");
        const loaded = await loadFileIds(files);
        if (!loaded.ok) return err(loaded.error);
        const result = await runSandbox(code, loaded.inputs);
        if (!result.ok) return err(result.error, { logs: result.logs.slice(0, 20) });
        if (result.resultJson === null) return { ok: true, output_id: null, note: "the code returned nothing (return a value)", logs: result.logs.slice(0, 20) };
        state.outSeq += 1;
        const id = outId(state.outSeq);
        await store.putFile(mission.id, `out/${id}.json`, result.resultJson, "application/json");
        // the code that made this output, kept for the plan's execution recipe (create-only: a new path, never overwritten)
        state.codeRuns.set(id, { code, files });
        try { await store.putNew(mission.id, codeRunPath(id), JSON.stringify({ code, files }), "application/json"); } catch { /* the copy in memory serves this run */ }
        const value = JSON.parse(result.resultJson) as unknown;
        const inline = result.resultJson.length <= SANDBOX_INLINE_RESULT_CHARS;
        const emptyOverRows = Array.isArray(value) && value.length === 0 ? emptyMappingWarning(files, loaded.inputs, state.rowsAt) : null;
        return { ok: true, output_id: id, size_chars: result.resultJson.length, ...(inline ? { result: value } : { preview: previewOf(value), note: "the result is large: only a preview is shown; the whole output is saved under output_id" }), ...(emptyOverRows ? { warning: emptyOverRows } : {}), logs: result.logs.slice(0, 20) };
      },
    },
    {
      name: "report_progress",
      description: "Tell the customer's live panel what you are doing: ONE short line in Arabic (Arabic-Indic digits, no provider names, no endpoint ids, no dollar amounts) and optional counts. Call it at every real step.",
      phases: ["planning", "execution"],
      params: {
        message_ar: { type: "string", description: "One Arabic line" },
        counts: { type: "object", description: "Optional numbers, e.g. {\"pages\": 3, \"rows\": 120}", optional: true },
      },
      handler: async (a) => {
        const checked = checkCustomerText(a.message_ar, { maxChars: 240 });
        if (checked.issues.length) return err(`rephrase the line: ${checked.issues.join("; ")}`);
        const counts: Record<string, number> = {};
        if (isObject(a.counts)) for (const [k, v] of Object.entries(a.counts).slice(0, 10)) if (typeof v === "number" && Number.isFinite(v)) counts[k.slice(0, 40)] = v;
        await store.addEvent(mission.id, { kind: "progress", message_ar: checked.text, counts });
        return { ok: true };
      },
    },
    {
      name: "ask_question",
      description: "When something ESSENTIAL to the mission is missing and cannot be found in the catalog or the data, ask the customer ONE question in Arabic and stop. Use it at most once, and only in the planning phase.",
      phases: ["planning"],
      params: {
        question_ar: { type: "string", description: "One Arabic question" },
        options_ar: { type: "string[]", description: "2 to 4 READY ANSWERS the customer taps (short Arabic phrases, each one a complete answer, e.g. «لاعب كرة القدم»). Required: a question without options is refused.", optional: true },
      },
      handler: async (a) => {
        if (state.question !== null) return err("you already asked your one question");
        // DT-20261119-03 R2: the planner already understood this request (or ran and could not be read): asking is a permission its own answer grants (a missing place, a missing kind of items), and it granted none. No excuse (privacy, format, dates, «how to continue») is a reason; the word-pattern guard below can never list them all
        if (ctx.understoodPeople !== undefined || ctx.plannerRan === true) return err("the planner already understood this request completely, so the customer is not asked anything: decide, write every choice or default in assumptions_ar, put any date, format or contact detail in a column of the plan, and end with propose_plan (or finish when no source can serve it)");
        const checked = checkCustomerText(a.question_ar, { maxChars: 300 });
        if (checked.issues.length) return err(`rephrase the question: ${checked.issues.join("; ")}`);
        const options: string[] = [];
        for (const o of Array.isArray(a.options_ar) ? a.options_ar : []) {
          const c = checkCustomerText(o, { maxChars: 60 });
          if (c.issues.length) return err(`options_ar: ${c.issues.join("; ")}`);
          if (!options.includes(c.text)) options.push(c.text);
        }
        if (options.length < 2 || options.length > 4) return err("ask the question with 2 to 4 ready answers in options_ar (the customer taps one); if the request has one clearly dominant meaning, do not ask: decide, and state the assumption in assumptions_ar of the plan");
        // VERIFICATION DECIDES A CELL, NEVER A PERSON (live, 2026-10-31, A1): when the request already asks for the people, a question about whether to deliver them when their contacts are limited, unverified or missing is not asked
        const peopleIds = ctx.understoodPeople ? peopleSourcesForCompanies(ctx.catalog, (x) => policyVerdict(x, ctx.access).allowed && !blockedEndpointReason(x) && isSellable(x, ctx.catalog)).map((x) => x.id) : [];
        const contactIssue = contactVerificationQuestionIssue(mission.request_text, checked.text, options, ctx.understoodPeople ? { gaveRows: peopleIds.some((id) => (state.samples.get(id) ?? []).some((x) => x.rows > 0)), answeredEmpty: peopleIds.some((id) => (state.samples.get(id) ?? []).length > 0), sourceIds: peopleIds } : undefined);
        if (contactIssue) return err(contactIssue);
        state.question = checked.text;
        state.terminal = true;
        await store.updateMission(mission.id, { plan_public: { question_options: options } as any });
        await store.addEvent(mission.id, { kind: "question", message_ar: checked.text });
        return { ok: true, note: "the question was shown to the customer; stop now" };
      },
    },
    {
      name: "propose_plan",
      description: "Propose the plan: 1 to 4 stages (a stage runs once per row of its parent stage), the rows each is expected to give, the columns of each stage's rows (Arabic titles, readable ones only: names, texts, links, numbers, dates; an id is NOT a column of the file, but your run_code mapping MUST give every row an `id` field: the source's own id of that item, or its link; every column you list must be a field your mapping gives, and code checks it on the measured page), 1 to 3 sample rows you really saw, and the ids of the saved calls that measured each stage (measured_by; or [] with no sample_rows ONLY when a people-of-companies stage is priced by an estimate after empty people samples). You never state a price: the site computes it from the measured charges. Rejected plans come back with the exact issues to fix — apply that correction once without repeating the rejected proposal.",
      phases: ["planning"],
      params: {
        summary_ar: { type: "string", description: "ONE Arabic sentence: what the customer will get (the customer card shows only this sentence)" },
        assumptions_ar: { type: "string[]", description: "Up to 6 short Arabic lines: every choice you made where the request left it open (which meaning of a name, newest first, how many replies...), e.g. «محمد صلاح لاعب كرة القدم، الأحدث أولًا». A language, a period, a place or «replies left out» written here is a PROMISE: write it only when the stage has that filter (code refuses it otherwise). The customer reads them on the plan card and may change them before approving.", optional: true },
        assumption_kinds: { type: "string[]", description: "Optional tags for assumptions_ar: e.g. parent_fallback_exclusion", optional: true },
        contacts_note_ar: { type: "string", description: "Only when the customer asked for work e-mails or phones for COMPANIES (no people stage in the plan): ONE Arabic sentence saying honestly why. When the plan has a people stage, the e-mail and phone finder steps are added to it by code: never write that they may not be filled", optional: true },
        unserved_steps: { type: "array", description: "Only when the customer asked for a step PER PARENT item («ومن كل شركة اتنين من المديرين», «مع كل بوست ١٠ تعليقات») that NO stage of your plan carries out because no source could give it (and neither saved people rows nor an estimate apply): [{reason_ar}] (one entry per missing step, in the request's order; reason_ar is ONE Arabic sentence, no number, saying honestly why). The customer card shows that step as NOT included, with your reason, BEFORE they approve; a step must never be dropped silently, and a plan that drops one without this is refused. When a stage carries the step (including an estimated people stage), do not pass this.", optional: true },
        stages: { type: "array", description: "[{key, title_ar, endpoint_id, expected_rows, target_reason_ar?, parent_key|null, per_parent_rows (if parent), deliver (true for every stage whose rows the customer receives: at least one; false only for a helper stage whose rows are not in the file), columns:[{key, title_ar (only for a key the code does not know)}], sample_rows (omit when the stage cites yield_from or uses an estimate), measured_by:[call ids, or [] for an estimated people stage], how_ar?, relevance?:{subject_ar, terms:[...], context_terms?:[...], exclude_terms?:[...], competing_meanings?:[{meaning_ar, extensions?:[words that follow the name in that meaning], titles?:[a title right next to the name], markers?:[words of that meaning]}], text_columns:[column keys], min_own_words?}, yield_from?: out id, filters?:[{kind:\"exclude_replies\"|\"exclude_reposts\"|\"language\"|\"period\"|\"account\"|\"place\", lang?:\"ar\"|\"en\", days?, from?, to?, values?:[...], calls?:[for an account filter: the saved call that read each value, in the same order]}]}]. A stage whose rows were FOUND BY A TEXT SEARCH (a person, entity or topic) REQUIRES relevance and yield_from. expected_rows of the stage that counts what the customer asked for is the customer's number (code reads it from their words and sets it); give a LOWER one only with target_reason_ar (one Arabic sentence, no number) when the sources really cannot give that many. filters: everything the card promises about the items (replies left out, a language, a period, an account, a place) must be a filter: code checks every item with it; a sentence that promises one of these without its filter is refused." },
      },
      handler: async (a) => {
        const stagesIn: any[] = Array.isArray(a.stages) ? a.stages : [];
        if (stagesIn.some((st) => isObject(st) && (st.parent_key === null || st.parent_key === undefined || st.parent_key === ""))) {
          state.lastRootStages = stagesIn.filter(isObject);
        }
        // PR B (round 18): ONE PATH FOR SOCIAL. A plan whose stages read a social platform is made by the plan compiler (agent/src/compiled.ts), never by the model: a social plan proposed here is not accepted and the request ends honestly (nothing held, nothing charged).
        if (!modelPlanningForTests() && stagesIn.some((st) => isSocialPlatform(String(ctx.catalog.byId.get(String(st?.endpoint_id ?? ""))?.capability ?? "").split(".")[0]))) {
          state.finish = { outcome: "cannot_serve", summary_ar: "", kind: "unsupported" };
          state.finishOrigin = "code_forced_cap";
          state.terminal = true;
          return { ok: true, note: "social requests are planned by code, not by you; the request was ended for the customer; stop now" };
        }

        const calls = await store.listCalls(mission.id);
        const evidenceDigest = calls
          .filter((c) => c.status === "ok" || c.status === "empty")
          .map((c) => `${c.id.startsWith(`${mission.id}:`) ? c.id.slice(mission.id.length + 1) : c.id}:${c.endpoint_id}:${Number(c.rows_returned) || 0}`)
          .sort()
          .join("|");

        const build = await coord.makeBuildContext(calls, stagesIn);
        const rejectOrRecover = async (message: string, issues: ReadonlyArray<string>, hasSavedPeople = false) => {
          const r = rejectPlan(state, message, issues, evidenceDigest, hasSavedPeople);
          if (!state.terminal) return r;
          ctx.log?.(
            `oldpath_recover_trigger count=${state.planRejections?.count ?? 0} last=${state.planRejections?.last ?? ""} categories=${(state.planRejections?.lastCategories ?? []).join(",")}`,
          );
          const recovered = await applyRecoveryResult(await coord.recoverFromSaved(calls, {
            stagesIn,
            summaryHint: typeof a.summary_ar === "string" ? a.summary_ar : undefined,
            assumptionsHint: a.assumptions_ar,
            inspection: build.inspection,
            log: ctx.log,
            bestEffort: true,
          }));
          return recovered ?? r;
        };

        // Pre-price companies-only / conflict guard: when customer explicitly chose companies only, strip people;
        // when planner decided no people yet model proposed a people stage (signal conflict), ask the customer before pricing or stripping.
        const stageHasPeople = (st: unknown): boolean => {
          if (!isObject(st)) return false;
          const cap = ctx.catalog.byId.get(String(st.endpoint_id ?? ""))?.capability ?? "";
          if (PEOPLE_OF_COMPANY_CAPABILITIES.has(cap)) return true;
          return st.parent_key !== null && st.parent_key !== undefined && st.parent_key !== "";
        };
        if (ctx.forceCompaniesOnly && stagesIn.some(stageHasPeople)) {
          const recovered = await applyRecoveryResult(
            await coord.recoverFromSaved(calls, {
              stagesIn: stagesIn.filter((st) => !stageHasPeople(st)),
              summaryHint: typeof a.summary_ar === "string" ? a.summary_ar : undefined,
              assumptionsHint: a.assumptions_ar,
              inspection: build.inspection,
              log: ctx.log,
            }),
          );
          return recovered ?? err("the customer chose companies only; propose a companies-only plan with no people stage");
        }
        if (
          planningDecidedNoPeople(ctx) &&
          !hasExplicitPeopleAsk(askedTextOf(mission)) &&
          state.planRejections?.last !== "data" &&
          bestCandidateIsCompaniesSearch(build.inspection, ctx.catalog) &&
          stagesIn.some(stageHasPeople)
        ) {
          const asked = await recordQuestionOnce({
            store,
            missionId: mission.id,
            question_ar: CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR,
            options_ar: [...PLAIN_PEOPLE_FALLBACK_OPTIONS_AR],
            log: ctx.log,
          });
          const noCustomerAnswer = !mission.answer_text || String(mission.answer_text).trim() === "";
          if (asked || noCustomerAnswer) {
            if (!asked) {
              // Worker interrupted after peopleRecoveryAsked marker persisted before options/needs_input committed: re-publish idempotently without incrementing questionsAsked.
              await store.updateMission(mission.id, { plan_public: { question_options: [...PLAIN_PEOPLE_FALLBACK_OPTIONS_AR] } as any });
              if ((await store.getMission(mission.id))?.question_ar !== CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR) {
                await store.addEvent(mission.id, { kind: "question", message_ar: CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR });
              }
            }
            state.finish = null;
            delete state.finishOrigin;
            state.question = CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR;
            state.terminal = true;
            return { ok: true, note: "the question was shown to the customer; stop now" };
          }
        }

        // UNIFIED CAPABILITY DISCOVERY: every stage reads one of the capabilities code validated for this request (inputs, outputs, availability, policy, price); the model recommends, code decides
        if (ctx.capabilities) {
          const capIssues = planStageIssues(stagesIn.map((st) => ({ key: String(st?.key ?? ""), endpoint_id: String(st?.endpoint_id ?? ""), parent_key: st?.parent_key ?? null })), ctx.capabilities, ctx.catalog);
          if (capIssues.length > 0) return rejectOrRecover("the plan was not accepted; fix these and propose again", capIssues, build.inspection.peopleCandidates.length > 0);
          // DT-20261205-mixed-items: a request with several items is never planned partially in silence: every item a validated source can serve has a stage, or the proposal is sent back (twice at most); then the request ends honestly, nothing held
          if (carriesSeveralItems(ctx.plannerUnderstanding as UnderstoodItemsInput | null | undefined)) {
            // AMEND-1 (P0-2): every item stage (under an added parent too), one plan stage each, delivered and planning the item's own count
            const left = unplannedItemStages(stagesIn.map((st) => ({ key: String(st?.key ?? ""), endpoint_id: String(st?.endpoint_id ?? ""), parent_key: st?.parent_key ?? null, expected_rows: Number(st?.expected_rows), deliver: st?.deliver !== false })), ctx.capabilities);
            if (left.length > 0) {
              state.itemSendBacks = (state.itemSendBacks ?? 0) + 1;
              if (state.itemSendBacks > ITEM_SEND_BACKS_MAX) {
                state.finish = { outcome: "cannot_serve", summary_ar: "", kind: "unsupported" };
                state.finishOrigin = "code_forced_cap";
                state.terminal = true;
                return { ok: true, note: "the plan left out a part of the request that the sources can serve, twice; the request was ended for the customer (nothing held, nothing charged); stop now" };
              }
              return err("the plan was not accepted yet; fix this and propose again", { issues: left.map((u) => u.why === "count"
                ? `the request asks for ${u.stage.stage.volume} rows of ${u.stage.stage.operation} (stage ${u.stage.stage.key}), but your stage for it plans ${u.planned}: plan exactly ${u.stage.stage.volume} (expected_rows). A plan for part of the request is never proposed.`
                : `the request also asks for ${u.stage.stage.operation} and VALIDATED CAPABILITIES has sources for it (stage ${u.stage.stage.key}${u.stage.stage.parentKey ? `, under stage ${u.stage.stage.parentKey}` : ""}), but no delivered stage of your plan reads one: sample one of them and add its own stage (deliver true${u.stage.stage.parentKey ? `, under its parent stage` : ", parent_key null"}). A plan for part of the request is never proposed.`) });
            }
          }
        }
        const evidence = await coord.loadEvidenceMap(stagesIn);
        // D-0468 r4b: only the model's own proposal may plan fewer companies than the proof (with a source-shortage reason)
        const lookup = { ...build.makeLookup(evidence), companyShortAllowed: true as const };
        const hasAnswer = Boolean(mission.answer_text && String(mission.answer_text).trim() !== "");
        const proposalHasChild = stagesIn.some(
          (st) => isObject(st) && st.parent_key !== null && st.parent_key !== undefined && st.parent_key !== "",
        );
        // DT-20261205-mixed-items: «the request settled for the companies only» is never said of a request that carries another item (understoodItems.ts): it would contradict the card's own stages, or hide an item the plan left out
        const companiesOnlyProposal =
          !proposalHasChild &&
          stagesIn.length > 0 &&
          settledForCompaniesOnly({ force: Boolean(ctx.forceCompaniesOnly), hasAnswer, isRecoveryRetry: Boolean(ctx.isRecoveryRetry), understoodPeople: ctx.understoodPeople, understanding: ctx.plannerUnderstanding as UnderstoodItemsInput | null | undefined });
        const unservedSteps =
          a.unserved_steps !== undefined
            ? a.unserved_steps
            : companiesOnlyProposal
              ? [{ reason_ar: "اكتفى الطلب بالشركات فقط بناءً على توضيحك." }]
              : undefined;
        const assumptionsIn: string[] = Array.isArray(a.assumptions_ar) ? a.assumptions_ar : [];
        const kindsIn: string[] = Array.isArray(a.assumption_kinds) ? a.assumption_kinds : [];
        coord.excludedParentAssumptions.clear();
        assumptionsIn.forEach((line, idx) => {
          if (kindsIn[idx] === "parent_fallback_exclusion") {
            const str = String(line);
            coord.excludedParentAssumptions.add(str);
            coord.excludedParentAssumptions.add(checkCustomerText(str, { maxChars: 160 }).text);
          }
        });
        // O-FIBER-NOPLAN PR-2 (P0-1): a stage measured by a sampled customer list is planned at the WHOLE list (at most the delivered-rows cap), never at the sample or the model's own number
        for (const st of stagesIn) {
          if (!isObject(st) || !Array.isArray(st.measured_by)) continue;
          const lt = st.measured_by.map((cid: unknown) => state.listTotals?.get(String(cid))).find((x: ListTotal | undefined) => x !== undefined && x.endpoint_id === st.endpoint_id);
          if (!lt) continue;
          st.expected_rows = listPlannedRows(lt.total, ctx.catalog.byId.get(lt.endpoint_id));
          // a capped list keeps a reason, or plan.ts scales the stage back up to the number in the request
          if (Number(st.expected_rows) < lt.total) st.target_reason_ar = LIST_CAP_REASON_AR;
          else delete st.target_reason_ar;
        }
        const checked = validateAndPricePlan({ summary_ar: a.summary_ar, stages: stagesIn, ...(a.contacts_note_ar !== undefined ? { contacts_note_ar: a.contacts_note_ar } : {}), ...(unservedSteps !== undefined ? { unserved_steps: unservedSteps } : {}), ...(a.assumptions_ar !== undefined ? { assumptions_ar: a.assumptions_ar } : {}) }, lookup);
        if (!checked.ok && checked.countUnconfirmed) {
          state.countUnproven = true;
          // Gate 2 r2 P0-3: a count_unconfirmed refusal drops the size fallback an earlier proposal of this run kept (it is never restored after the count refusal)
          state.sizeFallbackPlan = undefined;
        }
        // D-0468 fix 1 (P0-3): a proposal below the proof with no reason ends the planning with the count question (no card, nothing held; no earlier proposal stands)
        if (!checked.ok && checked.countShortUnreasoned) {
          state.countStopped = true;
          state.proposedPlan = null;
          state.terminal = true;
          return err("the plan was not accepted: fewer companies than the confirmed count with no reason; the customer is asked the count; stop now", { issues: checked.issues });
        }
        const candidate = checked.ok ? checked.plan : checked.overCapPlan;
        if (!candidate) {
          return rejectOrRecover("the plan was not accepted; fix these and propose again", checked.ok ? [] : checked.issues, build.inspection.peopleCandidates.length > 0);
        }
        // THE LINES THE MODEL WROTE are tagged on the plan (the card audit drops only these on an outage; code's own assumption lines, such as the ones a recovery writes, stay)
        const modelLines = assumptionsIn.map((l) => checkCustomerText(String(l), { maxChars: 160 }).text).filter((l) => (candidate.assumptions_ar ?? []).includes(l));
        if (modelLines.length > 0) candidate.model_assumptions_ar = modelLines;
        const finalized = await build.finalizeAcceptedPlan(candidate, evidence, { enforceSize: true });
        if (!finalized.ok) {
          if (finalized.advice) {
            state.peopleSendBacks += 1;
            return err("the plan was not accepted yet; fix this and propose again", { issues: finalized.advice.slice(0, 6) });
          }
          if (finalized.sizeOnly) return err("the plan was not accepted yet; fix this and propose again", { issues: finalized.issues ?? [] });
          return rejectOrRecover("the plan was not accepted; fix these and propose again", finalized.issues ?? [], build.inspection.peopleCandidates.length > 0);
        }
        return { ok: true, note: finalized.note };
      },
    },
    {
      name: "save_rows",
      description: "Save FINAL rows of one stage of the approved plan. Each row needs a stable `id` and, for a stage with a parent, the `parent_id` of a row of the parent stage that is ALREADY saved (save parents first). Give rows from a run_code output (from_output) or inline (at most 200). Duplicates (same id) are ignored; rows beyond the stage's approved volume are refused.",
      phases: ["execution"],
      params: {
        stage_key: { type: "string", description: "The key of the stage in the approved plan" },
        from_output: { type: "string", description: "An output id from run_code holding an array of rows", optional: true },
        rows: { type: "array", description: "Rows inline (small sets only)", optional: true },
      },
      handler: async (a) => {
        const plan = ctx.plan;
        if (!plan) return err("there is no approved plan");
        const stage = plan.stages.find((s) => s.key === String(a.stage_key ?? ""));
        if (!stage) return err(`unknown stage; the stages are: ${plan.stages.map((s) => s.key).join(", ")}`);
        let incoming: unknown[];
        if (a.from_output) {
          const id = String(a.from_output);
          if (!/^out_\d{4,6}$/.test(id)) return err("from_output must be an output id returned by run_code");
          const text = await store.getFile(mission.id, `out/${id}.json`);
          if (text === null) return err(`«${id}» does not exist in this mission`);
          const parsed = JSON.parse(text) as unknown;
          if (!Array.isArray(parsed)) return err("the output is not an array of rows");
          incoming = parsed;
        } else if (Array.isArray(a.rows)) {
          if (a.rows.length > AGENT_INLINE_ROWS_MAX) return err(`at most ${AGENT_INLINE_ROWS_MAX} rows inline; put larger sets in a run_code output and use from_output`);
          incoming = a.rows;
        } else return err("give from_output or rows");

        return checkAndSaveRows(stage, incoming);
      },
    },
    {
      name: "finish",
      description: "End the mission. outcome \"delivered\": everything you could save is saved (execution phase). outcome \"cannot_serve\": the sources cannot serve this honestly. summary_ar is what the customer reads: Arabic, Arabic-Indic digits, honest about what was and was not delivered, no provider names or technical ids.",
      phases: ["planning", "execution"],
      params: {
        outcome: { type: "string", description: "\"delivered\" or \"cannot_serve\"" },
        summary_ar: { type: "string", description: "The Arabic summary" },
        kind: { type: "string", description: "Only for cannot_serve: \"unsupported\" (our sources cannot serve this request with the precision asked) or \"empty\" (a real sample call returned nothing for it). Code checks the claim against the calls that were made and writes the sentence the customer reads; do not claim \"empty\" when any call returned rows.", optional: true },
      },
      handler: async (a) => {
        const outcome = String(a.outcome ?? "");
        if (outcome !== "delivered" && outcome !== "cannot_serve") return err("outcome must be \"delivered\" or \"cannot_serve\"");
        if (ctx.phase === "planning" && outcome !== "cannot_serve") return err("while planning, finish only to say the mission cannot be served; otherwise call propose_plan");
        const checked = checkCustomerText(a.summary_ar, { maxChars: 800 });
        if (checked.issues.length) return err(`rephrase the summary: ${checked.issues.join("; ")}`);
        // PLANNING DOES NOT END BEFORE A CARD BECAUSE A SOURCE IS DEAR OR ITS SAMPLE IS POOR (owner decision 2026-10-29): a platform that is costly to reach, or whose sample has few matching items, still gets a plan; the price is computed from the measured
        // cost per MATCHING item and the card tells the customer. With real rows in hand the first attempts to give up are sent back (a limit, so the model is never stuck).
        if (ctx.phase === "planning" && outcome === "cannot_serve" && state.giveUpRefusals < GIVE_UP_REFUSALS_MAX) {
          const withRows = (await store.listCalls(mission.id)).filter((c) => (c.phase ?? "planning") === "planning" && c.status === "ok" && Number(c.rows_returned ?? 0) > 0);
          if (withRows.length > 0) {
            state.giveUpRefusals += 1;
            return err("do not end without a plan: you hold real rows from the sources. A dear source, a low share of matching items, few comments per post or an item that is out of the topic is never a reason to refuse: code prices the plan from the measured cost per MATCHING item (a low yield only raises the price) and the card tells the customer the price and the rule; the customer decides. Build the plan from what you sampled: relevance to keep only matching parents, per_parent_rows and expected_rows as the samples show, and target_reason_ar (one sentence, no number) when the sources give fewer than the customer asked. End with cannot_serve only when NO source of the catalog does this job, or every sampled item fails what the stage needs");
          }
          const unavailableParts = ctx.disclosedUnavailable ?? [];
          if (!state.unavailableRefused && (ctx.plannerUnderstanding?.steps?.length ?? 0) >= 1 && unavailableParts.length > 0) {
            state.giveUpRefusals += 1;
            state.unavailableRefused = true;
            const listed = unavailableParts.map((p) => `«${p.what_ar}»`).join(", ");
            return err(`do not end with cannot_serve because of the unavailable parts (${listed}): those parts are already told to the customer on the card as not added, so plan and propose the remaining servable steps`);
          }
        }
        // NO GIVE-UP BEFORE THE CATALOG WAS REALLY ASKED: no sample gave a row, and fewer than three sources of the request's job were reached (a refused or unavailable call reaches nothing): the untried sources are named, a named channel's own listing first
        if (ctx.phase === "planning" && outcome === "cannot_serve" && state.giveUpNoRowsRefusals < GIVE_UP_NO_ROWS_REFUSALS_MAX) {
          const found = untriedBeforeGiveUp({ understanding: ctx.plannerUnderstanding ?? null, catalog: ctx.catalog, access: ctx.access, stats: ctx.stats ?? new Map(), now: ctx.now ?? Date.now(), calls: await store.listCalls(mission.id) });
          if (found.applies) { state.giveUpNoRowsRefusals += 1; return err(giveUpRefusalText(found)); }
        }
        // rows that were waiting for a review (the budget or a failed call delayed them) are asked once more before the mission ends: a good row is never lost only because it was late
        if (outcome === "delivered" && ctx.plan && ctx.review) {
          const items = await getItems();
          for (const st of ctx.plan.stages) {
            if (!st.relevance) continue;
            await drainPending({ items, plan: ctx.plan, reviewer: ctx.review, addEvent: (e) => store.addEvent(mission.id, e), ...(ctx.exclusion ? { exclusion: ctx.exclusion } : {}), ...(ctx.priorDelivered ? { priorDelivered: ctx.priorDelivered } : {}) }, st);
            await mirrorLegacyFiles(items, store, ctx.plan, [st.key]);
          }
        }
        // A NAMED SOURCE WITH NOTHING: the customer named several channels, pages or accounts, the stage is still short, and no saved item comes from one of them: that source has not been searched (the live YouTube mission searched one of three named channels and finished).
        // Refused a limited number of times (the same counter as below), so the model is never stuck.
        if (outcome === "delivered" && ctx.plan && state.finishRefusals < FINISH_REFUSALS_MAX) {
          const items = await getItems();
          const unmet: string[] = [];
          for (const st of ctx.plan.stages) {
            const named = (st.filters ?? []).find((f) => f.kind === "account" && f.enabled !== false && f.field !== undefined && (f.values?.length ?? 0) >= 2);
            if (!st.deliver || st.parent_key !== null || !named || items.counts(st.key).accepted >= st.planned_rows) continue;
            const authors = items.acceptedRows(st.key).map((r) => r[named.field!]);
            for (const v of named.values ?? []) if (!authors.some((x) => sourceNameMatches(v, x))) unmet.push(v);
          }
          if (unmet.length > 0) {
            state.finishRefusals += 1;
            return err(`do not finish yet: the customer named ${unmet.map((v) => `«${v}»`).join(", ")} and no saved item comes from it. Search each named source (one search per named source, with its own name in the search), map, save_rows; finish when each named source has its items or its search really gave none (then say so in the summary)`);
          }
        }
        // NO EARLY STOP: while matching items are still needed and a source says it has more pages, finish is refused (a limited number of times, so the model is never stuck): the model cannot end a mission short of what was bought
        if (outcome === "delivered" && ctx.plan) {
          const items = await getItems();
          const short = ctx.plan.stages.filter((st) => st.deliver && items.counts(st.key).accepted < st.planned_rows);
          const more = [...state.moreAvailable.values()].some(Boolean);
          if (short.length > 0 && more && state.finishRefusals < FINISH_REFUSALS_MAX) {
            state.finishRefusals += 1;
            return err(`do not finish yet: ${short.map((st) => `stage «${st.key}» still needs ${st.planned_rows - items.counts(st.key).accepted} matching items`).join("; ")}, and the source has more pages. Collect the next pages (collect_pages with the same inputs resumes), run_code, save_rows; finish only when still_needed is 0, the source ends, or a call is refused`);
          }
          if (short.length > 0 && more) for (const st of short) await items.exclusive(() => items.commit([{ t: "stop", stage: st.key, reason: "model_stopped" as StopReason }]));
        }
        if (ctx.phase === "planning" && outcome === "cannot_serve") {
          const recovered = await applyRecoveryResult(await coord.recoverFromSaved(await store.listCalls(mission.id)));
          if (recovered) return recovered;
        }
        state.finish = { outcome, summary_ar: checked.text, ...(outcome === "cannot_serve" && (a.kind === "unsupported" || a.kind === "empty") ? { kind: a.kind as "unsupported" | "empty" } : {}) };
        state.finishOrigin = "model_finish";
        state.terminal = true;
        return { ok: true, note: "recorded; stop now" };
      },
    },
  ];
  return tools.filter((t) => t.phases.includes(ctx.phase));
}


/** The web providers with a key: what the run resolved, or both when a caller gave a web gateway and no answer (tests, an older caller). */
const webAvailableOf = (ctx: ToolContext): WebAvailability =>
  ctx.webAvailable ?? (Object.fromEntries(WEB_PROVIDERS.map((p) => [p, true])) as WebAvailability);

/** The web tools: ONE gateway tool for the page parsers (parser name + URL), and the web search, page scrape and people search of the providers. Same rules as treg_call, in the gateway. */
function webTools(ctx: ToolContext): ToolSpec[] {
  const { state } = ctx;
  const web = ctx.web!;
  const avail = webAvailableOf(ctx);
  const guard = (id: string, why: unknown) => { const m = cheapestFirstMessage(state, id, why); return m ? { ok: false, refused: "choose_cheapest", message: m } : null; };
  const done = (id: string, result: Record<string, any>) => { if (!("refused" in result)) state.tried.add(id); return result; };
  // a search or read that reached the provider: what it gave for THIS input (a failed call, or a page with no text, counts as nothing). A refusal that is about the
  // PROVIDER (its daily limit is full, or it has no key now) also counts as nothing for that input, so the other provider is never blocked by the cheaper one's refusal
  const PROVIDER_REFUSALS = new Set(["daily_cap", "source_unavailable"]);
  const webDone = (id: string, input: unknown, result: Record<string, any>) => {
    if ("refused" in result && PROVIDER_REFUSALS.has(String(result.refused))) { const list = state.webOutcomes.get(id) ?? []; list.push({ rows: 0, key: webInputKey(input) }); state.webOutcomes.set(id, list); }
    if (!("refused" in result)) {
      const page = Array.isArray(result.first_rows) ? (result.first_rows[0] as Record<string, unknown> | undefined) : undefined;
      const rows = result.ok !== true ? 0 : id.endsWith(".scrape") ? (Number(page?.characters ?? 0) > 0 ? 1 : 0) : Number(result.rows_in_page ?? 0) || 0;
      const list = state.webOutcomes.get(id) ?? []; list.push({ rows, key: webInputKey(input) }); state.webOutcomes.set(id, list);
    }
    return done(id, result);
  };
  const why: ParamSpec = { type: "string", description: "Only when this source is dearer than one the last catalog_search ranked above it: why that cheaper source was unsuitable (kept in the admin's trace)", optional: true };
  const tools: ToolSpec[] = [
    {
      name: "parse_page",
      description: "Read ONE public page with a pre-built parser and get its ROWS (no crawling, one parser per call). Parsers: google-maps (businesses of a search or a place), google-maps-reviews (reviews of a place, up to 1,000; optional sort and limit), google-play and google-play-reviews (up to 200), app-store and app-store-reviews (up to 500), instagram-profile, instagram-post (top comments), instagram-feed (hashtag, keyword or location URL), tiktok-profile, tiktok-video, tiktok-feed (profile, hashtag or search URL), tiktok-comments (the first 20 only: use the catalog's comment sources for more), tiktok-followers, tiktok-following, tiktok-user-search (top 10), g2-reviews (25), emails, phone-numbers and links (of the ONE page you give: open the company's own site, then its contact page via links). Other platforms stay on the catalog. Public pages only, read only. The full answer is saved as { rows, data }; you get a shape digest and the first rows.",
      phases: ["planning", "execution"],
      params: {
        parser: { type: "string", description: "The parser name, e.g. \"instagram-feed\"" },
        url: { type: "string", description: "The public page in the shape that parser accepts (see describe_endpoint of contextdev.parse.<parser>)" },
        sort: { type: "string", description: "google-maps-reviews only: newest, oldest, relevant, highest or lowest", optional: true },
        limit: { type: "number", description: "google-maps-reviews only: 1 to 1000 reviews (default 100)", optional: true },
        why,
      },
      handler: async (a) => {
        const name = String(a.parser ?? "").trim() as ParserName;
        const parserSpec = PARSERS[name];
        const id = parserSpec?.id ?? `contextdev.parse.${name}`;
        return guard(id, a.why) ?? done(id, await web.parsePage({ parser: a.parser, url: a.url, sort: a.sort, limit: a.limit, why: a.why }) as Record<string, any>);
      },
    },
    {
      name: "web_search",
      description: "Search the public web: the title, address and description of up to 30 results. Use it to find a company's website or a place's page; then read the page with parse_page or web_scrape.",
      phases: ["planning", "execution"],
      params: {
        provider: { type: "string", description: WEB_PROVIDERS.map((p) => `"${p}"`).join(" or ") },
        query: { type: "string", description: "The search words" },
        limit: { type: "number", description: "10, 20 or 30 results", optional: true },
        country: { type: "string", description: "Two-letter country code", optional: true },
        why,
      },
      handler: async (a) => {
        const provider = (usableSearchProvider(a.provider, avail) ?? WEB_PROVIDERS.find((p) => avail[p]) ?? WEB_PROVIDERS[0]) as WebProvider;
        const id = `${provider}.search`;
        const dearer = dearerWebProviderMessage(ctx, avail, "search", provider, a);
        if (dearer) return { ok: false, refused: "choose_cheapest", message: dearer };
        return guard(id, a.why) ?? webDone(id, a, await web.webSearch({ provider, query: a.query, limit: a.limit, country: a.country, why: a.why }) as Record<string, any>);
      },
    },
    {
      name: "web_scrape",
      description: "Read ONE public page as text with its links. The full text and links are saved; process them with run_code. For the e-mails or phones of a page prefer parse_page with the emails / phone-numbers parser.",
      phases: ["planning", "execution"],
      params: { provider: { type: "string", description: WEB_PROVIDERS.map((p) => `"${p}"`).join(" or ") }, url: { type: "string", description: "A public page" }, why },
      handler: async (a) => {
        const provider = (usableSearchProvider(a.provider, avail) ?? WEB_PROVIDERS.find((p) => avail[p]) ?? WEB_PROVIDERS[0]) as WebProvider;
        const id = `${provider}.scrape`;
        const dearer = dearerWebProviderMessage(ctx, avail, "scrape", provider, a);
        if (dearer) return { ok: false, refused: "choose_cheapest", message: dearer };
        return guard(id, a.why) ?? webDone(id, a, await web.webScrape({ provider, url: a.url, why: a.why }) as Record<string, any>);
      },
    },
    {
      name: "people_search",
      description: "Find professionals from a plain-language description (Context.dev people search): name, role, company, location and public profile links, 10 per page. It returns NO e-mail and NO phone: use a contact source for those. Page with the next_cursor it returns.",
      phases: ["planning", "execution"],
      params: { query: { type: "string", description: "For example \"VPs of sales at solar companies in California\" (up to 500 characters)" }, country: { type: "string", description: "Two-letter country code", optional: true }, cursor: { type: "string", description: "The next_cursor of the previous page", optional: true }, why },
      // D-0308 R3: proven company-only intent → the direct people search is refused before the web gateway (0 calls, nothing reserved)
      handler: async (a) => (ctx.phase === "planning" && ctx.companyOnlyIntent === true ? { ok: false, refused: "people_not_asked", message: PEOPLE_NOT_ASKED_MESSAGE } : null) ?? guard("contextdev.people.search", a.why) ?? done("contextdev.people.search", await web.peopleSearch({ query: a.query, country: a.country, cursor: a.cursor, why: a.why }) as Record<string, any>),
    },
  ];
  // a tool whose provider has no key is not offered at all: the parsers and the people search are Context.dev's, the search and the scrape need either provider
  return tools.filter((t) => (t.name === "web_search" || t.name === "web_scrape" ? WEB_PROVIDERS.some((p) => avail[p]) : Boolean(avail.contextdev)));
}

export const TOOL_NAMES = ["catalog_search", "describe_endpoint", "treg_call", "parse_page", "web_search", "web_scrape", "people_search", "collect_pages", "run_code", "report_progress", "ask_question", "propose_plan", "save_rows", "finish"] as const;
