/**
 * THE POLLING LOOP OF A CARD OR A PANEL THAT MUST NEVER GO DEAF. Live (2026-10-31, a YouTube request): the plan was stored at 16:46:35 and the card still said «الخطوة الحالية تستغرق وقتًا أطول من المعتاد» until the page was reloaded after 16:48. The old loops
 * read, AWAITED the read and only then armed the next one, so a read that never settled (a request that hangs after a network change, a session read that waits for a lock) ended the loop for good; only a reload restarted it.
 *
 * Here every read has a LIMIT: when it has not answered by then the loop goes on without it (its answer, if it ever comes, is still used by whoever started it); a read that throws is followed by the next like any other; the next read is armed
 * when the previous one answered OR the limit passed; `stop()` ends this loop and only this loop (a new loop never revives an old one). No timer outlives `stop()`.
 */
export interface MissionPollingOptions {
  /** One read; it may fail or never answer. */
  read: () => Promise<void>;
  /** The pause before the next read, asked again every time one is armed (a mission that went live reads faster). */
  nextDelayMs: () => number;
  /** DT-20261214-vercel-cpu (B): true while nobody can see the card (a hidden tab). The loop makes NO read while paused: it parks, and `wake()` reads once and goes on. Default: never paused (the panel keeps its pace). */
  paused?: () => boolean;
  /** The longest a read is waited for before the next one is armed (default 20 seconds). */
  readTimeoutMs?: number;
  /** Asked after every read: false ends the loop after that read (a panel that reads once more when its mission ends). Default: go on. */
  keepGoing?: () => boolean;
}

export const MISSION_READ_LIMIT_MS = 20_000;

export type MissionPollingHandle = (() => void) & {
  /** Parked (paused when its turn came): makes the one read now, goes on at its pace, returns true. Not parked: does nothing, returns false (the caller reads by itself, as before). */
  wake: () => boolean;
  /** Drops the timer that is armed and arms it again with the pace as it is NOW (the customer just acted: the fast window starts at once, not after the old slow wait). A read in flight or a parked loop is left alone. */
  rearm: () => void;
};

/** Starts the loop (the first read is made at once; if paused it parks first); returns the function that stops it, with `wake` and `rearm`. */
export function startMissionPolling(o: MissionPollingOptions): MissionPollingHandle {
  let stopped = false;
  let parked = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const limit = o.readTimeoutMs ?? MISSION_READ_LIMIT_MS;
  const once = async (): Promise<void> => {
    if (stopped) return;
    let limitTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        Promise.resolve().then(o.read),
        new Promise<void>((resolve) => { limitTimer = setTimeout(resolve, limit); }),
      ]);
    } catch { /* the loop keeps going: the card keeps what it has */ } finally {
      if (limitTimer) clearTimeout(limitTimer);
    }
    if (stopped) return;
    if (o.keepGoing && !o.keepGoing()) return;
    arm();
  };
  const arm = (): void => {
    if (stopped) return;
    if (o.paused?.()) { parked = true; return; }
    timer = setTimeout(() => { timer = null; if (stopped) return; if (o.paused?.()) { parked = true; return; } void once(); }, Math.max(0, o.nextDelayMs()));
  };
  if (o.paused?.()) parked = true; else void once();
  const stop = (() => { stopped = true; if (timer) clearTimeout(timer); timer = null; }) as MissionPollingHandle;
  stop.wake = () => { if (stopped || !parked) return false; parked = false; void once(); return true; };
  stop.rearm = () => { if (stopped || !timer) return; clearTimeout(timer); timer = null; arm(); };
  return stop;
}

/**
 * DT-20261204-mission-progress S2: a card read that gave no usable answer used to vanish without a trace. It is now named by a short code (never a mission id, a token or a text) and counted
 * in a row; the log line is written for the 1st failure, the 3rd, and then every 10th, so a long outage cannot flood the console at the 2.5 s pace. The polling loop itself is not touched.
 */
export function readFailureCode(r: { status: number; success: boolean; hasView: boolean } | { threw: unknown }): string | null {
  if ("threw" in r) return (r.threw as { name?: string } | null)?.name === "AbortError" ? "aborted" : "network";
  if (r.status < 200 || r.status >= 300) return `http_${r.status}`;
  return r.success && r.hasView ? null : "bad_answer";
}

/** DT-20261205-planning-resilience D: how long a live card may go without ONE good read before it says so (the card asks every 2.5 s, so this is about six asks), and the longest the token step of a read is waited for. */
export const READ_SILENCE_MS = 15_000;
export const AUTH_STEP_LIMIT_MS = 4_000;
/** The card's honest line when it has had no good read for READ_SILENCE_MS (never an accusation of the service, never a claim about the request: it only says what the page can and cannot see). */
export const READ_SILENCE_AR = "تعذّر تحديث الحالة من الخادم الآن. طلبك لا يتوقف بسبب ذلك.";

/**
 * The headers of a read, with a LIMIT on the token step: `getSession()` can hang (a token refresh whose network call never settles), and the read's own 20 s timer used to start before it, so a slow token step spent the whole limit and the fetch was
 * aborted before it began, again and again, with nothing shown (DT-20261205-planning-resilience D; STUDY-stream-stuck P3). Past the limit the read goes on WITHOUT the header: the server also accepts the session cookie (missionViewer.ts).
 */
export async function boundedAuthHeaders(getHeaders: () => Promise<Record<string, string>>, limitMs: number = AUTH_STEP_LIMIT_MS): Promise<Record<string, string>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      getHeaders().catch(() => ({} as Record<string, string>)),
      new Promise<Record<string, string>>((resolve) => { timer = setTimeout(() => resolve({}), limitMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createReadWatch(warn: (line: string) => void = (line) => console.warn(line), clock: () => number = () => Date.now()) {
  let streak = 0;
  let lastOkAt = clock();
  return {
    ok(): void { streak = 0; lastOkAt = clock(); },
    failed(code: string): number {
      streak += 1;
      if (streak === 1 || streak === 3 || (streak > 3 && streak % 10 === 0)) warn(`[mission:card_read_failed] code=${code} streak=${streak}`);
      return streak;
    },
    /** The page can see the card again (the tab came back, the network came back): the silence is counted from here, so the line never flashes for time the customer could not see. */
    touch(): void { lastOkAt = Math.max(lastOkAt, clock()); },
    /** How long since the last good read (or since the watch began / was touched). */
    silentMs(now: number = clock()): number { return Math.max(0, now - lastOkAt); },
    /** True when a live card has gone READ_SILENCE_MS without a good read. */
    silent(now: number = clock()): boolean { return Math.max(0, now - lastOkAt) >= READ_SILENCE_MS; },
    get streak(): number { return streak; },
  };
}
