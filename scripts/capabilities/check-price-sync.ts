import path from "node:path";
import { isSellable, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS } from "../../src/lib/treg/catalog";
import { unitCost } from "../../src/lib/modelPlanner/pricing";

const dir = process.argv[2];
if (!dir) throw new Error("expected a catalog directory");
const baseline = loadTregPriceBaseline({ dir });
const catalog = loadTregCatalog({ dir, syncFile: path.join(dir, "price_sync.json") });
for (const id of PINNED_PRICE_IDS) {
  if (catalog.byId.get(id)?.cost?.usd !== baseline.byId.get(id)?.cost?.usd) throw new Error(`changed pinned price: ${id}`);
}
// OPS-TREG-price-rev13 A1 (D-0781, HoCR Gate 1 G1-r1: accepted as a derived effect): a routed id is priced at its WORST sibling, so ONE routed estimate moves when the Findymail finder credit moves
// (treg.people.phone.find 0.25 -> 0.49, sibling findymail.search.phone). It is declared here with its exact before and after values; every other routed estimate must still be unchanged by a sync.
const DECLARED_ROUTED_MOVES: Readonly<Record<string, { from: number; to: number }>> = { "treg.people.phone.find": { from: 0.25, to: 0.49 } };
for (const endpoint of baseline.endpoints) {
  if (endpoint.kind !== "routed") continue;
  const current = catalog.byId.get(endpoint.id)!;
  const before = unitCost(endpoint, baseline);
  const after = unitCost(current, catalog);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    const declared = DECLARED_ROUTED_MOVES[endpoint.id];
    const exact = declared !== undefined && before?.usd === declared.from && after?.usd === declared.to && before.basis === "routed_worst_sibling" && after.basis === "routed_worst_sibling" && before.unit === after.unit;
    if (!exact) throw new Error(`changed routed estimate: ${endpoint.id}`);
  }
}
for (const id of catalog.withdrawnIds ?? []) {
  if (isSellable(id, catalog)) throw new Error(`withdrawal is still sellable: ${id}`);
}
