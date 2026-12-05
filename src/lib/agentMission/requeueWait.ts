/**
 * DT-20261205-planning-resilience C. After a PLANNING requeue (status back to `queued`) nobody is running the mission until a worker takes it again, so no run can write a line: live msn_c2f1b17caccf998cba2f showed the
 * queue sentence and only the tick for ~24 s. The card is asked every 2.5 s and the view is computed by the server at each ask, so the view itself says a NEW, true sentence as the wait grows: a short ladder of three
 * sentences, one every REQUEUE_WAIT_GAP_MS since the requeue event, then nothing more (the tick goes on). Pure: the caller gives the time since the requeue. Nothing here names a source, a number or a time.
 * It is shown only while the mission is `queued` (a plan, a question or a running step ends it by itself: another status never calls this).
 */
export const REQUEUE_WAIT_GAP_MS = 12_000;
/** The mark in `counts` of the system event the worker writes at a requeue (agent/src/runMission.ts `requeue`: `counts: { requeued: n }`, pinned equal by tests/planning-resilience-queued-ladder.test.ts). */
export const REQUEUED_COUNT_KEY = "requeued";
export const REQUEUE_WAIT_LINES_AR = [
  "طلبك ما زال محفوظًا.",
  "إعادة التخطيط لم تبدأ بعد.",
  "لا تحتاج إلى إعادة إرسال طلبك.",
] as const;

/** The sentence for this much waiting since the requeue: none before the first gap, then the ladder (the last sentence stays). */
export function requeueWaitLineAr(msSinceRequeue: number): string | null {
  if (!Number.isFinite(msSinceRequeue) || msSinceRequeue < REQUEUE_WAIT_GAP_MS) return null;
  const rung = Math.min(REQUEUE_WAIT_LINES_AR.length, Math.floor(msSinceRequeue / REQUEUE_WAIT_GAP_MS));
  return REQUEUE_WAIT_LINES_AR[rung - 1];
}
