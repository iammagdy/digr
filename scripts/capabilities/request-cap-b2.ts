#!/usr/bin/env tsx
/**
 * DT-20261219-treg-undercharge-sweep (D-0654, Phase B2; HoCR G1 r2 P2-2): THE CAP-ONLY ENTRIES, rebuilt from data. Every candidate in the frozen hold fixture
 * (tests/fixtures/treg-undercharge-holds.json: TREG's public cost metadata, the ids whose bill TREG reports or settles by usage) gets `bill.request_cap_x: 1.2` with its price UNCHANGED
 * and no `sinceRev` (no card is re-quoted) when ALL of these hold, else it stays as today (watch-only):
 *   - a direct, sellable, unpinned endpoint that is not a write action, with a known unit and a positive exact price, no request cap yet;
 *   - no declared minimum call (`min_call_usd`) and no declared hold above 1.2 x the price (CTO O-CODE r1, G1 r2 P1-B: those paths would refuse a normal call);
 *   - TREG's hold at every swept request size is at most 1.2 x our estimate of that request (no normal call is newly refused, D-0652);
 *   - the bill with the cap passes the price-sync validator (`billProblem`, G1 r2 P1-A).
 * No provider or endpoint id is named here. Offline: no network, no key, no paid call.
 *
 *   npx tsx scripts/capabilities/request-cap-b2.ts           prints the entries (JSON)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { billProblem, PER_CALL_UNITS, PER_RECORD_UNITS, type CatalogBill } from "../../src/lib/treg/billRows";
import { loadTregCatalog, PINNED_PRICE_IDS, type TregCatalog } from "../../src/lib/treg/catalog";
import { priceNanos, type PriceSyncEntry } from "../../src/lib/treg/priceSyncFile";

export const B2_REQUEST_CAP_X = 1.2;
export const B2_SINCE = "2026-12-19";

export interface HoldFixture { source: string; candidates: Record<string, { flags: string[]; cells: Array<[string, number, number | string]> }> }

/**
 * The cap-only entries for `catalog` (the catalog as served BEFORE these entries: corrections and the other price-sync entries applied) and the price-sync entries it already has (`existing`):
 * a new entry for an id without one, or the existing entry with `request_cap_x` added to its `now.bill`. Sorted by id.
 */
export function capOnlyEntries(catalog: TregCatalog, existing: ReadonlyArray<PriceSyncEntry>, fixture: HoldFixture, pinned: ReadonlySet<string>): PriceSyncEntry[] {
  const have = new Map(existing.map((e) => [e.id, e]));
  const out: PriceSyncEntry[] = [];
  for (const id of Object.keys(fixture.candidates).sort()) {
    const e = catalog.byId.get(id);
    const cost = e?.cost;
    if (!e || !cost || e.kind !== "direct" || pinned.has(id) || catalog.writeIds.has(id) || catalog.withdrawnIds?.has(id)) continue;
    const unit = cost.unit ?? "";
    const usd = cost.usd;
    if (!(PER_RECORD_UNITS.has(unit) || PER_CALL_UNITS.has(unit)) || priceNanos(usd) === null) continue;
    const bill = cost.bill as CatalogBill | undefined;
    if (bill?.request_cap_x !== undefined) continue;
    if (typeof cost.min_call_usd === "number" && cost.min_call_usd > 0) continue;
    if (typeof cost.hold_usd === "number" && cost.hold_usd > B2_REQUEST_CAP_X * (usd as number) + 1e-12) continue;
    const cells = fixture.candidates[id].cells.filter((c): c is [string, number, number] => typeof c[2] === "number");
    if (cells.length === 0 || cells.some(([, est, hold]) => hold > B2_REQUEST_CAP_X * est + 1e-9)) continue;
    const capped: CatalogBill = { ...(bill ?? {}), request_cap_x: B2_REQUEST_CAP_X };
    if (billProblem(capped, usd as number, new Set(e.inputs.map((i) => i.name)), priceNanos) !== null) continue;
    const prior = have.get(id);
    if (prior) {
      if (!prior.now) continue;
      out.push({ ...prior, now: { ...prior.now, bill: { ...(prior.now.bill ?? {}), request_cap_x: B2_REQUEST_CAP_X } } });
    } else {
      out.push({ id, was: { unit, usd: usd as number }, now: { unit, usd: usd as number, bill: capped }, since: B2_SINCE });
    }
  }
  return out;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const HOLD_FIXTURE_PATH = path.join(ROOT, "tests/fixtures/treg-undercharge-holds.json");
export const readHoldFixture = (): HoldFixture => JSON.parse(readFileSync(HOLD_FIXTURE_PATH, "utf-8"));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sync = JSON.parse(readFileSync(path.join(ROOT, "data/treg/price_sync.json"), "utf-8")) as { entries: PriceSyncEntry[] };
  const catalog = loadTregCatalog();
  process.stdout.write(JSON.stringify(capOnlyEntries(catalog, sync.entries, readHoldFixture(), PINNED_PRICE_IDS), null, 1) + "\n");
}
