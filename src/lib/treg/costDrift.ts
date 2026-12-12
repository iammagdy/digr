import { isDeepStrictEqual } from "node:util";
import { catalogInputFields } from "../agentMission/capabilities/providerDrift";
import { PER_RECORD_UNITS } from "../modelPlanner/pricing";
import type { CatalogEndpoint } from "./catalog";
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
  emptyBilled: EmptyBilled | undefined;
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
const text = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value.trim() : null;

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
  return {
    billing: billingClassOf(cost?.type ?? null, cost?.unit ?? null), type: cost?.type ?? null, unit: cost?.unit ?? null, usd: num(cost?.usd),
    size, omittedRows: omittedRowsOf(size), maxRows: maxRowsOf(size, reserve?.max ?? null),
    reserveRows: reserve,
    settleCount: raw && "settle" in raw ? text(record(record(raw.settle)?.count)?.path) : undefined,
    reportedCharge: raw && "reported_charge" in raw ? text(record(raw.reported_charge)?.path) : undefined,
    emptyBilled: emptyBilledOf(cost?.failed_or_empty_billed),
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
    emptyBilled: emptyBilledOf(cost?.failed_or_empty_billed),
  };
}

const perCall = (b: CostBasis): number | null =>
  b.usd === null || b.billing === null ? null : b.billing === "per_call" ? b.usd : b.maxRows !== null ? b.usd * b.maxRows : null;
const perRowAtMax = (b: CostBasis): number | null =>
  b.usd === null || b.billing === null ? null : b.billing === "per_row" ? b.usd : b.maxRows !== null ? b.usd / b.maxRows : null;
const rose = (before: number | null, after: number | null): boolean =>
  before !== null && after !== null && before > 0 && after > before * COST_RISE_FACTOR;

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
  // a per-row basis is compared per row only (its call price follows the page size, which is not drift); a per-call basis per call and per row at the largest page
  const costRose = stored.billing === "per_row" ? rose(perRowAtMax(stored), perRowAtMax(live)) : rose(perCall(stored), perCall(live)) || rose(perRowAtMax(stored), perRowAtMax(live));
  if (costRose) reasons.push("cost_rise");
  if (stored.billing === "per_call") {
    const bounds = (b: CostBasis) => [b.size?.name ?? null, b.size?.default ?? null, b.size?.minimum ?? null, b.size?.maximum ?? null, b.size?.enum ?? null, b.omittedRows];
    const reserveChanged = stored.reserveRows === undefined || live.reserveRows === undefined
      ? (unobserved.push("reserve_rows"), false)
      : !isDeepStrictEqual(stored.reserveRows, live.reserveRows);
    if (reserveChanged || !isDeepStrictEqual(bounds(stored), bounds(live))) reasons.push("limits_changed");
  }
  if (stored.emptyBilled === "free" && live.emptyBilled === "billed") reasons.push("empty_billed");
  if (stated("reported_charge", stored.reportedCharge, live.reportedCharge)) reasons.push("reported_charge_changed");
  if (stated("settle_count", stored.settleCount, live.settleCount)) reasons.push("settle_count_changed");

  return { verdict: reasons.length ? "drift" : unobserved.length ? "incomplete" : "proven_unchanged", reasons, unobserved };
}

export function costDriftOf(endpoint: CatalogEndpoint, live: Record<string, unknown>): CostDriftResult {
  const stored = storedCostBasis(endpoint);
  const observed = liveCostBasis(live);
  return { ...compareCostBasis(stored, observed), stored, live: observed };
}
