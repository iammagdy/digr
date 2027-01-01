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
// OPS-TREG-price-rev13 A1 (D-0781, HoCR Gate 1 G1-r1: accepted as a derived effect): a routed id is priced at its WORST sibling, so a sync may move a routed estimate. Such a move is declared here with its exact
// before and after values; every other routed estimate must still be unchanged by a sync. OPS-TREG-price-rev17 (D-0838): the Findymail finder credit is back at its baseline, so treg.people.phone.find no longer
// moves (its rev13 entry is gone); treg.web.map moves 0.005 -> 0.002, because every map sibling is now at most 0.002.
// DT-20261229-PRICE-REV18 (D-0982): two LinkedIn routed estimates follow their worst sibling up to TREG's live price.
// DT-20261230-TREG-DRIFT: revision 19 lowers three routed estimates because TREG retired their dearest sibling.
const DECLARED_ROUTED_MOVES: Readonly<Record<string, { from: number; to: number }>> = { "treg.web.map": { from: 0.005, to: 0.002 }, "treg.linkedin.post.detail": { from: 0.004, to: 0.008 }, "treg.linkedin.user.posts": { from: 0.02952, to: 0.05 }, "treg.linkedin.post.comments": { from: 0.02952, to: 0.004 }, "treg.linkedin.post.reactions": { from: 0.02952, to: 0.004 }, "treg.tiktok.search.users": { from: 0.01476, to: 0.00188 }, "treg.companies.jobs.search": { from: 0.04, to: 0.025 }, "treg.companies.news": { from: 0.04, to: 0.02 } };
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
