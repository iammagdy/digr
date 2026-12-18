import type { TregCatalog } from "./catalog";
import { billProblem, PER_CALL_UNITS, PER_RECORD_UNITS, type CatalogBill } from "./billRows";

export const SYNC_BOUNDS = { maxRisePct: 200, maxFallPct: 50 } as const;
/** DT-20261216-treg-hold-header: the largest per-call hold a price-sync entry may carry (USD), the owner gate's single-operation limit. */
export const MAX_HOLD_USD = 1;

export interface PriceSyncTuple { unit: string | null; usd: number | null }
export interface PriceSyncEntry {
  id: string;
  was: PriceSyncTuple;
  now?: { unit: string; usd: number; hold_usd?: number; bill?: CatalogBill };
  withdrawn?: true;
  since: string;
  /** DT-20261218-treg-price-holds (Gate 1 P1-1): the catalog price revision this entry's change took effect in; an unapproved card priced under an older revision that reads this endpoint is re-quoted (catalogPriceGuard.ts). */
  sinceRev?: number;
}
export interface PriceSyncFile { revision: number; entries: PriceSyncEntry[] }

export function priceNanos(usd: unknown): number | null {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0 || usd > 1000) return null;
  const nanos = Math.round(usd * 1e9);
  // Compare back in USD to avoid rejecting a decimal because the multiplication rounded.
  return nanos > 0 && nanos / 1e9 === usd ? nanos : null;
}

export function priceSyncTuple(cost: { unit: string | null; usd: number | null } | null): PriceSyncTuple {
  return { unit: cost?.unit ?? null, usd: cost?.usd ?? null };
}

/** A hold is optional; when present it is an exact positive USD amount, above the price of one call and at most `MAX_HOLD_USD`. */
export const holdFits = (now: { usd: number; hold_usd?: unknown }): boolean =>
  now.hold_usd === undefined || (priceNanos(now.hold_usd) !== null && (now.hold_usd as number) > now.usd && (now.hold_usd as number) <= MAX_HOLD_USD);

const invalid = (detail: string): never => { throw new Error(`invalid price sync: ${detail}`); };

export function validatePriceSyncFile(data: unknown, baseline: TregCatalog, pinned: ReadonlySet<string>): PriceSyncFile {
  const file = data as PriceSyncFile | null;
  if (!file || !Number.isSafeInteger(file.revision) || file.revision < 1 || !Array.isArray(file.entries)) return invalid("invalid header");
  let previousId = "";
  for (const entry of file.entries) {
    if (!entry || typeof entry.id !== "string" || entry.id <= previousId) return invalid("entries must be sorted and unique");
    previousId = entry.id;
    const endpoint = baseline.byId.get(entry.id);
    if (!endpoint || endpoint.kind !== "direct" || pinned.has(entry.id) || baseline.writeIds.has(entry.id)) return invalid(`ineligible endpoint ${entry.id}`);
    const was = priceSyncTuple(endpoint.cost);
    if (!entry.was || was.unit !== entry.was.unit || was.usd !== entry.was.usd) return invalid(`baseline differs for ${entry.id}`);
    if (typeof entry.since !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.since)) return invalid(`invalid date for ${entry.id}`);
    if (entry.withdrawn !== undefined && entry.withdrawn !== true) return invalid(`invalid withdrawal for ${entry.id}`);
    if (entry.now === undefined && entry.withdrawn === true) continue;
    if (entry.sinceRev !== undefined && !(Number.isSafeInteger(entry.sinceRev) && entry.sinceRev >= 1 && entry.sinceRev <= file.revision)) return invalid(`invalid revision for ${entry.id}`);
    if (!entry.now || !was.unit || !priceNanos(was.usd) || !priceNanos(entry.now.usd)) return invalid(`invalid rate for ${entry.id}`);
    // D-0649: the unit may change only from a per-call unit to a per-record unit, and only with the rows TREG bills declared (bill.rows)
    if (entry.now.unit !== was.unit && !(PER_CALL_UNITS.has(was.unit) && PER_RECORD_UNITS.has(entry.now.unit) && entry.now.bill?.rows !== undefined)) return invalid(`invalid rate for ${entry.id}`);
    if (!holdFits(entry.now)) return invalid(`invalid hold for ${entry.id}`);
    if (entry.now.bill !== undefined) {
      const problem = billProblem(entry.now.bill, entry.now.usd, new Set(endpoint.inputs.map((i) => i.name)), priceNanos);
      if (problem) return invalid(`invalid ${problem} for ${entry.id}`);
    }
  }
  return file;
}

/** Validate every entry against the unmodified baseline before changing any endpoint. */
export function applyPriceSync(catalog: TregCatalog, data: unknown, pinned: ReadonlySet<string>): PriceSyncFile {
  const file = validatePriceSyncFile(data, catalog, pinned);
  const withdrawnIds = new Set<string>();
  for (const entry of file.entries) {
    const endpoint = catalog.byId.get(entry.id)!;
    if (entry.now && endpoint.cost) {
      endpoint.cost = { ...endpoint.cost, unit: entry.now.unit, usd: entry.now.usd, ...(entry.now.hold_usd !== undefined ? { hold_usd: entry.now.hold_usd } : {}), ...(entry.now.bill !== undefined ? { bill: entry.now.bill } : {}) };
    }
    if (entry.withdrawn) withdrawnIds.add(entry.id);
  }
  catalog.withdrawnIds = withdrawnIds;
  return file;
}
