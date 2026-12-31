import { endpointCostUsd, type CatalogEndpoint, type TregCatalog } from "./catalog";
import { PER_CALL_UNITS, PER_RECORD_UNITS, unitCost } from "../modelPlanner/pricing";

const hasSupportedUnit = (e: CatalogEndpoint): boolean => {
  const u = String(e.cost?.unit ?? "").toLowerCase();
  return PER_RECORD_UNITS.has(u) || PER_CALL_UNITS.has(u);
};

export const isDocumentedFreeEndpoint = (e: CatalogEndpoint): boolean =>
  e.cost?.type === "free" && endpointCostUsd(e) === 0 && hasSupportedUnit(e);

/** A tool the gateway may send a paid or a documented-free call to: it has a price per unit, or it is documented free. */
export const hasUsablePrice = (e: CatalogEndpoint, catalog: TregCatalog): boolean =>
  unitCost(e, catalog) !== null || isDocumentedFreeEndpoint(e);
