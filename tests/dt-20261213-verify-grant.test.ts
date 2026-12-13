import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { postTrialGrant } from "../src/lib/trialGrantClient";
import { CREDIT_KINDS, CREDIT_KIND_LABEL_AR, classifyLedgerRow, isFreeCreditKind, isRealIncomeKind } from "../src/lib/creditKinds";
import { summarizeCredit } from "../src/lib/server/financeSummary";
import { kindOfLedgerRow } from "../src/lib/walletView";

describe("DT-20261213 verify page asks for the trial points", () => {
  it("posts to the grant route with no body and the session cookie", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    await postTrialGrant(fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/trial/grant");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(init.credentials).toBe("same-origin");
  });

  it("a failing call never throws, and a hung call is given up after the timeout", async () => {
    await expect(postTrialGrant((async () => { throw new Error("offline"); }) as unknown as typeof fetch)).resolves.toBeUndefined();
    let aborted = false;
    const hung = ((_: string, init: RequestInit) => new Promise(() => { init.signal?.addEventListener("abort", () => { aborted = true; }); })) as unknown as typeof fetch;
    const started = Date.now();
    await postTrialGrant(hung, 50);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(aborted).toBe(true);
  });

  it("the page asks after the link is accepted (before the redirect) and when an already-confirmed user lands on it", () => {
    const src = readFileSync("src/app/verify/page.tsx", "utf8");
    const linkFlow = src.slice(src.indexOf("exchangeCodeForSession"), src.indexOf("رابط التأكيد غير صالح"));
    expect(linkFlow.indexOf("await postTrialGrant()")).toBeGreaterThan(linkFlow.indexOf("verifyOtp"));
    expect(linkFlow.indexOf("await postTrialGrant()")).toBeLessThan(linkFlow.indexOf('router.replace("/dashboard/chat")'));
    const verifiedBranch = src.slice(src.indexOf("user?.emailVerification && !handled.current"));
    expect(verifiedBranch.indexOf("postTrialGrant()")).toBeGreaterThan(-1);
    expect(verifiedBranch.indexOf("postTrialGrant()")).toBeLessThan(verifiedBranch.indexOf('router.replace("/dashboard/chat")'));
  });
});

describe("DT-20261213 trial points are free credit, never income", () => {
  it("has its own kind and Arabic label", () => {
    expect(CREDIT_KINDS).toContain("signup_bonus");
    expect(CREDIT_KIND_LABEL_AR.signup_bonus).toBe("نقاط التجربة المجانية");
    expect(classifyLedgerRow({ type: "grant", kind: "signup_bonus" })).toBe("signup_bonus");
    expect(isFreeCreditKind("signup_bonus")).toBe(true);
    expect(isRealIncomeKind("signup_bonus")).toBe(false);
    expect(kindOfLedgerRow({ type: "grant", kind: "signup_bonus" })).toBe("topup");
  });

  it("the finance summary keeps it out of income, promo and admin credit, but in the outstanding points", () => {
    const at = "2026-12-13T10:00:00Z";
    const s = summarizeCredit([{ kind: "signup_bonus", delta: 300, createdAt: at }], [], {});
    expect(s.realIncome.points).toBe(0);
    expect(s.promoPoints).toBe(0);
    expect(s.adminGrantPoints).toBe(0);
    expect(s.outstandingPoints).toBe(300);
  });
});
