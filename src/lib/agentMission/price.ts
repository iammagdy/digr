import { unitPricePointsFromCost, UNIT_SCALE, type PricingBasis } from "../recordPricing";
import { DEFAULT_MISSION_PRICING_SETTINGS, FREE_SOURCE_UNIT_POINTS, priceByRule, settlementChargeFor, type MissionPricingSettings } from "../missionPricing";
import { effectiveJobPointsCap } from "../jobPointsCap";
import { holdValueUsd } from "../server/callBudget";
import { CATALOG_PRICE_REV } from "../treg/priceRev";
import {
  AGENT_COLLECT_MAX_PAGES, AGENT_EXECUTION_BUDGET_FLOOR_USD, AGENT_EXECUTION_BUDGET_SHARE, AGENT_JOB_POINTS_CAP, AGENT_MODEL_EXECUTION_PER_STAGE_ESTIMATE_USD, AGENT_MODEL_PLANNING_ESTIMATE_USD, AGENT_MODEL_PLANNING_PER_EXTRA_STAGE_ESTIMATE_USD, AGENT_PRICING_BASIS, AGENT_RESERVE_MARGIN,
  AGENT_REVIEW_ROW_ESTIMATE_USD, AGENT_REVIEW_BUDGET_SHARE, AGENT_REVIEW_CEILING_SHARE,
} from "./constants";

/**
 * THE PRICE OF A MISSION, BY CODE. The model proposes a plan and cites the calls it measured with; it never states a number. Everything below is arithmetic on what the gateway recorded (the actual charge
 * of each call), on the share of the sampled rows that MATCH the request (relevance.ts, computed by code on the sample), and on the one pricing rule of the site (missionPricing.ts):
 *
 *   cost per delivered row (USD) = ( provider cost of the rows to collect + estimated model cost, review included ) / delivered matching rows
 *   unit price (points)          = cost per delivered row x markup x 55 / 0.10                   (markup 10 by default; an admin setting)
 *   charge                       = ceil(delivered x unit) when anything is delivered, else nothing; reserve = ceil(volume x unit x 1.15); cap 25,000 (no minimum on new plans, D-0404; a stored plan keeps its own)
 *   a PROVIDER-FREE mission (no stage, paid replies included, costs the provider anything) is sold at the sealed `freeSourceUnitPoints` per delivered row instead of a unit computed from the model estimate
 *
 * Integer arithmetic on millionths of a point, so no floating-point drift can make a charge pass a reserve.
 */

export interface MeasuredCall {
  /** What the call really cost (USD): the charge recorded in provider_costs. */
  costUsd: number;
  /** Rows the call returned, counted by code from the saved page. */
  rows: number;
}

/** Cost per row of one stage from the calls that measured it: total actual cost over total rows returned. Null when nothing measurable (no rows). */
export function measuredCostPerRowUsd(calls: ReadonlyArray<MeasuredCall>): number | null {
  const rows = calls.reduce((n, c) => n + Math.max(0, Math.floor(c.rows)), 0);
  if (rows <= 0) return null;
  const cost = calls.reduce((n, c) => n + Math.max(0, Number(c.costUsd) || 0), 0);
  return cost / rows;
}

export interface StagePriceInput {
  /** Rows this stage will DELIVER (matching rows; already limited by its parent: see limitStageRows). */
  rows: number;
  /** Measured cost per RAW row of this stage, USD. */
  costPerRowUsd: number;
  deliver: boolean;
  /** Share of the sampled rows that match the request (0 to 1, from the code's own check of the sample); 1 when the stage has no relevance check. The rows to collect are rows / yield. */
  yield?: number;
  /** Share of the sampled rows the model will have to review (uncertain rows), 0 when none. */
  reviewShare?: number;
  /** A stage that CODE adds (the replies of the comments, replies.ts): the model plans and executes nothing for it, so it adds no planning and no execution estimate. Its provider cost and its rows count as any stage's. */
  codeOnly?: boolean;
  /** Sealed by the planner from the reviewed tariff and checked execution recipes. */
  listedRate?: ListedMissionRate;
  stageKey?: string;
  parentKey?: string | null;
  maxPages?: number;
  executionFunding?: readonly ExecutionFundingRoute[];
  /**
   * D-0430 / R-P0-4 (DT-20261203-no-minimum FIX 1): the stage's recipe can run ANOTHER tool (a fallback or alternate of `engine.alternatives`) whose zero cost the plan does not prove (`free_option_ids`,
   * sealed by code from the catalog and the measured page). Set by `stagePriceInputs`; the stage is then never provider-free, whatever its own tool costs.
   */
  unprovenOptions?: true;
  /**
   * DT-20261205-mixed-items AMEND-1 (P0-1): the item this stage belongs to (the key of its chain's root stage), set by `stagePriceInputs` only on a card of two or more items. A card of several items is priced item by item: each
   * item exactly as its own one-item card (its own tariff, its own free rule), the card the sum (`priceMissionByCode`).
   */
  itemKey?: string;
}

/** AMEND-1 (P0-1): one item's own price inside a card of several items, sealed on the price (the generation marker of the per-item pricing). */
export interface ItemPrice {
  /** The stage keys of the item, root first, in the plan's order. */
  stageKeys: string[];
  deliveredRows: number;
  unitPricePoints: number;
  maxChargePoints: number;
  reservePoints: number;
  listedRate?: ListedMissionRate;
  providerFree?: true;
}

export interface ListedMissionRate {
  unitPoints: number;
  nounAr: string;
}

export interface ExecutionFundingRoute {
  rowsPerPage: number;
  callUsdMicro: number;
  mode: "paged" | "one_shot";
}

export interface MissionPriceOptions {
  settings?: MissionPricingSettings;
  /** The most a job may hold. */
  capPoints?: number;
  /**
   * F2 (Gate 2): the catalog price revision the result is stamped with. ABSENT = the price is built from NEW evidence, so it carries the current revision. A caller that REUSES saved cost inputs (a customer's edit, a smaller version, the final recompute, the replies or
   * all-comments re-pricing) passes the revision of the price it started from (`carriedRevision(plan.price)`), so a stale quote never becomes a current one; null = the stored price had no revision (a plan made before it existed): none is written.
   */
  pricedUnder?: number | null;
  /**
   * D-0404 (CTO-RULINGS-v3 R-P0-4): the unit of a PROVIDER-FREE mission, the generation marker of the no-minimum plans. ABSENT = a price built from NEW evidence: the current FREE_SOURCE_UNIT_POINTS is sealed on the result.
   * A caller that re-prices a STORED plan passes what that plan carries (`carriedRevision(plan.price)`); null = the stored plan was quoted before the marker existed: it re-prices exactly as it did (no free-source rate).
   */
  freeSourceUnitPoints?: number | null;
  /**
   * AMEND-1 (P0-1): price a card of several items item by item (true): set by the planning of a request the planning model understood as several items (agent/src/understoodItems.ts), and carried by every re-pricing of a stored plan
   * (`carriedRevision(plan.price).byItems`: true when its price was sealed item by item). ABSENT or false: one basket, exactly as before (every other card, and every card quoted before this).
   */
  byItems?: boolean | null;
}

export interface MissionPriceResult {
  /** The catalog price revision this price was made under (catalog.ts CATALOG_PRICE_REV); absent on a plan priced before the revision existed (DT-20261119-11 D7). */
  pricedUnder?: number;
  /** 2: the one rule of missionPricing.ts. Plans stored before it have no `rule` and are priced by the old formula (legacyPriceMissionByCode). */
  rule?: 2;
  /** Provider cost of the whole mission at the planned rows, USD (the rows to collect included). */
  totalCostUsd: number;
  /** Estimated model cost (planning, execution, review), USD. */
  modelCostUsd?: number;
  /** Estimated provider cost alone, USD. */
  providerCostUsd?: number;
  /** What the model may spend on reviewing uncertain rows: 20% of the mission's revenue, USD. */
  reviewBudgetUsd?: number;
  /** Rows the customer receives (the delivered stages together). */
  deliveredRows: number;
  /** Provider + model cost per FINAL row, USD. */
  costPerFinalRowUsd: number;
  /** The rule's unit price per matching row (points, six decimals). */
  ruleUnitPoints?: number;
  /** Points per final row THE JOB STORES (what the database multiplies): the rule's unit, or the minimum spread over the volume when the minimum is larger. */
  unitPricePoints: number;
  /** Points held. */
  reservePoints: number;
  /** What the customer is charged if every planned row is delivered. */
  maxChargePoints: number;
  minChargePoints?: number;
  /** True when the minimum, not the unit price, sets the charge. */
  minApplied?: boolean;
  /** The markup and the minimum this price was computed with (kept so the approval prices the SAME plan the customer saw). */
  settings?: MissionPricingSettings;
  listedRate?: ListedMissionRate;
  executionFundingApplied?: true;
  /** D-0404: the sealed unit of a provider-free mission (the generation marker), carried through every re-pricing; absent on a plan quoted before it. */
  freeSourceUnitPoints?: number;
  /** True when this price used `freeSourceUnitPoints` (no stage costs the provider anything). */
  providerFree?: true;
  /** AMEND-1 (P0-1): a card of several items priced item by item: each item's own price (the card's charge and hold are their sums). Absent: one basket (one item, or a card quoted before the per-item pricing). */
  items?: ItemPrice[];
  overCap: boolean;
}

/** unit price in millionths of a point (the integer the arithmetic runs on). */
export const unitMicro = (unitPricePoints: number): number => Math.round(unitPricePoints * UNIT_SCALE);

/** ceil(volume x unit x margin) in exact integer arithmetic. */
export function reservePointsFor(volume: number, unitPricePoints: number, margin: number = AGENT_RESERVE_MARGIN): number {
  const v = Math.max(0, Math.floor(volume));
  // margin as integer hundredths (1.15 -> 115): exact for the 15% buffer
  const marginPct = Math.round(margin * 100);
  const micro = BigInt(unitMicro(unitPricePoints)) * BigInt(v) * BigInt(marginPct);
  const denominator = BigInt(UNIT_SCALE) * BigInt(100);
  return Number((micro + denominator - BigInt(1)) / denominator);
}

/** charge = ceil(delivered x unit), exact. */
export function chargeForDelivered(deliveredUnits: number, unitPricePoints: number): number {
  const d = BigInt(Math.max(0, Math.floor(deliveredUnits)));
  const micro = BigInt(unitMicro(unitPricePoints)) * d;
  const scale = BigInt(UNIT_SCALE);
  return Number((micro + scale - BigInt(1)) / scale);
}

/** What settle_job_atomic charges: ceil(delivered x the job's unit price), never above the reserve, never above the card max (when provided), never above the cap; nothing for zero rows. */
export function settlementCharge(input: { deliveredUnits: number; unitPricePoints: number; reservedPoints: number; maxChargePoints?: number; capPoints?: number }): { chargedPoints: number; releasedPoints: number } {
  const reserved = Math.max(0, input.reservedPoints);
  const ceiling = input.maxChargePoints !== undefined ? Math.min(reserved, Math.max(0, input.maxChargePoints)) : reserved;
  const charged = settlementChargeFor(input.deliveredUnits, { jobUnitPoints: input.unitPricePoints, reservePoints: ceiling }, input.capPoints ?? AGENT_JOB_POINTS_CAP);
  return { chargedPoints: charged, releasedPoints: Math.max(0, reserved - charged) };
}

/** The model's estimated cost of a mission, USD: one planning, one execution per stage, and the review of the rows the code is unsure about (all estimates: see the constants). */
export function estimateModelCostUsd(stages: ReadonlyArray<StagePriceInput>): number {
  let review = 0;
  for (const s of stages) {
    const y = s.yield !== undefined && s.yield > 0 ? Math.min(1, s.yield) : 1;
    review += Math.max(0, s.rows) / y * Math.max(0, s.reviewShare ?? 0);
  }
  const planned = stages.filter((s) => s.codeOnly !== true).length || stages.length;
  return AGENT_MODEL_PLANNING_ESTIMATE_USD + AGENT_MODEL_PLANNING_PER_EXTRA_STAGE_ESTIMATE_USD * Math.max(0, planned - 1) + AGENT_MODEL_EXECUTION_PER_STAGE_ESTIMATE_USD * planned + review * AGENT_REVIEW_ROW_ESTIMATE_USD;
}

/** What a re-pricing that reuses the saved costs of `price` carries: its revision (F2) and its sealed provider-free unit (D-0404 generation marker; null = a plan quoted before the marker). */
export const carriedRevision = (price: { pricedUnder?: number; freeSourceUnitPoints?: number; items?: ReadonlyArray<unknown> } | null | undefined): { pricedUnder: number | null; freeSourceUnitPoints: number | null; byItems: boolean } => ({
  pricedUnder: typeof price?.pricedUnder === "number" ? price.pricedUnder : null,
  freeSourceUnitPoints: typeof price?.freeSourceUnitPoints === "number" ? price.freeSourceUnitPoints : null,
  // AMEND-1 (P0-1): a stored price sealed item by item re-prices item by item; one quoted as a basket (no `items`) re-prices exactly as it did
  byItems: Array.isArray(price?.items) && price!.items!.length > 0,
});

/** A sealed provider-free unit that can price: a positive number of at most six decimals (micro-points, a safe integer). */
const validFreeUnit = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0 && Number.isSafeInteger(unitMicro(n)) && unitMicro(n) > 0;

/**
 * PROVIDER-FREE (CTO-RULINGS-v3 R-P0-4): the provider costs NOTHING on EVERY stage, the code-only ones included (the paid replies of a social mission are code-only and cost money), no stage carries a paid
 * execution route, EVERY tool a stage may run (its own and each fallback of its recipe) is proven free (FIX 1: a free tool with a paid or unpriced fallback is not free), and a stage the planner runs
 * (not code-only) is delivered. Any positive or unknown provider cost anywhere: the ordinary price.
 */
function isProviderFree(stages: ReadonlyArray<StagePriceInput>): boolean {
  for (const s of stages) {
    if (!(Number(s.costPerRowUsd) === 0)) return false;
    if (s.unprovenOptions === true) return false;
    if (s.executionFunding?.some((r) => !(r.callUsdMicro === 0))) return false;
  }
  return stages.some((s) => s.deliver && s.codeOnly !== true && Math.floor(s.rows) > 0);
}

/** Round a checked call's cost upward, ignoring only sub-micro floating-point noise. */
export function fundingCallUsdMicro(usd: number): number {
  const micro = usd * 1_000_000;
  if (!Number.isFinite(micro)) return 0;
  const nearest = Math.round(micro);
  return Math.abs(micro - nearest) < 1e-6 ? nearest : Math.ceil(micro);
}

/** Shared safety limits for paged execution and funded quotes. */
export const ENGINE_MAX_PAGES_PER_STAGE = Math.max(AGENT_COLLECT_MAX_PAGES, 400);
export const enginePageCapFor = (rows: number): number => Math.max(ENGINE_MAX_PAGES_PER_STAGE, Math.floor(rows) * 2);
export const BARREN_PAGES = 2;

function executionCallsForFunding(route: ExecutionFundingRoute, rows: number, parents: number, primary: boolean): number | null {
  if (!Number.isSafeInteger(route.rowsPerPage) || route.rowsPerPage < 1 ||
      !Number.isSafeInteger(route.callUsdMicro) || route.callUsdMicro <= 0) return null;
  if (route.mode === "paged") {
    // Each parent can use a partial productive page. Before each productive page
    // there can be one paid barren page. Each unfinished parent can also end with two.
    const productive = Math.min(rows, Math.ceil(rows / route.rowsPerPage) + parents - 1);
    return BARREN_PAGES * (productive + parents - 1);
  }
  if (route.mode !== "one_shot" || (primary && Math.ceil(rows / parents) > route.rowsPerPage)) return null;
  return parents;
}

/** The calls the worker is allowed to dispatch, and the price of the most expensive allowed call. */
export function executionFundingSchedule(stages: ReadonlyArray<StagePriceInput>): Map<string, { calls: number; costUsdMicro: number }> | null {
  const rowsByStage = new Map(stages.map(({ stageKey, rows }) => [stageKey, rows]));
  const schedule = new Map<string, { calls: number; costUsdMicro: number }>();
  for (const stage of stages) {
    if (!stage.stageKey || stage.parentKey === undefined || !stage.executionFunding?.length) return null;
    const parents = stage.parentKey === null ? 1 : rowsByStage.get(stage.parentKey);
    if (parents === undefined || !Number.isSafeInteger(parents) || parents < 1 ||
        !Number.isSafeInteger(stage.rows) || stage.rows < 1) return null;
    let calls = 0;
    let maxCallUsdMicro = 0;
    for (const [index, route] of stage.executionFunding.entries()) {
      const count = executionCallsForFunding(route, stage.rows, parents, index === 0);
      if (count === null) return null;
      calls += count;
      maxCallUsdMicro = Math.max(maxCallUsdMicro, route.callUsdMicro);
    }
    const costUsdMicro = calls * maxCallUsdMicro;
    if (!Number.isSafeInteger(costUsdMicro) || calls > Math.min(stage.maxPages ?? Infinity, enginePageCapFor(stage.rows))) return null;
    schedule.set(stage.stageKey, { calls, costUsdMicro });
  }
  return schedule;
}

function fundingReservePoints(stages: ReadonlyArray<StagePriceInput>, capPoints: number): number | null {
  const schedule = executionFundingSchedule(stages);
  if (!schedule) return null;
  const forecastMicro = [...schedule.values()].reduce((sum, stage) => sum + stage.costUsdMicro, 0);
  if (!Number.isSafeInteger(forecastMicro)) return null;
  const forecast = forecastMicro / 1_000_000;
  if (executionBudgetUsd(capPoints) < forecast) return null;
  let low = 0;
  let high = capPoints;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (executionBudgetUsd(mid) >= forecast) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** AMEND-1 (P0-1): the items of a card (stage indexes per item key, in the plan's order) when EVERY stage names its item and two or more items deliver rows; else null (one basket, as before). */
function itemGroupsOf(stages: ReadonlyArray<StagePriceInput>): number[][] | null {
  if (stages.some((s) => typeof s.itemKey !== "string" || s.itemKey === "")) return null;
  const groups = new Map<string, number[]>();
  stages.forEach((s, i) => { const g = groups.get(s.itemKey!) ?? []; g.push(i); groups.set(s.itemKey!, g); });
  const delivering = [...groups.values()].filter((g) => g.some((i) => stages[i].deliver && Math.floor(stages[i].rows) > 0));
  return groups.size >= 2 && delivering.length === groups.size ? [...groups.values()] : null;
}

/**
 * AMEND-1 (P0-1, Gate 1 r1): A CARD OF SEVERAL ITEMS IS THE SUM OF ITS ITEMS. Each item (a chain: its root stage and what hangs under it) is priced by this same function as its own one-item card: its own model estimate, its own listed
 * tariff, its own free rule, its own reserve. The card charges and holds their sums. The one unit the job stores is the sum of the charges over the rows sold, rounded DOWN to a micro-point, so the full delivery charges exactly the sum and
 * never more; the stage weights (stageWeights.ts) carry each item's own price per row into the settlement, so a short item is charged its own price for what it delivered (never more than the sum of the standalone charges).
 */
function priceByItems(stages: ReadonlyArray<StagePriceInput>, groups: number[][], options: MissionPriceOptions, freeUnit: number | null): MissionPriceResult {
  const settings = options.settings ?? DEFAULT_MISSION_PRICING_SETTINGS;
  // each item alone, with the generation markers of the card (never split again: an item's stages carry no item key)
  const one = { ...options, byItems: false, freeSourceUnitPoints: freeUnit, pricedUnder: null };
  const parts = groups.map((g) => ({ keys: g.map((i) => stages[i].stageKey ?? stages[i].itemKey!), price: priceMissionByCode(g.map((i) => { const { itemKey: _item, ...rest } = stages[i]; return rest; }), one) }));
  const sum = (f: (p: MissionPriceResult) => number) => parts.reduce((n, p) => n + f(p.price), 0);
  const delivered = sum((p) => p.deliveredRows);
  const maxCharge = sum((p) => p.maxChargePoints);
  const reserve = sum((p) => p.reservePoints);
  const provider = sum((p) => p.providerCostUsd ?? p.totalCostUsd);
  const model = sum((p) => p.modelCostUsd ?? 0);
  // DT-20261205-mixed-items P0-1 (Gate 2 r1, D-0542): the one unit is floor(sum of each item's EXACT unit x its rows / rows) micro-points, never the rounded-up charges. The weighted settlement charges
  // ceil(unit x D x sum(n x w) / sum(rows x w)) with each stage weighing its item's exact unit (stageWeights.ts), so unit x D <= sum(rows x w) keeps every partial charge at or under
  // ceil(sum(n_i x unit_i)) <= the sum of each item's own price for what it delivered. A full delivery charges ceil(unit x D): at most the sum of the items' charges, and less by under one point per extra item
  // (the existing weighted SQL cannot charge both the rounded-up sum at full and each item's own price at every partial; D-0542 report)
  const exactMicro = parts.reduce((n, p) => n + unitMicro(p.price.unitPricePoints) * p.price.deliveredRows, 0);
  const unitMicroPoints = Math.max(1, Math.floor(exactMicro / delivered));
  const unit = unitMicroPoints / UNIT_SCALE;
  const cap = options.capPoints ?? AGENT_JOB_POINTS_CAP;
  const listed = parts.some((p) => p.price.listedRate);
  return {
    rule: 2, ...(options.pricedUnder === undefined ? { pricedUnder: CATALOG_PRICE_REV } : options.pricedUnder === null ? {} : { pricedUnder: options.pricedUnder }), totalCostUsd: provider, providerCostUsd: provider, modelCostUsd: model, deliveredRows: delivered,
    costPerFinalRowUsd: (provider + model) / delivered, ruleUnitPoints: unit, unitPricePoints: unit, reservePoints: reserve, maxChargePoints: maxCharge,
    minChargePoints: settings.minChargePoints, minApplied: parts.some((p) => p.price.minApplied === true), settings,
    overCap: parts.some((p) => p.price.overCap) || reserve > cap || (listed && reserve > effectiveJobPointsCap()),
    ...(parts.some((p) => p.price.executionFundingApplied) ? { executionFundingApplied: true as const } : {}),
    ...(freeUnit !== null ? { freeSourceUnitPoints: freeUnit } : {}),
    items: parts.map((p) => ({ stageKeys: p.keys, deliveredRows: p.price.deliveredRows, unitPricePoints: p.price.unitPricePoints, maxChargePoints: p.price.maxChargePoints, reservePoints: p.price.reservePoints, ...(p.price.listedRate ? { listedRate: p.price.listedRate } : {}), ...(p.price.providerFree ? { providerFree: true as const } : {}) })),
    reviewBudgetUsd: reviewBudgetUsdFor(maxCharge),
  };
}

export function priceMissionByCode(stages: ReadonlyArray<StagePriceInput>, options: MissionPriceOptions = {}): MissionPriceResult {
  if (stages.length === 0) throw new Error("a mission has at least one stage");
  // AMEND-1 (P0-1): a card of several understood items is the sum of its items, each priced as its own card; a card whose EVERY stage is provider-free keeps the one free basket (as before); any other card is one basket, as before
  const groups = itemGroupsOf(stages);
  // DT-20261212-iran-split-p0 A1: a card of two or more items where one item is a tree (a follow-up stage) is ALWAYS priced item by item (no caller can price it as one basket); a root-only card only when asked (as before)
  const tree = groups !== null && groups.some((g) => g.length >= 2);
  if (options.byItems === true || tree) {
    const sealed = options.freeSourceUnitPoints === undefined ? FREE_SOURCE_UNIT_POINTS : options.freeSourceUnitPoints;
    const free = validFreeUnit(sealed) ? sealed : null;
    if (groups && !(free !== null && isProviderFree(stages))) return priceByItems(stages, groups, options, free);
  }
  const settings = options.settings ?? DEFAULT_MISSION_PRICING_SETTINGS;
  let provider = 0;
  let delivered = 0;
  for (const s of stages) {
    const y = s.yield !== undefined && s.yield > 0 ? Math.min(1, s.yield) : 1;
    // the rows to COLLECT are the matching rows over the yield: the price rests on the cost per MATCHING row, never on one raw sample
    provider += Math.max(0, s.rows) / y * Math.max(0, s.costPerRowUsd);
    if (s.deliver) delivered += Math.max(0, Math.floor(s.rows));
  }
  if (delivered <= 0) throw new Error("a mission delivers at least one row");
  const model = estimateModelCostUsd(stages);
  const total = provider + model;
  const costPerFinal = total / delivered;
  if (!(costPerFinal > 0)) throw new Error("the measured cost per final row is not positive");
  const deliveredStages = stages.filter((s) => s.deliver);
  const rate = deliveredStages.length === 1 ? deliveredStages[0].listedRate : undefined;
  const listedMicro = typeof rate?.unitPoints === "number" ? unitMicro(rate.unitPoints) : 0;
  const listedRate = rate && Number.isSafeInteger(listedMicro) && listedMicro > 0 ? rate : undefined;
  const capPoints = listedRate
    ? Math.min(Math.floor(options.capPoints ?? AGENT_JOB_POINTS_CAP), effectiveJobPointsCap())
    : options.capPoints ?? AGENT_JOB_POINTS_CAP;
  // the generation marker: sealed now for a new price, carried (or null: an older plan) for a re-pricing of a stored one
  const sealedFree = options.freeSourceUnitPoints === undefined ? FREE_SOURCE_UNIT_POINTS : options.freeSourceUnitPoints;
  const freeUnit = validFreeUnit(sealedFree) ? sealedFree : null;
  // provider-free: the sealed unit per delivered row, held by the ORDINARY rule (charge + 15%); the model estimate stays in modelCostUsd as information only
  const providerFree = freeUnit !== null && !listedRate && isProviderFree(stages);
  const rule = priceByRule({ volume: delivered, costPerRowUsd: costPerFinal, settings, capPoints, listedUnitPoints: providerFree ? freeUnit : listedRate?.unitPoints });
  const needsChildFunding = Boolean(
    listedRate && stages.some((s) => s.parentKey !== null && Boolean(s.executionFunding?.length)),
  );
  const funding = needsChildFunding ? fundingReservePoints(stages, capPoints) : null;
  const baseReserve = listedRate && !needsChildFunding ? rule.chargeAtFullPoints : rule.reservePoints;
  const reservePoints = needsChildFunding ? Math.max(baseReserve, funding ?? capPoints + 1) : baseReserve;
  return {
    rule: 2, ...(options.pricedUnder === undefined ? { pricedUnder: CATALOG_PRICE_REV } : options.pricedUnder === null ? {} : { pricedUnder: options.pricedUnder }), totalCostUsd: provider, providerCostUsd: provider, modelCostUsd: model, deliveredRows: delivered, costPerFinalRowUsd: costPerFinal,
    ruleUnitPoints: rule.unitPoints, unitPricePoints: rule.jobUnitPoints, reservePoints, maxChargePoints: rule.chargeAtFullPoints,
    minChargePoints: settings.minChargePoints, minApplied: rule.minApplied, settings, overCap: baseReserve > capPoints || (needsChildFunding && funding === null),
    ...(listedRate ? { listedRate: { ...listedRate, unitPoints: rule.unitPoints } } : {}),
    ...(needsChildFunding && funding !== null && funding > baseReserve ? { executionFundingApplied: true } : {}),
    ...(freeUnit !== null ? { freeSourceUnitPoints: freeUnit } : {}),
    ...(providerFree ? { providerFree: true as const } : {}),
    reviewBudgetUsd: reviewBudgetUsdFor(rule.chargeAtFullPoints),
  };
}

/** One delivered stage's share of the price: `w` = integer nano-USD per planned row (its own cost per matching row plus an equal share of the rest), `rows` = its planned rows. */
export interface StageWeight { w: number; rows: number }

/**
 * THE PER-STAGE WEIGHTS OF A MIXED CARD (DT-20261203-blended-settle, D-0429). `priceMissionByCode` turns every stage's cost into ONE unit price; these weights keep how that cost splits between the delivered
 * stages, so the settlement can charge a stage that delivered little (or nothing) for what it delivered. Built from the same inputs and the same yield rule as the price:
 *   w_k = round(1e9 x (costPerRow_k / yield_k + S / D)),  S = the non-delivered stages' cost (rows / yield x cost) + the model estimate,  D = the delivered rows of the card
 * null (the card settles on the one unit, as before) when fewer than two stages are delivered, a key is missing or repeated, a delivered stage plans no row, or a weight is not a positive safe integer.
 */
export function stageWeightsOf(stages: ReadonlyArray<StagePriceInput>, keys: ReadonlyArray<string>): Record<string, StageWeight> | null {
  if (keys.length !== stages.length || new Set(keys).size !== keys.length || keys.some((key) => typeof key !== "string" || key === "")) return null;
  const yieldOf = (s: StagePriceInput) => (s.yield !== undefined && s.yield > 0 ? Math.min(1, s.yield) : 1);
  let spread = estimateModelCostUsd(stages);
  let delivered = 0;
  let deliveredStages = 0;
  for (const s of stages) {
    if (s.deliver) { delivered += Math.max(0, Math.floor(s.rows)); deliveredStages += 1; }
    else spread += Math.max(0, s.rows) / yieldOf(s) * Math.max(0, s.costPerRowUsd);
  }
  if (deliveredStages < 2 || delivered <= 0) return null;
  const out: Record<string, StageWeight> = {};
  for (const [i, s] of stages.entries()) {
    if (!s.deliver) continue;
    const rows = Math.max(0, Math.floor(s.rows));
    const w = Math.round(1e9 * (Math.max(0, s.costPerRowUsd) / yieldOf(s) + spread / delivered));
    if (rows < 1 || !Number.isSafeInteger(w) || w <= 0) return null;
    out[keys[i]] = { w, rows };
  }
  return out;
}

/** What the review of uncertain rows may cost one mission: 20% of its revenue (the full charge) in USD. Rows beyond it are not delivered and not charged. */
export function reviewBudgetUsdFor(revenuePoints: number): number {
  return Math.max(0, revenuePoints) * AGENT_PRICING_BASIS.creditValueEgp / AGENT_PRICING_BASIS.usdToEgp * AGENT_REVIEW_BUDGET_SHARE;
}

/** The most the review may reach when rows the request needs are still waiting: 40% of the reserve's value (the hold covers it), USD. */
export function reviewCeilingUsdFor(reservePoints: number, basis: PricingBasis = AGENT_PRICING_BASIS): number {
  return holdValueUsd(reservePoints, basis) * AGENT_REVIEW_CEILING_SHARE;
}

/** THE OLD FORMULA (provider cost only, no minimum, no yield): kept for plans stored before the one rule, so a plan the customer was shown is approved at the price it showed. */
export function legacyPriceMissionByCode(stages: ReadonlyArray<StagePriceInput>, basis: PricingBasis = AGENT_PRICING_BASIS): MissionPriceResult {
  if (stages.length === 0) throw new Error("a mission has at least one stage");
  let total = 0;
  let delivered = 0;
  for (const s of stages) {
    total += Math.max(0, s.rows) * Math.max(0, s.costPerRowUsd);
    if (s.deliver) delivered += Math.max(0, Math.floor(s.rows));
  }
  if (delivered <= 0) throw new Error("a mission delivers at least one row");
  const costPerFinal = total / delivered;
  if (!(costPerFinal > 0)) throw new Error("the measured cost per final row is not positive");
  const unit = unitPricePointsFromCost(costPerFinal, basis);
  const reserve = reservePointsFor(delivered, unit, 1 + basis.safetyBuffer);
  return { totalCostUsd: total, deliveredRows: delivered, costPerFinalRowUsd: costPerFinal, unitPricePoints: unit, reservePoints: reserve, maxChargePoints: chargeForDelivered(delivered, unit), overCap: reserve > AGENT_JOB_POINTS_CAP };
}

/** The TREG USD budget of the EXECUTION phase: 40% of the approved reserve's value, never below 0.005 USD (the website's job budget rule). */
export function executionBudgetUsd(reservePoints: number, basis: PricingBasis = AGENT_PRICING_BASIS): number {
  return Math.max(AGENT_EXECUTION_BUDGET_FLOOR_USD, holdValueUsd(reservePoints, basis) * AGENT_EXECUTION_BUDGET_SHARE);
}

// ------------------------------------------------------------------------------------------- the expected time
/**
 * THE EXPECTED TIME OF A MISSION, BY CODE (the model never states it). It is built from what the planning calls MEASURED: how long they took per row they returned.
 *   seconds = AGENT_TIME_BASE_S + sum over stages of ( AGENT_TIME_STAGE_S + rows x ms-per-row / 1000 x AGENT_TIME_SAFETY + ceil(rows / 200) x AGENT_TIME_TURN_S )
 * rounded UP to whole minutes, never below two. A stage whose calls have no recorded time uses AGENT_TIME_DEFAULT_MS_PER_ROW. It is shown to the customer as «نحو N دقائق».
 */
export const AGENT_TIME_BASE_S = 45;
export const AGENT_TIME_STAGE_S = 40;
export const AGENT_TIME_SAFETY = 1.5;
export const AGENT_TIME_TURN_S = 12;
export const AGENT_TIME_DEFAULT_MS_PER_ROW = 300;
export const AGENT_TIME_MIN_MINUTES = 2;

export function estimateMissionMinutes(stages: ReadonlyArray<{ rows: number; msPerRow?: number | null }>): number {
  let seconds = AGENT_TIME_BASE_S;
  for (const s of stages) {
    const rows = Math.max(0, Math.floor(s.rows));
    const ms = typeof s.msPerRow === "number" && s.msPerRow > 0 ? s.msPerRow : AGENT_TIME_DEFAULT_MS_PER_ROW;
    seconds += AGENT_TIME_STAGE_S + (rows * ms / 1000) * AGENT_TIME_SAFETY + Math.ceil(rows / 200) * AGENT_TIME_TURN_S;
  }
  return Math.max(AGENT_TIME_MIN_MINUTES, Math.ceil(seconds / 60));
}
