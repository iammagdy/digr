import { loadTregCatalog, PINNED_PRICE_IDS, SYNCED_PRICE_IDS } from "../treg/catalog";
import { CATALOG_PRICE_REV } from "../treg/priceRev";
import type { PricedPlan } from "./plan";

/**
 * AN UNAPPROVED CARD QUOTED ON A STORED PRICE THAT WAS WRONG (DT-20261119-11 D7). A plan keeps the price it was quoted with; a card built before a catalog price correction and not yet approved would be approved at the old (too low) price. The price of every plan carries
 * the catalog price revision it was made under (`price.pricedUnder`): a plan made under an older revision (or before the revision existed) that reads a corrected endpoint is refused at approval with `plan_changed`, before anything is reserved or charged, and the
 * customer asks again for a fresh price. A regenerated card carries the current revision, so it is never refused. Jobs already approved keep their total: they never go through approval again.
 */
/**
 * EVERY ENDPOINT A STORED CARD DEPENDS ON: each stage's own source, its recipe and the recipe's next tools, and every finder, verifier, validator, company-phone search, alternate and profile lookup of its
 * contact steps (the ones its per-person price was computed from). Read from the stored plan only.
 */
export function planEndpointIds(plan: Pick<PricedPlan, "stages" | "contact_steps">): string[] {
  const ids = new Set<string>();
  const add = (id: unknown) => { if (typeof id === "string" && id !== "") ids.add(id); };
  for (const st of plan.stages ?? []) {
    add(st.endpoint_id);
    add(st.engine?.endpoint_id);
    for (const a of st.engine?.alternatives ?? []) add(a?.endpoint_id);
  }
  for (const step of plan.contact_steps ?? []) {
    for (const list of [step.finders, step.verifiers, step.validators, step.company_phone, step.alternates, step.profile_lookup]) for (const f of list ?? []) add(f?.id);
  }
  return [...ids];
}

/**
 * A CARD THAT STILL DEPENDS ON A WITHDRAWN ENDPOINT (DT-20261203-treg-ce-v2, D-0427). A withdrawal changes no rate, so the catalog price revision stays; but a card planned before it may still carry the
 * withdrawn tool, its price included. The gateway refuses that tool at run time, while the approved unit rate would still carry its cost: such a card is refused at approval with `plan_changed`, before any
 * quote, hold or reserve, whatever revision it was priced under. The withdrawn set is the catalog's own (price_sync.json `withdrawn`, the set `isSellable` reads): no id is named here.
 */
export function planUsesWithdrawnEndpoint(plan: Pick<PricedPlan, "stages" | "contact_steps">, withdrawn: ReadonlySet<string> = loadTregCatalog().withdrawnIds ?? new Set()): boolean {
  if (withdrawn.size === 0) return false;
  return planEndpointIds(plan).some((id) => withdrawn.has(id));
}

export function planNeedsRequote(plan: Pick<PricedPlan, "stages" | "price" | "contact_steps">): boolean {
  if (planUsesWithdrawnEndpoint(plan)) return true;
  if ((plan.price?.pricedUnder ?? 0) >= CATALOG_PRICE_REV) return false;
  return plan.stages.some((st) => [st.endpoint_id, st.engine?.endpoint_id, ...(st.engine?.alternatives ?? []).map((a) => a.endpoint_id)].some((id) => typeof id === "string" && (PINNED_PRICE_IDS.has(id) || SYNCED_PRICE_IDS.has(id))));
}
