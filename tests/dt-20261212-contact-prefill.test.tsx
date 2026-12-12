import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  loadSupportSettings: vi.fn(),
  createServerSideClient: vi.fn(),
  createAdminClient: vi.fn(),
  getAuthAccount: vi.fn(),
  loadCustomerMission: vi.fn(),
}));

vi.mock("../src/lib/server/supportSettings", () => ({
  loadSupportSettings: mocks.loadSupportSettings,
}));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: mocks.createServerSideClient,
  createAdminClient: mocks.createAdminClient,
}));
vi.mock("../src/lib/server/authAccount", () => ({
  getAuthAccount: mocks.getAuthAccount,
}));
vi.mock("../src/lib/agentMission/customerActions", () => ({
  loadCustomerMission: mocks.loadCustomerMission,
}));

import ContactPage, { dynamic as contactPageDynamic } from "../src/app/contact/page";
import ContactForm from "../src/app/contact/ContactForm";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { missionSupportMessageAr, validateSupportMessage } from "../src/lib/supportContact";

function makeAdminMock(createdAt: string | null = "2026-12-10T10:00:00Z") {
  const eqCalls: Array<[string, unknown]> = [];
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn((col: string, val: unknown) => {
      eqCalls.push([col, val]);
      return chain;
    }),
    maybeSingle: vi.fn(async () => ({
      data: createdAt ? { created_at: createdAt } : null,
      error: null,
    })),
  };
  return {
    from: vi.fn(() => chain),
    eqCalls,
  };
}

function makeCardView(id: string, status: "unserved" | "failed") {
  return customerMissionView({
    mission: {
      id,
      status,
      question_ar: null,
      plan_public: null,
      reserved_points: null,
      unit_price_points: null,
      delivered_units: null,
      charged_points: null,
      summary_ar: null,
      files: null,
      created_at: "2026-12-10T10:00:00Z",
      error: status === "failed" ? "boom" : null,
    },
    requestText: "أريد بيانات الشركات",
    events: [],
    queue: null,
    callsMade: 0,
  });
}

describe("DT-20261212-iran-split-p0 PR-C: support contact prefill", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadSupportSettings.mockResolvedValue({ supportEmail: "help@diger.tech", whatsappNumber: "" });
  });

  it("pins force-dynamic on contact/page.tsx so prefill is never cached", () => {
    expect(contactPageDynamic).toBe("force-dynamic");
  });

  it("signed-in + own mission: prefills name, email, message with Arabic date, and shows prefill banner", async () => {
    const admin = makeAdminMock("2026-12-10T10:00:00Z");
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "usr_1", email: "fallback@example.com" } } }) },
    });
    mocks.createAdminClient.mockReturnValue(admin);
    mocks.getAuthAccount.mockResolvedValue({ id: "usr_1", name: "سالم", email: "salem@example.com", createdAt: null, lastSignInAt: null });
    mocks.loadCustomerMission.mockResolvedValue({
      ok: true,
      status: "unserved",
      requestText: "أريد بيانات الشركات في الرياض",
      view: { phase: "unserved", endLineAr: "تعذّر العثور على مصدر مناسب.", resultSummaryAr: null, currentLineAr: null },
    });

    const el = await ContactPage({ searchParams: Promise.resolve({ mission: "msn_own_1" }) });
    const html = renderToStaticMarkup(el);

    expect(mocks.loadCustomerMission).toHaveBeenCalledWith(admin, { id: "msn_own_1", userId: "usr_1" });
    expect(admin.eqCalls).toContainEqual(["id", "msn_own_1"]);
    expect(admin.eqCalls).toContainEqual(["user_id", "usr_1"]);
    expect(html).toContain("سالم");
    expect(html).toContain("salem@example.com");
    expect(html).toContain("أريد بيانات الشركات في الرياض");
    expect(html).toContain("تعذّر العثور على مصدر مناسب.");
    expect(html).toContain("تم تعبئة بياناتك وتفاصيل الطلب تلقائيًا.");
    expect(html).not.toContain("بلّغ عن مشكلة");
    expect(html).not.toContain("msn_");
    expect(html).not.toContain("$");
  });

  it("signed-in + running mission with no endLineAr: does not use failed-plan fallback", async () => {
    const admin = makeAdminMock("2026-12-10T10:00:00Z");
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "usr_1", email: "s@example.com" } } }) },
    });
    mocks.createAdminClient.mockReturnValue(admin);
    mocks.getAuthAccount.mockResolvedValue({ id: "usr_1", name: "سالم", email: "s@example.com", createdAt: null, lastSignInAt: null });
    mocks.loadCustomerMission.mockResolvedValue({
      ok: true,
      status: "executing",
      requestText: "بحث جاري",
      view: { phase: "running", endLineAr: null, resultSummaryAr: null, currentLineAr: "جارٍ تنفيذ طلبك الآن" },
    });

    const el = await ContactPage({ searchParams: Promise.resolve({ mission: "msn_run_1" }) });
    const html = renderToStaticMarkup(el);

    expect(html).toContain("جارٍ تنفيذ طلبك الآن");
    expect(html).not.toContain("تعذّر تجهيز خطة للطلب.");
  });

  it("signed-in + no mission param: prefills name and email only, no message, no banner", async () => {
    const admin = makeAdminMock();
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "usr_1", email: "s@example.com" } } }) },
    });
    mocks.createAdminClient.mockReturnValue(admin);
    mocks.getAuthAccount.mockResolvedValue({ id: "usr_1", name: "سالم", email: "s@example.com", createdAt: null, lastSignInAt: null });

    const el = await ContactPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(el);

    expect(mocks.loadCustomerMission).not.toHaveBeenCalled();
    expect(html).toContain("سالم");
    expect(html).toContain("s@example.com");
    expect(html).not.toContain("contact-prefill-note");
    expect(html).toContain("بلّغ عن مشكلة");
  });

  it("guest: renders empty form with no banner", async () => {
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: null } }) },
    });

    const el = await ContactPage({ searchParams: Promise.resolve({ mission: "msn_any" }) });
    const html = renderToStaticMarkup(el);

    expect(mocks.loadCustomerMission).not.toHaveBeenCalled();
    expect(html).not.toContain("contact-prefill-note");
    expect(html).toContain("بلّغ عن مشكلة");
  });

  it("COUNTER: another user's mission (404) renders no mission text or prefill", async () => {
    const admin = makeAdminMock();
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "usr_me", email: "me@example.com" } } }) },
    });
    mocks.createAdminClient.mockReturnValue(admin);
    mocks.getAuthAccount.mockResolvedValue({ id: "usr_me", name: "أنا", email: "me@example.com", createdAt: null, lastSignInAt: null });
    mocks.loadCustomerMission.mockResolvedValue({ ok: false, status: 404, errorAr: "المهمة غير موجودة." });

    const el = await ContactPage({ searchParams: Promise.resolve({ mission: "msn_other_user" }) });
    const html = renderToStaticMarkup(el);

    expect(mocks.loadCustomerMission).toHaveBeenCalledWith(admin, { id: "msn_other_user", userId: "usr_me" });
    expect(admin.from).not.toHaveBeenCalled();
    expect(html).not.toContain("contact-prefill-note");
    expect(html).not.toContain("msn_other_user");
  });

  it("COUNTER: malformed mission params are ignored without querying", async () => {
    const admin = makeAdminMock();
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "usr_1", email: "s@example.com" } } }) },
    });
    mocks.createAdminClient.mockReturnValue(admin);
    mocks.getAuthAccount.mockResolvedValue({ id: "usr_1", name: "سالم", email: "s@example.com", createdAt: null, lastSignInAt: null });

    for (const bad of ["../x", "a".repeat(90), ""]) {
      const el = await ContactPage({ searchParams: Promise.resolve({ mission: bad }) });
      const html = renderToStaticMarkup(el);
      expect(mocks.loadCustomerMission).not.toHaveBeenCalled();
      expect(html).not.toContain("contact-prefill-note");
    }
  });

  it("COUNTER: thrown account/mission errors still render the guest form safely", async () => {
    mocks.createServerSideClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "usr_1", email: "s@example.com" } } }) },
    });
    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("boom");
    });

    const el = await ContactPage({ searchParams: Promise.resolve({ mission: "msn_1" }) });
    const html = renderToStaticMarkup(el);
    expect(html).toContain("نموذج التواصل");
    expect(html).not.toContain("contact-prefill-note");
  });

  it("AgentMissionCardBody: support link carries ?mission=<v.id> on failed and unserved cards", () => {
    const unservedHtml = renderToStaticMarkup(
      createElement(AgentMissionCardBody, {
        view: makeCardView("msn_unserved_99", "unserved"),
        isGuest: false,
        onRetry: () => undefined,
      }),
    );
    expect(unservedHtml).toContain('href="/contact?mission=msn_unserved_99"');

    const failedHtml = renderToStaticMarkup(
      createElement(AgentMissionCardBody, {
        view: makeCardView("msn_failed_42", "failed"),
        isGuest: false,
        onRetry: () => undefined,
      }),
    );
    expect(failedHtml).toContain('href="/contact?mission=msn_failed_42"');
  });

  it("ContactForm: initial values stay editable (not disabled or readonly)", () => {
    const html = renderToStaticMarkup(
      createElement(ContactForm, {
        initialSettings: { supportEmail: "help@diger.tech", whatsappNumber: "" },
        initial: { name: "سالم", email: "s@example.com", message: "نص أولي", fromMission: true },
      }),
    );
    expect(html).toContain('value="سالم"');
    expect(html).toContain('value="s@example.com"');
    expect(html).toContain(">نص أولي</textarea>");
    expect(html).toContain('data-testid="contact-prefill-note"');
    expect(html).not.toMatch(/\sreadonly(?:=|>|\s)/i);
    expect(html).not.toMatch(/\sdisabled(?:=|>|\s)/i);
  });

  it("template rules: truncates long request at 300 chars, falls back on empty sawAr only for unserved/failed, omits empty date, passes validateSupportMessage", () => {
    const longReq = "أ ".repeat(200);
    const out = missionSupportMessageAr({ requestText: longReq, sawAr: "", dateAr: "", phase: "unserved" });
    expect(out.length).toBeLessThanOrEqual(4000);
    expect(out).toContain("…»");
    expect(out).toContain("تعذّر تجهيز خطة للطلب.");
    expect(out).not.toContain("مرجع الطلب");
    expect(out).not.toContain("msn_");
    expect(validateSupportMessage({ name: "سالم", email: "s@example.com", message: out }).ok).toBe(true);

    const runningOut = missionSupportMessageAr({ requestText: "طلب", sawAr: "", dateAr: "", phase: "running" });
    expect(runningOut).not.toContain("تعذّر تجهيز خطة للطلب.");
  });
});
