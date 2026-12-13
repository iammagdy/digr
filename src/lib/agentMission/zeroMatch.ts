/**
 * DT-20261212-iran-split-p0 (Bushehr, PR-1, D-0574): WHAT A STAGE'S SAMPLE EVIDENCE SAYS, one rule for every money seam.
 *
 * A sample the judge (or the relevance rule) read in full and found NOTHING on the customer's subject in — 0 matching rows and 0 rows waiting for review — is a DEFINITE zero: the customer's
 * subject was not in the sample, so no yield can be measured and the stage may never be priced (the 0.02 yield floor made the Bushehr card 8,116 points for one Kuwait tweet).
 * Rows the model still has to review are legitimate uncertainty (priced as today, half of them count); no valid evidence at all is priced as today.
 * Pure: no I/O.
 */

export type MatchVerdict =
  | { kind: "no_evidence" }
  | { kind: "has_matches"; examined: number; matching: number }
  | { kind: "awaiting_review"; examined: number; review: number }
  | { kind: "definite_zero"; examined: number };

/** The most sample rows one stage's evidence can claim (the same range the planner's judged evidence accepts). */
const MAX_EXAMINED = 10_000;

/** The verdict of one examined/matching/review triple. Anything not a valid pair of whole numbers (1 ≤ examined ≤ 10,000, 0 ≤ matching ≤ examined) is «no evidence». */
export function matchVerdictOf(x: { examined?: unknown; matching?: unknown; review?: unknown }): MatchVerdict {
  const e = x.examined;
  const m = x.matching;
  if (typeof e !== "number" || typeof m !== "number" || !Number.isSafeInteger(e) || !Number.isSafeInteger(m) || e < 1 || e > MAX_EXAMINED || m < 0 || m > e) return { kind: "no_evidence" };
  if (m >= 1) return { kind: "has_matches", examined: e, matching: m };
  const r = typeof x.review === "number" && Number.isFinite(x.review) && x.review > 0 ? x.review : 0;
  return r > 0 ? { kind: "awaiting_review", examined: e, review: r } : { kind: "definite_zero", examined: e };
}

/** A stored stage: its review count is `review_share × sample_examined` (the planner's judged stages store review_share 0). */
export function stageMatchVerdict(s: { sample_examined?: unknown; sample_matching?: unknown; review_share?: unknown }): MatchVerdict {
  const review = typeof s.review_share === "number" && Number.isFinite(s.review_share) && typeof s.sample_examined === "number" ? s.review_share * s.sample_examined : 0;
  return matchVerdictOf({ examined: s.sample_examined, matching: s.sample_matching, review });
}

/** Why a stored plan must be planned again before anything is quoted, offered, edited or held. */
export type ReplanReason = { kind: "zero_match"; stageKeys: string[] };

/** THE TYPED RE-PLAN GUARD: a stored plan with a stage whose sample evidence is a definite zero (null: none). */
export function storedPlanReplanReason(plan: { stages?: ReadonlyArray<{ key: string; sample_examined?: unknown; sample_matching?: unknown; review_share?: unknown }> } | null | undefined): ReplanReason | null {
  const stages = Array.isArray(plan?.stages) ? plan!.stages : [];
  const keys = stages.filter((s) => stageMatchVerdict(s).kind === "definite_zero").map((s) => s.key);
  return keys.length > 0 ? { kind: "zero_match", stageKeys: keys } : null;
}

/** The customer's line when a stored card is refused for zero-match evidence (COPY-bushehr-r2.md §3, reworded 2026-12-13: says plainly that nothing matched). */
export const ZERO_MATCH_REPLAN_AR = "لم نجد نتائج مطابقة لطلبك، ولذلك لا يمكن اعتماد هذه الخطة، ولم يُخصم منك شيء. أعد إرسال الطلب بصياغة أو نطاق مختلف لنجهّز لك خطة جديدة.";
