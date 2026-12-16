import { NextResponse } from "next/server";
import { TEMPORARY_FAILURE_NO_CHARGE_AR } from "../customerError";

/**
 * DT-20261216-heroku-web-trial (C5). Heroku's router cuts a request that sends no first byte within 30 s (error H12) while the work behind it
 * keeps running unseen; a chat reply was measured at 28 s live and the server deadline is 50 s. When RESPONSE_START_LIMIT_MS is set and the
 * chat turn has not answered by then, the route answers 200 NOW (headers + the guest cookie + one space), adds one space every
 * KEEP_ALIVE_INTERVAL_MS, and then sends the turn's normal JSON as the body. Leading spaces are valid JSON, so `readChatResponse`
 * (`res.json()`) reads it unchanged; a failed turn is the normal `{success:false,...}` JSON and `readChatResponse` already throws on it.
 *
 * RESPONSE_START_LIMIT_MS unset, empty, not a whole number of milliseconds, or outside 1000..28000 = OFF: the route returns exactly what it returns today
 * (the same promise, nothing wrapped). This file never starts the turn twice: `run` is called once and its result is only awaited.
 *
 * The early-answer clock starts when the route has finished signing the caller in and has decided the guest cookie (`keepAlive.cookie(...)`), so the early headers
 * always carry that cookie (a slow sign-in can no longer produce an early answer without it). The first byte still never comes later than KEEP_ALIVE_FIRST_BYTE_CEILING_MS
 * after the request started (Heroku cuts at 30 s): if sign-in has not finished by then the caller gets a plain 503 with the temporary-failure sentence, and
 * `keepAlive.cookie` answers false so the route stops before it does any work for that caller.
 *
 * Known, accepted differences once the first byte is out (the status line is already sent): the status of a late reply is always 200 (the body
 * still says success:false and carries the reason), so the page shows its generic temporary-failure sentence for a late 4xx instead of that 4xx's own sentence.
 * An answer that comes BEFORE the limit (every early refusal: validation, guest limit, rate limit, spend cap, 401/403) keeps its real status and headers.
 */
export const KEEP_ALIVE_MIN_MS = 1_000;
export const KEEP_ALIVE_MAX_MS = 28_000;
export const KEEP_ALIVE_INTERVAL_MS = 10_000;
/** Longest a held answer waits for the turn (the route's own deadline is 50 s); after it the page gets the normal Arabic error JSON, never a hung connection. */
export const KEEP_ALIVE_HOLD_CAP_MS = 90_000;
/** The first byte never starts later than this after the request began, whatever the sign-in took (Heroku's router answers H12 at 30 s). */
export const KEEP_ALIVE_FIRST_BYTE_CEILING_MS = 28_000;

export function responseStartLimitMs(env: Record<string, string | undefined> = process.env): number | null {
  const raw = typeof env.RESPONSE_START_LIMIT_MS === "string" ? env.RESPONSE_START_LIMIT_MS.trim() : "";
  if (!/^[0-9]{4,5}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= KEEP_ALIVE_MIN_MS && n <= KEEP_ALIVE_MAX_MS ? n : null;
}

/** What the final response would do to the guest cookie. Known long before the model runs, so it can travel with the early headers. */
export type GuestCookieChange = { set: string } | { clear: true } | null;
export interface ChatKeepAlive {
  /** Called once, right after sign-in: the cookie decision for this answer. Returns false when the answer was already given (sign-in took too long): stop, do no work. */
  cookie(change: GuestCookieChange): boolean;
}
const NOOP: ChatKeepAlive = { cookie: () => true };

/** The same cookie the route sets on its final response (route.ts: `guest_session_id`, httpOnly, lax, 30 days); tests/dt-20261216-heroku-web-trial-chat.test.ts pins the two against each other. */
export function applyGuestCookie(response: NextResponse, change: GuestCookieChange): NextResponse {
  if (!change) return response;
  if ("set" in change) {
    response.cookies.set("guest_session_id", change.set, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60,
      path: "/",
    });
  } else {
    response.cookies.delete("guest_session_id");
  }
  return response;
}

export interface KeepAliveOptions {
  limitMs?: number | null;
  intervalMs?: number;
  holdCapMs?: number;
  ceilingMs?: number;
}

const LATE = Symbol("late");

export function withResponseStartKeepAlive(run: (keepAlive: ChatKeepAlive) => Promise<Response>, options: KeepAliveOptions = {}): Promise<Response> {
  const limitMs = options.limitMs === undefined ? responseStartLimitMs() : options.limitMs;
  if (limitMs === null) return run(NOOP);

  const intervalMs = options.intervalMs ?? KEEP_ALIVE_INTERVAL_MS;
  const holdCapMs = options.holdCapMs ?? KEEP_ALIVE_HOLD_CAP_MS;
  const ceilingMs = options.ceilingMs ?? KEEP_ALIVE_FIRST_BYTE_CEILING_MS;
  let cookie: GuestCookieChange = null;
  let decided = false;
  let answered = false;
  const startedAt = Date.now();
  let startClock: () => void = () => undefined;
  let work!: Promise<Response>;

  return new Promise<Response>((resolve, reject) => {
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ceiling = setTimeout(() => {
      // sign-in is still not done: no early answer with a cookie is possible. A plain 503 now beats Heroku's H12 later.
      answered = true;
      late = true;
      logKeepAlive(limitMs, Date.now() - startedAt, "signin_too_slow");
      resolve(NextResponse.json(
        { success: false, error: TEMPORARY_FAILURE_NO_CHARGE_AR, reason: "internal_error" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ));
    }, ceilingMs);
    // the early-answer clock starts here, after sign-in, but never past the ceiling
    startClock = () => {
      clearTimeout(ceiling);
      const waitMs = Math.max(0, Math.min(limitMs, ceilingMs - (Date.now() - startedAt)));
      timer = setTimeout(() => { late = true; answered = true; resolve(streamLate()); }, waitMs);
    };
    work = run({
      cookie: (change) => {
        if (answered) return false;
        if (!decided) { decided = true; cookie = change; startClock(); }
        return true;
      },
    });
    work.then(
      (response) => { if (!late) { answered = true; clearTimeout(ceiling); if (timer) clearTimeout(timer); resolve(response); } },
      (error) => { if (!late) { answered = true; clearTimeout(ceiling); if (timer) clearTimeout(timer); reject(error); } },
    );

    function streamLate(): Response {
      const encoder = new TextEncoder();
      const failureJson = JSON.stringify({ success: false, error: TEMPORARY_FAILURE_NO_CHARGE_AR, reason: "internal_error" });
      let closed = false;
      let ticker: ReturnType<typeof setInterval> | undefined;
      let cap: ReturnType<typeof setTimeout> | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const stop = () => { closed = true; if (ticker) clearInterval(ticker); if (cap) clearTimeout(cap); };
          const send = (text: string) => { if (closed) return; try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
          const finish = (text: string, outcome: string) => {
            if (closed) return;
            send(text);
            stop();
            try { controller.close(); } catch { /* the client is gone */ }
            logKeepAlive(limitMs as number, Date.now() - startedAt, outcome);
          };
          send(" ");
          ticker = setInterval(() => send(" "), intervalMs);
          cap = setTimeout(() => finish(failureJson, "hold_cap"), holdCapMs);
          work.then(
            async (response) => {
              let text: string;
              try { text = await response.text(); } catch { finish(failureJson, "body_failed"); return; }
              finish(text, response.status >= 400 ? `status_${response.status}` : "ok");
            },
            () => finish(failureJson, "rejected"),
          );
        },
        cancel() {
          // The customer closed the page while the turn runs. The turn itself cannot be recalled (it is already running and would be the same today); only our timers stop.
          closed = true;
          if (ticker) clearInterval(ticker);
          if (cap) clearTimeout(cap);
          logKeepAlive(limitMs as number, Date.now() - startedAt, "client_gone");
        },
      });
      return applyGuestCookie(
        new NextResponse(stream, {
          status: 200,
          headers: { "content-type": "application/json", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
        }),
        cookie,
      );
    }
  });
}

/** One server-log line per held answer. Counts and codes only. */
function logKeepAlive(limitMs: number, heldMs: number, outcome: string): void {
  try { console.info(JSON.stringify({ tag: "chat_keepalive", limitMs, heldMs, outcome })); } catch { /* a log line never changes the answer */ }
}
