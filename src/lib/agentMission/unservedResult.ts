import { dedupeNearIdentical } from "../dedupeLines";
import { customerLineGuardOf } from "./lineGuard";
import { NEUTRAL_CUSTOMER_TEXT_AR } from "./text";

/**
 * DT-20261209-partial-delivery-r3: the lines a delivered mission says about what it could NOT bring («لم نتمكّن من جلب: … — السبب: …»), read from the STORED field `plan_public.unserved_result_ar` (written once, at plan time,
 * by `customerPlanView`): no new model call, no new copy. The same two steps as the result card (`customerMissionView` + `guardViewText`): drop near-identical lines, then the one line guard.
 * A mission planned before the field existed has none: the answer is `[]` and the surface draws nothing.
 */
export function unservedResultLinesOf(raw: unknown, requestText: string | null | undefined = ""): string[] {
  if (!Array.isArray(raw)) return [];
  const guard = customerLineGuardOf(requestText ?? "");
  return dedupeNearIdentical(raw.map(String)).map(guard).filter((x) => x !== "" && x !== NEUTRAL_CUSTOMER_TEXT_AR);
}

/** The orders page: per job, the lines of its mission (a job whose mission has none is absent from the map). */
export function unservedLinesByJobOf(missions: ReadonlyArray<{ job_id?: unknown; unserved?: unknown; request_text?: unknown }>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of missions) {
    if (!m || !m.job_id) continue;
    const lines = unservedResultLinesOf(m.unserved, typeof m.request_text === "string" ? m.request_text : "");
    if (lines.length > 0) out[String(m.job_id)] = lines;
  }
  return out;
}

/** The orders page row: the lines show only on a request that DELIVERED something (done or partial); a running, stopped or nothing-delivered request says its own note and nothing more. */
export function rowUnservedLinesOf(kind: string, nothingDelivered: boolean, lines: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  return (kind === "done" || kind === "partial") && !nothingDelivered ? (lines ?? []) : [];
}
