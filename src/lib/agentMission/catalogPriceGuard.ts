import { DECLARED_PRICE_CORRECTIONS, isSellable, loadTregCatalog, PINNED_PRICE_IDS, SYNCED_PRICE_IDS, SYNCED_PRICE_SINCE, type PriceCorrection, type SyncedPriceSince, type TregCatalog } from "../treg/catalog";
import type { PricedPlan, PricedStage } from "./plan";
import { blockedEndpointReason } from "../treg/blockList";
import { jobPollIdsOf, sealJobSize } from "../treg/asyncJobs";
import { inputMissing } from "../treg/requiredInputs";
import { hasUsablePrice } from "../treg/usablePrice";
import { billItemsOverMax } from "../treg/billRows";
import { declaredEnumViolation } from "../treg/inputEnums";
import { sessionRestriction } from "./sources";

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

/**
 * THE RULE OF REVISIONS 1 TO 3, FROZEN (DT-20261119-11 D7 … DT-20261208-crawl4ai-fix): a card priced under a revision below 3 (or before revisions existed) whose stage, recipe or alternative reads a pinned or synced endpoint is re-quoted.
 * From revision 4 on, a correction says which revision it took effect in (`sinceRev`) and only the cards that depend on what it changed are re-quoted (DT-20261212-r6-oldpath, Gate 1 r1 P0-2): an unrelated revision-3 card approves as before.
 */
export const LEGACY_GLOBAL_PRICE_REV = 3;

const sinceByCatalog = new WeakMap<TregCatalog, ReadonlyMap<string, number>>();
/**
 * WHAT CHANGED PRICE IN WHICH REVISION: every corrected endpoint with its `sinceRev`, and every routed endpoint whose price is read from a corrected sibling (a routed price is the dearest sibling's, modelPlanner/pricing.ts `unitCost`),
 * at the newest revision among those siblings. Read from the correction data and the catalog's own sibling lists: no id is named here.
 * DT-20261218-treg-price-holds (Gate 1 P1-1): a price-sync entry that carries `sinceRev` counts the same way (its endpoint, and every routed endpoint whose dearest sibling price moved with it).
 */
export function priceChangedSince(catalog: TregCatalog = loadTregCatalog(), corrections: ReadonlyArray<PriceCorrection> = DECLARED_PRICE_CORRECTIONS, synced: ReadonlyArray<SyncedPriceSince> = SYNCED_PRICE_SINCE): ReadonlyMap<string, number> {
  const useCache = corrections === DECLARED_PRICE_CORRECTIONS && synced === SYNCED_PRICE_SINCE;
  const hit = useCache ? sinceByCatalog.get(catalog) : undefined;
  if (hit) return hit;
  const since = new Map<string, number>();
  const wasUsd = new Map<string, number | null>();
  for (const c of corrections) if (typeof c.sinceRev === "number") { since.set(c.id, Math.max(since.get(c.id) ?? 0, c.sinceRev)); wasUsd.set(c.id, c.was.usd); }
  for (const e of synced) { since.set(e.id, Math.max(since.get(e.id) ?? 0, e.sinceRev)); wasUsd.set(e.id, e.wasUsd); }
  if (wasUsd.size > 0) {
    const usdOf = (id: string, before: boolean): number => { const v = before && wasUsd.has(id) ? wasUsd.get(id) : catalog.byId.get(id)?.cost?.usd; return typeof v === "number" && v > 0 ? v : 0; };
    for (const e of catalog.endpoints) {
      if (e.kind !== "routed") continue;
      const corrected = (e.siblings ?? []).filter((id) => wasUsd.has(id));
      if (corrected.length === 0) continue;
      // the routed price is the dearest of its own and its siblings' (pricing.ts unitCost): re-quote only when that number moved
      const worst = (before: boolean) => Math.max(usdOf(e.id, before), ...(e.siblings ?? []).filter((id) => before || !catalog.retiredIds?.has(id)).map((id) => usdOf(id, before)));
      if (worst(true) === worst(false)) continue;
      since.set(e.id, Math.max(since.get(e.id) ?? 0, ...corrected.map((id) => since.get(id) ?? 0)));
    }
  }
  if (useCache) sinceByCatalog.set(catalog, since);
  return since;
}

export function planNeedsRequote(plan: Pick<PricedPlan, "stages" | "price" | "contact_steps">, catalog: TregCatalog = loadTregCatalog()): boolean {
  if (planUsesWithdrawnEndpoint(plan, catalog.withdrawnIds ?? new Set())) return true;
  const under = plan.price?.pricedUnder ?? 0;
  if (under < LEGACY_GLOBAL_PRICE_REV && plan.stages.some((st) => [st.endpoint_id, st.engine?.endpoint_id, ...(st.engine?.alternatives ?? []).map((a) => a.endpoint_id)].some((id) => typeof id === "string" && (PINNED_PRICE_IDS.has(id) || SYNCED_PRICE_IDS.has(id))))) return true;
  const since = priceChangedSince(catalog);
  return planEndpointIds(plan).some((id) => (since.get(id) ?? 0) > under);
}

/** May the gateway call this tool at all? Its own admission checks, read from the catalog data (agent/src/gateway.ts): no id and no provider is named here. */
export function toolCanBeCalled(id: string, catalog: TregCatalog = loadTregCatalog()): boolean {
  const endpoint = catalog.byId.get(id);
  if (!endpoint || blockedEndpointReason(id, endpoint.scope ?? null) !== null || jobPollIdsOf(catalog).has(id)) return false;
  return isSellable(id, catalog) && hasUsablePrice(endpoint, catalog);
}

/**
 * A stage with a sealed recipe whose stored inputs can never satisfy the tool: a required input is absent or blank in every way the engine calls it. Filled at run time and therefore not counted as missing: a job's size
 * (the approved count), the field bound from the parent row (any one of the binding's fields) and the other bound fields. The page or cursor input is NOT filled on the first call.
 */
function lacksRequiredInput(stage: PricedStage, catalog: TregCatalog): boolean {
  const engine = stage.engine;
  if (!engine || engine.funded_recipe_version !== undefined || stage.execution_funding !== undefined) return false;
  const endpoint = catalog.byId.get(engine.endpoint_id);
  if (!endpoint) return false;
  const binding = engine.parent_binding;
  const bound = new Set((binding?.also ?? []).map((a) => a.param));
  const oneOf = binding ? [binding.param, ...(binding.fallbacks ?? []).map((f) => f.param)] : [null];
  const calls = engine.sources?.map((s) => s.params) ?? [engine.params];
  return calls.some((stored) => {
    const params = sealJobSize(endpoint, stored, stage.planned_rows);
    const missing = endpoint.inputs.filter((i) => i.required && !bound.has(i.name) && inputMissing(params[i.name])).map((i) => i.name);
    return !oneOf.some((p) => missing.every((name) => name === p));
  });
}

/** THE GATEWAY WOULD REFUSE EVERY CALL OF THIS STORED STEP ON ITS VALUES (agent/src/gateway.ts: the same three checks), so nothing is ever sent. A bound step gets its values from the parent row at run time: its login rule is not judged. */
function refusedOnValues(stage: PricedStage, catalog: TregCatalog): boolean {
  const engine = stage.engine;
  if (!engine || engine.funded_recipe_version !== undefined || stage.execution_funding !== undefined) return false;
  const endpoint = catalog.byId.get(engine.endpoint_id);
  if (!endpoint) return false;
  const calls = engine.sources?.length ? engine.sources.map((s) => s.params) : [engine.params];
  return calls.every((stored) => {
    const params = sealJobSize(endpoint, stored, stage.planned_rows);
    return declaredEnumViolation(endpoint.id, params) !== null || billItemsOverMax(endpoint, params)
      || (!engine.parent_binding && sessionRestriction(endpoint.id, params) !== null);
  });
}

/**
 * A CARD THAT CAN NO LONGER RUN (DT-20261230-held-card-guard): the tool of a stage was held or withdrawn from sale after the card was made, its stored step lacks a required input, or a contact step has no
 * search tool left. Such a card is never approved: refused before any quote, hold or reserve. A held ALTERNATE or one of several contact tools is skipped by the run and keeps the card. An id the catalog does not
 * know is not judged here (the catalog never drops an id: a retired one is marked, not removed). Read for UNAPPROVED cards only: a running mission is not stopped by this (its held calls are refused by the gateway
 * and its points released).
 */
export function planCannotRun(plan: Pick<PricedPlan, "stages" | "contact_steps">, catalog: TregCatalog = loadTregCatalog()): boolean {
  const gone = (id: string): boolean => catalog.byId.has(id) && !toolCanBeCalled(id, catalog);
  if ((plan.stages ?? []).some((stage) => gone(stage.engine?.endpoint_id ?? stage.endpoint_id) || lacksRequiredInput(stage, catalog) || refusedOnValues(stage, catalog))) return true;
  return (plan.contact_steps ?? []).some((step) => {
    const searches = [...(step.finders ?? []), ...(step.alternates ?? []), ...(step.company_phone ?? [])];
    return searches.length > 0 && searches.every((f) => gone(f.id));
  });
}

/** The «not available» line applies: the card cannot run and its price is not the reason. A withdrawn or repriced card keeps today's price line. */
export function planToolUnavailable(plan: Pick<PricedPlan, "stages" | "price" | "contact_steps">, catalog: TregCatalog = loadTregCatalog()): boolean {
  return !planNeedsRequote(plan, catalog) && planCannotRun(plan, catalog);
}
