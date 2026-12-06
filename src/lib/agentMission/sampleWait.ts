/**
 * DT-20261205-sample-silence. During the planning step «بنجرب عينة صغيرة للتأكد من الجودة» the card showed the step title and nothing else for 31.5 s on a news request (and 23 s again after a confirmation): the model-planned path
 * writes one line when it starts a sample and then reads for as long as the source takes, and the quiet watch of the other waits (agent/src/discoveryProgress.ts, the queued ladder of requeueWait.ts) does not cover it.
 * Same design as `requeueWait.ts`: the view is asked every 2.5 s and computed by the server at each ask, so the view itself says a NEW, true sentence as the quiet grows: a ladder of three sentences, one every SAMPLE_WAIT_GAP_MS since the
 * last update of the card (a real line always wins and starts the ladder again), then the last sentence stays. No timer is created here: pure, the caller gives the time since the last update.
 * The three sentences are the Designer's approved copy (/srv/diger-team/shared/handoff/DT-20261205-sample-silence/COPY.md), word for word. Nothing here names a source, a number or a time.
 */
export const SAMPLE_WAIT_GAP_MS = 15_000;
export const SAMPLE_WAIT_LINES_AR = [
  "بنشوف إيه المتاح من البيانات اللي طلبتها.",
  "بنقيّم أي بيانات تظهر حسب شروط طلبك.",
  "اختبار العينة بيساعدنا نقيّم طريقة الجمع.",
] as const;

/** The sentence for this much quiet since the last update of the sample step: none before the first gap, then one rung per gap (the last sentence stays, never blank, never repeated). */
export function sampleWaitLineAr(msSinceUpdate: number): string | null {
  if (!Number.isFinite(msSinceUpdate) || msSinceUpdate < SAMPLE_WAIT_GAP_MS) return null;
  const rung = Math.min(SAMPLE_WAIT_LINES_AR.length, Math.floor(msSinceUpdate / SAMPLE_WAIT_GAP_MS));
  return SAMPLE_WAIT_LINES_AR[rung - 1];
}
