import { LIMIT_PARAM_NAMES } from "./limitParamNames";
/**
 * WHAT TREG BILLS AND HOLDS FOR ONE CALL, AS DATA (DT-20261218-treg-price-holds, D-0649). A price-sync entry may carry `now.bill`:
 *  - `rows`: the request field TREG reserves rows on (`path`, dot-separated, no location prefix), the rows it reserves when the field is absent (`default`), the most one call may ask (`max`),
 *    whether the gateway WRITES the rows it priced into the request when the field is absent (`send: true`), and whether the rows are the number of items of a list (`count: "items"`);
 *  - `block`: rows are billed in whole blocks of this many rows (a call of 3 rows pays 10 when the block is 10);
 *  - `call_fee_usd`: a fixed fee billed once per charged call, on top of the unit price;
 *  - `request_cap_x`: one request may carry at most this many times the call's own estimate (1 to 3); TREG refuses with a free 402 any call it would hold above that (a dearer rate the bill does not price).
 * The estimate, the hold header and the quote read these numbers (modelPlanner/pricing.ts `callEstimateUsd`, `declaredRowUsd`); the gateway seals the rows it priced into the request (`sealBillRows`).
 * No provider or endpoint id is named here.
 */

/** A catalog unit that is one record (moved here from modelPlanner/pricing.ts, which re-exports it, so the price-sync validator can read it without an import cycle). */
export const PER_RECORD_UNITS: ReadonlySet<string> = new Set(["record", "result", "row", "item", "post", "user", "ad", "review", "employee", "quota_row", "target"]);
/** A catalog unit that is one call. */
export const PER_CALL_UNITS: ReadonlySet<string> = new Set(["call", "page", "step"]);
/** The rows a per-record call is estimated at when neither a declared bill nor a page-size input says how many (the gateway's and the stage path's one constant; moved here from agent/src/gateway.ts, DT-20261219-treg-undercharge-sweep C1). */
export const GATEWAY_DEFAULT_PAGE_ROWS = 10;

export interface CatalogBillRows { path: string; default: number | null; max: number; send?: true; count?: "items"; floor?: false }
export interface CatalogBill { rows?: CatalogBillRows; block?: number; call_fee_usd?: number; request_cap_x?: number }

/** The largest `rows.max` and `block` an entry may declare. */
export const MAX_BILL_ROWS = 10_000;
/** A fee above ten unit prices (DFS per_result: 100x a record) is allowed up to this many USD, with sent rows only. */
export const MAX_CALL_FEE_USD = 0.15;
/** The largest `request_cap_x` a bill may declare (DT-20261219-diffbot-facet-cap). */
export const MAX_REQUEST_CAP_X = 3;
const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** The segments of a bill path, or null when the path is not a plain dotted name (a prototype segment is refused). */
export function billPathSegments(path: unknown): string[] | null {
  if (typeof path !== "string") return null;
  const segments = path.split(".");
  return segments.length <= 4 && segments.every((s) => /^[A-Za-z_]\w*$/.test(s) && !FORBIDDEN_SEGMENTS.has(s)) ? segments : null;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** The value at `segments`; `blocked` when a parent that is present is not a plain object (the request is never rewritten over it). */
function readPath(params: unknown, segments: string[]): { value: unknown; blocked: boolean } {
  let node: unknown = params;
  for (const key of segments) {
    if (node === undefined) return { value: undefined, blocked: false };
    if (!isPlainObject(node)) return { value: undefined, blocked: true };
    node = Object.prototype.hasOwnProperty.call(node, key) ? node[key] : undefined;
  }
  return { value: node, blocked: false };
}

export type BillHolder = { cost?: { bill?: CatalogBill } | null } | null | undefined;

/** The number of items in a counted list value (DT-20261219-treg-undercharge-sweep C4): an array's length, or the non-empty comma-separated parts of a string (TREG counts repeated or comma-separated values). An array element that holds commas counts one. */
export function itemCount(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") return value.split(",").map((s) => s.trim()).filter(Boolean).length;
  return 0;
}

/**
 * THE ROWS TREG RESERVES FOR THIS REQUEST: the rows asked at `bill.rows.path` (a whole number, at most `max`), else `default`; for `count: "items"` the length of the list there, at most `max`.
 * The most (`max`) when the request cannot be read (a list absent or empty, no default, a parent that is not an object). Null: the endpoint declares no billed rows.
 */
export function billRowsOf(endpoint: BillHolder, params: Record<string, unknown>): number | null {
  const rows = endpoint?.cost?.bill?.rows;
  if (!rows) return null;
  const segments = billPathSegments(rows.path);
  if (!segments) return rows.max;
  const { value, blocked } = readPath(params, segments);
  if (blocked) return rows.max;
  if (rows.count === "items") { const n = itemCount(value); return n > 0 ? Math.min(n, rows.max) : rows.max; }
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  const asked = Number.isFinite(n) && n >= 1 ? Math.floor(n) : rows.default;
  return asked === null ? rows.max : Math.max(1, Math.min(asked, rows.max));
}

/** A `count: "items"` list longer than `max` (Gate 1 P2-3): TREG bills the whole list, so the call is refused rather than estimated at `max`. */
export function billItemsOverMax(endpoint: BillHolder, params: Record<string, unknown>): boolean {
  const n = billItemsCount(endpoint, params);
  return n !== null && n > endpoint!.cost!.bill!.rows!.max;
}

/** The items of a `count: "items"` list in this request (an array, or a comma-separated string; DT-20261219-treg-undercharge-sweep C3/C4). Null when the bill counts no list. Used for the count-only reject trace: no raw value. */
export function billItemsCount(endpoint: BillHolder, params: Record<string, unknown>): number | null {
  const rows = endpoint?.cost?.bill?.rows;
  const segments = rows?.count === "items" ? billPathSegments(rows.path) : null;
  if (!rows || !segments) return null;
  return itemCount(readPath(params, segments).value);
}

/**
 * THE SEAL: the request TREG receives asks exactly the rows the estimate priced. A value given is rewritten as that whole number (clamped to `max`); an absent value is written only when the entry says `send`.
 * Never over a parent that is not a plain object (the request is left as it is and the estimate prices `max`), never for a list count. Returns a new object; the given one is not changed.
 * A null or empty value that is not sent is DROPPED from the copy (DT-20261219-treg-undercharge-sweep C2), so TREG reads it as absent (its own default), never as null.
 */
export function sealBillRows(endpoint: BillHolder, params: Record<string, unknown>): Record<string, unknown> {
  const rows = endpoint?.cost?.bill?.rows;
  if (!rows || rows.count === "items") return params;
  const segments = billPathSegments(rows.path);
  if (!segments) return params;
  const { value, blocked } = readPath(params, segments);
  if (blocked) return params;
  const absent = value === undefined || value === null || value === "";
  const sealed = billRowsOf(endpoint, params)!;
  const drop = absent && rows.send !== true && value !== undefined;
  if (!drop && (absent ? rows.send !== true : value === sealed)) return params;
  const out: Record<string, unknown> = { ...params };
  let node = out;
  for (const key of segments.slice(0, -1)) {
    const child = node[key];
    const copy: Record<string, unknown> = child === undefined ? {} : { ...(child as Record<string, unknown>) };
    node[key] = copy;
    node = copy;
  }
  if (drop) delete node[segments[segments.length - 1]];
  else node[segments[segments.length - 1]] = sealed;
  return out;
}

const isWhole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const onlyKeys = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

/**
 * What is wrong with a declared bill, or null when it fits: known fields only; a plain dotted path; `max` 1..10000; `default` null or 1..max; `send` true or absent; `count` "items" or absent
 * (a list count has no default and is never sent); a path that is written (`send`) or counted must start at an input of the endpoint; `block` 2..10000 and only with rows; `call_fee_usd` an exact amount, at most ten unit prices; above that only with sent rows (`send`), at most `usd x max` and at most `MAX_CALL_FEE_USD` (DT-20261223-DFS-PER-RESULT: DataForSEO per_result fees are 10x to 100x an item).
 */
export function billProblem(bill: unknown, usd: number, inputNames: ReadonlySet<string>, exactUsd: (v: unknown) => number | null): string | null {
  if (!isPlainObject(bill) || !onlyKeys(bill, ["rows", "block", "call_fee_usd", "request_cap_x"])) return "bill";
  const { rows, block, call_fee_usd: fee, request_cap_x: capX } = bill;
  if (rows === undefined && block === undefined && fee === undefined && capX === undefined) return "empty bill";
  if (rows !== undefined) {
    if (!isPlainObject(rows) || !onlyKeys(rows, ["path", "default", "max", "send", "count", "floor"])) return "bill rows";
    const segments = billPathSegments(rows.path);
    if (!segments) return "bill path";
    if (rows.floor !== undefined && !(rows.floor === false && rows.send === true && LIMIT_PARAM_NAMES.includes(segments[segments.length - 1]))) return "bill floor";
    if (!isWhole(rows.max, 1, MAX_BILL_ROWS)) return "bill max";
    if (rows.default !== null && !isWhole(rows.default, 1, rows.max)) return "bill default";
    if (rows.send !== undefined && rows.send !== true) return "bill send";
    if (rows.count !== undefined && rows.count !== "items") return "bill count";
    if (rows.count === "items" && (rows.default !== null || rows.send !== undefined)) return "bill list count";
    if (rows.send === true && rows.default === null) return "bill send without default";
    if ((rows.send === true || rows.count === "items") && !inputNames.has(segments[0])) return "bill path is not an input";
  }
  if (block !== undefined && (rows === undefined || !isWhole(block, 2, MAX_BILL_ROWS))) return "bill block";
  if (fee !== undefined) {
    // a fee above ten unit prices is allowed only with declared sent rows, at most the price of a full page (usd x max) and at most MAX_CALL_FEE_USD
    const maxRows = isPlainObject(rows) && (rows.send === true || rows.count === "items") && typeof rows.max === "number" ? rows.max : 0;
    const wide = maxRows > 0 && (fee as number) <= MAX_CALL_FEE_USD && (fee as number) <= usd * maxRows;
    if (exactUsd(fee) === null || ((fee as number) > usd * 10 && !wide)) return "bill fee";
  }
  if (capX !== undefined) {
    // DT-20261219-diffbot-facet-cap (Gate 1 P2-1): two decimals compared with a tolerance (1.1 and 1.15 are not exact in binary)
    if (!(typeof capX === "number" && Number.isFinite(capX) && capX >= 1 && capX <= MAX_REQUEST_CAP_X && Math.abs(capX * 100 - Math.round(capX * 100)) < 1e-9)) return "bill request cap";
    // the cap is a ratio of the estimate of the rows SENT (DT-20261219-treg-undercharge-sweep C1): no rows (one call), sealed rows or a counted list; rows neither sent nor counted are refused
    if (isPlainObject(rows) && rows.send !== true && rows.count !== "items") return "bill request cap";
  }
  return null;
}

/**
 * THE MOST ONE REQUEST MAY CARRY when the bill declares `request_cap_x` (DT-20261219-diffbot-facet-cap): that many times the call's own estimate, rounded UP to the micro-dollar. A dearer rate TREG holds above it gets a free 402.
 * Null when the bill declares none, or the estimate is not positive. No provider or endpoint id is named here.
 */
export function billRequestCapUsd(endpoint: BillHolder, estimateUsd: number): number | null {
  const x = endpoint?.cost?.bill?.request_cap_x;
  const est = Number(estimateUsd);
  if (typeof x !== "number" || !(x >= 1) || !(est > 0) || !Number.isFinite(est)) return null;
  return Math.ceil(Number((est * x * 1e6).toFixed(3))) / 1e6;
}
