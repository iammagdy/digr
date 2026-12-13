import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAPTCHA_FAILED_AR, CAPTCHA_LOAD_TIMEOUT_MS, CAPTCHA_PENDING_AR, CAPTCHA_RETRY_AR, CAPTCHA_UNAVAILABLE_AR, CAPTCHA_WAIT_MS, CaptchaUnavailableError, TURNSTILE_SCRIPT_TIMEOUT_MS, TURNSTILE_SCRIPT_URL,
  captchaAwareMessage, captchaSiteKey, createCaptchaController, isCaptchaFailure, isCaptchaVerifierError, withCaptcha, type TurnstileApi,
} from "../src/lib/captcha";
import { CaptchaWidget } from "../src/components/CaptchaWidget";
import { authFailureMessageAr } from "../src/lib/authHelp";

/** DT-20261213-trial-points part E, PR-E1: the captcha core (v2: fail-open to the server, a script loader with its own deadline). Nothing imports it yet: no form changes in this PR. */

const BOX = {} as HTMLElement;
function fakeTurnstile() {
  const renders: Array<Record<string, any>> = [];
  const api = { render: vi.fn((_el: HTMLElement, o: Record<string, any>) => { renders.push(o); return `w${renders.length}`; }), reset: vi.fn(), remove: vi.fn() };
  return { api: api as unknown as TurnstileApi & typeof api, renders, last: () => renders[renders.length - 1] };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
async function booted(siteKey: string | null = "KEY-1") {
  const t = fakeTurnstile();
  const loadApi = vi.fn(async () => t.api);
  const c = createCaptchaController({ siteKey, loadApi });
  c.mount(BOX);
  await flush();
  return { c, t, loadApi };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe("1. the site key: a public variable, absent = captcha off", () => {
  it.each([[undefined], [""], ["   "]])("1a. %j is off", (v) => {
    if (v === undefined) vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", undefined as any); else vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", v);
    expect(captchaSiteKey()).toBeNull();
  });
  it("1b. a set key is returned trimmed (counter of 1a)", () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "  0xABC  ");
    expect(captchaSiteKey()).toBe("0xABC");
  });
  it("1c. the variable name is written in ONE source file, and no site key value is written anywhere in src", () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(n) ? [p] : []; });
    const files = walk("src");
    expect(files.filter((f) => readFileSync(f, "utf8").includes("NEXT_PUBLIC_TURNSTILE_SITE_KEY"))).toEqual([join("src", "lib", "captcha.ts")]);
    expect(files.filter((f) => /["'`][0-3]x[0-9A-Za-z_-]{20,}["'`]/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});

describe("2. key missing: off, nothing loads, nothing waits", () => {
  it("2a. no script load, no widget, no token, state off", async () => {
    const { c, loadApi, t } = await booted(null);
    expect(c.getState()).toEqual({ status: "off", token: null });
    expect(loadApi).not.toHaveBeenCalled();
    expect(t.api.render).not.toHaveBeenCalled();
    expect(await c.takeToken()).toBeNull();
    c.retry(); c.destroy();
    expect(t.api.reset).not.toHaveBeenCalled();
  });
  it("2b. withCaptcha runs the call ONCE with no token (today's call), and never asks for a token", async () => {
    const { c } = await booted(null);
    const take = vi.spyOn(c, "takeToken");
    const call = vi.fn(async (t?: string) => ({ t }));
    expect(await withCaptcha(c, call)).toEqual({ t: undefined });
    expect(call).toHaveBeenCalledTimes(1);
    expect(take).not.toHaveBeenCalled();
  });
});

describe("3. key present: the widget is drawn Arabic, a token is handed over once", () => {
  it("3a. render options: site key, Arabic, no auto refresh, shows itself only when it must", async () => {
    const { c, t } = await booted("KEY-1");
    expect(t.api.render).toHaveBeenCalledTimes(1);
    expect(t.last()).toMatchObject({ sitekey: "KEY-1", language: "ar-eg", appearance: "interaction-only", "refresh-expired": "manual", size: "flexible" });
    expect(c.getState()).toEqual({ status: "loading", token: null });
  });
  it("3b. a token arrives, is handed out ONCE, and a fresh one is asked for at once (never reused)", async () => {
    const { c, t } = await booted();
    t.last().callback("T1");
    expect(c.getState()).toEqual({ status: "ready", token: "T1" });
    expect(await c.takeToken()).toBe("T1");
    expect(t.api.reset).toHaveBeenCalledTimes(1);
    expect(c.getState()).toEqual({ status: "loading", token: null });
    const second = c.takeToken();
    t.last().callback("T2");
    expect(await second).toBe("T2");
  });
  it("3c. withCaptcha passes the token to the call; each call gets its own (counter: two calls, two tokens)", async () => {
    const { c, t } = await booted();
    const seen: Array<string | undefined> = [];
    t.last().callback("A");
    await withCaptcha(c, async (tok) => { seen.push(tok); });
    const p = withCaptcha(c, async (tok) => { seen.push(tok); });
    t.last().callback("B");
    await p;
    expect(seen).toEqual(["A", "B"]);
  });
});

describe("4. a token that expired, or a challenge that timed out: the widget resets", () => {
  it.each(["expired-callback", "timeout-callback"])("4a. %s clears the token, asks for a new one, and the old token is never handed out", async (cb) => {
    const { c, t } = await booted();
    t.last().callback("OLD");
    t.last()[cb]();
    expect(c.getState()).toEqual({ status: "loading", token: null });
    expect(t.api.reset).toHaveBeenCalledTimes(1);
    const p = c.takeToken();
    t.last().callback("NEW");
    expect(await p).toBe("NEW");
  });
});

describe("5. a failure never blocks the button forever", () => {
  it("5a. error-callback: state error, no token, takeToken answers null at once (no waiting)", async () => {
    const { c, t } = await booted();
    expect(t.last()["error-callback"]()).toBe(true);
    expect(c.getState()).toEqual({ status: "error", token: null });
    expect(await c.takeToken()).toBeNull();
  });
  it("5b. retry() asks the widget again, and a token then works", async () => {
    const { c, t } = await booted();
    t.last()["error-callback"]();
    c.retry();
    expect(c.getState().status).toBe("loading");
    expect(t.api.reset).toHaveBeenCalledTimes(1);
    t.last().callback("T9");
    expect(await c.takeToken()).toBe("T9");
  });
  it("5c. the script failed to load: error; retry() loads it AGAIN (not the cached failure) and draws the widget", async () => {
    const t = fakeTurnstile();
    const loadApi = vi.fn<(o?: { fresh?: boolean }) => Promise<TurnstileApi>>().mockRejectedValueOnce(new Error("blocked")).mockResolvedValue(t.api);
    const c = createCaptchaController({ siteKey: "K", loadApi });
    c.mount(BOX); await flush();
    expect(c.getState()).toEqual({ status: "error", token: null });
    c.retry(); await flush();
    expect(loadApi).toHaveBeenCalledTimes(2);
    expect(loadApi).toHaveBeenNthCalledWith(1);
    expect(loadApi).toHaveBeenNthCalledWith(2, { fresh: true }); // the retry asks for a FRESH load, not the shared stalled one
    expect(t.api.render).toHaveBeenCalledTimes(1);
    expect(c.getState().status).toBe("loading");
  });
  it("5d. a press waits for a late token, but only CAPTCHA_WAIT_MS, measured on the fake clock: not over at 9,999 ms, over at exactly 10,000 ms with null and state error (counter: a token at 9,999 ms is used)", async () => {
    expect(CAPTCHA_WAIT_MS).toBe(10_000);
    const slow = await booted();
    let early: string | null | undefined; let earlyDone = false;
    const pe = slow.c.takeToken().then((v) => { early = v; earlyDone = true; });
    await vi.advanceTimersByTimeAsync(CAPTCHA_WAIT_MS - 1);
    expect(earlyDone).toBe(false);
    slow.t.last().callback("LATE");
    await pe;
    expect(early).toBe("LATE");
    const dead = await booted();
    let value: string | null | undefined = "unset"; let done = false;
    const pd = dead.c.takeToken().then((v) => { value = v; done = true; });
    await vi.advanceTimersByTimeAsync(CAPTCHA_WAIT_MS - 1);
    expect(done).toBe(false);
    expect(dead.c.getState().status).toBe("loading");
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    await pd;
    expect(value).toBeNull();
    expect(dead.c.getState().status).toBe("error");
  });
  it("5e. a widget silent for CAPTCHA_LOAD_TIMEOUT_MS is shown as failed (so the retry button appears without any press)", async () => {
    const { c } = await booted();
    await vi.advanceTimersByTimeAsync(CAPTCHA_LOAD_TIMEOUT_MS - 1);
    expect(c.getState().status).toBe("loading");
    await vi.advanceTimersByTimeAsync(1);
    expect(c.getState().status).toBe("error");
  });
  it("5e2. a box the customer must tick (before-interactive): NO load timer runs, the widget is not called failed however long they take; a press says «finish the step above», makes no call, and does not fail the widget", async () => {
    const { c, t } = await booted();
    expect(t.last()["before-interactive-callback"]).toBeTypeOf("function");
    t.last()["before-interactive-callback"]();
    expect(c.getState().status).toBe("challenge");
    await vi.advanceTimersByTimeAsync(CAPTCHA_LOAD_TIMEOUT_MS * 5);
    expect(c.getState().status).toBe("challenge");
    const call = vi.fn(async (tok?: string) => tok);
    const err = await withCaptcha(c, call).catch((e) => e);
    expect(err).toBeInstanceOf(CaptchaUnavailableError);
    expect(err.reason).toBe("challenge");
    expect(captchaAwareMessage(err, "x")).toBe(CAPTCHA_PENDING_AR);
    expect(call).not.toHaveBeenCalled();
    expect(c.getState().status).toBe("challenge");
    t.last().callback("TOK-H");
    expect(c.getState()).toEqual({ status: "ready", token: "TOK-H" });
    expect(await withCaptcha(c, call)).toBe("TOK-H");
  });
  it("5e3. counter: without a visible box the load timer still ends in error, the call then goes tokenless (fail-open), and a server refusal reads as the plain unavailable line", async () => {
    const { c } = await booted();
    await vi.advanceTimersByTimeAsync(CAPTCHA_LOAD_TIMEOUT_MS);
    expect(c.getState().status).toBe("error");
    const call = vi.fn(async () => 1);
    expect(await withCaptcha(c, call)).toBe(1); // fail-open: the server decides
    expect(call).toHaveBeenCalledWith(undefined);
    const err = await withCaptcha(c, async () => { throw { code: "captcha_failed", status: 400 }; }).catch((e) => e);
    expect(err.reason).toBe("load");
    expect(captchaAwareMessage(err, "x")).toBe(CAPTCHA_UNAVAILABLE_AR);
  });
  it("5f. an invalid site key (render throws) is an error state, not a crash", async () => {
    const t = fakeTurnstile();
    t.api.render.mockImplementation(() => { throw new Error("invalid sitekey"); });
    const c = createCaptchaController({ siteKey: "BAD", loadApi: async () => t.api });
    c.mount(BOX); await flush();
    expect(c.getState().status).toBe("error");
  });
});

describe("6. strict-mode remount: destroy then mount again", () => {
  it("6a. destroy removes the widget; a second mount draws a new one; a callback of the FIRST widget no longer changes the state", async () => {
    const { c, t } = await booted();
    const firstCallback = t.last().callback;
    c.destroy();
    expect(t.api.remove).toHaveBeenCalledWith("w1");
    c.mount(BOX); await flush();
    expect(t.api.render).toHaveBeenCalledTimes(2);
    firstCallback("STALE");
    expect(c.getState()).toEqual({ status: "loading", token: null });
    t.last().callback("FRESH");
    expect(await c.takeToken()).toBe("FRESH");
  });
});

describe("7. withCaptcha: key present, no token = the call goes WITHOUT a token and the server decides (fail-open), except while the customer must tick the box", () => {
  const captchaRefusal = () => Object.assign(new Error("captcha protection: request disallowed (no captcha_token found)"), { code: "captcha_failed", status: 400 });
  it("7a. widget in error: the call is made ONCE with no token, and its result comes back untouched (enforcement off = it simply works)", async () => {
    const { c, t } = await booted();
    t.last()["error-callback"]();
    const call = vi.fn(async (tok?: string) => ({ data: "ok", tok }));
    expect(await withCaptcha(c, call)).toEqual({ data: "ok", tok: undefined });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(undefined);
  });
  it("7b. a silent widget: the call waits the whole CAPTCHA_WAIT_MS (none at 9,999 ms), then goes once with no token", async () => {
    const { c } = await booted();
    const call = vi.fn(async () => "ok");
    const p = withCaptcha(c, call);
    await vi.advanceTimersByTimeAsync(CAPTCHA_WAIT_MS - 1);
    expect(call).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBe("ok");
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(undefined);
  });
  it("7c. no token and the server refuses (thrown): CaptchaUnavailableError(load), the plain unavailable line, still ONE call", async () => {
    const { c, t } = await booted();
    t.last()["error-callback"]();
    const call = vi.fn(async () => { throw captchaRefusal(); });
    const err = await withCaptcha(c, call).catch((e) => e);
    expect(err).toBeInstanceOf(CaptchaUnavailableError);
    expect(err.reason).toBe("load");
    expect(captchaAwareMessage(err, "x")).toBe(CAPTCHA_UNAVAILABLE_AR);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("7d. no token and the server refuses (returned as { error }, the way supabase-js answers): the same CaptchaUnavailableError(load)", async () => {
    const { c, t } = await booted();
    t.last()["error-callback"]();
    const call = vi.fn(async () => ({ data: null, error: captchaRefusal() }));
    const err = await withCaptcha(c, call).catch((e) => e);
    expect(err).toBeInstanceOf(CaptchaUnavailableError);
    expect(err.reason).toBe("load");
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("7e. counter: no token and a DIFFERENT failure (rate limit, wrong password) is passed on unchanged, thrown or returned", async () => {
    const { c, t } = await booted();
    t.last()["error-callback"]();
    const limit = { status: 429, code: "over_request_rate_limit", message: "rate" };
    expect(await withCaptcha(c, async () => ({ error: limit })).catch((e) => `threw ${String(e?.name)}`)).toEqual({ error: limit });
    expect(await withCaptcha(c, async () => { throw limit; }).catch((e) => e)).toBe(limit);
    expect(await withCaptcha(c, async () => ({ data: 1, error: null })).catch((e) => `threw ${String(e?.name)}`)).toEqual({ data: 1, error: null });
  });
  it("7f. counter: a call that DID carry a token and was refused comes back as the raw refusal (the «try again» line), not converted", async () => {
    const { c, t } = await booted();
    t.last().callback("TOK-1");
    const refusal = captchaRefusal();
    const err = await withCaptcha(c, async (tok) => { expect(tok).toBe("TOK-1"); throw refusal; }).catch((e) => e);
    expect(err).toBe(refusal);
    expect(captchaAwareMessage(err, "x")).toBe(CAPTCHA_FAILED_AR);
    t.last().callback("TOK-2");
    const returned = { error: refusal };
    expect(await withCaptcha(c, async () => returned)).toBe(returned);
  });
  it("7g. one token = exactly one call: after a token is used the next call cannot reuse it", async () => {
    const { c, t } = await booted();
    t.last().callback("ONLY-ONCE");
    const calls: Array<string | undefined> = [];
    const call = async (tok?: string) => { calls.push(tok); return 1; };
    await withCaptcha(c, call);
    const second = withCaptcha(c, call);
    await vi.advanceTimersByTimeAsync(CAPTCHA_WAIT_MS);
    await second;
    expect(calls).toEqual(["ONLY-ONCE", undefined]);
  });
});

describe("8. the words the customer reads", () => {
  it("8a. captcha_failed (HTTP 400 from the sign-in service) and the unavailable case have their own Arabic line", () => {
    expect(isCaptchaFailure({ code: "captcha_failed", status: 400, message: "captcha protection: request disallowed (timeout-or-duplicate)" })).toBe(true);
    expect(captchaAwareMessage({ code: "captcha_failed", status: 400 }, "x")).toBe(CAPTCHA_FAILED_AR);
    expect(captchaAwareMessage(new CaptchaUnavailableError(), "x")).toBe(CAPTCHA_UNAVAILABLE_AR);
  });
  it("8b. counter: every other failure reads exactly as before (rate limit, wrong password, offline, unknown = the page's own fallback)", () => {
    for (const e of [{ status: 429, code: "over_request_rate_limit" }, { status: 400, code: "invalid_credentials", message: "Invalid login credentials" }, { message: "Failed to fetch" }, { status: 500, message: "boom" }, undefined]) {
      expect(isCaptchaFailure(e)).toBe(false);
      expect(captchaAwareMessage(e, "fallback")).toBe(authFailureMessageAr(e, "fallback"));
    }
  });
  it("8b2. the captcha check broke inside the sign-in service (HTTP 500 «captcha verification process failed»): the captcha line; counter: any other 500, or the same words with another status, is not matched", () => {
    const e = { status: 500, code: "unexpected_failure", message: "captcha verification process failed" };
    expect(isCaptchaVerifierError(e)).toBe(true);
    expect(captchaAwareMessage(e, "x")).toBe(CAPTCHA_FAILED_AR);
    expect(isCaptchaFailure(e)).toBe(false);
    for (const o of [{ status: 500, message: "Database error saving new user" }, { status: 400, message: "captcha verification process failed" }, { message: "captcha verification process failed" }, undefined, null]) expect(isCaptchaVerifierError(o)).toBe(false);
  });
  it("8c. the lines are plain Arabic with an action, and no technical word", () => {
    for (const s of [CAPTCHA_FAILED_AR, CAPTCHA_UNAVAILABLE_AR, CAPTCHA_RETRY_AR, CAPTCHA_PENDING_AR]) { expect(s).toMatch(/[؀-ۿ]/); expect(s).not.toMatch(/captcha|turnstile|token|cloudflare/i); }
  });
});

describe("9. the script loader", () => {
  function fakeDom(opts: { preloaded?: boolean } = {}) {
    const appended: any[] = [];
    const win: any = {};
    if (opts.preloaded) win.turnstile = { render() {}, reset() {}, remove() {} };
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", { createElement: () => ({ remove: vi.fn() }), head: { appendChild: (s: any) => { appended.push(s); } } });
    return { win, appended };
  }
  it("9a. window.turnstile already there: no second script", async () => {
    const { appended } = fakeDom({ preloaded: true });
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    await expect(loadTurnstileApi()).resolves.toBeTruthy();
    expect(appended).toHaveLength(0);
  });
  it("9b. two callers share ONE script from Cloudflare's exact URL", async () => {
    const { win, appended } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    const a = loadTurnstileApi(), b = loadTurnstileApi();
    expect(appended).toHaveLength(1);
    expect(appended[0].src).toBe(TURNSTILE_SCRIPT_URL);
    expect(TURNSTILE_SCRIPT_URL).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
    win.turnstile = { render() {}, reset() {}, remove() {} };
    appended[0].onload();
    expect(await a).toBe(await b);
  });
  it("9c. a failed load is forgotten: the next call injects the script again (counter of 9b)", async () => {
    const { appended } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    const first = loadTurnstileApi();
    appended[0].onerror();
    await expect(first).rejects.toThrow();
    expect(appended[0].remove).toHaveBeenCalled();
    void loadTurnstileApi();
    expect(appended).toHaveLength(2);
  });
});

describe("9b. the script loader has its own deadline, and a retry starts a FRESH load", () => {
  function fakeDom() {
    const appended: any[] = [];
    const win: any = {};
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", { createElement: () => ({ remove: vi.fn() }), head: { appendChild: (s: any) => { appended.push(s); } } });
    const ready = () => { win.turnstile = { render: vi.fn(() => "w1"), reset: vi.fn(), remove: vi.fn() }; return win.turnstile; };
    return { win, appended, ready };
  }
  const tracked = (p: Promise<unknown>) => { const s = { state: "pending" as "pending" | "resolved" | "rejected" }; p.then(() => { s.state = "resolved"; }, () => { s.state = "rejected"; }); return s; };
  it("9d. a script that stays silent: pending at 14,999 ms, rejected at exactly 15,000 ms, its <script> removed and handlers detached; the next call loads again", async () => {
    expect(TURNSTILE_SCRIPT_TIMEOUT_MS).toBe(15_000);
    expect(TURNSTILE_SCRIPT_TIMEOUT_MS).toBeLessThan(CAPTCHA_LOAD_TIMEOUT_MS);
    const { appended } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    const a = loadTurnstileApi();
    const s = tracked(a);
    a.catch(() => {});
    await vi.advanceTimersByTimeAsync(TURNSTILE_SCRIPT_TIMEOUT_MS - 1);
    expect(s.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(s.state).toBe("rejected");
    expect(appended[0].remove).toHaveBeenCalledTimes(1);
    expect(appended[0].onload).toBeNull();
    expect(appended[0].onerror).toBeNull();
    void loadTurnstileApi().catch(() => {});
    expect(appended).toHaveLength(2);
  });
  it("9e. a late event of the timed-out attempt does nothing: it cannot resolve, reject or disturb the NEW attempt", async () => {
    const { appended, ready } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    const a = loadTurnstileApi(); a.catch(() => {});
    const oldLoad = appended[0].onload, oldError = appended[0].onerror;
    await vi.advanceTimersByTimeAsync(TURNSTILE_SCRIPT_TIMEOUT_MS);
    const b = loadTurnstileApi();
    const sb = tracked(b);
    expect(appended).toHaveLength(2);
    oldError(); oldLoad();
    await vi.advanceTimersByTimeAsync(0);
    expect(sb.state).toBe("pending");
    expect(appended[0].remove).toHaveBeenCalledTimes(1); // the old attempt ended once; a late event does not act again
    expect(appended[1].remove).not.toHaveBeenCalled();
    ready();
    appended[1].onload();
    await expect(b).resolves.toBeTruthy();
  });
  it("9f. retry before the deadline (fresh): the stalled attempt is thrown away at once, its script removed and handlers detached, a second script is loaded, and the old events are inert", async () => {
    const { appended, ready } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    const old = loadTurnstileApi();
    const so = tracked(old); old.catch(() => {});
    const oldLoad = appended[0].onload;
    await vi.advanceTimersByTimeAsync(5_000);
    const fresh = loadTurnstileApi({ fresh: true });
    const sf = tracked(fresh);
    await vi.advanceTimersByTimeAsync(0);
    expect(so.state).toBe("rejected");
    expect(appended).toHaveLength(2);
    expect(appended[0].remove).toHaveBeenCalledTimes(1);
    expect(appended[0].onload).toBeNull();
    ready();
    oldLoad(); // late event of the discarded attempt
    await vi.advanceTimersByTimeAsync(0);
    expect(appended[0].remove).toHaveBeenCalledTimes(1);
    expect(sf.state).toBe("pending");
    appended[1].onload();
    await expect(fresh).resolves.toBeTruthy();
    // the fresh attempt has its OWN full deadline, counted from its start (not the old one's)
  });
  it("9g. the fresh attempt gets its own full deadline; counter: without {fresh:true} a pending attempt is still shared (no second script)", async () => {
    const { appended } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    const a = loadTurnstileApi(); a.catch(() => {});
    await vi.advanceTimersByTimeAsync(10_000);
    const shared = loadTurnstileApi();
    expect(shared).toBe(a);
    expect(appended).toHaveLength(1);
    const f = loadTurnstileApi({ fresh: true }); const sf = tracked(f); f.catch(() => {});
    await vi.advanceTimersByTimeAsync(TURNSTILE_SCRIPT_TIMEOUT_MS - 1);
    expect(sf.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(sf.state).toBe("rejected");
  });
  it("9h. {fresh:true} with nothing pending just loads (no extra script, nothing removed)", async () => {
    const { appended } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    void loadTurnstileApi({ fresh: true }).catch(() => {});
    expect(appended).toHaveLength(1);
    expect(appended[0].remove).not.toHaveBeenCalled();
  });
  it("9i. controller + real loader: stalled script -> error at 15 s -> retry = a second script -> the widget draws -> its token is used by exactly one call", async () => {
    const { appended, ready } = fakeDom();
    const { loadTurnstileApi, createCaptchaController: make, withCaptcha: wc } = await import("../src/lib/captcha");
    const c = make({ siteKey: "K", loadApi: loadTurnstileApi });
    c.mount(BOX);
    await vi.advanceTimersByTimeAsync(TURNSTILE_SCRIPT_TIMEOUT_MS);
    expect(c.getState().status).toBe("error");
    expect(appended).toHaveLength(1);
    c.retry();
    expect(c.getState().status).toBe("loading");
    expect(appended).toHaveLength(2);
    const api = ready();
    appended[1].onload();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.render).toHaveBeenCalledTimes(1);
    (api.render.mock.calls[0] as any[])[1].callback("TOK-A");
    const calls: Array<string | undefined> = [];
    const call = async (tok?: string) => { calls.push(tok); return 1; };
    await wc(c, call);
    expect(calls).toEqual(["TOK-A"]);
    const second = wc(c, call);
    await vi.advanceTimersByTimeAsync(CAPTCHA_WAIT_MS);
    await second;
    expect(calls).toEqual(["TOK-A", undefined]);
  });
  it("9k. every later attempt asks for its OWN address (a browser can join a new <script> to the old still-pending request); the first one is Cloudflare's exact address", async () => {
    const { appended } = fakeDom();
    const { loadTurnstileApi } = await import("../src/lib/captcha");
    void loadTurnstileApi().catch(() => {});
    void loadTurnstileApi({ fresh: true }).catch(() => {});
    void loadTurnstileApi({ fresh: true }).catch(() => {});
    expect(appended.map((s: any) => s.src)).toEqual([TURNSTILE_SCRIPT_URL, `${TURNSTILE_SCRIPT_URL}&attempt=1`, `${TURNSTILE_SCRIPT_URL}&attempt=2`]);
  });
  it("9j. retry pressed while the FIRST script is still pending: the first attempt's answer (late failure) cannot spoil the new start", async () => {
    const { appended, ready } = fakeDom();
    const { loadTurnstileApi, createCaptchaController: make } = await import("../src/lib/captcha");
    const c = make({ siteKey: "K", loadApi: loadTurnstileApi });
    c.mount(BOX);
    await vi.advanceTimersByTimeAsync(2_000);
    const oldError = appended[0].onerror;
    c.retry();
    expect(appended).toHaveLength(2);
    oldError();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.getState().status).toBe("loading");
    const api = ready();
    appended[1].onload();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.render).toHaveBeenCalledTimes(1);
  });
});

describe("10. the widget component", () => {
  const ctl = (status: "off" | "loading" | "ready" | "error") => ({ controller: createCaptchaController({ siteKey: status === "off" ? null : "K", loadApi: async () => fakeTurnstile().api }), status });
  it("10a. key missing: renders NOTHING (counter of 10b)", () => {
    expect(renderToStaticMarkup(createElement(CaptchaWidget, { captcha: ctl("off") }))).toBe("");
  });
  it("10b. key present: a right-to-left box with the widget slot, no error block, no button", () => {
    const html = renderToStaticMarkup(createElement(CaptchaWidget, { captcha: ctl("loading") }));
    expect(html).toContain('data-testid="captcha"');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('data-testid="captcha-box"');
    expect(html).not.toContain("captcha-error");
    expect(html).not.toContain("<button");
  });
  it("10c. failed: the Arabic message and a type=button retry button (never a submit)", () => {
    const html = renderToStaticMarkup(createElement(CaptchaWidget, { captcha: ctl("error") }));
    expect(html).toContain(CAPTCHA_UNAVAILABLE_AR);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>[^<]*إعادة المحاولة/);
    expect(html).toContain('role="alert"');
  });
  it("10d. the retry button is wired to controller.retry() (static markup cannot press it, so the source is pinned; QA presses it in the browser)", () => {
    const src = readFileSync("src/components/CaptchaWidget.tsx", "utf8");
    expect(src).toMatch(/<button type="button" onClick=\{\(\) => controller\.retry\(\)\}/);
    expect(src).toContain('dir="rtl"');
  });
});
