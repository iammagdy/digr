import { readFileSync } from "node:fs";
import { applyPriceCorrections, loadTregPriceBaseline, PINNED_PRICE_IDS, type PriceCorrection, type TregCatalog } from "../../src/lib/treg/catalog";
import { applyPriceSync } from "../../src/lib/treg/priceSyncFile";

/**
 * DT-20261219-treg-undercharge-sweep: the catalog as origin/main bb6f1e7a loaded it (revision 9), rebuilt from that commit's data on this branch's code.
 * - `tests/fixtures/treg-price-sync-rev9.json` is origin/main's price_sync.json byte for byte (sha256 a422880f…).
 * - On main, blitzapi employee-finder and people.search were declared corrections (0.000495 -> 0.001 a record, D-0135); revision 10 moved them to the price sync, so they are re-applied here as main applied them.
 */
export const REV9_SYNC_FILE = "tests/fixtures/treg-price-sync-rev9.json";
export const REV9_SYNC_SHA256 = "a422880f6942be320a8b2ce164249d1dc4d3f1e66e4f1357c9aff3b73c9b3ef3";
const MOVED_FROM_CORRECTIONS: ReadonlyArray<PriceCorrection> = ["blitzapi.people.employee-finder", "blitzapi.people.search"].map((id) => ({
  id, why: "origin/main's declared correction (D-0135)", was: { unit: "record", usd: 0.000495 }, now: { unit: "record", usd: 0.001 },
}));

/** `syncText` replaces the revision-9 file (an older file of main, rebuilt from it), loaded the same way. */
export function rev9Catalog(syncText?: string): TregCatalog {
  const catalog = loadTregPriceBaseline();
  applyPriceCorrections(catalog, MOVED_FROM_CORRECTIONS);
  const file = JSON.parse(syncText ?? readFileSync(REV9_SYNC_FILE, "utf8"));
  applyPriceSync(catalog, file, new Set([...PINNED_PRICE_IDS, ...MOVED_FROM_CORRECTIONS.map((c) => c.id)]));
  return catalog;
}
