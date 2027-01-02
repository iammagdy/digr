import { PR5_COPY } from "./refusal";
import { UNAVAILABLE_WHAT_FALLBACK_AR, UNAVAILABLE_WHY_FALLBACK_AR } from "./shownWords";
import { neutralStageTitleAr } from "./cardParity";
import { displayFamilyLabels, OWN_SOURCE_LABELS, PLATFORM_AR, platformFamilyKey, sourceDisplay, webSourceMetaOf } from "./platformLabels";
import { loadTregCatalog } from "../treg/catalog";
import { getValidatedAdditions } from "../treg/blockList";
import { sampleCellText } from "./sampleLinks";
import { AGENT_MAX_DELIVERED_ROWS, AGENT_REPLIES_PER_COMMENT_DEFAULT, AGENT_REPLIES_PER_COMMENT_MAX, AGENT_PEOPLE_PAGES_DEFAULT, AGENT_PEOPLE_PAGES_MAX, MAX_COLUMNS_PER_STAGE, MAX_PLAN_STAGES, MAX_SAMPLE_ROWS_PER_STAGE, NAMES_STEP_USD_PER_PERSON } from "./constants";
import { formatIsoForCustomer, formatSampleValueAr } from "../customerDates";
import { isLanguageColumn } from "./languageLabel";
import { contactResultLineAr } from "./contactResult";
import { CONTACT_KINDS, requestWantsContacts, type ContactKind } from "./contacts";
import { isPeopleStage, stageKindByCapability } from "./people";
import { buildCompanySteps, buildContactSteps, emailStatusKeysOf, isEmailColumn, type ContactAids, type ContactStep, type FinderInfo, type FinderKind } from "./contactFinders";
import { peopleConditionedOnContactIssues } from "./contactQuestion";
import { PEOPLE_ESTIMATE_NOTE_AR, type PeopleEstimate } from "./peopleEstimate";
import { declaredFloorRowUsd, type StageQuoteFloor } from "../modelPlanner/pricing";
import { estimateMissionMinutes, measuredCostPerRowUsd, priceMissionByCode, type ExecutionFundingRoute, type ListedMissionRate, type MissionPriceResult, type StagePriceInput } from "./price";
import { classifyRows, searchQueryOf, validateRelevanceSpec, type RelevanceSpec } from "./relevance";
import { minimumLineAr, type MissionPricingSettings } from "../missionPricing";
import { checkCustomerLabel, checkCustomerText } from "./text";
import { FIELD_LABEL_AR, uncoveredFields, usefulFieldsOfPage, type SourceField } from "./fields";
import { CONTRACT_ONLY_CLASSES, REPLY_TO_KEY, contractIssuesFor, isPlaceSource, knownColumnTitleAr, type SourceStageKind } from "./taskContracts";
import { impersonalAr, namesRoleAr, neutralPeopleTitleAr, roleDefOf, roleLineAr, roleOfNoun, summaryWithoutAnyRoleClaimAr, summaryWithoutRoleClaimAr, type RoleKey } from "./roles";
import { toArabicDigits } from "../arabicDigits";
import { isPeopleNoun } from "./childSources";
import { DEFAULT_PEOPLE_PER_PARENT, bindQuantity, bindQuantityDetailed, countedQuantities, ownTitleWords, perParentAskFor, perParentAskOf, perParentQuantities, perSourceQuantities, requestedStageIndexes, sameNounStem, unservedPerParentAsks } from "./quantity";
import { itemNounOf } from "./itemNoun";
import { listCapLinesAr } from "./listInputs";
import { revisionChangesLatestFirst } from "./revisionText";
import { isTextItemStage, isTextStageOf, textKeyOf } from "./contract";
import { repliesLinesAr } from "./repliesCard";
import { childCardTitleAr, childRuleLinesAr } from "./childItems";
import { platformCostNotesAr } from "./platformNotes";
import endpointMetadataOverlay from "../../../data/treg/endpoint_metadata_overlay.json";
import { conditionLayoutOf, unsharedKindsOf, uniformKind } from "./conditionLayout";
import { COPY, GAP_CHOICE_LINE_AR, gapLinesAr, stageLabelOf } from "./gapLines";
import type { Gap } from "./toolInput";
import type { DateWindow } from "./dateWindow";
import { unresolvedSourcesLineAr } from "./namedSources";
import { PAID_SOURCES_LABEL_AR, PAID_SOURCES_NONE_AR, PAID_SOURCES_REQUIRED_AR, PAID_SOURCES_OVER_CAP_AR, FREE_ROUTE_EMPTY_AR, FREE_ROUTE_COST_UNPROVEN_AR, FREE_SHORT_LINE_AR, FREE_SHORT_BUTTON_AR } from "./paidSourcesCopy";
export { PAID_SOURCES_LABEL_AR, PAID_SOURCES_NONE_AR, PAID_SOURCES_REQUIRED_AR, PAID_SOURCES_OVER_CAP_AR, FREE_ROUTE_EMPTY_AR, FREE_ROUTE_COST_UNPROVEN_AR, FREE_SHORT_LINE_AR, FREE_SHORT_BUTTON_AR };
// D-0371 size enforcement: the pure size-wire functions (C3), kept in their own module so the catalog loader can validate markers without importing the plan module
export { bucketRangeOf, deliveryRecipesOf, exactBucketsFor, sizeCarried, sizeProofOf, sizeRangeIssue, sizeWireFor, validateSizeInput, type SizeInput, type SizeProof, type SizeRange, type SizeRecipe, type SizeStage, type SizeWireEntry } from "./sizeWire";
import { APPROX_DATES_CARD_LINE_AR, APPROX_WORD_AR, approxColumnsOf, approxDayOfMs } from "./relativeDates";
import { companyRuleTerms, isCompanyStage, isEntityStage, requestNamesSector, sectorEnglishWords, sectorWordsOf } from "./entities";
import { placeEntry, placeKeysOfValues, placeLabelsAr, placesInText } from "./places";
import { excludesGovernment } from "./government";
import { isMediaCapability, keySaysMedia, rawMediaProof, requestedMedia, type MediaKind } from "./mediaProof";
import { assumptionLinesShown, CHILD_RAW_FILTER_KINDS, defaultLanguageOf, filterVerdict, filterLabelAr, filterLineAr, findFilterFields, isEnabled, kindsPromisedBy, parseFilters, promiseIssues, resolveFilters, type StageFilter } from "./filters";
import { conditionsOfRequest } from "./requestConditions";
import { matchVerdictOf } from "./zeroMatch";

/**
 * A mission PLAN: stages (a stage runs once per row of its parent stage), the rows each is expected to give, sample rows the agent really saw, and the calls that MEASURED the cost.
 * The agent writes this through propose_plan. `validateAndPricePlan` checks it against what was recorded and prices it by code; the agent never supplies a price.
 */
export interface PlanColumn {
  key: string;
  title_ar: string;
  /** Set on a column that holds a work e-mail or a phone: its values are verified by code before a row is saved; an unverified value is left empty. */
  kind?: ContactKind;
  /** The mapped source proves a phone field. Used for workbook notes only. */
  display_phone?: true;
  /** Set by code on the status column that sits next to a contact column: «موثّق» / «غير موثّق» for the value of the column it names (contactFinders.ts). */
  status_of?: string;
  /** Set by code on the column that says whose phone number the column it names holds: «شخصي» / «رقم الشركة» (contactFinders.ts). */
  type_of?: string;
  /** Set by code (taskContracts.ts) on a column the workbook COMPUTES from the delivered rows instead of reading it: the decision-maker marker «صانع قرار» («نعم» / «لا») and the per-company notes. */
  computed?: "decision_maker" | "notes";
  /** A2a: the customer asked for this cell. A blank one excludes the row (`missing_core`). Ignored when `kind`, `computed`, `status_of` or `type_of` is set. Absent: the cell may be empty. */
  required?: true;
  /** A2a: the parent-stage column this child cell must repeat. A different value is `unknown_parent`. Absent: the cell is not bound. */
  parent_field?: string;
}

/**
 * WHAT CODE NEEDS TO RUN A STAGE WITHOUT THE MODEL (the model PLANS, code EXECUTES). Derived BY CODE at plan time from what the agent really did (never written by the agent): the source and its first-page inputs, the name of its
 * cursor input, the mapping code the agent ran on the measured page (re-run at plan time on that very page and proven to give the same rows), and, for a stage with a parent, which input takes which field of the parent row.
 * Internal: it is never part of what a customer reads (customerPlanView lists its fields one by one).
 */
export interface EngineSpec {
  endpoint_id: string;
  /** The inputs of the FIRST page, exactly as the measuring call had them (the cursor input is added by code for the next pages). */
  params: Record<string, unknown>;
  /** The endpoint's own paging input, or null when it has none (one page). */
  cursor_param: string | null;
  /** Run only, never stored: the page size code added to this recipe (pageFit.ts) and the tool it was added for. */
  grown_page?: { endpoint_id: string; param: string };
  /** The recipe uses the reviewed catalog paging contract. */
  catalog_paging?: true;
  /** A global target can be filled across parents unless an explicit per-parent count is present. */
  fill_total_across_parents?: true;
  /** The agent's mapping code: the body of a function over `inputs`, turning ONE saved page into the stage's final rows. */
  map_code: string;
  /** The key of `inputs` the page is handed under (the id of the saved page the code was measured on). */
  map_file_id: string;
  /** A stage with a parent: the input that takes a field of the parent's row (`from` is a column key of the parent stage, or «id»). */
  parent_binding: { param: string; from: string; /** The OTHER identity inputs the child source takes (the link beside the id, the id beside the link): sent in the same call as the first (a routed source matches its providers on the keys it is sent). */ also?: Array<{ param: string; from: string; /** The field is read from the PARENT'S parent (the replies of a comment take the video's id and link). */ grand?: true }>; /** The other fields of a parent that the child source can take (its website, its page, its name): tried in order for a parent with no value for the first, or when the read through the first failed or gave nothing. */ fallbacks?: Array<{ param: string; from: string; domain?: true }> } | null;
  /** The field of the mapped items that keys them when they carry no `id` of their own (chosen by code from the measured page: a platform id, a link, or «$content» for the fingerprint). Absent: the items carry `id`. */
  /** Worker-owned marker. Execution also requires matching mission-private proof. */
  funded_recipe_version?: 1;
  id_field?: string;
  /** The source's own date inputs, from the catalog (dateWindow.ts): when the source ends before a requested period is reached, the engine asks again with the end of the window moved back. Absent: the source has none documented. */
  window?: DateWindow;
  /** A stage whose customer named SEVERAL sources (channels, pages, accounts) read by one measuring call each: the first-page inputs that gave each named source (or several of them, when one call showed them all), the engine reads them in turn, each named source up to its own share (namedSources.ts). Absent: one query serves the stage. */
  sources?: Array<{ names: string[]; params: Record<string, unknown> }>;
  /** O-FIBER-NOPLAN PR-2: the recipe reads a customer list of `total` items through `param`; a count edit cuts it in every runnable copy (listInputs.ts cutListCopies). */
  list_input?: { param: string; total: number; /** the whole list (at most the delivered-rows cap): a count edit re-cuts every copy from it, up or down */ items?: unknown[]; /** O-NOPLAN-PR2-FIX1 (HoCR G2 P2-5): the items the customer gave, only when above the delivered-rows cap (the card says the rest do not run) */ given?: number };
  /** The endpoint lists the items of ONE source named by its own input (a channel's videos): an item that names no author belongs to the source that was asked for. */
  source_listing?: boolean;
  /** WHO WROTE THE REQUEST of this recipe (S1 item 1.6): `code` when the inputs were built by code from the tool's own fields and every input was checked against the endpoint; absent or `model` when the model's measured inputs were frozen as they were. Raw delivery runs only for `code` (redesignFlags.ts rawDeliveryEffective). */
  built_by?: "code" | "model";
  /** The customer's conditions this tool cannot carry (S1 items 1.6 and 1.7): a period, a language, a country, an account or replies with no field of its own (`not_enforced`: a field that only places the request). */
  gaps?: Array<{ cls: string; reason: string }>;
  /** THE NEXT TOOLS, in order (S1 item 1.9): when this tool fails twice or runs dry before the approved count, the engine takes the next one and continues by the remaining count, the date boundary reached and the stored ids. Each alternative carries its own proven mapping. Absent: no fallback. */
  alternatives?: Array<{ endpoint_id: string; params: Record<string, unknown>; cursor_param: string | null; map_code: string; map_file_id: string; id_field?: string; window?: DateWindow; /** A CHILD stage's alternative reads the same parent through its own input (S1 complete count). */ parent_binding?: { param: string; from: string; also?: Array<{ param: string; from: string }> } | null; /** The price of one row read through this tool (one call over the rows a call gives): the stage is priced by it when this tool becomes the recipe (S2 item 4). */ cost_per_row_usd?: number }>;
}

export interface ProposedStage {
  key: string;
  title_ar: string;
  endpoint_id: string;
  /** The unit noun of ONE row of this stage in its stored forms (`itemNounStored`): the word the planning model wrote when it chose the tool, a noun of the closed table. Absent on a stage planned before the model wrote it and on a stage code builds itself. It outranks every other reading of the stage's noun (the title's words, the endpoint's overlay noun). */
  unit_noun_ar?: { singular: string; dual: string; dual_gen: string; plural: string; tamyiz: string; feminine: boolean };
  /** Round 4: the rows of the next candidates of the parent's listing (the best not chosen), kept beside the pinned rows: when a pinned parent gives no child from any tool, the next one takes its place (the live Facebook post whose comments came back empty twice). Set by code only. */
  spare_rows?: Array<Record<string, unknown>>;
  /** Fields of the mapped item kept on the stored row beside the columns, never shown (the tokens a replies tool needs from the comment's own row: Facebook's feedback_id and expansion_token). Set by code only. */
  carry_keys?: string[];
  /** A2d2: a hidden carried child value that must repeat a stored value of the parent row. A different value is `unknown_parent`. Set by code only. Absent: no binding. */
  parent_binds?: Array<{ key: string; parent_field: string }>;
  /** The source dates these rows only by a RELATIVE TEXT («3 days ago»): ingest turns a readable one into an approximate day (marked) and leaves an unreadable one empty, counted (relativeDates.ts). Set by code only, from the comments card. */
  relative_dates?: boolean;
  /** An OPEN comments stage (no counter before reading): the most comments read from each parent, the limit the card and the file state (it also sizes the hold). */
  children_cap_per_parent?: number;
  /** The catalog capability of the stage's tool, stored by code in the redesigned mode (rule 9 of the consolidation: a stage's type is read from its structure, never from the words of its title). Absent in the old pipeline. */
  capability?: string;
  expected_rows: number;
  parent_key: string | null;
  /** Rows taken from each parent row (required for a stage with a parent). */
  per_parent_rows?: number;
  /** Every child of every parent is read to the source's end, each parent up to its OWN counter (S1 item 1.10, «كل التعليقات»); `planned_rows` is the estimate from the counters. Set by code only. */
  all_children?: boolean;
  /** The ids of the parent rows the promised count was computed from (S1 complete count): the engine reads exactly these parents, so a parent published between planning and execution cannot change the promise. Set by code only. */
  parent_pins?: string[];
  /** The rows of the PARENT stage's pinned parents as measured at planning, mapped by the parent stage's own proven mapping (S2 item 6). Set by code on the parent stage next to the child's `parent_pins`: the redesigned engine ingests exactly these rows at execution, with no new search. */
  pinned_rows?: Array<Record<string, unknown>>;
  /** Whether this stage's rows go into the customer's files (and count in the charge). */
  deliver: boolean;
  columns: PlanColumn[];
  sample_rows: Array<Record<string, unknown>>;
  /** Ids of the saved calls (and code outputs) this stage's cost and sample rows come from. */
  measured_by: string[];
  how_ar?: string;
  /** What «matching» means for this stage's rows (a person, an entity, a topic): applied by code to every row BEFORE it is saved, so a row that does not match is neither delivered nor charged. */
  relevance?: RelevanceSpec;
  /** Set BY CODE (planner, DT-20261213-reviews-few) when the customer asked for written items only: ingest leaves out a row with no written body (hasWrittenBody) as `no_text` BEFORE any topic check. Independent of `relevance`. */
  text_required?: boolean;
  /** A2a: the stage's items are text even when the title noun is not. Absent: the title noun decides (`isTextItemStage`). Set by code only. */
  item_kind?: "text";
  /** The id of a run_code output holding ALL the rows of the measured page, mapped to this stage's columns: the code classifies them to know the share of matching rows (the yield) the price rests on. */
  yield_from?: string;
  /** Set by code when the stage can be executed without the model (see EngineSpec). Absent: the model carries the stage out, through the same item store. */
  engine?: EngineSpec;
  /** What the card promises about the stage's items (replies, language, period, account, place): each one is a check code applies to every item before it is saved (filters.ts). The model declares them; code fills their fields from the mapping. */
  filters?: StageFilter[];
  /** Only when the model proposes FEWER items than the customer asked for: one Arabic sentence, with no number, saying why (the card shows it). Without it the customer's quantity is the target. */
  target_reason_ar?: string;
  /** Set by code from the request's own noun («اتنين من المديرين»): the people of each parent are ranked by the job title the source gives, the matching ones first (roles.ts). Never a filter: the count is always completed. */
  role_preference?: { role: RoleKey };
  /** Columns the customer switched off in the plan editor (kept so they can be switched back on). */
  hidden_columns?: PlanColumn[];
  /** Set by code at plan time: the sources the customer NAMED (a channel, a page, an account) that no item of what the agent sampled belongs to. The card says so before approval; nothing is invented for them. */
  unresolved_sources?: string[];
  /** Set by code at plan time: the date columns of this stage in which the source gives only a RELATIVE time («قبل ٣ أيام»); the dates are approximate and the card says so. */
  approx_dates?: string[];
}

export interface ProposedPlan {
  summary_ar: string;
  stages: ProposedStage[];
  /** What the agent assumed where the request left a choice open, one plain Arabic line each (shown on the plan card; the customer may change them before approving). */
  assumptions_ar?: string[];
}

/** What the plan check knows about a call the mission already made (read from mission_calls; the gateway wrote it). */
export interface RecordedCall {
  id: string;
  endpointId: string;
  ok: boolean;
  /** Actual charge, USD. */
  costUsd: number;
  /** Rows counted by code from the saved page. */
  rows: number;
  /** How long the call took (ms), when known: the expected time of the mission is computed from it. */
  durationMs?: number;
  /** The call's parameters as recorded (short values): whether the stage was found by a free-text search. */
  params?: Record<string, unknown>;
}

export interface SavedEndpointCallDetail {
  callId: string;
  rows: number;
  rowPath?: string | null;
  parentKey?: string | null;
  linkedToParent?: boolean;
  linkScore?: number;
  roleNote?: string;
}

export interface PlanLookup {
  /** DT-20261205-mixed-items AMEND-1 (P0-1): the request carries several understood items: the card is priced item by item (each item as its own card, the card their sum). */
  byItems?: boolean;
  /** S3: a social request in the redesigned mode: the AI never judges what belongs, so a text-search stage is accepted without a relevance rule and a rule that does not match the sample refuses nothing (the rule is dropped once the whole plan is built by code; a plan that falls back to the old pipeline keeps it). */
  noRelevance?: boolean;
  call(id: string): RecordedCall | null;
  /** Text of a saved page or code output (to prove a sample row's id and links were really seen). Null when the id is unknown. */
  evidenceText(id: string): string | null;
  /** The catalog capability of an endpoint («facebook.search.posts»), or null: a card that promises videos (or images) needs the proof of it unless the source's own kind IS the media. */
  endpointCapability?(endpointId: string): string | null;
  /** May this endpoint be sold to this account (sellable, not blocked, data policy)? */
  endpointAllowed(endpointId: string): boolean;
  /** The customer's own words: when they ask for work e-mails or phones the plan must have a contact stage (or say honestly why not). */
  requestText?: string;
  /** Customer's answer to the agent's one question, when it asked one: a quantity in it wins over the one in the request. */
  answerText?: string;
  /** Trusted metadata from the mission/question state: true ONLY when the planner's last question asked for item count, allowing a bare numeric reply (no phrase/noun) to override. */
  answerForQuantityQuestion?: boolean;
  /** The customer's current answer is the answer to our COUNT question (state read by the worker from the stored question, never from the words). Its words never name the sector. */
  answerIsCountReply?: boolean;
  /** Raw request text without `answer_text` appended, used for `sectorText` when `answerIsCountReply` is true. */
  requestOnlyText?: string;
  /** Is this source one whose rows are contacts (a b2b_contact endpoint, the e-mail / phone parser)? */
  isContactSource?(endpointId: string): boolean;
  /** The markup and the minimum charge in force (the admin's settings); the defaults when absent. */
  pricingSettings?: MissionPricingSettings;
  /** An active planning flow supplies the current hold cap and can show a locked preview. */
  holdCapPoints?: number;
  /** The catalog sources that can carry out a step the request asks per parent (the people of a company), cheapest first: a plan may not call such a step «unserved» while one of them was never tried. */
  childStepSources?(noun: string): Array<{ id: string; accepts: string[] }>;
  /** THE REQUEST'S STRUCTURE as the planning model understood it (a people step under a companies step), read from its understanding, never from the words: the people of the companies are asked for whatever the customer's wording, so the check below treats them as a step. */
  /** The planning model read the request and decided it asks for NO people (and the customer made no choice about them): an implied people step read from the words is then dropped. Set by the planning tools only. */
  plannerDecidedNoPeople?: boolean;
  /** DT-20261205-size-one-pr (D-0468): the worker's count proof: the companies count (and people per company) proven or confirmed; they price the one company list root and its people stage, whatever the words or the model say. */
  companyCount?: number;
  confirmedPerCompany?: number;
  /** A company list root needs the proof (the worker always sets it while planning). */
  countGateActive?: boolean;
  /** D-0468 r4b: the model's OWN proposal (never a code-built, recovery or B2B plan) may plan FEWER companies than the proof, with a source-shortage reason the card shows; never more. Set only by the propose_plan tool. */
  companyShortAllowed?: boolean;
  /** Trusted catalog identity of a company list endpoint (countEvidence.isCompanyListEntry). */
  isCompanyListEndpoint?(endpointId: string): boolean;
  understoodPeople?: { noun_ar: string; parent_ar: string; per_parent: number | null; contact_kinds?: Array<"email" | "phone">; companies?: number };
  /**
   * DT-20261128-treg-company-tools PR-5 (D-0306 B2 iii, D-0307, D-0308 R3): the planner's understanding PROVED a company-only request. A people ask the word reader only IMPLIES (no number the customer wrote) is then
   * never a step of the plan and never «unserved»: the card carries the generic optional people offer instead (never the parser's noun). An explicit per-company number is unchanged.
   */
  companyOnlyIntent?: boolean;
  /**
   * DT-20261119-01: present ONLY when code proved, from the calls of this planning, that a people source ANSWERED EMPTY for the companies, no people source gave a row, and the estimate table (peopleEstimate.ts) has a source left: a delivered
   * people stage under the companies' stage that cites no measured call is then priced by `costPerPersonUsd` (its `estimated` flag set), on one of `endpointIds`. Absent: a stage must cite a measured call with rows, as always.
   */
  peopleEstimate?: PeopleEstimate;
  /**
   * DT-20261212-r6-oldpath (Gate 1 r1 P0-1): the parts of the request the planner itself confirmed unavailable (its checked `unavailable`, already shown-safe), handed over BEFORE validation. A per-parent step the customer asked for and
   * the plan lacks is accepted as unavailable when one of these parts names that step's noun: it is carried tagged (`unavailable: true`) so the possible-only basket and its cap preview stay. The source guards below still apply first:
   * a step the catalog can serve, a step priced by estimate, or one whose saved calls returned rows is never waived by it.
   */
  confirmedUnavailable?: ReadonlyArray<{ what_ar: string; reason_ar: string }>;
  /** The endpoints this mission has called so far and the most rows one call of each gave. */
  endpointsCalled?(): ReadonlyMap<string, { rows: number }>;
  /** Saved successful calls with positive rows per endpoint, ranked usable/linked first, so repair names exact call IDs and row paths. */
  savedCallsByEndpoint?(): ReadonlyMap<string, ReadonlyArray<SavedEndpointCallDetail>>;
  /** The e-mail / phone finders this account may buy, cheapest first (the catalog's ranking): what the plan's finder steps are made of. */
  contactFinders?(kind: FinderKind): FinderInfo[];
  /** The helpers of the finder steps besides the finders (the e-mail verifiers), ranked and priced from the catalog. */
  contactAids?(kind: FinderKind): ContactAids;
  /** The mailbox listers this account may buy, cheapest first (contactFinders.ts): the company's e-mail step of «companies and their decision makers» (taskContracts.ts) looks the company's own role mailbox up through them. */
  mailboxListers?(): FinderInfo[];
  /** The clock of the planning (ms): a period of «the last N days» is judged on the measured page from it. Date.now() when absent. */
  now?: number;
}

export interface PricedStage extends ProposedStage {
  /** Validated unmet contact asks for this stage, used only to build a result disclosure. */
  unmet_contact_asks_ar?: string[];
  /** DT-20261128-treg-company-tools PR-5 (D-0308 R2): a stage built from the saved company call the customer chose in the closed question: that call, the conditions it applied and, explicitly, the ones it waived. */
  recovery_conditions?: { call_id: string; applied: string[]; waived: string[] };
  /** Rows the stage will collect at most (the agent's estimate, checked against its parent). */
  planned_rows: number;
  /** DT-20261212-catalog-cost-drift PR-2 fix 1 (P0-2): what `measured_cost_per_row_usd` is made of on a stage of an endpoint with a declared floor (observed cost + how the floor was computed); a count edit recomputes from it (pricing.ts `stageQuoteFloorCostUsd`). */
  quote_floor?: StageQuoteFloor;
  /** DT-20261208-crawl4ai-fix P0-4: the count the customer asked when it is above what the stage's source can read in one call (its one-shot size); `planned_rows` is that size and the card says so. */
  requested_rows?: number;
  /** Measured cost per row of this stage, USD (internal). */
  measured_cost_per_row_usd: number;
  measured_from_calls: string[];
  /** Code-owned rate and page evidence carried unchanged into edits and approval. */
  listed_rate?: ListedMissionRate;
  execution_funding?: ExecutionFundingRoute[];
  /**
   * THE FREE-OPTIONS PROOF (D-0430 / R-P0-4, DT-20261203-no-minimum FIX 1). Set by CODE only, at planning: the OTHER tools this stage's recipe may run (`engine.alternatives`, and `engine.endpoint_id` when it is not
   * the stage's own tool) whose cost per row is zero by the same rule that prices the stage's own tool (the catalog's price and the measured page). Stored with the plan and read unchanged by every re-pricing,
   * the approval and the worker's gateway: a tool of the recipe that is not listed here makes the stage NOT provider-free (`unprovenOptionIdsOf`), and a plan sold as provider-free can call no tool outside it.
   */
  free_option_ids?: string[];
  /**
   * THE VARIANT-LEVEL PROOF (D-0430 / R-P0-4, DT-20261203-no-minimum P0 commit). Set by CODE only: `free_alternatives` = the number of `engine.alternatives` entries (every query variant of every tool, the
   * stage's own included) each proven to cost exactly zero by the catalog and its own measured page; `paid_option_seen` = sealed evidence that a measured page of this stage reported a positive or unknown
   * charge, or that a retained option is not proven free. A stage with alternatives is provider-free only with `free_alternatives` equal to their number and no `paid_option_seen` (`stageOptionsProvenFree`).
   */
  free_alternatives?: number;
  paid_option_seen?: true;
  /** How long the measuring calls took per row they returned (ms), when known (internal; the expected time is computed from it). */
  measured_ms_per_row?: number;
  /** Share of the sampled rows that match the request (1 when the stage has no relevance check) and of them the share the model must review: what the price rests on (internal). */
  yield_share?: number;
  review_share?: number;
  /** PEOPLE DEPTH: pages of the source read for each parent of a people stage that prefers the decision makers (set by code, editable by the customer), and what one page costs (USD, measured). The price carries every page. */
  pages_per_parent?: number;
  page_cost_usd?: number;
  /** REPLIES (replies.ts): set by code on the stage that reads the replies of the comments of stage `replies_of`; the customer's number counts the top-level comments only, the replies come in addition and are priced. */
  replies_of?: string;
  /** The replies a comment is expected to have (the sample's mean, capped): the planned rows follow it when the comments' count is edited. */
  replies_per_comment_expected?: number;
  /** S4: the request asked for the replies, so EVERY comment is read for them (a comment whose counter says 0, or says nothing, may still have replies: the counter is the source's, the replies endpoint is the truth). Priced as one call per comment at least. Set by code. */
  replies_read_all?: boolean;
  /** A COMPILED plan whose customer gave no number of replies (per comment or in all): every reply the source shows is read for each comment that has replies; the per-comment cap sized the hold only (repliesCard.ts readsAllReplies). */
  replies_uncapped?: boolean;
  /** S5: the promise for the comments AND the replies together (the chosen videos' counters). Both stages may be read up to it (the source gives no more than the counter in all); the card and the price carry the split. Cleared by a plan edit. */
  promise_total?: number;
  /** S9: the replies of the chosen comments are ALL of them, with no number promised from an estimate (the comments per video are fewer than the video's counter). `planned_rows` is then only the estimate the price is made from, a maximum; after the delivery it is replaced by the reply counters of the delivered comments (repliesCard.ts `withRepliesJudged`). Set by code. */
  replies_open?: boolean;
  /** Rule 1 of the consolidation: the customer asked for ALL the comments and the parents' source gives no comment counter, so no number is promised from an estimate: the card says «كل التعليقات على العناصر المختارة», the estimate is only the price's maximum, and after the delivery the promise is what the source gave. Set by code only. */
  children_open?: boolean;
  /**
   * NOV 6 2026 (Instagram msn_34dcf09434697a62995c: «تعليقين على كل منشور», 2 posts, 1 comment delivered; the file said 3 of 6, the orders page and the details «٣ من ٣»): the number per parent of this OPEN stage is the CUSTOMER'S
   * («N تعليق من كل منشور»), not a default allowance. The stage promises «up to N for each parent»: its rows count in every total (the card's, the file's, the orders page's), and the end of the run never lowers them to what the source gave.
   */
  per_parent_asked?: boolean;
  /** S11: the parent items of this stage were chosen by code as the MOST ENGAGED (the highest comment counters), not the newest: the model's «newest» wording about them is dropped from the card. Set by code. */
  chosen_most_engaged?: boolean;
  /** The sampled comments' own reply counters (each capped at the most a comment may be read for) and the price of one call of the reply source: with them the replies planned and their price follow an edit of the comments' number or of the replies per comment, by code. */
  replies_sample_counts?: number[];
  replies_call_usd?: number;
  /** The most pages the engine may read for this stage in all, whatever the planned rows say (a stage that uses a `catalog_only` tool card: owner decision 7.4, the pages 0.10 USD of such calls buys). Set by the plan compiler only. */
  max_pages?: number;
  sample_examined?: number;
  sample_matching?: number;
  /**
   * DT-20261119-01 (D-0103, D-0107): a people stage whose price is a CATALOG ESTIMATE because the small sample before the card found no person (peopleEstimate.ts). Set by code only. Such a plan is settled per stage
   * (stageUnits.ts): the companies at the companies' own unit, the people at the rest of today's full charge, so that a mission that delivers nobody never charges the companies the blended price.
   */
  estimated?: true;
  /**
   * THE PAID SOURCES SWITCH (DT-20261204-free-route-price A1, D-0440/D-0445). Set by CODE only, at planning, on a stage of a capability the catalog serves through a documented-free source: the two sealed recipes
   * of the stage (`free_only`: the proven-free options only; `with_paid`: every option the planning measured, exactly today's recipe) and which one is active. The customer's edit chooses a side
   * (`applyPaidSourcesSide`); no endpoint, parameter or proof field of an edit is ever read.
   */
  paid_sources?: {
    on: boolean; free_only: PaidSourcesSide; with_paid: PaidSourcesSide;
    /**
     * A stage that has NO free route (its own tool is not proved free, or its free side cannot be proved, D-0445 P0-1): the free side cannot be chosen. It runs today's recipe at today's price and, since
     * D-0458 (Megz 2026-12-04), needs NO consent: never pending, whatever `paid_consent` a plan stored before D-0458 carries.
     */
    paid_only?: true;
  };
  /**
   * P0-2 (D-0445): THIS stage's paid consent, SEPARATE from the active recipe (`paid_sources.on`). "pending": the stage runs paid and the customer has not confirmed THIS stage; "given": confirmed by an owner edit
   * naming THIS stage. Absent: no paid source is active on the stage. Approval refuses while any stage is pending (`pendingPaidStages`). Since D-0458 only a SPLIT stage (a real free side) can be pending.
   */
  paid_consent?: "pending" | "given";
  /**
   * D-0458 (DT-20261204-free-route-followup B): why a PAID-ONLY stage runs paid, set by CODE at planning from measured facts only. "cost_unproven": its own tool is documented free but a positive charge was
   * measured or a zero charge is not proved; "free_empty": its own tool is paid and a documented-free option of the step was probed and answered with 0 items. Absent: no free source was involved.
   * Display only: never read by price, approval, edits or settlement.
   */
  paid_reason?: "cost_unproven" | "free_empty";
  /** DT-20261206-card-filter-parity: neutral stage title for the customer card only (keeps `title_ar` unchanged for workbook sheet names). */
  card_title_ar?: string;
}

/** One sealed recipe side of a stage's paid sources switch: the recipe's alternatives and the proof fields that go with them, the paging flag they run with, and the parent's carry keys they need. */
export interface PaidSourcesSide {
  alternatives: NonNullable<EngineSpec["alternatives"]>;
  free_option_ids?: string[];
  free_alternatives?: number;
  paid_option_seen?: true;
  catalog_paging?: true;
  parent_carry_keys?: string[];
}

export interface PricedPlan {
  /** Validated basket shown for review while approval is locked. */
  hold_cap_preview?: true;
  summary_ar: string;
  /** Honest sentences the customer reads next to the summary (for example: why the e-mails they asked for are not in the plan). */
  notes_ar?: string[];
  /** What the agent assumed, one plain Arabic line each (the intended meaning of the request first). */
  assumptions_ar?: string[];
  /** The lines of `assumptions_ar` the MODEL wrote (the rest are code's own): the card audit drops only these when it cannot check them. Absent: none known to be the model's. */
  model_assumptions_ar?: string[];
  /** Internal audit outcome for D-8 cardParity gate (not copied by publicPlanOf). */
  card_audit?: "skipped" | "clean" | "fixed" | "unverified";
  stages: PricedStage[];
  price: MissionPriceResult;
  /** THE CUSTOMER'S QUANTITY, read by code from their words (or set by them in the plan editor): the target of the stage that counts it. `target` equals `requested` unless the model proposed fewer, with a reason the card shows. */
  quantity?: PlanQuantity;
  /** A step the customer asked for that the plan does not carry out (the managers of each company): what it is and why, shown on the card BEFORE approval. The customer approves the rest or edits the request; a step is never dropped silently. */
  unserved_steps?: UnservedStep[];
  /** THE FINDER STEPS, added by code to every delivered people stage when the request asks for an e-mail or a phone (contactFinders.ts): the engine looks each delivered person up after the stages and fills the cells; the price includes them. */
  contact_steps?: ContactStep[];
  /** REPLIES (replies.ts): why a comments delivery has no replies stage: no source the plan can feed, the sampled comments carry no reply counter (a paid read is never made blind), none of the sampled comments has a reply, the volume limit, or the customer switched them off (the stage then waits in `replies_off`). Absent: the replies are in the plan or the plan has no comments. */
  replies_status?: "no_source" | "no_counter" | "none_found" | "no_room" | "off";
  replies_off?: PricedStage;
  /**
   * F3-F6 (docs/FOUNDATION-PLAN.md, PR 2a): set ONLY on a plan built by the plan compiler (`foundation/compilePlan.ts`), never by the model's path. Each stage's number has one type
   * (`exact`: the customer's count; `counter`: the platform counters of the chosen, checked parents; `open`: everything the source shows, `n` being only the reserve's maximum).
   * A compiled plan always runs the new engine (agent/src/redesign.ts): it never falls back to the old pipeline. Absent: every old behaviour, unchanged.
   */
  compiled?: CompiledMark;
  /**
   * UNIFIED CAPABILITY DISCOVERY (capability_discovery_v1 only, docs/UNIFIED-CAPABILITY-DISCOVERY.md): the exact validated capability each stage executes, its operation, its parent and how it is fed, written by code when the plan is shown with
   * its price. Execution checks the stored approved plan against it before any call. Internal; never shown to the customer. Absent: the switch was off.
   */
  capability_selection?: import("./capabilities/selection").CapabilitySelection;
  /**
   * PHASE 5.3 (`customer_exclusion_files_v1` only): the customer's exclusion list this plan was approved with: its digest, its size and whether any stage can be checked against it. The list itself is in the mission's private
   * folder (customerExclusion.ts EXCLUSION_SNAPSHOT_PATH), never in the plan. Execution refuses to run a plan whose list cannot be loaded with this digest. Internal; the card shows only its sentence (`notes_ar`). Absent: no list.
   */
  customer_exclusion?: import("./customerExclusion").PlanExclusionMark;
  /**
   * P0 (15 Nov 2026): the items earlier missions of this conversation delivered, excluded because the customer asked not to receive them again: the digest of the exact snapshot (in the mission's private folder,
   * priorDelivery.ts PRIOR_DELIVERY_PATH), how many missions and items. Execution refuses to run a plan whose snapshot cannot be loaded with this digest. Internal; the card shows only its sentence. Absent: nothing excluded.
   */
  prior_delivery?: import("./priorDelivery").PlanPriorDelivery;
  /** DT-20261213-trial-points C2: the price the server pinned (a trial sample, or the continuation of one). Written by code only; `repriceStoredPlan` prices a pinned plan by it. Absent: priced as before. */
  price_pin?: PricePin;
  /** DT-20261213-trial-points C1: the continuation marker `continue_sample_atomic` wrote (SQL); a plan update may never change it (trigger). Absent: not a continuation. */
  sampleContinuation?: SampleContinuationMarker;
}

/** DT-20261213-trial-points C2 (PLAN §C2): the full card's rows F, its price P and its unit u, fixed when the trial sample was offered. */
export interface SamplePin { kind: "sample"; full_rows: number; full_price_points: number; unit_points: number }
/** The fields of the SQL continuation marker (20261213120000_trial_sample.sql, `continue_sample_atomic`). */
export interface SampleContinuationMarker { of: string; rows: number; unit_points: number; full_price_points: number; prior_rows: number; prior_charged: number; remainder_points: number; proof_sha: string }
/** The continuation's pin: the marker's own fields (C4 copies them byte for byte). */
export type ContinuationPin = { kind: "continuation" } & SampleContinuationMarker;
export type PricePin = SamplePin | ContinuationPin;
export type SampleSkipReason = "sample_shape_unsupported" | "sample_too_small" | "sample_pin_invalid";

export interface CompiledMark {
  by: "compiler";
  platform: string;
  promises: Record<string, { type: "exact" | "counter" | "open"; n: number; counter?: number; counted?: number; counted_comments?: number }>;
  /** The conditions the request set (round 14: the delivery contract checks that each has its mark column, filled): set by code from the Ask. */
  conditions?: { named: boolean; period: boolean; language: boolean; country: boolean; topic: boolean; replies?: boolean; reposts?: boolean };
  constraints?: Record<string, import("./stageConstraints").StageConstraint[]>;
  platform_ar?: string;
  /** ROUND 17: the source the customer named (an account's handle, a page's name or link), so the delivery contract can check a row's named-source cell against the row's own author. Internal; never shown. */
  source_text?: string;
  /** ROUND 33 (catalog discovery): set ONLY when the parents were read by a tool derived from the catalog: which tool, how it was chosen among the validated candidates, and whether the pages showed the source complete, partial or unknown. Internal audit; the customer reads the plan's notes. */
  discovery?: import("./foundation/discovery/plan").DiscoveryMark;
  /** ROUND 35 (Instagram REELS): set when the customer asked for reels: how the chosen tool serves the media type (reels-only tool, the tool's own media-type filter, or unproven: said to the customer before approval). Internal audit; set whether or not discovery is on. */
  media?: import("./foundation/discovery/media").MediaMark;
  /** ROUND 36: the deliverable fields the customer named and what the REAL first page showed for each: in the card, recovered from the provider's own key (with its path: the provenance), or unavailable (said before approval; the column's cells say «غير متاح»). Internal audit. */
  fields?: import("./foundation/discovery/fieldRecovery").FieldReport[];
  /**
   * P0 (15 Nov 2026): the planning chose its top-level items only inside the period (a platform whose rows are dated and checked, or a search that carries the named source by its operator). Execution then refuses a row outside it,
   * exactly where the planning did; elsewhere the period stays a mark, as the card said. Absent (older plans): a mark.
   */
  period_gate?: boolean;
  /** LLM-FIRST PLANNER (15 Nov 2026): set ONLY on a plan the planning model understood and code checked against the catalog (agent/src/llmPlanner): what the model understood, per step. Internal audit; the card shows the summary. */
  llm?: { understanding_ar: string; request_parts_ar?: string[]; steps: Array<{ key: string; platform: string; capability: string; displaySource?: { platform: string; capability: string | null; endpointId: string }; source: { kind: string; value: string } | null; topic: string | null; period: { from: string; to: string } | null; terms: string[]; language?: string | null; country?: string | null; places?: Array<{ said: string; label_ar: string; value: string }>; exclude?: string[] }> };
}

export interface UnservedStep {
  /** The step as the customer asked for it («من كل شركة اتنين من المديرين»), built by code from the request. */
  what_ar: string;
  /** Why the plan cannot serve it (one Arabic sentence, no number): the model's, checked by code. */
  reason_ar: string;
  /** DT-20261212-r6-oldpath (D-0526/3): a part the index cannot serve at all, told by the planner (unavailableDisclosure). It has no stage and is never priced, so the count basket ignores it. */
  unavailable?: true;
}

export interface PlanQuantity {
  requested: number;
  stage_key: string;
  target: number;
  reason_ar?: string;
  source: "request" | "edit";
}

/** A stage that promises videos (or images) whose measured page does not prove them: the planner is sent to the catalog's media sources before the card says so. */
export interface MediaUnproven { stage_key: string; endpoint_id: string; media: MediaKind; why: "no_field" | "no_proof" }
export type PlanCheck = { ok: true; plan: PricedPlan; mediaUnproven?: MediaUnproven[] } | { ok: false; issues: string[]; /** DT-20261205-size-one-pr (D-0468): a company list root with no proven count: the customer is asked, never the model */ countUnconfirmed?: true; /** D-0468 fix 1 (P0-3): the model's own proposal planned fewer companies than the proof with no reason */ countShortUnreasoned?: true; overCapPlan?: PricedPlan; /** The plan passes the job limit only with fewer people per company than the default: code tries the next lower count. */ lowerImplied?: boolean };

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const MAX_ASSUMPTIONS = 6;

/** What the price is computed from, per stage: rows, measured cost per raw row, whether it is delivered, and the share of the sample that matches (relevance). The one place the stored plan and a fresh plan are priced alike. */
/**
 * THE PRICE INPUTS OF A PLAN: one per stage. The cost of a contact finder step (per_person_usd per person, contactFinders.ts) is part of the cost per row of the people stage it fills, so the provider cost, the cost per delivered row and the unit price carry it; the step adds no row and no stage.
 * The one place every pricing path uses (the plan check, the approval's re-price, the plan editor).
 */
/**
 * DT-20261205-mixed-items AMEND-1 (P0-1): the item of each stage (the key of its chain's root) when the card carries two or more items that deliver rows; null otherwise (one item: every input exactly as before). A stage whose chain
 * cannot be followed to a root of this card (a missing or circular parent) makes it one basket.
 */
export function itemKeysOfStages(stages: ReadonlyArray<Pick<PricedStage, "key" | "parent_key" | "deliver" | "planned_rows">>): Map<string, string> | null {
  const byKey = new Map(stages.map((s) => [s.key, s] as const));
  const out = new Map<string, string>();
  for (const s of stages) {
    let at = s;
    const seen = new Set<string>();
    while (at.parent_key !== null && at.parent_key !== undefined && at.parent_key !== "") {
      if (seen.has(at.key)) return null;
      seen.add(at.key);
      const up = byKey.get(at.parent_key);
      if (!up) return null;
      at = up;
    }
    out.set(s.key, at.key);
  }
  const delivering = new Set(stages.filter((s) => s.deliver && Math.floor(s.planned_rows) > 0).map((s) => out.get(s.key)));
  return new Set(out.values()).size >= 2 && delivering.size === new Set(out.values()).size ? out : null;
}

export const stagePriceInputs = (stages: ReadonlyArray<PricedStage>, steps?: ReadonlyArray<ContactStep>, options: { withoutDepth?: boolean } = {}): StagePriceInput[] => {
  const items = itemKeysOfStages(stages);
  return stagePriceInputsOf(stages, steps, options).map((input, i) => (items ? { ...input, itemKey: items.get(stages[i].key)!, stageKey: stages[i].key, parentKey: stages[i].parent_key } : input));
};
/**
 * DT-20261212-catalog-cost-drift PR-2 (r2 P0-2): every quote, re-price, edit, approval and funding schedule reads a stage's cost here, so a stage of an endpoint with a declared floor (catalog.ts `QUOTE_FLOOR_IDS`) is priced at the
 * larger of its saved sample and the declared basis (modelPlanner/pricing.ts `declaredFloorRowUsd`). Zero for every other endpoint: their prices do not move.
 */
const stageOwnCostPerRowUsd = (s: PricedStage, withoutDepth: boolean): number => Math.max(depthCostPerRowUsd(s, withoutDepth), declaredFloorRowUsd(s.endpoint_id, s.planned_rows));
const stagePriceInputsOf = (stages: ReadonlyArray<PricedStage>, steps?: ReadonlyArray<ContactStep>, options: { withoutDepth?: boolean } = {}): StagePriceInput[] => stages.map((s) => ({
  rows: s.planned_rows,
  costPerRowUsd: stageOwnCostPerRowUsd(s, options.withoutDepth === true)
    + (steps ?? []).filter((x) => x.stage_key === s.key).reduce((n, x) => n + Math.max(0, x.per_person_usd), 0)
    + (options.withoutDepth !== true && namesAreWritten(s) ? NAMES_STEP_USD_PER_PERSON : 0),
  deliver: s.deliver,
  yield: s.yield_share,
  reviewShare: s.review_share,
  ...(s.replies_of !== undefined ? { codeOnly: true } : {}),
  ...(s.listed_rate ? { listedRate: s.listed_rate } : {}),
  ...(s.execution_funding ? { stageKey: s.key, parentKey: s.parent_key, maxPages: s.max_pages, executionFunding: s.execution_funding } : {}),
  ...(!stageOptionsProvenFree(s) ? { unprovenOptions: true as const } : {}),
}));
/** Every tool a stage's stored recipe may run: its own tool, the recipe's tool and each fallback of the recipe (the scope the worker's source gateway admits). */
export const executableEndpointIdsOf = (s: Pick<PricedStage, "endpoint_id" | "engine">): string[] => [...new Set(
  [s.endpoint_id, s.engine?.endpoint_id, ...(s.engine?.alternatives ?? []).map((a) => a?.endpoint_id)].filter((id): id is string => typeof id === "string" && id !== ""),
)];
/** The tools of a stage's recipe whose zero cost the stored plan does NOT prove: every executable tool other than the stage's own (priced by `measured_cost_per_row_usd`) that `free_option_ids` does not list. Empty: every option is covered. */
export const unprovenOptionIdsOf = (s: Pick<PricedStage, "endpoint_id" | "engine" | "free_option_ids">): string[] => {
  const proven = new Set(Array.isArray(s.free_option_ids) ? s.free_option_ids : []);
  return executableEndpointIdsOf(s).filter((id) => id !== s.endpoint_id && !proven.has(id));
};
/** Every option of the stage's stored recipe is proven free: no sealed paid evidence, every retained alternative counted in the proof, and every other tool listed in `free_option_ids`. */
export const stageOptionsProvenFree = (s: Pick<PricedStage, "endpoint_id" | "engine" | "free_option_ids" | "free_alternatives" | "paid_option_seen">): boolean => {
  if (s.paid_option_seen === true) return false;
  const n = s.engine?.alternatives?.length ?? 0;
  if (n > 0 && s.free_alternatives !== n) return false;
  return unprovenOptionIdsOf(s).length === 0;
};
/**
 * P0-2 (D-0445) as narrowed by D-0458 (Megz 2026-12-04): the stages whose active recipe is paid while THIS stage's paid consent is marked pending. Only a SPLIT stage (it has a real free side) can be pending:
 * a `paid_only` stage runs today's recipe at today's price and approves without a tap (D-0458), and a split stage on its paid side without a pending mark is CODE's cheaper default (D-0456), re-checked by
 * `notCheaperDefaultStages`. Approval refuses while any stage is listed.
 */
export const pendingPaidStages = (plan: Pick<PricedPlan, "stages">): string[] =>
  plan.stages.filter((s) => s.paid_sources !== undefined && s.paid_sources.paid_only !== true && s.paid_sources.on === true && s.paid_consent === "pending").map((s) => s.key);
/** The price numbers the default side is chosen by. */
export type SidePrice = { maxChargePoints: number; reservePoints: number; overCap: boolean };
/** The free side is the default while it is NOT dearer than today's card: below the cap when the paid side is, a lower maximum charge, or the same maximum and a hold no larger (D-0456). */
export const freeSideIsCheaper = (free: SidePrice, paid: SidePrice): boolean =>
  paid.overCap ? true : free.overCap ? false : free.maxChargePoints < paid.maxChargePoints || (free.maxChargePoints === paid.maxChargePoints && free.reservePoints <= paid.reservePoints);
/**
 * THE CHEAPER DEFAULT (D-0456, Megz option A): on every split stage (not `paid_only`) without the customer's paid consent, the side whose plan price is the lower one, stage by stage in plan order with every
 * other stage as it stands: the proven-free side while its price is not above today's card, otherwise today's recipe at today's price (`on`, no consent: it IS today's card). No price formula changes; the
 * caller passes its own pricing (`priceOf`). Only the customer's «use paid sources» (`paid_consent: "given"`) is kept as chosen: it is today's card, never above it. A «free only» click is not kept, so a later
 * count can never leave the free side dearer than today's card. A paid-only stage is never touched. Pure.
 */
export function cheaperPaidSourcesDefault(planIn: PricedPlan, priceOf: (stages: PricedStage[]) => SidePrice): PricedPlan {
  let plan = JSON.parse(JSON.stringify(planIn)) as PricedPlan;
  for (const st of planIn.stages) {
    const sealed = st.paid_sources;
    if (!sealed || sealed.paid_only === true || st.paid_consent === "given") continue;
    const sideAt = (on: boolean): PricedPlan => {
      const next = applyPaidSourcesSide(plan, st.key, on ? sealed.with_paid : sealed.free_only);
      const s = next.stages.find((x) => x.key === st.key)!;
      s.paid_sources = { ...sealed, on };
      delete s.paid_consent;
      return next;
    };
    const free = sideAt(false);
    const paid = sideAt(true);
    plan = freeSideIsCheaper(priceOf(free.stages), priceOf(paid.stages)) ? free : paid;
  }
  return plan;
}
/** The split stages whose stored side is NOT the cheaper default (approval refuses such a plan as changed, D-0456). */
export const notCheaperDefaultStages = (plan: PricedPlan, priceOf: (stages: PricedStage[]) => SidePrice): string[] => {
  const chosen = cheaperPaidSourcesDefault(plan, priceOf);
  return plan.stages.filter((s, i) => s.paid_sources !== undefined && s.paid_sources.on !== chosen.stages[i].paid_sources?.on).map((s) => s.key);
};
/** P0-1 (D-0445): a stage whose stored recipe is the free side is provably free in its FINAL stored form: zero measured cost and every option of the stored recipe proven free. */
export const storedFreeScopeHolds = (s: PricedStage): boolean => Number(s.measured_cost_per_row_usd) === 0 && stageOptionsProvenFree(s);
const parentBindingKeysOf = (s: Pick<PricedStage, "engine">, parent: Pick<PricedStage, "columns">, alternativesOnly = false): string[] =>
  [...(alternativesOnly ? [] : [s.engine?.parent_binding]), ...(s.engine?.alternatives ?? []).map((a) => a?.parent_binding)]
    .map((b) => b?.from).filter((k): k is string => typeof k === "string" && k !== "id" && !parent.columns.some((c) => c.key === k));
/**
 * A STAGE'S PAID SOURCES SIDE APPLIED (A1): a new plan in which the stage runs exactly the sealed side: its alternatives (none: deleted), the three proof fields (each deleted when the side has none), the paging flag,
 * and its PARENT's carry keys = the parent's keys this stage's other side alone needed are dropped (a key another stage, or this stage's own binding, needs stays), the side's own are added. Pure.
 */
export function applyPaidSourcesSide(planIn: PricedPlan, stageKey: string, side: PaidSourcesSide): PricedPlan {
  const plan = JSON.parse(JSON.stringify(planIn)) as PricedPlan;
  const st = plan.stages.find((x) => x.key === stageKey);
  if (!st || !st.engine) return plan;
  const sealed = JSON.parse(JSON.stringify(side)) as PaidSourcesSide;
  if (sealed.alternatives.length > 0) st.engine.alternatives = sealed.alternatives; else delete st.engine.alternatives;
  if (sealed.free_option_ids !== undefined) st.free_option_ids = sealed.free_option_ids; else delete st.free_option_ids;
  if (sealed.free_alternatives !== undefined) st.free_alternatives = sealed.free_alternatives; else delete st.free_alternatives;
  if (sealed.paid_option_seen === true) st.paid_option_seen = true; else delete st.paid_option_seen;
  if (sealed.catalog_paging === true) st.engine.catalog_paging = true; else delete st.engine.catalog_paging;
  const parent = st.parent_key === null ? undefined : plan.stages.find((x) => x.key === st.parent_key);
  if (parent) {
    const sides = st.paid_sources ? [st.paid_sources.free_only, st.paid_sources.with_paid] : [];
    const mine = new Set(sides.flatMap((x) => x.parent_carry_keys ?? []));
    const elsewhere = new Set([
      ...parentBindingKeysOf({ engine: st.engine ? { ...st.engine, alternatives: [] } : undefined }, parent),
      ...plan.stages.filter((x) => x.parent_key === parent.key && x.key !== st.key).flatMap((x) => parentBindingKeysOf(x, parent)),
    ]);
    const next = [...new Set([...(parent.carry_keys ?? []).filter((k) => !mine.has(k) || elsewhere.has(k)), ...(sealed.parent_carry_keys ?? [])])];
    if (next.length > 0) parent.carry_keys = next; else delete parent.carry_keys;
  }
  return plan;
}
/** The side's parent carry keys (A2): the fields of the parent row its alternatives bind to that the parent row does not already keep as a column, its own carry key or the row id. */
export const sideParentCarryKeysOf = (alternatives: NonNullable<EngineSpec["alternatives"]>, parent: Pick<PricedStage, "columns" | "carry_keys"> | undefined): string[] =>
  parent ? [...new Set(parentBindingKeysOf({ engine: { alternatives } as EngineSpec }, parent, true).filter((k) => !(parent.carry_keys ?? []).includes(k)))] : [];

/** The tools a plan SOLD AS PROVIDER-FREE may call (each stage's own tool and its proven-free options); null for any other plan. The worker's gateway refuses every other call before any request or cost. */
export const providerFreeEndpointIdsOf = (plan: Pick<PricedPlan, "stages"> & { price: Pick<PricedPlan["price"], "providerFree"> }): Set<string> | null => {
  if (plan.price.providerFree !== true) return null;
  const ids = new Set<string>();
  for (const s of plan.stages) {
    // a stage whose stored proof does not hold (a forged or edited plan) contributes no tool at all
    if (!(Number(s.measured_cost_per_row_usd) === 0) || !stageOptionsProvenFree(s)) continue;
    for (const id of executableEndpointIdsOf(s)) if (id === s.endpoint_id || (s.free_option_ids ?? []).includes(id)) ids.add(id);
  }
  return ids;
};
/** A delivered stage of decision makers: the Arabic spelling of its people's names is written by one small request (agent/src/namesAr.ts), whose estimate is part of the price (NAMES_STEP_USD_PER_PERSON). The price of the READING alone (the default count of people) leaves it out, like the paid lookups. */
export const namesAreWritten = (s: Pick<PricedStage, "deliver" | "parent_key" | "role_preference">): boolean => s.deliver && s.parent_key !== null && s.role_preference?.role === "manager";
/** The cost per delivered person of a stage read in DEPTH: every page of the depth for each parent (pages x one page's cost) shared by the people asked for each parent; never below the measured cost per row. */
export const depthCostPerRowUsd = (s: PricedStage, withoutDepth = false): number => {
  const pages = Math.floor(Number(s.pages_per_parent ?? 1));
  if (withoutDepth || !(pages > 1) || !(Number(s.page_cost_usd) > 0) || !(Number(s.per_parent_rows) > 0)) return s.measured_cost_per_row_usd;
  return Math.max(s.measured_cost_per_row_usd, (pages * Number(s.page_cost_usd)) / Number(s.per_parent_rows));
};
/** A column that only holds an internal id (the key says so, or its Arabic title is «معرّف …»): never shown to the customer as a column, never a column of its own in the sheet. */
export function isInternalColumn(c: { key: string; title_ar: string }): boolean {
  // the id of the comment a reply answers is a column the customer reads (taskContracts.ts), whatever its title says
  if (c.key === REPLY_TO_KEY) return false;
  return /^(id|uid|pk|guid|parent_id|parent)$/i.test(c.key) || /(^|_)(id|uid|pk|guid)$/i.test(c.key) || /^id_/i.test(c.key) || /معرّ?ف/.test(c.title_ar);
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every string value of a sample row that looks like an id or a link must be present in the evidence the stage cites. */
/**
 * WHY A CITED OUTPUT COULD NOT BE READ (live evaluation, the real planner: plans rejected again and again for yield_from and sample rows, and the planner did not see why). Only the REASON of the same rule is made explicit: what the cited
 * id holds. Nothing is accepted that was refused before.
 */
export function yieldFromDiagnosis(yieldId: string, text: string | null): string {
  if (!yieldId) return "You gave no yield_from: map the rows of the measured page in run_code, return the ARRAY itself, and cite the out_ id it returns.";
  if (!/^out_\d+/.test(yieldId)) return `«${yieldId.slice(0, 40)}» is not an output id: a call id (call_…) is the raw page; cite the out_ id that run_code returned for the mapped rows.`;
  if (text === null) return `«${yieldId}» is not an output of this mission: cite an out_ id that run_code returned in this planning.`;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return `«${yieldId}» is not JSON: run_code must return the array of mapped rows itself.`; }
  if (Array.isArray(parsed)) return parsed.length === 0 ? `«${yieldId}» is an EMPTY array: map the rows of a page that returned rows.` : `«${yieldId}» is an array whose items are not all objects: each item must be one row object keyed by this stage's column keys.`;
  if (parsed && typeof parsed === "object") {
    const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 8);
    // only a list of ROW OBJECTS is offered as the fix (round 52, Z35: an output {keys: [...names], sample: "..."} was answered «return the «keys» array», a list of field names, and the planner lost two more turns)
    const isRowList = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every((x) => x !== null && typeof x === "object" && !Array.isArray(x));
    const arrayKey = keys.find((k) => isRowList((parsed as Record<string, unknown>)[k]));
    return `«${yieldId}» holds a JSON OBJECT (keys: ${keys.join(", ") || "none"}), not an array${arrayKey ? `: return the «${arrayKey}» array itself from run_code (not wrapped in an object) and cite the new out_ id` : ": none of its keys holds a list of row objects; map the rows of the measured page (where its call's answer says: rows_in_code) and return that array itself"}.`;
  }
  return `«${yieldId}» holds a single value, not an array of rows.`;
}

/** Why no sample row could be taken from the outputs a stage cites (see yieldFromDiagnosis). */
export function sampleRowsDiagnosis(ids: ReadonlyArray<string>, evidenceText: (id: string) => string | null): string {
  const outs = ids.filter((x) => x !== "");
  if (outs.length === 0) return "This stage cites no out_ id (measured_by lists only call_ ids, and yield_from is empty).";
  return outs.slice(0, 3).map((id) => yieldFromDiagnosis(id, evidenceText(id))).join(" ");
}

function sampleRowIssues(row: Record<string, unknown>, evidence: string, stageKey: string): string[] {
  const issues: string[] = [];
  for (const [k, v] of Object.entries(row)) {
    const text = typeof v === "number" || typeof v === "string" ? String(v) : "";
    if (!text) continue;
    const isLink = /^https?:\/\//i.test(text);
    const isId = /(^|_)(id|uid|pk)$/i.test(k);
    if ((isLink || isId) && !evidence.includes(text)) issues.push(`stage «${stageKey}»: the sample value ${k}=${text.slice(0, 60)} is not in the saved pages the stage cites (never invent ids or links)`);
  }
  return issues;
}

/** A sentence that promises a language or a topic. */
const CHILD_FILTER_PROMISE = /عربي(?:ة|ا|ًا)?(?![\u0621-\u064A])|بالعربية|باللغة|إنجليزي|انجليزي|الإنجليزية|الانجليزية|متعلق|ذات\s+(?:ال)?صلة|تتعلق|تخص|مطابق|عن\s+(?:ال)?موضوع/;
/** A sentence that says the items are delivered as they are. */
const RAW_STATEMENT = /دون\s+(?:أي\s+)?(?:تصفية|فلترة|تصفيه)|كما\s+(?:هي|يعطيها|يعرضها|تعرضها|يقدمها|تظهر)|بلا\s+(?:تصفية|فلترة)/;

/**
 * THE ITEMS OF A CHILD STAGE ARE DELIVERED RAW, so no sentence of the card may promise a language or a topic for them. A sentence that names the child items (the words of the child stage's title) and promises a language or a topic is refused with the way to fix it:
 * say the language of the PARENTS («الفيديوهات بالعربية») in one sentence and the children in another («التعليقات كما يعطيها المصدر»).
 */
export function childPromiseIssues(sentences: ReadonlyArray<{ where: string; text: string }>, childTitles: ReadonlyArray<string>): string[] {
  if (childTitles.length === 0) return [];
  const childWords = childTitles.flatMap((t) => ownTitleWords(t));
  const issues: string[] = [];
  for (const s of sentences) {
    if (RAW_STATEMENT.test(s.text) || !CHILD_FILTER_PROMISE.test(s.text)) continue;
    const words = s.text.split(/[\s،,.؛:()«»"'؟?!]+/).filter(Boolean);
    if (words.some((w) => childWords.some((c) => sameNounStem(c, w) || sameNounStem(c, w.replace(/^و(?=.{3,})/, ""))))) issues.push(`${s.where}: it promises a language or a topic for the child items (${childTitles.join("، ")}); the child items are delivered exactly as the source gives them, with no language or topic rule. Say the language or the topic of the PARENTS only, in its own sentence, and say of the children only that they come as the source gives them`);
  }
  return issues;
}

/**
 * THE DELIVERED STAGES, THE HEADLINE AND THE TOTAL AGREE (checked on the finished plan, by code, never left to the model):
 *  (1) a stage whose items the customer asked for (`requested`: the counted noun and every per-parent noun of the request) is never an intermediate stage: the plan loop delivers it, this refuses a plan where one slipped through;
 *  (2) the headline sentence the card shows states a count only when that count is in the file: a number equal to the target of an intermediate stage (and of no delivered one) promises items the file does not hold.
 * The card's «المجموع في ملفك» is the sum of the delivered stages' targets (`stagesView`), which is what the price is built on, so with (1) and (2) the three say the same.
 */
export function deliveryConsistencyIssues(stages: ReadonlyArray<Pick<PricedStage, "key" | "title_ar" | "planned_rows" | "deliver">>, summaryAr: string, requested: ReadonlySet<number>): string[] {
  const issues: string[] = [];
  stages.forEach((s, i) => { if (requested.has(i) && !s.deliver) issues.push(`stage «${s.key}» (${s.title_ar}) is an intermediate stage, but the customer asked for its items: they must be delivered in their own sheet (deliver: true)`); });
  const deliveredCounts = new Set(stages.filter((s) => s.deliver).map((s) => s.planned_rows));
  const titles = stages.map((s) => s.title_ar);
  for (const q of countedQuantities(firstSentenceAr(summaryAr), titles)) {
    const hidden = stages.find((s) => !s.deliver && s.planned_rows === q.value);
    if (hidden && !deliveredCounts.has(q.value)) issues.push(`summary_ar promises ${q.value} items of «${hidden.title_ar}», which is an intermediate stage and is not in the customer's file: deliver that stage or leave the count out of the sentence`);
  }
  return issues;
}

/**
 * THE CHECK AND THE PRICE OF A PLAN. When the customer named the people of the companies with no number, the count per company is code's default (quantity.ts); if the plan would then pass the job limit, code tries one person fewer per company, down to one
 * (the limit is never raised, and the number the customer gave is never lowered). The card says which count was used.
 */
export function validateAndPricePlan(input: unknown, lookup: PlanLookup): PlanCheck {
  for (let count = DEFAULT_PEOPLE_PER_PARENT; ; count -= 1) {
    const checked = validateAndPricePlanWith(input, lookup, count);
    if (checked.ok || !checked.lowerImplied || count <= 1) return checked;
  }
}

/** The filters that judge each item by its own fields: the plan's price counts only the measured items that pass them, as the engine will (ingest.ts). The account filter is judged by the sources the plan reads, the government one partly by the model check. */
const PRICED_FILTER_KINDS: ReadonlyArray<StageFilter["kind"]> = ["place", "media", "language", "period", "exclude_replies", "exclude_reposts"];

/** The card's line when the request's language was only guessed and the measured items of the source are in another one: nothing is cut for language, and the customer may still switch the filter on. */
export const languageOffLineAr = (lang: "ar" | "en"): string =>
  `لم نقصر النتائج على اللغة ${lang === "ar" ? "العربية" : "الإنجليزية"}: العينة التي قرأناها من المصدر عن موضوعك كانت بلغة أخرى، فلو قصرناها لما بقي شيء. يمكنك تفعيل خيار اللغة من الخطة إن أردتها وحدها.`;

const EXPLICIT_ANSWER_QUANTITY =
  /^(?:نبدأ\s*ب[ـ\s]*|نبدا\s*ب[ـ\s]*|خلّ?يهم\s*|خلّ?يها\s*|خلّ?ينا\s*|عدد\s*|العدد\s*[:\s]*)([1-9][0-9]{0,2}(?:[,٬][0-9]{3})*|[1-9][0-9]{0,4})(?:\s+(?:فقط|بس))?$/;

const BARE_ANSWER_INTEGER = /^([1-9][0-9]{0,4})$/;

const HAS_ASCII_OR_ARABIC_DECIMAL =
  /[0-9٠-٩۰-۹][.٫][0-9٠-٩۰-۹]|(?<=[0-9٠-٩۰-۹])[,،٬](?![0-9٠-٩۰-۹]{3}(?![0-9٠-٩۰-۹]))[0-9٠-٩۰-۹]/;

/**
 * FINAL count rule for `answerText` when not noun-bound:
 * A. Overrides only via an explicit quantity phrase («نبدأ بـ N», «خليهم N», «عدد N»), allowing trailing «.» «؟» «!» «،» (never decimals).
 * B. A bare number NEVER overrides inside a multi-part reply.
 * C. A whole-reply bare number overrides only when `allowBare === true` (trusted quantity-question flag).
 */
function answerScalarCount(answerText: unknown, allowBare = false): number | null {
  if (typeof answerText !== "string" || !answerText.trim()) return null;

  const ascii = answerText
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const segments = ascii
    .split(/(?<![0-9])[-–—](?![0-9])|(?<![0-9])[,،٬]+|[,،٬]+(?![0-9])|[\r\n]+/)
    .map((s) => s.replace(/[.؟!،]+$/, "").trim())
    .filter(Boolean);
  if (segments.length === 0) return null;

  const explicitMatches: number[] = [];
  for (const seg of segments) {
    if (HAS_ASCII_OR_ARABIC_DECIMAL.test(seg)) continue;
    const m = EXPLICIT_ANSWER_QUANTITY.exec(seg);
    if (!m) continue;
    const n = Number(m[1].replace(/[,٬]/g, ""));
    if (!Number.isInteger(n) || n < 1 || n > AGENT_MAX_DELIVERED_ROWS) return null;
    explicitMatches.push(n);
  }
  if (explicitMatches.length === 1) return explicitMatches[0];
  if (explicitMatches.length > 1) return null;

  if (segments.length === 1 && allowBare && !HAS_ASCII_OR_ARABIC_DECIMAL.test(segments[0])) {
    const m = BARE_ANSWER_INTEGER.exec(segments[0]);
    if (m) {
      const n = Number(m[1]);
      return Number.isInteger(n) && n >= 1 && n <= AGENT_MAX_DELIVERED_ROWS ? n : null;
    }
  }
  return null;
}

function validateAndPricePlanWith(input: unknown, lookup: PlanLookup, impliedCount: number): PlanCheck {
  const issues: string[] = [];
  if (!isRecord(input)) return { ok: false, issues: ["the plan must be an object"] };
  const stagesIn = Array.isArray(input.stages) ? input.stages : [];
  const mediaUnproven: MediaUnproven[] = [];
  const now = lookup.now ?? Date.now();
  // a default language the measured page could not show is left OFF, and the card says so (one line per language)
  const languageOffNotes = new Set<string>();
  if (stagesIn.length < 1 || stagesIn.length > MAX_PLAN_STAGES) return { ok: false, issues: [`a plan has 1 to ${MAX_PLAN_STAGES} stages`] };
  const rawSummary = typeof (input as any)?.summary_ar === "string" ? (input as any).summary_ar : String((input as any)?.summary_ar ?? "");
  const summary = checkCustomerText(impersonalAr(rawSummary), { maxChars: 600 });
  if (summary.issues.length) issues.push(`summary_ar: ${summary.issues.join("; ")}`);

  const keys = new Set<string>();
  const planned = new Map<string, number>();
  const priced: PricedStage[] = [];

  // THE CUSTOMER'S QUANTITY is read by code from their words (the answer to the agent's question wins over the request): it is the target of the stage that counts it
  const refs = stagesIn.map((st, index) => ({ index, title_ar: isRecord(st) ? String(st.title_ar ?? "") : "", deliver: isRecord(st) && st.deliver === true }));
  // ROUND 58: a REVISED request («… تعديل العميل على نفس الطلب: عايز ٣٢ شركة») counts by its latest change that names a quantity, never by the first number of the request it revises (live risk: «٢٠ شركة … خليها ٣٢ شركة» was planned at 20)
  const changedQuantityText = revisionChangesLatestFirst(lookup.requestText).find((c) => bindQuantity(c, refs) !== null);
  const nounBoundAnswer = Boolean(lookup.answerText && !HAS_ASCII_OR_ARABIC_DECIMAL.test(lookup.answerText) && bindQuantity(lookup.answerText, refs));
  const answerBoundCount = lookup.answerText && !nounBoundAnswer ? answerScalarCount(lookup.answerText, lookup.answerForQuantityQuestion === true) : null;
  const quantityText = nounBoundAnswer ? lookup.answerText! : changedQuantityText ?? lookup.requestText ?? "";
  const rawBound0 = quantityText ? bindQuantityDetailed(quantityText, refs) : null;
  const bound0 = answerBoundCount !== null && rawBound0 ? { ...rawBound0, value: answerBoundCount } : rawBound0;
  // «٥ فيديوهات من كل قناة» with three named channels: no total in the words, a count PER NAMED SOURCE; the stage that counts that noun has its sources' count x that number as its target (read by code from the stage's own account filter)
  const accountValuesOf = (st: unknown): number => (isRecord(st) && Array.isArray(st.filters) ? st.filters.filter((f) => isRecord(f) && f.kind === "account" && f.enabled !== false && Array.isArray(f.values)).reduce((n, f) => Math.max(n, (f as { values: unknown[] }).values.length), 0) : 0);
  const perSourceAsk = quantityText && !bound0 ? perSourceQuantities(quantityText)[0] : undefined;
  const perSourceStage = perSourceAsk ? stagesIn.findIndex((st, index) => isRecord(st) && (st.parent_key === null || st.parent_key === undefined || st.parent_key === "") && accountValuesOf(st) > 0 && ownTitleWords(String(st.title_ar ?? "")).some((w) => sameNounStem(w, perSourceAsk.noun!)) && index >= 0) : -1;
  // DT-20261119-05 (F1): when the customer's words say a companies count that the word reader cannot parse (e.g. the dual «شركتين»),
  // the count the planner understood travels with the people hand-over and binds the companies stage (the root with children, else first root).
  // A count read directly from the customer's words (bound0 or per-source) always wins.
  const handed = lookup.understoodPeople?.companies ?? null;
  const rootIndexes = stagesIn.flatMap((st, i) => (isRecord(st) && (st.parent_key === null || st.parent_key === undefined || st.parent_key === "") ? [i] : []));
  const handedStage = handed === null ? -1 : (rootIndexes.find((i) => stagesIn.some((c) => isRecord(c) && c.parent_key === (stagesIn[i] as Record<string, unknown>).key)) ?? rootIndexes[0] ?? -1);
  const bound = bound0 ?? (perSourceAsk && perSourceStage >= 0 ? { index: perSourceStage, value: perSourceAsk.value * accountValuesOf(stagesIn[perSourceStage]), named: true } : null) ?? (handedStage >= 0 ? { index: handedStage, value: handed!, named: false } : null);
  let quantity: PlanQuantity | undefined;
  // DT-20261205-size-one-pr (D-0468): the ONE company list root is priced from the proof only; no proof (or several such roots) is no plan
  const companyRoots = lookup.isCompanyListEndpoint ? rootIndexes.filter((i) => lookup.isCompanyListEndpoint!(String((stagesIn[i] as Record<string, unknown>).endpoint_id ?? ""))) : [];
  if (lookup.countGateActive === true && companyRoots.length > 0 && (companyRoots.length !== 1 || !Number.isSafeInteger(lookup.companyCount) || (lookup.companyCount as number) < 1)) {
    return { ok: false, countUnconfirmed: true, issues: ["count_unconfirmed: the number of companies is not confirmed by the customer yet; do not propose a plan with a companies search; finish, and the customer is asked"] };
  }
  const companyBound = companyRoots.length === 1 && lookup.companyCount !== undefined ? { index: companyRoots[0], value: lookup.companyCount, named: true } : null;
  const companyRootKey = companyBound ? String((stagesIn[companyBound.index] as Record<string, unknown>).key ?? "") : null;
  // what the request asks PER PARENT item (the steps that hang on another step): read by code, never by the model
  // NP-11: the worker's `requestText` is already the customer's request AND the answer to our question (askedTextOf); the answer is the same words, read once (a number per parent read twice is two asks, and no child stage can serve two)
  const askedWords = lookup.answerText && (lookup.requestText ?? "").includes(lookup.answerText) ? (lookup.requestText ?? "") : `${lookup.requestText ?? ""} ${lookup.answerText ?? ""}`;
  const readAsks = perParentQuantities(askedWords, { impliedPerParent: impliedCount });
  const impliedPeopleOffer = lookup.companyOnlyIntent === true && readAsks.some((q) => q.implied === true && (isPeopleNoun(q.noun ?? "") || isPeopleNoun(q.of ?? "")));
  const perParentAsks = (impliedPeopleOffer ? readAsks.filter((q) => !(q.implied === true && (isPeopleNoun(q.noun ?? "") || isPeopleNoun(q.of ?? "")))) : readAsks).filter((q) => !(lookup.plannerDecidedNoPeople === true && q.implied === true));
  if (lookup.understoodPeople) {
    const u = lookup.understoodPeople;
    const peopleIdx = perParentAsks.findIndex((q) => isPeopleNoun(q.noun ?? "") || isPeopleNoun(q.of ?? ""));
    const existing = peopleIdx >= 0 ? perParentAsks[peopleIdx] : null;
    const handedAsk: (typeof perParentAsks)[number] = {
      value: u.per_parent ?? impliedCount,
      noun: existing?.noun ?? u.noun_ar,
      digits: false,
      perEach: true,
      of: existing?.of ?? null,
      parent: existing?.parent ?? u.parent_ar,
      ...(u.per_parent === null ? { implied: true } : {}),
    };
    if (peopleIdx < 0) perParentAsks.push(handedAsk);
    else if (u.per_parent !== null && (!existing || existing.implied === true)) perParentAsks[peopleIdx] = handedAsk;
  }
  /** The implied ask (people of the companies, no number) a child stage of this plan serves: its count is code's default and the card says so. */
  let impliedUsed: { noun: string; parent: string } | null = null;
  // THE STAGES WHOSE ITEMS THE CUSTOMER ASKED FOR (the counted noun and every per-parent noun) ARE DELIVERED, whatever the model marked: only items nobody asked for may be an intermediate stage (checked again below, on the finished plan)
  const stageRefs = stagesIn.map((st, index) => ({ index, title_ar: isRecord(st) ? String(st.title_ar ?? "") : "", parent_key: isRecord(st) && st.parent_key !== null && st.parent_key !== undefined && st.parent_key !== "" ? String(st.parent_key) : null }));
  const requestedStages = new Set<number>([...requestedStageIndexes(quantityText, stageRefs, { impliedPerParent: impliedCount }), ...requestedStageIndexes(askedWords, stageRefs, { impliedPerParent: impliedCount })]);
  /** How much the quantity changed the rows of a stage: the stages that hang on it follow in proportion. */
  const rowScale = new Map<string, number>();

  for (let i = 0; i < stagesIn.length; i += 1) {
    const given = stagesIn[i];
    // THE ITEMS THE CUSTOMER ASKED FOR ARE DELIVERED: «هات ٥ فيديوهات ... ومن كل فيديو ١٠ تعليقات» asks for the videos AND the comments, «ومن كل شركة اتنين من المديرين» for the people; a stage the model kept as an intermediate one is delivered by code
    const raw = isRecord(given) && (requestedStages.has(i) || (bound?.named && bound.index === i)) && given.deliver !== true ? { ...given, deliver: true } : given;
    if (!isRecord(raw)) { issues.push(`stage ${i + 1} is not an object`); continue; }
    const key = String(raw.key ?? "");
    const label = `stage «${key || i + 1}»`;
    if (!KEY_RE.test(key)) { issues.push(`${label}: key must be letters, digits and underscores`); continue; }
    if (keys.has(key)) { issues.push(`${label}: duplicate key`); continue; }
    keys.add(key);

    const title = checkCustomerLabel(raw.title_ar);
    if (title.issues.length) issues.push(`${label} title_ar: ${title.issues.join("; ")}`);
    const how = raw.how_ar === undefined ? null : checkCustomerText(raw.how_ar, { maxChars: 300 });
    if (how && how.issues.length) issues.push(`${label} how_ar: ${how.issues.join("; ")}`);

    const endpointId = String(raw.endpoint_id ?? "");
    const additions = getValidatedAdditions().byId;
    if (additions.has(endpointId)) issues.push(`${label}: the endpoint requires a server-funded recipe`);
    if (isRecord(raw.engine)) {
      const alternatives = Array.isArray(raw.engine.alternatives) ? raw.engine.alternatives : [];
      if ([raw.engine, ...alternatives].some((recipe) => isRecord(recipe) && additions.has(String(recipe.endpoint_id ?? "")))) {
        issues.push(`${label}: the recipe contains an internal or funded endpoint`);
      }
    }

    if (!lookup.endpointAllowed(endpointId)) issues.push(`${label}: the endpoint is not available for this account`);

    const expected = Number(raw.expected_rows);
    if (!Number.isInteger(expected) || expected < 1) issues.push(`${label}: expected_rows must be a whole number of at least 1`);

    const parentKey = raw.parent_key === null || raw.parent_key === undefined || raw.parent_key === "" ? null : String(raw.parent_key);
    let rowsHere = Number.isInteger(expected) ? expected : 0;
    const reasonIn = raw.target_reason_ar === undefined || raw.target_reason_ar === null ? null : checkCustomerText(raw.target_reason_ar, { maxChars: 200 });
    // the quantity: the target IS what the customer asked for; fewer only with a reason the card shows (a sentence with no number: the card states the numbers itself)
    const boundHere = companyBound && companyBound.index === i ? companyBound : bound && bound.index === i ? bound : null;
    if (boundHere && rowsHere >= 1) {
      const requested = boundHere.value;
      const reasonIssues = reasonIn ? [...reasonIn.issues, ...(/[0-9٠-٩]/.test(reasonIn.text) ? ["no number in the reason: the card states the numbers itself"] : [])] : [];
      const shortAllowed = boundHere !== companyBound || lookup.companyShortAllowed === true;
      // D-0468 fix 1 (P0-3): the model's own proposal BELOW the proven companies with no source-shortage reason (omitted, null or blank) is never scaled up to the proof: the customer is asked the count, nothing is priced or held
      if (boundHere === companyBound && lookup.companyShortAllowed === true && rowsHere < requested && (!reasonIn || reasonIn.text.trim() === "")) {
        return { ok: false, countUnconfirmed: true, countShortUnreasoned: true, issues: ["count_unconfirmed: the plan has fewer companies than the confirmed count and no reason; finish, and the customer is asked"] };
      }
      if (rowsHere < requested && reasonIn && reasonIssues.length === 0 && shortAllowed) quantity = { requested, stage_key: key, target: rowsHere, reason_ar: reasonIn.text, source: "request" };
      else {
        // the confirmed companies count is not lowered by a proposal (D-0468 r4a: only the planner's own measured card may price fewer): the stage is scaled to it, with no issue to send back
        if (rowsHere < requested && reasonIn && shortAllowed) issues.push(`${label} target_reason_ar: ${reasonIssues.join("; ")}`);
        if (rowsHere !== requested) rowScale.set(key, requested / rowsHere);
        rowsHere = requested;
        quantity = { requested, stage_key: key, target: requested, source: "request" };
      }
    } else if (reasonIn && reasonIn.issues.length) issues.push(`${label} target_reason_ar: ${reasonIn.issues.join("; ")}`);
    const isChild = parentKey !== null;
    let perHere = Number(raw.per_parent_rows);
    // THE CUSTOMER'S NUMBER PER PARENT («مع كل بوست ١٠ تعليقات») is the stage's per-parent number whatever the model wrote, and the stage's target is parents x that number: every parent is read up to it. The model cannot lower it (the card would promise less
    // than was asked); what the source really gives is told at the end, per parent, from the data.
    const askedPerParent = isChild ? perParentAskFor(perParentAsks, title.text, stagesIn.filter((x) => isRecord(x) && x.parent_key !== null && x.parent_key !== undefined && x.parent_key !== "").length) : null;
    // THE ROLE THE CUSTOMER NAMED among the people of each parent («اتنين من المديرين»): code ranks them by the job title the source gives
    const askedOf = isChild ? perParentAskOf(perParentAsks, title.text, stagesIn.filter((x) => isRecord(x) && x.parent_key !== null && x.parent_key !== undefined && x.parent_key !== "").length) : null;
    const roleOf = askedOf ? roleOfNoun(askedOf.of ?? askedOf.noun) : null;
    if (askedOf?.implied) impliedUsed = { noun: askedOf.noun ?? "", parent: askedOf.parent ?? "" };
    if (parentKey !== null) {
      if (!planned.has(parentKey)) issues.push(`${label}: parent «${parentKey}» must be an EARLIER stage`);

      // D-0468 4: the people of each company are the confirmed number, whatever the proposal or the words say; the stage's rows are rebuilt from it
      const forcedPer = lookup.confirmedPerCompany !== undefined && companyRootKey !== null && parentKey === companyRootKey && isPeopleStage({ parent_key: parentKey, title_ar: title.text, ...(raw.role_preference ? { role_preference: raw.role_preference } : {}), capability: lookup.endpointCapability?.(endpointId) ?? null }) ? lookup.confirmedPerCompany : null;
      const per = forcedPer ?? askedPerParent ?? Number(raw.per_parent_rows);
      perHere = per;
      if (!Number.isInteger(per) || per < 1) issues.push(`${label}: a stage with a parent needs per_parent_rows (a whole number, at least 1)`);
      else if (planned.has(parentKey)) {
        const ceiling = planned.get(parentKey)! * per;
        if ((forcedPer !== null || askedPerParent !== null) && quantity?.stage_key !== key) rowsHere = ceiling;
        // a stage that hangs on a parent whose rows the quantity changed follows it in proportion (never above what the parent can give)
        const ratio = rowScale.get(parentKey);
        if (ratio !== undefined && rowsHere >= 1 && quantity?.stage_key !== key && askedPerParent === null && forcedPer === null) { const scaled = Math.max(1, Math.min(ceiling, Math.round(rowsHere * ratio))); rowScale.set(key, scaled / rowsHere); rowsHere = scaled; }
        if (rowsHere > ceiling) issues.push(`${label}: ${quantity?.stage_key === key ? "the customer asked for" : "expected_rows is"} ${rowsHere}, more than its parent can give (${planned.get(parentKey)} parent rows x ${per} = ${ceiling}); ${quantity?.stage_key === key ? "raise the parent stage's expected_rows or per_parent_rows, or give target_reason_ar (one sentence, no number) when the source cannot give that many" : "lower it"}`);
      }
    }
    planned.set(key, rowsHere);

    const columns = Array.isArray(raw.columns) ? raw.columns : [];
    if (columns.length < 1 || columns.length > MAX_COLUMNS_PER_STAGE) issues.push(`${label}: 1 to ${MAX_COLUMNS_PER_STAGE} columns`);
    const colKeys = new Set<string>();
    const colTitles = new Set<string>();
    const cleanColumns: PlanColumn[] = [];
    for (const c of columns) {
      if (!isRecord(c) || !KEY_RE.test(String(c.key ?? "")) || colKeys.has(String(c.key))) { issues.push(`${label}: every column needs a unique key (letters, digits, underscores)`); continue; }
      colKeys.add(String(c.key));
      // a column given by its KEY ALONE gets its Arabic title from the code when the contract or the field classes know the key (audit G14: the model need not write what the code holds); an unknown key still needs the model's title
      const untitled = c.title_ar === undefined || c.title_ar === null || c.title_ar === "";
      const t = checkCustomerLabel(untitled ? knownColumnTitleAr(String(c.key)) ?? c.title_ar : c.title_ar);
      // (round 51: the real planner left out the title of keys code does not know, «maps_url», and read only «the text is empty»: the reason is now said with the fix; the rule is unchanged)
      if (t.issues.length) issues.push(untitled && knownColumnTitleAr(String(c.key)) === null ? `${label} column «${c.key}»: code has no Arabic title for this key, so give it \`title_ar\` (a short everyday Arabic title, e.g. «رابط الخريطة»), or rename the key to one code knows (link, url, name, rating, …)` : `${label} column «${c.key}»: ${t.issues.join("; ")}`);
      // every row already carries its own id and its parent's id: a column that only repeats an id, or a second column with the same title, is dropped (the sheet is for people to read)
      if (isInternalColumn({ key: String(c.key), title_ar: t.text }) || colTitles.has(t.text)) continue;
      colTitles.add(t.text);
      const kind = CONTACT_KINDS.includes(c.kind as ContactKind) ? (c.kind as ContactKind) : undefined;
      cleanColumns.push({ key: String(c.key), title_ar: t.text, ...(kind ? { kind } : {}) });
    }
    if (cleanColumns.length === 0 && issues.length === 0) issues.push(`${label}: give at least one readable column (an id is not one; every row already carries its own id)`);

    const measuredBy = Array.isArray(raw.measured_by) ? raw.measured_by.map(String) : [];
    const measuredCalls: Array<{ costUsd: number; rows: number }> = [];
    let foundBySearch = false;
    let measuredMs = 0;
    let measuredMsRows = 0;
    let evidence = "";
    // A PEOPLE STAGE PRICED BY AN ESTIMATE (peopleEstimate.ts): code proved the sample of the people sources came back empty; the stage cites no call and is read through one of the estimate's sources
    const estimateOf = lookup.peopleEstimate;
    const estimatedStage = estimateOf !== undefined && raw.deliver === true && isChild && measuredBy.length === 0 && estimateOf.endpointIds.includes(endpointId);
    if (measuredBy.length === 0 && !estimatedStage) issues.push(`${label}: measured_by must cite the calls that measured it (ids returned by treg_call)${estimateOf !== undefined && isChild ? `. The people sources you sampled answered empty: a PEOPLE stage may be given with measured_by [] and no sample_rows, and code then prices it by an estimate, when its endpoint_id is one of ${estimateOf.endpointIds.slice(0, 6).join(", ")}` : ""}`);
    const sourceFields: SourceField[] = [];
    for (const id of measuredBy) {
      const call = lookup.call(id);
      if (call && additions.has(call.endpointId)) {
        issues.push(`${label}: funded calls and internal helpers cannot measure this plan`);
        continue;
      }
      const text = lookup.evidenceText(id);
      if (text) evidence += `\n${text}`;
      if (text && id.startsWith("call_")) for (const f of usefulFieldsOfPage(text)) if (!sourceFields.some((x) => x.cls === f.cls)) sourceFields.push(f);
      if (!call) { if (text === null) issues.push(`${label}: «${id}» is not a call or output of this mission`); continue; }
      if (call.endpointId !== endpointId) { issues.push(`${label}: call «${id}» measured another source than the stage uses`); continue; }
      if (!call.ok || call.rows <= 0) { issues.push(`${label}: call «${id}» returned no rows; it cannot measure the cost`); continue; }
      measuredCalls.push({ costUsd: call.costUsd, rows: call.rows });
      if (searchQueryOf(call.params) !== null) foundBySearch = true;
      if (typeof call.durationMs === "number" && call.durationMs > 0) { measuredMs += call.durationMs; measuredMsRows += call.rows; }
    }
    const costPerRow = estimatedStage ? estimateOf!.costPerPersonUsd : measuredCostPerRowUsd(measuredCalls);
    if (estimatedStage) { /* the estimate is the cost of this stage's rows: nothing was measured and nothing is claimed as measured */ }
    else if (measuredCalls.length === 0 || costPerRow === null) issues.push(`${label}: no measured call with rows and a recorded charge`);
    else if (!(costPerRow > 0)) issues.push(`${label}: the measured charge is zero, so no price can be built on it; measure with a call that was charged`);

    // EVERY USEFUL FIELD THE SOURCE GIVES stays in the file: a date, an author, a link, the counts (likes, replies, shares, views) that the saved page carries must each have a column (the agent maps them in its code)
    if (raw.deliver === true) {
      // THE GENERIC RULE covers the classes of any item; a company's or a place's contact fields (phone, address, e-mail, review count) are the CONTRACT's (taskContracts.ts), asked only of the stages it names
      const missing = uncoveredFields(sourceFields.filter((f) => !CONTRACT_ONLY_CLASSES.includes(f.cls)), cleanColumns);
      const stageKind: SourceStageKind = !isChild && isCompanyStage({ title_ar: title.text, ...(lookup.noRelevance === true && lookup.endpointCapability ? { capability: lookup.endpointCapability(endpointId) } : {}) }) ? "company" : !isChild && isPlaceSource(endpointId, lookup.endpointCapability) ? "place" : "other";
      issues.push(...contractIssuesFor({ key, columns: cleanColumns }, sourceFields, stageKind));
      if (missing.length > 0) issues.push(`${label}: the source gives fields the customer would want in the file that no column holds: ${missing.map((f) => `${FIELD_LABEL_AR[f.cls]} (${f.path})`).join(", ")}. Add a column for each (map it in your run_code and give it an Arabic title like «${FIELD_LABEL_AR[missing[0].cls]}»): the file keeps every useful field of the source`);
    }
    // (a delivered PEOPLE stage is exempt: the e-mail and phone columns and their finder steps are added to it by code, contactFinders.ts)
    if (lookup.isContactSource?.(endpointId) && !cleanColumns.some((c) => c.kind !== undefined) && !(raw.deliver === true && isPeopleStage({ parent_key: parentKey, title_ar: title.text, ...(lookup.noRelevance === true && lookup.endpointCapability ? { capability: lookup.endpointCapability(endpointId) } : {}), ...(isRecord(raw.role_preference) ? { role_preference: raw.role_preference } : {}) }))) issues.push(`${label}: a contact stage must mark its e-mail / phone columns with kind "work_email" or "phone" (their values are verified by code: a verified value fills the cell and an unverified one leaves it EMPTY; a row that is a named person is delivered either way, only a row that is nothing but an address with none verified is not delivered or charged)${parentKey === null ? `. Add the source's e-mail / phone field as a column with that kind; or, when the customer wants the people's names and roles at companies, plan the companies first and this stage under them (parent_key: the companies' stage), and code adds the e-mail and phone finder steps itself` : ""}`);
    // THE SAMPLE ROWS the model omitted are the first rows of the output it cites (`yield_from`, else a cited output), kept by the relevance rule when there is one (audit G14: they were always copies of rows the code already reads)
    let samples = Array.isArray(raw.sample_rows) ? raw.sample_rows : [];
    const sampleSourceIds = [String(raw.yield_from ?? ""), ...(Array.isArray(raw.measured_by) ? raw.measured_by.map(String) : [])].filter((x) => /^out_\d+/.test(x));
    let samplesDerived = false;
    // an estimated stage was never read: no row of it is shown as a sample, whatever the model wrote
    if (estimatedStage) samples = [];
    if (samples.length === 0 && !estimatedStage) {
      for (const id of sampleSourceIds) {
        const text = lookup.evidenceText(id);
        if (!text) continue;
        try { const parsed = JSON.parse(text) as unknown; if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isRecord)) { samples = (parsed as Array<Record<string, unknown>>).slice(0, MAX_SAMPLE_ROWS_PER_STAGE); samplesDerived = true; break; } } catch { /* the next output */ }
      }
    }
    if (samples.length > MAX_SAMPLE_ROWS_PER_STAGE) issues.push(`${label}: 1 to ${MAX_SAMPLE_ROWS_PER_STAGE} sample_rows, rows you really saw (you gave ${samples.length})`);
    else if (samples.length < 1 && !estimatedStage) issues.push(`${label}: 1 to ${MAX_SAMPLE_ROWS_PER_STAGE} sample_rows, rows you really saw. Either write them, or cite in yield_from (or measured_by) the out_ id of a run_code output that is a JSON ARRAY of the mapped rows: code then takes the samples from it. ${sampleRowsDiagnosis(sampleSourceIds, lookup.evidenceText)}`);
    for (const s of samples) {
      if (!isRecord(s)) { issues.push(`${label}: a sample row must be an object`); continue; }
      if (evidence && !samplesDerived) issues.push(...sampleRowIssues(s, evidence, key));
    }

    // THE ENTITY STAGES (companies, restaurants, places, people, accounts): the place the card names is enforced from the items' fields, and a COMPANY stage whose request names a sector needs a relevance rule that checks the kind of entity
    const entityStage = raw.deliver === true && !isChild && isEntityStage({ title_ar: title.text });
    const companyStage = entityStage && isCompanyStage({ title_ar: title.text, ...(lookup.noRelevance === true && lookup.endpointCapability ? { capability: lookup.endpointCapability(endpointId) } : {}) });
    const requestWords = `${lookup.requestText ?? ""} ${lookup.answerText ?? ""}`;
    const sectorText = lookup.answerIsCountReply === true ? (lookup.requestOnlyText ?? lookup.requestText ?? "") : requestWords;

    // RELEVANCE: a stage whose rows were FOUND by a text search must say what «matching» means, and the share of the sample that matches is computed here, by code, from the rows the agent cites
    let relevance: RelevanceSpec | undefined;
    let yieldRows: Array<Record<string, unknown>> | null = null;
    let yieldShare = 1;
    let reviewShare = 0;
    let sampleExamined = 0;
    let sampleMatching = 0;
    // THE ITEMS OF A CHILD STAGE ARE RAW (childItems.ts): the topic rule is the PARENT's; a relevance rule given on a child stage is not applied and does not touch its price
    if (raw.relevance !== undefined && raw.relevance !== null && !isChild) {
      const checkedRel = validateRelevanceSpec(raw.relevance, cleanColumns.map((c) => c.key));
      if (!checkedRel.ok) issues.push(...checkedRel.issues.map((m) => `${label}: ${m}`));
      else {
        // a COMPANY stage's terms are the sector in Arabic AND English with the request's frame words taken out (entities.ts): the model's own list is kept, never trusted alone
        // (round 51, live evaluation Z30: an APP of a store search is an entity named by its title, as a company is; read as text it was «mention_only» and every app was refused. The rule's terms are the model's, unchanged; an app
        // whose name carries no term goes to the model check, never straight to delivery)
        const appStage = !isChild && /^(?:google-play|app-store)\.search\.apps$/.test(String(lookup.endpointCapability?.(endpointId) ?? ""));
        relevance = companyStage ? { ...checkedRel.spec, entity: true, terms: companyRuleTerms(checkedRel.spec.terms, sectorText) } : appStage ? { ...checkedRel.spec, entity: true } : checkedRel.spec;
        const yieldId = String(raw.yield_from ?? "");
        const yieldText = yieldId ? lookup.evidenceText(yieldId) : null;
        let sampleRows: Array<Record<string, unknown>> | null = null;
        if (yieldText) { try { const parsed = JSON.parse(yieldText) as unknown; if (Array.isArray(parsed) && parsed.every(isRecord)) sampleRows = parsed as Array<Record<string, unknown>>; } catch { sampleRows = null; } }
        if (!sampleRows || sampleRows.length < 1) issues.push(`${label}: yield_from must be the id of a run_code output (out_0001 ...) that holds an ARRAY of ALL the rows of the page you measured, mapped to this stage's columns (so the code can count how many match; never only the best rows). ${yieldFromDiagnosis(yieldId, yieldText)}`);
        else {
          yieldRows = sampleRows;
          const { counts } = classifyRows(relevance, sampleRows);
          sampleExamined = counts.examined;
          sampleMatching = counts.match;
          // DT-20261212 Bushehr PR-1 (D-0574): a definite zero (rows examined, none matching, none to review) is refused in every mode, the test mode without relevance included: it can never be priced at the 0.02 floor
          if (matchVerdictOf({ examined: counts.examined, matching: counts.match, review: counts.review }).kind === "definite_zero" || (counts.match + counts.review === 0 && !lookup.noRelevance)) issues.push(`${label}: none of the ${counts.examined} rows of the sample matches your relevance rule (${Object.entries(counts.excluded).map(([k, v]) => `${k}: ${v}`).join(", ")}); fix the rule, sample another source or another query, or finish with cannot_serve`);
          // the price rests on the cost per MATCHING row: matching rows count fully, uncertain ones (reviewed by the model, about half pass) count half
          yieldShare = Math.min(1, Math.max(0.02, (counts.match + 0.5 * counts.review) / counts.examined));
          reviewShare = counts.review / counts.examined;
          // sample rows derived by code are the first rows that MATCH the stage's own rule
          if (samplesDerived) samples = sampleRows.filter((r) => classifyRows(relevance!, [r]).counts.match === 1).slice(0, MAX_SAMPLE_ROWS_PER_STAGE);
          const bad = samples.filter(isRecord).filter((r) => classifyRows(relevance!, [r]).counts.match !== 1);
          if (bad.length && !lookup.noRelevance) issues.push(`${label}: ${bad.length} of your sample_rows do not match your own relevance rule; show only rows that match`);
        }
      }
    } else if (companyStage && requestNamesSector(sectorText) && cleanColumns.length > 0) {
      // THE KIND OF COMPANY IS CHECKED EVEN WHEN THE MODEL GAVE NO RULE (the customer asked for a sector, and a source that lists companies by country returns exhibitions and other trades too): code builds the rule from the request's own words, over the
      // name and description columns; a company it cannot place in the sector, or that looks like an event or a publication, goes to the model check, never straight to delivery
      // the answer to our COUNT question («موافق», «٧ شركات») is no sector word: the sector is read from the request alone (state flag, never a word list)
      const words = sectorWordsOf(sectorText).slice(0, 4);
      const named = cleanColumns.filter((c) => /name|title|desc|about|industry|sector|summary|text|company/i.test(c.key)).map((c) => c.key).slice(0, 3);
      relevance = { subject_ar: `شركات ${words.slice(0, 3).join(" ")}`, terms: [...new Set(words.flatMap((w) => [w, w.replace(/ات$/, "ة"), ...sectorEnglishWords(w)]))].slice(0, 14), text_columns: named.length > 0 ? named : [cleanColumns[0].key], min_own_words: 0, review: true, entity: true };
    } else if (foundBySearch && raw.deliver === true && !isChild && !lookup.noRelevance) {
      issues.push(`${label}: its rows were found by a text search, so it needs \`relevance\` (subject_ar, terms, context_terms, exclude_terms, text_columns) and \`yield_from\`: code keeps only the rows that are ABOUT what the customer asked and charges only for those`);
    }

    // WHAT THE CARD PROMISES ABOUT THE ITEMS is a filter in code: its fields are found by code from what the mapping gives (the measured rows, the columns, the relevance text columns); a filter nothing can enforce is refused
    const declared = parseFilters(raw.filters, label);
    issues.push(...declared.issues);
    // a language or a place filter given on a child stage is not applied (the items are delivered as the source gives them)
    if (isChild) declared.filters = declared.filters.filter((f) => !CHILD_RAW_FILTER_KINDS.includes(f.kind));
    const mappedKeys = [...new Set([...(yieldRows ?? []).flatMap((r) => Object.keys(r)), ...samples.filter(isRecord).flatMap((r) => Object.keys(r))])];
    const fields = findFilterFields({ mappedKeys, columnKeys: cleanColumns.map((c) => c.key), textColumns: relevance?.text_columns, columnTitles: Object.fromEntries(cleanColumns.map((c) => [c.key, c.title_ar])) });
    // THE ONE LANGUAGE RULE: the request's language is the default language of the items of every text stage (tweets, posts, comments, reviews); a language filter the plan already switched on is the plan's own choice
    const requestLang = raw.deliver === true && !isChild && isTextItemStage({ title_ar: title.text }) && (fields.lang || fields.text) ? defaultLanguageOf(lookup.requestText, lookup.answerText) : null;
    const declaredWithLanguage = requestLang && !declared.filters.some((f) => f.kind === "language" && isEnabled(f))
      ? [...declared.filters.filter((f) => f.kind !== "language"), { kind: "language" as const, lang: requestLang }]
      : declared.filters;
    // A DEFAULT IS NOT AN ASK (live, Nov 9 2026: an Arabic request for Reddit posts about the greenwashing of Arab companies; the search was English, every item was English, the default «Arabic only» removed them all after the customer paid and waited).
    // The request's language is only a guess at the content's language unless the customer SAYS it («بالعربي», «باللغة العربية», «عربي فقط»: requestConditions.ts, deliberately strict: «الشركات العربية» names companies, not a language).
    // A guessed language (code's default, or the planner repeating it) stays on only when the measured page shows items in it; otherwise it is left OFF, the customer reads why on the card and may switch it on.
    const languageAsked = conditionsOfRequest(`${lookup.requestText ?? ""} ${lookup.answerText ?? ""}`).includes("language");
    const guessedLanguage = requestLang !== null && !languageAsked ? declaredWithLanguage.find((f) => f.kind === "language" && isEnabled(f) && f.lang === requestLang) : undefined;
    // GOVERNMENT BODIES: a request (or a card sentence) that leaves them out is a filter of the stage, applied from the website's suffix and the name (government.ts); never only a promise
    const wantsNoGovernment = entityStage && excludesGovernment(`${lookup.requestText ?? ""} ${lookup.answerText ?? ""}`);
    const declaredFull = wantsNoGovernment && !declaredWithLanguage.some((f) => f.kind === "exclude_government" && isEnabled(f))
      ? [...declaredWithLanguage.filter((f) => f.kind !== "exclude_government"), { kind: "exclude_government" as const }]
      : declaredWithLanguage;
    // A CARD NEVER PROMISES A KIND OF ITEM THE SAMPLES DID NOT PROVE: the request counts videos (or images) and this stage lists the posts of a platform by a source whose own kind is not the media: the proof is a filter of the stage (mediaProof.ts), found by code
    const askedMedia = !isChild && parentKey === null && lookup.endpointCapability ? requestedMedia(requestWords) : null;
    const mediaStage = askedMedia !== null && !isMediaCapability(lookup.endpointCapability?.(endpointId), askedMedia) && (askedMedia === "video" ? /فيديو|ريل|مقطع|reel|video/i : /صور|image|photo/i).test(`${title.text} ${requestWords.slice(0, 400)}`) && (stagesIn.filter((x) => isRecord(x) && (x.parent_key === null || x.parent_key === undefined || x.parent_key === "")).length === 1 || (askedMedia === "video" ? /فيديو|ريل|مقطع/.test(title.text) : /صور/.test(title.text)));
    // the proof is in the MAPPED items (a video / reel field, a video address: the filter enforces it on every item) or the mapping itself kept only the items the measured page proves (its code dropped the rest): both are proof; neither is refused with the guidance
    let mediaKeepsOnlyProven = false;
    if (mediaStage && !fields.mediaFields[askedMedia!].some((k) => keySaysMedia(askedMedia!, k))) {
      const pages = measuredBy.map((id) => lookup.evidenceText(id));
      const raw = rawMediaProof(askedMedia!, pages);
      const mappedCount = (yieldRows ?? samples.filter(isRecord)).length;
      mediaKeepsOnlyProven = raw.proven > 0 && mappedCount > 0 && mappedCount <= raw.proven;
    }
    // NO MAPPED FIELD CAN PROVE IT: the filter cannot be enforced, so it is not added; the planner is sent to the media sources first (tools.ts), the card says so only after that
    const mediaNoField = mediaStage && !mediaKeepsOnlyProven && !fields.mediaFields[askedMedia!].some((k) => keySaysMedia(askedMedia!, k));
    if (mediaNoField) mediaUnproven.push({ stage_key: key, endpoint_id: endpointId, media: askedMedia!, why: "no_field" });
    const declaredMedia = mediaStage && !mediaKeepsOnlyProven && !mediaNoField && !declaredFull.some((f) => f.kind === "media" && isEnabled(f))
      ? [...declaredFull.filter((f) => f.kind !== "media"), { kind: "media" as const, media: askedMedia! }]
      : declaredFull;
    const resolvedAll = resolveFilters(declaredMedia, fields, label);
    issues.push(...resolvedAll.issues);
    const resolvedBase = { ...resolvedAll, filters: isChild ? resolvedAll.filters.filter((f) => !CHILD_RAW_FILTER_KINDS.includes(f.kind)) : resolvedAll.filters };
    // PLACE AND COUNTRY ARE ENFORCED: a place filter reads evidence from the mapped fields (country, city, address, website domain, phone prefix); an entity stage whose request names a place gets the filter from the request itself, and with no field that can carry
    // the evidence the plan is refused (the card must never promise a place no code can check)
    const askedPlaces = entityStage ? placesInText(requestWords) : [];
    const placeFilters = resolvedBase.filters.filter((f) => f.kind === "place" && isEnabled(f));
    let filtersOut = resolvedBase.filters;
    if (askedPlaces.length > 0 || placeFilters.length > 0) {
      const named = askedPlaces.length > 0 ? askedPlaces : placeFilters.flatMap((f) => (f.places && f.places.length > 0 ? f.places : placeKeysOfValues(f.values ?? [])).map((k) => placeEntry(k)).filter((e): e is NonNullable<typeof e> => e !== null));
      const keys = [...new Set(named.map((e) => e.key))].filter((k) => placeEntry(k));
      if (keys.length > 0) {
        if (fields.placeFields.length === 0) issues.push(`${label}: the card promises items in ${placeLabelsAr(named).join(", ")}, so every item must carry evidence of it from a mapped field (country, city, address, website domain or phone number); the mapping gives none. Map such a field in your run_code on every row, or finish with cannot_serve if the source has none`);
        else {
          const existing = filtersOut.find((f) => f.kind === "place");
          const placeFilter: StageFilter = { ...(existing ?? { kind: "place" as const }), kind: "place", field: existing?.field ?? fields.place ?? fields.placeFields[0], fields: fields.placeFields, places: keys, values: placeLabelsAr(named) };
          delete placeFilter.enabled;
          filtersOut = [...filtersOut.filter((f) => f.kind !== "place"), placeFilter];
        }
      }
    }
    let resolvedFilters = filtersOut;
    // the guessed language against the measured page (the topic's items when a relevance rule chooses them): no item in that language, the filter is switched off and the card says so
    if (guessedLanguage) {
      const page = yieldRows ?? samples.filter(isRecord);
      const onTopic = relevance && page.length > 0 ? page.filter((r) => { const c = classifyRows(relevance!, [r]).counts; return c.match + c.review > 0; }) : page;
      const judged = onTopic.length > 0 ? onTopic : page;
      const langF = resolvedFilters.find((f) => f.kind === "language" && isEnabled(f));
      if (langF && judged.length > 0) {
        const textKey = textKeyOf({ relevance, columns: cleanColumns, filters: [langF] }, Object.keys(judged[0] ?? {}));
        if (!judged.some((r) => filterVerdict([langF], r, { textKey, now }) === null)) {
          resolvedFilters = resolvedFilters.map((f) => (f === langF ? { ...f, enabled: false } : f));
          languageOffNotes.add(languageOffLineAr(langF.lang === "en" ? "en" : "ar"));
        }
      }
    }
    const resolved = { ...resolvedBase, filters: resolvedFilters };
    // THE PRICE RESTS ON THE ITEMS THAT PASS EVERY FILTER CODE APPLIES TO THE ITEM, exactly as the engine will (ingest.ts) and as the editor recounts it (planEdit.ts): the place, the media, the language, the period, replies and reposts.
    // Live, Nov 9 2026: the language and the period were left out here, so a card promised 9 rows from a page those two filters emptied; the run then read 250 items and delivered none.
    const pricedFilters = resolved.filters.filter((f) => isEnabled(f) && PRICED_FILTER_KINDS.includes(f.kind));
    if (relevance && yieldRows && yieldRows.length > 0 && pricedFilters.length > 0) {
      const textKey = textKeyOf({ relevance, columns: cleanColumns, filters: pricedFilters }, Object.keys(yieldRows[0] ?? {}));
      const verdicts = yieldRows.map((r) => filterVerdict(pricedFilters, r, { textKey, now, cairoDays: true }));
      const passing = yieldRows.filter((_, i) => verdicts[i] === null);
      if (passing.length === 0) {
        const mediaF = pricedFilters.find((f) => f.kind === "media");
        const placeOnly = pricedFilters.filter((f) => f.kind === "place");
        // the media alone empties the page when every other filter keeps at least one item of it
        const others = pricedFilters.filter((f) => f.kind !== "media");
        const mediaAlone = mediaF !== undefined && placeOnly.length === 0 && (others.length === 0 || yieldRows.some((r) => filterVerdict(others, r, { textKey, now, cairoDays: true }) === null));
        // THE SAMPLE PROVES NO VIDEO (live: the card promised videos from a post search whose sampled posts carried none that the mapping could show): said before the card, so the customer is never asked to approve what no sample showed
        const why = new Map<string, number>();
        for (const v of verdicts) if (v) why.set(v, (why.get(v) ?? 0) + 1);
        if (mediaAlone) mediaUnproven.push({ stage_key: key, endpoint_id: endpointId, media: mediaF.media ?? "video", why: "no_proof" });
        else if (placeOnly.length > 0 && [...why.keys()].every((k) => k === "filter_place" || k === "filter_media")) issues.push(`${label}: none of the ${yieldRows.length} items of your measured page carries evidence of ${placeOnly.flatMap((f) => f.values ?? []).join("، ")}${mediaF ? " together with the media the card promises" : ""} in a mapped field; map the country, city, address, website or phone field of every item, or sample a source that gives one`);
        else {
          issues.push(`${label}: none of the ${yieldRows.length} items of your measured page passes the stage's filters (${[...why].map(([k, n]) => `${k}: ${n}`).join(", ")}), so the run would deliver nothing; sample again with a query or a sort that reaches them (the period's dates, the language's own words), sample another source, or finish with cannot_serve`);
        }
      }
      // a sample that proves no media leaves the price as the topic share made it (the filter still keeps only proven items, and only what is delivered is charged)
      if (passing.length > 0 || !pricedFilters.every((f) => f.kind === "media")) {
        const after = classifyRows(relevance, passing).counts;
        // DT-20261212 Bushehr PR-1 (D-0574): items pass the filters but none of them is on the subject (none matching, none to review): the run would deliver nothing, never priced at the 0.02 floor
        if (passing.length > 0 && matchVerdictOf({ examined: yieldRows.length, matching: after.match, review: after.review }).kind === "definite_zero") issues.push(`${label}: none of the ${passing.length} items of your measured page that pass the stage's filters matches your relevance rule, so the run would deliver nothing; sample again with a query or a sort that reaches them, sample another source, or finish with cannot_serve`);
        sampleMatching = after.match;
        yieldShare = Math.min(1, Math.max(0.02, (after.match + 0.5 * after.review) / yieldRows.length));
        reviewShare = after.review / yieldRows.length;
      }
    }

    // A PEOPLE STAGE IS KNOWN BY ITS TOOL, NOT BY ITS TITLE (rule 9; D-0086): a stage whose catalog capability is a people-of-company capability carries it, so the contact steps and the contact check never depend on the model's wording of the title
    const peopleCapability = parentKey !== null ? (lookup.endpointCapability?.(endpointId) ?? null) : null;
    priced.push({
      key, title_ar: title.text, endpoint_id: endpointId, expected_rows: rowsHere, parent_key: parentKey,
      ...(peopleCapability !== null && stageKindByCapability(peopleCapability) === "people" && !isPeopleStage({ parent_key: parentKey, title_ar: title.text, ...(raw.role_preference ? { role_preference: true } : {}) }) ? { capability: peopleCapability } : {}),
      ...(parentKey !== null ? { per_parent_rows: perHere } : {}),
      ...(roleOf ? { role_preference: { role: roleOf.key } } : {}),
      ...(parentKey !== null && roleOf?.key === "manager" && raw.deliver === true && measuredCalls.length > 0 ? { pages_per_parent: AGENT_PEOPLE_PAGES_DEFAULT, page_cost_usd: measuredCalls.reduce((n, c) => n + Math.max(0, c.costUsd), 0) / measuredCalls.length } : {}),
      deliver: raw.deliver === true, columns: cleanColumns, sample_rows: samples.filter(isRecord).slice(0, MAX_SAMPLE_ROWS_PER_STAGE),
      measured_by: measuredBy, ...(how ? { how_ar: how.text } : {}),
      planned_rows: rowsHere, measured_cost_per_row_usd: costPerRow ?? 0, measured_from_calls: measuredBy,
      ...(estimatedStage ? { estimated: true as const } : {}),
      ...(measuredMsRows > 0 ? { measured_ms_per_row: Math.round(measuredMs / measuredMsRows) } : {}),
      ...(relevance ? { relevance, yield_share: yieldShare, review_share: reviewShare, sample_examined: sampleExamined, sample_matching: sampleMatching, ...(typeof raw.yield_from === "string" && raw.yield_from ? { yield_from: raw.yield_from } : {}) } : {}),
      ...(resolved.filters.length ? { filters: resolved.filters } : {}),
    });
  }

  if (!priced.some((s) => s.deliver)) issues.push("at least one stage must be delivered: set `deliver: true` on every stage whose rows the customer receives (a stage with no `deliver` field is not delivered)");
  // A STEP THE CUSTOMER ASKED FOR THAT THE PLAN DOES NOT HAVE is never dropped silently («ومن كل شركة اتنين من المديرين» with a plan of companies only): the plan carries it as a stage, or says which step it leaves out and why, and the card shows that
  // BEFORE the customer approves. A per-parent number whose noun is the noun of a top-level stage is a split of that stage's total («١٠ تغريدات لكل لاعب»), not a step of its own.
  const topTitles = priced.filter((s) => s.parent_key === null).map((s) => s.title_ar);
  // NP-11: the people of the companies are served by a delivered PEOPLE stage under the companies (found by the catalog's capability or the stage's role, never by a word of its title: our own count question prints the label «شخص»);
  // one people stage serves one people ask
  const peopleStageCount = priced.filter((s) => s.deliver && isPeopleStage({ parent_key: s.parent_key, title_ar: s.title_ar, ...(s.role_preference ? { role_preference: s.role_preference } : {}), capability: lookup.endpointCapability?.(s.endpoint_id) ?? null })).length;
  const stepAsks = perParentAsks.filter((q) => !topTitles.some((t) => ownTitleWords(t).some((w) => sameNounStem(w, q.noun!))));
  const isPeopleAsk = (q: { noun?: string | null; of?: string | null }): boolean => isPeopleNoun(q.noun ?? "") || isPeopleNoun(q.of ?? "");
  const unservedByTitle = unservedPerParentAsks(stepAsks, priced.filter((s) => s.parent_key !== null).map((s) => s.title_ar));
  // a people stage that already serves a people ask (by its title, or as the one child of the one ask) is not left over for another
  let peopleStagesLeft = peopleStageCount - stepAsks.filter((q) => isPeopleAsk(q) && !unservedByTitle.includes(q)).length;
  // (the rule above runs on ALL the asks first: serving a people ask must not leave one other ask alone with one child stage, which the «one child, one ask» rule would then serve)
  const missingAsks = unservedByTitle.filter((q) => {
    if (peopleStagesLeft > 0 && isPeopleAsk(q)) { peopleStagesLeft -= 1; return false; }
    return true;
  });
  const unserved: UnservedStep[] = [];
  const confirmedParts = lookup.confirmedUnavailable ?? [];
  const usedParts = new Set<number>();
  if (missingAsks.length > 0) {
    const given = Array.isArray(input.unserved_steps) ? input.unserved_steps : [];
    const parentNoun = itemNounOf(topTitles[0] ?? "").singular;
    missingAsks.forEach((q, i) => {
      const what = `${q.noun} لكل ${parentNoun}`;
      const g = isRecord(given[i]) ? given[i] : null;
      // the planner's confirmed part that names this step's noun (the customer's own noun, never a word list): it replaces the model's free reason, and the guards below still decide
      const partAt = confirmedParts.findIndex((p, k) => !usedParts.has(k) && p.what_ar.split(/\s+/).some((w) => w.length >= 3 && sameNounStem(w, q.noun!)));
      const confirmed = partAt >= 0 ? confirmedParts[partAt] : null;
      if (confirmed) usedParts.add(partAt);
      const reason = confirmed ? { text: confirmed.reason_ar, issues: [] as string[] } : g && g.reason_ar !== undefined ? checkCustomerText(g.reason_ar, { maxChars: 200 }) : null;
      if (reason && lookup.peopleEstimate !== undefined && isPeopleNoun(q.noun ?? "")) {
        issues.push(`the step «${what}» is priced by an ESTIMATE and cannot be declared unserved: the people sources you sampled answered empty and the catalog still has sources for it. Add the people stage (parent_key = the companies' stage, deliver true, per_parent_rows ${q.value}) with measured_by [] and no sample_rows, endpoint_id one of ${lookup.peopleEstimate.endpointIds.slice(0, 6).join(", ")}, and drop unserved_steps for it`);
        return;
      }
      // A STEP THE CATALOG CAN SERVE IS NOT «UNSERVED»: the model's «no source gives it» is accepted only after it really tried the sources the catalog has for that step and none gave rows (live: the managers of a company were declared unserved
      // while four people sources take a company's website)
      const serving = lookup.childStepSources?.(q.noun!) ?? [];
      if (serving.length > 0) {
        const called = lookup.endpointsCalled?.() ?? new Map<string, { rows: number }>();
        const tried = serving.filter((s) => called.has(s.id));
        const working = tried.filter((s) => (called.get(s.id)?.rows ?? 0) > 0);
        if (working.length > 0) {
          const savedByEp = lookup.savedCallsByEndpoint?.();
          const rankedSaved = working.flatMap((s) => {
            const rowsForEp = savedByEp?.get(s.id);
            if (rowsForEp && rowsForEp.length > 0) return rowsForEp.map((c) => ({ endpointId: s.id, ...c }));
            return [{ endpointId: s.id, callId: "", rows: called.get(s.id)?.rows ?? 0 }];
          }).sort((a, b) => Number(Boolean(b.linkedToParent)) - Number(Boolean(a.linkedToParent)) || (b.linkScore ?? 0) - (a.linkScore ?? 0) || b.rows - a.rows);
          const best = rankedSaved[0];
          const firstSaved = rankedSaved.find((x) => x.callId)?.callId;
          const rowPathHint = best?.rowPath ?? (firstSaved ? `inputs.${firstSaved}` : undefined);
          const rootStage = priced.find((st) => st.parent_key === null) ?? priced[0];
          const parentKey = best?.parentKey || (typeof rootStage?.key === "string" && rootStage.key ? rootStage.key : "companies");
          const savedEntries = rankedSaved.map((c) => `${c.callId || c.endpointId} (${c.endpointId}, ${c.rows} rows${c.rowPath ? `, path ${c.rowPath}` : ""}${c.linkedToParent ? ", linked" : ""})`);
          const role = roleOfNoun(q.of ?? q.noun);
          const roleHint = best?.roleNote || (role ? `; role criteria: rank matching ${role.key} / leadership titles first in your summary/ranking without dropping real rows` : "");
          const header = reason
            ? `the step «${what}» CANNOT be declared in unserved_steps because saved people call(s) ALREADY returned rows`
            : `the customer asked for a step the plan does not have: «${what}» (${q.value} per ${parentNoun}). It CANNOT be omitted or re-sampled because saved people call(s) ALREADY returned rows`;
          issues.push(
            `${header}: ${savedEntries.join(", ")}. Do NOT repeat paid sample calls, lower validation, or invent rows. Inspect the saved page with run_code${firstSaved ? ` (files: ["${firstSaved}"])` : ""}${rowPathHint ? ` reading ${rowPathHint}` : ""}, return a bare JSON array mapping each real person object (with id, full_name, job_title, company, linkedin) for yield_from, add the child stage (key "people", parent_key "${parentKey}", deliver true, per_parent_rows ${q.value}, endpoint_id "${best?.endpointId ?? working[0].id}", measured_by [${firstSaved ? `"${firstSaved}"` : `"${working[0].id}"`}])${roleHint}${reason ? ", and drop unserved_steps" : ""}. If those saved rows are incompatible with the companies or request, do not fabricate a match`,
          );
          return;
        }
        if (reason && tried.length < Math.min(2, serving.length)) {
          issues.push(`the step «${what}» CAN be served: the catalog has ${serving.slice(0, 4).map((s) => `${s.id} (takes the company's ${s.accepts.join(" / ")})`).join(", ")}. Sample one of them with a company of your first sample (its website, link or name as that source's input), add the stage (parent_key = the companies' stage, per_parent_rows ${q.value}) and drop unserved_steps for it. If the companies' source gives none of those fields, choose a companies source that gives the website. unserved_steps for this step is accepted only after at least two of these sources were really tried and gave no rows`);
          return;
        }
      }
      if (!reason) issues.push(`the customer asked for a step the plan does not have: «${what}» (${q.value} per ${parentNoun}). Add a stage for it (parent_key = the stage of the ${parentNoun}, per_parent_rows ${q.value}) after sampling a source that gives it, or, when no source can, pass unserved_steps: [{reason_ar}] (one Arabic sentence, no number, saying honestly why this step is not in the plan; one entry per missing step, in the request's order). The customer is shown the missing step BEFORE approving; it is never dropped silently${serving.length ? `. The catalog HAS sources for this step: ${serving.slice(0, 4).map((x) => x.id).join(", ")}; sample one with a company of your first sample and add the stage` : ""}`);
      else if (confirmed) unserved.push({ what_ar: confirmed.what_ar, reason_ar: confirmed.reason_ar.trim() || UNAVAILABLE_WHY_FALLBACK_AR, unavailable: true });
      else if (reason.issues.length || /[0-9٠-٩]/.test(reason.text)) issues.push(`unserved_steps[${i}].reason_ar: ${[...reason.issues, ...(/[0-9٠-٩]/.test(reason.text) ? ["no number in the reason"] : [])].join("; ")}`);
      else unserved.push({ what_ar: what, reason_ar: reason.text });
    });
  }
  // DT-20261212-r6-followup (Case B): an independent unavailable part that matches no missing per-parent ask is still shown on the card (tagged unavailable, no stage, no price); the generic fallback label waives nothing.
  confirmedParts.forEach((p, k) => {
    const what = p.what_ar.trim();
    if (usedParts.has(k) || !what || what === UNAVAILABLE_WHAT_FALLBACK_AR) return;
    if (unserved.some((u) => u.what_ar === p.what_ar)) return;
    unserved.push({ what_ar: p.what_ar, reason_ar: p.reason_ar.trim() || UNAVAILABLE_WHY_FALLBACK_AR, unavailable: true });
  });
  // the customer asked for work e-mails or phones: the plan needs a contact stage (a contact source, or a column of verified contact values), or one honest sentence saying why it cannot
  const notes: string[] = [];
  // what was asked: the customer's words as read so far, AND the person contacts the planner's required answer names (DT-20261118-08: a wording code does not read is never a reason to drop them)
  const wantsRead = requestWantsContacts(lookup.requestText);
  const askedKinds = lookup.understoodPeople?.contact_kinds ?? [];
  const wants = { ...wantsRead, email: wantsRead.email || askedKinds.includes("email"), phone: wantsRead.phone || askedKinds.includes("phone") };
  if ((wants.email || wants.phone) && lookup.isContactSource) {
    // a delivered PEOPLE stage always carries the finder steps (added below by code), so the planner never has to plan or to excuse them
    // (round 51, live evaluation Z14 «مطاعم المهندسين … وأرقام تليفوناتها»: the PLACES' own phone, the number of the business's public listing that the places contract already delivers, is what was asked; the planner was sent to add a
    // company contact stage. Phones only: an e-mail still needs its contact stage)
    const placePhones = wants.phone && !wants.email && priced.some((s) => s.deliver && s.parent_key === null && (isPlaceSource(s.endpoint_id, lookup.endpointCapability) || s.endpoint_id === "contextdev.parse.google-maps") && s.columns.some((c) => /(?:^|_)(?:phone|tel|telephone)(?:$|_)/i.test(c.key)));
    const hasContactStage = placePhones || priced.some((s) => lookup.isContactSource!(s.endpoint_id) || s.columns.some((c) => c.kind !== undefined) || (s.deliver && isPeopleStage(s)));
    const note = input.contacts_note_ar === undefined ? null : checkCustomerText(input.contacts_note_ar, { maxChars: 300 });
    if (note && note.issues.length) issues.push(`contacts_note_ar: ${note.issues.join("; ")}`);
    else if (!hasContactStage && !note) issues.push(`the customer asked for ${wants.email ? "work e-mails" : ""}${wants.email && wants.phone ? " and " : ""}${wants.phone ? "phones" : ""}: add a CONTACT STAGE per person or company (a contact source of the catalog or the page parsers; mark its e-mail / phone columns with kind "work_email" / "phone"), sample it, and deliver verified values only; if no source can give them, pass contacts_note_ar (ONE Arabic sentence saying honestly why they are not in the plan)`);
    // A MODEL'S «UNAVAILABLE» IS NEVER TRUSTED BY ITSELF (DT-20261118-05 P2): the planner understood a people step and the catalog has finders for what was asked, so the note is refused and the people stage is asked for (code adds the finder steps)
    else if (note && !hasContactStage && lookup.understoodPeople && ((wants.phone && (lookup.contactFinders?.("phone") ?? []).length > 0) || (wants.email && (lookup.contactFinders?.("email") ?? []).length > 0))) issues.push(`contacts_note_ar: the catalog HAS finders for the ${wants.email && wants.phone ? "e-mails and phones" : wants.email ? "e-mails" : "phones"} of the people the customer asked for (${[...(wants.email ? lookup.contactFinders?.("email") ?? [] : []), ...(wants.phone ? lookup.contactFinders?.("phone") ?? [] : [])].map((f) => f.id).join(", ")}): add the people stage under the companies (code adds the finder steps); the note is not a reason`);
    else if (note && !hasContactStage) notes.push(note.text);
    // AN E-MAIL ASK IS NEVER DROPPED SILENTLY (live DT-20261118-02 F2: a phone column passed the check above and the file had no e-mail column): a stage with an e-mail column, a people stage (its finder step is added by code), or a company stage that code gives the company e-mail step
    const emailCovered = priced.some((s) => s.columns.some((c) => c.kind === "work_email") || (s.deliver && isPeopleStage(s))) || ((lookup.mailboxListers?.() ?? []).length > 0 && priced.some((s) => s.deliver && s.parent_key === null && isCompanyStage(s)));
    if (wants.email && !emailCovered) { if (!note) issues.push(`the customer asked for e-mails and no stage of the plan gives one (a phone column does not): add an e-mail contact stage (its e-mail column marked kind "work_email"), or pass contacts_note_ar (ONE Arabic sentence saying honestly why the e-mail is not in the plan)`); else if (hasContactStage) notes.push(note.text); }
    if (note && notes.includes(note.text)) {
      const asks = [
        ...(wants.email && !emailCovered ? [FIELD_LABEL_AR.email] : []),
        ...(wants.phone && !hasContactStage ? [FIELD_LABEL_AR.phone] : []),
      ];
      for (const stage of priced) {
        if (stage.deliver && asks.length > 0) stage.unmet_contact_asks_ar = asks;
      }
    }
  }
  // what the agent assumed (plain Arabic, one line each); the intended meaning of a subject-based stage is always the first line
  const assumptions: string[] = [];
  if (input.assumptions_ar !== undefined) {
    if (!Array.isArray(input.assumptions_ar) || input.assumptions_ar.length > MAX_ASSUMPTIONS) issues.push(`assumptions_ar: at most ${MAX_ASSUMPTIONS} short Arabic lines`);
    else for (const a of input.assumptions_ar) { const c = checkCustomerText(a, { maxChars: 160 }); if (c.issues.length) issues.push(`assumptions_ar: ${c.issues.join("; ")}`); else assumptions.push(c.text); }
  }
  // THE COUNT THE CUSTOMER DID NOT GIVE is said on the card, where they can change it («عدّل الطلب»)
  if (impliedUsed) assumptions.push(`لم تحدد عدد ${impliedUsed.noun} لكل ${itemNounOf(impliedUsed.parent).singular}، فاعتمدنا ${toArabicDigits(impliedCount)}؛ تقدر تغيّره من «عدّل الطلب».`);
  for (const st of priced) if (st.relevance && !assumptions.some((a) => a.includes(st.relevance!.subject_ar))) assumptions.unshift(`المقصود: ${st.relevance.subject_ar}.`);
  // the other meanings of the name that the plan excludes by rule (a namesake, a title) are said on the card, one line per stage
  for (const st of priced) {
    const others = (st.relevance?.competing_meanings ?? []).map((c) => c.meaning_ar);
    if (others.length > 0) assumptions.push(`لا يُحتسب ما يخص: ${others.join("، ")}.`.slice(0, 160));
  }

  // THE CARD DOES NOT PROMISE WHAT NO CODE CHECKS, AND STATES ONE NUMBER: a sentence of the model that promises replies out, a language, a period, an account or a place needs the filter that enforces it; a count it states is the plan's target
  const sentences = [{ where: "summary_ar", text: summary.text }, ...priced.filter((st) => st.how_ar).map((st) => ({ where: `stage «${st.key}» how_ar`, text: st.how_ar! })), ...assumptions.map((a) => ({ where: "assumptions_ar", text: a }))];
  issues.push(...promiseIssues(sentences, priced.map((st) => ({ key: st.key, filters: st.filters, hasRelevance: Boolean(st.relevance) }))));
  // VERIFICATION DECIDES A CELL, NEVER A PERSON: a sentence that delivers a person only when a verified e-mail or phone exists is refused (the e-mail and phone cells are filled when verified and left empty otherwise)
  issues.push(...peopleConditionedOnContactIssues([...sentences.map((x) => x.text), ...notes]));
  issues.push(...childPromiseIssues(sentences, priced.filter((st) => st.parent_key !== null).map((st) => st.title_ar)));
  const targets = new Set<number>(priced.flatMap((st) => [st.planned_rows, ...(st.per_parent_rows ? [st.per_parent_rows] : [])]));
  const titles = priced.map((st) => st.title_ar);
  for (const sentence of sentences) for (const q of countedQuantities(sentence.text, titles)) if (!targets.has(q.value)) issues.push(`${sentence.where}: it states the number ${q.value}, which is not a target of the plan (${[...targets].join(", ")}); the card states the counts itself: write the sentence without a count, or with the plan's own`);
  const delivered = priced.filter((s) => s.deliver).reduce((n, s) => n + s.planned_rows, 0);
  issues.push(...deliveryConsistencyIssues(priced, summary.text, requestedStages));
  if (delivered > AGENT_MAX_DELIVERED_ROWS) issues.push(`the delivered rows (${delivered}) are more than the limit of ${AGENT_MAX_DELIVERED_ROWS}; lower the expected rows`);
  if (issues.length) return { ok: false, issues };

  // THE FINDER STEPS: whatever the planner wrote (or dropped, or excused with a note), a delivered people stage of a request that asks for an e-mail or a phone gets its step per asked kind, finders ranked cheapest first
  // THE COMPANY STEPS (the company's own e-mail and HQ phone, reference A): beside the people's, for a delivered company stage with delivered people under it
  const contactSteps = [...buildContactSteps(priced, lookup.requestText, (kind) => lookup.contactFinders?.(kind) ?? [], (kind) => lookup.contactAids?.(kind) ?? {}), ...buildCompanySteps(priced, lookup.mailboxListers?.() ?? [], (kind) => lookup.contactAids?.(kind) ?? {}, { email: wants.email, hasEmailColumn: (key) => (priced.find((s) => s.key === key)?.columns ?? []).some(isEmailColumn) })];
  const basket = { stages: priced, quantity, unserved_steps: unserved };
  const supportsReduction = fixedCountBasket(basket) !== null;
  const price = priceMissionByCode(stagePriceInputs(priced, contactSteps), {
    settings: lookup.pricingSettings,
    ...(lookup.byItems === true ? { byItems: true } : {}),
    ...(supportsReduction && lookup.holdCapPoints !== undefined ? { capPoints: lookup.holdCapPoints } : {}),
  });
  // THE TITLE OF A PEOPLE STAGE: when role_preference IS set, keep the requested role in title_ar; when NOT set, neutralPeopleTitleAr strips role claims
  for (const st of priced) {
    if (st.parent_key !== null) {
      const parentNoun = itemNounOf(priced.find((p) => p.key === st.parent_key)?.title_ar ?? "").singular;
      if (st.role_preference) {
        const roleDef = roleDefOf(st.role_preference.role);
        const roleNoun = roleDef ? roleDef.pluralAr : "المطلوبين";
        if (!namesRoleAr(st.title_ar, st.role_preference.role)) {
          const perP = Number(st.per_parent_rows) || 1;
          const singRole = roleDef?.singularAr || "مدير";
          st.title_ar = perP === 1 ? `${singRole} في كل ${parentNoun}` : `${roleNoun} في كل ${parentNoun}`;
        }
      } else if (isPeopleStage(st)) {
        st.title_ar = neutralPeopleTitleAr(st.title_ar, "manager", parentNoun);
      }
    }
  }
  // THE HEADLINE too: when role_preference IS set, preserve the asked role backed by roleLineAr on the card; when NOT set, strip any unbacked role claims
  let summaryText = impersonalAr(summary.text);
  for (const st of priced) {
    if (st.parent_key === null || !st.deliver) continue;
    const parent = priced.find((p) => p.key === st.parent_key);
    if (!parent) continue;
    // DT-20261119-03 R4: a people stage the code does not filter by role may not be headlined with a role either
    if (!st.role_preference) {
      if (isPeopleStage({ parent_key: st.parent_key, title_ar: st.title_ar, ...(st.capability ? { capability: st.capability } : {}) })) summaryText = summaryWithoutAnyRoleClaimAr(summaryText, parent.title_ar, Number(st.per_parent_rows) > 0 ? Math.floor(Number(st.per_parent_rows)) : null, itemNounOf(parent.title_ar).singular);
      continue;
    }
    // When st.role_preference IS set, do NOT invoke summaryWithoutRoleClaimAr; keep the asked role in the summary
  }
  // an estimated people stage says so on the card, in the code's own words (peopleEstimate.ts)
  if (priced.some((st) => st.estimated === true) && !assumptions.includes(PEOPLE_ESTIMATE_NOTE_AR)) assumptions.push(PEOPLE_ESTIMATE_NOTE_AR);
  notes.push(...languageOffNotes);
  if (impliedPeopleOffer && !notes.includes(PR5_COPY.CARD_NOTE_PEOPLE_GENERIC)) notes.push(PR5_COPY.CARD_NOTE_PEOPLE_GENERIC);
  const plan: PricedPlan = { summary_ar: summaryText, stages: priced, price, ...(contactSteps.length ? { contact_steps: contactSteps } : {}), ...(notes.length ? { notes_ar: notes } : {}), ...(assumptions.length ? { assumptions_ar: assumptions } : {}), ...(quantity ? { quantity } : {}), ...(unserved.length ? { unserved_steps: unserved } : {}) };
  if (price.overCap) return {
    ok: false,
    issues: [`the mission would hold ${price.reservePoints} points, more than the job limit; lower the expected rows`],
    ...(impliedUsed && impliedCount > 1 ? { lowerImplied: true } : {}),
    ...(supportsReduction && lookup.holdCapPoints !== undefined && mediaUnproven.length === 0 ? { overCapPlan: { ...plan, hold_cap_preview: true } } : {}),
  };
  return { ok: true, plan, ...(mediaUnproven.length ? { mediaUnproven } : {}) };
}

/** The first sentence of a text: the customer card says what will be delivered in ONE sentence. */
export function firstSentenceAr(text: string): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  const m = /^(.+?[.!؟?])(?:\s|$)/.exec(t);
  return (m ? m[1] : t).trim();
}

const SAMPLE_CELL_CHARS = 120;
const CUSTOMER_SAMPLE_ROWS = 3;

/** The columns a customer may not switch off in the plan editor: the ones a check reads (the relevance text, the field of an enabled filter) and the contact columns, which are the point of a contact stage. */
export function lockedColumnKeys(stage: Pick<PricedStage, "columns" | "relevance" | "filters" | "title_ar" | "item_kind">): Set<string> {
  const locked = new Set<string>(stage.relevance?.text_columns ?? []);
  // the text of a post or a comment is what two items are compared by (the same text twice is one item): it stays in the file
  if (isTextStageOf(stage)) { const t = textKeyOf(stage); if (t) locked.add(t); }
  for (const f of stage.filters ?? []) if (isEnabled(f) && f.field) locked.add(f.field);
  for (const c of stage.columns) if (c.kind !== undefined) locked.add(c.key);
  return locked;
}

/** What the plan editor of the card draws: the target of the stage the customer's quantity counts, the columns (on or off, locked ones marked) and the filters (their switch, language, period) of every stage. Nothing internal. */
export interface PlanEditorView {
  max_rows: number;
  target_stage_key: string | null;
  stages: Array<{
    key: string;
    title_ar: string;
    target: number;
    /** A stage that hangs on another (the people of each company): the number of its items per item of the parent, which the customer can change. */
    per_parent?: number;
    per_parent_label_ar?: string;
    /** The comments stage only: whether the replies of its comments are in the plan (priced in addition), and the label of the switch. */
    replies?: { on: boolean; label_ar: string; /** The most replies read for one comment (editable while the replies are on) and the most the customer may set. */ per_comment?: number; per_comment_max?: number; per_comment_label_ar?: string };
    /** A people stage read in DEPTH: the pages of the source read for each parent (the customer may lower it to reduce the price, or raise it up to `pages_max`). */
    pages?: number;
    pages_max?: number;
    pages_label_ar?: string;
    columns: Array<{ key: string; title_ar: string; on: boolean; locked: boolean }>;
    filters: Array<{ kind: StageFilter["kind"]; label_ar: string; enabled: boolean; line_ar: string; lang?: "ar" | "en"; days?: number }>;
    /** A stage with a paid sources switch (A3): which side is active, whether THIS stage waits for the customer's confirmation, and the switch's label. No price here: the price comes from the preview only. */
    paid_sources?: { on: boolean; pending: boolean; label_ar: string };
  }>;
}

/** What the customer asked for, in all: the plan's target, plus what the model's lower target left out (only when it proposed fewer, with a reason). Equal to the target in every other plan. Messages say «N من هذا العدد»; the charge is settled against the TARGET. */
/** THE CARD'S TOTAL: what the customer approved (the delivered stages' rows, the number the card showed and the charge is settled against). The final line, the first sheet and the notice say «X من هذا الرقم», never the request's own number (which can be higher when the card lowered the target). */
export const cardTotalOf = (plan: Pick<PricedPlan, "stages">): number => plan.stages.filter((s) => s.deliver).reduce((n, s) => n + s.planned_rows, 0);
/**
 * THE NUMBER A DELIVERY IS TOLD AGAINST («تم تسليم X من …»). A delivery SHORT OF THE CARD is told against the card's total (live: «٧٣ من ١٣٦» with a card of 129: the customer never saw 136). A delivery that FILLS the card while the card had lowered the target (and said so before the approval)
 * is still told against the request («١٢٠ من ٣٠٠»), never «١٢٠ من ١٢٠»: that rule is older and stays. Display only: whether a mission is complete or partial is decided elsewhere, from the request.
 */
export const deliveryDenominatorOf = (delivered: number, cardTotal: number, requested: number): number => (cardTotal > 0 && delivered < cardTotal ? cardTotal : Math.max(requested, cardTotal));
export const requestedRowsOf = (plan: Pick<PricedPlan, "stages" | "quantity">): number => plan.stages.filter((s) => s.deliver).reduce((n, s) => n + s.planned_rows, 0) + (plan.quantity ? Math.max(0, plan.quantity.requested - plan.quantity.target) : 0);

/** The stage the quantity counts (the one whose target the customer may change): the quantity's own, else the first delivered stage. */
/** A reduction keeps the same root and at most one fixed-ratio delivered child. */
export function fixedCountBasket(plan: Pick<PricedPlan, "stages" | "quantity" | "unserved_steps" | "compiled" | "replies_off">): { root: PricedStage; child?: PricedStage } | null {
  // a part the index cannot serve at all (tagged unavailable) has no stage: the basket is that of the parts the plan serves
  if (plan.stages.length < 1 || plan.stages.length > 2 || plan.unserved_steps?.some((u) => !u.unavailable) || plan.compiled || plan.replies_off) return null;
  if (plan.stages.some((stage) => basketStageBlocked(stage, false))) return null;

  const root = plan.stages.find((stage) => stage.key === targetStageKey(plan) && stage.parent_key === null);
  if (!root) return null;
  const child = plan.stages.find((stage) => stage.key !== root.key);
  if (child && (child.parent_key !== root.key || !Number.isSafeInteger(child.per_parent_rows) || !child.per_parent_rows
    || child.per_parent_rows < 1 || child.planned_rows !== root.planned_rows * child.per_parent_rows)) return null;
  return child ? { root, child } : { root };
}

/** The per-stage reasons a stage cannot be cut by count. `childFlagsAllowed` lifts ONLY two of them (an estimated price, other parent fields tried after the first): see `reducibleCountBasket`. */
function basketStageBlocked(stage: PricedStage, childFlagsAllowed: boolean): boolean {
  return Boolean(!stage.deliver || stage.replies_of || stage.replies_open || stage.all_children
    || stage.pinned_rows?.length || stage.promise_total !== undefined || (!childFlagsAllowed && stage.estimated) || stage.unresolved_sources?.length
    || (!childFlagsAllowed && stage.engine?.parent_binding?.fallbacks?.length) || !Number.isFinite(stage.measured_cost_per_row_usd)
    || stage.measured_cost_per_row_usd <= 0 || !Number.isSafeInteger(stage.planned_rows) || stage.planned_rows < 1);
}

/**
 * DT-20261219-r6-partial-rest PR-1 (D-0658, item 1): THE BASKET A SMALLER COUNT MAY BE CUT FROM (offer-only; never used to price a full card).
 * The same as `fixedCountBasket`: the same plan-level line (1-2 stages, no served-but-missing step, not compiled, no replies switch; it keeps compiled and per-post plans off the
 * count path), the same root checks and the same fixed-ratio child. The ONE difference: the delivered child of the root may carry an estimated price or other parent fields to try
 * (the normal people-of-companies stage), because cutting the company count scales that child by its confirmed per-parent count and the price is re-run by the same code
 * (`applyPlanEdits` + `repriceStoredPlan`). The full card, its cap, the trial sample and the `hold_cap_preview` root keep `fixedCountBasket`.
 */
export function reducibleCountBasket(plan: Pick<PricedPlan, "stages" | "quantity" | "unserved_steps" | "compiled" | "replies_off">): { root: PricedStage; child?: PricedStage } | null {
  if (plan.stages.length < 1 || plan.stages.length > 2 || plan.unserved_steps?.some((u) => !u.unavailable) || plan.compiled || plan.replies_off) return null;
  const root = plan.stages.find((stage) => stage.key === targetStageKey(plan) && stage.parent_key === null);
  if (!root || basketStageBlocked(root, false)) return null;
  const child = plan.stages.find((stage) => stage.key !== root.key);
  if (child && (child.parent_key !== root.key || basketStageBlocked(child, true) || !Number.isSafeInteger(child.per_parent_rows) || !child.per_parent_rows
    || child.per_parent_rows < 1 || child.planned_rows !== root.planned_rows * child.per_parent_rows)) return null;
  return child ? { root, child } : { root };
}

/**
 * PR-G (ORDER-G, P0 live msn_9e20b18eb85567aab305): THE BASKET A TRIAL SAMPLE MAY BE CUT FROM. A plan of the old path: exactly `fixedCountBasket` (no child). A compiled plan: the SAME stage
 * checks (`fixedCountBasket` of the plan read without its compiled mark), and only one delivered root stage with ONE exact promise for it (no counter, no open replies, no other promised stage),
 * and, when the model's steps are stored, one step for that stage. A child, per-post, replies or an estimated stage stays outside. Used by the sample only: pricing and
 * `affordableVersionOf` keep `fixedCountBasket` (a compiled plan has no smaller count offer, as before).
 */
export function sampleBasketOf(plan: PricedPlan): { root: PricedStage } | null {
  if (!plan.compiled) {
    const basket = fixedCountBasket(plan);
    return basket && !basket.child ? { root: basket.root } : null;
  }
  const mark = plan.compiled;
  if (mark.by !== "compiler" || plan.stages.length !== 1 || plan.replies_off) return null;
  const { compiled: _mark, ...uncompiled } = plan;
  const basket = fixedCountBasket(uncompiled);
  if (!basket || basket.child) return null;
  const promised = Object.keys(mark.promises ?? {});
  if (promised.length !== 1 || promised[0] !== basket.root.key || mark.promises[basket.root.key]?.type !== "exact") return null;
  const steps = mark.llm?.steps;
  if (steps !== undefined && (steps.length !== 1 || steps[0]?.key !== basket.root.key)) return null;
  return { root: basket.root };
}

/**
 * DT-20261213-trial-points C2 (PLAN §C1, D-0603(6)): the ONE shape a trial sample is offered on: a fixed-count basket whose root has NO child, one stage, priced as one basket under the one rule
 * (no items, so no stage weights), no estimated stage (no stage units), not per post; a compiled plan only through `sampleBasketOf` (one stage, one exact promise). Everything else: no sample.
 */
export function sampleShapeOf(plan: PricedPlan): { ok: true; root: PricedStage } | { ok: false; reason: "sample_shape_unsupported" } {
  const basket = sampleBasketOf(plan);
  if (!basket || plan.stages.length !== 1 || plan.price.rule !== 2 || (plan.price.items?.length ?? 0) > 0
    || plan.stages.some((s) => s.estimated || s.parent_key !== null)) return { ok: false, reason: "sample_shape_unsupported" };
  return { ok: true, root: basket.root };
}

/** The plan without its price pin (the plan the pin was cut from, or the one a customer edit starts from). */
export function stripPin(plan: PricedPlan): PricedPlan {
  if (!("price_pin" in plan)) return plan;
  const { price_pin: _pin, ...rest } = plan;
  return rest;
}

const pinInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
/** a unit of at most six decimals, > 0 (the SQL's `^[0-9]{1,9}(\.[0-9]{1,6})?$`) */
const pinUnit = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e9 && Math.abs(Math.round(v * 1e6) - v * 1e6) < 1e-6;

/** A sample pin with the SQL's own shape (sample_terms), else null. */
export function samplePinOf(pin: unknown): SamplePin | null {
  if (!pin || typeof pin !== "object") return null;
  const p = pin as Record<string, unknown>;
  if (p.kind !== "sample" || !pinInt(p.full_rows, 1, 99_999) || !pinInt(p.full_price_points, 0, 999_999_999) || !pinUnit(p.unit_points)) return null;
  return { kind: "sample", full_rows: p.full_rows, full_price_points: p.full_price_points, unit_points: p.unit_points };
}

const MARKER_FIELDS = ["of", "rows", "unit_points", "full_price_points", "prior_rows", "prior_charged", "remainder_points", "proof_sha"] as const;

/** A continuation pin whose every marker field equals the plan's own `sampleContinuation` marker, else null. */
export function continuationPinOf(plan: Pick<PricedPlan, "price_pin" | "sampleContinuation">): ContinuationPin | null {
  const pin = plan.price_pin as Record<string, unknown> | undefined;
  const marker = plan.sampleContinuation as Record<string, unknown> | undefined;
  if (!pin || pin.kind !== "continuation" || !marker || typeof marker !== "object") return null;
  if (MARKER_FIELDS.some((k) => pin[k] !== marker[k])) return null;
  if (typeof pin.of !== "string" || pin.of === "" || typeof pin.proof_sha !== "string" || !/^[0-9a-f]{64}$/.test(pin.proof_sha) || !pinInt(pin.rows, 1, AGENT_MAX_DELIVERED_ROWS)
    || !pinUnit(pin.unit_points) || !pinInt(pin.remainder_points, 0, 999_999_999)) return null;
  return pin as unknown as ContinuationPin;
}

export function targetStageKey(plan: Pick<PricedPlan, "stages" | "quantity">): string | null {
  return plan.quantity?.stage_key ?? plan.stages.find((s) => s.deliver)?.key ?? null;
}

function stageEditorTitleAr(s: PricedPlan["stages"][number], plan: PricedPlan): string {
  return plan.compiled?.llm ? neutralStageTitleAr(s) : s.title_ar;
}

function publicStageTitleAr(s: PricedPlan["stages"][number], plan: PricedPlan): string {
  return plan.compiled?.llm ? neutralStageTitleAr(s) : (s.card_title_ar ?? childCardTitleAr(s, plan.stages));
}

function valueContainsSource(value: unknown, needle: string): boolean {
  if (typeof value === "string") return value.toLowerCase().includes(needle);
  if (Array.isArray(value)) return value.some((item) => valueContainsSource(item, needle));
  if (value && typeof value === "object") return Object.values(value).some((v) => valueContainsSource(v, needle));
  return false;
}

function recipeCarriesSource(engine: EngineSpec | undefined, sourceText: string): boolean {
  if (!engine) return false;
  const exact = sourceText.trim().toLowerCase();
  const bare = exact.replace(/^@+/u, "");
  if (!bare) return false;
  if (engine.sources?.some((entry) => entry.names.some((n) => {
    const t = n.trim().toLowerCase();
    return t === exact || t.replace(/^@+/u, "") === bare;
  }))) return true;
  return valueContainsSource(engine.params, bare);
}

function endpointDisplayMeta(endpointId: string): { platform: string; capability: string | null } | null {
  const webMeta = webSourceMetaOf(endpointId);
  if (webMeta) return webMeta;
  try {
    const ep = loadTregCatalog().byId.get(endpointId);
    if (ep) return { platform: ep.platform, capability: ep.capability ?? null };
  } catch { /* catalog unavailable in isolated environment */ }
  return null;
}

function publicRequestPartsAr(plan: PricedPlan): string[] {
  const llm = (plan.compiled as { llm?: { request_parts_ar?: unknown[]; steps?: Array<{ key?: string; platform?: string; capability?: string; displaySource?: { platform?: string; capability?: string | null; endpointId?: string } }> } } | undefined)?.llm;
  if (!llm) return [];
  // D-0506 P0-1 + D-0509: on model-first cards, build request_parts_ar from structured code-owned fields only (never free-text model topic or source.value prose):
  // 1) platform from the stages that actually built the card, 2) safe fixed labels + code-verified named source tied to the actual recipe + role, 3) period/language/place solely from conditionLayoutOf(plan).shared.
  const parts: string[] = [];
  const steps = Array.isArray(llm.steps) ? llm.steps : [];
  type LlmStepRef = { key?: string; platform?: string; capability?: string; displaySource?: { platform?: string; capability?: string | null; endpointId?: string } };
  const resolveEndpointProof = (epId: string | undefined, st: LlmStepRef | undefined): { label: string; family: string } | null => {
    if (!epId) return null;
    if (st?.displaySource && st.displaySource.endpointId === epId && st.displaySource.platform) {
      const d = sourceDisplay(st.displaySource.platform, st.displaySource.capability ?? null, epId);
      if (d) return { label: d.label_ar, family: platformFamilyKey(st.displaySource.platform) };
    }
    const meta = endpointDisplayMeta(epId);
    if (meta) {
      const d = sourceDisplay(meta.platform, meta.capability, epId);
      if (d) return { label: d.label_ar, family: platformFamilyKey(meta.platform) };
    }
    return null;
  };

  const resolvedStages: Array<{ label: string; family: string }> = [];
  for (const s of plan.stages) {
    const st = steps.find((x) => x.key === s.key);
    const activeEp = s.engine?.endpoint_id;
    const stageEp = s.endpoint_id;
    const byEngine = resolveEndpointProof(activeEp, st);
    if (byEngine) { resolvedStages.push(byEngine); continue; }
    const byStage = resolveEndpointProof(stageEp, st);
    if (byStage) { resolvedStages.push(byStage); continue; }
    const savedCap = s.capability ?? st?.capability ?? null;
    const savedPlat = st?.platform ?? (savedCap && savedCap.includes(".") ? savedCap.split(".")[0] : undefined) ?? (plan.compiled?.platform || undefined);
    if (savedPlat) {
      const d = sourceDisplay(savedPlat, savedCap, activeEp ?? stageEp);
      if (d) { resolvedStages.push({ label: d.label_ar, family: platformFamilyKey(savedPlat) }); continue; }
    }
    if (typeof plan.compiled?.platform_ar === "string" && plan.compiled.platform_ar) {
      resolvedStages.push({ label: plan.compiled.platform_ar, family: savedPlat ? platformFamilyKey(savedPlat) : "" });
    }
  }

  const resolvedLabels = new Set(resolvedStages.map((r) => r.label));
  const stageFamilies = new Set(resolvedStages.map((r) => r.family).filter(Boolean));
  const isContradicted = (label: string): boolean => {
    for (const fam of stageFamilies) {
      if (displayFamilyLabels(fam).has(label) && !resolvedLabels.has(label)) return true;
    }
    return false;
  };

  const platforms = [...new Set(resolvedStages.map((r) => r.label))];
  if (platforms.length > 0) parts.push(platforms.join(" و"));
  else if (typeof plan.compiled?.platform_ar === "string" && plan.compiled.platform_ar && !isContradicted(plan.compiled.platform_ar)) {
    parts.push(plan.compiled.platform_ar);
  }

  for (const raw of Array.isArray(llm.request_parts_ar) ? llm.request_parts_ar : []) {
    const s = String(raw).trim();
    if (OWN_SOURCE_LABELS.includes(s) && !isContradicted(s) && !platforms.includes(s) && !parts.includes(s)) parts.push(s);
  }

  if (plan.compiled?.conditions?.named === true && typeof plan.compiled?.source_text === "string") {
    const rawSource = plan.compiled.source_text.trim();
    if (rawSource && !/^https?:\/\//i.test(rawSource)) {
      const checked = checkCustomerText(rawSource, { maxChars: 60 });
      if (checked.issues.length === 0 && plan.stages.some((s) => recipeCarriesSource(s.engine, rawSource)) && !parts.includes(checked.text)) {
        parts.push(checked.text);
      }
    }
  }

  for (const s of plan.stages) {
    if (s.role_preference) {
      const roleLabel = roleDefOf(s.role_preference.role)?.pluralAr;
      if (roleLabel && !parts.includes(roleLabel)) parts.push(roleLabel);
    }
  }

  const layout = conditionLayoutOf(plan);
  for (const entry of layout?.shared ?? []) {
    const f = entry.filter;
    if (f.kind === "period") {
      const label = f.days !== undefined ? `آخر ${toArabicDigits(f.days)} يومًا` : (f.from && f.to ? `${formatIsoForCustomer(f.from)} – ${formatIsoForCustomer(f.to)}` : "");
      if (label && !parts.includes(label)) parts.push(label);
    } else if (f.kind === "language") {
      const label = f.lang === "en" ? "الإنجليزية" : "العربية";
      if (!parts.includes(label)) parts.push(label);
    } else if (f.kind === "place" && Array.isArray(f.values) && f.values.length > 0) {
      const label = f.values.join("، ");
      if (!parts.includes(label)) parts.push(label);
    }
  }
  return parts.slice(0, 5);
}

export function planEditorView(plan: PricedPlan): PlanEditorView {
  return {
    max_rows: AGENT_MAX_DELIVERED_ROWS,
    target_stage_key: targetStageKey(plan),
    stages: plan.stages.map((s) => {
      const titleAr = stageEditorTitleAr(s, plan);
      // the replies stage is the comments' own (its columns are theirs, its cap is code's): the customer sees one switch on the comments stage, nothing of its own
      if (s.replies_of !== undefined) return { key: s.key, title_ar: titleAr, target: s.planned_rows, columns: [], filters: [] };
      const locked = lockedColumnKeys(s);
      const hasReplies = plan.stages.some((x) => x.replies_of === s.key);
      const offReplies = plan.replies_off?.replies_of === s.key;
      const parentStage = plan.stages.find((p) => p.key === s.parent_key);
      const parentTitle = parentStage ? stageEditorTitleAr(parentStage, plan) : "";
      const hiddenStatus = emailStatusKeysOf(plan.contact_steps, s);
      return {
        key: s.key, title_ar: titleAr, target: s.planned_rows,
        ...(hasReplies || offReplies ? { replies: { on: hasReplies, label_ar: s.parent_key === null ? `تضمين الردود على ${titleAr} في الملف (يدخل في السعر)` : "تضمين الردود على التعليقات في الملف (يدخل في السعر)", ...(hasReplies ? { per_comment: plan.stages.find((x) => x.replies_of === s.key)!.per_parent_rows ?? AGENT_REPLIES_PER_COMMENT_DEFAULT, per_comment_max: AGENT_REPLIES_PER_COMMENT_MAX, per_comment_label_ar: s.parent_key === null ? "عدد الردود لكل عنصر" : "عدد الردود لكل تعليق" } : {}) } } : {}),
        ...(s.parent_key !== null && s.deliver && Number(s.pages_per_parent) >= 1 && s.role_preference ? { pages: Math.floor(Number(s.pages_per_parent)), pages_max: AGENT_PEOPLE_PAGES_MAX, pages_label_ar: `عدد صفحات البحث لكل ${itemNounOf(parentTitle).singular}` } : {}),
        ...(s.parent_key !== null && s.deliver && s.per_parent_rows ? { per_parent: s.per_parent_rows, per_parent_label_ar: `عدد «${titleAr}» لكل ${itemNounOf(parentTitle).singular}` } : {}),
        columns: [...s.columns.filter((c) => !isInternalColumn(c) && !hiddenStatus.has(c.key)).map((c) => ({ key: c.key, title_ar: c.title_ar, on: true, locked: locked.has(c.key) })), ...(s.hidden_columns ?? []).filter((c) => !hiddenStatus.has(c.key)).map((c) => ({ key: c.key, title_ar: c.title_ar, on: false, locked: false }))],
        filters: (s.filters ?? []).map((f) => ({ kind: f.kind, label_ar: filterLabelAr(f), enabled: isEnabled(f), line_ar: filterLineAr({ ...f, enabled: true }), ...(f.lang ? { lang: f.lang } : {}), ...(f.days !== undefined ? { days: f.days } : {}) })),
        // D-0458: a paid-only stage has no choice to make (no free side), so the editor shows no switch for it
        ...(s.paid_sources && s.paid_sources.paid_only !== true ? { paid_sources: { on: s.paid_sources.on === true, pending: pendingPaidStages({ stages: [s] }).length > 0, label_ar: PAID_SOURCES_LABEL_AR } } : {}),
      };
    }),
  };
}

const LANGUAGE_NAME_AR = { ar: "اللغة العربية فقط", en: "اللغة الإنجليزية فقط" } as const;
const withArticle = (word: string): string => (word.startsWith("ال") ? word : `ال${word}`);

/** The sentence about a step the customer asked for and the plan leaves out, built here from the step and the reason, shown on the card before approval. */
export const unservedStepLineAr = (u: UnservedStep): string => `لم تُضَف إلى الخطة خطوة «${u.what_ar}»: ${u.reason_ar.replace(/[.،\s]+$/, "")}. يمكنك اعتماد باقي الخطة كما هي، أو تعديل طلبك قبل الاعتماد.`;
/** DT-20261209-partial-delivery-r2 (O4): the same step told AFTER the delivery, on the result card: what could not be brought and why, from the step's own two texts (the ones the plan card showed); no price, no choice. */
export const unservedResultLineAr = (u: UnservedStep): string => `لم نتمكّن من جلب: «${u.what_ar}» — السبب: ${u.reason_ar.replace(/[.،\s]+$/, "")}.`;

/**
 * DT-20261212-r6-oldpath (D-0526 flag 3): the parts the planner told as unavailable (its own unavailableDisclosure lines), added to a plan made on the
 * older path AFTER it was priced. Stages, price and quantity are untouched; a compiled plan already carries them (assemblePlan), and no parts = the same object.
 */
export function withUnavailableParts(plan: PricedPlan, parts: ReadonlyArray<{ what_ar: string; reason_ar: string }>): PricedPlan {
  if (parts.length === 0 || plan.compiled) return plan;
  const have = new Set((plan.unserved_steps ?? []).map((u) => u.what_ar));
  const added: UnservedStep[] = [];
  for (const p of parts) {
    if (have.has(p.what_ar)) continue;
    have.add(p.what_ar);
    added.push({ what_ar: p.what_ar, reason_ar: p.reason_ar, unavailable: true });
  }
  return added.length === 0 ? plan : { ...plan, unserved_steps: [...(plan.unserved_steps ?? []), ...added] };
}

/**
 * THE ASSUMPTION LINES OF THE CARD. The language and the topic are rules for choosing the PARENTS and the top-level items; the items of a child stage (comments, replies, reviews, employees) are delivered as the source gives them. So in a plan with a child stage a line
 * about the language is never stated for the whole plan: the model's own line about it is replaced by one built here that names the items it applies to («اللغة العربية فقط تُطبَّق على التغريدات وحدها، أما الردود فتُسلَّم كما هي»).
 */
/** The model's own lines that the plan built by code now contradicts (S11): «replies are not available» when a replies stage is in the plan, «the newest» about posts the code chose as the most engaged. */
const NO_REPLIES_LINE = /الردود[^.]*(?:غير\s+متاح|غير\s+متوفر|لن\s+تُجلب|لن\s+تجلب)/;
const NEWEST_LINE = /(?:^|\s)(?:الأحدث|الاحدث|أحدث|احدث)(?:\s|$|،)/;
const contradictedByCode = (plan: Pick<PricedPlan, "stages">, line: string): boolean =>
  (plan.stages.some((s) => s.replies_of !== undefined) && NO_REPLIES_LINE.test(line)) || (plan.stages.some((s) => s.chosen_most_engaged === true) && NEWEST_LINE.test(line));
export function assumptionLinesOf(planIn: Pick<PricedPlan, "stages" | "assumptions_ar"> & { compiled?: PricedPlan["compiled"] }): string[] {
  // D-0506 P0-3: on a model-first card an unscoped line may state only a SHARED condition (every delivered stage, full, same value: conditionLayout.ts); every other constrained kind is said per stage by the seal's scoped lines
  const mixedKinds: Set<string> = unsharedKindsOf(planIn);
  const plan = { ...planIn, stages: mixedKinds.size > 0 ? planIn.stages.map((s) => (s.filters ? { ...s, filters: s.filters.filter((f) => !mixedKinds.has(f.kind)) } : s)) : planIn.stages, assumptions_ar: (planIn.assumptions_ar ?? []).filter((line) => !contradictedByCode(planIn, line)) };
  const filters = plan.stages.flatMap((s) => s.filters ?? []);
  const childOf = (s: { key: string }) => plan.stages.find((c) => c.parent_key === s.key && c.deliver) ?? plan.stages.find((c) => c.parent_key === s.key);
  if (!plan.stages.some((s) => s.parent_key !== null)) return assumptionLinesShown(plan.assumptions_ar ?? [], filters);
  const kept = (plan.assumptions_ar ?? []).filter((line) => !kindsPromisedBy(line).some((k) => k === "language" || mixedKinds.has(k)));
  const base = assumptionLinesShown(kept, filters.filter((f) => f.kind !== "language"));
  const scoped: string[] = [];
  for (const s of plan.stages) {
    const language = (s.filters ?? []).find((f) => f.kind === "language" && isEnabled(f) && f.level !== "partial");
    if (!language) continue;
    const name = LANGUAGE_NAME_AR[language.lang === "en" ? "en" : "ar"];
    const child = childOf(s);
    scoped.push(child ? `${name} تُطبَّق على ${withArticle(itemNounOf(s.title_ar).plural)} وحدها، أما ${withArticle(itemNounOf(child.title_ar).plural)} فتُسلَّم كما هي.` : filterLineAr(language));
  }
  return [...base, ...scoped];
}

/** «٢ صفحتين» / «٣ صفحات» ...: the pages of the depth in correct Arabic, Arabic-Indic digits. */
const pagesAr = (n: number): string => (n === 1 ? "صفحة واحدة" : n === 2 ? "صفحتين" : n <= 10 ? `${toArabicDigits(n)} صفحات` : `${toArabicDigits(n)} صفحة`);

/**
 * WHAT THE PRICE INCLUDES, in one plain sentence on the card (owner decision after #321: the customer sees the price before approving and pays for real results): the deeper search for decision makers (up to N pages of the source for each company, stopping early once enough are found) and the
 * e-mail and phone lookup for each person, and where to lower it. Built by code from the plan; nothing for a plan with neither.
 */
export function priceIncludesLinesAr(plan: Pick<PricedPlan, "stages" | "contact_steps">): string[] {
  const deep = plan.stages.find((s) => s.deliver && s.parent_key !== null && Number(s.pages_per_parent) > 1);
  const kinds = new Set((plan.contact_steps ?? []).filter((x) => x.level === undefined).map((x) => x.kind));
  const companyKinds = new Set((plan.contact_steps ?? []).filter((x) => x.level === "company").map((x) => x.kind));
  if (!deep && kinds.size === 0 && companyKinds.size === 0) return [];
  const parent = deep ? plan.stages.find((p) => p.key === deep.parent_key) : undefined;
  const noun = parent ? itemNounOf(parent.title_ar).singular : "شركة";
  const lookup = kinds.size === 0 ? "" : `البحث عن ${kinds.has("email") && kinds.has("phone") ? "الإيميل ورقم التليفون" : kinds.has("email") ? "الإيميل" : "رقم التليفون"} لكل شخص`;
  const depth = deep ? `بحثًا أعمق عن صناع القرار (نقرأ حتى ${pagesAr(Math.floor(Number(deep.pages_per_parent)))} من النتائج لكل ${noun} ونتوقف مبكرًا عند اكتمال العدد)` : "";
  const both = [depth, lookup].filter(Boolean).join("، و");
  // the company's own e-mail and HQ phone (reference A, columns 5 and 6): a line of their own, so the people's sentence stays as it was
  const companyLine = companyKinds.size === 0 ? [] : [`السعر يشمل أيضًا البحث عن ${companyKinds.has("email") && companyKinds.has("phone") ? "الإيميل العام للشركة وهاتف المقر الرئيسي" : companyKinds.has("email") ? "الإيميل العام للشركة" : "هاتف المقر الرئيسي"} لكل ${noun}؛ وما لا نجده نكتب مكانه «غير متوفر».`];
  // a decision makers' delivery writes each name and title in Arabic with the English beside it (taskContracts.ts, titleLexicon.ts); the one small request for the names is part of the price
  const bilingualLine = plan.stages.some((s) => namesAreWritten(s)) ? ["نكتب اسم كل صانع قرار ومسماه الوظيفي بالعربية وبجانبه الأصل بالإنجليزية بين قوسين، ويدخل ذلك في السعر."] : [];
  if (both === "") return [...companyLine, ...bilingualLine];
  return [`السعر يشمل ${both}. تقدر تقلّل العمق أو عدد الأشخاص لكل ${noun} من «عدّل الخطة» لتخفيض السعر.`, ...companyLine, ...bilingualLine];
}

/** One line per delivered people stage that prefers a role: what is preferred and that fewer matching people may come (roles.ts). */
export function roleLinesAr(stages: ReadonlyArray<Pick<PricedStage, "key" | "title_ar" | "parent_key" | "deliver" | "role_preference">>): string[] {
  const lines: string[] = [];
  for (const s of stages) {
    if (!s.deliver || !s.role_preference || s.parent_key === null) continue;
    const parent = stages.find((p) => p.key === s.parent_key);
    lines.push(roleLineAr(s.role_preference.role, parent ? itemNounOf(parent.title_ar).singular : "عنصر"));
  }
  return [...new Set(lines)];
}

/** The filters whose verdict an example row can show: what the card promises about WHICH items (a period, a source, replies, reposts, a language). Place and government need evidence the example may not carry. */
const EXAMPLE_FILTER_KINDS: ReadonlyArray<StageFilter["kind"]> = ["period", "account", "exclude_replies", "exclude_reposts", "language"];

/**
 * THE EXAMPLES OF THE CARD OBEY THE CARD'S OWN FILTERS: an example row that the plan's enabled filters would leave out (a tweet from 2018 under «من اليوم فقط», a reply under «دون الردود», a video of another channel under «من القنوات التي سمّيتها») is
 * not shown; a filter whose field the example row does not carry cannot judge it and is skipped.
 */
export function sampleRowPasses(stage: Pick<PricedStage, "filters" | "parent_key" | "columns" | "relevance">, row: Record<string, unknown>, now: number): boolean {
  const active = (stage.filters ?? []).filter((f) => isEnabled(f) && EXAMPLE_FILTER_KINDS.includes(f.kind) && !(stage.parent_key !== null && CHILD_RAW_FILTER_KINDS.includes(f.kind)) && (f.field === undefined || row[f.field] !== undefined));
  return active.length === 0 || filterVerdict(active, row, { textKey: textKeyOf(stage, Object.keys(row)), now }) === null;
}

/** The part of a priced plan a customer (and the admin page's customer view) may read: Arabic titles, rows, links between stages, readable columns and sample rows, the price in points, the expected time. No endpoint, no USD, no internal id. */
/**
 * THE CARD OF A COMPILED PLAN WITH OPEN REPLIES (live finding C): the replies the comments read at planning COUNT (their own counters); the replies of the comments not read yet are a separate «حتى» part. The rows and the price of each part are
 * given apart, so the items of the card and the price maximum describe the same thing and nothing is hidden inside the price. Null for every other plan (the card is then exactly as it was).
 */
export function repliesSplitOf(plan: PricedPlan): { repliesKey: string; counted: number; openRows: number; countedRows: number; countedMaxPoints: number; openMaxPoints: number } | null {
  if (plan.compiled?.by !== "compiler") return null;
  const replies = plan.stages.find((s) => s.replies_of !== undefined && s.replies_open === true);
  const promise = replies ? plan.compiled.promises[replies.key] : undefined;
  if (!replies || !promise || promise.type !== "open" || typeof promise.counted !== "number") return null;
  const openRows = Math.max(0, replies.planned_rows - promise.counted);
  const countedRows = Math.max(0, plan.price.deliveredRows - openRows);
  const countedMaxPoints = Math.min(plan.price.maxChargePoints, Math.ceil(countedRows * plan.price.unitPricePoints));
  return { repliesKey: replies.key, counted: promise.counted, openRows, countedRows, countedMaxPoints, openMaxPoints: Math.max(0, plan.price.maxChargePoints - countedMaxPoints) };
}

/** ROUND 38: a sample date the planner COMPUTED from the source's relative text («2 weeks ago») is shown to the customer as the approximate DAY with «تقريبًا», never as an exact moment with a time of day (the file shows the same day with the same word). Null for every other cell. */
function approxSampleCellAr(row: Record<string, unknown>, key: string): string | null {
  if (!approxColumnsOf(row).includes(key)) return null;
  const ms = Date.parse(String(row[key] ?? ""));
  return Number.isFinite(ms) ? `${APPROX_WORD_AR} ${formatIsoForCustomer(approxDayOfMs(ms))}` : null;
}

/** Engine flags stay off the customer card. An unflagged column is the same object. */
function publicColumn(c: PlanColumn): PlanColumn {
  if (c.required === undefined && c.parent_field === undefined && c.display_phone === undefined) return c;
  const copy = { ...c };
  delete copy.required;
  delete copy.parent_field;
  delete copy.display_phone;
  return copy;
}

function valueHasPlace(v: unknown, needle: string): boolean {
  if (!needle) return false;
  if (typeof v === "string") return v.trim().toLowerCase().includes(needle);
  if (Array.isArray(v)) return v.some((x) => valueHasPlace(x, needle));
  if (v && typeof v === "object") return Object.values(v as Record<string, unknown>).some((x) => valueHasPlace(x, needle));
  return false;
}

function projectPlaceNotes(plan: PricedPlan, notes: string[]): string[] {
  const steps = plan.compiled?.llm?.steps ?? [];
  const validByKey = new Map<string, Array<{ said: string; label_ar: string; value: string }>>();
  for (const st of steps) {
    const raw = Array.isArray(st.places) ? st.places : [];
    const valid: Array<{ said: string; label_ar: string; value: string }> = [];
    for (const p of raw) {
      if (!p || typeof p !== "object") continue;
      const said = typeof p.said === "string" ? p.said.trim() : "";
      const labelRaw = typeof p.label_ar === "string" ? p.label_ar.trim() : "";
      const value = typeof p.value === "string" ? p.value.trim() : "";
      if (!said || !labelRaw || !value) continue;
      const checked = checkCustomerText(labelRaw, { maxChars: 60 });
      if (checked.issues.length > 0) continue;
      valid.push({ said, label_ar: checked.text, value });
    }
    if (valid.length > 0) validByKey.set(st.key, valid);
  }
  if (validByKey.size === 0) return notes;

  const constraints = plan.compiled?.constraints ?? {};
  const stageUnitStr = (s: PricedPlan["stages"][number]): string => {
    const u = (s as { unit_noun_ar?: unknown }).unit_noun_ar;
    if (u && typeof u === "object" && "plural" in u && typeof (u as { plural?: unknown }).plural === "string") {
      return (u as { plural: string }).plural;
    }
    if (typeof u === "string" && u.trim()) return itemNounOf(u).plural;
    return itemNounOf(s.title_ar).plural;
  };
  const stageUnits = plan.stages.map((s) => ({ key: s.key, unit: stageUnitStr(s) }));
  const scopedPlace = !uniformKind({ stages: plan.stages, compiled: { llm: true, constraints } }, "place");

  const removable = new Set<string>([COPY.GAP_NONE_COUNTRY]);
  for (const [stageKey, list] of Object.entries(constraints)) {
    const stage = plan.stages.find((st) => st.key === stageKey);
    const isChild = stage ? stage.parent_key !== null : false;
    const unitAr = stage ? stageUnitStr(stage) : "";
    for (const c of list) {
      if (c.kind !== "place" || c.level === "full" || c.waived) continue;
      const g: Gap = {
        cls: "country",
        reason: c.level === "partial" ? "not_enforced" : "no_field",
        level: c.level,
        ...(isChild ? { unit_ar: unitAr } : {}),
        ...(scopedPlace ? { stage_ar: stageLabelOf(stageKey, stageUnits) } : {}),
      };
      const first = gapLinesAr([g])[0];
      if (first && first !== GAP_CHOICE_LINE_AR) removable.add(first);
    }
  }

  let out = notes.filter((n) => n === GAP_CHOICE_LINE_AR || !removable.has(n));
  const insertBeforeChoice = (line: string) => {
    if (out.includes(line)) return;
    const choiceIdx = out.indexOf(GAP_CHOICE_LINE_AR);
    if (choiceIdx >= 0) out.splice(choiceIdx, 0, line);
    else out.push(line);
  };

  const deliveredStages = plan.stages.filter((s) => s.deliver);
  for (const s of deliveredStages) {
    if (validByKey.has(s.key)) continue;
    for (const c of constraints[s.key] ?? []) {
      if (c.kind !== "place" || c.level === "full" || c.waived) continue;
      const g: Gap = {
        cls: "country",
        reason: c.level === "partial" ? "not_enforced" : "no_field",
        level: c.level,
        ...(s.parent_key !== null ? { unit_ar: stageUnitStr(s) } : {}),
        ...(deliveredStages.length > 1 ? { stage_ar: stageLabelOf(s.key, stageUnits) } : {}),
      };
      const first = gapLinesAr([g])[0];
      if (first && first !== GAP_CHOICE_LINE_AR) insertBeforeChoice(first);
    }
  }

  const stageLines: Array<{ stageKey: string; lines: string[] }> = [];
  for (const s of plan.stages) {
    const places = validByKey.get(s.key);
    if (!places || places.length === 0) continue;
    const hasDeliveredChild = plan.stages.some((c) => c.parent_key === s.key && c.deliver);
    if (!s.deliver && !hasDeliveredChild) continue;

    const eng = s.engine;
    const sets: Array<Record<string, unknown>> = eng
      ? [
          ...(eng.sources?.length ? eng.sources.map((x) => x.params) : [eng.params]),
          ...(eng.alternatives ?? []).map((a) => a.params),
        ].filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
      : [];

    const placeBound = (p: { label_ar: string; value: string }, setParams: Record<string, unknown>): boolean => {
      const valueNeedle = p.value.trim().toLowerCase();
      const labelNeedle = p.label_ar.trim().toLowerCase();
      return (Boolean(valueNeedle) && valueHasPlace(setParams, valueNeedle))
        || (Boolean(labelNeedle) && valueHasPlace(setParams, labelNeedle));
    };

    const allSetsBound = sets.length > 0 && sets.every((set) => places.some((p) => placeBound(p, set)));
    const anySetBound = sets.length > 0 && sets.some((set) => places.some((p) => placeBound(p, set)));
    const heldPlaces = places.filter((p) => sets.some((set) => placeBound(p, set)));
    const unheldPlaces = places.filter((p) => !sets.some((set) => placeBound(p, set)));
    const mode: "all" | "mixed" | "none" = !anySetBound ? "none" : (allSetsBound && unheldPlaces.length === 0) ? "all" : "mixed";

    const cityKeys = placeKeysOfValues(places.map((p) => p.label_ar));
    const hasFullPlaceConstraint = (constraints[s.key] ?? []).some((c) => c.kind === "place" && c.level === "full" && !c.waived);
    const exactCityRowFilter = hasFullPlaceConstraint
      && cityKeys.length > 0
      && cityKeys.every((k) => k.includes(":"))
      && (s.filters ?? []).some((f) =>
        f.kind === "place"
        && isEnabled(f)
        && f.level === "full"
        && Array.isArray(f.places)
        && cityKeys.every((k) => f.places!.includes(k))
      );

    const lines: string[] = [];
    if (exactCityRowFilter) {
      if (mode === "none") {
        const city = places.map((p) => p.label_ar).join(" و");
        lines.push(`المصدر ما بيسمحش بتحديد ${city} في البحث، وبنراجع المكان قبل التسليم.`);
      }
    } else if (mode === "all") {
      const city = places.map((p) => p.label_ar).join(" و");
      lines.push(`هنبحث في ${city}، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.`);
    } else if (mode === "mixed") {
      const city = heldPlaces.map((p) => p.label_ar).join(" و");
      lines.push(`هنحدد ${city} في المصادر اللي بتسمح بده، وممكن تظهر نتائج من أماكن تانية.`);
      for (const p of unheldPlaces) {
        lines.push(`مش هنقدر نحدد ${p.label_ar} في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».`);
      }
    } else {
      const city = places.map((p) => p.label_ar).join(" و");
      lines.push(`مش هنقدر نحدد ${city} في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».`);
    }
    if (lines.length > 0) stageLines.push({ stageKey: s.key, lines });
  }

  if (stageLines.length === 0) return out;
  const addPrefix = stageLines.length >= 2;
  const checkedLines: string[] = [];
  for (const entry of stageLines) {
    const prefix = addPrefix ? `في ${stageLabelOf(entry.stageKey, stageUnits)}، ` : "";
    for (const rawLine of entry.lines) {
      const checked = checkCustomerText(`${prefix}${rawLine}`);
      if (checked.issues.length === 0) checkedLines.push(checked.text);
    }
  }
  const joined = checkedLines.join(" ");
  if (joined) insertBeforeChoice(joined);
  return out;
}

export function customerPlanView(plan: PricedPlan, options: { now?: number } = {}) {
  const now = options.now ?? Date.now();
  const split = repliesSplitOf(plan);
  // what the card promises about the items is backed by the filters that are switched ON: a line of the model that promises one is shown only while its filter is on, and a filter that is on gets its own sentence, built by code
  const assumptions = assumptionLinesOf(plan);
  // fewer than the customer asked for: the reason the card shows next to the one target number
  const notes = projectPlaceNotes(plan, [...(plan.notes_ar ?? []), ...listCapLinesAr(plan), ...(plan.quantity?.reason_ar ? [plan.quantity.reason_ar] : []), ...childRuleLinesAr(plan.stages), ...repliesLinesAr(plan), ...roleLinesAr(plan.stages), ...priceIncludesLinesAr(plan), ...platformCostNotesAr(plan.stages), ...plan.stages.filter((s) => (s.unresolved_sources ?? []).length > 0 && (s.filters ?? []).some((f) => f.kind === "account" && isEnabled(f))).map((s) => unresolvedSourcesLineAr(s.unresolved_sources!)), ...(plan.stages.some((s) => (s.approx_dates ?? []).length > 0) ? [APPROX_DATES_CARD_LINE_AR] : [])]);
  const unservedSteps = plan.unserved_steps ?? [];
  const unservedResult = unservedSteps.map(unservedResultLineAr);
  const contactResult = contactResultLineAr(plan.stages.flatMap((stage) => stage.deliver ? (stage.unmet_contact_asks_ar ?? []) : []));
  if (contactResult) unservedResult.push(contactResult);
  return {
    summary_ar: firstSentenceAr(plan.summary_ar),
    // a plan built by the compiler says so (the orders page promises a finished mission the judged total only for those: one number on every surface)
    ...(plan.compiled?.by === "compiler" ? { compiled: true } : {}),
    ...(notes.length ? { notes_ar: notes } : {}),
    ...(assumptions.length ? { assumptions_ar: assumptions } : {}),
    ...(() => {
      if (plan.compiled?.llm) {
        const parts = publicRequestPartsAr(plan);
        return parts.length > 0 ? { request_parts_ar: parts } : {};
      }
      return Array.isArray((plan.compiled as any)?.llm?.request_parts_ar) && (plan.compiled as any).llm.request_parts_ar.length > 0 ? { request_parts_ar: ((plan.compiled as any).llm.request_parts_ar as unknown[]).map(String).slice(0, 5) } : {};
    })(),
    ...(plan.quantity ? { quantity: { requested: plan.quantity.requested, target: plan.quantity.target, stage_key: plan.quantity.stage_key } } : {}),
    ...(unservedSteps.length > 0 ? { unserved_ar: unservedSteps.map(unservedStepLineAr) } : {}),
    ...(unservedResult.length > 0 ? { unserved_result_ar: unservedResult } : {}),
    stages: plan.stages.map((s) => {
      const hiddenStatus = emailStatusKeysOf(plan.contact_steps, s);
      const columns = s.columns.filter((c) => !isInternalColumn(c) && !hiddenStatus.has(c.key)).map(publicColumn);
      const epNoun = (endpointMetadataOverlay as Record<string, any>)[s.endpoint_id]?.item_noun_ar;
      return {
        key: s.key, title_ar: publicStageTitleAr(s, plan), expected_rows: s.planned_rows, parent_key: s.parent_key, deliver: s.deliver, columns,
        // NOV 7 2026: a link is never cut (a cut permalink opened nothing); every other cell keeps its limit. `links_whole` marks a stage written under that rule (sampleLinks.ts)
        sample_rows: s.sample_rows.filter((r) => sampleRowPasses(s, r, now)).slice(0, CUSTOMER_SAMPLE_ROWS).map((r) => Object.fromEntries(columns.map((c) => [c.key, approxSampleCellAr(r, c.key) ?? sampleCellText(s.engine?.built_by === "code" ? formatSampleValueAr(r[c.key], { column: isLanguageColumn(c.title_ar, c.key) ? "language" : undefined }) : String(r[c.key] ?? ""), SAMPLE_CELL_CHARS)]))),
        links_whole: true,
        ...(s.how_ar ? { how_ar: s.how_ar } : {}),
        ...(epNoun ? { item_noun_ar: epNoun } : (s as any).item_noun_ar ? { item_noun_ar: (s as any).item_noun_ar } : {}),
        ...(s.unit_noun_ar ? { unit_noun_ar: s.unit_noun_ar } : {}),
        ...(s.replies_open ? { replies_open: true } : {}),
        ...(split && split.repliesKey === s.key ? { replies_counted: split.counted, replies_open_rows: split.openRows } : {}),
        ...(s.children_open && !s.per_parent_asked ? { children_open: true } : {}),
        // the share of the sampled items the plan expected to match (a ratio, no money): the live tracker uses it to judge how much must be read before the target is reached
        ...(typeof s.yield_share === "number" ? { yield_share: Math.round(s.yield_share * 1000) / 1000 } : {}),
      };
    }),
    price: {
      unit_price_points: plan.price.unitPricePoints,
      reserve_points: plan.price.reservePoints,
      max_charge_points: plan.price.maxChargePoints,
      delivered_rows: plan.price.deliveredRows,
      ...(split ? { counted_rows: split.countedRows, counted_max_points: split.countedMaxPoints, open_rows: split.openRows, open_max_points: split.openMaxPoints } : {}),
      ...(plan.price.rule === 2 ? { min_charge_points: plan.price.minChargePoints ?? 0, minimum_line_ar: minimumLineAr(plan.price.settings), ...(plan.price.minApplied ? { min_applied: true } : {}) } : {}),
      ...(plan.price.listedRate ? { listed_rate: { unit_points: plan.price.listedRate.unitPoints, noun_ar: plan.price.listedRate.nounAr } } : {}),
      ...(plan.price.executionFundingApplied ? { execution_funding_applied: true } : {}),
    },
    expected_minutes: estimateMissionMinutes(plan.stages.map((s) => ({ rows: s.planned_rows, msPerRow: s.measured_ms_per_row ?? null }))),
    // C3: the mission runs on its free sources only (a split stage on its free side, the whole price provider-free); the done card uses it to offer the paid sources if it delivered short
    ...(plan.price.providerFree === true && plan.stages.some((s) => s.paid_sources?.on === false) ? { free_only: true } : {}),
    edit: planEditorView(plan),
  };
}
