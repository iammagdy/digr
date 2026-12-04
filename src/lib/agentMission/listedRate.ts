import providerMetadata from "../../../data/capabilities/provider-metadata.json";
import { APPROVED_CAPABILITY_CATALOG } from "../../functions/shared/capabilityRegistry";
import { DEFAULT_PRICING_SETTINGS, unitPricePointsForCapability } from "../../functions/shared/quotes";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../missionPricing";

/** SERVER ONLY (reads internal provider metadata): never import from a "use client" file or from walletEstimate.ts; tests/dt-20261204-no-minimum-2-catalog.test.ts W5 and the two browser guards enforce it. */
/** The reviewed listed services (catalog capability -> slug, noun), read from provider metadata. */
export const listedCapabilities = (): Record<string, { slug: string; nounAr: string }> =>
  ((providerMetadata as { treg?: { missionListedServices?: Record<string, { slug: string; nounAr: string }> } }).treg?.missionListedServices) ?? {};

/** The unit a listed capability's card charges with the default settings: the same computation as the planner's listedQuoteOf (D-0437: listed capabilities always charge this). Null: not listed or not enabled. */
export function listedCardUnitOf(capabilityKey: string): number | null {
  const selector = Object.hasOwn(listedCapabilities(), capabilityKey) ? listedCapabilities()[capabilityKey] : undefined;
  const capability = selector ? APPROVED_CAPABILITY_CATALOG.find((c) => c.slug === selector.slug && c.enabled) : undefined;
  if (!capability) return null;
  const unit = unitPricePointsForCapability(capability, { ...DEFAULT_PRICING_SETTINGS, markup: DEFAULT_MISSION_PRICING_SETTINGS.markup });
  return Number.isFinite(unit) && unit > 0 ? unit : null;
}
