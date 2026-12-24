import { isDeepStrictEqual } from "node:util";
import { catalogInputFields } from "../agentMission/capabilities/providerDrift";
import { PER_RECORD_UNITS, callEstimateUsd, declaredRequestCapUsd, unitCost, type CallCost } from "../modelPlanner/pricing";
import { tregCallBoundUsd } from "../server/spendGate/bounds";
import { billRequestCapUsd, billRowsOf } from "./billRows";
import { holdUsdOf, type CatalogEndpoint, type TregCatalog } from "./catalog";
import { LIMIT_PARAM_NAMES } from "./limitParamNames";

/**
 * DT-20261212-catalog-cost-drift F2 (D-0545 / D-0555): THE NORMALIZED COST BASIS of a stored catalog endpoint and of TREG's live answer for it, and their comparison. REPORT ONLY: nothing here changes a stored price, a route,
 * a quote or an approval. `sync-prices` lists every compared endpoint as `drift` (the stored basis no longer describes how the call is billed), `proven_unchanged` (every compared field observed on both sides and equal) or
 * `incomplete` (a compared field is not stated on one side: never counted as unchanged). No endpoint id or provider name is named here.
 */

/** The rows a call returns when the size input is omitted: the gateway's own rule (`agent/src/gateway.ts` pageRowsOf, pinned by a test). */
export const OMITTED_SIZE_DEFAULT_ROWS = 10;
/** A rise of the cost per call or per row (at the largest page) above this factor is drift. */
export const COST_RISE_FACTOR = 1.25;

export type BillingClass = "per_call" | "per_row";
export type EmptyBilled = "billed" | "free";

export interface SizeBounds {
  name: string;
  default: unknown;
  minimum: unknown;
  maximum: unknown;
  enum: unknown;
}

export interface CostBasis {
  billing: BillingClass | null;
  type: string | null;
  unit: string | null;
  usd: number | null;
  /** The size input the gateway reads (a page-size name, or the reserve's row parameter); null when the endpoint has none. */
  size: SizeBounds | null;
  /** The rows a call returns when no size is sent (gateway rule). */
  omittedRows: number;
  /** The most rows one call may return: the size maximum, else the reserve maximum; null when unbounded or unstated. */
  maxRows: number | null;
  /** `undefined` = this side does not state it; `null` = stated as absent. */
  reserveRows: { param: string | null; max: number | null } | null | undefined;
  settleCount: string | null | undefined;
  reportedCharge: string | null | undefined;
  /** Live only: the unit TREG states for its reported charge (`cost.reported_charge.unit`, e.g. "usd" or "credit"); `undefined` when not stated. Never serialized. */
  reportedChargeUnit?: string;
  emptyBilled: EmptyBilled | undefined;
  /**
   * DT-20261218-treg-drift-nightly (D-0649 Phase 2): HOW ONE CALL IS HELD AND BILLED. Stored: read only from the declared bill (`cost.bill`), `undefined` when the endpoint declares none. Live: TREG's `per`, `call_fee`,
   * `reserve.rows` (or a priced list `table[].times`) and `worst_case`, converted to USD. `undefined` = this side does not state it. These fields never make a row `incomplete`: they add report-only reasons.
   */
  hold: HoldBasis;
  /**
   * DT-20261222-drift-detector (D-0743): the inputs the rise comparison needs, never serialized. Live: the published default and minimum unit rates (`cost.usd_default` / `cost.usd_min`). Stored: the result-list path that stands in
   * for a missing settle count (`listPath`), the declared hold (`declaredHoldUsd`), the gross per-unit upper bound the request cap gives (`capPerUnitUsd`) and whether the hold strictly lifted that cap (`holdRaisedCap`).
   */
  tierDefaultUsd?: number | null;
  tierMinUsd?: number | null;
  listPath?: string | null;
  declaredHoldUsd?: number;
  capPerUnitUsd?: number | null;
  holdRaisedCap?: boolean;
}

export interface HoldBasis {
  /** Rows are billed in whole blocks of this many rows (1 = no block). Live: TREG's `per`, read as a block only where it reserves rows. */
  block: number | undefined;
  /** The fixed fee billed once per charged call, USD. Live: `undefined` when TREG states no `call_fee` (absent, null or unconvertible). */
  callFeeUsd: number | undefined;
  /** The rows reserved when the request does not send the rows field. */
  reserveDefault: number | null | undefined;
  /** The most rows one call may reserve. */
  reserveMax: number | null | undefined;
  /** The request field the rows are read from (dotted, no location prefix); null = no rows field. */
  reserveParam: string | null | undefined;
  /** Stored only: the gateway writes the priced rows into a request that sends none (`bill.rows.send`), or the rows are a list's length (`count: "items"`). */
  reserveSent: boolean | undefined;
  /** Live only: the worst-case hold of one call, USD. */
  worstCaseUsd: number | null | undefined;
  /** Live only: the USD of one billed unit of the default request (`usd_default`, else `usd`; one list item, `usd_min`, on a priced list). */
  unitUsd: number | null | undefined;
  /** Stored only: what our estimate (or the declared hold, when higher) covers for one call of the request the gateway sends by default, USD. */
  estimateUsd: number | null | undefined;
}

/**
 * DT-20261219-batch3-p2-cleanup (#899 doc section 6 follow-up, report only): ONE live entry whose published `usd` is above its `usd_default` (TREG can hold or bill a dearer rate than the default request), while our bill declares no
 * `request_cap_x` (so nothing refuses that dearer rate for free). Read from the structured fields only: no word, no id and no provider is named. It never changes a verdict, a reason, a price or a cap.
 */
export interface DearerRateRow { id: string; usd: number; usd_default: number }
export function dearerRateWithoutCap(id: string, live: Record<string, unknown>, bill: { request_cap_x?: unknown } | null | undefined): DearerRateRow | null {
  const cost = record(live.cost);
  const usd = num(cost?.usd);
  const usdDefault = num(cost?.usd_default);
  if (usd === null || usdDefault === null || !(usdDefault > 0) || !(usd - usdDefault > usdDefault * 1e-9)) return null;
  if (typeof bill?.request_cap_x === "number") return null;
  return { id, usd, usd_default: usdDefault };
}

export type DriftVerdict = "drift" | "proven_unchanged" | "incomplete";

export interface CostDriftResult {
  verdict: DriftVerdict;
  /** Why the basis drifted (empty unless `drift`). */
  reasons: string[];
  /** The compared fields one side does not state (the reason a row is `incomplete`; listed for a `drift` row too). */
  unobserved: string[];
  stored: CostBasis;
  live: CostBasis;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const num = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
/** A nonnegative finite rate, else null (a negative or nonfinite tier is not a rate). */
const rate = (value: unknown): number | null => { const n = num(value); return n !== null && n >= 0 ? n : null; };
const text = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value.trim() : null;
/** The stored result-list path, when it can stand in for a missing settle count: nonempty and not the snapshot's `NOT FOUND` sentinel (`root` is valid). */
const usableListPath = (value: unknown): string | null => { const path = text(value); return path !== null && path !== "NOT FOUND" ? path : null; };

export function billingClassOf(type: string | null, unit: string | null): BillingClass | null {
  if (!type && !unit) return null;
  if (String(type ?? "").toLowerCase() === "per_result") return "per_row";
  if (unit && PER_RECORD_UNITS.has(unit.toLowerCase())) return "per_row";
  return "per_call";
}

/** The catalog's own words on a failed or empty call, read only from the structured field: «not billed …» / «… free» → free; «billed …» → billed; anything else is not stated. */
export function emptyBilledOf(value: unknown): EmptyBilled | undefined {
  const t = text(value)?.toLowerCase();
  if (!t) return undefined;
  if (/\bnot billed\b|\bfree\b|\bno charge\b/.test(t)) return "free";
  if (/\bbilled\b|\bcharged\b/.test(t)) return "billed";
  return undefined;
}

/** The gateway's omitted-size rule on any list of size inputs. */
export function omittedRowsOf(size: SizeBounds | null): number {
  const dflt = Number(size?.default);
  const n = Number.isFinite(dflt) && dflt > 0 ? dflt : OMITTED_SIZE_DEFAULT_ROWS;
  const max = num(size?.maximum);
  return Math.max(1, Math.floor(max ? Math.min(n, max) : n));
}

function maxRowsOf(size: SizeBounds | null, reserveMax: number | null): number | null {
  const max = num(size?.maximum);
  if (max !== null && max > 0) return max;
  return reserveMax !== null && reserveMax > 0 ? reserveMax : null;
}

function reserveOf(cost: Record<string, unknown> | null): { param: string | null; max: number | null } | null {
  const rows = record(record(cost?.reserve)?.rows);
  return rows ? { param: text(rows.param), max: num(rows.max) } : null;
}

/** A request field without its location prefix (`body.`, `query.`, `queryParams.`). */
const fieldPath = (value: unknown): string | null => text(value)?.replace(/^(body|query|queryParams)\./, "") ?? null;
/** A lookup that never loads a catalog: a direct endpoint's unit cost reads only its own price. */
const NO_CATALOG = { byId: new Map() } as unknown as TregCatalog;
const NOT_STATED: HoldBasis = { block: undefined, callFeeUsd: undefined, reserveDefault: undefined, reserveMax: undefined, reserveParam: undefined, reserveSent: undefined, worstCaseUsd: undefined, unitUsd: undefined, estimateUsd: undefined };

/** The direct unit cost and the rows of the request the gateway sends when the plan asks none: the sealed rows, else the omitted-size rows of a per-record unit, else one call. */
function storedUnitOf(endpoint: CatalogEndpoint, omittedRows: number): { uc: CallCost | null; rows: number } {
  const uc = endpoint.kind === "direct" ? unitCost(endpoint, NO_CATALOG) : null;
  const rows = billRowsOf(endpoint, {}) ?? (uc?.unit === "record" ? omittedRows : 1);
  return { uc, rows };
}

/** Our side: the declared bill, and the estimate of the request the gateway sends when the plan asks no rows (the sealed default). */
function storedHoldOf(endpoint: CatalogEndpoint, uc: CallCost | null, rows: number): HoldBasis {
  const estimate = uc ? Math.max(callEstimateUsd(uc, rows), holdUsdOf(endpoint)) : null;
  const bill = endpoint.cost?.bill;
  if (!bill) return { ...NOT_STATED, estimateUsd: estimate };
  return {
    block: bill.block ?? 1, callFeeUsd: bill.call_fee_usd ?? 0,
    reserveDefault: bill.rows ? bill.rows.default : undefined, reserveMax: bill.rows ? bill.rows.max : undefined, reserveParam: bill.rows ? bill.rows.path : undefined,
    reserveSent: bill.rows ? bill.rows.send === true || bill.rows.count === "items" : undefined, worstCaseUsd: undefined, unitUsd: undefined, estimateUsd: estimate,
  };
}

/**
 * THE GROSS PER-UNIT UPPER BOUND OF THE STORED BASIS (D-0743, report only). The request cap is the tighter of the declared `max_call_usd` and the declared `request_cap_x` times the call estimate, never below the gateway's own bound,
 * lifted by the declared hold when the hold is higher. It is divided back to the compared unit: one call, or the whole billed rows of a record basis (at least one, whole blocks). Null when the endpoint declares no cap, its unit or quantity
 * is unknown, the billing class does not match the unit, or the rows are a variable item count with no sealed default. Never written; only compared.
 */
function storedCapOf(endpoint: CatalogEndpoint, uc: CallCost | null, rows: number, declaredHoldUsd: number): { capPerUnitUsd: number | null; holdRaisedCap: boolean } {
  const none = { capPerUnitUsd: null, holdRaisedCap: false };
  if (!uc || !(uc.usd > 0) || !Number.isFinite(uc.usd)) return none;
  if (!Number.isFinite(rows) || rows < 1) return none;
  if (endpoint.cost?.bill?.rows?.count === "items") return none;
  const cls = billingClassOf(endpoint.cost?.type ?? null, endpoint.cost?.unit ?? null);
  if (cls === null || cls !== (uc.unit === "call" ? "per_call" : "per_row")) return none;
  const E = Math.max(callEstimateUsd(uc, rows), 0.000001);
  const caps = [declaredRequestCapUsd(endpoint), billRequestCapUsd(endpoint, E)].filter((cap): cap is number => typeof cap === "number" && cap > 0 && Number.isFinite(cap));
  if (caps.length === 0) return none;
  const B = Math.max(Math.min(...caps), tregCallBoundUsd(E));
  const C = Math.max(B, declaredHoldUsd);
  const divisor = uc.unit === "call" ? 1 : Math.max(1, uc.blockRows ? Math.ceil(rows / uc.blockRows) * uc.blockRows : rows);
  return { capPerUnitUsd: C / divisor, holdRaisedCap: C > B };
}

/** TREG's side: its block, fee, rows reserve (or priced list) and worst case, in USD. */
function liveHoldOf(cost: Record<string, unknown> | null): HoldBasis {
  if (!cost) return NOT_STATED;
  const value = num(cost.value);
  const usd = num(cost.usd);
  const per = num(cost.per);
  // the catalog prices `value` currency units for `per` units, and `usd` is ONE unit: one currency unit is usd × per / value USD
  const toUsd = (amount: number | null): number | null =>
    amount === null ? null : text(cost.currency)?.toUpperCase() === "USD" ? amount : value && usd && value > 0 ? amount * usd * (per && per > 0 ? per : 1) / value : null;
  const rows = record(record(cost.reserve)?.rows);
  const table = Array.isArray(cost.table) ? cost.table.map(record).find((t) => text(t?.times)) : undefined;
  const dflt = rows ? record(rows.default) ? num(record(rows.default)!.value) : num(rows.default) : null;
  const maxes = rows ? [num(rows.max), num(rows.platform_max)].filter((m): m is number => m !== null && m > 0) : [];
  return {
    block: per !== null && per >= 1 ? Math.floor(per) : undefined,
    // DT-20261219-batch3-p2-cleanup (drift G2 P2-3): a live answer with NO `call_fee` does not state a fee: `undefined` (nothing compared), never 0. A stated 0 is compared as 0.
    callFeeUsd: toUsd(num(cost.call_fee)) ?? undefined,
    reserveDefault: rows ? dflt : table ? null : undefined,
    reserveMax: rows ? (maxes.length ? Math.min(...maxes) : null) : table ? null : undefined,
    reserveParam: rows ? fieldPath(rows.param) : table ? fieldPath(table!.times) : null,
    reserveSent: undefined,
    worstCaseUsd: "worst_case" in cost ? toUsd(num(cost.worst_case)) : null,
    unitUsd: (table && !rows ? num(cost.usd_min) : null) ?? num(cost.usd_default) ?? usd,
    estimateUsd: undefined,
  };
}

/** The size input the gateway reads (`pageRowsOf`: the first input named like a page size). */
function sizeFrom(inputs: ReadonlyArray<{ name: string; default: unknown; minimum: unknown; maximum: unknown; enum: unknown }>): SizeBounds | null {
  const found = inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));
  return found ? { name: found.name, default: found.default ?? null, minimum: found.minimum ?? null, maximum: found.maximum ?? null, enum: found.enum ?? null } : null;
}

/** The stored basis (the effective snapshot entry). The snapshot schema has no reserve, settle or reported-charge field: when the entry does not carry one it is NOT STATED (`undefined`), never assumed absent. */
export function storedCostBasis(endpoint: CatalogEndpoint): CostBasis {
  const cost = endpoint.cost;
  const raw = record(cost);
  const reserve = raw && "reserve" in raw ? reserveOf(raw) : undefined;
  const size = sizeFrom(endpoint.inputs.map((i) => ({ name: i.name, default: i.default, minimum: i.minimum, maximum: i.maximum, enum: i.enum })));
  const omittedRows = omittedRowsOf(size);
  const { uc, rows } = storedUnitOf(endpoint, omittedRows);
  const declaredHoldUsd = holdUsdOf(endpoint);
  const { capPerUnitUsd, holdRaisedCap } = storedCapOf(endpoint, uc, rows, declaredHoldUsd);
  return {
    billing: billingClassOf(cost?.type ?? null, cost?.unit ?? null), type: cost?.type ?? null, unit: cost?.unit ?? null, usd: num(cost?.usd),
    size, omittedRows, maxRows: maxRowsOf(size, reserve?.max ?? null),
    reserveRows: reserve,
    settleCount: raw?.settle !== undefined ? text(record(record(raw.settle)?.count)?.path) : undefined,
    reportedCharge: raw && "reported_charge" in raw ? text(record(raw.reported_charge)?.path) : undefined,
    emptyBilled: emptyBilledOf(cost?.failed_or_empty_billed),
    hold: storedHoldOf(endpoint, uc, rows),
    listPath: usableListPath(endpoint.list_path),
    declaredHoldUsd, capPerUnitUsd, holdRaisedCap,
  };
}

/** TREG's live `/catalog/endpoints/{id}` endpoint object. Its reserve, settle and reported charge sit inside `cost`; a field the answer leaves out is stated as absent, except the empty-call rule (not stated unless structured). */
export function liveCostBasis(live: Record<string, unknown>): CostBasis {
  const cost = record(live.cost);
  const reserve = reserveOf(cost);
  const inputs = catalogInputFields(live.input).map(([, name, spec]) => {
    const f = record(spec) ?? {};
    return { name, default: f.default ?? null, minimum: f.min ?? null, maximum: f.max ?? null, enum: f.enum ?? null };
  });
  const size = sizeFrom(inputs);
  const type = text(cost?.type);
  const unit = text(cost?.unit);
  return {
    billing: billingClassOf(type, unit), type, unit, usd: num(cost?.usd),
    size, omittedRows: omittedRowsOf(size), maxRows: maxRowsOf(size, reserve?.max ?? null),
    reserveRows: reserve,
    settleCount: text(record(record(cost?.settle)?.count)?.path),
    reportedCharge: text(record(cost?.reported_charge)?.path),
    reportedChargeUnit: text(record(cost?.reported_charge)?.unit) ?? undefined,
    emptyBilled: emptyBilledOf(cost?.failed_or_empty_billed),
    hold: liveHoldOf(cost),
    tierDefaultUsd: rate(cost?.usd_default), tierMinUsd: rate(cost?.usd_min),
  };
}

/** A small tolerance for USD compared after a currency conversion (a tenth of a micro-dollar). */
const USD_EPSILON = 1e-7;
const samePrice = (ours: number | null, theirs: number | null | undefined): boolean =>
  typeof ours === "number" && typeof theirs === "number" && ours > 0 && Math.abs(ours - theirs) <= ours * 1e-9;

/**
 * TREG'S HOLD FOR THE REQUEST THE GATEWAY SENDS BY DEFAULT (USD), from the live basis: the units it reserves (the rows we send on the field it reads; else its own default; 1 unit with no rows field), in whole blocks, times
 * the unit price, plus the call fee; at least the published worst case. Null when the live side does not state a price, or reserves rows it states no default for and we send none.
 */
export function liveHoldUsd(stored: HoldBasis, live: HoldBasis): number | null {
  if (live.unitUsd === null || live.unitUsd === undefined) return null;
  let units = 1;
  if (live.reserveParam) {
    const ours = stored.reserveParam === live.reserveParam;
    const sent = ours && stored.reserveSent === true ? stored.reserveDefault ?? stored.reserveMax ?? null : null;
    const asked = sent ?? live.reserveDefault ?? (ours ? stored.reserveDefault ?? null : null);
    if (asked === null || asked === undefined) return null;
    units = asked;
  }
  // `per` is a block only on a reserved rows field (elsewhere it is the price's denominator: «5 USD per 1000 calls»)
  const block = live.reserveParam && live.block && live.block > 1 ? live.block : 1;
  const hold = live.unitUsd * Math.ceil(units / block) * block + (live.callFeeUsd ?? 0);
  return Math.max(hold, live.worstCaseUsd ?? 0);
}

/**
 * THE HOLD REASONS (DT-20261218-treg-drift-nightly, report only). On an endpoint with a declared bill: the block of a reserved rows field changed; the call fee changed; TREG reserves more rows by default than we price on a field we do not send
 * (the default rose); TREG's row maximum fell below ours; TREG reads the rows from another field. On any endpoint, when none of these (nor an earlier reason) explains it: TREG's hold for our default request is above
 * what our estimate covers, compared only at the same unit price (a new price is the price sync's own row, and `cost_rise` above its factor). A side that does not state a field compares nothing for it.
 */
export function holdDriftReasons(storedBasis: CostBasis, liveBasis: CostBasis, earlier: readonly string[] = []): string[] {
  const stored = storedBasis.hold;
  const live = liveBasis.hold;
  const reasons: string[] = [];
  const rowsCompared = stored.reserveParam !== undefined && live.reserveParam !== undefined && live.reserveParam !== null;
  if (rowsCompared && stored.block !== undefined && (live.block ?? 1) !== stored.block) reasons.push("block_changed");
  if (stored.callFeeUsd !== undefined && live.callFeeUsd !== undefined && Math.abs(stored.callFeeUsd - live.callFeeUsd) > USD_EPSILON) reasons.push("fee_changed");
  if (rowsCompared && stored.reserveParam === live.reserveParam && stored.reserveSent === false && typeof stored.reserveDefault === "number" && typeof live.reserveDefault === "number" && live.reserveDefault > stored.reserveDefault) reasons.push("reserve_default_above_sent");
  if (rowsCompared && typeof stored.reserveMax === "number" && typeof live.reserveMax === "number" && live.reserveMax < stored.reserveMax) reasons.push("reserve_max_below_ours");
  if (rowsCompared && stored.reserveParam !== live.reserveParam) reasons.push("reserve_param_changed");
  if (reasons.length === 0 && earlier.length === 0 && samePrice(storedBasis.usd, live.unitUsd)) {
    const hold = liveHoldUsd(stored, live);
    if (hold !== null && typeof stored.estimateUsd === "number" && hold > stored.estimateUsd + USD_EPSILON) reasons.push("hold_above_estimate");
  }
  return reasons;
}

const perCall = (b: CostBasis): number | null =>
  b.usd === null || b.billing === null ? null : b.billing === "per_call" ? b.usd : b.maxRows !== null ? b.usd * b.maxRows : null;
const perRowAtMax = (b: CostBasis): number | null =>
  b.usd === null || b.billing === null ? null : b.billing === "per_row" ? b.usd : b.maxRows !== null ? b.usd / b.maxRows : null;
const rose = (before: number | null, after: number | null): boolean =>
  before !== null && after !== null && before > 0 && after > before * COST_RISE_FACTOR;
/** DT-20261222-drift-detector (D-0743): the rate a rise is measured on. The first valid nonnegative finite published default, else the minimum, else the legacy scalar `usd`. Null when none is stated. */
const selectedRate = (b: CostBasis): number | null => rate(b.tierDefaultUsd) ?? rate(b.tierMinUsd) ?? rate(b.usd);

/**
 * THE COMPARISON. Drift when: the billing class changed; the cost per call or per row at the largest page rose above `COST_RISE_FACTOR`; for a PER-CALL stored basis, any effective row bound changed (size default, minimum,
 * maximum or enum, the reserve's row parameter or maximum, the omitted-size rows), since the per-row price divides the call price by those rows (at the same call price a maximum of 1 → 100 makes the row 100× cheaper);
 * a failed or empty call became billed; the reported charge or the settle count changed. A per-row basis whose bounds change is not drift (its cost per row is unchanged). A renamed unit in the same class at the same
 * price is not drift.
 */
export function compareCostBasis(stored: CostBasis, live: CostBasis): Omit<CostDriftResult, "stored" | "live"> {
  const reasons: string[] = [];
  const unobserved: string[] = [];
  if (stored.billing === null || live.billing === null) unobserved.push("billing");
  if (stored.usd === null || live.usd === null) unobserved.push("usd");
  if (stored.emptyBilled === undefined || live.emptyBilled === undefined) unobserved.push("empty_billed");
  // a field neither side states is unobserved; stated on one side only (e.g. a reported charge that appeared) it is a change
  const stated = (field: string, a: unknown, b: unknown): boolean => {
    if ((a === undefined || a === null) && (b === undefined || b === null)) {
      if (a === undefined || b === undefined) unobserved.push(field);
      return false;
    }
    return !isDeepStrictEqual(a ?? null, b ?? null);
  };

  if (stored.billing && live.billing && stored.billing !== live.billing) reasons.push("billing_class_changed");
  // DT-20261222-drift-detector (D-0743): compare the STORED rate with the published tier (default, else minimum, else the legacy scalar), clipped to the positive normalized stored cap when both bases bill the same class. The narrow
  // matched-ceiling case — both per call, a positive stored rate, an explicit hold above it that lifted a declared cap, a stated reported charge, the raw price above the hold, and both live tiers equal to the hold — compares the hold: it
  // already covers the published rate, so it is not a rise. It never suppresses the independent reasons (limits, charge, settle, fee) and never touches the caller's objects.
  const hold = stored.declaredHoldUsd;
  const matchedCeiling = stored.billing === "per_call" && live.billing === "per_call"
    && typeof stored.usd === "number" && stored.usd > 0
    && typeof hold === "number" && hold > stored.usd
    && stored.holdRaisedCap === true
    && typeof live.reportedCharge === "string" && live.reportedCharge !== ""
    && typeof live.usd === "number" && live.usd > hold
    && samePrice(hold, live.tierDefaultUsd) && samePrice(hold, live.tierMinUsd);
  const cap = typeof stored.capPerUnitUsd === "number" && stored.capPerUnitUsd > 0 ? stored.capPerUnitUsd : null;
  const liveRate = selectedRate(live);
  const comparable = stored.billing !== null && stored.billing === live.billing;
  const riseStored: CostBasis = { ...stored, usd: matchedCeiling && typeof hold === "number" ? hold : stored.usd };
  const riseLive: CostBasis = { ...live, usd: liveRate !== null && cap !== null && comparable ? Math.min(liveRate, cap) : liveRate };
  // a per-row basis is compared per row only (its call price follows the page size, which is not drift); a per-call basis per call and per row at the largest page
  const costRose = stored.billing === "per_row" ? rose(perRowAtMax(riseStored), perRowAtMax(riseLive)) : rose(perCall(riseStored), perCall(riseLive)) || rose(perRowAtMax(riseStored), perRowAtMax(riseLive));
  if (costRose) reasons.push("cost_rise");
  if (stored.billing === "per_call") {
    const bounds = (b: CostBasis) => [b.size?.name ?? null, b.size?.default ?? null, b.size?.minimum ?? null, b.size?.maximum ?? null, b.size?.enum ?? null, b.omittedRows];
    const reserveChanged = stored.reserveRows === undefined || live.reserveRows === undefined
      ? (unobserved.push("reserve_rows"), false)
      : !isDeepStrictEqual(stored.reserveRows, live.reserveRows);
    if (reserveChanged || !isDeepStrictEqual(bounds(stored), bounds(live))) reasons.push("limits_changed");
  }
  if (stored.emptyBilled === "free" && live.emptyBilled === "billed") reasons.push("empty_billed");
  // DT-20261224-drift-noise-money: a charge path the LIVE side publishes and the stored basis never stated (`undefined`: the snapshot schema has no such field, 3280 of 3281 endpoints) is a field we do not read, not a change: it is unobserved.
  // A stored path (the gateway READS it, reportedCharge.ts) or a stored explicit null still compares exactly as before.
  if (stored.reportedCharge === undefined && typeof live.reportedCharge === "string" && live.reportedCharge !== "") unobserved.push("reported_charge");
  else if (stated("reported_charge", stored.reportedCharge, live.reportedCharge)) reasons.push("reported_charge_changed");
  // the gateway reads a stored path as USD (no conversion): TREG stating any other unit for that path is a mis-bill waiting to happen
  if (typeof stored.reportedCharge === "string" && stored.reportedCharge !== "") {
    if (live.reportedChargeUnit === undefined) unobserved.push("reported_charge_unit");
    else if (live.reportedChargeUnit.toLowerCase() !== "usd") reasons.push("reported_charge_not_usd");
  }
  // DT-20261222-drift-detector (D-0743): when ONLY the stored settle count is missing, the stored result-list path is the evidence. A stated count or a stated null still wins over it; a missing live path stays unobserved.
  const storedSettle = stored.settleCount === undefined && typeof live.settleCount === "string" && live.settleCount !== "" && typeof stored.listPath === "string" && stored.listPath !== ""
    ? stored.listPath
    : stored.settleCount;
  // DT-20261224-drift-noise-money: neither a stored settle count nor a usable stored list path, beside a live path: nothing we read or state, so it is unobserved (no runtime code reads a settle count)
  if (storedSettle === undefined && typeof live.settleCount === "string" && live.settleCount !== "") unobserved.push("settle_count");
  else if (stated("settle_count", storedSettle, live.settleCount)) reasons.push("settle_count_changed");
  // DT-20261218-treg-drift-nightly: the hold reasons, after the others (a reason above explains a higher hold); they never add an unobserved field
  if (stored.hold && live.hold) reasons.push(...holdDriftReasons(stored, live, reasons));

  return { verdict: reasons.length ? "drift" : unobserved.length ? "incomplete" : "proven_unchanged", reasons, unobserved };
}

export function costDriftOf(endpoint: CatalogEndpoint, live: Record<string, unknown>): CostDriftResult {
  const stored = storedCostBasis(endpoint);
  const observed = liveCostBasis(live);
  return { ...compareCostBasis(stored, observed), stored, live: observed };
}
