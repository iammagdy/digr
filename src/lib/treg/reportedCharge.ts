import declaredPriceCorrections from "../../../data/treg/declared_price_corrections.json";

/**
 * THE CHARGE AN ANSWER REPORTS IN ITS OWN BODY (DT-20261212-catalog-cost-drift PR-2 fix 1, Gate 2 r1 P0-3). An endpoint whose declared price correction names `now.basis.reported_charge.path` reports the USD it billed for the call at
 * that path of its answer, also on a not-found or empty answer. The transport reads it there (when no cost header reported the charge) BEFORE the generic status rule, so a billed 404 is never booked as a free refusal.
 * From the correction data only: no endpoint or provider is named in code. Every endpoint that declares no path is read exactly as before.
 */
type Declared = { id?: unknown; now?: { basis?: { reported_charge?: { path?: unknown }; max_call_usd?: unknown } } };

const DECLARED: ReadonlyMap<string, { path: string[]; maxCallUsd: number | null }> = new Map(
  ((declaredPriceCorrections as { corrections?: Declared[] }).corrections ?? []).flatMap((c) => {
    const path = c.now?.basis?.reported_charge?.path;
    if (typeof c.id !== "string" || typeof path !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(path)) return [];
    const max = c.now?.basis?.max_call_usd;
    return [[c.id, { path: path.split("."), maxCallUsd: typeof max === "number" && Number.isFinite(max) && max > 0 ? max : null }] as const];
  }),
);

/** The declared body path of `endpointId`'s reported charge, or null when it declares none. */
export function declaredReportedCharge(endpointId: string): { path: string[]; maxCallUsd: number | null } | null {
  return DECLARED.get(endpointId) ?? null;
}

/**
 * The charge (whole micro-USD) the answer `body` of `endpointId` reports at its declared path, or null: no declared path, no such field, or a value that is not a plain non-negative number of USD at most `ceilingUsd` (the most ONE request
 * was allowed to bill: the header it was sent with, else 1.2 times the declared dearest call). A rejected value is no report: the caller falls back to its reservation rule.
 */
export function declaredBodyChargeMicro(endpointId: string, body: unknown, ceilingUsd: number | null): number | null {
  const declared = declaredReportedCharge(endpointId);
  if (!declared) return null;
  let at: unknown = body;
  for (const key of declared.path) {
    if (typeof at !== "object" || at === null || Array.isArray(at) || !Object.prototype.hasOwnProperty.call(at, key)) return null;
    at = (at as Record<string, unknown>)[key];
  }
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return null;
  const ceiling = typeof ceilingUsd === "number" && Number.isFinite(ceilingUsd) && ceilingUsd > 0 ? ceilingUsd : declared.maxCallUsd !== null ? declared.maxCallUsd * 1.2 : null;
  if (ceiling === null || at > ceiling + 1e-9) return null;
  return Math.round(at * 1_000_000);
}
