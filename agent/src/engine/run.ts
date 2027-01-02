import { isOrdinaryPagingInput } from "../../../src/lib/treg/pagingRole";
import { computedNext, computedPagePays, isComputedPosition, jobStillPays, stageUnitPoints } from "./nextPosition";
import { deriveItemId, ROW_KEY_FIELDS } from "../../../src/lib/agentMission/contract";
import { sealJobCopies } from "../../../src/lib/treg/asyncJobs";
import { loadTregCatalog } from "../../../src/lib/treg/catalog";
import { getValidatedAdditions } from "../../../src/lib/treg/blockList";
import { COMPANY_BRANCH_FIELDS, COMPANY_SOURCE_ID_KEY, COMPANY_UNCERTAIN_KEY } from "../../../src/lib/agentMission/companyQuality";
import { isCompanyStage } from "../../../src/lib/agentMission/entities";
import { AGENT_REVIEW_RETRY_DELAY_MS } from "../../../src/lib/agentMission/constants";
import { stagePriceInputs, type EngineSpec, type PricedPlan } from "../../../src/lib/agentMission/plan";
import { BARREN_PAGES, enginePageCapFor, executionFundingSchedule } from "../../../src/lib/agentMission/price";
export { ENGINE_MAX_PAGES_PER_STAGE, enginePageCapFor } from "../../../src/lib/agentMission/price";
import { missionPageOf, pageInputValue, readShape } from "../../../src/lib/treg/shapeReader";
import { canonicalFundedDomain, estimateCallUsd, RAW_PATH, type FundedResultDescriptor, type Gateway } from "../gateway";
import { callMoneyCapUsd } from "../../../src/lib/server/callBudget";
import { holdUsdOf, type CatalogEndpoint } from "../../../src/lib/treg/catalog";
import { rankPeopleByRole, titleFieldOf, titleTierOf } from "../../../src/lib/agentMission/roles";
import { looksLikeDateColumn, parseMoment } from "../../../src/lib/agentMission/dateCells";
import { dayOf, firstWindowEndDay, nextWindowEndDay, windowParams, type PeriodBounds } from "../../../src/lib/agentMission/dateWindow";
import { cairoDayEndExclusiveMs, cairoDayStartMs } from "../../../src/lib/agentMission/cairoTime";
import { isEnabled } from "../../../src/lib/agentMission/filters";
import { childCountNumber, childCountOf } from "../../../src/lib/agentMission/childCount";
import { AGENT_REPLIES_PER_COMMENT_MAX, AGENT_REPLIES_ROWS_PER_CALL_ASSUMED } from "../../../src/lib/agentMission/constants";
import { replyShares } from "../../../src/lib/agentMission/replies";
import { readsAllReplies } from "../../../src/lib/agentMission/repliesCard";
import { SOURCE_KEY } from "../../../src/lib/agentMission/namedSources";
import { isProviderUrl, providerContext } from "../../../src/lib/agentMission/providerHosts";
import { companyIdentityOf, confirmPersonAtCompany, isPlaceholderCompanyUrl, peopleEvidenceOf } from "../../../src/lib/agentMission/companyIdentity";
import { isPeopleStage, nameKeysOf } from "../../../src/lib/agentMission/people";
import { withSourceProfiles } from "../../../src/lib/agentMission/contactFinders";
import { NOT_AT_COMPANY_MARK, drainPending, emitStageProgress, ingestRows } from "../items/ingest";
import type { ItemStore, Row, StopReason } from "../items/itemStore";
import type { Reviewer } from "../review";
import type { SandboxResult } from "../sandbox";
import type { AgentStore, MissionEventInput } from "../types";
import { withCairoPeriod } from "../periodRequest";
import type { SourceGateway } from "./sourceGateway";
import { isDirectWebSource, providerOf } from "./sourceGateway";
import { PROVIDER_FACTS } from "../../../src/lib/multiProvider/catalog";

type Stage = PricedPlan["stages"][number];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Pages in a row with no new item accepted, once the review has no budget left and items are waiting: the stage stops with the review limit as its reason instead of buying pages it cannot use. */
const REVIEW_STALL_PAGES = 3;
/** P0 (15 Nov 2026): consecutive pages of a research topic that add no accepted row before the read stops. */
export const JUDGED_DRY_PAGES = 5;
/** Windows one stage may walk back through (a safety net: every window ends at least a day earlier than the one before, and a source that gives nothing more ends the walk). */
export const ENGINE_MAX_WINDOWS = 200;

export interface EngineDeps {
  items: ItemStore;
  store: AgentStore;
  plan: PricedPlan;
  missionId: string;
  gateway: Gateway;
  sandbox: (code: string, inputs: Record<string, unknown>) => Promise<SandboxResult>;
  reviewer?: Reviewer;
  addEvent: (event: MissionEventInput) => Promise<void>;
  /** PHASE 5.3: the customer's approved exclusion list (items/ingest.ts IngestDeps.exclusion). Absent: no list. */
  exclusion?: import("../../../src/lib/agentMission/customerExclusion").ExclusionMatcher;
  /** P0 (15 Nov 2026): the items earlier missions of this conversation delivered (items/ingest.ts IngestDeps.priorDelivered). Absent: none. */
  priorDelivered?: import("../../../src/lib/agentMission/priorDelivery").PriorDeliveryMatcher;
  now?: () => number;
  /** Absolute time (ms) after which no new page is read. */
  deadlineMs: number;
  maxPagesPerStage?: number;
  /** The approved schedule bounds every dispatch, including paid failures. */
  fundedCallLimit?: number;
  fundedDispatch?: ReadonlyMap<string, ReturnType<Gateway["fundedCaller"]>>;
  /** Asked before every page: a reason (the worker's memory guard) stops the run so the mission can be put back in the queue with everything it saved. */
  shouldStop?: () => string | null;
  /** The stages that run the REDESIGNED engine behaviour (S1 items 1.1, 1.3, 1.9): the type's flag is active for the account AND the stage's recipe was built by code. Absent or not listed: the engine behaves as it always did. */
  redesignStages?: ReadonlySet<string>;
  /** The pause before the one delayed review retry (default AGENT_REVIEW_RETRY_DELAY_MS); tests pass a fake that does not wait. */
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /**
   * PHASE 5, switch `multi_stage_engine` (OFF). `sources`: every page is asked through the provider-neutral SourceGateway (engine/sourceGateway.ts: the stage's stored scope, then the TREG or the web gateway) instead of
   * `gateway.tregCall`. `onlyStages`: the engine carries out these stages only (per-stage dispatch; the others are left to the model path). `provenance`: each saved row carries `_src` (endpoint) and `_call` (call id), internal
   * marks the file never shows. All three absent: the engine is exactly what it was.
   */
  sources?: SourceGateway;
  onlyStages?: ReadonlySet<string>;
  provenance?: boolean;
  fundingSchedule?: ReadonlyMap<string, { calls: number; costUsdMicro: number }> | null;
  /** What the job's own call budget has really spent (bills, not estimates). Absent: the engine never reads a counted page and is exactly what it was. */
  spentUsd?: () => number;
  /** Internal (runEngine): the streams that ended only because the answer named no next page, each with the read of its counted pages. */
  countedStreams?: Map<string, CountedStream>;
}

/** A stream that can be read on by counted positions. `read` goes to the end; `readPage` asks one page, and only when its listed price is at most `maxUsd`. */
export interface CountedStream {
  stageKey: string;
  read: () => Promise<{ reason: StopReason; aborted: string | null; moneyStopped?: true }>;
  readPage: (maxUsd: number) => Promise<{ reason: StopReason; aborted: string | null }>;
}

export interface EngineOutcome {
  /** The recorded stop reason of every stage. */
  stops: Record<string, StopReason>;
  /** Set when the run was stopped from outside (memory): nothing is settled, the mission resumes. */
  aborted: string | null;
}

// DT-20261216-treg-hold-header: a source whose TREG hold does not fit the money left was not called (free); the stage goes on with the next tool, as after any failed source
// O-GH-LIST F1.2: a job that is expired or may still run for the same input was not sent again (free); the stage ends with what it saved
const refusalStop = (code: string): StopReason => (code === "hold_above_money" || code === "job_expired" || code === "job_in_flight" ? "failed" : code === "over_budget" ? "budget" : code === "daily_cap" || code === "daily_limit" ? "daily_cap" : "refused");
/** O-GH-LIST F1.2: the most times one stage repeats a call whose paid job timed out and can be resumed (each repeat polls the same job, never submits again). */
const JOB_MAX_RESUMES = 20;
const FATAL_STOPS: ReadonlySet<StopReason> = new Set<StopReason>(["budget", "daily_cap", "refused", "time_limit", "review_limit", "page_limit", "topic_dry"]);
/** Why a parent that gave nothing is read again (the same input once, then the next tool). */
const RETRY_ON: ReadonlySet<StopReason> = new Set<StopReason>(["failed", "source_exhausted", "no_new_items"]);

/**
 * THE ENGINE: carries out the approved plan with no model in the loop. For each stage, in order: read the source page after page (RESUMING from the cursor the log recorded, never restarting), map each page with the plan's
 * proven mapping code, check and store every item through the one item store (rule first; the model only for what the rule cannot decide, in batches, within the review budget), and go on until the matching items
 * the customer bought are saved or a stop reason is RECORDED: the source has no more, the call budget or the provider's daily limit refused, the time is up, the review has no budget left for what is waiting, or a page failed.
 * It cannot lose an item (the log is append-only), double count one (the store de-duplicates by id) or stop early (the only exits are the recorded reasons).
 */
/** AMEND-1 (P0-1): the stages of the items a card of several items sells at a listed tariff (empty: none, or one basket). */
export function listedStageKeysOf(plan: Pick<PricedPlan, "price">): Set<string> {
  return new Set((plan.price.items ?? []).filter((item) => item.listedRate).flatMap((item) => item.stageKeys));
}
/** Each listed item's own funded schedule (as its own card computes it), merged; null when one cannot be built (its stages then wait for a new plan, as a listed card's do). */
function listedItemsSchedule(plan: PricedPlan, listed: Set<string>): Map<string, { calls: number; costUsdMicro: number }> | null {
  const out = new Map<string, { calls: number; costUsdMicro: number }>();
  for (const item of (plan.price.items ?? []).filter((it) => it.listedRate)) {
    const stages = plan.stages.filter((s) => item.stageKeys.includes(s.key) && listed.has(s.key));
    const one = executionFundingSchedule(stagePriceInputs(stages));
    if (!one) return null;
    for (const [k, v] of one) out.set(k, v);
  }
  return out;
}

export async function runEngine(deps: EngineDeps): Promise<EngineOutcome> {
  const { items, plan } = deps;
  const stops: Record<string, StopReason> = {};
  // Counted pages are read after every stage, parent, source and fallback had its turn, so they can only add to what the job delivers. Not when something after the engine still needs the job's money: the contact steps, or stages left to the model.
  const countedStreams: NonNullable<EngineDeps["countedStreams"]> = new Map();
  if (deps.spentUsd && !deps.onlyStages && !plan.contact_steps?.length) deps = { ...deps, countedStreams };
  // AMEND-1 (P0-1): on a card priced item by item, the stages of an item sold at its listed tariff run under that item's own funded schedule, exactly as its own one-item card would
  const listedStages = listedStageKeysOf(plan);
  const schedule = deps.fundingSchedule !== undefined
    ? deps.fundingSchedule
    : (plan.price.listedRate ? executionFundingSchedule(stagePriceInputs(plan.stages)) : listedStages.size > 0 ? listedItemsSchedule(plan, listedStages) : null);
  for (const stage of plan.stages) {
    if (deps.onlyStages && !deps.onlyStages.has(stage.key)) continue;
    if (!stage.engine) throw new Error(`stage ${stage.key} has no engine recipe`);
    // DT-20261208-crawl4ai-fix Gate 2 P0-2: a job-only source's recipe and every alternative of it run at the stage's approved count, whatever copy of the recipe reached here
    const spec = sealJobCopies([stage], loadTregCatalog())[0].engine!;
    const stageFunding = schedule?.get(stage.key);
    const outcome = (plan.price.listedRate || listedStages.has(stage.key)) && !stageFunding
      ? { reason: "need_new_plan" as const, aborted: null }
      : await runStage({ ...deps, ...(stageFunding ? { fundedCallLimit: stageFunding.calls } : {}), ...(schedule ? { fundingSchedule: schedule } : {}) }, stage, spec);
    if (outcome.aborted) return { stops, aborted: outcome.aborted };
    // items the review could not reach are asked once more at the end of the stage (a late good item is never lost)
    await drainPending(deps, stage);
    await retryReviewLater(deps, stage);
    const counts = items.counts(stage.key);
    let reason = outcome.reason;
    // THE SOURCE GAVE ITEMS AND NONE WAS STORED: our own mapping or save failed. That is an internal failure, never «the source has nothing»: recorded as its own reason so the settlement releases the hold whole, tells the customer the truth and flags the admin
    const sourceRows = items.stage(stage.key).sourceRows;
    if (outcome.reason === "internal_error" || (counts.new === 0 && counts.duplicates === 0 && sourceRows > 0)) reason = "internal_error";
    else if (counts.accepted >= stage.planned_rows) reason = "target_reached";
    else if (counts.pending > 0 && deps.reviewer && (await deps.reviewer.state()).stop && (reason === "source_exhausted" || reason === "no_new_items" || reason === "review_limit")) reason = (await deps.reviewer.state()).stop === "failed" ? "failed" : "review_limit";
    stops[stage.key] = reason;
    await items.commit([{ t: "stop", stage: stage.key, reason }]);
  }
  return { stops, aborted: await readCountedPages(deps, stops) };
}

/** The counted streams of one stage. A parent's first read and its retry ask the same pages: when the retry brought rows, only the retry is read on. */
function countedOf(deps: EngineDeps, stage: Stage): Array<[string, CountedStream]> {
  return [...(deps.countedStreams ?? [])].filter(([key, w]) => w.stageKey === stage.key && (deps.items.streamState(stage.key, `${key.slice(stage.key.length + 1)}:retry`)?.rows ?? 0) === 0);
}

/**
 * THE LAST ROUND (DT-20270101): a tool that takes a page or an offset but names no next one is read on, one counted position at a time, for the stages that are still short. It runs only after everything above ended, so no stage, parent, source or fallback
 * loses a call, a page or money to it. A page that fails, is refused, or brings nothing new ends its own stream only; the stage keeps the reason it had unless it is now complete.
 */
async function readCountedPages(deps: EngineDeps, stops: Record<string, StopReason>): Promise<string | null> {
  const { items, plan } = deps;
  for (const stage of plan.stages) {
    // a stage other stages read from stays as it was: a parent added now would have no children
    if (!CONTINUE_ON.has(stops[stage.key]) || plan.stages.some((s) => s.parent_key === stage.key)) continue;
    const waiting = countedOf(deps, stage);
    if (waiting.length === 0) continue;
    let money = false;
    for (const [, w] of waiting) {
      if (items.counts(stage.key).accepted >= stage.planned_rows) break;
      const r = await w.read();
      if (r.aborted) return r.aborted;
      if (r.moneyStopped || r.reason === "budget") money = true;
    }
    await drainPending(deps, stage);
    await retryReviewLater(deps, stage);
    if (items.counts(stage.key).accepted < stage.planned_rows) {
      // we stopped for money, so the customer is never told that the source ran out
      if (money && (stops[stage.key] === "source_exhausted" || stops[stage.key] === "no_new_items")) {
        stops[stage.key] = "budget";
        await items.commit([{ t: "stop", stage: stage.key, reason: "budget" }]);
      }
      continue;
    }
    stops[stage.key] = "target_reached";
    await items.commit([{ t: "stop", stage: stage.key, reason: "target_reached" }]);
  }
  return null;
}

/**
 * ONE DELAYED RETRY OF THE REVIEW, once per stage, before the mission settles: when items are still pending because the model review could not answer (a failed call, or answers that were not one 0/1 per row), wait a little
 * and ask again. Never a loop, never when the review stopped for its budget, never past the volume bought. The retry costs what the review costs (the same budget and ceiling); nothing is charged for what is not delivered.
 */
async function retryReviewLater(deps: EngineDeps, stage: Stage): Promise<void> {
  if (!stage.relevance || !deps.reviewer) return;
  const c = deps.items.counts(stage.key);
  if (c.pending === 0 || c.accepted >= stage.planned_rows) return;
  const reviewState = await deps.reviewer.state();
  if (reviewState.budgetReached || reviewState.stop !== "failed") return;
  const nowMs = (deps.now ?? Date.now)();
  if (deps.shouldStop?.() || nowMs >= deps.deadlineMs || nowMs + AGENT_REVIEW_RETRY_DELAY_MS >= deps.deadlineMs) return;
  await (deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(AGENT_REVIEW_RETRY_DELAY_MS);
  await drainPending(deps, stage);
}

async function expandNextParent(
  deps: EngineDeps,
  childStage: Stage,
  parentStage: Stage,
  parentSpec: EngineSpec,
  fundingSchedule: ReadonlyMap<string, { calls: number; costUsdMicro: number }> | null,
): Promise<{ added: number; stop: StopReason; aborted: string | null }> {
  const parentFunding = fundingSchedule?.get(parentStage.key);
  if (!parentFunding || parentFunding.calls <= 0) return { added: 0, stop: "source_exhausted", aborted: null };
  if (deps.fundedCallLimit !== undefined && deps.items.stage(childStage.key).fundedCalls >= deps.fundedCallLimit) {
    return { added: 0, stop: "source_exhausted", aborted: null };
  }
  const parentStream = deps.items.streamState(parentStage.key, "root");
  if (!parentStream || parentStream.ended || parentStream.barren >= BARREN_PAGES) {
    return { added: 0, stop: "source_exhausted", aborted: null };
  }
  if (parentStream.cursor !== null && parentStream.visitedPositions.has(parentStream.cursor)) {
    return { added: 0, stop: "source_exhausted", aborted: null };
  }
  if (parentSpec.sources?.length || !parentSpec.cursor_param) {
    return { added: 0, stop: "source_exhausted", aborted: null };
  }
  const parentMaxPages = Math.min(
    parentStage.max_pages ?? Number.POSITIVE_INFINITY,
    deps.maxPagesPerStage ?? enginePageCapFor(parentStage.planned_rows),
  );
  if (deps.items.counts(parentStage.key).pages >= parentMaxPages) {
    return { added: 0, stop: "source_exhausted", aborted: null };
  }
  if (deps.items.stage(parentStage.key).fundedCalls >= parentFunding.calls) {
    return { added: 0, stop: "source_exhausted", aborted: null };
  }
  if ((deps.now ?? Date.now)() >= deps.deadlineMs) {
    return { added: 0, stop: "time_limit", aborted: null };
  }
  const outside = deps.shouldStop?.() ?? null;
  if (outside) {
    return { added: 0, stop: "failed", aborted: outside };
  }

  const before = deps.items.counts(parentStage.key).accepted;
  const parentDeps: EngineDeps = { ...deps, fundedCallLimit: parentFunding.calls };
  const res = await runStream(
    parentDeps,
    parentStage,
    parentSpec,
    "root",
    withCairoPeriod(parentStage, parentSpec.window, parentSpec.params),
    null,
    Number.POSITIVE_INFINITY,
    periodOf(parentStage, (deps.now ?? Date.now)())?.field ?? (deps.redesignStages?.has(parentStage.key) ? boundaryFieldOf(parentStage, (deps.now ?? Date.now)()) : null),
    null,
    null,
    { singlePage: true, targetRows: Number.POSITIVE_INFINITY },
  );
  const added = Math.max(0, deps.items.counts(parentStage.key).accepted - before);
  return { added, stop: res.reason, aborted: res.aborted };
}

interface ChildCollectionContext {
  stage: Stage & { parent_key: string };
  spec: EngineSpec & { parent_binding: NonNullable<EngineSpec["parent_binding"]> };
  isFillTotal: boolean;
  isReplies: boolean;
  blindReplies: boolean;
  readsAll: boolean;
  readAll: boolean;
  per: number;
  shareById: Map<string, number> | null;
  grandRows: Map<string, Row>;
  companyParent: boolean;
  companyGrand: boolean;
  swapsLeft: { n: number };
}

async function collectParentChildren(
  deps: EngineDeps,
  ctx: ChildCollectionContext,
  first: Row,
  cap: number,
): Promise<{ stop: StopReason; aborted: string | null; failed: boolean }> {
  const { stage, spec, isFillTotal, isReplies, blindReplies, readsAll, readAll, per, shareById, grandRows, companyParent, companyGrand, swapsLeft } = ctx;
  const { items } = deps;
  let parent: Row = first;
  for (;;) {
    if (items.counts(stage.key).accepted >= stage.planned_rows) return { stop: "target_reached", aborted: null, failed: false };
    const parentId = String(parent.id);
    // «ALL THE COMMENTS» (S1 item 1.10): each parent is read to its OWN counter, not to an equal share
    const parentCap = shareById ? shareById.get(parentId) ?? 0 : readAll ? Math.min(ownChildCount(parent) ?? (stage.children_open ? (Number.isFinite(per) ? per : Number.POSITIVE_INFINITY) : cap), Number.isFinite(per) ? per : Number.POSITIVE_INFINITY) : cap;
    if (shareById && parentCap <= 0) break;
    // A PARENT THAT SAYS IT HAS NO CHILD IS NOT READ (audit 2026-11 gap G10, live: 9 of 108 paid comment reads returned nothing): its own count field (comments, replies, reviews) is 0, so no paid read is made. It is replaced by a spare parent the same way a parent
    // the source answered nothing for is, or skipped when none is left. A parent that gives no count at all is read as before.
    if (ownChildCount(parent) === 0 && !blindReplies) {
      const spare = swapsLeft.n > 0 ? spareParentFor(items, stage.parent_key, stage.key, parent) : null;
      if (spare) {
        swapsLeft.n -= 1;
        await items.commit([{ t: "swap", stage: stage.parent_key, out: parentId, in: spare.id }]);
        await items.mirror(stage.parent_key);
        parent = spare.row;
        continue;
      }
      break;
    }
    // THE PARENT'S OWN FIELDS, in order (the measuring call's input first, then its website, page and name when the child source takes them): the first that has a value is read; a read that FAILED or gave nothing is retried through the next one
    // the same field read as a BARE DOMAIN too when the source's input is a website («www.x.com», «x.com/home» are not found by a source that knows «x.com»): index 9, so the streams of the other bindings keep their keys
    const bindings = [{ param: spec.parent_binding.param, from: spec.parent_binding.from, domain: false, index: 0 }, ...(WEBSITE_PARAM.test(spec.parent_binding.param) ? [{ param: spec.parent_binding.param, from: spec.parent_binding.from, domain: true, index: 9 }] : []), ...(spec.parent_binding.fallbacks ?? []).map((f, i) => ({ param: f.param, from: f.from, domain: f.domain === true, index: i + 1 }))];
    const siblings = companyParent ? items.acceptedRows(stage.parent_key) : [];
    const parentField = (from: string, domain = false) => scopedCompanyBinding(parent, from, domain, siblings, companyParent);
    const extraInputs = (spec.parent_binding.also ?? []).map((entry) => {
      const grand = entry.grand ? grandRows.get(String(parent.parent_id ?? "")) : undefined;
      const value = entry.grand
        ? (grand ? scopedCompanyBinding(grand, entry.from, false, grandRows.values(), companyGrand) : undefined)
        : parentField(entry.from);
      return [entry.param, value] as const;
    });
    if (extraInputs.some(([, value]) => value === SHARED_COMPANY_BINDING)) break;
    const also = Object.fromEntries(extraInputs.map(([param, value]) => [param, bindingValue(value, false)] as const)
      .filter(([, value]) => value !== null && !isProviderUrl(value, providerContext()) && !isPlaceholderCompanyUrl(value)));
    const seenInputs = new Set<string>();
    // an address of a DATA PROVIDER (a record page the companies source cited) is never an input for another source, and an input that was already asked is not asked again
    const usable = bindings.flatMap((b) => {
      const raw = parentField(b.from, b.domain || WEBSITE_PARAM.test(b.param));
      if (raw === SHARED_COMPANY_BINDING || raw === undefined || raw === null || raw === "") return [];
      const value = b.index === 0 ? raw : bindingValue(raw, b.domain);
      return [{ b, index: b.index, value, raw }];
    }).filter((x) => {
      // A provider record page, placeholder company name, or bare social host cannot identify the branch.
      if (deps.redesignStages?.has(stage.key) && x.value !== null && x.b.domain && SOCIAL_HOST.test(String(x.value))) return false;
      if (x.value === null || isProviderUrl(x.value, providerContext()) || isProviderUrl(x.raw, providerContext()) || isPlaceholderCompanyUrl(x.value)) return false;
      const key = `${x.b.param}=${String(x.value)}`;
      if (seenInputs.has(key)) return false;
      seenInputs.add(key);
      return true;
    });
    if (usable.length === 0) break;
    let r: { reason: StopReason; aborted: string | null; definitiveEmpty?: boolean; toolRefused?: true } = { reason: "no_new_items", aborted: null };
    const baseline = items.acceptedRows(stage.key).filter((x) => String(x.parent_id) === parentId).length;
    let primary: { params: Record<string, unknown> } | null = null;
    for (const u of usable) {
      if (items.counts(stage.key).accepted >= stage.planned_rows) return { stop: "target_reached", aborted: null, failed: false };
      const params = { ...spec.params, ...also, [u.b.param]: u.value };
      if (u.index === 0) primary = { params };
      const before = items.acceptedRows(stage.key).filter((x) => String(x.parent_id) === parentId).length;
      r = await runStream(deps, stage, spec, u.index === 0 ? `p:${parentId}` : `p:${parentId}:b${u.index}`, params, parentId, parentCap, null, null, readsAll ? ownChildCount(parent) : null);
      if (r.aborted) return { stop: r.reason, aborted: r.aborted, failed: false };
      const gained = items.acceptedRows(stage.key).filter((x) => String(x.parent_id) === parentId).length - before;
      if (gained > 0 || !(r.reason === "failed" || r.reason === "source_exhausted" || r.reason === "no_new_items")) break;
    }
    if (r.aborted) return { stop: r.reason, aborted: r.aborted, failed: false };
    // EVERY SELECTED PARENT IS READ TO THE END (S1 complete count, redesigned stages): a parent that gave nothing (an empty answer or a failure) is read once more with its own input, then by the next suitable tool of the stage (which reads the same parent through its own input)
    // A TOOL THAT ENDS BEFORE THE PROMISED COUNT IS NOT THE END OF THE SOURCE (S6, live 2026-11-02 ~12:23: the comments tool ended at 139 of a counter of 329 and the stage stopped): the parent's next tools read it too, from the start (an id already stored is ignored), until the parent's own
    // supply is reached or every tool has ended; only then is the source's end real. A parent that gave nothing keeps the retry of its own input first.
    const childrenOf = (): number => items.acceptedRows(stage.key).filter((x) => String(x.parent_id) === parentId).length;
    const shortOfSupply = (): boolean => (Number.isFinite(parentCap) ? childrenOf() < parentCap : childrenOf() === baseline);
    const isCatalogPaging = spec.catalog_paging === true && missionPageOf(spec.endpoint_id) !== undefined;
    const MAX_EMPTY_PRIMARY_ALTERNATIVES = 1;
    if (deps.redesignStages?.has(stage.key) && !isReplies && shortOfSupply() && (RETRY_ON.has(r.reason) || r.toolRefused)) {
      const primaryEmpty200 = isPeopleStage(stage) && childrenOf() === baseline && r.definitiveEmpty === true;
      // children stored before this run mean the parent did give rows: after a restart its first page is not bought again
      const retried = items.streamState(stage.key, `p:${parentId}:retry`) !== null;
      if (primary && childrenOf() === baseline && (retried || baseline === 0) && !isCatalogPaging && !primaryEmpty200) {
        r = await runStream(deps, stage, spec, `p:${parentId}:retry`, primary.params, parentId, parentCap);
      }
      const altCap = isPeopleStage(stage) && childrenOf() === baseline
        ? Math.min(spec.alternatives?.length ?? 0, MAX_EMPTY_PRIMARY_ALTERNATIVES)
        : (spec.alternatives?.length ?? 0);
      // a refused alternative is skipped and does not use up the cap; what the last callable tool ended with stays
      let refusedAlts = 0;
      for (let i = 0; !r.aborted && i < Math.min(spec.alternatives?.length ?? 0, altCap + refusedAlts) && shortOfSupply() && (RETRY_ON.has(r.reason) || r.toolRefused); i += 1) {
        const alt = spec.alternatives![i];
        if (isCatalogPaging && alt.endpoint_id === spec.endpoint_id) continue;
        if (isFillTotal) break;
        const value = alt.parent_binding ? bindingValue(parentField(alt.parent_binding.from, WEBSITE_PARAM.test(alt.parent_binding.param)), false) : null;
        if (!alt.parent_binding || value === null) continue;
        const { alternatives: _a, sources: _s, id_field: _i, window: _w, grown_page: _g, ...rest } = spec;
        const altSpec: EngineSpec = { ...rest, endpoint_id: alt.endpoint_id, params: { ...alt.params, [alt.parent_binding.param]: value }, cursor_param: alt.cursor_param, map_code: alt.map_code, map_file_id: alt.map_file_id, parent_binding: alt.parent_binding, ...(alt.id_field !== undefined ? { id_field: alt.id_field } : {}) };
        const next = await runStream(deps, stage, altSpec, `p:${parentId}:alt${i}`, altSpec.params, parentId, parentCap);
        if (next.toolRefused) refusedAlts += 1; else r = next;
      }
    }
    if (r.aborted) return { stop: r.reason, aborted: r.aborted, failed: false };
    if (FATAL_STOPS.has(r.reason)) return { stop: r.reason, aborted: null, failed: false };
    const children = items.acceptedRows(stage.key).filter((x) => String(x.parent_id) === parentId).length;
    // the source ended for this parent and gave it NO child: a spare parent takes its place and is read the same way
    if (children === 0 && (r.reason === "source_exhausted" || r.reason === "no_new_items") && swapsLeft.n > 0) {
      const spare = spareParentFor(items, stage.parent_key, stage.key, parent);
      if (spare) {
        swapsLeft.n -= 1;
        await items.commit([{ t: "swap", stage: stage.parent_key, out: parentId, in: spare.id }]);
        await items.mirror(stage.parent_key);
        parent = spare.row;
        continue;
      }
    }
    if (r.reason === "failed") return { stop: r.reason, aborted: null, failed: true };
    return { stop: r.reason, aborted: null, failed: false };
  }
  return { stop: "source_exhausted", aborted: null, failed: false };
}

async function runStage(deps: EngineDeps, stage: Stage, spec: EngineSpec): Promise<{ reason: StopReason; aborted: string | null }> {
  const { items } = deps;
  const tagged = getValidatedAdditions().byId.get(spec.endpoint_id);
  if (tagged) {
    if (tagged.contract.role !== "delivery" || stage.parent_key !== null || !deps.fundedDispatch?.has(stage.key)) {
      return { reason: "failed", aborted: null };
    }
    return runStream(deps, stage, spec, "root", spec.params, null, Number.POSITIVE_INFINITY);
  }
  if (stage.parent_key === null) return runRoot(deps, stage, spec);
  const parentKey = stage.parent_key;
  // THE COMPLETE COUNT (S1 live findings): the parents the promised count was computed from are the parents read (redesigned stages only)
  if (deps.redesignStages?.has(stage.key) && (stage.parent_pins ?? []).length > 0) await alignPinnedParents(deps, stage);
  const parentRows = items.acceptedRows(parentKey);
  const specBinding = spec.parent_binding;
  if (parentRows.length === 0 || !specBinding) return { reason: "no_parents", aborted: null };
  let last: StopReason = "source_exhausted";
  let failedInARow = 0;
  let anyFailed = false;
  // EVERY PARENT IS READ, each up to its own share, in the source's order. The share is the customer's number per parent. When the stage's total is lower than parents x that number (the model's own, smaller target) the share is an equal part of the total:
  // the first parent never takes all of it while the others have children. There is no second round: a page's rows beyond a parent's share are kept out, and reading the next page of that parent would skip them (a child list is delivered in the source's order).
  const isFillTotal = spec.fill_total_across_parents === true && stage.per_parent_rows === undefined;
  const per = stage.per_parent_rows ?? Number.POSITIVE_INFINITY;
  const fair = isFillTotal ? Number.POSITIVE_INFINITY : Math.max(1, Math.ceil(stage.planned_rows / parentRows.length));
  // A PARENT THE SOURCE GAVE NO CHILD FOR IS REPLACED (live, 2026-10-30: «٥ فيديوهات تيك توك ... ومن كل فيديو ١٠ تعليقات»: the plan took the five NEWEST videos, brand new, and the comment source answered 0, 0, 1, 0 and 10 comments, so 16 of 55 were delivered while the
  // search had checked 20 videos and kept 15 beyond the five). The parent stage's own spares (matches it checked and kept beyond its volume) stand in, one at a time, so the customer gets the number of parents he asked for, each with children. Only a parent with NO child is replaced
  // (nothing delivered is ever dropped), only when this stage is the only child of that stage, and a spare is read once.
  const onlyChild = deps.plan.stages.filter((x) => x.parent_key === stage.parent_key).length === 1;
  // THE REPLIES OF A COMMENT (replies.ts): a comment with no reply is never replaced by another comment (the replies are in addition to the comments the customer asked for), and each comment is read for the replies its own counter says it has, up to its share of the approved total:
  // a comment whose counter is 0 gets 0 (no paid read), the others get what they have up to the cap, and when the total is smaller than the need every comment gets an equal part first
  const isReplies = stage.replies_of !== undefined;
  // EVERY COMMENT IS READ FOR ITS REPLIES when the request asked for them and no comment says it has any (S4, live 2026-11-02 10:26: the comments tool gave an empty reply counter, so no reply was read and 0 were delivered while replies existed): the counter is the source's, the replies tool is the truth.
  // Each comment is then read up to the cap per comment; the stage still stops at the approved number of replies.
  const blindReplies = isReplies && deps.redesignStages?.has(stage.key) === true && stage.replies_read_all === true && parentRows.every((r) => (ownChildCount(r) ?? 0) === 0);
  // EVERY REPLY THE SOURCE SHOWS (live finding C): a compiled plan whose customer gave no number per comment reads each comment with replies to the end of its replies. The cap of 50 sized the hold only; the counter only says «none» (0: no paid read) or «some»
  const readsAll = isReplies && deps.redesignStages?.has(stage.key) === true && readsAllReplies(deps.plan, stage);
  const shareById = isReplies ? (() => { const cap = Number.isFinite(per) ? per : AGENT_REPLIES_PER_COMMENT_MAX; const shares = readsAll ? parentRows.map((r) => (blindReplies || (ownChildCount(r) ?? 1) > 0 ? Number.POSITIVE_INFINITY : 0)) : blindReplies ? parentRows.map(() => cap) : replyShares(parentRows.map((r) => ownChildCount(r)), stage.planned_rows, cap); return new Map(parentRows.map((r, i) => [String(r.id), shares[i]] as const)); })() : null;
  const readAll = stage.all_children === true;
  // round 4: a redesigned stage that reads ALL the comments of pinned parents may replace a pinned parent that gives no child from any tool by one of the spares pinned beside them (at most as many as there are spares)
  const pinnedSpares = deps.redesignStages?.has(stage.key) && readAll && !isReplies ? (deps.plan.stages.find((x) => x.key === stage.parent_key)?.spare_rows ?? []).length : 0;
  const swapsLeft = { n: onlyChild && stage.per_parent_rows !== undefined && !isReplies && !readAll ? Math.max(3, parentRows.length * 3) : pinnedSpares };
  // the parent's parent (the video of a comment): the replies' source takes the video's id and link beside the comment's id
  const parentStage = deps.plan.stages.find((x) => x.key === stage.parent_key);
  const grandKey = parentStage?.parent_key ?? null;
  const grandStage = deps.plan.stages.find((x) => x.key === grandKey);
  const grandRows = new Map<string, Row>((grandKey ? items.acceptedRows(grandKey) : []).map((r) => [String(r.id), r] as const));

  const ctx: ChildCollectionContext = {
    stage: stage as Stage & { parent_key: string },
    spec: spec as EngineSpec & { parent_binding: NonNullable<EngineSpec["parent_binding"]> },
    isFillTotal,
    isReplies,
    blindReplies,
    readsAll,
    readAll,
    per,
    shareById,
    grandRows,
    companyParent: Boolean(parentStage && isCompanyStage(parentStage)),
    companyGrand: Boolean(grandStage && isCompanyStage(grandStage)),
    swapsLeft,
  };

  const capForParent = Math.min(per, fair);
  for (const first of parentRows) {
    if (items.counts(stage.key).accepted >= stage.planned_rows) return { reason: "target_reached", aborted: null };
    const res = await collectParentChildren(deps, ctx, first, capForParent);
    if (res.aborted) return { reason: res.stop, aborted: res.aborted };
    if (FATAL_STOPS.has(res.stop)) return { reason: res.stop, aborted: null };
    if (res.failed) {
      failedInARow += 1;
      anyFailed = true;
      if (failedInARow >= 3) return { reason: "failed", aborted: null };
    } else {
      failedInARow = 0;
      last = res.stop;
    }
  }

  if (items.counts(stage.key).accepted >= stage.planned_rows) {
    return { reason: "target_reached", aborted: null };
  }

  // Schedule-gated parent expansion (Facebook case):
  while (
    spec.fill_total_across_parents === true &&
    stage.per_parent_rows === undefined &&
    items.counts(stage.key).accepted < stage.planned_rows &&
    !FATAL_STOPS.has(last) &&
    !(stage.parent_pins?.length) &&
    parentStage &&
    !parentStage.deliver &&
    parentStage.engine &&
    !(parentStage.pinned_rows?.length)
  ) {
    const expanded = await expandNextParent(deps, stage, parentStage, parentStage.engine, deps.fundingSchedule ?? null);
    if (expanded.aborted) return { reason: expanded.stop, aborted: expanded.aborted };
    if (FATAL_STOPS.has(expanded.stop)) {
      last = expanded.stop;
      break;
    }

    if (expanded.added > 0) {
      const freshParents = items.acceptedRows(parentKey).slice(-expanded.added);
      for (const p of freshParents) {
        if (items.counts(stage.key).accepted >= stage.planned_rows) break;
        const res = await collectParentChildren(deps, ctx, p, capForParent);
        if (res.aborted) return { reason: res.stop, aborted: res.aborted };
        if (FATAL_STOPS.has(res.stop)) return { reason: res.stop, aborted: null };
        if (res.failed) {
          failedInARow += 1;
          anyFailed = true;
          if (failedInARow >= 3) return { reason: "failed", aborted: null };
        } else {
          failedInARow = 0;
          last = res.stop;
        }
      }
      if (items.counts(stage.key).accepted >= stage.planned_rows) break;
    }

    if (expanded.stop === "source_exhausted") {
      last = "source_exhausted";
      break;
    }
    const parentStream = deps.items.streamState(parentStage.key, "root");
    if (!parentStream || parentStream.ended || parentStream.barren >= BARREN_PAGES) {
      last = "source_exhausted";
      break;
    }
    if (parentStream.cursor !== null && parentStream.visitedPositions.has(parentStream.cursor)) {
      last = "source_exhausted";
      break;
    }
    if (expanded.added === 0) {
      // Parent page brought no new parents, but parent root stream moved to a new live cursor and barren < BARREN_PAGES.
      // Keep looping to fetch the next funded parent page.
      continue;
    }
  }

  // a read that failed for some parent is the recorded reason when the volume was not reached (never «the source has no more»)
  return { reason: items.counts(stage.key).accepted >= stage.planned_rows ? "target_reached" : anyFailed ? "failed" : last === "target_reached" ? "source_exhausted" : last, aborted: null };
}

/** How many pages of the source are read for each parent of a people stage that prefers the decision makers (stage.pages_per_parent, set by code at plan time and editable by the customer); 1 for every other stage and for a source that is not paged. */
export function depthPagesOf(stage: Stage, spec: EngineSpec): number {
  const n = Math.floor(Number(stage.pages_per_parent ?? 1));
  if (!Number.isFinite(n) || n <= 1) return 1;
  if (stage.parent_key === null || stage.role_preference?.role !== "manager" || !spec.cursor_param || stage.per_parent_rows === undefined) return 1;
  return n;
}

/** The rows of a parent's people read so far: accepted, and kept as beyond the approved count (their rows are stored), in the order they were read. */
function peopleOfParent(items: ItemStore, stage: Stage, parentId: string): { accepted: Row[]; spare: Array<{ id: string; row: Row }> } {
  const accepted = items.acceptedRows(stage.key).filter((r) => String(r.parent_id) === parentId);
  const spare = items.excludedItems(stage.key).filter((i) => i.reason === "target_reached" && i.row && String(i.row.parent_id) === parentId).map((i) => ({ id: i.id, row: i.row! }));
  return { accepted, spare };
}
const tierOfRow = (row: Row): number => { const f = titleFieldOf(row); return titleTierOf(f ? row[f] : "", "manager"); };

/** Decision makers (tier 0) among everything read for this parent. */
function decisionMakersSeen(items: ItemStore, stage: Stage, parentId: string): number {
  const { accepted, spare } = peopleOfParent(items, stage, parentId);
  return accepted.filter((r) => tierOfRow(r) === 0).length + spare.filter((s) => tierOfRow(s.row) === 0).length;
}

/** While a person kept beyond the approved count has a BETTER title tier than the worst person accepted for the same parent, they swap places (the store's `swap`: the delivered count of the parent does not change). */
async function upgradeDecisionMakers(deps: EngineDeps, stage: Stage, parentId: string): Promise<void> {
  for (let guard = 0; guard < 50; guard += 1) {
    const { accepted, spare } = peopleOfParent(deps.items, stage, parentId);
    if (accepted.length === 0 || spare.length === 0) return;
    const worst = accepted.map((row, i) => ({ row, i, t: tierOfRow(row) })).sort((a, b) => b.t - a.t || b.i - a.i)[0];
    const best = spare.map((s, i) => ({ s, i, t: tierOfRow(s.row) })).sort((a, b) => a.t - b.t || a.i - b.i)[0];
    if (best.t >= worst.t) return;
    await deps.items.commit([{ t: "swap", stage: stage.key, out: String(worst.row.id), in: best.s.id }]);
  }
}

/** Marks the people of a page whose current company is not the parent company: by the source's own experiences for the person, else by the company the row itself names (companyIdentity.ts). A person nothing can be judged for is not marked. */
function markPeopleNotAtCompany(deps: EngineDeps, stage: Stage, parentId: string, page: unknown, rows: Row[]): Row[] {
  if (!stage.parent_key || !isPeopleStage(stage)) return rows;
  const parentStage = deps.plan.stages.find((s) => s.key === stage.parent_key);
  const parentRow = deps.items.acceptedRows(stage.parent_key).find((r) => String(r.id) === parentId) ?? null;
  const company = companyIdentityOf(parentRow, parentStage ? nameKeysOf(parentStage.columns) : []);
  if (company.names.length === 0 && !company.domain) return rows;
  const evidence = peopleEvidenceOf(page);
  const nameKeys = nameKeysOf(stage.columns);
  // where the company is (its own city / address cells): a partial name match is accepted only in the same governorate (companyIdentity.ts)
  const companyPlace = parentRow ? Object.entries(parentRow).filter(([k, v]) => /(^|_)(location|city|place|region|governorate|address)$/i.test(k) && typeof v === "string" && v.trim() !== "").map(([, v]) => String(v).trim()).join(" ") : "";
  return rows.map((row) => (confirmPersonAtCompany(row, { nameKeys, evidence: evidence.any ? evidence : null, company, companyPlace }) === "mismatch" ? { ...row, [NOT_AT_COMPANY_MARK]: true } : row));
}

/** The numeric field of a parent row that counts its children (a video's comments, a place's reviews), when the mapping carries one: spares with more children are tried first. */
/** The answers that say «this source has nothing for this input»: not found, gone, the input was rejected. */
const PARENT_UNKNOWN_HTTP: ReadonlySet<number> = new Set([400, 404, 410, 422]);
/** The answers with which a source refuses a page size that code added (pageFit.ts): the first page is asked again at once without it. */
const PAGE_REFUSED_HTTP: ReadonlySet<number> = new Set([400, 402, 422]);
/** Stages (their run-time recipe) whose added size broke a call that then answered without it: the rest of the stage asks without the size, so one bad size is not paid for at every parent. */
const SIZE_BROKE = new WeakSet<EngineSpec>();
/** DT-20261231: the most a call with a size code added may hold: what the same call holds without it, so one that fails with its charge unknown leaves the repeat the room it has today (never under the sized call's own estimate). */
function sizedCallLimitUsd(endpoint: CatalogEndpoint, params: Record<string, unknown>, size: string): number {
  const catalog = loadTregCatalog();
  const { [size]: _size, ...unsized } = params;
  return Math.max(callMoneyCapUsd(estimateCallUsd(endpoint, unsized, catalog)), estimateCallUsd(endpoint, params, catalog), holdUsdOf(endpoint));
}
/** The bare domains of the social platforms: never an input that stands for a parent. */
const SOCIAL_HOST = /^(?:facebook|fb|instagram|tiktok|youtube|youtu|x|twitter|linkedin|threads)\.(?:com|be|me)$/i;
const WEBSITE_PARAM = /^(website|domain|site|url|homepage|web|company_?(website|domain|site))$/i;
/** The parent's own count of its children (a video's comments, a place's reviews, a comment's replies), when its row carries a number for it (a numeric text counts); null when the row has none (childCount.ts, shared with the plan). */
export const ownChildCount = (row: Row): number | null => childCountOf(row);

/** The next spare parent: a match the parent stage checked and kept beyond its volume, never read for children, from the same named source as the parent it replaces (a named source's share is kept). Most children first when the rows say it, else the source's order. */
/**
 * THE PINNED PARENTS (S1 complete count): the plan's promised count was computed from the counters of the parents it names (`parent_pins`). The parent stage read its listing again at execution, and a post published in between pushes the planned ones down: each pinned
 * parent that the listing still carried (accepted, or kept as a spare) takes the place of an accepted parent that is not pinned, through the same swap the engine already uses. A pinned parent the listing no longer carries leaves the live parent in place: what exists is
 * then delivered, never more than promised.
 */
async function alignPinnedParents(deps: EngineDeps, stage: Stage): Promise<void> {
  const { items } = deps;
  const parentKey = stage.parent_key!;
  const pins = new Set(stage.parent_pins ?? []);
  const accepted = items.acceptedRows(parentKey);
  const have = new Set(accepted.map((r) => String(r.id)));
  const spares = new Map(items.excludedItems(parentKey).filter((i) => i.reason === "target_reached" && i.row).map((i) => [i.id, i] as const));
  const outs = accepted.filter((r) => !pins.has(String(r.id)));
  let changed = false;
  for (const id of pins) {
    if (have.has(id)) continue;
    const spare = spares.get(id);
    const out = outs.shift();
    if (!spare || !out) continue;
    await items.commit([{ t: "swap", stage: parentKey, out: String(out.id), in: id }]);
    changed = true;
  }
  if (changed) await items.mirror(parentKey);
}

function spareParentFor(items: ItemStore, parentKey: string, childKey: string, out: Row): { id: string; row: Row } | null {
  const src = (r: Row): string => String(r[SOURCE_KEY] ?? "");
  // a spare that says it has no child is no replacement (the same rule as for the parent it takes the place of)
  const spares = items.excludedItems(parentKey).filter((i) => i.reason === "target_reached" && i.row && src(i.row) === src(out) && ownChildCount(i.row) !== 0 && !items.streamState(childKey, `p:${i.id}`));
  if (spares.length === 0) return null;
  const count = (r: Row): number => childCountNumber(r);
  const best = spares.map((i, index) => ({ i, index, n: count(i.row!) })).sort((a, b) => b.n - a.n || a.index - b.index)[0].i;
  return { id: best.id, row: { ...best.row!, id: best.row!.id ?? best.id } };
}

const SHARED_COMPANY_BINDING = Symbol("shared company binding");

function scopedCompanyBinding(parent: Row, field: string, domain: boolean, siblings: Iterable<Row>, company: boolean): unknown {
  if (!company) return parent[field];
  const providerValue = (row: Row) => field === "id" ? (row[COMPANY_SOURCE_ID_KEY] ?? row.id) : row[field];
  const raw = providerValue(parent);
  const comparable = (value: unknown) => {
    const normalized = bindingValue(value, domain);
    return domain ? normalized?.toLowerCase() : normalized;
  };
  const value = comparable(raw);
  if (value) {
    for (const sibling of siblings) {
      if (sibling.id !== parent.id && comparable(providerValue(sibling)) === value) return SHARED_COMPANY_BINDING;
    }
  }
  return raw;
}

/** The value a parent's field gives to the child source's input: the text itself, or for a website input the bare domain («https://www.mustcc.com/» → «mustcc.com»). Null when the parent has none. */
function bindingValue(v: unknown, domain: boolean): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = String(v).trim();
  if (t === "") return null;
  return domain ? (t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0] || null) : t;
}

/** The mapped field whose oldest value marks the date boundary a fallback continues from: the period's field, else the stage's own date column (redesigned stages only). */
function boundaryFieldOf(stage: Stage, now: number): string | null {
  return periodOf(stage, now)?.field ?? stage.columns.find((c) => looksLikeDateColumn(c.title_ar, c.key))?.key ?? null;
}

/** The period the customer asked for, as the engine can walk it: the enabled period filter with its date field and a first day. Null when the stage has none (or only an end). */
function periodOf(stage: Stage, now: number): { field: string; sinceMs: number; endExclusiveMs: number | null } | null {
  const f = (stage.filters ?? []).find((x) => x.kind === "period" && isEnabled(x) && x.field);
  if (!f?.field) return null;
  // THE DAYS THE CUSTOMER GAVE ARE CAIRO DAYS (S10): the first moment of the first day and the first moment after the last day, with the zone's own offset for each date (never UTC midnight)
  const sinceMs = f.days !== undefined ? now - f.days * 86_400_000 : f.from ? cairoDayStartMs(f.from) : NaN;
  const endExclusiveMs = f.to ? cairoDayEndExclusiveMs(f.to) : NaN;
  return Number.isFinite(sinceMs) ? { field: f.field, sinceMs, endExclusiveMs: Number.isFinite(endExclusiveMs) ? endExclusiveMs : null } : null;
}
const boundsOf = (period: { sinceMs: number; endExclusiveMs: number | null } | null): PeriodBounds | undefined => (period ? { startMs: period.sinceMs, endExclusiveMs: period.endExclusiveMs } : undefined);

/**
 * THE FIRST-LEVEL STAGE: one read of the source as the plan recorded it; and, when a PERIOD was asked for and the source ends before the target is reached, THE WALK BACK THROUGH DATE WINDOWS: the same source is asked again with the end of the
 * window moved back to the oldest day read (the source's own date inputs from the catalog: dateWindow.ts), until the target is reached, the first day of the period is reached, or the source gives nothing more. Items are de-duplicated by id
 * (the overlapping day is read again and ignored), the review budget and every cap (calls, pages, time) are the ones of every read.
 */
async function runRoot(deps: EngineDeps, stage: Stage, spec: EngineSpec): Promise<{ reason: StopReason; aborted: string | null }> {
  // THE PINNED PARENTS ARE READ, NOT SEARCHED AGAIN (S2 item 6): the plan stored the rows of the parents its promise was computed from; a new search would return a different list (a video published in between) and the promise would be for other parents
  // ROUND 29: the customer may have lowered the number before approving (10 -> 5 -> 3): the plan edit changes `planned_rows` and keeps every pinned row (an edit back up needs them), so the approved posts are the FIRST `planned_rows` of the pinned ones, read with no new search
  const pinnedRun = deps.redesignStages?.has(stage.key) ? pinnedSubsetOf(stage) : null;
  if (pinnedRun) return runPinnedRows(deps, stage, spec, pinnedRun);
  const r = await runRootPrimary(deps, stage, spec);
  return deps.redesignStages?.has(stage.key) ? continueAcrossTools(deps, stage, spec, r) : r;
}

/**
 * ROUND 29 (live msn_133b26567812f65b49a8): WHICH PINNED ROWS A STAGE EXECUTES. Pure: no I/O.
 *  - as many pinned rows as approved: all of them, with the spares that were stored (exactly as before);
 *  - MORE pinned rows than approved (the customer lowered the number): the first `planned_rows` of them, in the order the plan chose them in (the order its sample showed). The pinned rows beyond that are the next-ranked parents: a stage that stored spares
 *    keeps them in front of the stored spares (a parent that gives nothing is replaced by the next-ranked one, as always), a stage that stored none keeps none, so nothing the customer did not approve is delivered or reported as excluded;
 *  - the rows used must be real: each of them has an id and no id repeats, else null (the fresh read, the old safe behaviour);
 *  - FEWER pinned rows than approved (an increase beyond what the plan chose, an older plan), or none: null, the fresh read as before.
 * The rows are the plan's own, with their marks and links untouched; nothing is made up.
 */
export function pinnedSubsetOf(stage: Pick<Stage, "planned_rows" | "pinned_rows" | "spare_rows">): { rows: Array<Record<string, unknown>>; spares: Array<Record<string, unknown>> } | null {
  const pinned = stage.pinned_rows ?? [];
  const planned = Number(stage.planned_rows);
  if (pinned.length === 0 || !Number.isInteger(planned) || planned < 1 || pinned.length < planned) return null;
  const spares = stage.spare_rows ?? [];
  if (pinned.length === planned) return { rows: pinned, spares };
  const rows = pinned.slice(0, planned);
  const ids = rows.map((r) => (r && (typeof r.id === "string" || typeof r.id === "number") ? String(r.id) : ""));
  if (ids.some((id) => id === "") || new Set(ids).size !== ids.length) return null;
  return { rows, spares: spares.length > 0 ? [...pinned.slice(planned), ...spares] : [] };
}

/** The stage's items are the rows the plan measured for the pinned parents (one stream of one page, ended): no call is made. Resumes like any stream (an ended stream is not read again). */
async function runPinnedRows(deps: EngineDeps, stage: Stage, spec: EngineSpec, run: { rows: Array<Record<string, unknown>>; spares: Array<Record<string, unknown>> }): Promise<{ reason: StopReason; aborted: string | null }> {
  const { items } = deps;
  if (!items.streamState(stage.key, "pinned")?.ended) {
    // the spares wait beside the pinned rows: over the stage's volume they are kept as spare parents, never delivered
    const rows = [...run.rows, ...run.spares].map((r) => ({ ...r }));
    await ingestRows(deps, stage, rows, { silent: true, idField: spec.id_field ?? null, raw: true, page: { stream: "pinned", call_id: null, cursor_in: null, cursor_next: null, has_more: false, ended: true, rows_in_page: rows.length } });
    await emitStageProgress(deps, stage, { collecting: true });
  }
  return { reason: items.counts(stage.key).accepted >= stage.planned_rows ? "target_reached" : "source_exhausted", aborted: null };
}

/**
 * MAIN SOURCE FIRST (DT-20270102): before the first web search of a stage, the source already read is read on by its counted positions, one page at a time, while a page costs no more than one credit of that web search
 * and still adds an accepted row. The two money rules of the last round apply to every page. The last round stays as it was and takes whatever is left.
 */
async function readCountedAhead(deps: EngineDeps, stage: Stage, webUsd: number): Promise<string | null> {
  const { items } = deps;
  for (const [key, w] of countedOf(deps, stage)) {
    const stream = key.slice(stage.key.length + 1);
    for (;;) {
      const before = items.counts(stage.key).accepted;
      if (before >= stage.planned_rows || items.counts(stage.key).pages >= AHEAD_STAGE_PAGES) return null;
      const pages = items.streamState(stage.key, stream)?.pages ?? 0;
      const r = await w.readPage(webUsd);
      if (r.aborted) return r.aborted;
      // a page that was asked and did not arrive is not asked a second time in the last round
      if (r.reason === "failed" && (items.streamState(stage.key, stream)?.pages ?? 0) === pages) deps.countedStreams?.delete(key);
      await drainPending(deps, stage);
      if (items.counts(stage.key).accepted <= before) break;
    }
  }
  return null;
}

/** No page is read ahead once the stage has read this many pages: a source that gives one row a page leaves the time and the money to the web searches. */
const AHEAD_STAGE_PAGES = 25;

/** The listed price of one credit of a direct web source; 0 when none is known (then nothing is read ahead of it). */
const webCreditUsd = (endpointId: string): number => (PROVIDER_FACTS as Record<string, { usdPerCredit?: number | null } | undefined>)[providerOf(endpointId)]?.usdPerCredit ?? 0;

/** Why a read of one tool may be continued on the next one: it failed twice, it ran dry before the count, or it only repeated itself. */
const CONTINUE_ON: ReadonlySet<StopReason> = new Set<StopReason>(["failed", "source_exhausted", "no_new_items"]);
/** The first day a read goes back to when the customer gave no period. */
const EARLIEST_DAY = "2000-01-01";

const capFamilyOf = (endpointId: string): string => (isDirectWebSource(endpointId) ? providerOf(endpointId) : "treg");
/**
 * FETCH TO THE COUNT ACROSS TOOLS (S1 item 1.9, owner decisions D7 and D15). When the tool of the recipe could not give the approved count, the next tool of `spec.alternatives` continues: by the remaining count (the stage's own accepted count), by the date boundary
 * (a tool with date inputs is asked for the days up to the oldest day read so far) and by the stored ids (the item store drops an id it already holds). A cursor never crosses providers; near-duplicates the id check cannot catch are kept. Everything stays inside the
 * budget: when the reserve refuses before the count is reached the stage ends with `need_new_plan` and says so, never with a silently lower count.
 */
async function continueAcrossTools(deps: EngineDeps, stage: Stage, spec: EngineSpec, first: { reason: StopReason; aborted: string | null; toolRefused?: true }): Promise<{ reason: StopReason; aborted: string | null }> {
  const { items } = deps;
  const now = (deps.now ?? Date.now)();
  const period = periodOf(stage, now);
  let r = first;
  // a job with more than one stage, named sources and a funded schedule keep their order
  let ahead = deps.fundedCallLimit !== undefined || (spec.sources?.length ?? 0) > 0 || deps.plan.stages.length > 1;
  const capped = new Set<string>(); if (first.reason === "daily_cap") capped.add(capFamilyOf(spec.endpoint_id));
  for (let i = 0; i < (spec.alternatives ?? []).length; i += 1) {
    if (r.aborted) return r;
    if (items.counts(stage.key).accepted >= stage.planned_rows) return { reason: "target_reached", aborted: null };
    if (!CONTINUE_ON.has(r.reason) && !r.toolRefused && r.reason !== "daily_cap") break;
    const alt = spec.alternatives![i];
    if (getValidatedAdditions().byId.has(alt.endpoint_id)) continue;
    const family = capFamilyOf(alt.endpoint_id); if (capped.has(family)) continue;
    if (!ahead && isDirectWebSource(alt.endpoint_id)) {
      ahead = true;
      const stopped = await readCountedAhead(deps, stage, webCreditUsd(alt.endpoint_id));
      if (stopped) return { reason: "failed", aborted: stopped };
      if (items.counts(stage.key).accepted >= stage.planned_rows) return { reason: "target_reached", aborted: null };
    }
    const oldest = items.streamKeys(stage.key).map((k) => items.streamState(stage.key, k)?.oldest ?? null).filter((x): x is number => x !== null);
    const params = alt.window && oldest.length > 0 ? windowParams(alt.window, alt.params, period ? dayOf(period.sinceMs) : EARLIEST_DAY, dayOf(Math.min(...oldest)), boundsOf(period)) : withCairoPeriod(stage, alt.window, alt.params);
    const { alternatives: _a, sources: _s, id_field: _i, window: _w, grown_page: _g, ...rest } = spec;
    const altSpec: EngineSpec = { ...rest, endpoint_id: alt.endpoint_id, params, cursor_param: alt.cursor_param, map_code: alt.map_code, map_file_id: alt.map_file_id, ...(alt.id_field !== undefined ? { id_field: alt.id_field } : {}), ...(alt.window ? { window: alt.window } : {}) };
    const next = await runStream(deps, stage, altSpec, `alt:${i}`, params, null, Number.POSITIVE_INFINITY, boundaryFieldOf(stage, now));
    // a refused alternative is skipped; what the last callable tool ended with stays
    if (next.toolRefused) continue;
    r = next;
    if (r.reason === "daily_cap") capped.add(family);
  }
  if (r.aborted) return r;
  if (items.counts(stage.key).accepted >= stage.planned_rows) return { reason: "target_reached", aborted: null };
  return r.reason === "budget" ? { reason: "need_new_plan", aborted: null } : r;
}

async function runRootPrimary(deps: EngineDeps, stage: Stage, spec: EngineSpec): Promise<{ reason: StopReason; aborted: string | null }> {
  const { items } = deps;
  if (spec.sources && spec.sources.length > 0) return runSources(deps, stage, spec, spec.sources);
  const now = (deps.now ?? Date.now)();
  const period = spec.window ? periodOf(stage, now) : null;
  // the first read carries the customer's Cairo days (live finding B: the model's own day-only operators were read as UTC days)
  const firstParams = withCairoPeriod(stage, spec.window, spec.params);
  let r = await runStream(deps, stage, spec, "root", firstParams, null, Number.POSITIVE_INFINITY, period?.field ?? (deps.redesignStages?.has(stage.key) ? boundaryFieldOf(stage, now) : null));
  if (!spec.window || !period) return r;
  const sinceDay = dayOf(period.sinceMs);
  let lastEnd = firstWindowEndDay(spec.window, firstParams, now);
  // windows read before a restart are continued in the order they were started
  for (const key of items.streamKeys(stage.key).filter((k) => k.startsWith("w:"))) {
    if (r.aborted || r.reason === "target_reached") return r;
    lastEnd = key.slice(2);
    r = await runStream(deps, stage, spec, key, windowParams(spec.window, spec.params, sinceDay, lastEnd, boundsOf(period)), null, Number.POSITIVE_INFINITY, period.field);
  }
  for (let n = 0; n < ENGINE_MAX_WINDOWS; n += 1) {
    if (r.aborted) return r;
    if (items.counts(stage.key).accepted >= stage.planned_rows) return { reason: "target_reached", aborted: null };
    // only a source that has nothing more to give is walked back; a budget, a refusal, the time or a failure ends the stage as it always did
    if (r.reason !== "source_exhausted" && r.reason !== "no_new_items") return r;
    const oldest = items.streamKeys(stage.key).map((k) => items.streamState(stage.key, k)?.oldest ?? null).filter((x): x is number => x !== null);
    const end = nextWindowEndDay({ oldestMs: oldest.length > 0 ? Math.min(...oldest) : null, lastEndDay: lastEnd, sinceDay });
    if (!end) return r;
    lastEnd = end;
    r = await runStream(deps, stage, spec, `w:${end}`, windowParams(spec.window, spec.params, sinceDay, end, boundsOf(period)), null, Number.POSITIVE_INFINITY, period.field);
    // a window that reaches back to the first day of the period and gives NOTHING says the source has nothing older: the walk ends (never a call for every remaining day)
    if ((items.streamState(stage.key, `w:${end}`)?.rows ?? 0) === 0) return { reason: "source_exhausted", aborted: r.aborted };
  }
  return r;
}

/** What a stage with several NAMED SOURCES reads from each: the named source's fields, every named value and the share of each. */
interface SourceShare { fields: string[]; values: string[]; perValue: number }

/**
 * A STAGE WHOSE CUSTOMER NAMED SEVERAL SOURCES («٥ فيديوهات من كل قناة» for three channels): each named source is read in turn with the inputs that gave it in the measuring calls, each up to its own share of the stage's volume; an item beyond a source's share is kept,
 * never delivered, so one prolific channel never takes the places of the others. A source that gives nothing, or fails, does not stop the next one; a stop that ends the whole stage (the budget, the daily limit, the time, a refusal) does.
 */
async function runSources(deps: EngineDeps, stage: Stage, spec: EngineSpec, sources: NonNullable<EngineSpec["sources"]>): Promise<{ reason: StopReason; aborted: string | null }> {
  const { items } = deps;
  const account = (stage.filters ?? []).find((f) => f.kind === "account" && isEnabled(f) && (f.values ?? []).length > 0);
  const values = account?.values ?? sources.flatMap((s) => s.names);
  const fields = [account?.field, ...(account?.fields ?? [])].filter((k): k is string => typeof k === "string");
  const share: SourceShare = { fields, values, perValue: Math.max(1, Math.ceil(stage.planned_rows / Math.max(1, values.length))) };
  const period = periodOf(stage, (deps.now ?? Date.now)());
  let last: StopReason = "source_exhausted";
  let anyFailed = false;
  for (let i = 0; i < sources.length; i += 1) {
    if (items.counts(stage.key).accepted >= stage.planned_rows) return { reason: "target_reached", aborted: null };
    const r = await runStream(deps, stage, spec, `s:${i}`, { ...sources[i].params }, null, Number.POSITIVE_INFINITY, period?.field ?? null, { ...share, names: sources[i].names, listing: spec.source_listing === true });
    if (r.aborted) return r;
    if (r.reason === "budget" || r.reason === "daily_cap" || r.reason === "refused" || r.reason === "time_limit" || r.reason === "review_limit" || r.reason === "page_limit" || r.reason === "topic_dry") return r;
    if (r.reason === "failed") { anyFailed = true; continue; }
    last = r.reason;
  }
  return { reason: items.counts(stage.key).accepted >= stage.planned_rows ? "target_reached" : anyFailed ? "failed" : last === "target_reached" ? "source_exhausted" : last, aborted: null };
}

/** The items of a stage that belong to the given named sources. */
const acceptedOfSources = (items: ItemStore, stageKey: string, names: ReadonlyArray<string>): number => items.acceptedRows(stageKey).filter((r) => typeof r[SOURCE_KEY] === "string" && names.includes(String(r[SOURCE_KEY]))).length;

/** The oldest moment among mapped rows, read from the period's date field (null when none has one). */
function oldestMomentOf(rows: ReadonlyArray<Record<string, unknown>>, field: string): number | null {
  let oldest: number | null = null;
  for (const r of rows) { const t = parseMoment(r[field])?.getTime(); if (t !== undefined && (oldest === null || t < oldest)) oldest = t; }
  return oldest;
}

/** A recipe built on a tool's declared record (`record_path`): a page the gateway's reader found no record on gives no row. A recipe approved before the tool had one reads another list, so it is not this. */
function readsOneRecord(spec: EngineSpec): boolean {
  const path = loadTregCatalog().byId.get(spec.endpoint_id)?.record_path;
  return typeof path === "string" && spec.map_code.includes(`\nconst LIST = ${JSON.stringify(path === "root" ? [] : path.split("."))};\n`);
}

/** Accepted rows this stream has stored (its rows' ids are in `seen`). */
function acceptedInStream(deps: EngineDeps, stage: Stage, seen: ReadonlySet<string>): number {
  return billableAccepted(deps, stage).filter((r) => seen.has(String(r.id))).length;
}
/** Accepted rows that settlement can charge (NP-14), the only ones that can pay for a counted page: not a company stored as a possible copy or branch, nor the people under it, and on a decision-maker step only the people the file marks «نعم». */
function billableAccepted({ items, plan }: EngineDeps, stage: Stage): Row[] {
  const unsure = (r: Row): boolean => r[COMPANY_UNCERTAIN_KEY] === "yes";
  const parent = plan.stages.find((s) => s.key === stage.parent_key && s.deliver);
  const free = new Set(parent ? items.acceptedRows(parent.key).filter(unsure).map((r) => String(r.id)) : []);
  return items.acceptedRows(stage.key).filter((r) => !unsure(r) && !free.has(String(r.parent_id)) && (stage.role_preference?.role !== "manager" || tierOfRow(r) === 0));
}

/** One stream of pages (a whole source, or one parent's children): resumes from the log, stops on a recorded reason. */
async function runStream(deps: EngineDeps, stage: Stage, spec: EngineSpec, streamKey: string, params: Record<string, unknown>, parentId: string | null, perParentCap: number, periodField: string | null = null, source: (SourceShare & { names: string[]; listing?: boolean }) | null = null, counterStop: number | null = null, opts: { singlePage?: boolean; targetRows?: number; counted?: true; maxUsd?: number } = {}): Promise<{ reason: StopReason; aborted: string | null; definitiveEmpty?: boolean; toolRefused?: true; moneyStopped?: true }> {
  const { items, store, gateway } = deps;
  const addition = getValidatedAdditions().byId.get(spec.endpoint_id)?.contract;
  const fundedCall = addition?.role === "delivery" && parentId === null && streamKey === "root"
    ? deps.fundedDispatch?.get(stage.key) : undefined;
  if (addition && !fundedCall) return { reason: "failed", aborted: null };
  const fundedIdentity = fundedCall ? (addition?.result as FundedResultDescriptor | undefined)?.identityKey : undefined;
  if (fundedCall && !fundedIdentity) return { reason: "failed", aborted: null };

  const now = deps.now ?? Date.now;
  // a stage read in DEPTH (up to N pages for each parent) may read parents x N pages
  const depthPages = parentId !== null ? depthPagesOf(stage, spec) : 1;
  // a stage with its own page limit (a catalog_only card within its dollar cap, plan.ts `max_pages`) is never read past it
  const maxPages = Math.min(stage.max_pages ?? Number.POSITIVE_INFINITY, Math.max(deps.maxPagesPerStage ?? enginePageCapFor(stage.planned_rows), depthPages > 1 && stage.parent_key ? items.acceptedRows(stage.parent_key).length * depthPages : 0));
  let stallStreak = 0;
  let dryStreak = 0;
  let failures = 0;
  let resumes = 0;
  let sizeRefused = false;
  let sizeDropped = false;
  if (spec.grown_page && SIZE_BROKE.has(spec)) {
    const { [spec.grown_page.param]: _size, ...unsized } = params;
    params = unsized;
  }
  let pageCount = 0;
  let sawDefinitiveEmpty200 = false;
  const pageEndpoint = loadTregCatalog().byId.get(spec.endpoint_id);
  const pageIsIndex = !pageEndpoint || !isOrdinaryPagingInput(pageEndpoint,"page");
  for (;;) {
    const counts = items.counts(stage.key);
    const targetRows = opts.targetRows ?? stage.planned_rows;
    // (the last parent of a stage read in depth may fill the stage's total with its first page: its later pages are still read for a better title, and swap the page-1 people out; the per-parent check below ends it)
    if (counts.accepted >= targetRows && !(parentId !== null && depthPages > 1)) return { reason: "target_reached", aborted: null };
    const state = items.streamState(stage.key, streamKey);
    if (state?.ended && !(opts.counted && state.counted !== undefined)) {
      if (state.counted !== undefined && !opts.counted) {
        const on = (more: { singlePage?: boolean; maxUsd?: number }) => runStream(deps, stage, spec, streamKey, params, parentId, perParentCap, periodField, source, counterStop, { ...opts, counted: true, ...more });
        deps.countedStreams?.set(`${stage.key}|${streamKey}`, { stageKey: stage.key, read: () => on({}), readPage: (maxUsd) => on({ singlePage: true, maxUsd }) });
      }
      // an empty first answer stays empty after a restart: one page, no row, ended (so its parent is not asked a second time)
      return { reason: "source_exhausted", aborted: null, ...(sawDefinitiveEmpty200 || (state.pages === 1 && state.rows === 0) ? { definitiveEmpty: true } : {}) };
    }
    if (state && state.barren >= BARREN_PAGES) return { reason: "no_new_items", aborted: null };
    if (parentId !== null && items.acceptedRows(stage.key).filter((r) => String(r.parent_id) === parentId).length >= perParentCap) {
      // DEPTH (people of a company): the page that filled the count may hold lower titles while a decision maker is on the next page; reading goes on until enough decision makers were SEEN for this company, the pages of the depth were read, or the source ended
      const depth = depthPagesOf(stage, spec);
      if (depth <= 1 || (state?.pages ?? 0) >= depth || decisionMakersSeen(items, stage, parentId) >= perParentCap) return { reason: "target_reached", aborted: null };
    }
    // a named source whose share is full is not read further
    if (source && acceptedOfSources(items, stage.key, source.names) >= source.perValue * source.names.length) return { reason: "target_reached", aborted: null };
    if (counts.pages >= maxPages) return { reason: "page_limit", aborted: null };
    if (now() >= deps.deadlineMs) return { reason: "time_limit", aborted: null };
    const outside = deps.shouldStop?.() ?? null;
    if (outside) return { reason: "failed", aborted: outside };

    // a source paged by a PAGE NUMBER (a numeric `page` input the measuring call gave) is read page by page: the next number, until a page comes back empty (or repeats itself, which the barren-page rule ends)
    const pageMode = spec.cursor_param === "page" && pageIsIndex && Number.isFinite(Number(params.page));
    const cursor = (opts.counted ? state?.counted : state?.cursor) ?? null;
    const paging = spec.catalog_paging === true ? missionPageOf(spec.endpoint_id) : undefined;
    const isCatalogPaging = paging !== undefined;
    if (cursor !== null && state?.visitedPositions?.has(cursor)) {
      return { reason: "source_exhausted", aborted: null };
    }
    // a counted position goes out in the type the input has, in this run and after a restart alike
    const asNumber = opts.counted === true && /^(integer|number)$/.test(String(pageEndpoint?.inputs.find((i) => i.name === spec.cursor_param)?.type));
    const nextInput = cursor && (asNumber ? Number(cursor) : fundedCall ? Number(cursor) : paging ? pageInputValue(cursor, paging) : pageMode ? Number(cursor) : cursor);
    if (cursor !== null && nextInput === null) return { reason: "source_exhausted", aborted: null };
    const callParams = cursor && spec.cursor_param ? { ...params, [spec.cursor_param]: nextInput } : params;
    if (opts.counted) {
      if (!pageEndpoint || !deps.spentUsd) return { reason: "source_exhausted", aborted: null };
      const nextUsd = estimateCallUsd(pageEndpoint, callParams, loadTregCatalog());
      if (opts.maxUsd !== undefined && nextUsd > opts.maxUsd) return { reason: "source_exhausted", aborted: null };
      const streamRows = acceptedInStream(deps, stage, state?.seen ?? new Set());
      const streamPays = computedPagePays({ spentUsd: (state?.pages ?? 0) * nextUsd, nextUsd, acceptedRows: streamRows, unitPricePoints: stageUnitPoints(deps.plan, stage.key), reservedPoints: deps.plan.price.reservePoints, maxChargePoints: deps.plan.price.maxChargePoints });
      if (!streamPays || !jobStillPays(deps.plan, (key) => billableAccepted(deps, deps.plan.stages.find((s) => s.key === key)!).length, deps.spentUsd(), nextUsd)) return { reason: "source_exhausted", aborted: null, ...(streamRows > 0 ? { moneyStopped: true as const } : {}) };
    }
    if (deps.fundedCallLimit !== undefined) {
      if (items.stage(stage.key).fundedCalls >= deps.fundedCallLimit) return { reason: "page_limit", aborted: null };
      await items.commit([{ t: "funded_call", stage: stage.key }]);
    }
    const sized = spec.grown_page?.endpoint_id === spec.endpoint_id && callParams[spec.grown_page.param] !== undefined ? spec.grown_page.param : null;
    const limit = sized !== null && pageEndpoint ? { spend_limit_usd: sizedCallLimitUsd(pageEndpoint, callParams, sized) } : {};
    const result = fundedCall ? await fundedCall({ endpoint_id: spec.endpoint_id, params: callParams }) : deps.sources ? await deps.sources.call({ stageKey: stage.key, endpoint_id: spec.endpoint_id, params: callParams, ...limit }) : await gateway.tregCall({ endpoint_id: spec.endpoint_id, params: callParams, ...limit });
    if (!result.ok) {
      // the TOOL itself is refused (held or no longer sold), not the budget: another tool of the recipe may still read
      if ("refused" in result) return { reason: refusalStop(result.refused), aborted: null, ...(result.refused === "blocked" || result.refused === "not_sellable" ? { toolRefused: true as const } : {}) };
      // O-GH-LIST F1.2: a paid job that did not deliver is final (a repeat would be refused before send); a timed-out job that can be resumed is read again by the same call, never counted as a failure
      if ("final" in result && result.final === true) return { reason: "failed", aborted: null };
      if ("resumable" in result && result.resumable === true && resumes < JOB_MAX_RESUMES) { resumes += 1; continue; }
      // DT-20261231: a first page that fails with a size code added is not asked with that size again. A refusal (400, 402, 422) is asked again at once; any other failure uses the one repeat there already is. A job that can be resumed keeps its own call.
      if (cursor === null && spec.grown_page?.endpoint_id === spec.endpoint_id && params[spec.grown_page.param] !== undefined && !("resumable" in result && result.resumable === true)) {
        const { [spec.grown_page.param]: _size, ...unsized } = params;
        params = unsized;
        sizeDropped = true;
        if ("http_status" in result && PAGE_REFUSED_HTTP.has(Number(result.http_status))) { sizeRefused = true; continue; }
      }
      // A PARENT THE SOURCE DOES NOT KNOW (live: aviato.companies.employees answered 404 «Not Found» for 14 of 23 companies, each asked twice by the same input, and three such companies in a row ended the stage with 20 companies never asked): a client error
      // of a lookup for ONE parent is the source's answer for that parent («no such company»), not a failure of the source. It is not asked again with the same input, and it is not counted against the stage; the parent's next input is tried.
      if (parentId !== null && "http_status" in result && PARENT_UNKNOWN_HTTP.has(Number(result.http_status))) return { reason: "source_exhausted", aborted: null };
      // a page that failed is asked once more; a second failure ends the stream with that reason (what was saved stays saved)
      failures += 1;
      if (failures >= (fundedCall || isCatalogPaging || opts.counted ? 1 : 2)) return { reason: "failed", aborted: null };
      continue;
    }
    failures = 0;
    pageCount += 1;
    if (sizeDropped) SIZE_BROKE.add(spec);
    const raw = await store.getFile(deps.missionId, RAW_PATH(result.call_id));
    let page: unknown = null;
    try { page = raw === null ? null : JSON.parse(raw); } catch { page = null; }
    if (page === null) return { reason: "failed", aborted: null };
    const reading = paging && !fundedCall ? readShape(page, { missionPage: paging }) : null;
    const rowsInPage = reading ? reading.rows.length : result.rows_in_page;
    const hasMore = reading ? reading.hasMore : result.has_more;
    const projected = fundedIdentity && isObject(page) && Array.isArray(page.rows) ? page.rows : null;
    if (fundedIdentity && !projected) return { reason: "failed", aborted: null };
    const mapped = projected
      ? { ok: true as const, resultJson: JSON.stringify(projected.map((row: unknown) => {
          if (!isObject(row)) return null;
          const domain = canonicalFundedDomain(row[fundedIdentity!]);
          if (!domain) return null;
          const copy = { ...row };
          for (const key of [...ROW_KEY_FIELDS, ...COMPANY_BRANCH_FIELDS, "parent_id"]) {
            if (key !== fundedIdentity) delete copy[key];
          }
          return { ...copy, id: domain, [COMPANY_SOURCE_ID_KEY]: domain };
        }).filter(Boolean)) }
      : (reading || readsOneRecord(spec)) && rowsInPage === 0
      ? { ok: true as const, resultJson: "[]" }
      : await deps.sandbox(spec.map_code, { [spec.map_file_id]: page });
    // the mapping is OURS: a mapping that fails on a page the source gave is our failure (an internal one while nothing has been stored yet), never «the source failed»
    const mapFailed = (): { reason: StopReason; aborted: null } => ({ reason: items.counts(stage.key).new === 0 ? "internal_error" : "failed", aborted: null });
    if (!mapped.ok || mapped.resultJson === null) { deps.log?.(`engine_map_failed ${deps.missionId} ${mapped.ok ? "no result" : mapped.error.slice(0, 80)}`); return mapFailed(); }
    let rows: unknown;
    try { rows = JSON.parse(mapped.resultJson); } catch { rows = null; }
    if (!Array.isArray(rows)) return mapFailed();
    // THE ROLE THE CUSTOMER NAMED among the people of a parent: the people whose job title names it come first (roles.ts), so the parent's share is taken from the top; the page's order is kept inside each group, and a page with no title field is untouched
    // THE PEOPLE OF A COMPANY MUST WORK THERE NOW: the source's own experiences for each person are read from the raw page; a person none of whose current jobs names the parent company is marked, and ingest keeps them out (not delivered, not counted, not charged)
    const confirmed = parentId !== null ? markPeopleNotAtCompany(deps, stage, parentId, page, rows.filter(isObject)) : rows.filter(isObject);
    // THE PERSON'S PROFESSIONAL PAGE FROM THE SOURCE'S OWN ANSWER (DT-20261118-05 item 4a): a mapped person without one gets the page the raw answer gives for the same name, kept on the row for the finders, never a column
    const profiled = parentId !== null && isPeopleStage(stage) ? withSourceProfiles(page, confirmed, nameKeysOf(stage.columns)) : confirmed;
    const ranked = parentId !== null && stage.role_preference ? rankPeopleByRole(profiled, stage.role_preference.role).rows : profiled;
    const incoming: Row[] = ranked.map((r) => (parentId !== null ? { ...r, parent_id: parentId } : r));
    let nextCursor = reading ? reading.nextCursor : pageMode
      ? (rowsInPage > 0 ? String((cursor !== null ? Number(cursor) : Number(params.page)) + 1) : null)
      : result.next_cursor ?? null;
    if (fundedCall && (nextCursor === null || !/^\d+$/.test(nextCursor)
      || !Number.isSafeInteger(Number(nextCursor)) || Number(nextCursor) <= Number(cursor ?? 0))) nextCursor = null;
    // THE COUNT GUARANTEE (S1 item 1.3, redesigned stages): an EMPTY page that still carries a next-page value is a barren page (two in a row end the read, BARREN_PAGES), not the end of the source; the source's own «no more» (no next value, or has_more false) still ends it
    const guaranteeCount = deps.redesignStages?.has(stage.key) === true || isCatalogPaging;
    let ended = pageMode && !reading ? rowsInPage === 0 : !nextCursor || (rowsInPage === 0 && (Boolean(fundedCall) || !guaranteeCount)) || hasMore === false || !spec.cursor_param;
    if (nextCursor) {
      if (nextCursor === cursor || state?.visitedPositions?.has(nextCursor)) {
        ended = true;
      }
      // a first answer that only repeats the position just sent (most often offset 0) is not a next page: the same page would be bought twice
      if (cursor === null && spec.cursor_param) {
        const sent = params[spec.cursor_param] ?? pageEndpoint?.inputs.find((i) => i.name === spec.cursor_param)?.default ?? 0;
        if (nextCursor === String(sent) || Number(nextCursor) === Number(sent)) ended = true;
      }
    }
    // THE ENGINE COUNTS THE NEXT POSITION when the answer named none. The stream still ends here, as it always did; the position waits for the last round (readCountedPages)
    const countable = !fundedCall && !reading && !pageMode && pageEndpoint !== undefined && spec.cursor_param !== null && stage.deliver !== false && isComputedPosition(pageEndpoint, spec.cursor_param);
    const pageKeys = countable ? incoming.map((row) => deriveItemId(row, spec.id_field ?? null, parentId)) : [];
    let countedNext: string | null = null;
    if (countable && pageEndpoint && spec.cursor_param && !(pageKeys.length > 0 && pageKeys.every((key) => state?.seen.has(key) === true))) {
      const step = computedNext({ endpoint: pageEndpoint, cursorParam: spec.cursor_param, params: callParams, cursor, rowsBeforeFilter: rowsInPage, answerNext: nextCursor, hasMore, sizeDropped: sizeDropped || sizeRefused });
      if (ended && step.next !== null) countedNext = String(step.next);
      else if (opts.counted && !ended) countedNext = nextCursor;
    }
    if (opts.counted) { ended = true; nextCursor = null; }
    // page numbers count in the size they were asked with: after a refused size a restart would ask page 2 with it and skip rows, so this page is the last one
    if (sizeRefused && pageMode) ended = true;
    if (pageCount === 1 && result.http_status === 200 && rowsInPage === 0 && ended) {
      sawDefinitiveEmpty200 = true;
    } else if (rowsInPage > 0) {
      sawDefinitiveEmpty200 = false;
    }
    const before = items.counts(stage.key).accepted;
    const deliveredBefore = items.counts(stage.key).excludedByReason.already_delivered ?? 0;
    const newBefore = items.counts(stage.key).new;
    // a parent's share (per_parent_rows) is a cap on what this page may add for it
    const have = parentId !== null ? items.acceptedRows(stage.key).filter((r) => String(r.parent_id) === parentId).length : 0;
    const oldestMs = periodField !== null ? oldestMomentOf(incoming, periodField) : null;
    await ingestRows(deps, stage, incoming, { silent: true, idField: fundedIdentity ?? spec.id_field ?? null, ...(opts.targetRows !== undefined ? { targetRows: opts.targetRows } : {}), ...(deps.redesignStages?.has(stage.key) ? { raw: true } : {}), ...(parentId !== null && Number.isFinite(perParentCap) ? { acceptCap: Math.max(0, perParentCap - have) } : {}), ...(source ? { sourceQuota: { fields: source.fields, values: source.values, perValue: source.perValue, ...(source.listing && source.names.length === 1 ? { defaultSource: source.names[0] } : {}) } } : {}), page: { stream: streamKey, call_id: result.call_id, cursor_in: cursor, cursor_next: nextCursor, has_more: hasMore, ended, rows_in_page: rowsInPage, ...(pageKeys.length > 0 ? { keys: pageKeys } : {}), ...(countedNext !== null ? { counted_next: countedNext } : {}), ...(oldestMs !== null ? { oldest_ms: oldestMs } : {}) }, ...(deps.provenance ? { provenance: { src: spec.endpoint_id, call: result.call_id } } : {}) });
    // EVERY REPLY, WITHOUT A PAID PAGE FOR NOTHING (live finding C): the replies of a comment read to the end have the comment's own counter as their signal (a real page keeps a next-page value after its last row). When the replies read have reached the counter, the page was
    // not a full one (fewer rows than a call usually gives) and the counter was not exceeded, the comment is done; a counter that was understated shows itself (more rows than it said, or a full page), and the read goes on to the source's end
    if (counterStop !== null && parentId !== null && counterStop > 0) {
      const haveNow = items.acceptedRows(stage.key).filter((r) => String(r.parent_id) === parentId).length;
      if (haveNow === counterStop && rowsInPage < AGENT_REPLIES_ROWS_PER_CALL_ASSUMED) return { reason: "source_exhausted", aborted: null };
    }
    // a decision maker read on this page takes the place of a lower title accepted from an earlier page of the same company
    if (parentId !== null && depthPages > 1) await upgradeDecisionMakers(deps, stage, parentId);
    await emitStageProgress(deps, stage, { collecting: true });
    // the review had nothing left to give while items still wait: pages that add nothing are not bought for ever
    const after = items.counts(stage.key);
    if (after.accepted === before && after.pending > 0 && deps.reviewer && (await deps.reviewer.state()).stop) stallStreak += 1; else stallStreak = 0;
    if (stallStreak >= REVIEW_STALL_PAGES) return { reason: "review_limit", aborted: null };
    // (a page of items delivered to the customer before, excluded at their request, is neither dry nor a yield: a continuation reads past what the earlier missions read)
    // P0 (15 Nov 2026): A RESEARCH TOPIC'S READ ENDS when page after page adds nothing the review accepts (a broad query whose rows are about something else): the reading is bounded by its yield, never bought to the budget for rows no one is charged for
    // a page counts as dry when it added nothing accepted or waiting AND it held new rows that were not delivered before (a page made only of earlier deliveries is neither dry nor a yield)
    if (stage.relevance?.judge === "model" && parentId === null) {
      const freshNew = (after.new - newBefore) - ((after.excludedByReason.already_delivered ?? 0) - deliveredBefore);
      if (after.accepted > before || after.pending > 0) dryStreak = 0; else if (freshNew > 0) dryStreak += 1;
    }
    if (dryStreak >= JUDGED_DRY_PAGES) return { reason: "topic_dry", aborted: null };
    if (opts.singlePage) return { reason: ended ? "source_exhausted" : "target_reached", aborted: null, ...(ended && sawDefinitiveEmpty200 ? { definitiveEmpty: true } : {}) };
  }
}
