import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: () => { throw new Error("NEXT_REDIRECT"); },
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/useUser", () => ({ useUser: () => ({ user: null, loading: false, register: async () => {}, login: async () => {}, logout: async () => {}, refresh: async () => null }) }));

import LoginPage from "../src/app/login/page";
import RegisterPage from "../src/app/register/page";

/** DT-20261213-trial-points part E, PR-E2: sign-in and sign-up carry the token. No DOM environment exists, so the markup and the source are pinned; QA presses the real buttons (PLAN-E §8). */
const read = (p: string) => readFileSync(p, "utf8");
afterEach(() => vi.unstubAllEnvs());

describe("1. key missing: both pages are exactly today's pages (no captcha element, same fields, same button)", () => {
  it.each([["login", LoginPage, "تسجيل الدخول"], ["register", RegisterPage, "إنشاء الحساب"]] as const)("1a. %s", (_n, Page, button) => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    const html = renderToStaticMarkup(createElement(Page as any));
    expect(html).not.toContain("captcha");
    expect(html).toContain(button);
  });
});

describe("2. key present: one widget slot, above the submit button, and the button is NOT disabled by the captcha", () => {
  it.each([["login", LoginPage, "login-password"], ["register", RegisterPage, "register-password"]] as const)("2a. %s", (_n, Page, passwordId) => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "KEY-1");
    const html = renderToStaticMarkup(createElement(Page as any));
    expect(html.match(/data-testid="captcha"/g)).toHaveLength(1);
    const slot = html.indexOf('data-testid="captcha"'), submit = html.indexOf('type="submit"');
    expect(html.indexOf(passwordId)).toBeLessThan(slot);
    expect(slot).toBeGreaterThan(-1);
    expect(slot).toBeLessThan(submit);
    const tag = html.slice(html.lastIndexOf("<button", submit), html.indexOf(">", submit) + 1);
    expect(tag).toContain('type="submit"');
    expect(tag).not.toMatch(/\sdisabled(=|\s|>)/);
  });
});

describe("3. the call carries the token (source pins; the behaviour of withCaptcha itself is in the PR-E1 test)", () => {
  it("3a. useUser: signInWithPassword and signUp pass captchaToken; the old options stay", () => {
    const s = read("src/hooks/useUser.tsx");
    expect(s).toMatch(/signInWithPassword\(\{\s*email,\s*password,\s*options: \{ captchaToken \},\s*\}\)/);
    expect(s).toMatch(/signUp\(\{[\s\S]*?options: \{\s*data: \{ name, full_name: name \},\s*emailRedirectTo: `\$\{appBaseUrl\(\)\}\/verify`,\s*captchaToken,\s*\},\s*\}\)/);
    expect(s).toContain("login: (email: string, password: string, captchaToken?: string) => Promise<AppUser | null>;");
    expect(s).toContain("register: (email: string, password: string, name: string, captchaToken?: string) => Promise<void>;");
    expect(s).toContain("const login = async (email: string, password: string, captchaToken?: string) =>");
    expect(s).toContain("const register = async (email: string, password: string, name: string, captchaToken?: string) =>");
  });
  it("3b. login page: the call is wrapped, the error goes through captchaAwareMessage, and the D2 chat-return lines are untouched", () => {
    const s = read("src/app/login/page.tsx");
    expect(s).toContain("const u = await withCaptcha(captcha.controller, (captchaToken) => login(email.trim(), password, captchaToken));");
    expect(s).toContain('setError(captchaAwareMessage(err, "حدث خطأ غير متوقع أثناء تسجيل الدخول"));');
    expect(s).toContain("const captcha = useCaptcha();");
    expect(s).toContain('router.replace(user.emailVerification ? afterLogin() : "/verify")');
    expect(s).toContain('router.replace(u && !u.emailVerification ? "/verify" : afterLogin())');
    expect(s).not.toContain("authErrorMessage");
  });
  it("3c. register page: wrapped, the promo code is still saved only after a successful sign-up, and the redirect is unchanged", () => {
    const s = read("src/app/register/page.tsx");
    expect(s).toContain("await withCaptcha(captcha.controller, (captchaToken) => register(email.trim(), password, name.trim(), captchaToken));");
    expect(s).toContain('setError(captchaAwareMessage(err, "حدث خطأ غير متوقع أثناء إنشاء الحساب"));');
    const at = (x: string) => s.indexOf(x);
    expect(at("await withCaptcha(")).toBeLessThan(at("savePendingPromo(typeof window"));
    expect(at("savePendingPromo(typeof window")).toBeLessThan(at('router.replace("/verify")'));
  });
  it("3d. counter: the password-length check still runs BEFORE a token is taken (a short password never spends a token)", () => {
    const s = read("src/app/register/page.tsx");
    expect(s.indexOf("password.length < 8")).toBeLessThan(s.indexOf("await withCaptcha("));
    const l = read("src/app/login/page.tsx");
    expect(l.indexOf("navigator.onLine")).toBeLessThan(l.indexOf("await withCaptcha("));
  });
});
