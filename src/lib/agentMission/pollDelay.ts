import { formatAr } from "../arabicDigits";

/**
 * ROUND 26 (items 1 and 2): how often the card asks, how often the worker takes work, and the holding line of a waiting mission.
 * Pure: the caller gives the clock. The page asks every 2 to 3 seconds while a mission is live, and for a few minutes after the customer's own action (so the next card shows at once);
 * the worker polls every 2 seconds for two minutes after it took work, and the usual 5 seconds otherwise.
 */
export const CARD_FAST_MS = 2500;
/** DT-20261214-vercel-cpu (B): a card that waits for the CUSTOMER (a plan to approve, a question to answer, a top-up) and is visible asks this slowly (was 8 000). The customer's own tap, and the tab coming back, still read at once. */
export const CARD_WAITING_CUSTOMER_MS = 30_000;
/** @deprecated name kept for old imports; the same number as CARD_WAITING_CUSTOMER_MS. */
export const CARD_SLOW_MS = CARD_WAITING_CUSTOMER_MS;
/** After a customer's own action the card asks fast for this long. */
export const CARD_FAST_AFTER_ACTION_MS = 3 * 60_000;

/**
 * How long until the next card read, or null = DO NOT ASK (the tab is hidden: nobody can see the card; it reads once when the tab becomes visible again, see startMissionPolling's `paused` and `wake`).
 * Visible and live (waiting for a worker, planning, running) or inside the fast window after the customer's own tap: 2.5 s, exactly as before. Visible and waiting for the customer: 30 s.
 */
export function cardPollDelayMs(input: { live: boolean; fastUntil: number; now: number; hidden: boolean }): number | null {
  if (input.hidden) return null;
  return input.live || input.now < input.fastUntil ? CARD_FAST_MS : CARD_WAITING_CUSTOMER_MS;
}

export const WORKER_BUSY_POLL_MS = 2000;
export const WORKER_IDLE_POLL_MS = 5000;
/** For this long after the worker took a mission it polls quickly (the next step of that mission, or the answer the customer just gave, is picked up soon). */
export const WORKER_BUSY_WINDOW_MS = 120_000;

export function workerPollDelayMs(input: { lastTakeAt: number | null; now: number }): number {
  if (input.lastTakeAt === null) return WORKER_IDLE_POLL_MS;
  const since = input.now - input.lastTakeAt;
  return since >= 0 && since <= WORKER_BUSY_WINDOW_MS ? WORKER_BUSY_POLL_MS : WORKER_IDLE_POLL_MS;
}

/** DT-20261204-mission-progress-2: how long a live card may show the same line before the card adds «منذ N ثانية» (was a literal 20 000 in AgentMissionCard.tsx). */
export const HOLDING_LINE_AFTER_MS = 10_000;

/** After this much silence the card says one honest line (we are still working, nothing is charged). */
export const HOLDING_STILL_AFTER_MS = 60_000;
export const HOLDING_STILL_AR = "ما زلنا نعمل على طلبك، ولم يُخصم منك شيء.";

/**
 * DT-20261204-mission-progress-3 (items 4, 5; amendment 1, Designer COPY.md): the ELAPSED part alone, «منذ ١٢ ثانية» (10 s «ثوانٍ»; 11-59 s «ثانية»; «منذ دقيقة»; «منذ دقيقتين»; 3-10 minutes «دقائق»; 11+ «دقيقة»).
 * Under a visible live headline and on a queued card this is the whole holding line, at and after 60 s too (the live headline already says what is happening, and a queued request has not started).
 */
export function holdingSinceAr(quietMs: number): string {
  const ms = Math.max(0, quietMs);
  const secs = Math.floor(ms / 1000);
  const mins = Math.floor(secs / 60);
  if (secs < 60) return secs <= 10 ? `منذ ${formatAr(secs)} ثوانٍ` : `منذ ${formatAr(secs)} ثانية`;
  return mins === 1 ? "منذ دقيقة" : mins === 2 ? "منذ دقيقتين" : mins <= 10 ? `منذ ${formatAr(mins)} دقائق` : `منذ ${formatAr(mins)} دقيقة`;
}

/** A RUNNING card (active work, its live line is drawn): the elapsed time, and from a minute the one honest sentence for active work. Never for a queued card (it has not started) nor under a planning headline. */
export function holdingActiveAr(quietMs: number): string {
  const since = holdingSinceAr(quietMs);
  return Math.max(0, quietMs) >= HOLDING_STILL_AFTER_MS ? `${since} · ${HOLDING_STILL_AR}` : since;
}

/** «نقرأ عينة من المصدر · منذ ٢٠ ثانية»: the combined form (step + the active-work holding text). The card no longer uses it (every live card draws its own live line, so its holding line is elapsed-only); kept for callers outside the card. */
export function holdingLineAr(stepAr: string, quietMs: number): string {
  return `${stepAr} · ${holdingActiveAr(quietMs)}`;
}
