import { authFailureMessageAr } from "./authHelp";

/**
 * Cloudflare Turnstile for the sign-in service's captcha (DT-20261213-trial-points part E, D-0604).
 * Pure logic, no React. The site key comes from the public variable NEXT_PUBLIC_TURNSTILE_SITE_KEY and is NEVER written in code.
 * No key = captcha OFF: every form keeps exactly today's call. A key = each sign-up, sign-in, resend and reset call carries a fresh token.
 * The server (Supabase Auth) is the judge of the token; this file only fetches and hands it over, one token per call (a token is valid once, 300 s).
 * FAIL-OPEN TO THE SERVER (D-0606): when the widget cannot give a token (script blocked or stalled, 10 s wait over, widget error) the call is sent
 * WITHOUT a token and the server decides: enforcement OFF = it works, enforcement ON = «captcha_failed» = the plain unavailable line and a retry button.
 * So turning enforcement off in the Supabase panel is the whole rollback. The one exception is the visible box (status "challenge"): the customer
 * is ticking it, so nothing is sent until they have.
 */

export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** How long a press waits for a token that has not arrived yet, then the customer is told and can retry (the button is never stuck). */
export const CAPTCHA_WAIT_MS = 10_000;
/** A widget that has not answered after this long is shown as failed, with a retry button. */
export const CAPTCHA_LOAD_TIMEOUT_MS = 20_000;
/** Cloudflare's script itself gets this long to arrive; then that attempt is thrown away and the next load is a fresh one. */
export const TURNSTILE_SCRIPT_TIMEOUT_MS = 15_000;
export const CAPTCHA_UNAVAILABLE_AR = "تعذّر تحميل التحقق الأمني. تأكد من الإنترنت ثم اضغط «إعادة المحاولة».";
export const CAPTCHA_FAILED_AR = "لم يكتمل التحقق الأمني. أعد المحاولة بعد لحظات.";
export const CAPTCHA_RETRY_AR = "إعادة المحاولة";
/** The press came while the customer still has to tick the box Cloudflare is showing. */
export const CAPTCHA_PENDING_AR = "أكمل خطوة التحقق الأمني الظاهرة أعلاه ثم اضغط من جديد.";

/** The public site key, or null when it is not set (captcha off). Read on every call so a test can set it; Next inlines it at build time. */
export function captchaSiteKey(): string | null {
  const key = (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "").trim();
  return key || null;
}

export interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}
/** challenge = Cloudflare is showing a box the customer must tick: that time is theirs, so no load timer runs. */
export type CaptchaStatus = "off" | "loading" | "challenge" | "ready" | "error";
export interface CaptchaState { status: CaptchaStatus; token: string | null }
export interface CaptchaController {
  getState(): CaptchaState;
  subscribe(listener: () => void): () => void;
  /** Draw the widget in `container` (the page calls it once; calling it again after destroy() starts over). */
  mount(container: HTMLElement): void;
  /** Remove the widget and its timers. The controller can be mounted again (React strict mode does exactly that). */
  destroy(): void;
  /** Start again after a failure: a widget that is up is reset; a script that never arrived is requested afresh. */
  retry(): void;
  /** The token for ONE call, or null when there is none in time. Taking it starts a fresh one at once, so a token is never used twice. */
  takeToken(waitMs?: number): Promise<string | null>;
}

let apiPromise: Promise<TurnstileApi> | null = null;
let dropAttempt: (() => void) | null = null;
let attempts = 0; // how many scripts this page has requested: a later one gets its own address (see below)
/**
 * Load Cloudflare's script once and share it. One attempt gets TURNSTILE_SCRIPT_TIMEOUT_MS: a failed, silent or replaced attempt is rejected,
 * forgotten, its handlers and <script> detached, so the next call (the retry button passes {fresh:true}) starts a new request and a late event of
 * the old attempt can change nothing.
 */
export function loadTurnstileApi(opts: { fresh?: boolean } = {}): Promise<TurnstileApi> {
  if (opts.fresh && dropAttempt) { dropAttempt(); apiPromise = null; dropAttempt = null; }
  if (apiPromise) return apiPromise;
  let drop: () => void = () => {};
  const promise = new Promise<TurnstileApi>((resolve, reject) => {
    if (typeof window === "undefined") { reject(new Error("no window")); return; }
    const w = window as unknown as { turnstile?: TurnstileApi };
    if (w.turnstile) { resolve(w.turnstile); return; }
    const script = document.createElement("script");
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (finish: () => void) => {
      if (settled) return; // an event of an attempt that already ended does nothing
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      finish();
    };
    const discard = (why: string) => settle(() => { script.remove(); reject(new Error(why)); });
    drop = () => discard("turnstile script attempt replaced");
    // A browser can hand a new <script> the SAME still-pending request (found in real Chrome: a hung first request kept the retry hung too), so every later
    // attempt asks for its own address. The first attempt uses Cloudflare's exact address.
    script.src = attempts === 0 ? TURNSTILE_SCRIPT_URL : `${TURNSTILE_SCRIPT_URL}&attempt=${attempts}`;
    attempts++;
    script.async = true;
    script.defer = true;
    script.onload = () => settle(() => { if (w.turnstile) resolve(w.turnstile); else { script.remove(); reject(new Error("turnstile missing")); } });
    script.onerror = () => discard("turnstile script failed");
    timer = setTimeout(() => discard("turnstile script timed out"), TURNSTILE_SCRIPT_TIMEOUT_MS);
    document.head.appendChild(script);
  });
  apiPromise = promise;
  dropAttempt = drop;
  const forget = () => { if (apiPromise === promise) { apiPromise = null; dropAttempt = null; } };
  promise.then(forget, forget);
  return promise;
}

export function createCaptchaController(deps: {
  siteKey: string | null;
  loadApi: (opts?: { fresh?: boolean }) => Promise<TurnstileApi>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}): CaptchaController {
  const { siteKey, loadApi } = deps;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let state: CaptchaState = { status: siteKey ? "loading" : "off", token: null };
  const listeners = new Set<() => void>();
  let api: TurnstileApi | null = null;
  let widgetId: string | undefined;
  let container: HTMLElement | null = null;
  let loadTimer: unknown = null;
  let generation = 0; // an answer that belongs to an older start never changes a newer one

  const set = (next: CaptchaState) => {
    if (next.status === state.status && next.token === state.token) return;
    state = next;
    listeners.forEach((l) => l());
  };
  const stopTimer = () => { if (loadTimer !== null) { clearTimer(loadTimer); loadTimer = null; } };
  const startTimer = () => {
    stopTimer();
    loadTimer = setTimer(() => { loadTimer = null; if (state.status === "loading") set({ status: "error", token: null }); }, CAPTCHA_LOAD_TIMEOUT_MS);
  };
  const fail = () => { stopTimer(); set({ status: "error", token: null }); };
  const waiting = () => { set({ status: "loading", token: null }); startTimer(); };

  const boot = (fresh = false) => {
    if (!siteKey || !container) return;
    const gen = ++generation;
    const el = container;
    waiting();
    (fresh ? loadApi({ fresh: true }) : loadApi()).then((a) => {
      if (gen !== generation) return;
      api = a;
      if (widgetId !== undefined) { try { a.remove(widgetId); } catch { /* an old widget that is already gone */ } widgetId = undefined; }
      widgetId = a.render(el, {
        sitekey: siteKey,
        language: "ar-eg",
        theme: "auto",
        size: "flexible",
        appearance: "interaction-only",
        "refresh-expired": "manual",
        callback: (token: string) => { if (gen === generation) { stopTimer(); set({ status: "ready", token }); } },
        "before-interactive-callback": () => { if (gen === generation && state.status === "loading") { stopTimer(); set({ status: "challenge", token: null }); } },
        "error-callback": () => { if (gen === generation) fail(); return true; },
        "expired-callback": () => { if (gen === generation) renew(); },
        "timeout-callback": () => { if (gen === generation) renew(); },
      });
    }).catch(() => { if (gen === generation) fail(); });
  };
  /** A used or expired token: ask the widget for a new one. */
  function renew() {
    waiting();
    try { api?.reset(widgetId); } catch { fail(); }
  }

  const waitWhileLoading = (ms: number) => new Promise<void>((resolve) => {
    let timer: unknown = null;
    const done = () => { unsubscribe(); if (timer !== null) clearTimer(timer); resolve(); };
    const unsubscribe = subscribe(() => { if (state.status !== "loading") done(); });
    timer = setTimer(done, ms);
  });
  function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

  return {
    getState: () => state,
    subscribe,
    mount(el) { container = el; boot(false); },
    destroy() {
      generation++;
      stopTimer();
      try { if (api && widgetId !== undefined) api.remove(widgetId); } catch { /* already gone */ }
      widgetId = undefined;
      container = null;
    },
    retry() {
      if (!siteKey || !container) return;
      if (api && widgetId !== undefined) renew(); else boot(true);
    },
    async takeToken(waitMs = CAPTCHA_WAIT_MS) {
      if (!siteKey) return null;
      if (state.status === "loading") await waitWhileLoading(waitMs);
      if (state.status === "loading") { fail(); return null; }
      if (state.status !== "ready" || !state.token) return null;
      const token = state.token;
      renew();
      return token;
    },
  };
}

/** Thrown when the customer must finish the visible box first (nothing is sent), or when a call sent WITHOUT a token was refused by the server's captcha. */
export class CaptchaUnavailableError extends Error {
  readonly code = "captcha_unavailable";
  /** "load" = no token could be had and the server refused the tokenless call; "challenge" = the customer has not ticked the visible box yet. */
  constructor(readonly reason: "load" | "challenge" = "load") { super("captcha unavailable"); this.name = "CaptchaUnavailableError"; }
}

/**
 * Run ONE sign-in-service call with its own token.
 *  off: the call runs exactly as before, no token.
 *  on, token in time: the call carries it (the next token is already being made).
 *  on, visible box not ticked yet: NO call, CaptchaUnavailableError("challenge").
 *  on, no token (blocked, stalled, 10 s over, widget error): FAIL-OPEN, the call is sent without a token and the server decides;
 *     if the server answers «captcha_failed» it becomes CaptchaUnavailableError("load") (the unavailable line + the retry button).
 */
export async function withCaptcha<T>(controller: Pick<CaptchaController, "getState" | "takeToken">, call: (captchaToken?: string) => Promise<T>): Promise<T> {
  if (controller.getState().status === "off") return call(undefined);
  const token = await controller.takeToken();
  if (token) return call(token);
  if (controller.getState().status === "challenge") throw new CaptchaUnavailableError("challenge");
  let result: T;
  try { result = await call(undefined); } catch (err) {
    if (isCaptchaFailure(err)) throw new CaptchaUnavailableError("load");
    throw err;
  }
  const returned = (result as { error?: unknown } | null | undefined)?.error;
  if (returned && isCaptchaFailure(returned)) throw new CaptchaUnavailableError("load");
  return result;
}

/** The sign-in service answers a missing, wrong or used token with code «captcha_failed» (HTTP 400). */
export function isCaptchaFailure(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | undefined;
  return String(e?.code ?? "").toLowerCase() === "captcha_failed" || String(e?.message ?? "").toLowerCase().includes("captcha protection");
}

/**
 * The captcha check itself failed inside the sign-in service (its verifier could not be reached): HTTP 500, code «unexpected_failure», message
 * «captcha verification process failed» (supabase/auth middleware.go, read once; QA records the real answer, PLAN-E section 8). Both words must match.
 */
export function isCaptchaVerifierError(err: unknown): boolean {
  const e = err as { status?: unknown; message?: unknown } | undefined;
  return e?.status === 500 && String(e?.message ?? "").toLowerCase().includes("captcha verification process failed");
}

/** The plain Arabic line for a failed auth call: the captcha cases first, everything else exactly as authFailureMessageAr says. */
export function captchaAwareMessage(err: unknown, fallback: string): string {
  if (err instanceof CaptchaUnavailableError) return err.reason === "challenge" ? CAPTCHA_PENDING_AR : CAPTCHA_UNAVAILABLE_AR;
  if (isCaptchaFailure(err) || isCaptchaVerifierError(err)) return CAPTCHA_FAILED_AR;
  return authFailureMessageAr(err, fallback);
}
