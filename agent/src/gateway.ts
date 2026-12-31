import { corporateDomainOf } from "../../src/lib/agentMission/customerExclusion";
import { isPlaceholderCompanyUrl } from "../../src/lib/agentMission/companyIdentity";
import { missingRequiredInputs } from "../../src/lib/treg/requiredInputs";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { bindFundedTregTransport, executeTregCall, serializeProviderParams, type TregCallOptions, type TregCallResult, maxTregAttempts } from "../../src/functions/shared/tregClient";
import type { CallRecorder } from "../../src/lib/server/multiProvider/adapterTypes";
import { commitTregSpend, commitTregSpendAcknowledged, tregCallStatusOf, tregCapabilityIdOf } from "../../src/lib/server/tregCallRecord";
import type { JobCallBudget } from "../../src/lib/server/callBudget";
import { runSensitiveCall, sensitiveRefusalAr, type SensitiveRefusal } from "../../src/lib/server/sensitiveAccess";
import { digestValue, buildShapeDigest } from "../../src/lib/modelPlanner/digest";
import { callEstimateUsd, declaredRequestCapUsd, unitCost } from "../../src/lib/modelPlanner/pricing";
import { toolCatalogSearch, toolDescribeEndpoint } from "../../src/lib/modelPlanner/tools";
import { blockedEndpointReason, getValidatedAdditions } from "../../src/lib/treg/blockList";
import { endpointCostUsd, holdUsdOf, isSellable, type CatalogEndpoint, type TregCatalog } from "../../src/lib/treg/catalog";
import { declaredEnumViolation } from "../../src/lib/treg/inputEnums";
import { getPollEndpoints, hasUsablePrice, isDocumentedFreeEndpoint } from "./llmPlanner/catalogView";
import { categoryOf, policyVerdict, type AccountAccess } from "../../src/lib/treg/dataPolicy";
import { AGENT_FIRST_ROWS, AGENT_PLANNING_STAGE_RESERVE_SHARE } from "../../src/lib/agentMission/constants";
import { sessionRestriction } from "../../src/lib/agentMission/sources";
import { isListingEndpoint, sourceInputOf } from "../../src/lib/agentMission/namedRoutes";
import { EMAIL_FINDER_CAPABILITIES, contactFinderKind, contactSampleCapUsd, contactSampleMessage, contactSampleRefusal, type ContactFinderKind } from "../../src/lib/agentMission/contactSampling";
import { PHONE_CAPABILITIES } from "../../src/lib/agentMission/peopleCheck";
import { oneCallUsd } from "../../src/lib/agentMission/planningBudget";
import { allRankedHelpers, finderRankKey, finderTakesFacts, personFactsOfCall } from "../../src/lib/agentMission/contactFinders";
import { rankEndpoints, type StatsMap } from "../../src/lib/agentMission/sourceRanking";
import type { AgentStore, CallPhase, CallRow } from "./types";
import { gateAfter, gateBefore, type GateBefore, type GateContext } from "../../src/lib/server/spendGate/gate";
import { MAX_SINGLE_OPERATION_USD, providerCallBound, tregCallBoundUsd } from "../../src/lib/server/spendGate/bounds";
import { callMoney, floorMicroUsd } from "../../src/lib/server/callBudget";
import { classifyTregCharge } from "../../src/lib/server/tregCharge";
import { PROVIDER_RESERVATION_TTL_SECONDS, spendReservationKey } from "./spendGateKeys";
import { LIMIT_PARAM_NAMES } from "../../src/lib/treg/limitParamNames";
import { billItemsCount, billItemsOverMax, billRequestCapUsd, billRowsOf, GATEWAY_DEFAULT_PAGE_ROWS, itemCount, PER_RECORD_UNITS, sealBillRows } from "../../src/lib/treg/billRows";
import { jobConfigOf, jobMaxTotalMsOf, jobPollIdsOf, jobSizeInvalid, jobSizeOf } from "../../src/lib/treg/asyncJobs";
import { runTregJob, type JobChargeSource, type JobClock } from "./tregJob";
import { isCompanyListEntry } from "../../src/lib/agentMission/countEvidence";

/**
 * P0 (15 Nov 2026): THE FINGERPRINT OF A CALL'S COMPLETE INPUTS, kept in its digest as `__params_sig`. The digest cuts every text at 80 characters, so a re-planning that matched a saved page by the digest could take a page of a DIFFERENT
 * query whose first 80 characters are the same (a long research query keeps its account, period and filters after them). The planner matches a saved page by this fingerprint when the record has one (compiled.ts `sameInputs`).
 * Keys are sorted, so the order inputs were written in does not matter. Not a secret: inputs never carry a token.
 */
export const PARAMS_SIG_KEY = "__params_sig";
const WITHHELD_VALUE = "[withheld]";
/** DT-20261212-crawl4ai-usage-cost F2: the trace-only flag of a job-only call row (where its booked amount came from). Never part of the inputs' signature; no catalog input has this name. */
export const COST_BASIS_KEY = "cost_basis";
export function paramsSignature(params: Record<string, unknown>): string {
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v);
  return createHash("sha256").update(JSON.stringify(canon(params))).digest("hex").slice(0, 32);
}

/**
 * THE GATEWAY: the only way the agent reaches TREG. Three tools — catalog_search, describe_endpoint, treg_call — and `treg_call` enforces, IN CODE, before every call, in this order:
 *
 *   1. isSellable          the endpoint is in the sellable catalog snapshot (a made-up id, an own-account or a paused endpoint is not);
 *   2. the block list      write actions, own_account, apollo, datagma, policy-blocked, not-sellable (src/lib/treg/blockList.ts);
 *   3. the data policy     a SENSITIVE endpoint only for the admin or an account marked verified business, through the audited path (runSensitiveCall);
 *   4. the parameters      every required input present, unknown inputs dropped;
 *   5. the mission budget  the USD budget of the phase (planning 0.05; execution 40% of the approved reserve's value, floor 0.005): a call that would pass it is NOT made;
 *   6. the provider's daily cap and the record  reserve_provider_spend_atomic BEFORE the call; if the spend cannot be recorded the call is not made;
 *   6b. ROUND 62, the hard spend gate (DIGER_SPEND_GATE; unset = off = this step does nothing): the call's BOUND, which is the route cap SENT to TREG
 *      (X-Treg-Route-Max-Cost, the same number), is reserved against the owner's grant; in enforce mode a refusal, a database error or a slow answer means
 *      the call is NOT made (refusal «spend_gate»). Observe mode only records: it is NOT budget enforcement;
 * and after the call it
 *   7. commits the ACTUAL charge into provider_costs (commit_provider_spend_v2), writes a mission_calls row, saves the FULL raw answer to the private bucket, and returns to the model
 *      a SHAPE DIGEST and the FIRST ROWS only, never a large page. The model never sees a price of its own mission, and a refused call costs nothing.
 *
 * Nothing in this file decides what the customer pays; it only records what was spent.
 */
export const GATEWAY_CALL_TIMEOUT_MS = 90_000;
export const GATEWAY_UNKNOWN_PRICE_ESTIMATE_USD = 0.01;
export { GATEWAY_DEFAULT_PAGE_ROWS };
/** The amount one request may take when no budget anywhere limits it (the client's old default header): reserved like any other amount (DT-20261119-11). */
export const GATEWAY_NO_CEILING_REQUEST_USD = 0.05;
/** The most real sample calls the PLANNING may make to one source once it has given rows: the rest of the planning budget is for the other stages (a post search and its comments, a company search and its employees). */
export const GATEWAY_MAX_SAMPLES_PER_SOURCE = 2;
/** A source that lists the items of ONE named source (a channel's videos, an account's posts) is sampled once per named source: each new source value is a sample of its own (the live YouTube request named three channels and the third search of one source was refused), up to this many samples of the endpoint, and at most twice per source value. */
export const GATEWAY_MAX_NAMED_SOURCE_SAMPLES = 8;

export type RefusalCode =
  | "not_sellable" | "blocked" | "sensitive_not_allowed" | "purpose_required" | "daily_limit" | "audit_unavailable"
  | "missing_params" | "over_budget" | "daily_cap" | "recording_unavailable" | "needs_login" | "repeat_sample" | "stage_reserved" | "contact_sample" | "spend_gate" | "repeat_validation_failed" | "outside_free_plan" | "free_plan_charged" | "count_unproven" | "hold_above_money" | "job_expired" | "job_in_flight";

export type GatewayCallResult =
  | { ok: true; call_id: string; charge_usd?: number | null; reserved_usd?: number; http_status: number; rows_in_page: number; has_more: boolean | null; next_cursor: string | null; shape: unknown; first_rows: unknown[]; warnings: string[]; saved: string; funded_auxiliary?: unknown; /** the JavaScript expression that reads this page's rows in run_code */ rows_in_code?: string; stop_reason?: string }
  | { ok: false; call_id: string; refused: RefusalCode; message: string }
  | { ok: false; call_id: string; failed: true; http_status: number; message: string; /** THIS call's own charge (USD) when it is known, null when it is not; and what was reserved for it (DT-20261119-11 D3) */ charge_usd?: number | null; reserved_usd?: number;
      /** O-GH-LIST F1.2: a journaled job that timed out and can be resumed by repeating the same call (no new submit) */ resumable?: true;
      /** O-GH-LIST F1.2: a journaled job whose submit may have gone out and that did not deliver: the stage ends (a repeat would be refused before send) */ final?: true };

export interface GatewayCallInput {
  endpoint_id?: unknown;
  params?: unknown;
  purpose?: unknown;
  why?: unknown;
  /** A capped stage's money left for this call (USD). */
  spend_limit_usd?: unknown;
}

/** Verified by the server before it constructs a phase- and stage-scoped caller. */
export interface FundedSchedule {
  endpointId: string;
  params: Record<string, unknown>;
  pageSize: number | null;
  maxPages: number;
  maxPerCallMicros: number;
  maxTotalMicros: number;
}

interface FundedScope {
  schedule: FundedSchedule;
  role: "delivery" | "count" | "schema";
}

export interface FundedRequestDescriptor {
  pageSizeKey?: string;
  positionKey?: string;
  minPageSize?: number;
  maxPageSize?: number;
  exactlyOne?: boolean;
  filterKey?: string;
  filterBindings?: Record<string, string>;
  /** per bound filter: the live column it binds to and, for an enumerated filter, the verified values (frozen from the provider's free values answer) */
  filterContract?: Record<string, { column?: string; type?: string; mode?: string; values?: string[] | null; kind?: string }>;
}

/** D-0330 DEFAULT-DENY: a filter is sendable in a funded search ONLY when the reviewed catalog marks it categorical (exact values). Unmarked, any other kind, or an unknown key → false. Reads catalog data only (no name list). */
export const sendableFilter = (request: FundedRequestDescriptor | undefined, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(request?.filterContract ?? {}, key) && request?.filterContract?.[key]?.kind === "categorical";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

export interface FundedResultDescriptor {
  rowsPath?: string;
  objectPath?: string;
  successPath?: string;
  identityKey?: string;
  matchInput?: string;
  fields?: string[];
  morePath?: string;
  positionPath?: string;
  filterFields?: Record<string, string>;
  countPath?: string;
  schemaPath?: string;
  schemaKeyPath?: string;
  schemaTypePath?: string;
  schemaSearchablePath?: string;
  schemaFilterKeysPath?: string;
}

function valueAt(value: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  return path.split(".").reduce<unknown>((node, field) =>
    node !== null && typeof node === "object" && Object.hasOwn(node, field)
      ? (node as Record<string, unknown>)[field]
      : undefined, value);
}

export function canonicalFundedDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const domain = input.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  return domain.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
    && !isPlaceholderCompanyUrl(domain) ? corporateDomainOf(domain) : null;
}

function projectedFundedValue(input: unknown): string | number | boolean | undefined {
  if (typeof input === "string") return input.length > 0 && input.length <= 256 && !/[\u0000-\u001f]/.test(input) ? input : undefined;
  if (typeof input === "number") return Number.isFinite(input) ? input : undefined;
  if (typeof input === "boolean") return input;
}

function projectFundedResult(data: unknown, params: Record<string, unknown>, role: FundedScope["role"], descriptor: FundedResultDescriptor, request?: FundedRequestDescriptor) {
  if (role === "count") {
    const count = valueAt(data, descriptor.countPath);
    return { data: null, auxiliary: isMicroAmount(count) ? count : null };
  }
  if (role === "schema") {
    const schema = valueAt(data, descriptor.schemaPath);
    const columns = Array.isArray(schema) && schema.length <= 200 ? schema : [];
    const auxiliary = columns.flatMap((entry) => {
      const key = valueAt(entry, descriptor.schemaKeyPath ?? "key");
      const type = valueAt(entry, descriptor.schemaTypePath ?? "type");
      const searchable = valueAt(entry, descriptor.schemaSearchablePath ?? "searchable");
      const filterKeys = valueAt(entry, descriptor.schemaFilterKeysPath);
      const bindings = Array.isArray(filterKeys) && filterKeys.length <= 20
        ? filterKeys.filter((field): field is string => typeof field === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(field))
        : [];
      return typeof key === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key)
        && typeof type === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(type)
        && typeof searchable === "boolean" ? [{ key, type, searchable, bindings }] : [];
    });
    return { data: null, auxiliary };
  }
  const { rowsPath, objectPath, successPath, identityKey, matchInput, fields, morePath, positionPath } = descriptor;
  const inputDomain = matchInput ? canonicalFundedDomain(params[matchInput]) : null;
  const inputRows = objectPath
    ? valueAt(data, successPath) === true && inputDomain !== null ? [valueAt(data, objectPath)] : []
    : valueAt(data, rowsPath);
  const limit = request?.pageSizeKey ? params[request.pageSizeKey] : 1;
  // A delivered row must match an approved value on every bound filter; a filter without a declared proof field, or a row that cannot be checked, is not delivered.
  const filterKey = request?.filterKey;
  const bound = filterKey ? params[filterKey] : undefined;
  const filterCheck = !filterKey ? null : bound !== null && typeof bound === "object" && !Array.isArray(bound) && Object.keys(bound).length > 0
    ? Object.entries(bound as Record<string, unknown>) : [];
  const fold = (value: unknown, field: string): string | null => field === identityKey ? canonicalFundedDomain(value)
    : typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").toLowerCase() : null;
  const rowMatches = (row: unknown): boolean => filterCheck === null || (filterCheck.length > 0 && filterCheck.every(([key, wanted]) => {
    const field = descriptor.filterFields?.[key];
    if (!field || !Object.hasOwn(descriptor.filterFields!, key)) return false;
    const actual = fold(valueAt(row, field), field);
    return actual !== null && (Array.isArray(wanted) ? wanted : [wanted]).some((value) => fold(value, field) === actual);
  }));
  const rows = (Array.isArray(inputRows) && isMicroAmount(limit) ? inputRows.slice(0, limit) : []).flatMap((row) => {
    const domain = canonicalFundedDomain(valueAt(row, identityKey));
    if (!domain || !identityKey || (matchInput && domain !== inputDomain) || !rowMatches(row)) return [];
    const values = (fields ?? []).flatMap((field) => {
      const value = projectedFundedValue(valueAt(row, field));
      return value === undefined ? [] : [[field, value] as const];
    });
    return [{ ...Object.fromEntries(values), [identityKey]: domain }];
  });
  const more = valueAt(data, morePath);
  const cursor = valueAt(data, positionPath);
  return {
    data: {
      rows,
      has_more: more === true && rows.length > 0 && request?.positionKey !== undefined
        && isMicroAmount(cursor) && cursor > Number(params[request.positionKey]),
      ...(isMicroAmount(cursor) && request?.positionKey !== undefined && cursor > Number(params[request.positionKey]) ? { next_cursor: cursor } : {}),
    },
    auxiliary: null,
  };
}

export interface GatewayDeps {
  /**
   * DT-20261205-size-one-pr (D-0468 1): planning only. While this returns null, every call to a COMPANY LIST endpoint (trusted catalog identity: platform / capability ids, never the Arabic noun) and every
   * funded (companies) call is refused before any record of spend, reservation or transport. Absent: no such check (execution, other callers).
   */
  countProof?: () => { companies: number } | null;
  /**
   * Execution of a plan SOLD AS PROVIDER-FREE (D-0430 / R-P0-4, DT-20261203-no-minimum FIX 1: plan.ts `providerFreeEndpointIdsOf`, with the async poll tools of those ids): the only endpoint ids this gateway
   * may call. Any other id is refused before any reservation, request or cost. Absent: no such limit (every other plan).
   */
  onlyEndpointIds?: ReadonlySet<string>;
  /**
   * THE ZERO-SPEND GUARD of a plan sold as provider-free (D-0430 / R-P0-4, DT-20261203-no-minimum P0 commit), independent of the plan's proof: its provider execution budget is USD 0. A call whose pre-call
   * estimate (`estimateCallUsd`: the catalog price; unknown = not zero) is above zero is refused before any record, reservation or request, and once ANY call of the job reports a positive charge (or the
   * job's call budget shows any spend) every further call is refused. The settlement stays the sealed quote (the customer never pays more than the card).
   */
  zeroSpendOnly?: true;
  /** Planning only: the most samples of one source that gave rows (default GATEWAY_MAX_SAMPLES_PER_SOURCE). The LLM planner reads more pages while it measures what a source holds, and plans again after the customer answers; the planning budget still bounds the spend. */
  maxSamplesPerSource?: number;
  store: AgentStore;
  /** Supabase client, for the sensitive-lookup audit only. */
  client: unknown;
  missionId: string;
  userId: string;
  /** The job of the approved mission; null while planning (no job exists yet). */
  jobId: string | null;
  phase: CallPhase;
  access: AccountAccess;
  catalog: TregCatalog;
  budget: JobCallBudget;
  recorder: CallRecorder;
  /** Commits a cost row; a real commit resolves true/false (F5: an unacknowledged release stops the amount ladder), a fake may resolve to nothing (taken as acknowledged). */
  commit?: (...args: Parameters<typeof commitTregSpend>) => Promise<boolean | void>;
  call?: (options: TregCallOptions) => Promise<TregCallResult>;
  /** DT-20261208-crawl4ai-fix: the pause and the clock of a job-only source's polls (tests pass a fake; default: real time). */
  jobClock?: JobClock;
  /** The worker's own TREG key (TREG_TOKEN): used while the TREG key pool's switch is OFF or the pool cannot be read (then it is the main key); with the switch ON the pool's active key is used. */
  token?: string;
  /** Used as the purpose of a sensitive lookup when the model gives none. */
  defaultPurpose: string;
  /** Call counter, shared by the whole mission (continues after a restart). */
  counter: { seq: number };
  /** Planning only: how many stages the plan will have and the planning budget (USD): a share of it is kept for the first sample of every stage not sampled yet. */
  /** Planning only: the calls this mission has already recorded. The gateway lives one run; a customer's answer starts a new one, so what was sampled (stages, sources, contact kinds) and what the contact samples cost are rebuilt from the record, never forgotten. */
  priorCalls?: ReadonlyArray<CallRow>;
  /** The measured ranking of the sources (planning), to pick the cheapest ranked contact finder; absent: the catalog's own prices. */
  stats?: StatsMap;
  stageBudget?: { stages: number; budgetUsd: number; /** The USD kept for the first sample of each stage (code sized it from the sources' prices: planningBudget.ts); absent: the flat share of the budget for every stage. */ reservesUsd?: number[] };
  /** ROUND 62: the hard spend gate of this mission (agent/src/spendGateWiring.ts). Absent or mode "off": nothing changes. */
  spendGate?: GateContext;
  /** Serialize provider admission against one phase budget and recheck lease ownership before dispatch. */
  providerAdmission?: {
    run: (call: () => Promise<GatewayCallResult>) => Promise<GatewayCallResult>;
    ownsPhase: () => Promise<boolean>;
    /** True while this phase keeps a durable record of every ordinary provider charge. */
    recordsSpend?: () => boolean;
  };
}

const clip = (s: unknown, n: number): string => String(s ?? "").slice(0, n);

/**
 * WHERE THE ROWS OF A SAVED PAGE ARE, AS CODE (round 52, planner reliability): in six recorded evaluation runs the real planner mapped `inputs.call_N.data.items` (the run_code example) on pages whose rows were at `items`, at `data` or at the
 * root, got an EMPTY array, and its plan was refused for its sample rows (J3, Z16, Z35). The answer of every sample now says the exact expression; the rows and the rules are unchanged. Null when the page has no list.
 */
export function rowsExpressionOf(callId: string, listPath: string | null | undefined, strategy?: string | null): string | null {
  if (!listPath) return null;
  const base = `inputs.${callId}`;
  const expr = listPath === "root" ? base : base + listPath.split(".").map((p) => (/^[A-Za-z_$][\w$]*$/.test(p) ? `.${p}` : /^\d+$/.test(p) ? `[${p}]` : `[${JSON.stringify(p)}]`)).join("");
  // an answer that IS one record (a profile, a company detail) is one row: wrapped, so the mapping code is the same as for a list
  return strategy === "single_object" || strategy === "root_object" ? `[${expr}]` : expr;
}

function pageRowsOf(endpoint: CatalogEndpoint, params: Record<string, unknown>): number {
  // DT-20261218-treg-price-holds (D-0649): a declared bill names the field TREG reserves rows on (nested paths included), its default and its maximum
  const billed = billRowsOf(endpoint, params);
  if (billed !== null) return billed;
  // D-0688 option A: a job that declares `estimate_rows: "list_items"` (data, overlay async_config) is billed per item sent: its rows are the list it sends, no 10-row default
  const listItems = requiredListItemsOf(endpoint, params);
  if (listItems > 0 && jobConfigOf(endpoint)?.estimate_rows === "list_items") return listItems;
  const input = endpoint.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));
  const asked = input ? Number(params[input.name]) : NaN;
  const dflt = input ? Number(input.default) : NaN;
  const n = Number.isFinite(asked) && asked > 0 ? asked : Number.isFinite(dflt) && dflt > 0 ? dflt : GATEWAY_DEFAULT_PAGE_ROWS;
  const rows = Math.max(1, Math.floor(input?.maximum ? Math.min(n, input.maximum) : n));
  // DT-20261220-estimate-list-size: a per-record call is priced at least at the items of the list it SENDS (raise only: never below the rows above)
  return Math.max(rows, listItems);
}

/**
 * THE LIST A PER-RECORD CALL SENDS (DT-20261220-estimate-list-size, CTO GO eb56d98d): the items of the endpoint's ONE required array input, from catalog metadata (no tool name).
 * 0 when the unit is not per-record, when the endpoint has no required array input or more than one, or when the list is absent. An array counts its length, a string its non-empty comma-separated parts.
 */
function requiredListItemsOf(endpoint: CatalogEndpoint, params: Record<string, unknown>): number {
  if (!PER_RECORD_UNITS.has(String(endpoint.cost?.unit ?? "").toLowerCase())) return 0;
  const lists = endpoint.inputs.filter((i) => i.required === true && /^array/i.test(String(i.type ?? "")));
  if (lists.length !== 1 || !lists[0].name) return 0;
  return params && Object.prototype.hasOwnProperty.call(params, lists[0].name) ? itemCount(params[lists[0].name]) : 0;
}

export const isCatalogPollEndpoint = (endpointId: string, catalog: TregCatalog): boolean =>
  getPollEndpoints(catalog).has(endpointId);

export const isZeroFreeEndpoint = (endpoint: CatalogEndpoint): boolean =>
  isDocumentedFreeEndpoint(endpoint);

/** What a call may cost for the budget check: the catalog price of the call (or of the page asked for, for a per-record price); 0 for a documented free endpoint; a flat guess when the catalog has none. */
export function estimateCallUsd(endpoint: CatalogEndpoint, params: Record<string, unknown>, catalog: TregCatalog): number {
  if (isZeroFreeEndpoint(endpoint)) return 0;
  const cost = unitCost(endpoint, catalog);
  // a job-only source's rows are its sealed size input (DT-20261208-crawl4ai-fix P0-2): the sample, the quote, the estimate and the call all use one size
  if (cost) return Math.max(callEstimateUsd(cost, jobSizeOf(endpoint, params) ?? pageRowsOf(endpoint, params)), 0.000001);
  const catalogUsd = endpointCostUsd(endpoint);
  return catalogUsd !== null && catalogUsd > 0 ? catalogUsd : GATEWAY_UNKNOWN_PRICE_ESTIMATE_USD;
}

let cachedContracts: Map<string, { max_page_size: number | null; page_size_param: string | null; style: string | null }> | null = null;

export function clearCachedContracts(): void {
  cachedContracts = null;
}

function loadContractsRegistry(): Map<string, { max_page_size: number | null; page_size_param: string | null; style: string | null }> {
  if (cachedContracts) return cachedContracts;
  cachedContracts = new Map();
  try {
    const dir = path.join(process.cwd(), "data", "treg");
    const p1 = path.join(dir, "adapter_contracts.json");
    if (existsSync(p1)) {
      const raw = JSON.parse(readFileSync(p1, "utf-8"));
      if (Array.isArray(raw?.endpoints)) {
        for (const ep of raw.endpoints) {
          if (ep?.endpoint_id && ep?.pagination) {
            cachedContracts.set(ep.endpoint_id, {
              max_page_size: typeof ep.pagination.max_page_size === "number" ? ep.pagination.max_page_size : null,
              page_size_param: typeof ep.pagination.page_size_param === "string" ? ep.pagination.page_size_param : null,
              style: typeof ep.pagination.style === "string" ? ep.pagination.style : null,
            });
          }
        }
      }
    }
    const p2 = path.join(dir, "treg_research_endpoint_registry.json");
    if (existsSync(p2)) {
      const raw2 = JSON.parse(readFileSync(p2, "utf-8"));
      if (Array.isArray(raw2?.endpoints)) {
        for (const ep of raw2.endpoints) {
          if (ep?.endpoint_id && ep?.pagination) {
            const prev = cachedContracts.get(ep.endpoint_id);
            cachedContracts.set(ep.endpoint_id, {
              max_page_size: typeof ep.pagination.max_page_size === "number" ? ep.pagination.max_page_size : prev?.max_page_size ?? null,
              page_size_param: typeof ep.pagination.page_size_param === "string" ? ep.pagination.page_size_param : prev?.page_size_param ?? null,
              style: typeof ep.pagination.style === "string" ? ep.pagination.style : prev?.style ?? null,
            });
          }
        }
      }
    }
  } catch {
    // Offline/test fallback
  }
  return cachedContracts;
}

export function getContractPagination(
  endpoint?: CatalogEndpoint | null
): { max_page_size?: number | null; page_size_param?: string | null; style?: string | null } | undefined {
  const direct = endpoint?.adapter_contract?.pagination as any;
  const fromRegistry = endpoint?.id ? loadContractsRegistry().get(endpoint.id) : undefined;
  if (!direct && !fromRegistry) return undefined;
  return {
    max_page_size: typeof direct?.max_page_size === "number" ? direct.max_page_size : (fromRegistry?.max_page_size ?? null),
    page_size_param: typeof direct?.page_size_param === "string" ? direct.page_size_param : (fromRegistry?.page_size_param ?? null),
    style: typeof direct?.style === "string" ? direct.style : (fromRegistry?.style ?? null),
  };
}

export const CONTRACT_SINGLE_PAGE_STOP_REASON = "المصدر لا يدعم صفحات أكثر";

/**
 * Phase 5 Part B: Contract-Aware Stop Reason (D-0198 / Commander Design Check).
 * Single-page stop with the honest Arabic stop reason "المصدر لا يدعم صفحات أكثر" (DIGER-TRUTH §6 compliant)
 * occurs ONLY when the contract explicitly specifies that the endpoint has no paging (style: "none").
 * If style is unknown/null or unstated, we do not assume anything either way ("unknown stays null")
 * and allow normal response-driven cursor/has_more processing.
 */
export function contractStopReasonOf(endpoint: CatalogEndpoint | null | undefined): string | null {
  const pagination = getContractPagination(endpoint);
  if (pagination?.style === "none") {
    return CONTRACT_SINGLE_PAGE_STOP_REASON;
  }
  return null;
}

/**
 * Point 3.4: Runtime Page-Size Clamping.
 * Clamps the outgoing limit/page-size parameter to the endpoint's contract max_page_size.
 * STRICT (Zero-Guessing): Clamps ONLY when the endpoint contract explicitly defines BOTH page_size_param AND max_page_size.
 * If contract has no page_size_param or no max_page_size, or endpoint has no contract, parameters remain unchanged.
 * Generic: zero guessing, zero hardcoded parameter name fallbacks, zero provider names.
 */
export function clampOutgoingPageSize(
  endpoint: CatalogEndpoint | null | undefined,
  params: Record<string, unknown>
): Record<string, unknown> {
  const pagination = getContractPagination(endpoint);
  const maxPage = pagination?.max_page_size;
  const paramKey = pagination?.page_size_param;
  if (typeof maxPage !== "number" || maxPage <= 0) return params;
  if (!paramKey || typeof paramKey !== "string" || !paramKey.trim()) return params;

  if (params[paramKey] === undefined) return params;

  const requested = Number(params[paramKey]);
  if (!isNaN(requested) && requested > maxPage) {
    return { ...params, [paramKey]: maxPage };
  }
  return params;
}

/**
 * THE ESTIMATED BOUND OF ONE TREG CALL (DT-20261119-11): the catalog estimate for the call the gateway will really send (the parameters the catalog does not know are dropped, the size clamped to the input's maximum), rounded UP to the micro-dollar and floored at 0.001.
 * It is the SMALLEST amount a call is admitted with, and what a capped stage checks a call against. It is NOT what is sent to the provider: the header is the money that is really left (the amount reserved on every ledger, `tregCall` step 6). Null: not a catalog id or lacks a usable price.
 */
export function fundedCallMicros(endpoint: CatalogEndpoint, catalog: TregCatalog, pageSize: number | null): number | null {
  const rate = unitCost(endpoint, catalog);
  if (!rate || (rate.unit === "record" && (!isMicroAmount(pageSize) || pageSize === 0))) return null;
  const micros = Math.ceil(rate.usd * (rate.unit === "record" ? pageSize! : 1) * 1_000_000 - 1e-7);
  return isMicroAmount(micros) && micros > 0 ? micros : null;
}

export function tregCallBoundOf(endpointId: string, params: Record<string, unknown>, catalog: TregCatalog): number | null {
  const endpoint = catalog.byId.get(endpointId);
  if (!endpoint || !hasUsablePrice(endpoint, catalog)) return null;
  const contract = getValidatedAdditions().byId.get(endpointId)?.contract;
  if (contract) {
    if (contract.role !== "delivery") return 0;
    const request = contract.request as FundedRequestDescriptor | undefined;
    const size = request?.pageSizeKey ? params[request.pageSizeKey] : null;
    if (request?.pageSizeKey && (!isMicroAmount(size) || size < (request.minPageSize ?? 1) || size > (request.maxPageSize ?? 0)
      || !request.positionKey || !isMicroAmount(params[request.positionKey]))) return null;
    const micros = fundedCallMicros(endpoint, catalog, typeof size === "number" ? size : null);
    return micros === null ? null : micros / 1_000_000;
  }
  const clamped = clampOutgoingPageSize(endpoint, params ?? {});
  const known = new Set([...endpoint.inputs.map((i) => i.name), ...(endpoint.pagination ?? [])]);
  const kept = Object.fromEntries(Object.entries(clamped).filter(([k]) => known.has(k)));
  // D-0649: bounded on the request the gateway really sends (the billed rows sealed, tregCall step 4)
  return tregCallBoundUsd(estimateCallUsd(endpoint, sealBillRows(endpoint, kept), catalog));
}

const callIdOf = (n: number) => `call_${String(n).padStart(4, "0")}`;
export const RAW_PATH = (callId: string) => `raw/${callId}.json`;

interface FundedClaim {
  version: 1;
  phase: CallPhase;
  ordinal: number;
  requestDigest: string;
  grantDigest: string;
  callId: string;
  providerCostId: number;
  reservedMicros: number;
}
interface FundedReceipt extends FundedClaim {
  chargedMicros: number;
  outcome: "ok" | "failed";
  projection: string | null;
}

const journalFolder = (phase: CallPhase) => `funded-journal/${phase}`;
const journalPath = (phase: CallPhase, ordinal: number, kind: "claim" | "receipt") =>
  `${journalFolder(phase)}/${String(ordinal).padStart(6, "0")}.${kind}.json`;
const fundedProjectionPath = (phase: CallPhase, ordinal: number) =>
  `funded-projections/${phase}/${String(ordinal).padStart(6, "0")}.json`;

function isMicroAmount(amount: unknown): amount is number {
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0;
}

function validClaim(value: unknown, phase: CallPhase, ordinal: number): value is FundedClaim {
  if (!value || typeof value !== "object") return false;
  const claim = value as Partial<FundedClaim>;
  return claim.version === 1 && claim.phase === phase && claim.ordinal === ordinal
    && typeof claim.requestDigest === "string" && /^[0-9a-f]{32}$/.test(claim.requestDigest)
    && typeof claim.grantDigest === "string" && /^[0-9a-f]{32}$/.test(claim.grantDigest)
    && typeof claim.callId === "string" && /^call_[0-9]{4,12}$/.test(claim.callId)
    && isMicroAmount(claim.providerCostId) && claim.providerCostId > 0
    && isMicroAmount(claim.reservedMicros);
}

function validReceipt(value: unknown, claim: FundedClaim): value is FundedReceipt {
  if (!validClaim(value, claim.phase, claim.ordinal)) return false;
  const receipt = value as Partial<FundedReceipt>;
  return receipt.requestDigest === claim.requestDigest && receipt.grantDigest === claim.grantDigest
    && receipt.callId === claim.callId && receipt.providerCostId === claim.providerCostId
    && receipt.reservedMicros === claim.reservedMicros
    && isMicroAmount(receipt.chargedMicros) && receipt.chargedMicros <= claim.reservedMicros
    && (receipt.outcome === "ok"
      ? receipt.projection === fundedProjectionPath(claim.phase, claim.ordinal)
      : receipt.outcome === "failed" && receipt.projection === null);
}

function parseJournalObject(content: string | null): unknown {
  return content === null ? null : JSON.parse(content);
}

/** A durable record of one ordinary or web provider reservation, written before the send so a lost call row cannot erase its charge. */
export interface PhaseSpendClaim {
  version: 1;
  phase: CallPhase;
  key: string;
  callId: string | null;
  costId: number | null;
  reservedMicros: number;
}
const spendFolder = (phase: CallPhase) => `phase-spend/${phase}`;
const spendPath = (phase: CallPhase, key: string, kind: "claim" | "receipt") => `${spendFolder(phase)}/${key}.${kind}.json`;
const SPEND_KEY = /^[0-9a-f-]{36}$/;

function validSpendClaim(value: unknown, phase: CallPhase, key: string): value is PhaseSpendClaim {
  if (!value || typeof value !== "object") return false;
  const claim = value as Partial<PhaseSpendClaim>;
  return claim.version === 1 && claim.phase === phase && claim.key === key && SPEND_KEY.test(key)
    && (claim.callId === null || (typeof claim.callId === "string" && /^call_[0-9]{4,12}$/.test(claim.callId)))
    && (claim.costId === null || (isMicroAmount(claim.costId) && claim.costId > 0))
    && isMicroAmount(claim.reservedMicros);
}

/**
 * O-GH-LIST F1.2 (PLAN r2 §3): THE JOB JOURNAL of a job-only source whose charge is its submit (`async_config.charge_at_submit`). Two create-only files per phase + SENT params:
 * `<sig>.intent.json` before the submit, `<sig>.job.json` once the submit gave a job id. A later call of the same params resumes the recorded job for $0, or is refused before send; it never submits again.
 * Known gap (G1 r2 N4/T1): a worker that dies after the submit and before the job file is written leaves an intent alone; every later call is then refused `job_in_flight` (nothing sent, the paid job is not read).
 */
const jobFolder = (phase: CallPhase) => `job-journal/${phase}`;
const jobIntentPath = (phase: CallPhase, sig: string) => `${jobFolder(phase)}/${sig}.intent.json`;
const jobFilePath = (phase: CallPhase, sig: string) => `${jobFolder(phase)}/${sig}.job.json`;
export interface JobJournalState { intent: { callId: string; intentAtMs: number } | null; job: { jobId: string } | null }
/** Reads the journal of one job; a file that does not match exactly counts as absent. A read error throws (the call is then refused before any reservation). */
export async function readJobState(store: AgentStore, missionId: string, phase: CallPhase, sig: string, endpointId: string, nowMs: number): Promise<JobJournalState> {
  const read = async (path: string): Promise<Record<string, unknown> | null> => {
    const text = await store.getFile(missionId, path);
    if (text === null) return null;
    try { const v = JSON.parse(text) as unknown; return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
  };
  const same = (v: Record<string, unknown> | null): v is Record<string, unknown> => v !== null && v.version === 1 && v.phase === phase && v.endpointId === endpointId && v.sig === sig;
  const i = await read(jobIntentPath(phase, sig));
  const j = await read(jobFilePath(phase, sig));
  const intent = same(i) && typeof i.callId === "string" && Number.isSafeInteger(i.intentAtMs) && (i.intentAtMs as number) <= nowMs ? { callId: i.callId, intentAtMs: i.intentAtMs as number } : null;
  const job = same(j) && typeof j.jobId === "string" && j.jobId.trim() !== "" && j.jobId.length <= 200 ? { jobId: j.jobId } : null;
  return { intent, job };
}

export async function recordPhaseSpendClaim(store: AgentStore, missionId: string, phase: CallPhase,
  entry: { callId: string | null; costId: number | null; reservedMicros: number }): Promise<PhaseSpendClaim | null> {
  const claim: PhaseSpendClaim = { version: 1, phase, key: randomUUID(), ...entry };
  if (!validSpendClaim(claim, phase, claim.key)) return null;
  try {
    const written = await store.putNewStrict(missionId, spendPath(phase, claim.key, "claim"), JSON.stringify(claim), "application/json");
    return written?.created === true ? claim : null;
  } catch {
    return null;
  }
}

/** The settled charge of a recorded reservation; false when it could not be written (recovery then counts the reservation and freezes the phase). */
export async function recordPhaseSpendReceipt(store: AgentStore, missionId: string, claim: PhaseSpendClaim, chargedUsd: number): Promise<boolean> {
  const chargedMicros = Math.round(chargedUsd * 1_000_000);
  if (!isMicroAmount(chargedMicros)) return false;
  try {
    const written = await store.putNewStrict(missionId, spendPath(claim.phase, claim.key, "receipt"),
      JSON.stringify({ ...claim, chargedMicros }), "application/json");
    return written?.created === true;
  } catch {
    return false;
  }
}

/** Exposure absent from the existing phase call rows. An incomplete or conflicting journal buys no paid capacity. */
export async function readFundedExposure(store: AgentStore, missionId: string, phase: CallPhase, calls: readonly CallRow[]) {
  const claims: Array<{ claim: FundedClaim; receipt: FundedReceipt | null }> = [];
  let lastSequence = 0;
  let additionalMicros = 0;
  let phaseMicros = 0;
  let proven = true;
  let taggedAllowed = true;
  let spendEntries = 0;
  try {
    if (calls.length >= 100_000) throw new Error("phase call listing limit");
    for (const row of calls) {
      if (row.phase !== phase) continue;
      const micros = Math.round(Number(row.cost_usd) * 1_000_000);
      if (!isMicroAmount(micros)) throw new Error("invalid phase charge");
      phaseMicros += micros;
    }
    const listed = await store.listFiles(missionId, journalFolder(phase));
    if (listed.length >= 100_000) throw new Error("journal listing limit");
    const names = new Set(listed.map(({ name }) => name));
    if (names.size !== listed.length) throw new Error("duplicate journal entry");
    const ordinals = [...names].map((name) => {
      const match = /\/(\d{6})\.(?:claim|receipt)\.json$/.exec(name);
      if (!match) throw new Error("invalid journal path");
      return Number(match[1]);
    });
    const last = ordinals.reduce((max, entry) => Math.max(max, entry), 0);
    if (last > names.size || ordinals.some((ordinal) => ordinal < 1)) throw new Error("journal gap");
    const requests = new Set<string>();
    const reservations = new Set<number>();
    const ids = new Set<string>();
    for (let ordinal = 1; ordinal <= last; ordinal += 1) {
      const path = journalPath(phase, ordinal, "claim");
      if (!names.has(path)) throw new Error("journal gap");
      const claim = parseJournalObject(await store.getFile(missionId, path));
      if (!validClaim(claim, phase, ordinal)) throw new Error("invalid journal claim");
      if (requests.has(claim.requestDigest) || reservations.has(claim.providerCostId) || ids.has(claim.callId)) {
        throw new Error("conflicting journal claim");
      }
      requests.add(claim.requestDigest);
      reservations.add(claim.providerCostId);
      ids.add(claim.callId);
      lastSequence = Math.max(lastSequence, Number(claim.callId.slice(5)));

      const receiptPath = journalPath(phase, ordinal, "receipt");
      let receipt: FundedReceipt | null = null;
      if (names.has(receiptPath)) {
        try {
          const stored = parseJournalObject(await store.getFile(missionId, receiptPath));
          if (!validReceipt(stored, claim)) throw new Error("invalid journal receipt");
          receipt = stored;
        } catch {
          proven = false;
        }
      }
      const callId = `${missionId}:${claim.callId}`;
      const references = calls.filter((row) => row.id === callId || row.provider_cost_id === claim.providerCostId);
      const matching = references.filter((row) =>
        row.id === callId && row.phase === phase && row.provider_cost_id === claim.providerCostId && row.status !== "refused");
      const row = matching[0];
      const rowMicros = row ? Math.round(Number(row.cost_usd) * 1_000_000) : 0;
      if (references.length !== matching.length || matching.length > 1 || !isMicroAmount(rowMicros)
        || (row && rowMicros > claim.reservedMicros)
        || (receipt !== null && row && rowMicros !== receipt.chargedMicros)) {
        proven = false;
        receipt = null;
      }
      if (!receipt) {
        taggedAllowed = false;
        // A zero-ceiling helper with no valid receipt could have returned a contradictory charge.
        if (claim.reservedMicros === 0) proven = false;
      }
      additionalMicros += Math.max(0, (receipt?.chargedMicros ?? claim.reservedMicros)
        - (isMicroAmount(rowMicros) ? rowMicros : 0));
      if (!Number.isSafeInteger(additionalMicros)) throw new Error("journal amount overflow");
      claims.push({ claim, receipt });
    }
    if (calls.some((row) => row.phase === phase && row.params_digest?._funded === 1
      && !ids.has(row.id.slice(missionId.length + 1)))) proven = false;

    // Ordinary and web reservations: a charge whose call row was never saved still counts; an unsettled one freezes the phase.
    const spendListed = await store.listFiles(missionId, spendFolder(phase));
    if (spendListed.length >= 100_000) throw new Error("spend listing limit");
    const spendNames = new Set(spendListed.map(({ name }) => name));
    if (spendNames.size !== spendListed.length) throw new Error("duplicate spend entry");
    for (const name of spendNames) {
      const match = /\/([0-9a-f-]{36})\.(claim|receipt)\.json$/.exec(name);
      if (!match || !name.startsWith(`${spendFolder(phase)}/`)) throw new Error("invalid spend path");
      if (match[2] === "receipt" && !spendNames.has(spendPath(phase, match[1], "claim"))) throw new Error("orphan spend receipt");
      if (match[2] !== "claim") continue;
      spendEntries += 1;
      const claim = parseJournalObject(await store.getFile(missionId, name));
      if (!validSpendClaim(claim, phase, match[1])) throw new Error("invalid spend claim");
      let chargedMicros: number | null = null;
      if (spendNames.has(spendPath(phase, claim.key, "receipt"))) {
        const receipt = parseJournalObject(await store.getFile(missionId, spendPath(phase, claim.key, "receipt"))) as (PhaseSpendClaim & { chargedMicros?: unknown }) | null;
        if (!validSpendClaim(receipt, phase, claim.key) || receipt.callId !== claim.callId || receipt.costId !== claim.costId
          || receipt.reservedMicros !== claim.reservedMicros || !isMicroAmount(receipt.chargedMicros)) throw new Error("invalid spend receipt");
        chargedMicros = receipt.chargedMicros;
      }
      const rows = calls.filter((row) => row.phase === phase && row.status !== "refused" && (claim.costId !== null
        ? row.provider_cost_id === claim.costId
        : claim.callId !== null && row.id === `${missionId}:${claim.callId}`));
      if (rows.length > 1) proven = false;
      const rowMicros = rows.length === 1 ? Math.round(Number(rows[0].cost_usd) * 1_000_000) : 0;
      if (!isMicroAmount(rowMicros)) throw new Error("invalid spend row");
      // A call row of a request the provider never answered is not settlement: without a receipt its reservation stays unresolved.
      const unanswered = rows.length === 1 && chargedMicros === null
        && rows[0].params_digest?.charge_unknown === true;
      if (unanswered) {
        proven = false;
        additionalMicros += Math.max(0, claim.reservedMicros - rowMicros);
      } else if (rows.length === 1) additionalMicros += Math.max(0, (chargedMicros ?? 0) - rowMicros);
      else if (chargedMicros !== null) additionalMicros += chargedMicros;
      else {
        proven = false;
        additionalMicros += claim.reservedMicros;
      }
      if (!Number.isSafeInteger(additionalMicros)) throw new Error("spend amount overflow");
    }

    // The phase's durable spend checkpoint above every reconciled charge means a charge left no record: no paid capacity.
    if (getValidatedAdditions().byId.size > 0 || claims.length > 0 || spendEntries > 0) {
      const mission = await store.getMission(missionId);
      const checkpointMicros = Math.round(Number(mission?.[phase === "planning" ? "planning_treg_usd" : "execution_treg_usd"] ?? 0) * 1_000_000);
      if (!isMicroAmount(checkpointMicros) || checkpointMicros > phaseMicros + additionalMicros + 1) proven = false;
    }
  } catch {
    proven = false;
  }
  const totalMicros = phaseMicros + additionalMicros;
  if (!isMicroAmount(totalMicros)) proven = false;
  return { claims, lastSequence, additionalMicros, totalMicros, proven, taggedAllowed: proven && taggedAllowed };
}

const REFUSAL_TEXT: Record<RefusalCode, string> = {
  not_sellable: "this endpoint is not in the catalog you may use; search the catalog and use an id exactly as catalog_search returned it",
  blocked: "this endpoint can never be called (write action, own-account, paused provider or blocked by policy); choose another source",
  sensitive_not_allowed: "this endpoint returns personal data and this account may not use it; choose another source or tell the customer honestly that it cannot be served",
  purpose_required: "a purpose is required for this lookup",
  daily_limit: "the daily limit of this kind of lookup is reached",
  audit_unavailable: "this lookup could not be audited, so it was not made",
  missing_params: "required parameters are missing",
  over_budget: "the budget for source calls of this mission would be passed by this call, so it was NOT made; work with what is already saved or stop and explain honestly",
  daily_cap: "the provider's daily limit has no room for this call, so it was NOT made; stop and explain honestly",
  recording_unavailable: "the call could not be recorded, so it was NOT made; try once more, then stop and explain honestly",
  repeat_sample: "this source was already sampled twice and gave rows both times: a third sample only spends the planning budget (the live Facebook request of 2026-10-29 spent it on three searches of one source and could not sample the next stage). Plan from the samples you have, or sample the OTHER stages and sources the plan still needs",
  stage_reserved: "this call would spend the planning budget kept for the first sample of a stage that has not been sampled yet: sample the next stage of the plan (its parent or its children) first, then come back if budget is left",
  needs_login: "this source refuses this kind of search without the customer's own login, so it was NOT called and cost nothing; sample the next source of the ranking",
  contact_sample: "this contact-finder sample was NOT made (the planning budget is for the stages of the plan)",
  spend_gate: "the owner's spending gate has no approved room for this call, so it was NOT made and cost nothing; work with what is already saved or stop and explain honestly",
  outside_free_plan: "this mission was sold at the provider-free rate, and this source is not one of the free sources its approved plan proves, so it was NOT called and cost nothing; continue with the plan's own sources",
  count_unproven: "the number of companies is not confirmed yet: no company search is sent before the customer confirms it; finish without a plan and the customer is asked",
  free_plan_charged: "this mission was sold at the provider-free rate and a source call has already been charged, so no further source call is made; deliver what was collected",
  hold_above_money: "this source holds more per call than the approved money left can cover, so it was NOT called and cost nothing; use the next source",
  job_expired: "this source's earlier paid job for the same input ran past its time limit; it was NOT sent again and cost nothing",
  job_in_flight: "a paid job for the same input may still be running and cannot be read; it was NOT sent again and cost nothing",
  repeat_validation_failed: "these exact inputs already failed the source's input validation in this planning, so the same call was NOT made again and cost nothing: change the inputs the error named, or sample another source",
};

/**
 * DT-20261128-treg-company-tools PR-5 (D-0308 R4): THE SAME INPUTS THAT FAILED VALIDATION ARE NOT SENT AGAIN. A call is remembered only when the client typed its answer as a validation failure
 * (`validationFailure`: a real HTTP 422, or a real HTTP 400 with a structured per-field report); the record carries the class and the signature of the wire inputs (no "_" key is on the wire).
 * An untyped 400, a 400 made from an HTTP 200 error string, 401/402/403/404/408/429 and 5xx are never remembered.
 */
export const VALIDATION_CLASS_KEY = "_validation_class";
export const VALIDATION_SIG_KEY = "_validation_sig";
export const validationSignature = (endpointId: string, wire: Record<string, unknown>): string =>
  paramsSignature({ endpointId, params: Object.fromEntries(Object.entries(wire).filter(([k]) => !k.startsWith("_"))) });

const FINDER_CAPABILITIES: Record<ContactFinderKind, ReadonlySet<string>> = { email: EMAIL_FINDER_CAPABILITIES, phone: PHONE_CAPABILITIES };

export function createGateway(deps: GatewayDeps) {
  // DT-20261205-size-one-pr (D-0468): a company search of this planning was refused for the count (declared first: tregCall is hoisted)
  let countPending = false;
  const call = deps.call ?? executeTregCall;
  const commit = deps.commit ?? commitTregSpendAcknowledged;
  const spendField = deps.phase === "planning" ? "planning_treg_usd" : "execution_treg_usd";
  /** Real calls per source that gave rows, in this run of the gateway (planning only). */
  const samplesWithRows = new Map<string, number>();
  const samplesBySource = new Map<string, number>();
  /** The jobs (capabilities) that have given rows in this run: a stage is «sampled» once its job has. */
  const sampledJobs = new Set<string>();
  /** Contact finders (planning): the kinds a finder was called for, and the USD those samples cost. At most one sample per kind and a quarter of the planning budget in all (contactSampling.ts). */
  const contactKinds = new Set<ContactFinderKind>();
  let contactSpentUsd = 0;
  /** F4 (Gate 2): the contact-finder money that is IN FLIGHT (held by a sample that is being sent) and the kinds being sampled right now: the quarter cap is checked against spent + held, so two racing samples can never both take it. */
  let contactHeldUsd = 0;
  const contactPending = new Set<ContactFinderKind>();
  const sourceKeyOf = (endpoint: CatalogEndpoint, params: Record<string, unknown>): string | null => deps.phase === "planning" && isListingEndpoint(endpoint) ? `${endpoint.id}|${String(params[sourceInputOf(endpoint) ?? ""] ?? "").trim().toLowerCase()}` : null;
  // REBUILT FROM THE RECORD: this gateway is created again after the customer answers a question (and after a restart), and the planning budget it shares among the stages is already partly spent
  const failedValidation = new Set<string>();
  if (deps.phase === "planning") {
    for (const row of deps.priorCalls ?? []) {
      if ((row.phase ?? "planning") !== "planning") continue;
      const digest = row.params_digest ?? {};
      if (row.status === "failed" && digest[VALIDATION_CLASS_KEY] === "validation" && typeof digest[VALIDATION_SIG_KEY] === "string") failedValidation.add(String(digest[VALIDATION_SIG_KEY]));
      const endpoint = deps.catalog.byId.get(row.endpoint_id);
      if (!endpoint || row.status === "refused") continue;
      const kind = contactFinderKind(endpoint.capability);
      if (kind) { contactKinds.add(kind); contactSpentUsd += Math.max(0, Number(row.cost_usd) || 0); }
      if (row.status !== "ok" || !(Number(row.rows_returned) > 0)) continue;
      samplesWithRows.set(endpoint.id, (samplesWithRows.get(endpoint.id) ?? 0) + 1);
      const key = sourceKeyOf(endpoint, row.params_digest ?? {});
      if (key !== null) samplesBySource.set(key, (samplesBySource.get(key) ?? 0) + 1);
      sampledJobs.add(endpoint.capability ?? endpoint.id);
    }
  }
  /** The cheapest ranked finder of a kind that this account may use and whose single call fits inside the cap: the one the planning samples first. */
  const cheapestFinder = (kind: ContactFinderKind, capUsd: number | null, endpointId: string, params: Readonly<Record<string, unknown>>): string | null => {
    const group = deps.catalog.endpoints.filter((e) => e.capability && FINDER_CAPABILITIES[kind].has(e.capability) && isSellable(e.id, deps.catalog) && !blockedEndpointReason(e.id, e.scope ?? null) && policyVerdict(e.id, deps.access).allowed);
    // NP-4 (D-0657): a call that carries person facts (profile, name, e-mail, company) samples the cheapest finder that TAKES those facts (catalog input metadata, contactFinders.ts), in the finder step's order (price of a call over its measured hit rate).
    // The called finder always takes its own call, so when no other finder takes the facts it is the only candidate: allowed when its call fits the cap (never a new refusal). A call that carries no person fact (an article page, a stored id) keeps the general ranking below, exactly as before.
    const facts = personFactsOfCall(params);
    if (facts.size > 0) {
      const takers = group.filter((e) => e.id === endpointId || finderTakesFacts(e, facts));
      for (const f of allRankedHelpers(takers, deps.catalog, deps.stats ?? new Map(), Date.now(), { rank: (id, usd) => finderRankKey({ id, usd }, kind) })) {
        const e = deps.catalog.byId.get(f.id);
        if (e && (capUsd === null || oneCallUsd(e, deps.catalog) <= capUsd + 1e-9)) return f.id;
      }
      return null;
    }
    for (const r of rankEndpoints(group, deps.catalog, deps.stats ?? new Map(), Date.now()).ranked) {
      const e = deps.catalog.byId.get(r.id);
      if (e && (capUsd === null || oneCallUsd(e, deps.catalog) <= capUsd + 1e-9)) return r.id;
    }
    return null;
  };

  async function logCall(row: { id: string; endpoint_id: string; params: Record<string, unknown>; status: "ok" | "failed" | "empty" | "refused"; refused_reason?: string; http_status?: number; rows?: number; cost_usd?: number; estimate_usd?: number; provider_cost_id?: number | null; storage_path?: string | null; duration_ms?: number }) {
    await deps.store.addCall({
      id: `${deps.missionId}:${row.id}`, mission_id: deps.missionId, phase: deps.phase, endpoint_id: row.endpoint_id,
      // parameter NAMES and short values; never a token (the call carries none in its params)
      params_digest: { ...Object.fromEntries(Object.entries(row.params).slice(0, 20).map(([k, v]) => [k, typeof v === "string" ? clip(v, k.startsWith("_") ? 300 : 80) : v])), [PARAMS_SIG_KEY]: paramsSignature(Object.fromEntries(Object.entries(row.params).filter(([k]) => k !== "_why" && k !== "_failure" && k !== VALIDATION_CLASS_KEY && k !== VALIDATION_SIG_KEY && k !== COST_BASIS_KEY))) },
      status: row.status, refused_reason: row.refused_reason ?? null, http_status: row.http_status ?? null, rows_returned: row.rows ?? null,
      cost_usd: row.cost_usd ?? 0, estimate_usd: row.estimate_usd ?? 0, provider_cost_id: row.provider_cost_id ?? null, storage_path: row.storage_path ?? null, duration_ms: row.duration_ms ?? null,
    });
  }

  /** A call refused before its inputs are checked keeps the parameter NAMES only: a value typed into one (a password, a cookie) is never written to the log. */
  const withheld = (params: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.keys(params).map((k) => [k, WITHHELD_VALUE]));

  const refuse = async (id: string, endpointId: string, params: Record<string, unknown>, code: RefusalCode, detail: string = ""): Promise<GatewayCallResult> => {
    await logCall({ id, endpoint_id: endpointId, params, status: "refused", refused_reason: `${code}${detail ? `:${detail}` : ""}`.slice(0, 120) });
    // (round 51: the names of the missing inputs are said to the planner, not only logged: the real planner repeated such calls without knowing what was missing)
    return { ok: false, call_id: id, refused: code, message: code === "missing_params" && detail ? `${REFUSAL_TEXT[code]}: ${detail.slice(0, 200)} (describe_endpoint shows each one)` : REFUSAL_TEXT[code] };
  };

  /** Set once a call of a provider-free plan reported a charge: no further call (`zeroSpendOnly`). */
  let freePlanCharged = false;

  const fundedRefusal = (reason: RefusalCode): GatewayCallResult =>
    ({ ok: false, call_id: "", refused: reason, message: REFUSAL_TEXT[reason] });

  return {
    catalogSearch(input: { platform?: string; words?: string[]; limit?: number }) {
      return toolCatalogSearch(input, deps.access, deps.catalog);
    },
    describeEndpoint(input: { id?: string }) {
      return toolDescribeEndpoint(input, deps.access, deps.catalog, null);
    },

    tregCall: (input: GatewayCallInput) => admit(() => tregCall(input)).then(tripOnCharge),
    fundedCaller: (schedule: FundedSchedule) => {
      const trusted = structuredClone(schedule);
      return (input: GatewayCallInput) => {
        const id = String(input.endpoint_id ?? "").trim();
        const contract = getValidatedAdditions().byId.get(trusted.endpointId)?.contract;
        const member = getValidatedAdditions().byId.get(id)?.contract;
        const role = member?.role;
        const helpers = contract?.helpers as Partial<Record<"schema" | "count", string>> | undefined;
        if (!contract || contract.role !== "delivery" || (role !== "delivery" && role !== "count" && role !== "schema")
          || (role === "delivery" ? id !== trusted.endpointId : deps.phase !== "planning" || helpers?.[role] !== id)) {
          return Promise.resolve(fundedRefusal("blocked"));
        }
        return admit(() => tregCall(input, { schedule: trusted, role }));
      };
    },
  };

  /** A provider-free plan's call that reports a positive charge stops every further call of the job (`zeroSpendOnly`). */
  function tripOnCharge(r: GatewayCallResult): GatewayCallResult {
    if (deps.zeroSpendOnly && "charge_usd" in r && typeof r.charge_usd === "number" && !(r.charge_usd <= 0)) freePlanCharged = true;
    return r;
  }

  function admit(call: () => Promise<GatewayCallResult>) {
    return deps.providerAdmission?.run(call) ?? call();
  }

  async function tregCall(input: GatewayCallInput, funded?: FundedScope): Promise<GatewayCallResult> {
      deps.counter.seq += 1;
      let id = callIdOf(deps.counter.seq);
      const endpointId = String(input.endpoint_id ?? "").trim();
      let params: Record<string, unknown> = input.params && typeof input.params === "object" && !Array.isArray(input.params)
        ? (funded ? structuredClone(input.params as Record<string, unknown>) : { ...(input.params as Record<string, unknown>) }) : {};

      // D-0468 1: no company search (keyed on the catalog's company-list identity, funded or sampled) is sent before the count is proven or confirmed
      // once a company search was refused for the count, nothing else of this planning is sent either (the run ends with the count question: a people or contact send would only spend)
      if (deps.phase === "planning" && deps.countProof && deps.countProof() === null && (countPending || isCompanyListEntry(deps.catalog.byId.get(endpointId)))) {
        countPending = true;
        return funded ? fundedRefusal("count_unproven") : refuse(id, endpointId, params, "count_unproven");
      }
      // A PROVIDER-FREE PLAN CALLS ONLY ITS PROVEN-FREE SOURCES (D-0430 / R-P0-4): checked first, before any record, reservation or request
      if (deps.onlyEndpointIds && !deps.onlyEndpointIds.has(endpointId)) return funded ? fundedRefusal("outside_free_plan") : refuse(id, endpointId, params, "outside_free_plan");
      if (deps.zeroSpendOnly) {
        if (freePlanCharged || deps.budget.spentUsd() > 0) return funded ? fundedRefusal("free_plan_charged") : refuse(id, endpointId, params, "free_plan_charged");
        const known = deps.catalog.byId.get(endpointId);
        if (!known || !(estimateCallUsd(known, params, deps.catalog) === 0)) return funded ? fundedRefusal("outside_free_plan") : refuse(id, endpointId, params, "outside_free_plan");
      }
      const member = getValidatedAdditions().byId.get(endpointId);
      if (Boolean(member) !== Boolean(funded)) return fundedRefusal("blocked");
      const reject = funded ? async (_id: string, _endpoint: string, _params: Record<string, unknown>, code: RefusalCode, _detail?: string) => fundedRefusal(code) : refuse;
      const requestDescriptor = member?.contract.request as FundedRequestDescriptor | undefined;
      const resultDescriptor = member?.contract.result as FundedResultDescriptor | undefined;
      let fundedState: Awaited<ReturnType<typeof readFundedExposure>> | undefined;
      let requestDigest = "";
      let grantDigest = "";
      if (funded) {
        if (!member || !resultDescriptor || (deps.phase === "execution" && !deps.jobId)) return fundedRefusal("blocked");
        const { schedule, role } = funded;
        // D-0332 point 5 + D-0335 N1: the same classification on the manifest loaded NOW, on the actual params of EVERY funded send (planning sample, helpers, execution of a saved schedule),
        // before any recording, reservation or transport. EVERY object-valued param is classified (not only the one the current manifest names), so a manifest that drops or renames filterKey cannot let saved filters through.
        // D-0340: a filter param (the delivery row's filterKey, or any input the called endpoint declares as an object) must be a plain object BEFORE any scalar is skipped:
        // a string, number, boolean, null or array there is refused even when the trusted schedule carries the same value. Legit scalars (paging, the enrich domain) stay untouched.
        const delivery = getValidatedAdditions().byId.get(schedule.endpointId)?.contract.request as FundedRequestDescriptor | undefined;
        const objectInputs = new Set((member.endpoint.inputs ?? []).filter((input) => input?.type === "object").map((input) => input.name));
        for (const [name, value] of Object.entries(params)) {
          if (value === undefined) continue;
          const filterParam = name === delivery?.filterKey || objectInputs.has(name);
          if (!filterParam && value !== null && typeof value !== "object") continue;
          if (name !== delivery?.filterKey || !isPlainObject(value) || Object.keys(value).some((key) => !sendableFilter(delivery, key))) {
            console.error(`[agent] treg_funded_refused reason=filter_not_sendable endpoint=${endpointId}`);
            return fundedRefusal("blocked");
          }
        }
        const stableParams = { ...params };
        const sizeKey = requestDescriptor?.pageSizeKey;
        const positionKey = requestDescriptor?.positionKey;
        let position = 0;
        if (role === "delivery" && sizeKey) {
          const size = params[sizeKey];
          if (!isMicroAmount(size) || size !== schedule.pageSize || size < (requestDescriptor.minPageSize ?? 1)
            || size > (requestDescriptor.maxPageSize ?? 0) || !positionKey || !isMicroAmount(params[positionKey])) {
            return fundedRefusal("missing_params");
          }
          position = params[positionKey] as number;
          delete stableParams[sizeKey];
          delete stableParams[positionKey];
        }
        if (role === "delivery" && resultDescriptor.matchInput) {
          const key = resultDescriptor.matchInput;
          const domain = canonicalFundedDomain(params[key]);
          if (!domain || Object.keys(params).length !== 1 || domain !== params[key]) return fundedRefusal("missing_params");
        }
        const expectedParams = role === "schema" ? {} : schedule.params;
        if (paramsSignature(stableParams) !== paramsSignature(expectedParams)) return fundedRefusal("missing_params");
        try {
          const calls = await deps.store.listCalls(deps.missionId);
          fundedState = await readFundedExposure(deps.store, deps.missionId, deps.phase, calls);
          if (!fundedState.proven) return fundedRefusal("recording_unavailable");
          // Direct gateway callers also have to admit against every grant in the current phase.
          const missingUsd = fundedState.totalMicros / 1_000_000 - deps.budget.spentUsd();
          if (missingUsd > 0) deps.budget.settle(0, missingUsd);
          const maxSeen = calls.reduce((seq, row) => Math.max(seq, Number(/call_(\d+)$/.exec(row.id)?.[1] ?? 0)), fundedState.lastSequence);
          if (maxSeen >= Number(id.slice(5))) {
            deps.counter.seq = Math.max(deps.counter.seq, maxSeen) + 1;
            id = callIdOf(deps.counter.seq);
          }
          grantDigest = paramsSignature({ userId: deps.userId, jobId: deps.jobId, schedule });
          // PR-5 (D-0308 R1): a free helper (schema, count) of a NEW schedule in the same planning (the customer's widening pick) is a new request, not a replay of the earlier schedule's helper
          requestDigest = paramsSignature({ phase: deps.phase, endpointId, params, ...(role !== "delivery" ? { grantDigest } : {}) });
          const existing = fundedState.claims.find(({ claim }) => claim.requestDigest === requestDigest);
          if (existing) {
            if (existing.claim.grantDigest !== grantDigest || !existing.receipt?.projection) return fundedRefusal("recording_unavailable");
            const saved = await deps.store.getFile(deps.missionId, existing.receipt.projection);
            if (saved === null) return fundedRefusal("recording_unavailable");
            const replayed = JSON.parse(saved) as GatewayCallResult;
            if (!replayed.ok || replayed.call_id !== existing.claim.callId || !Array.isArray(replayed.first_rows)) {
              return fundedRefusal("recording_unavailable");
            }
            Object.defineProperty(replayed, "charge_usd", { value: existing.receipt.chargedMicros / 1_000_000 });
            Object.defineProperty(replayed, "reserved_usd", { value: existing.claim.reservedMicros / 1_000_000 });
            return replayed;
          }
          if (!fundedState.taggedAllowed) return fundedRefusal("recording_unavailable");
          const previous = fundedState.claims.filter(({ claim }) => claim.grantDigest === grantDigest && claim.reservedMicros > 0);
          if (role === "delivery" && (previous.length >= schedule.maxPages || (previous.length === 0 && position !== 0)
            || !isMicroAmount(schedule.maxPerCallMicros) || schedule.maxPerCallMicros < 1
            || !isMicroAmount(schedule.maxTotalMicros)
            || previous.reduce((total, entry) => total + entry.claim.reservedMicros, 0) + schedule.maxPerCallMicros > schedule.maxTotalMicros)) {
            return fundedRefusal("over_budget");
          }
          const previousPage = previous.at(-1)?.receipt?.projection;
          if (role === "delivery" && previous.length > 0) {
            if (!positionKey || !previousPage) return fundedRefusal("recording_unavailable");
            const previousResult = parseJournalObject(await deps.store.getFile(deps.missionId, previousPage)) as GatewayCallResult | null;
            if (!previousResult?.ok || previousResult.has_more !== true || previousResult.next_cursor !== String(position)) {
              return fundedRefusal("missing_params");
            }
          }
        } catch {
          return fundedRefusal("recording_unavailable");
        }
      }

      // 1 + 2: sellable, usable price, block list
      const endpoint = deps.catalog.byId.get(endpointId);
      const isCatalogPoll = Boolean(endpoint && isCatalogPollEndpoint(endpointId, deps.catalog));
      const blocked = blockedEndpointReason(endpointId, endpoint?.scope ?? null);
      if (blocked) return reject(id, endpointId, withheld(params), blocked === "not_sellable" ? "not_sellable" : "blocked", blocked);
      // DT-20261208-crawl4ai-fix (D-0527): the status endpoint of a JOB-ONLY source reads a job by its id; only the gateway calls it, inside that job's own paid call (runTregJob), never on its own
      if (jobPollIdsOf(deps.catalog).has(endpointId)) return reject(id, endpointId, withheld(params), "blocked", "poll_internal");
      if (!endpoint || !isSellable(endpointId, deps.catalog) || (!hasUsablePrice(endpoint, deps.catalog) && !isCatalogPoll)) {
        return reject(id, endpointId, withheld(params), "not_sellable");
      }

      // Point 3.4: Runtime page-size clamp
      if (!funded) params = clampOutgoingPageSize(endpoint, params);
      else if (funded.role !== "delivery" && (!member || !isZeroFreeEndpoint(member.endpoint) || !isZeroFreeEndpoint(endpoint))) {
        return fundedRefusal("blocked");
      }
      // DT-20261208-crawl4ai-fix P0-2: a job-only source runs as ONE job inside this call; its size input is SEALED (a whole number from 1 to the one-shot size, the count the plan approved), never defaulted
      const jobCfg = funded ? null : jobConfigOf(endpoint);
      // O-GH-LIST F1.2 (G1 r2 N1): only a job charged at its submit is journaled and resumed; every other job source keeps today's behaviour exactly
      const journaled = jobCfg?.charge_at_submit === true;
      const jobNow = (): number => deps.jobClock?.now() ?? Date.now();
      let jobSig: string | null = null;
      let resumeJob: { jobId: string; intentAtMs: number } | null = null;
      if (jobCfg?.size && jobSizeInvalid(endpoint, params)) return reject(id, endpointId, { [jobCfg.size.param]: params[jobCfg.size.param] }, "missing_params", jobCfg.size.param);

      // 3: data policy
      const verdict = policyVerdict(endpointId, deps.access);
      if (!verdict.allowed) return reject(id, endpointId, withheld(params), verdict.reason === "blocked" ? "blocked" : "sensitive_not_allowed", verdict.category);

      // 4: parameters
      const known = new Set([...endpoint.inputs.map((i) => i.name), ...(endpoint.pagination ?? [])]);
      // DT-20261220-fiber-both-price: a value outside the input's DECLARED values (endpoint_metadata_overlay `input_overrides`) switches TREG to a price this endpoint is not priced at: refused before any reserve or call,
      // checked BEFORE the unknown-key strip so a case variant of the input ("OutputType") is refused, not silently dropped (HoCR G2 r1 P2-1)
      const offEnum = declaredEnumViolation(endpointId, params);
      if (offEnum) return reject(id, endpointId, { [offEnum]: params[offEnum] }, "missing_params", offEnum);
      for (const k of Object.keys(params)) if (!known.has(k)) delete params[k];
      const missing = missingRequiredInputs(endpoint, params);
      // DT-20261218-treg-price-holds (D-0649): the request asks exactly the rows the estimate and the hold priced (billRows.ts `sealBillRows`); a counted list longer than its maximum is refused (TREG bills the whole list)
      if (!funded) {
        // DT-20261219-treg-undercharge-sweep C3: the trace keeps the count only, never the raw list
        if (billItemsOverMax(endpoint, params)) { const path = endpoint.cost?.bill?.rows?.path ?? "rows"; return reject(id, endpointId, { [path]: `${billItemsCount(endpoint, params) ?? 0} items` }, "missing_params", path); }
        params = sealBillRows(endpoint, params);
      }
      // what the call log keeps of the parameters: the values sent (after the seal), plus WHY a dearer source was chosen when the agent said so (for the admin's trace; never shown to a customer)
      const trace: Record<string, unknown> = funded ? { _funded: 1 } : { ...params, ...(input.why ? { _why: clip(input.why, 300) } : {}) };
      if (missing.length) return reject(id, endpointId, trace, "missing_params", missing.join(","));
      if (jobCfg && journaled) {
        // the signature of the params that are SENT (after the seals), without the trace-only keys (P2-3)
        jobSig = paramsSignature({ __endpoint: endpointId, ...Object.fromEntries(Object.entries(params).filter(([k]) => k !== "_why" && k !== "_failure" && k !== VALIDATION_CLASS_KEY && k !== VALIDATION_SIG_KEY && k !== COST_BASIS_KEY)) });
        let jobState: JobJournalState;
        try { jobState = await readJobState(deps.store, deps.missionId, deps.phase, jobSig, endpointId, jobNow()); } catch { return reject(id, endpointId, trace, "recording_unavailable", "job_journal"); }
        if (jobState.intent && !jobState.job) return reject(id, endpointId, trace, "job_in_flight", "");
        if (jobState.intent && jobState.job && jobNow() - jobState.intent.intentAtMs > jobMaxTotalMsOf(jobCfg)) return reject(id, endpointId, trace, "job_expired", "");
        if (jobState.intent && jobState.job) resumeJob = { jobId: jobState.job.jobId, intentAtMs: jobState.intent.intentAtMs };
      }

      if (funded && paramsSignature(params) !== paramsSignature(serializeProviderParams(params, [...known]))) {
        return fundedRefusal("missing_params");
      }
      if (funded?.role === "delivery") {
        const { pageSize, maxPerCallMicros } = funded.schedule;
        if (!member || fundedCallMicros(member.endpoint, deps.catalog, pageSize) !== maxPerCallMicros
          || tregCallBoundOf(endpointId, params, deps.catalog) !== maxPerCallMicros / 1_000_000) {
          return fundedRefusal("over_budget");
        }
      }

      // 4b: a source that refuses, by its own description, what its input schema accepts (a topic search without a login) is not called at all
      const restricted = sessionRestriction(endpointId, params);
      if (restricted) {
        const refused = await reject(id, endpointId, trace, "needs_login", "topic search without a login");
        return { ...refused, message: restricted } as GatewayCallResult;
      }

      // 5: the mission's USD budget (a free documented poll endpoint of an async tool is exempt from budget reserve/caps/repeat-sample)
      const isFreePoll = funded ? funded.role !== "delivery" : isCatalogPoll && isZeroFreeEndpoint(endpoint);
      // D-0434 (DT-20261204-no-minimum-2): a plan sold as provider-free (zeroSpendOnly) authorizes ZERO spend on the wire: every admitted call is documented free and goes out like a free poll (hold 0, reserve 0, ceiling 0)
      const zeroCeiling = isFreePoll || (deps.zeroSpendOnly === true && !funded && isZeroFreeEndpoint(endpoint)) || resumeJob !== null;
      const estimate = zeroCeiling ? 0 : funded ? funded.schedule.maxPerCallMicros / 1_000_000 : estimateCallUsd(endpoint, params, deps.catalog);
      // DT-20261216-treg-hold-header: what TREG holds for ONE call of this source (catalog data, price_sync `hold_usd`); TREG refuses a header below it, so a request never carries less (0: no published hold, as before)
      const holdUsd = zeroCeiling ? 0 : holdUsdOf(endpoint);
      // 4c: CONTACT-FINDER SAMPLES DO NOT STARVE PLANNING (contactSampling.ts): at most a quarter of the planning budget, one sample per kind, the cheapest ranked finder first, never a finder whose one call costs more than that quarter
      const finderKind = deps.phase === "planning" && !isFreePoll ? contactFinderKind(endpoint.capability) : null;
      if (finderKind) {
        const capUsd = contactSampleCapUsd(deps.stageBudget?.budgetUsd ?? deps.budget.ceilingUsd);
        const cheapestId = cheapestFinder(finderKind, capUsd, endpointId, params);
        const why = contactSampleRefusal({ kind: finderKind, estimateUsd: estimate, capUsd, sampledKinds: new Set([...contactKinds, ...contactPending]), spentOnContactUsd: contactSpentUsd + contactHeldUsd, endpointId, cheapestId });
        if (why) {
          const refused = await reject(id, endpointId, trace, "contact_sample", `${finderKind}_${why}`);
          return { ...refused, message: contactSampleMessage(why, finderKind, cheapestId) } as GatewayCallResult;
        }
      }
      // D-0308 R4: an identical repeat of a typed validation failure is refused BEFORE anything is reserved (0 provider calls)
      const validationSig = !funded && deps.phase === "planning" ? validationSignature(endpointId, params) : null;
      if (validationSig !== null && failedValidation.has(validationSig)) return reject(id, endpointId, trace, "repeat_validation_failed");
      if (!zeroCeiling && !deps.budget.reserve(estimate)) return reject(id, endpointId, trace, "over_budget", `${deps.phase}`);
      // what this call holds on the job's money: its estimate now, the money it may take once step 6 has reserved it (DT-20261119-11 D1)
      let held = zeroCeiling ? 0 : estimate;
      // F4: a contact-finder sample also holds its money on the CONTACT allowance (the quarter cap), in the same synchronous step as the job's hold, and marks its kind as being sampled; every exit below gives it back exactly once
      if (finderKind) { contactHeldUsd += estimate; contactPending.add(finderKind); }
      /** The job's hold of this call is released (settled at `actual`, null = the whole hold stays spent): the contact hold goes with it. */
      const settleHeld = (amount: number, actual: number | null) => {
        if (!zeroCeiling) deps.budget.settle(amount, actual);
        else if (actual !== null && actual > 0) deps.budget.settle(0, actual);
        if (finderKind) { contactHeldUsd = Math.max(0, contactHeldUsd - amount); contactPending.delete(finderKind); }
      };
      /** Replaces the hold of this call (job + contact allowance) in ONE synchronous step; false (nothing changed) when either ledger has no room. */
      const reholdAll = (from: number, to: number, capUsd: number | null = null): boolean => {
        if (finderKind && to > from) {
          const contactCap = contactSampleCapUsd(deps.stageBudget?.budgetUsd ?? deps.budget.ceilingUsd);
          if (contactCap !== null && contactSpentUsd + (contactHeldUsd - from) + to > contactCap + 1e-9) return false;
        }
        if (!deps.budget.rehold(from, to, capUsd)) return false;
        if (finderKind) contactHeldUsd = Math.max(0, contactHeldUsd - from) + to;
        return true;
      };
      let planCapUsd: number | null = null;
      // 5a: THE PLANNING BUDGET IS SHARED BY EVERY STAGE: a call may not spend what the first sample of a stage that is still unsampled needs (a new job counts as the stage it samples)
      if (!isFreePoll && deps.phase === "planning" && deps.stageBudget && deps.stageBudget.stages > 1) {
        const job = endpoint.capability ?? endpointId;
        const unsampledOthers = Math.max(0, deps.stageBudget.stages - sampledJobs.size - (sampledJobs.has(job) ? 0 : 1));
        const reserves = [...(deps.stageBudget.reservesUsd ?? [])].sort((a, b) => b - a);
        const kept = reserves.length > 0 ? reserves.slice(0, unsampledOthers).reduce((n, r) => n + r, 0) : unsampledOthers * AGENT_PLANNING_STAGE_RESERVE_SHARE * deps.stageBudget.budgetUsd;
        planCapUsd = deps.stageBudget.budgetUsd - kept;
        if (deps.budget.spentUsd() + estimate > deps.stageBudget.budgetUsd - kept + 1e-9) { settleHeld(estimate, 0); return reject(id, endpointId, trace, "stage_reserved", "planning"); }
      }

      // 5b: planning samples a source at most twice once it has given rows (the budget is shared by every stage of the plan); the reservation just taken is given back
      const sourceKey = sourceKeyOf(endpoint, params);
      const sampled = samplesWithRows.get(endpointId) ?? 0;
      const perSource = Math.max(GATEWAY_MAX_SAMPLES_PER_SOURCE, deps.maxSamplesPerSource ?? 0);
      const repeated = sourceKey !== null ? (samplesBySource.get(sourceKey) ?? 0) >= perSource || sampled >= Math.max(GATEWAY_MAX_NAMED_SOURCE_SAMPLES, perSource) : sampled >= perSource;
      if (!isFreePoll && !resumeJob && deps.phase === "planning" && repeated) { settleHeld(estimate, 0); return reject(id, endpointId, trace, "repeat_sample", "planning"); }

      // 6: THE MONEY THIS CALL MAY TAKE (DT-20261119-11, D1/D2/D5). The header sent to TREG IS the amount reserved here, on EVERY ledger, BEFORE anything is sent: the job's money (the estimate held until now is REPLACED in one step, so two calls in flight can
      // never hold the same money), the planning stages' kept share, a capped stage's money, the provider's daily cap and the owner's grant. TREG refuses a route above the header before billing, so a stale catalog price can never make a call that
      // fits the approved money fail, and a call can never cost more than what was reserved. Whole micro-dollars, rounded DOWN; no positive amount, no request. Each request the client can make (the call and every key-pool hop) is reserved.
      const capabilityId = tregCapabilityIdOf({ endpointId });
      // CAMPAIGN SCOPE: with the worker's own token passed EXPLICITLY the TREG client makes one attempt and never moves to another key of the pool (tregClient.ts executeWithKeyPool), so a call is ONE billable attempt by construction.
      const noKeyPool = deps.spendGate?.noKeyPool === true && Boolean(deps.token);
      // the attempts the client can make (key-pool hops), or the worker's own count for a gated mission (spendGate.tregAttempts), whichever is more
      const maxAttempts = noKeyPool || funded ? 1 : Math.max(maxTregAttempts({}), deps.spendGate?.tregAttempts ?? 1);
      const gateOn = Boolean(deps.spendGate && deps.spendGate.mode !== "off");
      let chosen: { perRequest: number; attempts: number; aggregate: number; reservation: Awaited<ReturnType<typeof deps.recorder.reserve>>; gated: GateBefore | null } | null = null;
      const reservationKey = spendReservationKey("treg", deps.missionId, funded ? `${id}_${randomUUID()}` : id);
      if (zeroCeiling) {
        const reservation = await deps.recorder.reserve({ provider: "treg", capabilityId, estimatedUsd: 0, jobId: deps.jobId });
        if (!reservation.allowed) {
          return reject(id, endpointId, trace, reservation.reason === "cap" ? "daily_cap" : "recording_unavailable", reservation.reason ?? "");
        }
        let gated: GateBefore | null = null;
        if (gateOn) {
          const op = `treg:${endpointId}`.slice(0, 200);
          const bound = providerCallBound({ provider: "treg", op: "call", boundUsd: 0.000001 });
          gated = await gateBefore(deps.spendGate, bound.ok
            ? { key: reservationKey, kind: "provider", op, boundUsd: bound.usd, missionId: deps.missionId, ttlSeconds: PROVIDER_RESERVATION_TTL_SECONDS }
            : { refuse: "no_safe_bound", detail: bound.detail, op });
          if (!gated.proceed) {
            const releaseArgs = { costId: reservation.costId, costUsd: 0, units: 0, capabilityId, status: "failed" as const, durationMs: 0, jobId: deps.jobId };
            await commit(deps.client, releaseArgs);
            return reject(id, endpointId, trace, "spend_gate", String(gated.reason));
          }
        }
        chosen = { perRequest: 0, attempts: 1, aggregate: 0, reservation, gated };
      } else {
        const stageLimitUsd = Number.isFinite(Number(input.spend_limit_usd)) ? Number(input.spend_limit_usd) : null;
        // F4: the contact allowance left (the quarter cap less what was spent and what OTHER contact samples hold) limits what a finder sample may reserve, so the header and the unknown-charge hold can never pass the cap
        const contactCapUsd = finderKind ? contactSampleCapUsd(deps.stageBudget?.budgetUsd ?? deps.budget.ceilingUsd) : null;
        const contactLeftUsd = contactCapUsd !== null ? floorMicroUsd(contactCapUsd - contactSpentUsd - Math.max(0, contactHeldUsd - held)) : null;
        const left = [deps.budget.leftUsd(estimate, planCapUsd), stageLimitUsd, contactLeftUsd].filter((v): v is number => v !== null);
        // no ceiling anywhere: the one default the client always had (0.05 per request), reserved like any other amount
        let poolUsd = left.length ? Math.min(...left) : GATEWAY_NO_CEILING_REQUEST_USD * maxAttempts;
        // the owner gate's existing aggregate limit (bounds.ts MAX_SINGLE_OPERATION_USD) applies to what it reserves: all the attempts together
        if (gateOn) poolUsd = Math.min(poolUsd, MAX_SINGLE_OPERATION_USD);
        if (funded) poolUsd = Math.min(poolUsd, estimate);
        // the smallest header a request may carry: the call's own estimate bound, or TREG's hold for this source when it is larger
        const minBound = Math.max(tregCallBoundUsd(estimate), holdUsd);
        // DT-20261212-catalog-cost-drift PR-2 (D-0551): a source that declares what one call is billed at most holds at most 1.2 times that per request (never below the call's own estimate bound), not all the money left.
        // Fix 1 (Gate 2 r1 P0-1): the ceiling is applied by callMoney to ONE request after the planning share of the ORIGINAL pool, so the header, the attempts and the aggregate reservation all come from that one result
        // DT-20261219-diffbot-facet-cap: a bill that declares `request_cap_x` caps ONE request at that many times the call's own estimate, so a dearer rate TREG would hold is refused for free (the smaller of the two declared caps)
        const declaredCaps = funded ? [] : [declaredRequestCapUsd(endpoint), billRequestCapUsd(endpoint, estimate)].filter((v): v is number => v !== null);
        const requestCapUsd = declaredCaps.length ? Math.min(...declaredCaps) : null;
        // admission: the money left must cover at least the call's own estimate (the same test as before: an estimate that does not fit the approved money is the one refusal); when it does not stretch to every attempt the call makes ONE
        // PLANNING (D-0138 follow-up, live re-test R2): one call that cannot be reckoned must never be able to take all the planning money, so a planning call holds at most HALF of what is left (never below its own estimate)
        const shareOption = deps.phase === "planning" ? { maxShare: 0.5 } : {};
        const money = callMoney(poolUsd, estimate, maxAttempts, { ...shareOption, ...(requestCapUsd !== null ? { perRequestCapUsd: Math.max(requestCapUsd, minBound) } : {}), ...(holdUsd > 0 ? { holdUsd } : {}) });
        if (!money) {
          settleHeld(held, 0);
          // the money covers the call's estimate but not TREG's hold: the hold is the cause, so the next source is used; money that does not cover the estimate either stays "over_budget"
          const holdIsCause = holdUsd > 0 && callMoney(poolUsd, estimate, maxAttempts, shareOption) !== null;
          return reject(id, endpointId, trace, holdIsCause ? "hold_above_money" : "over_budget", `${deps.phase}`);
        }
        // the amounts to try, largest first: all the money left, then a quarter of it, … down to the smallest admissible amount (never below the call's own estimate bound: the amount main admitted it with); a ledger that has no room for one amount is asked
        // for the next. When every amount fails for ALL the attempts together, the last try is ONE request (no key-pool hop) at the smallest amount.
        const candidates: Array<{ perRequest: number; attempts: number }> = [];
        for (let h = money.perRequestUsd; h > 0 && candidates.length < 6; h = Math.max(floorMicroUsd(h / 4), Math.min(minBound, money.perRequestUsd))) { candidates.push({ perRequest: h, attempts: money.attempts }); if (h <= minBound) break; }
        if (funded) candidates.splice(0, candidates.length, { perRequest: estimate, attempts: 1 });
        if (!funded && money.attempts > 1) candidates.push({ perRequest: Math.min(minBound, floorMicroUsd(poolUsd)), attempts: 1 });
        // ONE key for the call: the amounts tried for it share the key (a refused amount leaves no reservation behind); the next call gets its own
        let lastRefusal: { code: RefusalCode; detail: string } = { code: "over_budget", detail: `${deps.phase}` };
        /** Gate 1 P1-1: would the job's money (and, when the gate refused, the owner's grant) take ONE request at the hold-free bound? Nothing stays reserved: the job's hold is put back in the same step, and a grant reservation is released at 0 (nothing is sent). */
        const holdFreeBoundFits = async (boundUsd: number): Promise<boolean> => {
          if (!reholdAll(held, boundUsd, planCapUsd)) return false;
          reholdAll(boundUsd, held);
          if (lastRefusal.code !== "spend_gate" || !gateOn) return true;
          const op = `treg:${endpointId}`.slice(0, 200);
          const bound = providerCallBound({ provider: "treg", op: "call", boundUsd });
          if (!bound.ok) return false;
          const probe = await gateBefore(deps.spendGate, { key: `${reservationKey}:hold_probe`, kind: "provider", op, boundUsd: bound.usd, missionId: deps.missionId, ttlSeconds: PROVIDER_RESERVATION_TTL_SECONDS });
          if (!probe.proceed) return false;
          if (probe.reservationId !== null) await gateAfter(deps.spendGate, probe, 0);
          return probe.observedRefusal === undefined;
        };
        for (const { perRequest, attempts } of candidates) {
          const aggregate = Number((perRequest * attempts).toFixed(6));
          // the job's money (and the planning stages' kept share): replace this call's hold in ONE step
          if (!reholdAll(held, aggregate, planCapUsd)) { lastRefusal = { code: "over_budget", detail: `${deps.phase}` }; continue; }
          const was = held;
          held = aggregate;
          // the provider's daily cap, recorded BEFORE the call
          const reservation = await deps.recorder.reserve({ provider: "treg", capabilityId, estimatedUsd: aggregate, jobId: deps.jobId });
          if (!reservation.allowed) {
            reholdAll(held, was); held = was;
            if (reservation.reason === "cap") { lastRefusal = { code: "daily_cap", detail: reservation.reason ?? "" }; continue; }
            settleHeld(held, 0);
            return reject(id, endpointId, trace, "recording_unavailable", reservation.reason ?? "");
          }
          // 6b: THE HARD SPEND GATE: what is reserved against the owner's grant is the amount the header allows, per attempt. Each call (a new call id) is a new paid attempt with its own reservation key.
          let gated: GateBefore | null = null;
          if (gateOn) {
            const op = `treg:${endpointId}`.slice(0, 200);
            const bound = providerCallBound({ provider: "treg", op: "call", boundUsd: perRequest, ...(attempts > 1 ? { attempts } : {}) });
            gated = await gateBefore(deps.spendGate, bound.ok
              ? { key: reservationKey, kind: "provider", op, boundUsd: bound.usd, missionId: deps.missionId, ttlSeconds: PROVIDER_RESERVATION_TTL_SECONDS }
              : { refuse: "no_safe_bound", detail: bound.detail, op });
            const roomReason = (r: string | undefined): boolean => r === "over_ceiling" || r === "over_op_max" || r === "over_mission_ceiling" || r === "no_safe_bound";
            // OBSERVE mode forwards a refused reservation without one: while a smaller amount is left to try, ask for it so the call goes out reserved
            const observedNoRoom = gated.proceed && gated.reservationId === null && roomReason(gated.observedRefusal) && candidates.some((c) => c.attempts * c.perRequest < perRequest * attempts);
            if (!gated.proceed || observedNoRoom) {
              // nothing was sent: the daily reservation and the job's hold are given back exactly as for any other refusal after step 6
              // F5 (Gate 2): the daily reservation is released AND the release is acknowledged (one more try when it is not) before a smaller amount is tried; an unconfirmed release stops the ladder, so no stale pending row is ever followed by another
              const releaseArgs = { costId: reservation.costId, costUsd: 0, units: 0, capabilityId, status: "failed" as const, durationMs: 0, jobId: deps.jobId };
              const released = (await commit(deps.client, releaseArgs)) !== false || (await commit(deps.client, releaseArgs)) !== false;
              reholdAll(held, was); held = was;
              if (!released) { settleHeld(held, 0); return reject(id, endpointId, trace, "spend_gate", "release_unconfirmed"); }
              const reason = gated.proceed ? gated.observedRefusal : gated.reason;
              // a ledger with no ROOM for this amount is asked for a smaller one; an unavailable gate, an ambiguous reservation or a grant that is not open is never retried
              if (roomReason(reason)) { lastRefusal = { code: "spend_gate", detail: String(reason) }; continue; }
              settleHeld(held, 0);
              return reject(id, endpointId, trace, "spend_gate", String(reason));
            }
          }
          chosen = { perRequest, attempts, aggregate, reservation, gated };
          break;
        }
        if (!chosen) {
          // Gate 1 P1-1: every amount (all at or above TREG's hold) found no room. It is "hold_above_money" (next source) ONLY when the hold is the cause: the same ledgers have room for the call's hold-free bound. Money that is
          // really gone (the job's or the grant's room below that bound) keeps its own refusal, so the run stops as it always did. The daily cap is full for every source and is never relabelled.
          if (holdUsd > 0 && (lastRefusal.code === "over_budget" || lastRefusal.code === "spend_gate") && (await holdFreeBoundFits(tregCallBoundUsd(estimate)))) {
            lastRefusal = { code: "hold_above_money", detail: `${lastRefusal.code}:${lastRefusal.detail}` };
          }
          settleHeld(held, 0);
          return reject(id, endpointId, trace, lastRefusal.code, lastRefusal.detail);
        }
      }
      const { reservation, gated } = chosen;
      const headerUsd = chosen.perRequest;
      // what the call may be billed, all attempts together: reserved on every ledger, and kept for a call whose charge is unknown (timeout, no charge reported)
      const reservedUsd = chosen.aggregate;

      // An ordinary charge is recorded for the phase before the send, so a lost call row cannot hide it from recovery.
      let spendClaim: PhaseSpendClaim | null = null;
      const settleSpendRecord = async (usd: number) => {
        if (spendClaim) await recordPhaseSpendReceipt(deps.store, deps.missionId, spendClaim, usd);
      };
      async function refuseBeforeSend(code: RefusalCode = "recording_unavailable") {
        settleHeld(held, 0);
        if (gated) await gateAfter(deps.spendGate, gated, 0);
        await settleSpendRecord(0);
        await commit(deps.client, { costId: reservation.costId, costUsd: 0, units: 0, capabilityId, status: "failed", durationMs: 0, jobId: deps.jobId });
        return fundedRefusal(code);
      }
      if (deps.providerAdmission && !(await deps.providerAdmission.ownsPhase())) return refuseBeforeSend();
      if (!funded && deps.providerAdmission?.recordsSpend?.()) {
        spendClaim = await recordPhaseSpendClaim(deps.store, deps.missionId, deps.phase, {
          callId: id, costId: reservation.costId ?? null, reservedMicros: Math.round(reservedUsd * 1_000_000),
        });
        if (!spendClaim) return refuseBeforeSend();
      }
      // O-GH-LIST F1.2: the intent is written BEFORE the submit (create-only); a call that cannot create it sends nothing. G1 r2 N3: it ends only this stage
      // (`job_in_flight` → "failed"), not the whole run: nothing was sent, the hold is given back, nothing is billed
      const intentAtMs = jobNow();
      if (jobCfg && journaled && !resumeJob) {
        const w = await deps.store.putNewStrict(deps.missionId, jobIntentPath(deps.phase, jobSig!), JSON.stringify({ version: 1, phase: deps.phase, endpointId, sig: jobSig, callId: id, intentAtMs }), "application/json").catch(() => null);
        if (w?.created !== true) {
          console.log(JSON.stringify({ tag: "treg_job_journal_failed", endpointId, callId: id, file: "intent" }));
          return refuseBeforeSend("job_in_flight");
        }
      }

      let claim: FundedClaim | null = null;
      if (fundedState) {
        const ordinal = fundedState.claims.length + 1;
        const proposed: FundedClaim = {
          version: 1, ordinal, phase: deps.phase, callId: id, requestDigest, grantDigest,
          providerCostId: reservation.costId ?? 0, reservedMicros: Math.round(reservedUsd * 1_000_000),
        };
        try {
          if (validClaim(proposed, deps.phase, ordinal)
            && (await deps.store.putNewStrict(deps.missionId, journalPath(deps.phase, ordinal, "claim"), JSON.stringify(proposed), "application/json"))?.created === true) {
            claim = proposed;
          }
        } catch {
          // A missing acknowledgement never authorizes a send.
        }
        if (!claim) return refuseBeforeSend();
      }

      // the call itself, through the audited path for a sensitive endpoint
      const started = Date.now();
      let res: TregCallResult | null = null;
      let thrown = false;
      let performed = false;
      let ownershipRefused = false;
      let actualUsd = 0;
      // THIS call's own charge: a number when TREG reported one (zero stays zero), null when it is not known (never a reported zero)
      // DT-20261208-crawl4ai-fix P0-3: a job-only call's ONE charge, from its terminal answer (runTregJob): usage once, or the headers' sum, or null (unknown: the whole reservation stays booked). Undefined: not a job.
      let jobCharge: number | null | undefined;
      // DT-20261212-crawl4ai-usage-cost F2: where jobCharge came from (trace only; no amount reads it)
      let jobChargeSource: JobChargeSource | undefined;
      // O-GH-LIST F1.2: what the journaled job reported (a submit went out; it can be resumed)
      let jobSubmitted = false;
      let jobResumable = false;
      const knownChargeUsd = (): number | null => {
        if (thrown) return null;
        if (jobCharge !== undefined) return jobCharge;
        // DT-20261119-11 F3: the ONE shared reading (tregCharge.ts): a reported charge wins (a 500 that reports 0.04 is 0.04), a documented free refusal is a known zero, anything uncertain is UNKNOWN
        const c = classifyTregCharge(res as TregCallResult | null);
        return c.known ? c.usd : null;
      };
      const perform = async () => {
        if (deps.providerAdmission && !(await deps.providerAdmission.ownsPhase())) {
          ownershipRefused = true;
          return { result: null, costUsd: 0, ok: false };
        }
        performed = true;
        try {
          const wire: TregCallOptions = {
            endpointId, method: endpoint.method === "GET" ? "GET" : "POST", params, allowedParamKeys: [...known], userId: deps.userId, jobId: deps.jobId ?? `agent_${deps.missionId}`,
            stepId: id, page: 1, idempotencyKey: claim ? `agent_${deps.missionId}_${deps.phase}_${claim.requestDigest}` : `agent_${deps.missionId}_${id}`, routeMaxCostUsd: headerUsd, ...(chosen.attempts === 1 && maxAttempts > 1 ? { singleAttempt: true } : {}), timeoutMs: GATEWAY_CALL_TIMEOUT_MS,
            endpointScope: endpoint.scope, sensitiveAccess: { allowed: true }, ...(deps.token ? (noKeyPool || funded ? { token: deps.token } : { legacyToken: deps.token }) : {}),
          };
          if (jobCfg && !claim) {
            // the whole job (submit, polls, the finished answer) inside this ONE call, under this one reservation, settled once below
            const pollEp = deps.catalog.byId.get(jobCfg.poll.endpoint);
            // O-GH-LIST N4/T1: the job file is written once the submit gave a job id, retried once; a file that is still not created is logged (the job is then not resumable, never re-submitted)
            const writeJobFile = (jobId: string) => deps.store.putNewStrict(deps.missionId, jobFilePath(deps.phase, jobSig!), JSON.stringify({ version: 1, phase: deps.phase, endpointId, sig: jobSig, jobId, callId: id }), "application/json")
              .then((w) => w?.created === true, () => false);
            const job = await runTregJob({
              cfg: jobCfg, call, wire, pollScope: pollEp?.scope ?? null, requestTimeoutMs: GATEWAY_CALL_TIMEOUT_MS, ...(deps.jobClock ? { clock: deps.jobClock } : {}),
              ...(journaled ? {
                pollMethod: pollEp?.method === "GET" ? "GET" as const : "POST" as const,
                pollFree: Boolean(pollEp && isZeroFreeEndpoint(pollEp)),
                resume: resumeJob ? { jobId: resumeJob.jobId } : undefined,
                onJobId: async (jobId: string) => {
                  const created = (await writeJobFile(jobId)) || (await writeJobFile(jobId));
                  if (!created) console.log(JSON.stringify({ tag: "treg_job_journal_failed", endpointId, callId: id, file: "job" }));
                  return created;
                },
              } : {}),
            });
            res = job.result;
            jobSubmitted = job.submitted;
            jobResumable = journaled && job.resumable && job.failure === "job_timeout" && (resumeJob?.intentAtMs ?? intentAtMs) + jobMaxTotalMsOf(jobCfg) > jobNow();
            if (job.chargeUsd !== undefined) jobCharge = job.chargeUsd;
            jobChargeSource = job.chargeSource;
          } else {
            res = await call(claim
              ? bindFundedTregTransport(wire, { missionId: deps.missionId, phase: deps.phase, maxMicros: claim.reservedMicros })
              : wire);
          }
        } catch {
          thrown = true;
        }
        const r = res as TregCallResult | null;
        // a call whose charge is UNKNOWN (cut, never answered, no charge reported) may have been billed up to what was reserved for it: that amount stays counted on every ledger (as the owner gate always did)
        const charge = knownChargeUsd();
        actualUsd = charge === null ? reservedUsd : charge;
        return { result: null, costUsd: actualUsd, ok: Boolean(r?.ok) };
      };
      // F2: a job-only call that started a job (or threw) records the basis of its booked amount, LAST in its trace (the 20-key digest cut can only drop this flag), plus one log line. Other calls: nothing.
      const costBasisOf = (): "usage" | "headers" | "reserved_unknown" | "resume" | null => {
        if (!jobCfg || claim || !performed) return null;
        if (resumeJob) return "resume";
        if (thrown) return "reserved_unknown";
        if (jobChargeSource === undefined) return null;
        return jobChargeSource === "unknown" ? "reserved_unknown" : jobChargeSource;
      };
      const withCostBasis = (params: Record<string, unknown>): Record<string, unknown> => {
        const basis = costBasisOf();
        if (basis === null) return params;
        console.log(JSON.stringify({ tag: "treg_job_charge", endpointId, callId: id, basis, bookedUsd: actualUsd, reservedUsd }));
        return { ...params, [COST_BASIS_KEY]: basis };
      };
      // O-GH-LIST F1.2: the not-ok answer of a journaled job: resumable (a timed-out job with a job file and time left), else final once a submit may have gone out (or on a resume)
      const jobMarker = (): { resumable?: true; final?: true } => {
        if (!jobCfg || !journaled || claim || !performed) return {};
        if (jobResumable && !thrown) return { resumable: true };
        return jobSubmitted || resumeJob || thrown ? { final: true } : {};
      };
      const purpose = clip(input.purpose, 300) || clip(deps.defaultPurpose, 300);
      // the gate's settlement: what TREG reported, 0 when nothing was sent, and UNKNOWN (the whole bound stays spent) for a cut call or a charge TREG did not report
      const gateActualUsd = (): number | null => (performed ? knownChargeUsd() : 0);
      let outcome: Awaited<ReturnType<typeof runSensitiveCall>>;
      try {
        outcome = await runSensitiveCall({ client: deps.client, account: { userId: deps.userId, access: deps.access }, endpointId, params, purpose, jobId: deps.jobId, call: perform });
      } catch (e) {
        if (gated) await gateAfter(deps.spendGate, gated, performed ? null : 0);
        throw e;
      }
      if (ownershipRefused) return refuseBeforeSend();
      if (gated) await gateAfter(deps.spendGate, gated, gateActualUsd());
      if (!outcome.ok) {
        // what this call reserved must not stay open: it was never sent, so it is given back (zero) and committed at zero as a failed call
        settleHeld(held, 0);
        await settleSpendRecord(0);
        await commit(deps.client, { costId: reservation.costId, costUsd: 0, units: 0, capabilityId, status: "failed", durationMs: 0, jobId: deps.jobId });
        void sensitiveRefusalAr; // the Arabic sentence is for the customer's screen, not for the model
        return reject(id, endpointId, trace, outcome.refused as SensitiveRefusal, "sensitive");
      }

      const durationMs = Date.now() - started;
      let result = res as TregCallResult | null;
      // THIS call's reservation is settled once: its known charge (zero stays zero, never clipped), or the whole reserved amount when the charge is unknown
      settleHeld(held, knownChargeUsd());
      await settleSpendRecord(actualUsd);
      const chargeFacts = { charge_usd: knownChargeUsd(), reserved_usd: reservedUsd };
      // the model reads the whole result: the money facts are for the stage only, so they are NOT enumerable (JSON.stringify and the model never see them)
      const withFacts = <T extends object>(r: T): T => { for (const [k, v] of Object.entries(chargeFacts)) Object.defineProperty(r, k, { value: v, enumerable: false }); return r; };
      if (funded && funded.role !== "delivery" && claim && chargeFacts.charge_usd !== null && chargeFacts.charge_usd > 0) {
        // No helper output or public call row is emitted for a charge that contradicts its zero ceiling.
        const conflict = { ...claim, chargedMicros: Math.round(chargeFacts.charge_usd * 1_000_000), outcome: "conflict" };
        try {
          await deps.store.putNewStrict(deps.missionId, journalPath(deps.phase, claim.ordinal, "receipt"), JSON.stringify(conflict), "application/json");
        } catch {
          // Even without the conflict file, an unresolved zero-ceiling claim freezes the phase.
        }
        await commit(deps.client, { costId: reservation.costId, costUsd: actualUsd, units: 0, capabilityId, status: "failed", durationMs, jobId: deps.jobId });
        return fundedRefusal("recording_unavailable");
      }
      // a finder that was called is a sample of its kind, whatever it gave (a call that was cut may have been billed: its estimate counts)
      if (finderKind) { contactKinds.add(finderKind); contactSpentUsd += actualUsd; }
      await deps.store.updateMission(deps.missionId, { [spendField]: Number(deps.budget.spentUsd().toFixed(6)) });

      if (funded && claim && resultDescriptor) {
        const projected = result?.ok ? projectFundedResult(result.data, params, funded.role, resultDescriptor, requestDescriptor) : { data: null, auxiliary: null };
        const rows = projected.data?.rows ?? [];
        const httpStatus = result?.httpStatus ?? 0;
        const status = tregCallStatusOf({ ok: Boolean(result?.ok), rows });
        // The generic raw reader sees only validated delivery rows. Helpers remain in private storage.
        const rawPath = projected.data ? RAW_PATH(id) : null;
        if (rawPath) {
          const created = await deps.store.putNewStrict(deps.missionId, rawPath, JSON.stringify(projected.data), "application/json");
          if (created?.created !== true) return fundedRefusal("recording_unavailable");
        }
        const answer = result?.ok ? {
          ok: true as const, call_id: id, http_status: httpStatus, rows_in_page: rows.length,
          has_more: projected.data?.has_more ?? null,
          next_cursor: projected.data && "next_cursor" in projected.data ? String(projected.data.next_cursor) : null,
          shape: null, first_rows: rows.slice(0, AGENT_FIRST_ROWS), warnings: [], saved: rawPath ?? "",
          ...(funded.role !== "delivery" ? { funded_auxiliary: projected.auxiliary } : {}),
        } : { ok: false as const, call_id: id, failed: true as const, http_status: httpStatus, message: "the source answered with an error" };
        await commit(deps.client, { costId: reservation.costId, costUsd: actualUsd, units: rows.length, capabilityId, status, durationMs, jobId: deps.jobId });
        const cost = knownChargeUsd();
        if (cost !== null) {
          const chargedMicros = Math.round(cost * 1_000_000);
          const projection = answer.ok ? fundedProjectionPath(deps.phase, claim.ordinal) : null;
          const receipt: FundedReceipt = { ...claim, chargedMicros, outcome: answer.ok ? "ok" : "failed", projection };
          if (validReceipt(receipt, claim)) {
            if (projection && (await deps.store.putNewStrict(deps.missionId, projection, JSON.stringify(answer), "application/json"))?.created !== true) {
              return fundedRefusal("recording_unavailable");
            }
            if ((await deps.store.putNewStrict(deps.missionId, journalPath(deps.phase, claim.ordinal, "receipt"), JSON.stringify(receipt), "application/json"))?.created !== true) {
              return fundedRefusal("recording_unavailable");
            }
          }
        }
        if (funded.role === "delivery") await logCall({
          id, endpoint_id: endpointId, params: trace, status: status === "success" ? "ok" : status,
          http_status: httpStatus, rows: rows.length, cost_usd: actualUsd, estimate_usd: estimate,
          provider_cost_id: reservation.costId, storage_path: rawPath, duration_ms: durationMs,
        });
        return withFacts(answer);
      }

      if (!result) {
        await commit(deps.client, { costId: reservation.costId, costUsd: actualUsd, units: 0, capabilityId, status: "failed", durationMs, jobId: deps.jobId });
        await logCall({ id, endpoint_id: endpointId, params: withCostBasis({ ...trace, _failure: "the call did not complete (no answer)" }), status: "failed", cost_usd: actualUsd, estimate_usd: estimate, provider_cost_id: reservation.costId, duration_ms: durationMs });
        return withFacts({ ok: false, call_id: id, failed: true, http_status: 0, message: "the call did not complete; it may be tried once more", ...jobMarker() } as GatewayCallResult);
      }
      if (result.blocked) {
        // executeTregCall's own gate refused (it runs the same lists): nothing was sent
        await commit(deps.client, { costId: reservation.costId, costUsd: 0, units: 0, capabilityId, status: "failed", durationMs, jobId: deps.jobId });
        return reject(id, endpointId, trace, result.blocked === "sensitive_not_allowed" ? "sensitive_not_allowed" : "blocked", String(result.blocked));
      }

      // save the FULL raw answer, then read its shape
      let storagePath: string | null = null;
      if (result.data !== null && result.data !== undefined) {
        try { await deps.store.putFile(deps.missionId, RAW_PATH(id), JSON.stringify(result.data), "application/json"); storagePath = RAW_PATH(id); } catch { storagePath = null; }
      }
      // DT-20261208-crawl4ai-fix P0-1: a finished job whose results could not be saved is NOT a usable answer (no call id is offered for its rows); its charge is settled as it is
      if (jobCfg && result.ok && storagePath === null) {
        result = { ...result, ok: false, httpStatus: 502, data: null, error: "raw_unsaved", errorDetails: "the job's results could not be saved", detail: "the job's results could not be saved" };
      }
      const { digest, reading } = result.ok
        ? buildShapeDigest(result.data, endpoint, {
            ...(result.allowLegacyEnvelope ? { allowLegacyEnvelope: true } : {}),
          })
        : { digest: null, reading: null };
      const rows = reading ? reading.rows.length : 0;
      const status = tregCallStatusOf({ ok: result.ok, rows: reading?.rows ?? [] });
      if (!isFreePoll && result.ok && rows > 0) { samplesWithRows.set(endpointId, (samplesWithRows.get(endpointId) ?? 0) + 1); if (sourceKey !== null) samplesBySource.set(sourceKey, (samplesBySource.get(sourceKey) ?? 0) + 1); sampledJobs.add(endpoint.capability ?? endpointId); }
      await commit(deps.client, { costId: reservation.costId, costUsd: actualUsd, units: rows, capabilityId, status, durationMs, jobId: deps.jobId, ...(result.keyRef ? { keyRef: result.keyRef } : {}) });
      // why a call failed is kept in the trace for the admin (the provider's own words, shortened): the model sees the same text in its answer
      // a 402 the key pool checked against the key's own balance (healthy): THIS source refused payment, and the trace says so (source health demotes it, never the key)
      const failure = result.ok ? null : clip(`${result.paymentScope === "endpoint" ? "endpoint_payment_refused: " : result.isRouteMaxCost ? "route_max_cost: " : ""}${result.errorDetails || result.detail || result.error || "the source answered with an error"}`, 160);
      const typedValidation = !result.ok && result.validationFailure === true && validationSig !== null;
      if (typedValidation) failedValidation.add(validationSig!);
      await logCall({ id, endpoint_id: endpointId, params: withCostBasis(failure ? { ...(typedValidation ? { [VALIDATION_CLASS_KEY]: "validation", [VALIDATION_SIG_KEY]: validationSig } : {}), ...trace, _failure: failure, ...(result.isRouteMaxCost ? { _failure_kind: "price_cap" } : result.paymentScope === "endpoint" ? { _failure_kind: "endpoint_payment" } : {}) } : trace), status: status === "success" ? "ok" : status, http_status: result.httpStatus, rows, cost_usd: actualUsd, estimate_usd: estimate, provider_cost_id: reservation.costId, storage_path: storagePath, duration_ms: durationMs });

      if (!result.ok) {
        return withFacts({ ok: false, call_id: id, failed: true, http_status: result.httpStatus, message: clip(result.errorDetails || result.detail || result.error || "the source answered with an error", 240), ...jobMarker() } as GatewayCallResult);
      }
      const rowsIn = storagePath && rows > 0 ? rowsExpressionOf(id, digest?.listPath, digest?.listStrategy) : null;
      const pagination = getContractPagination(endpoint);
      const isExplicitNoPaging = pagination?.style === "none";
      const effectiveHasMore = isExplicitNoPaging ? false : (reading?.hasMore ?? null);
      const effectiveNextCursor = isExplicitNoPaging ? null : (reading?.nextCursor ?? null);
      const contractStopReason = isExplicitNoPaging ? CONTRACT_SINGLE_PAGE_STOP_REASON : undefined;
      return withFacts({
        ok: true, call_id: id, http_status: result.httpStatus, rows_in_page: rows,
        has_more: effectiveHasMore, next_cursor: effectiveNextCursor,
        ...(contractStopReason ? { stop_reason: contractStopReason } : {}),
        shape: digest ? { rows_in_page: digest.rowsInSample, list_path: digest.listPath, fields: digest.fields, next_cursor_path: digest.nextCursorPath, cursor_kind: digest.cursorKind } : null,
        first_rows: (reading?.rows ?? []).slice(0, AGENT_FIRST_ROWS).map((r) => digestValue(r)),
        warnings: reading?.warnings ?? [],
        saved: storagePath ? `${id} (the full page is saved; give "${id}" to run_code to process it${rowsIn ? `: its rows are ${rowsIn}` : ""})` : "not saved",
        ...(rowsIn ? { rows_in_code: rowsIn } : {}),
      } as GatewayCallResult);
  }
}

export type Gateway = ReturnType<typeof createGateway>;
export { categoryOf };
