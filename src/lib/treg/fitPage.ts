/**
 * DT-20261231-size-not-cursor: how many rows ONE call asks a tool for. Code only: the model never writes this size.
 * Bounds the catalog does not carry as fields (from its notes and the public TREG catalog) live in data/treg/page_bounds.json.
 */
import pageBounds from "../../../data/treg/page_bounds.json";
import { buildShapeDigest } from "../modelPlanner/digest";
import { unitCost } from "../modelPlanner/pricing";
import type { CatalogEndpoint, TregCatalog } from "./catalog";
import { LIMIT_PARAM_NAMES } from "./limitParamNames";
import { isOrdinaryPagingInput, mergedContractPaging, pagingKind } from "./pagingRole";
import { missionPageOf } from "./shapeReader";
import { isDocumentedFreeEndpoint } from "./usablePrice";

interface PageBoundsEntry { max?: number; default?: number; no_grow?: string }
const BOUNDS = pageBounds as unknown as Record<string, PageBoundsEntry>;

export type PageSizeInput = CatalogEndpoint["inputs"][number];

/** The rows one call needs: `grow` is the size to reach; `cap` (a child stage with rows per parent) is the most one call may ever keep, else null. */
export interface PageNeed { grow: number; cap: number | null }

/** The optional page-size input that the planner's default paging pick strips from the first page; null for any other tool. */
export function pageSizeInputOf(endpoint: CatalogEndpoint): PageSizeInput | null {
  const cfg = missionPageOf(endpoint.id);
  let pick: string | null = null;
  if (cfg && endpoint.pagination?.includes(cfg.cursorParam) && endpoint.inputs.some((i) => i.name === cfg.cursorParam && i.type === cfg.cursorType)) pick = cfg.cursorParam;
  if (!pick && Array.isArray(endpoint.pagination)) pick = endpoint.pagination.find((p) => endpoint.inputs.some((i) => i.name === p)) ?? null;
  const input = pick ? endpoint.inputs.find((i) => i.name === pick) : undefined;
  if (!pick || !input || input.required === true) return null;
  if (pagingKind(endpoint, pick) !== "page_size" || isOrdinaryPagingInput(endpoint, pick)) return null;
  return input;
}

/**
 * Can this recipe REALLY be asked for a second page? Either the engine numbers the pages itself (run.ts `pageMode`), or the catalog's own example answer, read the way the gateway reads a live one, holds a next value that moved forward
 * and fits the input. Anything else counts as «no next page».
 */
export function reachesNextPage(endpoint: CatalogEndpoint, cursorParam: string | null, params: Record<string, unknown>): boolean {
  if (cursorParam === null) return false;
  if (cursorParam === "page" && !isOrdinaryPagingInput(endpoint, "page") && Number.isFinite(Number(params.page))) return true;
  const input = endpoint.inputs.find((i) => i.name === cursorParam);
  const example = endpoint.example_response_trimmed;
  if (!input || !example || mergedContractPaging(endpoint)?.style === "none") return false;
  if (input.type === "array" || input.type === "object" || input.type === "boolean") return false;
  const { reading } = buildShapeDigest(example, endpoint, { isReplay: true });
  const next = reading.nextCursor;
  // the example is the source's own last page («no more», no next token): the source does hand out a token when there is more, so a full page has a next one
  if (next === null && reading.hasMore === false) return input.type !== "integer" && input.type !== "number";
  // not a value to send back: none, a source that says there is no more, an address, or a yes/no flag some catalog paths point at
  if (next === null || reading.hasMore === false || reading.cursorKind === "url" || /^has_?(more|next)/i.test(reading.cursorPath?.split(".").pop() ?? "")) return false;
  // an answer that repeats the position that was sent (usually 0) is not a next page
  const request = endpoint.test_request as { queryParams?: Record<string, unknown>; body?: Record<string, unknown> } | null;
  const sent = request?.queryParams?.[cursorParam] ?? request?.body?.[cursorParam] ?? input.default ?? 0;
  if (Number.isFinite(Number(next))) return Number(next) > Number(sent);
  return input.type !== "integer" && input.type !== "number" && next !== String(sent);
}

const positive = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
};

export function pageBoundsOf(endpoint: CatalogEndpoint, input: PageSizeInput): { max: number | null; def: number | null; min: number; noGrow: boolean } {
  const extra = BOUNDS[endpoint.id] ?? {};
  const rows = endpoint.cost?.bill?.rows;
  const billed = rows && rows.path === input.name ? rows : null;
  const contract = mergedContractPaging(endpoint);
  const maxes = [
    positive(input.maximum),
    contract?.page_size_param === input.name ? positive(contract.max_page_size) : null,
    billed ? positive(billed.max) : null,
    positive(extra.max),
  ].filter((n): n is number => n !== null);
  return {
    max: maxes.length ? Math.min(...maxes) : null,
    def: (billed?.send ? positive(billed.default) : null) ?? positive(input.default) ?? positive(extra.default),
    min: positive(input.minimum) ?? 1,
    noGrow: Boolean(extra.no_grow),
  };
}

/** The size to send, or null: send nothing, the call stays as it is today. `more`: the recipe can really reach a second page (`reachesNextPage`). */
export function pageRowsFor(endpoint: CatalogEndpoint, input: PageSizeInput, need: PageNeed, catalog: TregCatalog, more: boolean): number | null {
  const cost = unitCost(endpoint, catalog);
  if (!cost && !isDocumentedFreeEndpoint(endpoint)) return null; // no price: a bigger page cannot be proven free
  const perRecord = cost?.unit === "record";
  const { max, def, min, noGrow } = pageBoundsOf(endpoint, input);
  if (noGrow || (max !== null && def !== null && max < def) || (max !== null && max < min)) return null;
  // Each row is paid, there is no fee per call, and a next page is reachable: small pages already reach the count and a bigger one only buys rows that may be thrown away.
  // Only here may a child call be trimmed too: where there is no next page, a row lost to a duplicate or a filter could not be asked for again.
  if (perRecord && !cost?.callFeeUsd && more) {
    return need.cap !== null && def !== null && def > 10 && need.cap < def ? Math.max(10, min, need.cap) : null;
  }
  if (need.grow <= 10 || max === null) return null;
  if (def === null && !perRecord) return null; // flat price, unknown default: the source's own page may be larger already
  const page = Math.max(min, Math.min(need.grow, max));
  if (!perRecord) return Math.max(def!, page); // flat price: never under today's page; the size is said even when it is the documented default
  return def !== null && page <= def ? null : page;
}

/**
 * DT-20261231-small-count-page: the input that moves what one call COSTS, the one the gateway prices (the field the bill counts rows on, else the first limit-named input). Wider than `pageSizeInputOf`, which only names the size the planner strips:
 * a tool with no next page still has a size that can be made smaller. Null: none, a list billed per item sent, or an input that is not a number.
 */
export function pricedSizeInputOf(endpoint: CatalogEndpoint): PageSizeInput | null {
  const rows = endpoint.cost?.bill?.rows;
  if (rows?.count === "items") return null;
  const input = rows
    ? endpoint.inputs.find((i) => i.name === rows.path) ?? ({ name: rows.path, type: "integer" } as PageSizeInput) // a nested field of the bill has no input of its own
    : endpoint.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));
  if (!input || /^(array|object|bool)/i.test(String(input.type ?? "")) || (input.enum?.length ?? 0) > 0) return null;
  return input;
}

/** The largest whole number in [min, max] whose cost is at most the limit, or 0. `cost` never falls as the number grows. */
export function largestWithin(cost: (n: number) => number, min: number, max: number, limit: number): number {
  const within = (n: number): boolean => cost(n) <= limit + 1e-9;
  if (min > max || !within(min)) return 0;
  let low = min;
  let high = max;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (within(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}
