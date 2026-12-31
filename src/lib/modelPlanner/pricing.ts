import { QUOTE_FLOOR_IDS, endpointCostUsd, type CatalogEndpoint, type TregCatalog, loadTregCatalog } from "../treg/catalog";
import { LIMIT_PARAM_NAMES } from "../treg/limitParamNames";
import { unitPricePointsFromCost } from "../recordPricing";
import { SAMPLE_ROWS_REQUESTED } from "./constants";
import { PER_CALL_UNITS, PER_RECORD_UNITS } from "../treg/billRows";

/**
 * The price of a model plan, by CODE ONLY: the provider's cost per DELIVERED record (USD) from the catalog and what was measured, converted by the ONE shared function
 * (`unitPricePointsFromCost`: cost x 5,500, fractional). The model never states a number: it proposes an endpoint, and the cost comes from the snapshot.
 *
 *  - A catalog unit that is a record (record, result, row, item, post, user, ad, review…) is already a price per record.
 *  - A catalog unit that is a call (call, page, step) is divided by the rows ONE call returns, MEASURED on a REAL sample call (or by a saved recipe's measured value, or by the
 *    values of the plan the customer was already shown when an edit re-prices it). NEVER from the catalog's own example: the snapshot trims every example to ONE list item, so
 *    the rows an example shows say nothing about the rows a call returns. With none of these the plan is not priced and no card is shown (the validator asks for a real sample).
 *  - A lookup of the SENSITIVE category answers one person per call: one row per call (nothing is sampled for it).
 *  - Rows that a filter drops are paid for but not delivered: the price is per DELIVERED record, so it is divided by the share of sample rows that pass the filters.
 *  - A routed endpoint's catalog price is a range (the call may be served by any sibling): the price is the HIGHEST sibling price unless a measured average exists.
 *  - Any other unit (a character, a verifier credit, an index unit…) cannot be turned into a price per record: the endpoint is not priceable and is not offered.
 */
export { PER_RECORD_UNITS, PER_CALL_UNITS } from "../treg/billRows";

export type CostBasis = "catalog" | "routed_worst_sibling" | "measured_average";

export interface CallCost {
  usd: number;
  unit: "record" | "call";
  basis: CostBasis;
  /** DT-20261212-catalog-cost-drift PR-2 (D-0551): what one call is billed at least (the declared `min_call_usd`); present only on an endpoint that declares it, so every other cost is unchanged. */
  minCallUsd?: number;
  /** DT-20261218-treg-price-holds (D-0649): set ONLY from a declared bill (`cost.bill`, price_sync `now.bill`), so every other cost is unchanged. Rows billed in whole blocks of this many rows. */
  blockRows?: number;
  /** A fixed fee billed once per charged call, on top of the unit price. */
  callFeeUsd?: number;
  /** The rows the gateway writes into a request that asks none (`bill.rows.send`): one call is billed for them at least. */
  sealedRows?: number;
}

/** The cost of one catalog unit of an endpoint, and whether it is per record or per call. Null when the snapshot has no usable price or unit. */
export function unitCost(endpoint: CatalogEndpoint, catalog: TregCatalog = loadTregCatalog(), measuredAvgCallUsd?: number | null): CallCost | null {
  const unitName = String(endpoint.cost?.unit ?? "").toLowerCase();
  const kind: "record" | "call" | null = PER_RECORD_UNITS.has(unitName) ? "record" : PER_CALL_UNITS.has(unitName) ? "call" : null;
  if (!kind) return null;
  const own = endpointCostUsd(endpoint);
  if (endpoint.kind === "routed") {
    if (typeof measuredAvgCallUsd === "number" && measuredAvgCallUsd > 0) return { usd: measuredAvgCallUsd, unit: kind, basis: "measured_average" };
    const sibling = endpoint.siblings.filter((id) => !catalog.retiredIds?.has(id)).map((id) => catalog.byId.get(id)).filter((e): e is CatalogEndpoint => Boolean(e)).map((e) => endpointCostUsd(e)).filter((v): v is number => typeof v === "number" && v > 0);
    const worst = Math.max(own ?? 0, ...sibling);
    return worst > 0 ? { usd: worst, unit: kind, basis: "routed_worst_sibling" } : null;
  }
  if (own === null || !(own > 0)) return null;
  const minCall = endpoint.cost?.min_call_usd;
  const bill = endpoint.cost?.bill;
  const billed = bill ? {
    ...(typeof bill.block === "number" && bill.block > 1 ? { blockRows: bill.block } : {}),
    ...(typeof bill.call_fee_usd === "number" && bill.call_fee_usd > 0 ? { callFeeUsd: bill.call_fee_usd } : {}),
    ...(bill.rows?.send === true && bill.rows.floor !== false && typeof bill.rows.default === "number" && bill.rows.default > 0 ? { sealedRows: bill.rows.default } : {}),
  } : {};
  return typeof minCall === "number" && minCall > 0 ? { usd: own, unit: kind, basis: "catalog", minCallUsd: minCall, ...billed } : { usd: own, unit: kind, basis: "catalog", ...billed };
}

/** Whether a cost carries a declared bill (block, fee or sealed rows). */
const hasBill = (uc: CallCost): boolean => uc.blockRows !== undefined || uc.callFeeUsd !== undefined || uc.sealedRows !== undefined;

/**
 * THE DECLARED BASIS OF ONE RAW ROW (DT-20261212-catalog-cost-drift PR-2, D-0549/D-0551), USD, from the catalog price `uc` of `endpoint` on a call that returns `rowsPerCall` rows for a stage that collects `plannedRows` at most:
 *  - a per-record price with a declared minimum per call (`min_call_usd`): the record price, never below the minimum spread over the rows one call returns (a call of fewer rows still pays the minimum);
 *  - a page-priced call (`page_priced`): the page price over the rows one page really gives, at most `rows_per_page_measured`, at most the rows the stage collects (a stage of 3 rows pays a whole page for them);
 *  - any other price: as before (a record price, or the call price over the rows of a call).
 */
export function declaredRowUsd(endpoint: CatalogEndpoint, uc: CallCost, rowsPerCall: number, plannedRows?: number): number {
  const planned = typeof plannedRows === "number" && plannedRows > 0 ? plannedRows : Infinity;
  // DT-20261218-treg-price-holds (D-0649, Gate 1 P1-2): a declared bill prices ONE call as TREG bills it (whole blocks, the call fee, the sealed default rows at least), spread over the rows the stage gets from it
  if (uc.unit === "record" && hasBill(uc)) return Math.max(uc.usd, callEstimateUsd(uc, Math.max(rowsPerCall, uc.sealedRows ?? 0)) / Math.max(1, Math.min(rowsPerCall, planned)));
  if (uc.unit === "record") return typeof uc.minCallUsd === "number" && uc.minCallUsd > 0 ? Math.max(uc.usd, uc.minCallUsd / Math.max(1, Math.min(rowsPerCall, planned))) : uc.usd;
  const measured = endpoint.cost?.page_priced === true && Number(endpoint.cost.rows_per_page_measured) > 0 ? Number(endpoint.cost.rows_per_page_measured) : null;
  const callUsd = uc.usd + (uc.callFeeUsd ?? 0);
  if (measured === null) return callUsd / Math.max(1, rowsPerCall);
  return callUsd / Math.max(1, Math.floor(Math.min(rowsPerCall, measured, planned)));
}

/** The most rows one call of `endpoint` can return: its declared measured page, else its size input's maximum; null when neither says. */
function maxRowsPerCallOf(endpoint: CatalogEndpoint): number | null {
  if (endpoint.cost?.page_priced === true && Number(endpoint.cost.rows_per_page_measured) > 0) return Number(endpoint.cost.rows_per_page_measured);
  const max = Number(endpoint.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name))?.maximum);
  return Number.isFinite(max) && max > 0 ? max : null;
}

/**
 * THE QUOTE FLOOR OF A STAGE (DT-20261212-catalog-cost-drift PR-2, r2 P0-2): for an endpoint whose correction declares a floor (`QUOTE_FLOOR_IDS`), the declared basis of one raw row for a stage that collects `plannedRows`
 * (a call returns as many rows as the stage needs, up to the most one call gives); 0 for every other endpoint, so nothing else moves. Every quoting path prices a stage at the larger of its saved sample and this floor
 * (plan.ts `stagePriceInputs`), so a sample saved before the correction, or a cheaper one measured after it, never sells below the declared price.
 */
export function declaredFloorRowUsd(endpointId: string | null | undefined, plannedRows: number, catalog: TregCatalog = loadTregCatalog()): number {
  if (typeof endpointId !== "string" || !QUOTE_FLOOR_IDS.has(endpointId)) return 0;
  const endpoint = catalog.byId.get(endpointId);
  const uc = endpoint ? unitCost(endpoint, catalog) : null;
  if (!endpoint || !uc) return 0;
  const planned = Math.max(1, Math.floor(Number(plannedRows) || 1));
  const rowsPerCall = Math.min(planned, maxRowsPerCallOf(endpoint) ?? planned);
  return declaredRowUsd(endpoint, uc, rowsPerCall, planned);
}

/**
 * WHAT A STAGE'S STORED COST IS MADE OF (DT-20261212-catalog-cost-drift PR-2 fix 1, Gate 2 r1 P0-2), written ONLY on a stage of an endpoint with a declared floor (`QUOTE_FLOOR_IDS`) by a writer that folds the count-specific catalog floor into
 * `measured_cost_per_row_usd`: the OBSERVED cost per raw row (the sample's charge; 0 when none) and how that writer computed the floor (`rows_per_call`: the rows one call returned, null = as many as the stage needs up to the most one call
 * gives; `overlap`: the factor it applied). A count edit recomputes the floor at the new count from these and keeps only a higher observed cost, so an edit to N prices exactly like a fresh card at N.
 */
export interface StageQuoteFloor { endpoint_id: string; observed_usd: number; rows_per_call: number | null; overlap: number }

const validQuoteFloor = (q: unknown, endpointId: string): q is StageQuoteFloor => {
  if (typeof q !== "object" || q === null) return false;
  const f = q as Record<string, unknown>;
  const num = (v: unknown, min: number) => typeof v === "number" && Number.isFinite(v) && v >= min;
  return f.endpoint_id === endpointId && num(f.observed_usd, 0) && (f.rows_per_call === null || num(f.rows_per_call, 1)) && num(f.overlap, 1) && (f.overlap as number) <= 10;
};

/**
 * DT-20261230-edit-count-price: THE PRICE PER ROW FOLLOWS THE ROW COUNT, read from the bill itself: a per-record call with a declared block, fee, minimum or sealed size (the fields `declaredRowUsd` divides by the count), or a
 * page-priced call. No mark per entry and no id.
 */
export function costFollowsRows(endpoint: CatalogEndpoint, uc: CallCost): boolean {
  if (endpoint.cost?.type === "free" && endpointCostUsd(endpoint) === 0) return false; // a documented free tool costs nothing at every count
  if (uc.unit === "record") return hasBill(uc) || uc.minCallUsd !== undefined;
  return endpoint.cost?.page_priced === true && Number(endpoint.cost.rows_per_page_measured) > 0;
}

/** A stage of this endpoint stores what its cost is made of (`quote_floor`) and a count edit recomputes it: a declared floor, or a price per row that follows the count. */
export function keepsQuoteBasis(endpointId: string | null | undefined, catalog: TregCatalog = loadTregCatalog()): boolean {
  if (typeof endpointId !== "string") return false;
  if (QUOTE_FLOOR_IDS.has(endpointId)) return true;
  const endpoint = catalog.byId.get(endpointId);
  const uc = endpoint ? unitCost(endpoint, catalog) : null;
  return Boolean(endpoint && uc && costFollowsRows(endpoint, uc));
}

/**
 * THE STAGE'S OWN COST PER RAW ROW AT `plannedRows` (fix 1, P0-2): the larger of its observed cost and the declared floor recomputed at that count the way its writer computed it. Null when the stage carries no valid `quote_floor` for its own
 * endpoint, or the endpoint has no declared floor: its stored cost is used as before.
 */
export function stageQuoteFloorCostUsd(stage: { endpoint_id?: string | null; quote_floor?: unknown }, plannedRows: number, catalog: TregCatalog = loadTregCatalog()): number | null {
  const id = stage.endpoint_id;
  if (typeof id !== "string" || !keepsQuoteBasis(id, catalog) || !validQuoteFloor(stage.quote_floor, id)) return null;
  const endpoint = catalog.byId.get(id);
  const uc = endpoint ? unitCost(endpoint, catalog) : null;
  if (!endpoint || !uc) return null;
  const q = stage.quote_floor;
  const planned = Math.max(1, Math.floor(Number(plannedRows) || 1));
  const rowsPerCall = q.rows_per_call ?? Math.min(planned, maxRowsPerCallOf(endpoint) ?? planned);
  return Math.max(q.observed_usd, declaredRowUsd(endpoint, uc, rowsPerCall, planned) * q.overlap);
}

/**
 * THE MOST ONE REQUEST MAY HOLD for an endpoint that declares what one call is billed at most (`max_call_usd`, D-0551): 1.2 times that, rounded up to the micro-dollar (the gateway never reserves the whole money left for one
 * call of a source whose dearest call is known). Null for every other endpoint.
 */
export function declaredRequestCapUsd(endpoint: CatalogEndpoint): number | null {
  const max = endpoint.cost?.max_call_usd;
  if (!(typeof max === "number" && max > 0)) return null;
  return Math.ceil(Number((max * 1.2 * 1e6).toFixed(3))) / 1e6;
}

export interface StepMeasure {
  /** Rows one call returned (measured on a real sample, a recipe, or the approved plan being edited; 1 for a per-record catalog unit and a lookup). */
  rowsPerCall: number;
  /** The share of those rows that pass the plan's filters, 0 to 1. */
  passRate: number;
  source: "sample" | "recipe" | "catalog_unit" | "approved_plan" | "lookup" | "assumed_one_per_call";
}

export interface StepPrice {
  costPerCallUsd: number;
  costPerRecordUsd: number;
  rowsPerCall: number;
  passRate: number;
  basis: CostBasis;
  measuredFrom: StepMeasure["source"];
  /** Whether the catalog prices this step per record or per call. */
  unit: "record" | "call";
}

/** A sample that passed 0 rows of N is not a price: the caller refuses the plan (a half-row prior would make the price absurd). */
export function priceStep(cost: CallCost, measure: StepMeasure): StepPrice {
  const rows = Math.max(1, measure.rowsPerCall);
  const pass = Math.min(1, Math.max(0.01, measure.passRate));
  const costPerCall = cost.unit === "call" ? cost.usd : cost.usd * rows;
  const costPerRecord = (cost.unit === "call" ? cost.usd / rows : cost.usd) / pass;
  return { costPerCallUsd: costPerCall, costPerRecordUsd: costPerRecord, rowsPerCall: rows, passRate: pass, basis: cost.basis, measuredFrom: measure.source, unit: cost.unit };
}

/** What a call may cost for the job's budget check: the call price, or the price of the page a per-record endpoint is asked for. */
export function callEstimateUsd(cost: CallCost, pageRows: number = SAMPLE_ROWS_REQUESTED): number {
  // D-0649: rows billed in whole blocks, and a fixed fee per call (both only on a declared bill)
  const rows = Math.max(1, pageRows);
  const billedRows = cost.blockRows ? Math.ceil(rows / cost.blockRows) * cost.blockRows : rows;
  const usd = (cost.unit === "call" ? cost.usd : cost.usd * billedRows) + (cost.callFeeUsd ?? 0);
  // D-0551: a call is billed its declared minimum at least, whatever rows it returns (an empty answer included)
  return typeof cost.minCallUsd === "number" && cost.minCallUsd > usd ? cost.minCallUsd : usd;
}

export interface PlanPrice {
  /** Provider cost of one DELIVERED record of the whole plan, USD. */
  costPerRecordUsd: number;
  /** The shared unit price in points (fractional, six decimals). */
  unitPricePoints: number;
  steps: StepPrice[];
}

/**
 * One step: its own price. Two steps (a listing step and a step run once per listed item): per delivered record, the listing's share is its cost per listed item
 * divided by the records each listed item delivers, added to the second step's own price.
 */
export function pricePlan(steps: StepPrice[], childRecordsPerItem?: number): PlanPrice {
  if (steps.length === 0) throw new Error("a plan has at least one step");
  let costPerRecord = steps[steps.length - 1].costPerRecordUsd;
  if (steps.length === 2) {
    const listing = steps[0];
    const perItem = Math.max(1, childRecordsPerItem ?? steps[1].rowsPerCall * steps[1].passRate);
    const costPerListedItem = listing.costPerCallUsd / Math.max(1, listing.rowsPerCall * listing.passRate);
    costPerRecord += costPerListedItem / perItem;
  }
  return { costPerRecordUsd: costPerRecord, unitPricePoints: unitPricePointsFromCost(costPerRecord), steps };
}

export interface MissionStageInput {
  price: StepPrice;
  /** The rows this stage should deliver (or, for a stage that is not delivered, the rows the next stages need from it). */
  volume: number;
  /** The earlier stage (0-based index) this stage runs once per row of; null for a root. */
  parent: number | null;
  /** Rows taken from each parent's call (the first page), when set. */
  perItem?: number;
  /** Whether the rows of this stage go into the customer's files (and so count in the charge). */
  deliver: boolean;
}

export interface MissionPrice extends PlanPrice {
  /** The rows each stage will really collect: a stage run once per parent row never collects more than its parents can give. */
  effectiveVolumes: number[];
  /** Calls each stage needs. */
  calls: number[];
  /** Provider cost of the whole mission at the effective volumes, USD. */
  totalCostUsd: number;
  /** The rows the customer is charged for at most (the delivered stages together). */
  deliveredVolume: number;
}

/**
 * The price of a MISSION of up to four stages, by code: the sum of what each stage costs for the rows it collects, spread over the rows the customer receives.
 * A root stage collects its own volume page by page; a stage run once per parent row takes the first page of each parent's call (at most `perItem` rows, never more than a call
 * returns), so it never collects more than (its parents' rows x rows per parent). The unit price is the cost per DELIVERED row of the whole mission, converted by the shared function.
 */
export function priceMission(stages: MissionStageInput[]): MissionPrice {
  if (stages.length === 0) throw new Error("a mission has at least one stage");
  const perParent = stages.map((s) => rowsPerParentOf(s));
  const effective: number[] = [];
  // top down: a stage run once per parent row never collects more than (its parent's rows x rows per parent)
  const topDown = (resetRoots: boolean) => stages.forEach((s, i) => { if (s.parent !== null) effective[i] = Math.max(1, Math.min(Math.floor(s.volume), Math.floor(effective[s.parent] * perParent[i]))); else if (resetRoots) effective[i] = Math.max(1, Math.floor(s.volume)); });
  topDown(true);
  // bottom up: a stage whose rows are NOT delivered only feeds the next ones, so it collects no more than they need (the customer is never charged for a longer list than the next stage uses)
  for (let i = stages.length - 1; i >= 0; i -= 1) {
    const kids = stages.map((k, j) => (k.parent === i ? j : -1)).filter((j) => j >= 0);
    if (!stages[i].deliver && kids.length > 0) effective[i] = Math.max(1, Math.min(effective[i], Math.max(...kids.map((j) => Math.ceil(effective[j] / perParent[j])))));
  }
  topDown(false);
  const calls: number[] = [];
  let total = 0;
  stages.forEach((s, i) => {
    const rowsPerCall = stages[i].parent === null ? Math.max(1, s.price.rowsPerCall * s.price.passRate) : perParent[i];
    calls.push(Math.ceil(effective[i] / rowsPerCall));
    // a per-record price is paid for the rows collected (and the share the filters drop); a per-call price for the calls made
    total += s.price.unit === "record" ? effective[i] * s.price.costPerRecordUsd : calls[i] * s.price.costPerCallUsd;
  });
  const deliveredVolume = Math.max(1, stages.reduce((n, s, i) => n + (s.deliver ? effective[i] : 0), 0));
  const costPerRecord = total / deliveredVolume;
  return { costPerRecordUsd: costPerRecord, unitPricePoints: unitPricePointsFromCost(costPerRecord), steps: stages.map((s) => s.price), effectiveVolumes: effective, calls, totalCostUsd: total, deliveredVolume };
}

/** Rows one parent row gives its stage: a per-call endpoint returns at most what a call returns (the measured rows), a per-record one exactly what is asked (`perItem`, else one). 0 for a root: it pages by itself. */
export function rowsPerParentOf(s: Pick<MissionStageInput, "price" | "parent" | "perItem">): number {
  if (s.parent === null) return Math.max(1, s.price.rowsPerCall * s.price.passRate);
  if (s.price.unit === "record") return Math.max(1, Math.floor(s.perItem ?? 1));
  return Math.max(1, Math.min(s.perItem ?? Number.POSITIVE_INFINITY, s.price.rowsPerCall * s.price.passRate));
}
