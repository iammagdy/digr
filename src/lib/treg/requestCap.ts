import priceSync from "../../../data/treg/price_sync.json";
import { billRequestCapUsd, billRowsOf, sealBillRows, type CatalogBill } from "./billRows";

/**
 * THE STAGE PATH'S DECLARED REQUEST CAP (DT-20261219-diffbot-facet-cap, Gate 1 P1-1), worker-safe: it reads ONLY the price-sync file (never the catalog snapshot, which the worker does not load).
 * No provider or endpoint id is named here.
 */

/** One request of an id whose price-sync bill declares `request_cap_x`: the params as sent (rows sealed), the estimate of THOSE rows, and the cap on the header. */
export interface CappedCall { params: Record<string, unknown>; estimateUsd: number; capUsd: number }

/** What a price-sync entry says it costs now. */
export type SyncNow = { unit?: string; usd?: number; bill?: CatalogBill };

let capped: Map<string, SyncNow> | null = null;

/** The price-sync entries whose bill declares a request cap (read once). Only per-record entries: the test that compares this estimate with the gateway's fails if a capped entry has another unit. */
function cappedEntries(): Map<string, SyncNow> {
  if (capped) return capped;
  capped = new Map();
  for (const e of (priceSync as { entries?: Array<{ id: string; now?: SyncNow }> }).entries ?? []) {
    if (typeof e.now?.bill?.request_cap_x === "number" && e.now.unit === "record" && typeof e.now.usd === "number" && e.now.usd > 0) capped.set(e.id, e.now);
  }
  return capped;
}

/**
 * ONE CAPPED REQUEST FROM A PRICE-SYNC ENTRY (pure): the rows sealed like the gateway seals them, the estimate of the rows sent (usd × rows in whole blocks + the call fee) and the cap on that estimate.
 * Null when the entry declares no cap, no billed rows, or no positive per-record price.
 */
export function cappedCallFrom(now: SyncNow, params: Record<string, unknown>): CappedCall | null {
  if (!now.bill || now.unit !== "record" || !(typeof now.usd === "number" && now.usd > 0)) return null;
  const holder = { cost: { bill: now.bill } };
  const sent = sealBillRows(holder, params);
  const rows = billRowsOf(holder, sent);
  if (rows === null) return null;
  const block = typeof now.bill.block === "number" && now.bill.block > 1 ? now.bill.block : 1;
  const estimateUsd = now.usd * Math.ceil(rows / block) * block + (now.bill.call_fee_usd ?? 0);
  const capUsd = billRequestCapUsd(holder, estimateUsd);
  return capUsd === null ? null : { params: sent, estimateUsd, capUsd };
}

/**
 * THE STAGE PATH'S CAPPED REQUEST: for an id whose bill declares `request_cap_x`, the estimate AND the cap come from the rows actually sent (never the step's 10-row estimate).
 * Null for every other id: its stage call is unchanged.
 */
export function cappedCallOf(endpointId: string, params: Record<string, unknown>): CappedCall | null {
  const now = cappedEntries().get(endpointId);
  return now ? cappedCallFrom(now, params) : null;
}

/** For tests: forgets what was read. */
export function clearCappedEntries(): void { capped = null; }
