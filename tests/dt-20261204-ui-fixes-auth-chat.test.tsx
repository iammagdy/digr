import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: () => { throw new Error("NEXT_REDIRECT"); },
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/useUser", () => ({ useUser: () => ({ user: null, loading: false, register: async () => {}, login: async () => {}, logout: async () => {}, refresh: async () => null }) }));

import { PasswordInput } from "../src/components/AuthLayout";
import LoginPage from "../src/app/login/page";
import RegisterPage from "../src/app/register/page";

/**
 * DT-20261204-launch-ui-fixes PR-2 (sign-in, sign-up, guest chat), rows 2, 4, 7, 12 of the launch UX audit. No DOM test environment exists, so these tests pin the markup and the source;
 * QA measures the real size and position at 1440 and 390 px (STEPS-B §6).
 */
const tagOf = (html: string, test: RegExp) => (html.match(/<(?:a|button|input)\b[^>]*>/g) ?? []).find((t) => test.test(t)) ?? "";
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) ? [p] : []; });

describe("row 4: the «إظهار» button stays inside the password field", () => {
  const html = renderToStaticMarkup(createElement(PasswordInput, { id: "p", label: "كلمة المرور", value: "", onChange: () => {}, autoComplete: "current-password" }));
  const button = tagOf(html, /type="button"/);
  it("A4a the button is absolutely placed at the end, centred, and is itself 44px: no `.hit` class", () => {
    expect(button).not.toMatch(/\bhit\b/);
    for (const c of ["absolute", "end-2", "top-1/2", "-translate-y-1/2", "h-11", "min-w-11"]) expect(button, c).toMatch(new RegExp(`(^|[ "])${c.replace(/[/.]/g, "\\$&")}([ "])`));
  });
  it("A4b the old pins hold: the direction switch, and `ps-4 pe-[80px]` for the empty field", () => {
    expect(html).toContain("ps-4 pe-[80px]");
    expect(readFileSync("src/components/AuthLayout.tsx", "utf8")).toContain('dir={isValueEntered ? "ltr" : "rtl"}');
  });
  it.each([["", "empty (right-to-left)"], ["abc123", "filled (left-to-right)"]])("A4e Gate 1 P0: the 80px reserve is on the SAME physical side as the toggle, and the other side holds only 16px (%j, %s)", (value) => {
    const out = renderToStaticMarkup(createElement(PasswordInput, { id: "p", label: "كلمة المرور", value, onChange: () => {}, autoComplete: "current-password" }));
    const wrapper = out.match(/<div dir="(rtl|ltr)" class="relative w-full">/);
    expect(wrapper, "the field's wrapper states its own direction").not.toBeNull();
    const input = tagOf(out, /<input\b/);
    const toggle = tagOf(out, /type="button"/);
    const dirOf = (tag: string) => tag.match(/\bdir="(rtl|ltr)"/)?.[1] as "rtl" | "ltr";
    expect(dirOf(input)).toBe(value ? "ltr" : "rtl");
    // resolve a logical class to the physical side it lands on, given the direction of the element that carries it
    const physical = (logical: "start" | "end", dir: "rtl" | "ltr"): "left" | "right" => (logical === "start") === (dir === "ltr") ? "left" : "right";
    const toggleSide = toggle.match(/(?:^|[ "])(start|end)-2(?:[ "]|$)/);
    expect(toggleSide, "the toggle is placed by start-2 or end-2").not.toBeNull();
    const toggleAt = physical(toggleSide![1] as "start" | "end", wrapper![1] as "rtl" | "ltr");
    const reserve = input.match(/(?:^|[ "])p(s|e)-\[80px\](?:[ "]|$)/);
    const small = input.match(/(?:^|[ "])p(s|e)-4(?:[ "]|$)/);
    expect(reserve, "one side reserves 80px").not.toBeNull();
    expect(small, "the other side holds 16px").not.toBeNull();
    expect(reserve![1]).not.toBe(small![1]);
    expect(physical(reserve![1] === "s" ? "start" : "end", dirOf(input))).toBe(toggleAt);
    expect(toggle).toMatch(/\bh-11\b/);
  });
  it("A4c guard for the whole class of bug: no className in src holds `hit` together with absolute, fixed or sticky (the unlayered `.hit` rule wins over them)", () => {
    const bad = walk("src").flatMap((f) => (readFileSync(f, "utf8").match(/className=(?:"[^"]*"|\{`[^`]*`\})/g) ?? []).filter((c) => /\bhit\b/.test(c) && /\b(absolute|fixed|sticky)\b/.test(c)).map((c) => `${f}: ${c.slice(0, 80)}`));
    expect(bad).toEqual([]);
  });
  it("A4d counter: without `label` the field is exactly the old one (the reset page): placeholder with the hint, no label", () => {
    const old = renderToStaticMarkup(createElement(PasswordInput, { value: "", onChange: () => {}, autoComplete: "new-password" }));
    expect(old).toContain('placeholder="كلمة المرور · ٨ خانات على الأقل"');
    expect(old).not.toContain("<label");
  });
});

describe("row 7: persistent Arabic labels, no Latin example", () => {
  const login = renderToStaticMarkup(createElement(LoginPage));
  const register = renderToStaticMarkup(createElement(RegisterPage));
  const forEveryInput = (html: string) => {
    const inputs = (html.match(/<input\b[^>]*>/g) ?? []).filter((i) => !/aria-label=/.test(i));
    expect(inputs.length).toBeGreaterThan(0);
    for (const i of inputs) { const id = i.match(/\bid="([^"]+)"/)?.[1]; expect(id, i).toBeTruthy(); expect(html, i).toContain(`<label for="${id}"`); }
  };
  it("A7a login: labels «البريد الإلكتروني» and «كلمة المرور» are tied to their fields; no placeholder, no example address", () => {
    expect(login).toContain('<label for="login-email"');
    expect(login).toContain("البريد الإلكتروني</label>");
    expect(login).toContain('<label for="login-password"');
    expect(login).toContain("كلمة المرور</label>");
    expect(login).not.toContain("name@example.com");
    expect(login).not.toMatch(/<input[^>]*placeholder=/);
    forEveryInput(login);
  });
  it("A7b register: «الاسم», «البريد الإلكتروني», «كلمة المرور» labelled; the length hint is separate help text linked to the field", () => {
    for (const id of ["register-name", "register-email", "register-password"]) expect(register).toContain(`<label for="${id}"`);
    expect(register).toContain('id="register-password-hint"');
    expect(register).toContain("٨ خانات على الأقل</p>");
    expect(tagOf(register, /id="register-password"/)).toContain('aria-describedby="register-password-hint"');
    expect(register).not.toContain("name@example.com");
    expect(register).not.toContain('placeholder="الاسم"');
    forEveryInput(register);
  });
  it("A7c the e-mail fields stay left-to-right", () => {
    expect(tagOf(login, /id="login-email"/)).toContain('dir="ltr"');
    expect(tagOf(register, /id="register-email"/)).toContain('dir="ltr"');
  });
  it("A7d counter: the optional invitation code keeps its own label and placeholder", () => {
    expect(register).toContain('aria-label="كود الدعوة"');
    expect(register).toContain("كود الدعوة (اختياري)");
  });
});

describe("row 12: the secondary links are 44px actions and the signup policy links stand apart", () => {
  const login = renderToStaticMarkup(createElement(LoginPage));
  const register = renderToStaticMarkup(createElement(RegisterPage));
  it("A12a login: «نسيت كلمة المرور؟» and «أنشئ حسابًا» have min-h-11; destinations unchanged", () => {
    for (const href of ["/forgot", "/register"]) { const a = tagOf(login, new RegExp(`href="${href}"`)); expect(a, href).toMatch(/\bmin-h-11\b/); }
  });
  it("A12b register: «سجّل الدخول» has min-h-11; the consent sentence holds no link; the two policy links sit in their own row with a 44px area each", () => {
    expect(tagOf(register, /href="\/login"/)).toMatch(/\bmin-h-11\b/);
    const row = register.slice(register.indexOf('data-testid="signup-legal-links"'));
    const links = (row.slice(0, row.indexOf("</div>")).match(/<a\b[^>]*>/g)) ?? [];
    expect(links.map((a) => a.match(/href="([^"]*)"/)![1])).toEqual(["/legal/terms", "/legal/privacy"]);
    for (const a of links) { expect(a).toMatch(/\bmin-h-11\b/); expect(a).toMatch(/\bmin-w-11\b/); }
    const consent = register.slice(register.indexOf("بإنشائك الحساب"), register.indexOf('data-testid="signup-legal-links"'));
    expect(consent).not.toContain("<a");
    expect(consent).toContain("وفق ضوابط الخصوصية والاستخدام المقبول.");
  });
});

describe("row 2: the guest notice cannot be scrolled away or covered", () => {
  const src = readFileSync("src/app/dashboard/chat/page.tsx", "utf8");
  it("A2a the notice is a block BEFORE the scrolling area, and does not shrink", () => {
    const notice = src.indexOf('data-testid="guest-notice"');
    const area = src.indexOf("ref={scrollAreaRef}");
    expect(notice).toBeGreaterThan(0);
    expect(area).toBeGreaterThan(notice);
    expect(src.slice(src.lastIndexOf("{!user && (", notice), notice)).toContain("shrink-0");
  });
  it("A2b the signup link is 44px high; the notice stacks on a phone and sits in a row from 520px", () => {
    const block = src.slice(src.indexOf('data-testid="guest-notice"'), src.indexOf("إنشاء حساب مجاني"));
    expect(block).toMatch(/\bflex-col\b/);
    expect(block).toContain("min-[520px]:flex-row");
    expect(block).toMatch(/\bmin-h-11\b/);
    expect(block).toContain('href="/register"');
  });
  it("A2c only the message area scrolls to the bottom: no .scrollIntoView( call on the page (it scrolls every ancestor, the shell included)", () => {
    expect(src).not.toMatch(/\.scrollIntoView\(/);
    expect(src).toContain("area.scrollTo({ top: area.scrollHeight");
  });
  it("A2d counter: the notice is shown only to a visitor (the old condition) and its text is unchanged", () => {
    expect(src.slice(src.indexOf("row 2: the guest notice"), src.indexOf('data-testid="guest-notice"'))).toContain("{!user && (");
    expect(src).toContain("وضع الزائر: متبقي لك {formatAr(guestRemaining ?? 3)} رسائل مجانية. تُحفظ محادثتك وتُنقل لحسابك تلقائياً عند التسجيل.");
    expect(src).toContain("إنشاء حساب مجاني");
  });
});
