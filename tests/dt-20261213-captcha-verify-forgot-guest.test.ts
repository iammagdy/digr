import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CAPTCHA_FAILED_AR, CAPTCHA_PENDING_AR, CAPTCHA_UNAVAILABLE_AR } from "../src/lib/captcha";
import { RESET_RATE_LIMIT_AR, runResend, runResetRequest, type Sends } from "../src/lib/authCaptchaFlows";
import { RESEND_LIMIT_REACHED_AR } from "../src/lib/authHelp";

/**
 * DT-20261213-trial-points part E, PR-E3 (v2): the resend and reset calls carry the token and keep their own rules, EVERY direct sign-in-service call in the
 * browser files that Supabase Auth guards carries one, and the guest door (/api/chat, admin API) has no captcha in it.
 * The resend and reset rules live in src/lib/authCaptchaFlows.ts and are tested as behaviour; the pages are pinned as source (no DOM environment, QA presses the real buttons, PLAN-E §8).
 */
const read = (p: string) => readFileSync(p, "utf8");
const norm = (p: string) => p.replaceAll("\\", "/");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(n) ? [p] : []; });
const SRC = walk("src");

/** The text of a call from its method name to its closing parenthesis. */
function callBlock(text: string, from: number): string {
  let depth = 0, started = false;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "(") { depth++; started = true; } else if (text[i] === ")") { depth--; if (started && depth === 0) return text.slice(from, i + 1); }
  }
  return text.slice(from);
}
// Supabase Auth guards exactly these client calls with the captcha (auth source: verifyCaptcha on /signup, /token (password grant), /recover, /resend, /magiclink, /otp, /sso).
const GUARDED = /\bauth\s*\.\s*(signUp|signInWithPassword|signInWithOtp|signInAnonymously|signInWithSSO|resend|resetPasswordForEmail)\s*\(/g;

describe("1. every guarded sign-in-service call in src carries captchaToken", () => {
  const found: Array<{ file: string; method: string; block: string }> = [];
  for (const file of SRC) {
    const t = read(file);
    for (const m of t.matchAll(GUARDED)) found.push({ file, method: m[1], block: callBlock(t, m.index!) });
  }
  it("1a. exactly the four known calls exist today: signInWithPassword, signUp (useUser), resend (verify), resetPasswordForEmail (forgot)", () => {
    expect(found.map((f) => `${norm(f.file)}:${f.method}`).sort()).toEqual([
      "src/app/forgot/page.tsx:resetPasswordForEmail",
      "src/app/verify/page.tsx:resend",
      "src/hooks/useUser.tsx:signInWithPassword",
      "src/hooks/useUser.tsx:signUp",
    ]);
  });
  it.each(found.map((f) => [`${norm(f.file)}:${f.method}`, f.block] as const))("1b. %s passes captchaToken", (_n, block) => {
    expect(block).toContain("captchaToken");
  });
  it("1c. counter: the calls Supabase Auth does NOT guard have no token (the reset page, the e-mail link, settings, the callback)", () => {
    for (const [file, call] of [["src/app/reset/page.tsx", "verifyOtp"], ["src/app/reset/page.tsx", "exchangeCodeForSession"], ["src/app/reset/page.tsx", "updateUser"], ["src/app/verify/page.tsx", "verifyOtp"], ["src/app/auth/callback/route.ts", "exchangeCodeForSession"], ["src/app/dashboard/settings/page.tsx", "updateUser"]] as const) {
      const t = read(file);
      const at = t.indexOf(`.${call}(`);
      expect(at, `${file} ${call}`).toBeGreaterThan(-1);
      expect(callBlock(t, at)).not.toContain("captchaToken");
    }
  });
});

describe("1d. the inventory guard is wider than the four names (what it covers, and what it does not)", () => {
  // Covers: every `.auth` in a BROWSER file (a "use client" file, src/hooks, src/components, src/lib/supabase/client*) must be a direct call of a method we know.
  // A new method, an alias (`const a = x.auth`), destructuring or bracket access in a browser file fails here, so a new Auth door cannot appear without this list changing.
  // Does NOT cover: a wrapper library, a computed property name built from strings, third-party code, or server files (those use the service role or a bearer token, which the service does not ask a captcha of).
  const KNOWN = new Set(["signUp", "signInWithPassword", "resend", "resetPasswordForEmail", "getUser", "getSession", "updateUser", "verifyOtp", "exchangeCodeForSession", "signOut", "refreshSession", "onAuthStateChange"]);
  const isBrowserFile = (file: string, text: string) => /^\s*["']use client["']/.test(text) || /^src\/(hooks|components)\//.test(norm(file)) || norm(file).startsWith("src/lib/supabase/client");
  /** Problems found in one file's text; empty = fine. */
  function problems(file: string, text: string): string[] {
    const out: string[] = [];
    for (const m of text.matchAll(/\bauth\b/g)) {
      const before = text.slice(Math.max(0, m.index! - 3), m.index!);
      const after = text.slice(m.index! + 4, m.index! + 60);
      if (!/\.$/.test(before)) { if (/^\s*\[/.test(after)) out.push(`${file}: bracket access on auth`); continue; }
      const call = /^\s*\??\.\s*(\w+)/.exec(after);
      if (!call) out.push(`${file}: .auth used without a direct method call (alias, destructuring or pass-through)`);
      else if (!KNOWN.has(call[1])) out.push(`${file}: .auth.${call[1]} is not a known call`);
    }
    for (const m of text.matchAll(/\.(signInWithOtp|signInAnonymously|signInWithOAuth|signInWithSSO|signInWithWeb3|signInWithPasskey|signInWithIdToken)\b/g)) out.push(`${file}: ${m[1]}`);
    if (/\{[^}]*\}\s*=\s*[\w.?]*\bauth\b/.test(text)) out.push(`${file}: destructuring from auth`);
    return out;
  }
  it("1d1. every browser file in src passes the guard today", () => {
    const browser = SRC.filter((f) => isBrowserFile(f, read(f)));
    expect(browser.length).toBeGreaterThan(40);
    expect(browser.flatMap((f) => problems(norm(f), read(f)))).toEqual([]);
  });
  it("1d2. counters: the guard really fails an alias, destructuring, bracket access, an unknown method and the other sign-in doors", () => {
    expect(problems("a.tsx", "const a = supabase.auth;\na.signUp({})")).not.toEqual([]);
    expect(problems("a.tsx", "const { signUp } = supabase.auth;")).not.toEqual([]);
    expect(problems("a.tsx", 'supabase.auth["signUp"]({})')).not.toEqual([]);
    expect(problems("a.tsx", "supabase.auth.signInWithOtp({ email })")).not.toEqual([]);
    expect(problems("a.tsx", "supabase.auth.mfa.enroll({})")).not.toEqual([]);
    expect(problems("a.tsx", "x.signInWithWeb3({})")).not.toEqual([]);
    expect(problems("a.tsx", "supabase.auth.getSession()\nsupabase?.auth?.signUp({ captchaToken })")).toEqual([]);
  });
  it("1d3. no browser or server file writes a raw Auth request path (auth/v1): the captcha cannot be bypassed or missed by a hand-made request", () => {
    expect(SRC.filter((f) => /auth\/v1/.test(read(f))).map(norm)).toEqual([]);
    expect(walk("agent").filter((f) => /auth\/v1/.test(read(f))).map(norm)).toEqual([]);
  });
});

/* ---------- behaviour: resend ---------- */
const NOW = 1_000_000_000;
const refusal = () => Object.assign(new Error("captcha protection: request disallowed (timeout-or-duplicate)"), { code: "captcha_failed", status: 400 });
const OK_AR = "أرسلنا رسالة تأكيد جديدة.", FALLBACK_AR = "تعذّر إرسال الرسالة الآن. حاول بعد قليل.";

function resendHarness(o: { status?: "off" | "ready" | "error" | "challenge" | "loading"; token?: string | null; sends?: Sends; send?: (t?: string) => Promise<any> }) {
  const store = { value: o.sends ?? { count: 0, last: 0 } };
  const writes: Sends[] = [];
  const ui = { setSendsLeft: vi.fn(), setWait: vi.fn(), setSending: vi.fn(), toast: vi.fn() };
  const send = vi.fn(o.send ?? (async () => ({ error: null })));
  const takeToken = vi.fn(async () => o.token ?? null);
  const gate = { current: false };
  const deps = {
    controller: { getState: () => ({ status: o.status ?? "ready", token: null }) as any, takeToken },
    gate, readSends: () => store.value, writeSends: (v: Sends) => { writes.push(v); store.value = v; }, now: () => NOW, send,
    messages: { ok: OK_AR, fallback: FALLBACK_AR }, ui,
  };
  return { deps, store, writes, ui, send, takeToken, gate, lastToast: () => ui.toast.mock.calls.at(-1)![0] };
}
const USED = (count: number): Sends => ({ count, last: NOW - 1_000_000 });

describe("2. verify page: the press is claimed at dispatch, given back only when the captcha stopped it, and one press runs at a time", () => {
  it("2a. a good press with a token: one call carrying it, counted once, the ok line", async () => {
    const h = resendHarness({ token: "T1", sends: USED(1) });
    expect(await runResend(h.deps)).toBe("sent");
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith("T1");
    expect(h.store.value).toEqual({ count: 2, last: NOW });
    expect(h.lastToast()).toEqual({ tone: "ok", text: OK_AR });
  });
  it("2b. captcha OFF: the call carries no token and is counted, exactly as today", async () => {
    const h = resendHarness({ status: "off" });
    expect(await runResend(h.deps)).toBe("sent");
    expect(h.takeToken).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledWith(undefined);
    expect(h.store.value).toEqual({ count: 1, last: NOW });
  });
  it("2c. LOCAL unavailability: the visible box is not ticked -> nothing is sent, nothing is counted or written, the «finish the step above» line", async () => {
    const h = resendHarness({ status: "challenge", token: null, sends: USED(2) });
    expect(await runResend(h.deps)).toBe("pending");
    expect(h.send).not.toHaveBeenCalled();
    expect(h.writes).toEqual([]);
    expect(h.lastToast()).toEqual({ tone: "bad", text: CAPTCHA_PENDING_AR });
    expect(h.gate.current).toBe(false);
    expect(h.ui.setSendsLeft).not.toHaveBeenCalled();
  });
  it("2d. during the local wait for a token NOTHING is claimed or stored (a reload then costs nothing); a second tap meanwhile does nothing; the dispatch happens once afterwards", async () => {
    let release!: (t: string | null) => void;
    const h = resendHarness({ status: "loading", sends: USED(1) });
    h.deps.controller.takeToken = vi.fn(() => new Promise<string | null>((r) => { release = r; }));
    const first = runResend(h.deps);
    await Promise.resolve();
    expect(h.writes).toEqual([]);
    expect(h.store.value).toEqual(USED(1));
    expect(h.ui.setSendsLeft).not.toHaveBeenCalled();
    const second = await Promise.race([runResend(h.deps), new Promise((r) => setTimeout(() => r("not busy: it waited for a token of its own"), 20))]);
    expect(second).toBe("busy");
    expect(h.deps.controller.takeToken).toHaveBeenCalledTimes(1);
    expect(h.send).not.toHaveBeenCalled();
    release("T-LATE");
    expect(await first).toBe("sent");
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.writes).toEqual([{ count: 2, last: NOW }]);
    expect(h.gate.current).toBe(false);
    expect(h.ui.setSending).toHaveBeenLastCalledWith(false);
  });
  it("2e. the widget is unavailable and the server refuses the tokenless call (captcha_failed, returned): ONE dispatch, the press is GIVEN BACK, the unavailable line", async () => {
    const h = resendHarness({ status: "error", token: null, sends: USED(1), send: async () => ({ error: refusal() }) });
    expect(await runResend(h.deps)).toBe("given_back");
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(undefined);
    expect(h.writes).toEqual([{ count: 2, last: NOW }, USED(1)]);
    expect(h.store.value).toEqual(USED(1));
    expect(h.ui.setSendsLeft.mock.calls.at(-1)![0]).toBe(3);
    expect(h.lastToast()).toEqual({ tone: "bad", text: CAPTCHA_UNAVAILABLE_AR });
  });
  it("2f. the same, with the refusal THROWN: given back too", async () => {
    const h = resendHarness({ status: "error", token: null, sends: USED(1), send: async () => { throw refusal(); } });
    expect(await runResend(h.deps)).toBe("given_back");
    expect(h.store.value).toEqual(USED(1));
  });
  it("2g. a token was sent and the server still refuses (expired / used): given back, and the «try again» line (counter of 2e: the raw refusal, not the unavailable line)", async () => {
    const h = resendHarness({ token: "T-OLD", sends: USED(1), send: async () => ({ error: refusal() }) });
    expect(await runResend(h.deps)).toBe("given_back");
    expect(h.send).toHaveBeenCalledWith("T-OLD");
    expect(h.store.value).toEqual(USED(1));
    expect(h.lastToast()).toEqual({ tone: "bad", text: CAPTCHA_FAILED_AR });
  });
  it("2h. the reviewer's probe: three sends used + a refused captcha stays at three (never goes to four, never wraps)", async () => {
    const h = resendHarness({ status: "error", token: null, sends: USED(3), send: async () => ({ error: refusal() }) });
    await runResend(h.deps);
    expect(h.store.value).toEqual(USED(3));
    expect(h.ui.setSendsLeft.mock.calls.at(-1)![0]).toBe(1);
  });
  it("2i. counter: a real mail failure (HTTP 500) or the e-mail rate limit (429) stays COUNTED, with today's lines", async () => {
    for (const err of [{ status: 500, code: "unexpected_failure", message: "Error sending confirmation email" }, { status: 429, code: "over_email_send_rate_limit", message: "email rate limit exceeded" }]) {
      const h = resendHarness({ token: "T", sends: USED(1), send: async () => ({ error: err }) });
      expect(await runResend(h.deps)).toBe("failed");
      expect(h.store.value).toEqual({ count: 2, last: NOW });
      expect(h.writes).toHaveLength(1);
      expect(h.lastToast().tone).toBe("bad");
      expect(h.lastToast().text).not.toBe(CAPTCHA_UNAVAILABLE_AR);
      expect(h.lastToast().text).not.toBe(CAPTCHA_FAILED_AR);
    }
  });
  it("2j. a network error with no answer at all (thrown) stays counted and reads the page's own line", async () => {
    const h = resendHarness({ token: "T", send: async () => { throw new Error("boom"); } });
    expect(await runResend(h.deps)).toBe("failed");
    expect(h.store.value).toEqual({ count: 1, last: NOW });
    expect(h.lastToast()).toEqual({ tone: "bad", text: FALLBACK_AR });
  });
  it("2k. the captcha step itself broke inside the sign-in service (HTTP 500 «captcha verification process failed»): no mail went, so the press is given back", async () => {
    const h = resendHarness({ token: "T", sends: USED(1), send: async () => ({ error: { status: 500, code: "unexpected_failure", message: "captcha verification process failed" } }) });
    expect(await runResend(h.deps)).toBe("given_back");
    expect(h.store.value).toEqual(USED(1));
    expect(h.lastToast().text).toBe(CAPTCHA_FAILED_AR);
  });
  it("2l. the limit and the wait are unchanged: the fourth press is refused before any token is taken, a press inside the cool-down too", async () => {
    const h4 = resendHarness({ sends: USED(4) });
    expect(await runResend(h4.deps)).toBe("blocked");
    expect(h4.lastToast().text).toBe(RESEND_LIMIT_REACHED_AR);
    expect(h4.takeToken).not.toHaveBeenCalled();
    const hw = resendHarness({ sends: { count: 1, last: NOW - 5_000 } });
    expect(await runResend(hw.deps)).toBe("blocked");
    expect(hw.send).not.toHaveBeenCalled();
    expect(hw.ui.setWait.mock.calls.at(-1)![0]).toBe(25);
  });
  it("2m. the gate is released after every outcome (a failed press does not lock the button)", async () => {
    const h = resendHarness({ token: "T", send: async () => { throw new Error("x"); } });
    await runResend(h.deps);
    expect(h.gate.current).toBe(false);
    expect(h.ui.setSending.mock.calls.map((c) => c[0])).toEqual([true, false]);
  });
});

describe("3. verify page source: the call goes through runResend, the button is locked while one press runs, the e-mail-link branch has no captcha", () => {
  const s = read("src/app/verify/page.tsx");
  it("3a. the resend call is made inside runResend's send with emailRedirectTo kept, and the widget is drawn", () => {
    expect(s).toContain("send: (captchaToken) => createClient().auth.resend({ type: \"signup\", email, options: { emailRedirectTo: `${appBaseUrl()}/verify`, captchaToken } }),");
    expect(s).toContain("controller: captcha.controller,\n      gate: inflight,");
    expect(s).toContain("<CaptchaWidget captcha={captcha} />");
    expect(s).toContain("disabled={wait > 0 || sendsLeft === 0 || sending}");
  });
  it("3b. the page no longer writes the count itself (the helper claims it at dispatch)", () => {
    expect(s).not.toContain("writeSends({ count: sends.count + 1");
    expect(s).not.toContain("await withCaptcha(");
  });
  it("3c. the e-mail-link branch (code / token_hash) is unchanged: it never asks for a captcha", () => {
    const link = s.slice(s.indexOf("// Arriving from the email link"), s.indexOf("useEffect(() => {\n    if (!loading && !user"));
    expect(link).not.toMatch(/captcha/i);
  });
});

/* ---------- behaviour: forgot ---------- */
function resetHarness(o: { status?: "off" | "ready" | "error" | "challenge"; token?: string | null; send?: (t?: string) => Promise<any> }) {
  const ui = { setError: vi.fn(), setBusy: vi.fn(), setSent: vi.fn() };
  const send = vi.fn(o.send ?? (async () => ({ error: null })));
  const controller = { getState: () => ({ status: o.status ?? "ready", token: null }) as any, takeToken: vi.fn(async () => o.token ?? null) };
  return { deps: { controller, send, ui }, ui, send };
}
const lastError = (ui: { setError: ReturnType<typeof vi.fn> }) => ui.setError.mock.calls.at(-1)![0];

describe("4. forgot page: a refused or broken captcha is never «sent»; every other outcome reads as today; known and unknown addresses read the same", () => {
  it("4a. a good request with a token: one call carrying it, then «sent»", async () => {
    const h = resetHarness({ token: "T" });
    expect(await runResetRequest(h.deps)).toBe("sent");
    expect(h.send).toHaveBeenCalledWith("T");
    expect(h.ui.setSent).toHaveBeenCalledWith(true);
    expect(lastError(h.ui)).toBe("");
  });
  it("4b. captcha OFF: no token, one call, «sent»", async () => {
    const h = resetHarness({ status: "off" });
    expect(await runResetRequest(h.deps)).toBe("sent");
    expect(h.deps.controller.takeToken).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledWith(undefined);
  });
  it("4c. widget unavailable + the server refuses the tokenless call: the unavailable line, NOT «sent»", async () => {
    const h = resetHarness({ status: "error", send: async () => ({ error: refusal() }) });
    expect(await runResetRequest(h.deps)).toBe("error");
    expect(h.ui.setSent).not.toHaveBeenCalled();
    expect(lastError(h.ui)).toBe(CAPTCHA_UNAVAILABLE_AR);
    expect(h.ui.setBusy.mock.calls.at(-1)![0]).toBe(false);
  });
  it("4d. a token was sent and refused (returned or thrown): the «try again» line, NOT «sent»", async () => {
    for (const send of [async () => ({ error: refusal() }), async () => { throw refusal(); }]) {
      const h = resetHarness({ token: "T-OLD", send });
      expect(await runResetRequest(h.deps)).toBe("error");
      expect(h.ui.setSent).not.toHaveBeenCalled();
    }
    const h = resetHarness({ token: "T-OLD", send: async () => ({ error: refusal() }) });
    await runResetRequest(h.deps);
    expect(lastError(h.ui)).toBe(CAPTCHA_FAILED_AR);
  });
  it("4e. the verifier broke inside the sign-in service (500 «captcha verification process failed», returned or thrown): the captcha line, NOT «sent»; counter: another 500 is the silent «sent» it is today", async () => {
    const verifier = { status: 500, code: "unexpected_failure", message: "captcha verification process failed" };
    for (const send of [async () => ({ error: verifier }), async () => { throw verifier; }]) {
      const h = resetHarness({ token: "T", send });
      expect(await runResetRequest(h.deps)).toBe("error");
      expect(lastError(h.ui)).toBe(CAPTCHA_FAILED_AR);
      expect(h.ui.setSent).not.toHaveBeenCalled();
    }
    const other = resetHarness({ token: "T", send: async () => ({ error: { status: 500, message: "Error sending recovery email" } }) });
    expect(await runResetRequest(other.deps)).toBe("sent");
  });
  it("4f. the visible box not ticked yet: no call, the «finish the step above» line, not «sent»", async () => {
    const h = resetHarness({ status: "challenge", token: null });
    expect(await runResetRequest(h.deps)).toBe("error");
    expect(h.send).not.toHaveBeenCalled();
    expect(lastError(h.ui)).toBe(CAPTCHA_PENDING_AR);
  });
  it("4g. counter: the rate limit says so (returned 429 / over_request_rate_limit, thrown 429), and every other failure stays the silent «sent» (never tells which addresses exist)", async () => {
    for (const send of [async () => ({ error: { status: 429 } }), async () => ({ error: { code: "over_request_rate_limit" } }), async () => { throw { status: 429 }; }, async () => { throw { code: 429 }; }]) {
      const h = resetHarness({ token: "T", send });
      expect(await runResetRequest(h.deps)).toBe("error");
      expect(lastError(h.ui)).toBe(RESET_RATE_LIMIT_AR);
    }
    for (const send of [async () => ({ error: { status: 400, code: "user_not_found" } }), async () => { throw new Error("network"); }, async () => ({ error: null })]) {
      const h = resetHarness({ token: "T", send });
      expect(await runResetRequest(h.deps)).toBe("sent");
      expect(h.ui.setSent).toHaveBeenCalledWith(true);
    }
  });
  it("4h. a known and an unknown address get the SAME feedback in each case (the helper never looks at the address, and the captcha check runs before the service looks the address up)", async () => {
    const outcomes = async (send: (t?: string) => Promise<any>, base: Parameters<typeof resetHarness>[0]) => {
      const h = resetHarness({ ...base, send });
      const r = await runResetRequest(h.deps);
      return JSON.stringify([r, h.ui.setError.mock.calls, h.ui.setSent.mock.calls, h.ui.setBusy.mock.calls]);
    };
    const known = (t?: string) => Promise.resolve({ error: t ? null : refusal() });
    const unknown = (t?: string) => Promise.resolve({ error: t ? null : refusal() });
    expect(await outcomes(known, { token: "T" })).toBe(await outcomes(unknown, { token: "T" }));
    expect(await outcomes(known, { status: "error" })).toBe(await outcomes(unknown, { status: "error" }));
  });
  it("4i. the page: wrapped through runResetRequest with redirectTo kept and the token passed, the widget is drawn above the button", () => {
    const s = read("src/app/forgot/page.tsx");
    expect(s).toContain("send: (captchaToken) => createClient().auth.resetPasswordForEmail(email.trim(), { redirectTo: `${appBaseUrl()}/reset`, captchaToken }),");
    expect(s).toContain("<CaptchaWidget captcha={captcha} />");
    expect(s).toContain("controller: captcha.controller,");
    expect(s.indexOf("<CaptchaWidget captcha={captcha} />")).toBeLessThan(s.indexOf('type="submit"'));
    expect(s.indexOf("navigator.onLine")).toBeLessThan(s.indexOf("await runResetRequest("));
    expect(s.match(/setSent\(true\)/g)).toBeNull(); // «sent» is decided only inside the helper
  });
});

describe("5. the guest door is untouched: /api/chat makes guests with the service-role admin API, which the sign-in service does not ask a captcha of", () => {
  const route = read("src/app/api/chat/route.ts");
  it("5a. the guest account is made by auth.admin.createUser on createAdminClient (service role), with no captcha field and no browser sign-in", () => {
    expect(route).toContain("const tables = createAdminClient();");
    expect(route).toMatch(/tables\.auth\.admin\.createUser\(\{[\s\S]*?user_metadata: \{ is_guest: true \},\s*\}\)/);
    expect(callBlock(route, route.indexOf("tables.auth.admin.createUser("))).not.toMatch(/captcha/i);
    expect(read("src/lib/supabase/server.ts")).toContain("createSupabaseClient(supabaseUrl, serviceRoleKey");
    expect(route).not.toMatch(/\.signInWith|\.signUp\(|auth\.resend|resetPasswordForEmail/);
  });
  it("5b. no server file and no route imports or mentions the captcha (src/app/api, src/lib/server, src/middleware.ts, src/lib/supabase)", () => {
    const server = SRC.filter((f) => /^src[\\/](app[\\/]api|lib[\\/]server|lib[\\/]supabase)[\\/]/.test(f) || norm(f) === "src/middleware.ts");
    expect(server.length).toBeGreaterThan(50);
    expect(server.filter((f) => /captcha|turnstile/i.test(read(f)))).toEqual([]);
  });
  it("5c. counter: only the four browser pages, the widget, useUser, the captcha core and the flows helper know the captcha (the page policy file is NOT among them: it is report-only and untouched)", () => {
    expect(SRC.filter((f) => /captcha|turnstile/i.test(read(f))).map(norm).sort()).toEqual([
      "src/app/forgot/page.tsx", "src/app/login/page.tsx", "src/app/register/page.tsx", "src/app/verify/page.tsx",
      "src/components/CaptchaWidget.tsx", "src/hooks/useUser.tsx", "src/lib/authCaptchaFlows.ts", "src/lib/captcha.ts",
    ]);
  });
});
