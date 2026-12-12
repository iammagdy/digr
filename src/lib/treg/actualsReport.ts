/**
 * DT-20261212-catalog-cost-drift F7 (D-0555): ACTUAL CHARGE vs THE GATEWAY'S ESTIMATE, per endpoint. REPORT ONLY and PURE: it reads rows a read-only export already produced (no database, no SQL, no network) and proposes a
 * cost review; it never changes a price, a quote or a route. No endpoint id or provider name is named here.
 *
 * A row counts only when its charge is a settled provider charge (`is_estimate === false`), the call was answered (`ok` or `empty`), and both the charge and the estimate are positive numbers. Every other row is
 * listed as skipped with its reason, never silently counted.
 */

/** One exported call: `mission_calls` (endpoint, status, charge, estimate) joined to its `provider_costs` row (`is_estimate`). Extra fields are ignored. */
export interface ActualCallRow {
  endpoint_id: string;
  status?: string | null;
  cost_usd?: number | string | null;
  estimate_usd?: number | string | null;
  is_estimate?: boolean | null;
}

/** p90 of actual / estimate above this on at least `ACTUALS_MIN_CALLS` calls proposes a review. */
export const ACTUALS_P90_RATIO = 2;
export const ACTUALS_MIN_CALLS = 3;
/** One call above this ratio proposes a review on its own. */
export const ACTUALS_SINGLE_RATIO = 5;

export type SkipReason = "estimate_charge" | "charge_unknown" | "not_answered" | "no_estimate" | "no_charge";

export interface EndpointActuals {
  id: string;
  calls: number;
  actualUsd: number;
  estimateUsd: number;
  p50: number;
  p90: number;
  max: number;
  review: boolean;
  why: string[];
}

export interface ActualsReport {
  endpoints: EndpointActuals[];
  skipped: Record<SkipReason, number>;
}

const money = (value: unknown): number | null => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** Nearest-rank percentile of an ascending list. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function skipReason(row: ActualCallRow): SkipReason | null {
  if (row.is_estimate === true) return "estimate_charge";
  if (row.is_estimate !== false) return "charge_unknown";
  if (row.status !== "ok" && row.status !== "empty") return "not_answered";
  const estimate = money(row.estimate_usd);
  if (estimate === null || estimate <= 0) return "no_estimate";
  const actual = money(row.cost_usd);
  if (actual === null || actual <= 0) return "no_charge";
  return null;
}

export function actualsReport(rows: readonly ActualCallRow[]): ActualsReport {
  const skipped: Record<SkipReason, number> = { estimate_charge: 0, charge_unknown: 0, not_answered: 0, no_estimate: 0, no_charge: 0 };
  const byId = new Map<string, Array<{ actual: number; estimate: number }>>();
  for (const row of rows) {
    if (!row || typeof row.endpoint_id !== "string" || !row.endpoint_id) continue;
    const reason = skipReason(row);
    if (reason) { skipped[reason] += 1; continue; }
    const list = byId.get(row.endpoint_id) ?? [];
    list.push({ actual: money(row.cost_usd)!, estimate: money(row.estimate_usd)! });
    byId.set(row.endpoint_id, list);
  }
  const endpoints = [...byId].map(([id, calls]): EndpointActuals => {
    const ratios = calls.map((c) => c.actual / c.estimate).sort((a, b) => a - b);
    const p90 = percentile(ratios, 90);
    const max = ratios[ratios.length - 1];
    const why: string[] = [];
    if (calls.length >= ACTUALS_MIN_CALLS && p90 > ACTUALS_P90_RATIO) why.push(`p90 ${p90.toFixed(2)}x over ${calls.length} calls`);
    if (max > ACTUALS_SINGLE_RATIO) why.push(`one call ${max.toFixed(2)}x`);
    return {
      id, calls: calls.length,
      actualUsd: calls.reduce((sum, c) => sum + c.actual, 0), estimateUsd: calls.reduce((sum, c) => sum + c.estimate, 0),
      p50: percentile(ratios, 50), p90, max, review: why.length > 0, why,
    };
  });
  endpoints.sort((a, b) => Number(b.review) - Number(a.review) || b.p90 - a.p90 || a.id.localeCompare(b.id));
  return { endpoints, skipped };
}

export function renderActualsReport(report: ActualsReport, label: string): string {
  const r = (n: number) => n.toFixed(2);
  const usd = (n: number) => n.toFixed(6);
  const flagged = report.endpoints.filter((e) => e.review);
  return [
    `# Actual charge vs estimate, ${label}`, "",
    `Counted ${report.endpoints.reduce((sum, e) => sum + e.calls, 0)} settled calls on ${report.endpoints.length} endpoints. Skipped: ${Object.entries(report.skipped).map(([k, v]) => `${v} ${k}`).join(", ")}.`,
    "Report only. A proposal opens a cost review; it changes no price.", "",
    `## Proposed cost reviews (p90 > ${ACTUALS_P90_RATIO}x on ${ACTUALS_MIN_CALLS}+ calls, or one call > ${ACTUALS_SINGLE_RATIO}x)`, "",
    ...(flagged.length ? flagged.map((e) => `- ${e.id}: ${e.why.join("; ")}.`) : ["None."]),
    "", "| Endpoint | Calls | Actual USD | Estimate USD | p50 | p90 | Max | Review |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...report.endpoints.map((e) => `| ${e.id} | ${e.calls} | ${usd(e.actualUsd)} | ${usd(e.estimateUsd)} | ${r(e.p50)} | ${r(e.p90)} | ${r(e.max)} | ${e.review ? "yes" : "no"} |`),
    "",
  ].join("\n");
}
