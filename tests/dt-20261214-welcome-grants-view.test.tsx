import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin / W1: the tab's screen. The test environment is node (no DOM library), so effects do not run: the pure parts (cards, list, drawer body) are rendered with fixtures,
 * the screen once for its first (loading) state. RTL Arabic, desktop and phone, masked e-mail only, and EMPTY slots for the W2/W3/W4 buttons.
 */
const ctl = vi.hoisted(() => ({ mobile: false }));
vi.mock("../src/components/admin/AdminShell", () => ({ useAdmin: () => ({ isMobile: ctl.mobile, toast: () => {} }) }));
vi.mock("../src/lib/adminApi", () => ({ adminFetch: vi.fn(async () => ({})) }));

import { GrantBanners, GrantCards, GrantDrawerBody, GrantList, WelcomeGrantsScreen, statusBadge, REASON_AR } from "../src/components/admin/WelcomeGrantsView";

const row = (over: Record<string, unknown> = {}) => ({ id: "00000000-0000-4000-8000-000000000001", email: "s***@gmail.com", createdAt: "2026-12-14T07:00:00Z", confirmed: true, group: "granted", reason: null, statusKey: "granted", grantedAt: "2026-12-14T09:00:00Z", source: "verify", sourceLabel: "auto", balance: 350, firstRequestAt: "2026-12-14T10:00:00Z", toppedUpAt: null, ...over });
const card = (count: number, filter: any = {}) => ({ count, filter });
const DATA: any = {
  cards: { signupsToday: card(7, { range: "today", dateBy: "signup" }), grantsToday: { ...card(8, { group: "granted", range: "today", dateBy: "grant", counted: true }), cap: 10 }, eligibleNotGranted: card(2, { group: "eligible_pending" }),
    blocked: { ...card(3, { group: "blocked" }), byReason: { daily_cap: 2, disposable_domain: 1 } }, firstRequest: card(1, { group: "granted", firstRequest: true }), toppedUp: card(0, { group: "granted", toppedUp: true }) },
  chips: { all: 13, granted: 3, eligible_pending: 2, blocked: 3, not_eligible: 5 }, rows: [], total: 0, page: 1, pageSize: 25, scanLimited: false, failed: [],
  settings: { enabled: true, points: 300, dailyCap: 10, from: "2026-11-14T00:00:00Z", emailsMode: "test_only" }, capReset: { resetsAt: "2026-12-15T00:00:00Z", cairoTime: "02:00" },
};
const html = (el: any) => renderToStaticMarkup(el);

describe("the top banners (CTO F1)", () => {
  it("shows the missing-start-date banner only when signup_bonus_from is not set, and the off banner only when the switch is off", () => {
    const withS = (o: Record<string, unknown>) => html(createElement(GrantBanners, { data: { ...DATA, settings: { ...DATA.settings, ...o } } }));
    expect(withS({ from: null })).toContain("wg-no-from-banner");
    expect(withS({ from: null })).toContain("إعداد بداية المنحة ناقص");
    expect(withS({ from: "2026-11-14T00:00:00Z" })).not.toContain("wg-no-from-banner");
    expect(withS({ enabled: false })).toContain("wg-off-banner");
    expect(withS({})).not.toContain("wg-off-banner");
    expect(html(createElement(GrantBanners, { data: null }))).toBe("");
  });
});

describe("the six cards", () => {
  it("shows the six Arabic captions with Arabic-Indic numbers, the cap, the Cairo reset time and the two top block reasons", () => {
    const h = html(createElement(GrantCards, { data: DATA, onPick: () => {} }));
    for (const t of ["تسجيلات اليوم", "منح اليوم / الحد", "مؤهلون لم يُمنحوا", "ممنوعون", "أول طلب", "شحنوا بعد المنحة"]) expect(h).toContain(t);
    expect(h.match(/data-testid="wg-card"/g)).toHaveLength(6);
    expect(h).toContain("٨ / ١٠");
    expect(h).toContain("يتجدد ٠٢:٠٠ ص بتوقيت القاهرة");
    expect(h).toContain("الحد اليومي: ٢ · بريد مؤقت: ١");
    expect(h.replace(/<[^>]*>/g, "")).not.toMatch(/[0-9]/); // no Latin digit in the words and numbers of the cards (class names aside)
  });
  it("turns the grants card warn at 50% of the cap (D-0609, CTO F3) and bad at the cap, both read from the cap given by the server", () => {
    const at = (n: number, cap: number) => html(createElement(GrantCards, { data: { ...DATA, settings: { ...DATA.settings, dailyCap: cap }, cards: { ...DATA.cards, grantsToday: { ...DATA.cards.grantsToday, count: n, cap } } }, onPick: () => {} }));
    expect(at(4, 10)).not.toContain("var(--warn)");
    expect(at(5, 10)).toContain("var(--warn)");
    expect(at(10, 10)).toContain("var(--bad)");
    expect(at(12, 25)).not.toContain("var(--warn)");
    expect(at(13, 25)).toContain("var(--warn)");
    expect(at(20, 25)).toContain("٢٠ / ٢٥"); // the cap is the server's, never a fixed ١٠
  });
  it("shows the loading dots before the data arrives", () => {
    expect(html(createElement(GrantCards, { data: null, onPick: () => {} }))).toContain("…");
  });
});

describe("the list", () => {
  const rows = [row(), row({ id: "00000000-0000-4000-8000-000000000002", group: "not_eligible", reason: "paying", statusKey: "not_eligible:paying", grantedAt: null, source: null, balance: 0, firstRequestAt: null, confirmed: false }),
    row({ id: "00000000-0000-4000-8000-000000000003", group: "blocked", reason: "daily_cap", statusKey: "blocked:daily_cap", grantedAt: null }), row({ id: "00000000-0000-4000-8000-000000000004", group: "eligible_pending", reason: null, statusKey: "eligible_pending", grantedAt: null })];
  it("the desktop table has the eight columns, the status words, the masked e-mail in a left-to-right island, and one empty action slot per row", () => {
    const h = html(createElement(GrantList, { rows: rows as any, isMobile: false, onOpen: () => {} }));
    for (const c of ["البريد الإلكتروني", "تاريخ التسجيل", "تأكيد البريد", "حالة المنحة والوقت", "الرصيد", "أول طلب", "أول شحن بعد المنحة", "إجراءات"]) expect(h).toContain(c);
    for (const t of ["تم المنح", "غير مؤهل: حساب شاحن", "ممنوع: الحد اليومي", "مؤهل بالانتظار", "تلقائي", "مؤكد", "غير مؤكد"]) expect(h).toContain(t);
    expect(h).toContain('<bdi dir="ltr"');
    expect(h).toContain("s***@gmail.com");
    expect(h.match(/data-slot="wg-row-actions"/g)).toHaveLength(4);
    expect(h).not.toMatch(/data-slot="wg-row-actions"[^>]*>[^<]/); // the slots are empty
    expect(h).not.toMatch(/<button[^>]*>\s*(منح|إعادة|نقط)/); // no W2/W3/W4 button is rendered
  });
  it("the phone shows cards, each with a «التفاصيل» button of at least 44px and the same empty slot", () => {
    const h = html(createElement(GrantList, { rows: rows as any, isMobile: true, onOpen: () => {} }));
    expect(h.match(/data-testid="wg-row"/g)).toHaveLength(4);
    expect(h.match(/التفاصيل/g)).toHaveLength(4);
    expect(h).toContain("min-h-11");
    expect(h).toContain("data-slot=\"wg-row-actions\"");
    expect(h).not.toContain("minmax(0,1.6fr)"); // not the desktop grid
  });
  it("says so when nothing matches and shows skeleton rows on the first load", () => {
    expect(html(createElement(GrantList, { rows: [], isMobile: false, onOpen: () => {} }))).toContain("لا توجد حسابات مطابقة.");
    expect(html(createElement(GrantList, { rows: null, isMobile: false, onOpen: () => {} }))).toContain("animate-pulse");
  });
  it("every status has a word: the badge never relies on colour alone", () => {
    expect(statusBadge("granted", null)).toEqual({ tone: "ok", text: "تم المنح" });
    expect(statusBadge("eligible_pending", null).text).toBe("مؤهل بالانتظار");
    for (const r of ["daily_cap", "disabled", "grant_error", "email_key_used", "disposable_domain", "paying", "guest_internal", "before_from", "excluded", "unconfirmed", "suspended"]) expect(REASON_AR[r], r).toMatch(/[؀-ۿ]/);
    expect(statusBadge("not_eligible", "before_from").text).toBe("غير مؤهل: قبل تاريخ البدء");
  });
});

describe("the drawer", () => {
  const detail: any = { row: row(), events: [{ reason: "daily_cap", source: "trigger", detail: "", createdAt: "2026-12-14T08:00:00Z" }], ledger: [{ id: "signup_x", type: "grant", delta: 300, note: "نقاط التجربة المجانية", createdAt: "2026-12-14T09:00:00Z" }, { id: "led_2", type: "charge", delta: -50, note: "مهمة", createdAt: "2026-12-14T10:00:00Z" }] };
  it("shows the summary rows, the events and the ledger (+300 green, -50 muted), with empty action and e-mail-status slots", () => {
    const h = html(createElement(GrantDrawerBody, { d: detail }));
    for (const t of ["تاريخ التسجيل", "تأكيد البريد", "حالة المنحة", "مصدر المنحة ووقتها", "أول طلب", "أول شحن بعد المنحة", "أحداث المنحة", "سجل النقاط", "الحد اليومي"]) expect(h).toContain(t);
    expect(h).toContain("+٣٠٠");
    expect(h).toContain("-٥٠");
    expect(h).toContain('data-slot="wg-drawer-actions"');
    expect(h).toContain('data-slot="wg-drawer-email-status"');
    expect(h).not.toMatch(/[A-Za-z0-9._%+-]+@/); // no e-mail text in the body at all
  });
});

describe("the screen", () => {
  it("its first state has no data, no banner, and the search and range controls", () => {
    for (const mobile of [false, true]) {
      ctl.mobile = mobile;
      const h = html(createElement(WelcomeGrantsScreen));
      expect(h).toContain("ابحث بالبريد الإلكتروني (تظهر النتائج مقنّعة)");
      for (const t of ["الكل", "تم المنح", "مؤهل بالانتظار", "ممنوع", "غير مؤهل", "كل الفترات", "اليوم", "آخر ٧ أيام", "آخر ٣٠ يومًا", "نطاق مخصص"]) expect(h, t).toContain(t);
      expect(h).not.toContain("wg-off-banner");
    }
  });
  it("source: read only (no write verb, no POST), the switch-off banner text, the email-mode words and the empty toolbar slot", () => {
    const src = readFileSync("src/components/admin/WelcomeGrantsView.tsx", "utf8");
    expect(src).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)/i);
    expect(src).toContain("منحة الترحيب متوقفة حاليًا من الإعدادات؛ يُرفض المنح التلقائي ومنح الترحيب من الإدارة. «إضافة نقط يدويًا» متاحة بشكل طبيعي.");
    for (const t of ["وضع الإيميلات: تجريبي (يُرسل لقائمة الاختبار فقط)", "وضع الإيميلات: متوقف", "وضع الإيميلات: مفعّل للجميع"]) expect(src).toContain(t);
    expect(src).toContain('data-slot="wg-toolbar-actions"');
    expect(src).not.toMatch(/\b(left|right)-(\d|\[|auto)|margin(Left|Right)|\b(ml|mr|pl|pr)-(\d|\[|auto)/); // logical properties only (RTL)
  });
});

describe("the page file (W1c)", () => {
  it("is the thin client page that renders the screen, and renders without data on both widths", async () => {
    const page = (await import("../src/app/admin/welcome-grants/page")).default;
    expect(readFileSync("src/app/admin/welcome-grants/page.tsx", "utf8")).toMatch(/^"use client";/);
    for (const mobile of [false, true]) { ctl.mobile = mobile; expect(html(createElement(page))).toContain("ابحث بالبريد الإلكتروني (تظهر النتائج مقنّعة)"); }
  });
});
