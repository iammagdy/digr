import { priceMissionByCode } from "../agentMission/price";
import { listedCapabilities, listedCardUnitOf } from "../agentMission/listedRate";

/** The smallest HOLD (points) of any one-row order, using the same price function as the plan card: the provider-free one-row hold, and each listed capability's one-row hold at its reviewed tariff. A real lower bound: no order holds less. Server only. */
let cached: number | null = null;
export function smallestOrderHoldPoints(): number {
  if (cached !== null) return cached;
  const free = priceMissionByCode([{ rows: 1, costPerRowUsd: 0, deliver: true }]).reservePoints;
  const listed = Object.keys(listedCapabilities())
    .map((c) => listedCardUnitOf(c))
    .filter((u): u is number => u !== null)
    .map((u) => priceMissionByCode([{ rows: 1, costPerRowUsd: 0.000001, deliver: true, listedRate: { unitPoints: u, nounAr: "عنصر" } }], { freeSourceUnitPoints: null }).reservePoints);
  cached = Math.min(free, ...listed);
  return cached;
}
