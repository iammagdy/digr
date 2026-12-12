import type { CatalogEndpoint, TregCatalog } from "./treg/catalog";
import { declaredRowUsd, unitCost } from "./modelPlanner/pricing";
import { priceMissionByCode } from "./agentMission/price";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "./missionPricing";
import { effectiveJobPointsCap } from "./jobPointsCap";
import { LIMIT_PARAM_NAMES } from "./treg/limitParamNames"; // A7: the one shared definition, no copy
import { VARIANT_OVERLAP_FACTOR } from "./agentMission/variantOverlap";
import { callUsdOf, isDocumentedFreeEndpoint, reliabilityOf } from "../../agent/src/llmPlanner/catalogView";

/**
 * THE PRICE OF A /services ROW (DT-20261204-free-route-price C1, D-0445): the numbers the plan card would show for the row's smallest request and its per-item rate, computed with the card's OWN function
 * (`priceMissionByCode`) from the catalog's own price of each route. No new formula: the page replays the card. SERVER ONLY (it reads the catalog and the agent's route ranking); never import it from a client file.
 */
const BAND = 1.15;
/** The gateway's default page size when an endpoint names none (agent/src/gateway.ts GATEWAY_DEFAULT_PAGE_ROWS); tests pin the equality. */
export const PAGE_DEFAULT_ROWS = 10;

/** The rows one call of the route returns, sized exactly as the gateway's `pageRowsOf` with no parameters asked. */
export const routePageRows = (e: CatalogEndpoint): number => {
  const input = e.inputs.find((i) => LIMIT_PARAM_NAMES.includes(i.name));
  const dflt = input ? Number(input.default) : NaN;
  const n = Number.isFinite(dflt) && dflt > 0 ? dflt : PAGE_DEFAULT_ROWS;
  return Math.max(1, Math.floor(input?.maximum ? Math.min(n, input.maximum) : n));
};

/** The cost of one delivered row of a route on a page of `rpp` rows for a request of `rows` (USD), as the planner's `stageCostPerRawRowUsd` takes it for a page that charged the catalog price (its declared basis included). */
const perRowUsd = (e: CatalogEndpoint, catalog: TregCatalog, rpp: number, rows?: number): number => {
  const uc = unitCost(e, catalog);
  if (!uc) throw new Error("unpriceable");
  return declaredRowUsd(e, uc, rpp, rows) * VARIANT_OVERLAP_FACTOR;
};
/** A page-priced route's page is the rows it was measured to give (DT-20261212-catalog-cost-drift PR-2, D-0549); any other route's is the gateway's page. */
const replayPageRows = (e: CatalogEndpoint): number => (e.cost?.page_priced === true && Number(e.cost.rows_per_page_measured) > 0 ? Number(e.cost.rows_per_page_measured) : routePageRows(e));

const cardMax = (rows: number, usd: number) => priceMissionByCode([{ rows, costPerRowUsd: usd, deliver: true }], { settings: DEFAULT_MISSION_PRICING_SETTINGS });

/** One paid route's replay: `n` = the card's maximum charge for ONE item on a one-item page; `r` = the per-item rate (100 items minus 1, over 99, on the route's own page size). */
export function routeReplay(e: CatalogEndpoint, catalog: TregCatalog): { n: number; overCap: boolean; r: number } {
  const one = cardMax(1, perRowUsd(e, catalog, 1, 1));
  const rpp = replayPageRows(e);
  const t1 = cardMax(1, perRowUsd(e, catalog, rpp, 1));
  const t100 = cardMax(100, perRowUsd(e, catalog, rpp, 100));
  return { n: one.maxChargePoints, overCap: one.overCap || one.reservePoints > effectiveJobPointsCap(), r: (t100.maxChargePoints - t1.maxChargePoints) / 99 };
}

export type RowPagePrice = { kind: "bound"; n: number; r: number } | { kind: "estimate"; n: number; r: number } | { kind: "over_cap" };

/** The per-item rate as the page shows it: one decimal from 1 up, two significant digits below. */
export const displayRate = (x: number): number => (x >= 1 ? Math.round(x * 10) / 10 : Number(x.toPrecision(2)));

/**
 * The page price of ONE non-listed row from the row's live endpoints.
 * - A FREE ROUTE (a documented-free endpoint of a capability the row's paid routes share, or only free ones): `bound`, the card's own free-only numbers (the smallest request has a ceiling; the rate is the sealed free unit).
 * - Otherwise the paid routes ranked as the planner ranks them (reliability, then call cost); a route over the one-request cap is dropped (none left: `over_cap`); the DEFAULT route is the first; when every route is within 15% of it the page shows the
 *   default's numbers, else the highest route's (an estimate: the final price is the plan's).
 */
export function rowPagePrice(endpoints: ReadonlyArray<CatalogEndpoint>, catalog: TregCatalog): RowPagePrice {
  const free = endpoints.filter((e) => isDocumentedFreeEndpoint(e));
  const paid = endpoints.filter((e) => !isDocumentedFreeEndpoint(e));
  const paidCaps = new Set(paid.map((e) => e.capability ?? ""));
  const freeRoute = free.some((e) => (e.capability ?? "") !== "" && (paid.length === 0 || paidCaps.has(e.capability ?? ""))) || (free.length > 0 && paid.length === 0);
  if (freeRoute) {
    const one = cardMax(1, 0);
    return { kind: "bound", n: one.maxChargePoints, r: displayRate((cardMax(100, 0).maxChargePoints - one.maxChargePoints) / 99) };
  }
  const ranked = [...paid].sort((a, b) => reliabilityOf(b) - reliabilityOf(a) || callUsdOf(a, catalog) - callUsdOf(b, catalog));
  const routes: Array<{ n: number; r: number }> = [];
  for (const e of ranked) {
    try {
      const x = routeReplay(e, catalog);
      if (!x.overCap) routes.push({ n: x.n, r: x.r });
    } catch { /* an unpriceable route is not offered */ }
  }
  if (routes.length === 0) return { kind: "over_cap" };
  const def = routes[0];
  const max = routes.reduce((a, b) => (b.n > a.n ? b : a));
  const shown = max.n > BAND * def.n ? max : def;
  return { kind: "estimate", n: shown.n, r: displayRate(shown.r) };
}
