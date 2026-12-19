import priceSync from "../../../data/treg/price_sync.json";
import { billRequestCapUsd, billRowsOf, GATEWAY_DEFAULT_PAGE_ROWS, PER_CALL_UNITS, PER_RECORD_UNITS, sealBillRows, type CatalogBill } from "./billRows";
import { LIMIT_PARAM_NAMES } from "./limitParamNames";

/**
 * THE STAGE PATH'S DECLARED REQUEST CAP (DT-20261219-diffbot-facet-cap, Gate 1 P1-1), worker-safe: it reads ONLY the price-sync file (never the catalog snapshot, which the worker does not load).
 * No provider or endpoint id is named here.
 */

/** One request of an id whose price-sync bill declares `request_cap_x`: the params as sent (rows sealed), the estimate of THOSE rows, and the cap on the header. */
export interface CappedCall { params: Record<string, unknown>; estimateUsd: number; capUsd: number }

/** What a price-sync entry says it costs now. */
export type SyncNow = { unit?: string; usd?: number; bill?: CatalogBill };

let capped: Map<string, SyncNow> | null = null;

/** The price-sync entries whose bill declares a request cap and a positive price (read once), of any unit (DT-20261219-treg-undercharge-sweep C1): the estimate below branches like the gateway's, and a test compares the two for every entry. */
function cappedEntries(): Map<string, SyncNow> {
  if (capped) return capped;
  capped = new Map();
  for (const e of (priceSync as { entries?: Array<{ id: string; now?: SyncNow }> }).entries ?? []) {
    if (typeof e.now?.bill?.request_cap_x === "number" && typeof e.now.usd === "number" && e.now.usd > 0) capped.set(e.id, e.now);
  }
  return capped;
}

/** The first page-size input the request carries as a positive number (the stage path always sends its LIMIT input, clamped to the input maximum, like the gateway reads it). */
function firstLimitValue(params: Record<string, unknown>): number | null {
  for (const name of LIMIT_PARAM_NAMES) {
    const v = params[name];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.max(1, Math.floor(v));
  }
  return null;
}

/**
 * ONE CAPPED REQUEST FROM A PRICE-SYNC ENTRY (pure): the rows sealed like the gateway seals them, the estimate of the request sent and the cap on that estimate.
 * The estimate branches exactly like the gateway's (`estimateCallUsd` → `callEstimateUsd`, DT-20261219-treg-undercharge-sweep C1): a per-call unit is its price + the call fee; a per-record unit is its price × the rows
 * (the declared bill rows, else the page-size input sent, else the default page) in whole blocks + the call fee; any other unit is its flat price. Null when the entry declares no cap or no positive price.
 */
export function cappedCallFrom(now: SyncNow, params: Record<string, unknown>): CappedCall | null {
  if (!now.bill || !(typeof now.usd === "number" && now.usd > 0)) return null;
  const holder = { cost: { bill: now.bill } };
  const sent = sealBillRows(holder, params);
  const unit = String(now.unit ?? "").toLowerCase();
  const fee = typeof now.bill.call_fee_usd === "number" && now.bill.call_fee_usd > 0 ? now.bill.call_fee_usd : 0;
  let estimateUsd: number;
  if (PER_CALL_UNITS.has(unit)) estimateUsd = now.usd + fee;
  else if (PER_RECORD_UNITS.has(unit)) {
    const rows = Math.max(1, billRowsOf(holder, sent) ?? firstLimitValue(sent) ?? GATEWAY_DEFAULT_PAGE_ROWS);
    const block = typeof now.bill.block === "number" && now.bill.block > 1 ? now.bill.block : 1;
    estimateUsd = now.usd * (block > 1 ? Math.ceil(rows / block) * block : rows) + fee;
  } else estimateUsd = now.usd;
  estimateUsd = Math.max(estimateUsd, 0.000001);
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
