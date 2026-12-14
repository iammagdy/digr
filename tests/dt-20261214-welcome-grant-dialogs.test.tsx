import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin / W2c: the two admin dialogs of the «منح الترحيب» tab. The test environment is node (no DOM library), so clicks and effects do not run:
 * the behaviour that matters (one requestId per OPEN, one POST per double click, the same id on a retry, the route's own Arabic sentence on every refusal) lives in pure functions
 * and is tested there; the markup is rendered once per state. Drift tests pin the few client copies of server constants to the server itself.
 */
vi.mock("../src/lib/adminApi", () => ({ adminFetch: vi.fn(async () => ({})) }));
vi.mock("../src/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock("../src/components/admin/AdminShell", () => ({ useAdmin: () => ({ isMobile: false, toast: () => {} }) }));

import {
  ACK_KINDS, GRANT_REASONS, HARD_REFUSALS, REOPEN_NOTICE, grantPanels, isHardRefusal, defaultPendingStore, pendingKey, type PendingAttempt, type PendingStore, MANUAL_ADD_MAX, MANUAL_REASONS, PRE_REFUSAL_AR, GrantDialog, ManualAddDialog, amountOf, createDialogFlow, grantBody, grantCanSubmit, grantPreRefusal,
  interpretAnswer, manualBody, manualCanSubmit, needsTyped, sendWithAdminFetch, type Answer,
} from "../src/components/admin/WelcomeGrantDialogs";
import { GrantDrawerBody, GrantList, RowActions } from "../src/components/admin/WelcomeGrantsView";
import { ConfirmDialog } from "../src/components/admin/ConfirmDialog";
import { ADMIN_GRANT_MAX_POINTS } from "../src/lib/server/adminCredit";
import { MANUAL_ADD_REASONS, WELCOME_GRANT_REASONS, grantWelcomeAsAdmin, parseManualAddPoints, parseTypedPoints } from "../src/lib/server/adminWelcomeGrant";
import { adminFetch } from "../src/lib/adminApi";

const html = (el: any) => renderToStaticMarkup(el);
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ROW = { id: "00000000-0000-4000-8000-000000000001", email: "s***@gmail.com", group: "eligible_pending", reason: null, balance: 350 };
const SET = { enabled: true, points: 300, dailyCap: 10 };
const ok = (over: Record<string, unknown> = {}): Answer => ({ kind: "answer", status: 200, body: { ok: true, reason: "granted", messageAr: "تم منح ٣٠٠ نقطة بنجاح وإدراج إيميل الترحيب في قائمة الإرسال.", points: 300, ...over } });
const refused = (status: number, reason: string, messageAr: string): Answer => ({ kind: "answer", status, body: { ok: false, reason, messageAr, points: null } });
const NET: Answer = { kind: "network" };
const ids = () => { let n = 0; return () => `req-test-${++n}-xxxxxxxx`; };

describe("W2c one requestId per dialog OPEN, one POST per double click [must-pass]", () => {
  it("the id is made once when the flow is created; a new flow (a new open) makes a new id", () => {
    const newId = vi.fn(ids());
    const a = createDialogFlow({ path: "/x", send: async () => ok(), newId });
    const b = createDialogFlow({ path: "/x", send: async () => ok(), newId });
    expect(newId).toHaveBeenCalledTimes(2);
    expect(a.requestId).not.toBe(b.requestId);
  });
  it("a double click is ONE request: the second submit while the first runs is ignored", async () => {
    let release: (a: Answer) => void = () => {};
    const send = vi.fn(() => new Promise<Answer>((r) => { release = r; }));
    const f = createDialogFlow({ path: "/x", send, newId: ids() });
    const p1 = f.submit({ a: 1 });
    const p2 = f.submit({ a: 1 });
    expect(p1).not.toBeNull();
    expect(p2).toBeNull();
    release(ok());
    expect((await p1)!.kind).toBe("ok");
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("after a NETWORK error the retry sends the SAME id (the route replays it), and the retry is allowed", async () => {
    const send = vi.fn().mockResolvedValueOnce(NET).mockResolvedValueOnce(ok());
    const f = createDialogFlow({ path: "/x", send, newId: ids() });
    const r1 = await f.submit({ a: 1 });
    expect(r1!.kind).toBe("retry");
    const r2 = await f.submit({ a: 1 });
    expect(r2!.kind).toBe("ok");
    expect(send.mock.calls[0][1].requestId).toBe(send.mock.calls[1][1].requestId);
    expect(send.mock.calls[0][1].requestId).toBe(f.requestId);
  });
  it("a thrown sender counts as a network error (same id kept), a refusal keeps the id too (refusals write no audit row, so it is still free)", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(refused(400, "needs_ack", "x")).mockResolvedValueOnce(ok());
    const f = createDialogFlow({ path: "/x", send, newId: ids() });
    expect((await f.submit({}))!.kind).toBe("retry");
    expect((await f.submit({}))!.kind).toBe("refused");
    expect((await f.submit({}))!.kind).toBe("ok");
    expect(new Set(send.mock.calls.map((c) => c[1].requestId)).size).toBe(1);
  });
  it("a field named requestId cannot replace the dialog's id, and the admin id is never sent", async () => {
    const send = vi.fn(async (_p: string, _b: Record<string, unknown>) => ok());
    const f = createDialogFlow({ path: "/x", send, newId: () => "req-the-real-id-1" });
    await f.submit({ requestId: "evil", adminId: "evil" });
    expect(send.mock.calls[0][1].requestId).toBe("req-the-real-id-1");
    const keys = [...Object.keys(grantBody({ userId: "u", reasonCode: "other", note: "n", ack: true, override: true, overrideReason: "r" })), ...Object.keys(manualBody({ userId: "u", points: "5000", reasonCode: "other", note: "n", typed: "5000" }))];
    expect(keys.some((k) => /admin/i.test(k))).toBe(false);
  });
  it("the real sender posts JSON to the path through adminFetch and keeps the route's refusal body from the thrown error", async () => {
    const m = vi.mocked(adminFetch);
    m.mockResolvedValueOnce({ ok: true, messageAr: "تم" } as any);
    const a1 = await sendWithAdminFetch("/api/admin/welcome-grants/grant", { requestId: "r" });
    expect(a1).toEqual({ kind: "answer", status: 200, body: { ok: true, messageAr: "تم" } });
    expect(m.mock.calls[0][0]).toBe("/api/admin/welcome-grants/grant");
    expect(m.mock.calls[0][1]).toMatchObject({ method: "POST", body: JSON.stringify({ requestId: "r" }) });
    m.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409, body: { ok: false, reason: "request_id_conflict", messageAr: "م" } }));
    expect(await sendWithAdminFetch("/p", {})).toEqual({ kind: "answer", status: 409, body: { ok: false, reason: "request_id_conflict", messageAr: "م" } });
    m.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await sendWithAdminFetch("/p", {})).toEqual({ kind: "network" });
  });
});

describe("W2c every answer shows the route's own sentence [must-pass]", () => {
  const MSGS: Array<[number, string, string]> = [
    [400, "paid_account", PRE_REFUSAL_AR.paid_account], [400, "daily_cap", "بلغ الحد اليومي"], [400, "typed_mismatch", "الرقم المكتوب لا يطابق"], [409, "request_id_conflict", "معرّف الطلب مستخدم لعملية مختلفة"], [500, "failed", "تعذّر تنفيذ العملية"], [503, "unavailable", "الميزة غير مفعّلة بعد"],
  ];
  for (const [status, reason, text] of MSGS) {
    it(`${status} ${reason}: the messageAr shown is the route's text, verbatim, with no raw code and no e-mail`, () => {
      const r = interpretAnswer(refused(status, reason, text));
      expect(r).toEqual({ kind: "refused", reason, messageAr: text, definite: status < 500 });
      expect(JSON.stringify(r)).not.toContain("@");
    });
  }
  it("success shows the route's text and the balance when it is given", () => {
    expect(interpretAnswer(ok({ balance: 650 }))).toEqual({ kind: "ok", messageAr: "تم منح ٣٠٠ نقطة بنجاح وإدراج إيميل الترحيب في قائمة الإرسال.", balance: 650 });
    expect(interpretAnswer(ok())).toMatchObject({ kind: "ok", balance: null });
  });
  it("401/403 from the admin gate (an {error} body) shows that Arabic error", () => {
    expect(interpretAnswer({ kind: "answer", status: 403, body: { error: "غير مصرّح" } })).toEqual({ kind: "refused", reason: "not_admin", messageAr: "غير مصرّح", definite: true });
  });
  it("an unreadable answer or a network error is a RETRY message (the same id is used again), never a raw code", () => {
    for (const a of [NET, { kind: "answer", status: 502, body: {} } as Answer, { kind: "answer", status: 200, body: { ok: true } } as Answer]) {
      const r = interpretAnswer(a);
      expect(r.kind).toBe("retry");
      expect((r as any).messageAr).toContain("مرة أخرى");
      expect((r as any).messageAr).not.toMatch(/[A-Za-z_]{4,}/);
    }
  });
});

describe("W2c drift: the few client copies equal the server [counter-case: no client rule that disagrees]", () => {
  it("reason codes are the server's, in the same order", () => {
    expect(GRANT_REASONS.map(([c]) => c)).toEqual([...WELCOME_GRANT_REASONS]);
    expect(MANUAL_REASONS.map(([c]) => c)).toEqual([...MANUAL_ADD_REASONS]);
  });
  it("the pre-refusal sentences are the route's own (the real grantWelcomeAsAdmin with a fake rpc)", async () => {
    for (const [code, text] of Object.entries(PRE_REFUSAL_AR)) {
      const out = await grantWelcomeAsAdmin({ rpc: async () => ({ data: { granted: false, reason: code }, error: null }) }, { adminId: "a", userId: "u", reasonCode: "other", note: "", requestId: "req-12345678", overrideCap: false, overrideReason: "", ackWarnings: [] });
      expect(out.messageAr).toBe(text);
    }
  });
  it("the acknowledgement kinds are the two the SQL CHECK allows", () => {
    const sql = read("supabase/migrations/20261215100000_welcome_grant_admin.sql");
    const m = sql.match(/kind text NOT NULL CHECK \(kind IN \(([^)]*)\)\),/);
    const kinds = [...sql.matchAll(/kind text NOT NULL CHECK \(kind IN \(([^)]*)\)\)/g)].map((x) => x[1].split(",").map((s) => s.trim().replace(/'/g, "")));
    expect(m).not.toBeNull();
    expect(kinds).toContainEqual([...ACK_KINDS]);
  });
  it("the max equals the server's", () => { expect(MANUAL_ADD_MAX).toBe(ADMIN_GRANT_MAX_POINTS); });
  const ACCEPT = ["1500", "١٥٠٠", "۱۵۰۰", "１５００", "\u200F1500", "1500\u061C", " 1500 ", "15\u200B00", "\u202A1500\u202C", "1", "1001", "100000", "١٠٠٠٠٠"];
  const REFUSE = ["1,500", "١٬٥٠٠", "1500.5", "+1500", "-1500", "1e3", "15 00", "", "abc", "ألف", "01500", "٠١٥٠٠", "0", "100001", "١٠٠٠٠١", "1234567890"];
  for (const t of ACCEPT) it(`accepted like the server: ${JSON.stringify(t)}`, () => { expect(amountOf(t)).toBe(parseManualAddPoints(t)); expect(amountOf(t)).not.toBeNull(); });
  for (const t of REFUSE) it(`refused like the server: ${JSON.stringify(t)}`, () => { expect(amountOf(t)).toBeNull(); expect(parseManualAddPoints(t)).toBeNull(); });
  it("the same rule is the server's typed rule (parseTypedPoints) over the accept list up to the max", () => {
    for (const t of ACCEPT) expect(parseTypedPoints(t)).toBe(parseManualAddPoints(t) ?? parseTypedPoints(t));
  });
  it("the second field shows above 1000 only: 1000 no, 1001 yes, 100000 yes, 100001 no, in every digit form", () => {
    for (const [t, want] of [["1000", false], ["١٠٠٠", false], ["1001", true], ["١٠٠١", true], ["１００１", true], ["300", false], ["100000", true], ["100001", false], ["", false], ["abc", false], ["1,500", false]] as const) expect(needsTyped(t)).toBe(want);
  });
});

describe("W2c the buttons open only when the server would allow [must-pass]", () => {
  it("grantPreRefusal: off switch, already granted, paying and guest/internal are refused BEFORE any call; the rest go to the server", () => {
    expect(grantPreRefusal({ group: "eligible_pending", reason: null }, false)).toBe("disabled");
    expect(grantPreRefusal({ group: "granted", reason: null }, true)).toBe("already_granted");
    expect(grantPreRefusal({ group: "not_eligible", reason: "paying" }, true)).toBe("paid_account");
    expect(grantPreRefusal({ group: "not_eligible", reason: "guest_internal" }, true)).toBe("guest_or_internal");
    for (const [group, reason] of [["eligible_pending", null], ["blocked", "daily_cap"], ["blocked", "disposable_domain"], ["not_eligible", "unconfirmed"], ["not_eligible", "before_from"]] as const) expect(grantPreRefusal({ group, reason }, true)).toBeNull();
  });
  it("grant submit rules: a reason; a note when «other»; the acknowledgement when asked; the override reason when overriding; nothing once the id is spent", () => {
    const base = { reason: "signup_glitch", note: "", ackNeeded: false, ack: false, capShown: false, override: false, overrideReason: "", hard: false };
    expect(grantCanSubmit(base)).toBe(true);
    expect(grantCanSubmit({ ...base, reason: "" })).toBe(false);
    expect(grantCanSubmit({ ...base, reason: "other" })).toBe(false);
    expect(grantCanSubmit({ ...base, reason: "other", note: "سبب" })).toBe(true);
    expect(grantCanSubmit({ ...base, ackNeeded: true })).toBe(false);
    expect(grantCanSubmit({ ...base, ackNeeded: true, ack: true })).toBe(true);
    expect(grantCanSubmit({ ...base, capShown: true, override: true })).toBe(false);
    expect(grantCanSubmit({ ...base, capShown: true, override: true, overrideReason: "ضرورة" })).toBe(true);
    expect(grantCanSubmit({ ...base, hard: true })).toBe(false);
  });
  it("grant body: ack sends both kinds, no ack sends none; the override reason goes only with the override", () => {
    const f = { userId: "u", reasonCode: "other", note: "n", ack: false, override: false, overrideReason: "stale" };
    expect(grantBody(f)).toEqual({ userId: "u", reasonCode: "other", note: "n", overrideCap: false, overrideReason: "", ackWarnings: [] });
    expect(grantBody({ ...f, ack: true, override: true }).ackWarnings).toEqual(["excluded", "test"]);
    expect(grantBody({ ...f, override: true })).toMatchObject({ overrideCap: true, overrideReason: "stale" });
  });
  it("manual add: over 1000 blocks submit until the second field is FILLED (not compared: the server answers typed_mismatch); at 1000 or less it is not asked", () => {
    const base = { points: "5000", reason: "order_compensation", note: "تعويض", typed: "", hard: false };
    expect(manualCanSubmit(base)).toBe(false);
    expect(manualCanSubmit({ ...base, typed: "4999" })).toBe(true);
    expect(manualCanSubmit({ ...base, points: "1000" })).toBe(true);
    expect(manualCanSubmit({ ...base, note: " " })).toBe(false);
    expect(manualCanSubmit({ ...base, reason: "", typed: "5000" })).toBe(false);
    expect(manualCanSubmit({ ...base, points: "", typed: "5000" })).toBe(false);
    expect(manualCanSubmit({ ...base, typed: "5000", hard: true })).toBe(false);
  });
  it("manual body sends the raw typed text (the server normalizes) and the typed field only when it is shown", () => {
    expect(manualBody({ userId: "u", points: "١٥٠٠", reasonCode: "other", note: "n", typed: "１５００" })).toEqual({ userId: "u", points: "١٥٠٠", reasonCode: "other", note: "n", typedPoints: "１５００" });
    expect(manualBody({ userId: "u", points: "300", reasonCode: "other", note: "n", typed: "300" })).not.toHaveProperty("typedPoints");
  });
});

describe("W2c markup: RTL, Arabic digits, masked e-mail, 44px, logical CSS", () => {
  const grant = (over: Record<string, unknown> = {}, set = SET, today = 3) => html(createElement(GrantDialog, { row: ROW, settings: set, grantsToday: today, onClose: () => {}, onDone: () => {}, ...over } as any));
  const manual = (over: Record<string, unknown> = {}) => html(createElement(ManualAddDialog, { row: ROW, dailyCap: 10, onClose: () => {}, onDone: () => {}, ...over } as any));
  it("the grant dialog: title, notice with the cap, the four reasons, both buttons, the masked e-mail only", () => {
    const h = grant();
    expect(h).toContain("منح ٣٠٠ نقطة");
    expect(h).toContain("ستُضاف ٣٠٠ نقطة كمنحة ترحيب وتُحتسب ضمن الحد اليومي (١٠).");
    for (const [, label] of GRANT_REASONS) expect(h).toContain(label);
    expect(h).toContain("تأكيد منح ٣٠٠ نقطة");
    expect(h).toContain(">إلغاء<");
    expect(h).toContain("s***@gmail.com");
    expect(h).not.toMatch(/[A-Za-z0-9._-]+@(?!gmail)/);
    expect(h).not.toContain("wg-ack-box");
    expect(h).not.toContain("wg-cap-box");
  });
  it("the cap box shows when today's count has reached the cap (with the override checkbox), not before", () => {
    expect(grant({}, SET, 10)).toContain("wg-cap-box");
    expect(grant({}, SET, 10)).toContain("تجاوز الحد اليومي لهذه العملية فقط");
    expect(grant({}, SET, 9)).not.toContain("wg-cap-box");
  });
  for (const [name, row, set, text] of [
    ["paying", { ...ROW, group: "not_eligible", reason: "paying" }, SET, PRE_REFUSAL_AR.paid_account],
    ["guest/internal (hard refusal, no acknowledgement)", { ...ROW, group: "not_eligible", reason: "guest_internal" }, SET, PRE_REFUSAL_AR.guest_or_internal],
    ["already granted", { ...ROW, group: "granted" }, SET, PRE_REFUSAL_AR.already_granted],
    ["switch off", ROW, { ...SET, enabled: false }, PRE_REFUSAL_AR.disabled],
  ] as const) {
    it(`refusal box for ${name}: the sentence, only «إغلاق», no confirm button, no checkbox`, () => {
      const h = html(createElement(GrantDialog, { row: row as any, settings: set, grantsToday: 0, onClose: () => {}, onDone: () => {} }));
      expect(h).toContain(text);
      expect(h).toContain("wg-refusal");
      expect(h).toContain(">إغلاق<");
      expect(h).not.toContain("تأكيد منح");
      expect(h).not.toContain("checkbox");
      expect(h).not.toContain("<select");
    });
  }
  it("the manual dialog: note text, default ٣٠٠, the max hint, the four reasons, the confirm label with the amount, no second field", () => {
    const h = manual();
    expect(h).toContain("إضافة رصيد يدوية مستقلة عن منحة الترحيب؛ لا تتأثر بإيقاف المنحة ولا تُحتسب ضمن الحد اليومي (١٠).");
    expect(h).toContain('value="٣٠٠"');
    expect(h).toContain("١٠٠٬٠٠٠");
    for (const [, label] of MANUAL_REASONS) expect(h).toContain(label);
    expect(h).toContain("تأكيد إضافة ٣٠٠ نقطة");
    expect(h).toContain("الرصيد الحالي: ٣٥٠ نقطة");
    expect(h).not.toContain("wg-typed");
  });
  it("the typed field shows only above 1000, with the number WITHOUT a thousands separator (what the admin types is what the server reads); the confirm label carries the amount", () => {
    const h = manual({ initialPoints: "١٥٠٠" });
    expect(h).toContain("wg-typed");
    expect(h).toContain("للتأكيد اكتب الرقم ١٥٠٠");
    expect(h).not.toContain("١٬٥٠٠");
    expect(h).toContain("تأكيد إضافة ١٥٠٠ نقطة");
    expect(manual({ initialPoints: "1000" })).not.toContain("wg-typed");
    expect(manual({ initialPoints: "1001" })).toContain("wg-typed");
    expect(manual({ initialPoints: "1,500" })).not.toContain("wg-typed");
  });
  it("dialog sources: 44px controls, text-base inputs, logical CSS only, no emoji, no Arabic regex literal, no admin id", () => {
    const src = read("src/components/admin/WelcomeGrantDialogs.tsx");
    expect(src).toContain("min-h-11");
    expect(src).toContain("text-base");
    expect(src).not.toMatch(/className="[^"]*\b(?:ml|mr|pl|pr|left|right)-[^"]*"/);
    expect(src).not.toMatch(/[\u{1F300}-\u{1FAFF}✅❌✨]/u);
    expect(src).not.toMatch(/adminId|admin_id|p_admin/);
    expect(src).not.toContain("location.reload");
  });
});

describe("W2c the tab wiring [must-pass: success updates the row without a full reload]", () => {
  const row = { id: ROW.id, email: ROW.email, createdAt: "2026-12-14T07:00:00Z", confirmed: true, group: "eligible_pending", reason: null, statusKey: "x", grantedAt: null, source: null, sourceLabel: "other", balance: 350, firstRequestAt: null, toppedUpAt: null } as any;
  it("the slots are filled only when the screen passes the actions (W1 renders them empty)", () => {
    const withActions = html(createElement(GrantList, { rows: [row], isMobile: false, onOpen: () => {}, renderActions: (r: any) => createElement(RowActions, { row: r, points: 300, onGrant: () => {}, onManual: () => {} }) }));
    expect(withActions).toContain("منح ٣٠٠");
    expect(withActions).toContain("نقط يدويًا");
    const without = html(createElement(GrantList, { rows: [row], isMobile: false, onOpen: () => {} }));
    expect(without).not.toContain("نقط يدويًا");
    const mobile = html(createElement(GrantList, { rows: [row], isMobile: true, onOpen: () => {}, renderActions: () => createElement("i", null, "ACT") }));
    expect(mobile).toContain("ACT");
  });
  it("the drawer's action slot is empty without `actions` and holds them with it; the resend/bulk slots stay empty", () => {
    const d: any = { row, events: [], ledger: [] };
    expect(html(createElement(GrantDrawerBody, { d }))).toMatch(/data-slot="wg-drawer-actions"[^>]*><\/div>/);
    const h = html(createElement(GrantDrawerBody, { d, actions: createElement("b", null, "ACT") }));
    expect(h).toMatch(/data-slot="wg-drawer-actions"[^>]*><b>ACT<\/b>/);
    expect(h).toMatch(/data-slot="wg-drawer-email-status"><\/div>/);
  });
  it("source guards: the view sends no write itself, never reloads the page, refetches after a success; the dialogs are keyed by an opening counter", () => {
    const v = read("src/components/admin/WelcomeGrantsView.tsx");
    expect(v).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)/);
    expect(v).not.toContain("location.reload");
    expect(v).toMatch(/dialogDone[^\n]*void load\(\)/);
    expect(v).toMatch(/<GrantDialog key=\{dialog\.seq\}/);
    expect(v).toMatch(/<ManualAddDialog key=\{dialog\.seq\}/);
    const d = read("src/components/admin/WelcomeGrantDialogs.tsx");
    expect(d.match(/method: "POST"/g)?.length).toBe(1);
    expect(d).toMatch(/useState\(\(\) => createDialogFlow\(/);
  });
});

describe("W2c ConfirmDialog additive props", () => {
  const dlg = (p: Record<string, unknown>) => html(createElement(ConfirmDialog, { open: true, title: "t", body: "b", confirmLabel: "تأكيد", onConfirm: () => {}, onCancel: () => {}, ...p }));
  it("defaults are unchanged; hideConfirm removes the confirm button; confirmDisabled disables it", () => {
    expect(dlg({})).toContain("تأكيد");
    expect(dlg({})).not.toMatch(/disabled=""[^>]*>تأكيد/);
    expect(dlg({ hideConfirm: true })).not.toContain(">تأكيد<");
    expect(dlg({ confirmDisabled: true })).toMatch(/disabled=""[^>]*>تأكيد/);
  });
});

describe("W2c adminFetch keeps the route's refusal body on the thrown error", () => {
  it("a 400 {ok:false, messageAr} reaches the caller as error.body and error.status; a network failure has no status", async () => {
    const real: any = await vi.importActual("../src/lib/adminApi");
    const body = { ok: false, reason: "paid_account", messageAr: "هذا الحساب سبق له الشحن", points: null };
    const f = vi.fn().mockResolvedValueOnce({ ok: false, status: 400, headers: { get: () => null }, text: async () => JSON.stringify(body) }).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", f);
    try {
      const e1: any = await real.adminFetch("/p", { method: "POST", body: "{}" }).catch((e: unknown) => e);
      expect(e1.status).toBe(400);
      expect(e1.body).toEqual(body);
      const e2: any = await real.adminFetch("/p").catch((e: unknown) => e);
      expect(e2.status).toBeUndefined();
    } finally { vi.unstubAllGlobals(); }
  });
});

const memStore = (): PendingStore & { map: Map<string, PendingAttempt> } => {
  const map = new Map<string, PendingAttempt>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, a) => { map.set(k, a); }, clear: (k) => { map.delete(k); } };
};
const KEY = pendingKey("manual", ROW.id);

describe("W2c a kept id survives close and reopen until a DEFINITE outcome [CTO amend 1, CR P2-3: no double credit]", () => {
  const BODY = { userId: ROW.id, points: "٣٠٠", reasonCode: "order_compensation", note: "تعويض" };
  it("network error → close → reopen → submit = the SAME id and the SAME body, sent to the server again", async () => {
    const store = memStore();
    const send = vi.fn().mockResolvedValueOnce(NET).mockResolvedValueOnce(ok());
    const open1 = createDialogFlow({ path: "/m", send, newId: ids(), store, key: KEY });
    expect((await open1.submit(BODY))!.kind).toBe("retry");
    expect(store.map.get(KEY)).toEqual({ id: open1.requestId, body: BODY });
    const newId = vi.fn(ids());
    const open2 = createDialogFlow({ path: "/m", send, newId, store, key: KEY });
    expect(newId).not.toHaveBeenCalled();
    expect(open2.requestId).toBe(open1.requestId);
    expect(open2.pending).toEqual({ id: open1.requestId, body: BODY });
    // the admin changed the amount in the reopened form: the kept body still goes out (same id + same body = a replay, never a conflict)
    expect((await open2.submit({ ...BODY, points: "٩٠٠" }))!.kind).toBe("ok");
    expect(send.mock.calls[1][1]).toEqual({ ...BODY, requestId: open1.requestId });
  });
  it("success → reopen = a NEW id, nothing kept", async () => {
    const store = memStore();
    const f1 = createDialogFlow({ path: "/m", send: async () => ok(), newId: ids(), store, key: KEY });
    await f1.submit(BODY);
    expect(store.map.size).toBe(0);
    const f2 = createDialogFlow({ path: "/m", send: async () => ok(), newId: () => "req-brand-new-02", store, key: KEY });
    expect(f2.requestId).toBe("req-brand-new-02");
    expect(f2.pending).toBeNull();
  });
  it("a refusal below 500 (definite) → reopen = a NEW id", async () => {
    for (const [status, reason] of [[400, "typed_mismatch"], [400, "invalid_amount"], [409, "request_id_conflict"], [403, "not_admin"]] as const) {
      const store = memStore();
      const f1 = createDialogFlow({ path: "/m", send: async () => refused(status, reason, "x"), newId: ids(), store, key: KEY });
      await f1.submit(BODY);
      expect(store.map.size).toBe(0);
      expect(createDialogFlow({ path: "/m", send: async () => ok(), newId: () => "req-brand-new-03", store, key: KEY }).requestId).toBe("req-brand-new-03");
    }
  });
  it("unknown outcomes keep the attempt: network error, a thrown sender, an unreadable answer, a 5xx WITH a route message (500 failed, 503 unavailable)", async () => {
    for (const a of [NET, { kind: "answer", status: 502, body: {} } as Answer, refused(500, "failed", "x"), refused(503, "unavailable", "x")]) {
      const store = memStore();
      const f1 = createDialogFlow({ path: "/m", send: async () => a, newId: ids(), store, key: KEY });
      await f1.submit(BODY);
      expect(store.map.get(KEY)?.id).toBe(f1.requestId);
    }
    const store = memStore();
    const f = createDialogFlow({ path: "/m", send: async () => { throw new Error("boom"); }, newId: ids(), store, key: KEY });
    await f.submit(BODY);
    expect(store.map.get(KEY)?.id).toBe(f.requestId);
  });
  it("the attempt is kept BEFORE the send (a dialog closed mid-flight still keeps it)", () => {
    const store = memStore();
    const f = createDialogFlow({ path: "/m", send: () => new Promise<Answer>(() => {}), newId: ids(), store, key: KEY });
    void f.submit(BODY);
    expect(store.map.get(KEY)).toEqual({ id: f.requestId, body: BODY });
  });
  it("inside ONE open: after a network error the body is locked to the first attempt; after a definite refusal it is free again (the id stays)", async () => {
    const store = memStore();
    const send = vi.fn().mockResolvedValueOnce(NET).mockResolvedValueOnce(refused(400, "typed_mismatch", "x")).mockResolvedValueOnce(ok());
    const f = createDialogFlow({ path: "/m", send, newId: ids(), store, key: KEY });
    await f.submit(BODY);
    expect(f.isLocked()).toBe(true);
    await f.submit({ ...BODY, points: "٩٠٠" });
    expect(send.mock.calls[1][1].points).toBe("٣٠٠");
    expect(f.isLocked()).toBe(false);
    await f.submit({ ...BODY, points: "٩٠٠" });
    expect(send.mock.calls[2][1].points).toBe("٩٠٠");
    expect(new Set(send.mock.calls.map((c) => c[1].requestId)).size).toBe(1);
  });
  it("the key is per (kind, user): another user or the other dialog kind does not pick the id up", async () => {
    const store = memStore();
    await createDialogFlow({ path: "/m", send: async () => NET, newId: ids(), store, key: KEY }).submit(BODY);
    expect(pendingKey("grant", ROW.id)).not.toBe(KEY);
    expect(pendingKey("manual", "other-user")).not.toBe(KEY);
    for (const k of [pendingKey("grant", ROW.id), pendingKey("manual", "other-user")]) expect(createDialogFlow({ path: "/m", send: async () => ok(), newId: () => "req-fresh-id-04", store, key: k }).requestId).toBe("req-fresh-id-04");
  });
  it("the default store is tab level: it outlives a flow and keeps what it was given until cleared; garbage in sessionStorage is ignored", () => {
    const k = pendingKey("manual", "tab-level-user");
    defaultPendingStore.set(k, { id: "req-tab-level-1", body: { a: 1 } });
    expect(defaultPendingStore.get(k)).toEqual({ id: "req-tab-level-1", body: { a: 1 } });
    defaultPendingStore.clear(k);
    expect(defaultPendingStore.get(k)).toBeNull();
    const ss = new Map<string, string>([["wg-pending:manual:bad", "{not json"], ["wg-pending:manual:odd", JSON.stringify({ id: 5 })]]);
    vi.stubGlobal("sessionStorage", { getItem: (x: string) => ss.get(x) ?? null, setItem: (x: string, v: string) => { ss.set(x, v); }, removeItem: (x: string) => { ss.delete(x); } });
    try {
      expect(defaultPendingStore.get("wg-pending:manual:bad")).toBeNull();
      expect(defaultPendingStore.get("wg-pending:manual:odd")).toBeNull();
      ss.set("wg-pending:manual:ok", JSON.stringify({ id: "req-from-session-1", body: { b: 2 } }));
      expect(defaultPendingStore.get("wg-pending:manual:ok")).toEqual({ id: "req-from-session-1", body: { b: 2 } });
      defaultPendingStore.clear("wg-pending:manual:ok");
      expect(ss.has("wg-pending:manual:ok")).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
  it("a reopened dialog shows the notice with the kept body locked (markup); a fresh open shows none", () => {
    const store = memStore();
    store.map.set(KEY, { id: "req-kept-0000001", body: { userId: ROW.id, points: "٧٠٠", reasonCode: "order_compensation", note: "تعويض متأخر" } });
    const h = html(createElement(ManualAddDialog, { row: ROW, dailyCap: 10, onClose: () => {}, onDone: () => {}, store } as any));
    expect(h).toContain(REOPEN_NOTICE);
    expect(h).toContain('value="٧٠٠"');
    expect(h).toContain("تعويض متأخر");
    expect(h.match(/<input[^>]*aria-label="عدد النقاط"[^>]*>/)![0]).toContain('disabled=""');
    expect(h).toContain("تأكيد إضافة ٧٠٠ نقطة");
    const fresh = html(createElement(ManualAddDialog, { row: ROW, dailyCap: 10, onClose: () => {}, onDone: () => {}, store: memStore() } as any));
    expect(fresh).not.toContain(REOPEN_NOTICE);
    const g = memStore();
    g.map.set(pendingKey("grant", ROW.id), { id: "req-kept-0000002", body: { userId: ROW.id, reasonCode: "signup_glitch", note: "", overrideCap: false, overrideReason: "", ackWarnings: ["excluded", "test"] } });
    const gh = html(createElement(GrantDialog, { row: ROW, settings: SET, grantsToday: 0, onClose: () => {}, onDone: () => {}, store: g } as any));
    expect(gh).toContain(REOPEN_NOTICE);
    expect(gh).toContain("wg-ack-box");
    expect(gh.match(/<select[^>]*aria-label="سبب المنح"[^>]*>/)![0]).toContain('disabled=""');
  });
});

describe("W2c hard server refusals close everything but «إغلاق» [CTO amend 2, CR P2-1]", () => {
  it("HARD_REFUSALS are real route reasons with their own sentence (drift against the real routes' libraries)", async () => {
    for (const code of HARD_REFUSALS) {
      const out = await grantWelcomeAsAdmin({ rpc: async () => ({ data: { granted: false, reason: code }, error: null }) }, { adminId: "a", userId: "u", reasonCode: "other", note: "", requestId: "req-12345678", overrideCap: false, overrideReason: "", ackWarnings: [] });
      const manual = await import("../src/lib/server/adminWelcomeGrant").then((m) => m.addPointsAsAdmin({ rpc: async () => ({ data: { success: false, error: code }, error: null }) }, { adminId: "a", userId: "u", points: 5, reasonCode: "other", note: "n", requestId: "req-12345678", typedPoints: null } as any));
      expect(out.reason === code || manual.reason === code).toBe(true);
    }
  });
  it("the soft ones are NOT hard (the admin can fix them in the dialog)", () => {
    for (const code of ["needs_ack", "daily_cap", "bad_reason", "bad_note", "override_reason_required", "typed_mismatch", "invalid_amount", "invalid_note", "failed", "other"]) expect(HARD_REFUSALS.has(code)).toBe(false);
  });
});

describe("W2c after a hard refusal no extra box is offered [CTO amend 2, CR P2-1: pure rules]", () => {
  it("grantPanels: the ack and cap boxes show while their need stands and the refusal is soft; both vanish when hard", () => {
    expect(grantPanels({ ackNeeded: true, capShown: true, hard: false })).toEqual({ ack: true, cap: true });
    expect(grantPanels({ ackNeeded: true, capShown: false, hard: false })).toEqual({ ack: true, cap: false });
    expect(grantPanels({ ackNeeded: false, capShown: false, hard: false })).toEqual({ ack: false, cap: false });
    expect(grantPanels({ ackNeeded: true, capShown: true, hard: true })).toEqual({ ack: false, cap: false });
  });
  it("isHardRefusal: a refused answer with a server hard reason; not a soft one, not a retry, not an ok", () => {
    const r = (reason: string, status = 400) => interpretAnswer(refused(status, reason, "نص"));
    for (const code of ["guest_or_internal", "paid_account", "already_granted", "disabled", "request_id_conflict"]) expect(isHardRefusal(r(code, code === "request_id_conflict" ? 409 : 400)), code).toBe(true);
    for (const code of ["needs_ack", "daily_cap", "typed_mismatch", "bad_note", "override_reason_required"]) expect(isHardRefusal(r(code)), code).toBe(false);
    expect(isHardRefusal(interpretAnswer(NET))).toBe(false);
    expect(isHardRefusal(interpretAnswer(ok()))).toBe(false);
  });
});
