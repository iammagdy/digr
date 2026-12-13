/** After the page learned that rows were saved (`refresh()`), the snapshot may not be written yet: ask again every 2 s, at most 8 times (16 s), and stop as soon as the sheet's count changed, the mission is no longer live, or the page cancels. */
export const CATCH_UP_GAP_MS = 2_000;
export const CATCH_UP_MAX_TRIES = 8;

export interface CatchUpDeps {
  refresh: () => void;
  delivered: () => number;
  live: () => boolean;
  schedule: (fn: () => void, ms: number) => () => void;
  /** Called once when the burst exhausts all tries without news while still live, so the poller can reset its backed-off delay. */
  resetDelay?: () => void;
}

/** Starts one catch-up; returns its cancel. The first ask is the caller's (it already asked once); this one asks AFTER each gap. */
export function startCatchUp(d: CatchUpDeps): () => void {
  const startedAt = d.delivered();
  let tries = 0;
  let cancelled = false;
  let cancelTimer: (() => void) | null = null;
  const step = () => {
    cancelTimer = null;
    if (cancelled || !d.live() || d.delivered() !== startedAt || tries >= CATCH_UP_MAX_TRIES) return;
    tries += 1;
    d.refresh();
    if (cancelled || !d.live() || d.delivered() !== startedAt) return;
    if (tries < CATCH_UP_MAX_TRIES) cancelTimer = d.schedule(step, CATCH_UP_GAP_MS);
    else d.resetDelay?.();
  };
  cancelTimer = d.schedule(step, CATCH_UP_GAP_MS);
  return () => { cancelled = true; cancelTimer?.(); cancelTimer = null; };
}
