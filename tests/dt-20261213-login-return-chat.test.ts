import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CHAT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const afterLoginFromSearch = (search: string) => {
  const c = new URLSearchParams(search).get("c");
  return c && CHAT_ID_RE.test(c) ? `/dashboard/chat?c=${c}` : "/dashboard/chat";
};

describe("DT-20261213-trial-points D2: login returns to ?c= chat", () => {
  it("1. src/app/login/page.tsx defines afterLogin() with the 1-64 id pattern and uses it at both /dashboard/chat redirects while keeping /verify", () => {
    const src = readFileSync(new URL("../src/app/login/page.tsx", import.meta.url), "utf8");
    expect(src).toContain("const afterLogin = () =>");
    expect(src).toContain('/^[A-Za-z0-9_-]{1,64}$/.test(c)');
    expect(src).toContain('`/dashboard/chat?c=${c}`');
    expect(src).toContain('router.replace(user.emailVerification ? afterLogin() : "/verify")');
    expect(src).toContain('router.replace(u && !u.emailVerification ? "/verify" : afterLogin())');
    expect(src).not.toContain('router.replace(user.emailVerification ? "/dashboard/chat" : "/verify")');
    expect(src).not.toContain('router.replace(u && !u.emailVerification ? "/verify" : "/dashboard/chat")');
  });

  it("2. valid conversation id goes to /dashboard/chat?c=<id>; missing or unsafe values fall back to /dashboard/chat", () => {
    expect(afterLoginFromSearch("?c=cnv_1")).toBe("/dashboard/chat?c=cnv_1");
    expect(afterLoginFromSearch("?c=" + "a".repeat(64))).toBe(`/dashboard/chat?c=${"a".repeat(64)}`);
    expect(afterLoginFromSearch("")).toBe("/dashboard/chat");
    expect(afterLoginFromSearch("?reset=1")).toBe("/dashboard/chat");
    for (const bad of ["a/b", "https://x", "//x", "", "a".repeat(65)]) {
      expect(afterLoginFromSearch(`?c=${encodeURIComponent(bad)}`)).toBe("/dashboard/chat");
    }
  });
});
