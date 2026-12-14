// @vitest-environment jsdom
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin / W2c: the two admin dialogs in a REAL DOM (clicks, effects, unmount and remount). The sibling file `dt-20261214-welcome-grant-dialogs.test.tsx`
 * runs in node and covers the pure logic; this file proves what only a browser-like tree can: one send per triple click, the ack box, a kept requestId across close and reopen
 * (CR P2-3: a manual add that landed must never be credited twice), and the ack box and confirm button leaving after a hard server refusal (CR P2-1).
 * Needs the `jsdom` devDependency (the per-file environment comment above selects it; every other test file stays in node).
 */
vi.mock("../src/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { GrantDialog, ManualAddDialog, REOPEN_NOTICE, GRANT_PATH, createDialogFlow, defaultPendingStore, pendingKey, sendWithAdminFetch, type PendingAttempt, type PendingStore, type Sender } from "../src/components/admin/WelcomeGrantDialogs";

const ROW = { id: "11111111-1111-4111-8111-111111111111", email: "a***@g***.com", group: "eligible_pending", reason: null, balance: 0 };
const SETTINGS = { enabled: true, points: 300, dailyCap: 10 };
let root: Root | undefined; let host: HTMLElement | undefined;

const memStore = (): PendingStore & { map: Map<string, PendingAttempt> } => {
  const map = new Map<string, PendingAttempt>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, a) => { map.set(k, a); }, clear: (k) => { map.delete(k); } };
};
const buttons = () => [...document.querySelectorAll("button")];
const confirmBtn = () => buttons().filter((b) => !["إلغاء", "إغلاق"].includes((b.textContent ?? "").trim())).pop() as HTMLButtonElement | undefined;
const flush = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };
const setVal = async (el: Element, v: string) => {
  await act(async () => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); await Promise.resolve(); }); };
const mount = async (node: any) => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); await act(async () => { root!.render(node); await Promise.resolve(); }); };
const unmount = async () => { await act(async () => { root?.unmount(); }); host?.remove(); root = undefined; host = undefined; document.body.innerHTML = ""; };
afterEach(async () => { await unmount(); vi.restoreAllMocks(); try { sessionStorage.clear(); } catch { /* none */ } });

const ok = (extra = {}) => ({ kind: "answer", status: 200, body: { ok: true, reason: "granted", messageAr: "تم منح ٣٠٠ نقطة بنجاح وإدراج إيميل الترحيب في قائمة الإرسال.", points: 300, ...extra } }) as const;
const addOk = (points = 300) => ({ kind: "answer", status: 200, body: { ok: true, reason: "added", messageAr: `تمت إضافة ${points} نقطة إلى رصيد المستخدم بنجاح.`, points, balance: points } }) as const;
const refuse = (reason: string, messageAr: string, status = 400) => ({ kind: "answer", status, body: { ok: false, reason, messageAr, points: null } }) as const;
const grantProps = (send: Sender, extra: any = {}) => ({ row: ROW, settings: SETTINGS, grantsToday: 2, onClose: vi.fn(), onDone: vi.fn(), send, newId: () => "id-fixed-0001", store: memStore(), ...extra });
const mp = (send: Sender, extra: any = {}) => ({ row: ROW, dailyCap: 10, onClose: vi.fn(), onDone: vi.fn(), send, newId: () => "id-manual-0001", store: memStore(), ...extra });
const fill = async () => { await setVal(document.querySelector('select[aria-label="سبب الإضافة"]')!, "order_compensation"); await setVal(document.querySelector('input[aria-label="ملاحظة الإضافة"]')!, "تعويض طلب متأخر"); };
const ackBox = () => document.querySelector('[data-testid="wg-ack-box"]');

describe("W2c real DOM: grant dialog", () => {
  it("1. triple click in one tick = ONE send, same id; done once", async () => {
    let res!: (a: any) => void; const send = vi.fn<Sender>(() => new Promise((r) => { res = r; })); const p = grantProps(send);
    await mount(createElement(GrantDialog, p));
    await setVal(document.querySelector("select")!, "signup_glitch");
    const b = confirmBtn()!; expect(b.disabled).toBe(false);
    await act(async () => { b.click(); b.click(); b.click(); await Promise.resolve(); });
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][1] as any).requestId).toBe("id-fixed-0001");
    expect(confirmBtn()!.disabled).toBe(true);
    await act(async () => { res(ok()); await Promise.resolve(); }); await flush();
    expect(p.onDone).toHaveBeenCalledTimes(1);
  });
  it("2. network error then retry = same id, then success", async () => {
    const send = vi.fn<Sender>().mockResolvedValueOnce({ kind: "network" }).mockResolvedValueOnce(ok({ reason: "replay" })); const p = grantProps(send);
    await mount(createElement(GrantDialog, p)); await setVal(document.querySelector("select")!, "eligible_old_account");
    await click(confirmBtn()!); await flush();
    expect(document.body.textContent).toContain("اضغط «تأكيد» مرة أخرى بأمان"); expect(p.onDone).not.toHaveBeenCalled();
    await click(confirmBtn()!); await flush();
    expect(send).toHaveBeenCalledTimes(2); expect((send.mock.calls[1][1] as any).requestId).toBe((send.mock.calls[0][1] as any).requestId);
    expect(p.onDone).toHaveBeenCalledTimes(1); expect(p.onDone.mock.calls[0][0].messageAr).toContain("تم منح");
  });
  it("3. needs_ack: box appears, confirm off until ticked, then both kinds, same id; no raw code shown", async () => {
    const send = vi.fn<Sender>().mockResolvedValueOnce(refuse("needs_ack", "هذا الحساب مصنّف «حساب تجريبي». أقرّ بالتحذير لتأكيد المنح.")).mockResolvedValueOnce(ok()); const p = grantProps(send);
    await mount(createElement(GrantDialog, p)); await setVal(document.querySelector("select")!, "signup_glitch");
    expect(ackBox()).toBeNull();
    await click(confirmBtn()!); await flush();
    expect(ackBox()).not.toBeNull(); expect(confirmBtn()!.disabled).toBe(true);
    expect(document.body.textContent).not.toContain("needs_ack");
    await click(document.querySelector('[data-testid="wg-ack-box"] input')!); expect(confirmBtn()!.disabled).toBe(false);
    await click(confirmBtn()!); await flush();
    const b2: any = send.mock.calls[1][1]; expect(b2.ackWarnings).toEqual(["excluded", "test"]); expect(b2.requestId).toBe("id-fixed-0001");
    expect((send.mock.calls[0][1] as any).ackWarnings).toEqual([]);
    expect(p.onDone).toHaveBeenCalledTimes(1);
  });
  it("4. [CR P2-1] ack ticked, then the server hard-refuses (guest_or_internal): its sentence shows, the ack box and the confirm button are GONE, only «إغلاق»", async () => {
    const send = vi.fn<Sender>().mockResolvedValueOnce(refuse("needs_ack", "مصنّف")).mockResolvedValueOnce(refuse("guest_or_internal", "هذا حساب داخلي أو حساب ضيف، ولا تنطبق عليه منحة الترحيب.")); const p = grantProps(send);
    await mount(createElement(GrantDialog, p)); await setVal(document.querySelector("select")!, "signup_glitch");
    await click(confirmBtn()!); await flush(); await click(document.querySelector('[data-testid="wg-ack-box"] input')!); await click(confirmBtn()!); await flush();
    expect(document.body.textContent).toContain("حساب داخلي أو حساب ضيف"); expect(p.onDone).not.toHaveBeenCalled();
    expect(ackBox()).toBeNull();
    expect(buttons().map((b) => b.textContent)).toEqual(["إغلاق"]);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("4b. every grant hard refusal removes the ack box and the confirm button; a soft one (daily_cap) keeps the confirm button", async () => {
    for (const code of ["disabled", "paid_account", "already_granted", "guest_or_internal"]) {
      const send = vi.fn<Sender>().mockResolvedValue(refuse(code, `نص ${code}`));
      await mount(createElement(GrantDialog, grantProps(send))); await setVal(document.querySelector("select")!, "signup_glitch");
      await click(confirmBtn()!); await flush();
      expect(ackBox(), code).toBeNull(); expect(buttons().map((b) => b.textContent), code).toEqual(["إغلاق"]); expect(document.body.textContent).toContain(`نص ${code}`);
      await unmount();
    }
    const send = vi.fn<Sender>().mockResolvedValue(refuse("daily_cap", "بلغت الحد اليومي"));
    await mount(createElement(GrantDialog, grantProps(send))); await setVal(document.querySelector("select")!, "signup_glitch");
    await click(confirmBtn()!); await flush();
    expect(document.querySelector('[data-testid="wg-cap-box"]')).not.toBeNull(); expect(confirmBtn()).toBeDefined();
  });
  it("5. pre-refusal rows (internal, paying, granted, disabled): refusal box, NO select, NO confirm, NO send", async () => {
    for (const [row, st] of [[{ ...ROW, group: "not_eligible", reason: "guest_internal" }, SETTINGS], [{ ...ROW, group: "not_eligible", reason: "paying" }, SETTINGS], [{ ...ROW, group: "granted" }, SETTINGS], [ROW, { ...SETTINGS, enabled: false }]] as any) {
      const send = vi.fn<Sender>(); await mount(createElement(GrantDialog, grantProps(send, { row, settings: st })));
      expect(document.querySelector('[data-testid="wg-refusal"]')).not.toBeNull(); expect(document.querySelector("select")).toBeNull(); expect(ackBox()).toBeNull();
      expect(buttons().map((b) => b.textContent)).toEqual(["إغلاق"]); expect(send).not.toHaveBeenCalled();
      await unmount();
    }
  });
  it("5b. a row that is already refused drops a moot kept attempt (effect)", async () => {
    const store = memStore(); store.map.set(pendingKey("grant", ROW.id), { id: "req-old-000001", body: {} });
    await mount(createElement(GrantDialog, grantProps(vi.fn<Sender>(), { row: { ...ROW, group: "granted" }, store })));
    expect(store.map.size).toBe(0);
  });
  it("6. cap reached: cap box, override needs a reason, body carries overrideCap", async () => {
    const send = vi.fn<Sender>().mockResolvedValue(ok()); const p = grantProps(send, { grantsToday: 10 });
    await mount(createElement(GrantDialog, p)); await setVal(document.querySelector("select")!, "signup_glitch");
    expect(document.querySelector('[data-testid="wg-cap-box"]')).not.toBeNull();
    await click(document.querySelector('[data-testid="wg-cap-box"] input')!); expect(confirmBtn()!.disabled).toBe(true);
    await setVal(document.querySelector('input[aria-label="سبب تجاوز الحد اليومي"]')!, "تعويض عطل"); expect(confirmBtn()!.disabled).toBe(false);
    await click(confirmBtn()!); await flush(); const b: any = send.mock.calls[0][1]; expect(b.overrideCap).toBe(true); expect(b.overrideReason).toBe("تعويض عطل");
  });
  it("7. no admin id / email in the body; reason required (confirm off with none)", async () => {
    const send = vi.fn<Sender>().mockResolvedValue(ok()); await mount(createElement(GrantDialog, grantProps(send)));
    expect(confirmBtn()!.disabled).toBe(true);
    await setVal(document.querySelector("select")!, "signup_glitch"); await click(confirmBtn()!); await flush();
    const b = JSON.stringify(send.mock.calls[0][1]); expect(b).not.toMatch(/adminId|@|email/); expect(Object.keys(send.mock.calls[0][1])).toEqual(["userId", "reasonCode", "note", "overrideCap", "overrideReason", "ackWarnings", "requestId"]);
  });
});

describe("W2c real DOM: manual add", () => {
  it("8. 300 default: no second field; submit body has raw text and no typedPoints", async () => {
    const send = vi.fn<Sender>().mockResolvedValue(addOk()); const p = mp(send);
    await mount(createElement(ManualAddDialog, p)); expect(document.querySelector('[data-testid="wg-typed"]')).toBeNull(); await fill();
    await click(confirmBtn()!); await flush(); const b: any = send.mock.calls[0][1]; expect(b.points).toBe("٣٠٠"); expect("typedPoints" in b).toBe(false);
    expect(p.onDone.mock.calls[0][0]).toMatchObject({ kind: "manual", balance: 300 });
  });
  it("9. >1000: second field shows, submit blocked until non-empty; mismatch comes back in the SERVER words, same id", async () => {
    const send = vi.fn<Sender>().mockResolvedValueOnce(refuse("typed_mismatch", "الرقم المكتوب لا يطابق عدد النقاط المطلوب إضافته؛ راجع الرقم وأعد المحاولة.")).mockResolvedValueOnce(addOk(5000));
    const p = mp(send); await mount(createElement(ManualAddDialog, p)); await fill();
    await setVal(document.querySelector('input[aria-label="عدد النقاط"]')!, "٥٠٠٠");
    expect(document.querySelector('[data-testid="wg-typed"]')).not.toBeNull(); expect(confirmBtn()!.disabled).toBe(true);
    expect(document.body.textContent).toContain("للتأكيد اكتب الرقم ٥٠٠٠");
    await setVal(document.querySelector('[data-testid="wg-typed"]')!, "٥٠٠٥"); expect(confirmBtn()!.disabled).toBe(false);
    await click(confirmBtn()!); await flush(); expect(document.body.textContent).toContain("الرقم المكتوب لا يطابق"); expect(document.body.textContent).not.toContain("typed_mismatch");
    await setVal(document.querySelector('[data-testid="wg-typed"]')!, "5000"); await click(confirmBtn()!); await flush();
    expect((send.mock.calls[1][1] as any).requestId).toBe("id-manual-0001"); expect((send.mock.calls[1][1] as any).typedPoints).toBe("5000"); expect(p.onDone).toHaveBeenCalledTimes(1);
  });
  it("10. exactly 1000: no second field; 1001: shown", async () => {
    await mount(createElement(ManualAddDialog, mp(vi.fn<Sender>()))); await setVal(document.querySelector('input[aria-label="عدد النقاط"]')!, "1000"); expect(document.querySelector('[data-testid="wg-typed"]')).toBeNull();
    await setVal(document.querySelector('input[aria-label="عدد النقاط"]')!, "1001"); expect(document.querySelector('[data-testid="wg-typed"]')).not.toBeNull();
  });
  it("11. request_id_conflict: confirm hidden, only close", async () => {
    const send = vi.fn<Sender>().mockResolvedValue(refuse("request_id_conflict", "معرّف الطلب مستخدم من قبل لعملية مختلفة. أغلق النافذة وافتحها من جديد.", 409));
    await mount(createElement(ManualAddDialog, mp(send))); await fill(); await click(confirmBtn()!); await flush();
    expect(buttons().map((b) => b.textContent)).toEqual(["إغلاق"]); expect(document.body.textContent).toContain("معرّف الطلب مستخدم");
  });
});

describe("W2c real DOM: close and reopen keeps the requestId until a DEFINITE outcome [CTO amend 1, CR P2-3]", () => {
  const counter = () => { let n = 0; return vi.fn(() => `id-open-${++n}-00000000`); };
  it("R1. manual add: network error → close → reopen → submit = the SAME id, the server is called with the SAME id and body; the notice shows on reopen", async () => {
    const store = memStore(); const send = vi.fn<Sender>().mockResolvedValueOnce({ kind: "network" }).mockResolvedValueOnce(addOk()); const newId = counter();
    await mount(createElement(ManualAddDialog, mp(send, { store, newId }))); await fill();
    await click(confirmBtn()!); await flush();
    const first = send.mock.calls[0][1] as any;
    expect(document.body.textContent).not.toContain(REOPEN_NOTICE);
    await unmount();
    const p2 = mp(send, { store, newId });
    await mount(createElement(ManualAddDialog, p2));
    expect(document.querySelector('[data-testid="wg-pending-notice"]')?.textContent).toContain(REOPEN_NOTICE);
    expect(newId).toHaveBeenCalledTimes(1);
    await click(confirmBtn()!); await flush();
    const second = send.mock.calls[1][1] as any;
    expect(second.requestId).toBe(first.requestId);
    expect(second).toEqual(first);
    expect(p2.onDone).toHaveBeenCalledTimes(1);
    expect(store.map.size).toBe(0);
  });
  it("R2. the reopened form restores the kept values and locks them", async () => {
    const store = memStore(); const send = vi.fn<Sender>().mockResolvedValue({ kind: "network" });
    await mount(createElement(ManualAddDialog, mp(send, { store }))); await fill(); await setVal(document.querySelector('input[aria-label="عدد النقاط"]')!, "٧٠٠");
    await click(confirmBtn()!); await flush(); await unmount();
    await mount(createElement(ManualAddDialog, mp(send, { store })));
    const pts = document.querySelector('input[aria-label="عدد النقاط"]') as HTMLInputElement;
    expect(pts.value).toBe("٧٠٠"); expect(pts.disabled).toBe(true);
    expect((document.querySelector('input[aria-label="ملاحظة الإضافة"]') as HTMLInputElement).value).toBe("تعويض طلب متأخر");
    expect((document.querySelector('select[aria-label="سبب الإضافة"]') as HTMLSelectElement).disabled).toBe(true);
  });
  it("R3. manual add: success → reopen = a NEW id, no notice", async () => {
    const store = memStore(); const send = vi.fn<Sender>().mockResolvedValue(addOk()); const newId = counter();
    await mount(createElement(ManualAddDialog, mp(send, { store, newId }))); await fill(); await click(confirmBtn()!); await flush(); await unmount();
    await mount(createElement(ManualAddDialog, mp(send, { store, newId })));
    expect(document.querySelector('[data-testid="wg-pending-notice"]')).toBeNull();
    await fill(); await click(confirmBtn()!); await flush();
    expect((send.mock.calls[1][1] as any).requestId).not.toBe((send.mock.calls[0][1] as any).requestId);
  });
  it("R4. manual add: a server refusal → reopen = a NEW id, no notice", async () => {
    const store = memStore(); const send = vi.fn<Sender>().mockResolvedValue(refuse("user_not_found", "المستخدم غير موجود")); const newId = counter();
    await mount(createElement(ManualAddDialog, mp(send, { store, newId }))); await fill(); await click(confirmBtn()!); await flush(); await unmount();
    await mount(createElement(ManualAddDialog, mp(send, { store, newId })));
    expect(document.querySelector('[data-testid="wg-pending-notice"]')).toBeNull();
    await fill(); await click(confirmBtn()!); await flush();
    expect((send.mock.calls[1][1] as any).requestId).not.toBe((send.mock.calls[0][1] as any).requestId);
  });
  it("R5. grant: network error → close → reopen → submit = the SAME id and body (ack kinds restored)", async () => {
    const store = memStore(); const send = vi.fn<Sender>().mockResolvedValueOnce(refuse("needs_ack", "مصنّف")).mockResolvedValueOnce({ kind: "network" }).mockResolvedValueOnce(ok()); const newId = counter();
    await mount(createElement(GrantDialog, grantProps(send, { store, newId }))); await setVal(document.querySelector("select")!, "signup_glitch");
    await click(confirmBtn()!); await flush(); await click(document.querySelector('[data-testid="wg-ack-box"] input')!); await click(confirmBtn()!); await flush();
    const sent = send.mock.calls[1][1] as any; expect(sent.ackWarnings).toEqual(["excluded", "test"]); await unmount();
    const p2 = grantProps(send, { store, newId }); await mount(createElement(GrantDialog, p2));
    expect(document.querySelector('[data-testid="wg-pending-notice"]')?.textContent).toContain(REOPEN_NOTICE);
    expect(ackBox()).not.toBeNull();
    await click(confirmBtn()!); await flush();
    expect(send.mock.calls[2][1]).toEqual(sent); expect(p2.onDone).toHaveBeenCalledTimes(1);
  });
  it("R6. the real default store is tab level: it survives an unmount and is a different key per kind and user", async () => {
    const send = vi.fn<Sender>().mockResolvedValueOnce({ kind: "network" }).mockResolvedValueOnce(addOk());
    await mount(createElement(ManualAddDialog, { row: ROW, dailyCap: 10, onClose: vi.fn(), onDone: vi.fn(), send, newId: () => "id-default-0001" })); await fill();
    await click(confirmBtn()!); await flush(); await unmount();
    try { expect(JSON.parse(sessionStorage.getItem(pendingKey("manual", ROW.id))!).id).toBe("id-default-0001"); } finally { /* a browser without storage still passes below */ }
    await mount(createElement(ManualAddDialog, { row: ROW, dailyCap: 10, onClose: vi.fn(), onDone: vi.fn(), send, newId: () => "id-default-NEW" }));
    await click(confirmBtn()!); await flush();
    expect((send.mock.calls[1][1] as any).requestId).toBe("id-default-0001");
    expect(defaultPendingStore.get(pendingKey("manual", ROW.id))).toBeNull();
  });
});

describe("W2c real sender through adminFetch (the route's refusal body survives)", () => {
  it("12. 400 {ok:false,messageAr} -> refused with the route text and definite; 502 html -> retry; fetch throw -> network; 403 {error} -> that text", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => new Response(JSON.stringify({ ok: false, reason: "paid_account", messageAr: "هذا الحساب سبق له الشحن", points: null }), { status: 400 }), "refused"],
      [async () => new Response("<html>bad gateway</html>", { status: 502 }), "retry"],
      [async () => { throw new TypeError("fetch failed"); }, "retry"],
      [async () => new Response(JSON.stringify({ error: "غير مصرح" }), { status: 403 }), "refused"],
    ];
    for (const [f, kind] of cases) {
      vi.stubGlobal("fetch", vi.fn(f));
      const flow = createDialogFlow({ path: GRANT_PATH, send: sendWithAdminFetch, newId: () => "id-real-0001" });
      const r = (await flow.submit({ userId: ROW.id }))!;
      expect(r.kind).toBe(kind);
      if (r.kind === "refused") { expect(r.messageAr.length).toBeGreaterThan(0); expect(r.definite).toBe(true); }
      vi.unstubAllGlobals();
    }
  });
});
