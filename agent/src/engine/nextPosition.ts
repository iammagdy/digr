import type { CatalogEndpoint } from "../../../src/lib/treg/catalog";
import { billRowsOf, GATEWAY_DEFAULT_PAGE_ROWS } from "../../../src/lib/treg/billRows";
import { LIMIT_PARAM_NAMES } from "../../../src/lib/treg/limitParamNames";
import { firstPagingValue, mergedContractPaging, pagingKind } from "../../../src/lib/treg/pagingRole";
import { AGENT_EXECUTION_BUDGET_SHARE } from "../../../src/lib/agentMission/constants";
import { settlementCharge } from "../../../src/lib/agentMission/price";
import { holdValueUsd } from "../../../src/lib/server/callBudget";
import type { PricedPlan } from "../../../src/lib/agentMission/plan";
import { estimatedGroupKeys, settlementChargeByStage, stageCountsOf, stageUnitsOf } from "../../../src/lib/agentMission/stageUnits";

/** A catalog field the gate may treat as a numeric position (a number, or a string that trims to one). */
function catalogShowsNumber(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string") return false;
  const text = value.trim();
  return text !== "" && Number.isFinite(Number(text));
}

/** Rows one call counts as a full page. Bill rows, else the asked limit, else the default, else 10, clamped to maximum. */
export function askedPageRows(endpoint: CatalogEndpoint, params: Record<string, unknown>): number | null {
  const billed = billRowsOf(endpoint, params);
  if (billed !== null && billed >= 1) return Math.floor(billed);
  const input = endpoint.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));
  const asked = input ? Number(params[input.name]) : NaN;
  const dflt = input ? Number(input.default) : NaN;
  const n = Number.isFinite(asked) && asked > 0 ? asked : Number.isFinite(dflt) && dflt > 0 ? dflt : GATEWAY_DEFAULT_PAGE_ROWS;
  const cap = input?.maximum;
  const page = Math.floor(typeof cap === "number" && cap > 0 ? Math.min(n, cap) : n);
  return page >= 1 ? page : null;
}

/**
 * How the engine counts this input, or null when it must not. The catalog lists three groups of inputs in a role their own name denies: a row count is never a position (semrush `display_limit`, `max_crawl_pages`, an input that is also the page size:
 * the next "position" would only ask, and pay, for a bigger page), and a page number the catalog files under offsets (`currentPage`) goes up by one, not by the rows read.
 */
function computedKind(endpoint: CatalogEndpoint, name: string): "page" | "offset" | null {
  if (LIMIT_PARAM_NAMES.includes(name) || /limit|max_/i.test(name)) return null;
  const kind = pagingKind(endpoint, name);
  if (kind !== "page" && kind !== "offset") return null;
  return /page/i.test(name) ? "page" : kind;
}

export function isComputedPosition(endpoint: CatalogEndpoint, name: string): boolean {
  return computedKind(endpoint, name) !== null;
}

/**
 * Next position when the answer has no usable one.
 * `clear` means the answer must not be sent. `next` null with `clear` false means keep the caller's value.
 * A number is returned only for an integer or number input. A text input returns a string, and only when the catalog shows a number.
 */
export function computedNext(args: {
  endpoint: CatalogEndpoint;
  cursorParam: string;
  params: Record<string, unknown>;
  cursor: string | null;
  rowsBeforeFilter: number;
  answerNext: string | null;
  hasMore: boolean | null;
  sizeDropped: boolean;
}): { next: string | number | null; clear: boolean } {
  const keep = { next: null as string | number | null, clear: false };
  if (args.sizeDropped || args.hasMore === false) return keep;
  if (mergedContractPaging(args.endpoint)?.style === "none") return keep;
  const kind = computedKind(args.endpoint, args.cursorParam);
  if (kind === null) return keep;
  const input = args.endpoint.inputs.find((i) => i.name === args.cursorParam);
  if (!input) return keep;
  const numericType = input.type === "integer" || input.type === "number";
  const catalogNumeric = catalogShowsNumber(input.default) || catalogShowsNumber(input.example) || catalogShowsNumber(input.minimum);
  if (!numericType && !catalogNumeric) return keep;
  const fromCursor = args.cursor !== null && args.cursor !== "" ? Number(args.cursor) : NaN;
  const fromParams = Number(args.params[args.cursorParam]);
  const documented = Number(firstPagingValue(kind, input));
  const start = Number.isFinite(fromCursor) ? fromCursor : Number.isFinite(fromParams) ? fromParams : documented;
  if (!Number.isFinite(start)) return keep;
  const answer = args.answerNext;
  const present = answer !== null && answer !== "";
  const answerNum = present ? Number(answer) : NaN;
  const echo = present && (answer === String(start) || answerNum === start);
  const max = typeof input.maximum === "number" ? input.maximum : null;
  if (present && !echo && Number.isFinite(answerNum)) {
    if (max !== null && answerNum > max) return { next: null, clear: true };
    return keep;
  }
  const clear = present;
  const pageRows = askedPageRows(args.endpoint, args.params);
  if (pageRows === null || args.rowsBeforeFilter < pageRows) return { next: null, clear };
  const next = kind === "offset" ? start + args.rowsBeforeFilter : start + 1;
  if (!Number.isFinite(next) || next === start) return { next: null, clear };
  if (max !== null && next > max) return { next: null, clear };
  if (numericType) return { next, clear: true };
  return { next: String(next), clear: true };
}

/** True when the next computed page is inside the existing execution share of this stream's accepted card value. */
export function computedPagePays(args: {
  spentUsd: number;
  nextUsd: number;
  acceptedRows: number;
  unitPricePoints: number;
  reservedPoints: number;
  maxChargePoints: number;
}): boolean {
  const charged = settlementCharge({
    deliveredUnits: args.acceptedRows,
    unitPricePoints: args.unitPricePoints,
    reservedPoints: args.reservedPoints,
    maxChargePoints: args.maxChargePoints,
  }).chargedPoints;
  const cardUsd = holdValueUsd(charged);
  return args.acceptedRows > 0 && args.spentUsd + args.nextUsd <= cardUsd * AGENT_EXECUTION_BUDGET_SHARE + 1e-9;
}

/** The price of one row of this stage: the card's unit, or the group's own unit when the card has an estimated people group. */
export function stageUnitPoints(plan: PricedPlan, stageKey: string): number {
  const units = stageUnitsOf(plan);
  return units ? (estimatedGroupKeys(plan.stages).has(stageKey) ? units.estimated : units.base) : plan.price.unitPricePoints;
}

/** True when everything this job has really paid, plus the next counted page, is inside the execution share of what its accepted rows are charged. */
export function jobStillPays(plan: PricedPlan, acceptedOf: (stageKey: string) => number, spentUsd: number, nextUsd: number): boolean {
  const byStage: Record<string, number> = {};
  for (const s of plan.stages) if (s.deliver) byStage[s.key] = Math.min(acceptedOf(s.key), Math.max(0, Math.floor(s.planned_rows)));
  const delivered = Object.values(byStage).reduce((n, v) => n + v, 0);
  const ceiling = Math.min(plan.price.reservePoints, plan.price.maxChargePoints);
  const units = stageUnitsOf(plan);
  const charged = units
    ? settlementChargeByStage(stageCountsOf(plan.stages, byStage, units, delivered), units, plan.price.unitPricePoints, ceiling)
    : settlementCharge({ deliveredUnits: delivered, unitPricePoints: plan.price.unitPricePoints, reservedPoints: plan.price.reservePoints, maxChargePoints: plan.price.maxChargePoints }).chargedPoints;
  return spentUsd + nextUsd <= holdValueUsd(charged) * AGENT_EXECUTION_BUDGET_SHARE + 1e-9;
}
