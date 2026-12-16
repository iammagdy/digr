// @vitest-environment jsdom
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin / W3b: the bulk grant dialog in a REAL DOM (clicks, effects, timers, unmount and remount). The sibling `dt-20261214-welcome-grant-bulk.test.tsx` runs in node and covers the pure logic.
 * Every sender, loader and clipboard here is a FAKE: no route is called, no e-mail is sent and no point is granted.
 * Needs the `jsdom` devDependency (the per-file environment comment above selects it; every other test file stays in node).
 */
vi.mock("../src/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }) }));
const shell = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("../src/components/admin/AdminShell", () => ({ useAdmin: () => ({ isMobile: false, toast: shell.toast }) }));
const api = vi.hoisted(() => ({ adminFetch: vi.fn() }));
vi.mock("../src/lib/adminApi", () => ({ adminFetch: api.adminFetch }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { BulkGrantDialog, BULK_PREVIEW_PATH, BULK_RUN_PATH, EXPIRED_AR, NOT_CONFIRMED_AR, bulkPendingKey } from "../src/components/admin/WelcomeGrantBulk";
import { WelcomeGrantsScreen } from "../src/components/admin/WelcomeGrantsView";
import type { Answer, PendingAttempt, PendingStore, Sender } from "../src/components/admin/WelcomeGrantDialogs";

const HASH = "c".repeat(64);
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const EXPIRES = "2026-12-15T10:10:00.000Z";
const T0 = Date.parse("2026-12-15T10:00:00.000Z");
/**
 * The clock is PINNED for this file (G1-W4b P1-B). The preview expiry above is a fixed moment, and the screen under test reads the real clock: after 2026-12-15 10:10Z the grant counted as expired, the run never happened and this file failed on every later day.
 * Only Date is faked (the timers stay real, so the real DOM and the timers under test behave as they do in production); the clock is restored after every test.
 */
const FIXTURE_NOW = new Date(T0);
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(FIXTURE_NOW); });
let root: Root | undefined; let host: HTMLElement | undefined;

const memStore = (): PendingStore & { map: Map<string, PendingAttempt> } => {
  const map = new Map<string, PendingAttempt>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, a) => { map.set(k, a); }, clear: (k) => { map.delete(k); } };
};
const buttons = () => [...document.querySelectorAll("button")] as HTMLButtonElement[];
const byText = (t: string) => buttons().find((b) => (b.textContent ?? "").trim() === t);
const runBtn = () => buttons().find((b) => /^(تنفيذ المنح الجماعي|أكمل التنفيذ)/.test((b.textContent ?? "").trim()));
const text = () => document.body.textContent ?? "";
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const flush = async () => { await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); }); };
const sleep = async (ms: number) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const setVal = async (el: Element, v: string) => {
  await act(async () => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const click = async (el: Element | undefined) => { await act(async () => { (el as HTMLElement).click(); await Promise.resolve(); }); };
const mount = async (node: any) => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); await act(async () => { root!.render(node); await Promise.resolve(); }); await flush(); };
const unmount = async () => { await act(async () => { root?.unmount(); }); host?.remove(); root = undefined; host = undefined; document.body.innerHTML = ""; };
afterEach(async () => { await unmount(); vi.useRealTimers(); vi.restoreAllMocks(); api.adminFetch.mockReset(); shell.toast.mockReset(); try { sessionStorage.clear(); } catch { /* none */ } });

const ROWS = [{ id: U1, email: "a***@gmail.com" }, { id: U2, email: "b***@yahoo.com" }, { id: U3, email: "c***@mail.com" }];
const load = (rows: any[] = ROWS, total = rows.length) => vi.fn(async (_url: string) => ({ rows, total }));
const previewBody = (over: Record<string, unknown> = {}) => ({ ok: true, reason: "previewed", messageAr: "تمت المعاينة", points: 600, listHash: HASH, userIds: [U1, U2], count: 2, pointsEach: 300, remainingToday: 10, confirmed: true, expiresAt: EXPIRES, skipped: [{ userId: U3, reason: "excluded", messageAr: "هذا الحساب مستبعد من منحة الترحيب." }], ...over });
const runBody = (over: Record<string, unknown> = {}) => ({ ok: true, reason: "done", messageAr: "تم منح ٢ حساب، وتعذر منح ٠.", points: 600, granted: 2, replayed: 0, overCap: 0, refused: [], notAttempted: 0, ...over });
const ans = (status: number, body: any): Answer => ({ kind: "answer", status, body });
/** A sender that answers the preview with `pv` and each run with the next of `runs` (the last one repeats). */
const fakeSend = (pv: Answer | (() => Answer), ...runs: Answer[]) => {
  const q2 = [...runs];
  return vi.fn<Sender>(async (path) => {
    if (path === BULK_PREVIEW_PATH) return typeof pv === "function" ? pv() : pv;
    if (path === BULK_RUN_PATH) return q2.length > 1 ? q2.shift()! : (q2[0] ?? { kind: "network" });
    return { kind: "network" };
  });
};
const runCalls = (send: ReturnType<typeof fakeSend>) => send.mock.calls.filter((c) => c[0] === BULK_RUN_PATH).map((c) => c[1] as any);
const previewCalls = (send: ReturnType<typeof fakeSend>) => send.mock.calls.filter((c) => c[0] === BULK_PREVIEW_PATH).map((c) => c[1] as any);
const open = async (send: Sender, extra: any = {}) => {
  const p = { range: { range: "all" }, onClose: vi.fn(), onChanged: vi.fn(), send, load: load(), store: memStore(), copy: vi.fn(async () => true), now: () => T0, tickMs: 5, ...extra };
  await mount(createElement(BulkGrantDialog, p));
  return p;
};
/** Every address-like text in the page must be in the masked form. */
const onlyMasked = () => { const all = document.body.innerHTML.match(/[^\s<>@"']+@[^\s<>"']+/g) ?? []; for (const m of all) expect(m, m).toMatch(/^[^@\s]\*\*\*@[^@\s]+$/); return all.length; };

describe("W3b real DOM: the preview (step 1)", () => {
  it("reads the old accounts of the range, makes ONE preview with their ids, and shows count, total, cap effect, the masked list, the skipped ones, the badge and the hash", async () => {
    const send = fakeSend(ans(200, previewBody()), ans(200, runBody()));
    const p = await open(send, { range: { range: "custom", from: "2026-11-01", to: "2026-11-30" } });
    expect(p.load).toHaveBeenCalledTimes(1);
    const url = new URL(p.load.mock.calls[0][0], "http://x");
    expect(url.searchParams.get("reason")).toBe("before_from"); expect(url.searchParams.get("from")).toBe("2026-11-01");
    expect(previewCalls(send)).toEqual([{ userIds: [U1, U2, U3] }]);
    expect(q("wg-bulk-count")!.textContent).toContain("٢");
    expect(q("wg-bulk-points")!.textContent).toContain("٦٠٠");
    expect(q("wg-bulk-cap")!.textContent).toContain("سيستخدم ٢ من أصل ١٠ المتبقية اليوم");
    expect(q("wg-bulk-cap-warning")).toBeNull();
    const list = q("wg-bulk-list")!;
    expect(list.textContent).toContain("a***@gmail.com"); expect(list.textContent).toContain("b***@yahoo.com"); expect(list.textContent).not.toContain("c***@mail.com");
    expect(list.querySelectorAll('bdi[dir="ltr"]').length).toBe(2);
    expect(q("wg-bulk-skipped-box")!.textContent).toContain("حسابات متخطاة: ١");
    expect(q("wg-bulk-skipped")!.textContent).toContain("c***@mail.com");
    expect(q("wg-bulk-skipped")!.textContent).toContain("هذا الحساب مستبعد من منحة الترحيب.");
    expect(q("wg-bulk-badge")!.textContent).toBe("رمز المعاينة صالح لمدة ١٠ دقائق فقط.");
    expect(q("wg-bulk-hash")!.textContent).toBe(HASH);
    expect(runBtn()!.textContent).toBe("تنفيذ المنح الجماعي لـ ٢ حساب");
    expect(runBtn()!.disabled).toBe(false);
    expect(onlyMasked()).toBeGreaterThan(0);
  });
  it("warns when the accounts are more than the day's room, and shows the override box only then", async () => {
    await open(fakeSend(ans(200, previewBody({ remainingToday: 1 }))));
    expect(q("wg-bulk-cap-warning")).not.toBeNull();
    expect(q("wg-bulk-override-box")).not.toBeNull();
  });
  it("shows no override box when the room is enough, and no cap line when the server sent none", async () => {
    await open(fakeSend(ans(200, previewBody({ remainingToday: 2 }))));
    expect(q("wg-bulk-override-box")).toBeNull();
    await unmount();
    await open(fakeSend(ans(200, previewBody({ remainingToday: null }))));
    expect(q("wg-bulk-cap")).toBeNull();
  });
  it("an id that is not in the tab's rows is shown with a neutral label, never its id or an address", async () => {
    await open(fakeSend(ans(200, previewBody({ userIds: [U1, "99999999-9999-4999-8999-999999999999"], count: 2 }))));
    expect(q("wg-bulk-list")!.textContent).toContain("حساب غير ظاهر في القائمة");
    expect(text()).not.toContain("99999999");
  });
  it("no old accounts in the range: says so, makes NO preview call", async () => {
    const send = fakeSend(ans(200, previewBody()));
    await open(send, { load: load([], 0) });
    expect(q("wg-bulk-empty")!.textContent).toContain("لا توجد حسابات قديمة مؤهلة");
    expect(send).not.toHaveBeenCalled();
    expect(runBtn()).toBeUndefined();
  });
  it("more accounts than one batch: the note says it", async () => {
    await open(fakeSend(ans(200, previewBody())), { load: load(ROWS, 120) });
    expect(q("wg-bulk-truncated")!.textContent).toContain("١٢٠");
  });
  it("the list read fails: a message and a retry that reads again", async () => {
    const l = vi.fn(async () => { throw new Error("down"); });
    const send = fakeSend(ans(200, previewBody()));
    await open(send, { load: l });
    expect(q("wg-bulk-failed")!.textContent).toContain("تعذّر تحميل قائمة الحسابات");
    l.mockImplementation((async () => ({ rows: ROWS, total: 3 })) as any);
    await click(q("wg-bulk-again")!); await flush();
    expect(l).toHaveBeenCalledTimes(2);
    expect(q("wg-bulk-preview")).not.toBeNull();
  });
  it("a refused preview shows the route's sentence and the skipped reasons with masked addresses, no run button; a hard one has no retry", async () => {
    await open(fakeSend(ans(400, { ok: false, reason: "none_eligible", messageAr: "لا يوجد حساب مؤهل للمنح الجماعي.", points: null, skipped: [{ userId: U1, reason: "excluded", messageAr: "هذا الحساب مستبعد." }] })));
    expect(q("wg-bulk-refusal")!.textContent).toBe("لا يوجد حساب مؤهل للمنح الجماعي.");
    expect(q("wg-bulk-skipped")!.textContent).toContain("a***@gmail.com");
    expect(runBtn()).toBeUndefined();
    expect(q("wg-bulk-again")).not.toBeNull();
    await unmount();
    await open(fakeSend(ans(403, { ok: false, reason: "not_admin", messageAr: "هذه العملية للمشرفين فقط.", points: null })));
    expect(q("wg-bulk-refusal")).not.toBeNull();
    expect(q("wg-bulk-again")).toBeNull();
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(["إغلاق"]);
  });
  it("a double click on «معاينة جديدة» is ONE more preview", async () => {
    let n = 0; let res!: (a: Answer) => void;
    const send = vi.fn<Sender>(async (path) => { n += 1; if (n === 1) return ans(200, previewBody({ confirmed: false })); return new Promise((r) => { res = r; }); });
    await open(send);
    const again = q("wg-bulk-again")!;
    await act(async () => { (again as HTMLElement).click(); (again as HTMLElement).click(); (again as HTMLElement).click(); await Promise.resolve(); });
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => { res(ans(200, previewBody())); await Promise.resolve(); }); await flush();
  });
});

describe("W3b real DOM: the list is not confirmed yet (P2-11)", () => {
  it("shows the not-confirmed sentence, the note about the new preview, the hash and both copy buttons; the run button is disabled", async () => {
    const send = fakeSend(ans(200, previewBody({ confirmed: false })));
    const p = await open(send);
    expect(q("wg-bulk-not-confirmed")!.textContent).toBe(NOT_CONFIRMED_AR);
    expect(q("wg-bulk-confirm-box")!.textContent).toContain("بعد وصول التأكيد اعمل معاينة جديدة");
    expect(q("wg-bulk-confirm-box")!.textContent).toContain("١٠ دقائق");
    expect(runBtn()!.disabled).toBe(true);
    await click(runBtn());
    expect(runCalls(send)).toHaveLength(0);
    await click(q("wg-bulk-copy-hash")!); await flush();
    expect(p.copy).toHaveBeenLastCalledWith(HASH);
    expect(q("wg-bulk-copied")!.textContent).toContain("تم نسخ بصمة القائمة");
    await click(q("wg-bulk-copy-list")!); await flush();
    const copied = p.copy.mock.calls.at(-1)![0] as string;
    expect(copied.split("\n")).toEqual([`بصمة القائمة: ${HASH}`, "عدد الحسابات: 2", "a***@gmail.com", "b***@yahoo.com"]);
    expect(copied).not.toMatch(/[٠-٩]/);
  });
  it("a failed copy says so and the hash stays selectable on screen", async () => {
    await open(fakeSend(ans(200, previewBody({ confirmed: false }))), { copy: vi.fn(async () => false) });
    await click(q("wg-bulk-copy-hash")!); await flush();
    expect(q("wg-bulk-copied")!.textContent).toContain("تعذّر النسخ");
    expect(q("wg-bulk-hash")!.className).toContain("select-all");
  });
  it("a copy that THROWS is a failed copy, not a crash", async () => {
    await open(fakeSend(ans(200, previewBody({ confirmed: false }))), { copy: vi.fn(async () => { throw new Error("denied"); }) });
    await click(q("wg-bulk-copy-hash")!); await flush();
    expect(q("wg-bulk-copied")!.textContent).toContain("تعذّر النسخ");
  });
  it("after the confirmation, «معاينة جديدة» makes a new preview that is confirmed and the run button works", async () => {
    let call = 0;
    const send = fakeSend(() => ans(200, previewBody({ confirmed: ++call > 1 })), ans(200, runBody()));
    await open(send);
    expect(runBtn()!.disabled).toBe(true);
    await click(q("wg-bulk-again")!); await flush();
    expect(previewCalls(send)).toHaveLength(2);
    expect(q("wg-bulk-confirm-box")).toBeNull();
    expect(runBtn()!.disabled).toBe(false);
  });
});

describe("W3b real DOM: the run (step 2)", () => {
  it("a triple click is ONE run (resume false); the close button is off and the working line shows while it runs; Esc does not close", async () => {
    let res!: (a: Answer) => void;
    const send = vi.fn<Sender>(async (path) => (path === BULK_PREVIEW_PATH ? ans(200, previewBody()) : new Promise<Answer>((r) => { res = r; })));
    const p = await open(send);
    const b = runBtn()!;
    await act(async () => { b.click(); b.click(); b.click(); await Promise.resolve(); });
    expect(runCalls(send as any)).toHaveLength(1);
    expect(runCalls(send as any)[0]).toEqual({ listHash: HASH, userIds: [U1, U2], reasonCode: "eligible_old_account", note: "", overrideCap: false, overrideReason: "", resume: false });
    expect(q("wg-bulk-working")!.textContent).toBe("جارٍ تنفيذ المنح…");
    expect(byText("إلغاء")!.disabled).toBe(true);
    await act(async () => { document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await Promise.resolve(); });
    expect(p.onClose).not.toHaveBeenCalled();
    await act(async () => { res(ans(200, runBody())); await Promise.resolve(); }); await flush();
    expect(q("wg-bulk-report")).not.toBeNull();
    expect(p.onChanged).toHaveBeenCalledTimes(1);
  });
  it("Esc closes the dialog when nothing runs", async () => {
    const p = await open(fakeSend(ans(200, previewBody())));
    await act(async () => { document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await Promise.resolve(); });
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });
  it("the report says «تم المنح بنجاح: X · مرفوض/متخطى: Y» and lists every account that was not granted, run-time AND preview-time, with the server's sentence next to the masked address, never a code", async () => {
    const send = fakeSend(ans(200, previewBody()), ans(200, runBody({ granted: 1, refused: [{ userId: U2, reason: "needs_ack", messageAr: "حساب عليه تحذير، ولا يُمنح ضمن المنح الجماعي." }], messageAr: "تم منح ١ حساب، وتعذر منح ١." })));
    const p = await open(send);
    await click(runBtn()); await flush();
    expect(q("wg-bulk-summary")!.textContent).toBe("تم المنح بنجاح: ١ · مرفوض/متخطى: ٢");
    const lines = q("wg-bulk-refused")!.textContent!;
    expect(lines).toContain("b***@yahoo.com"); expect(lines).toContain("حساب عليه تحذير، ولا يُمنح ضمن المنح الجماعي.");
    expect(lines).toContain("c***@mail.com"); expect(lines).toContain("هذا الحساب مستبعد من منحة الترحيب.");
    expect(text()).not.toContain("needs_ack"); expect(text()).not.toContain("excluded");
    expect(onlyMasked()).toBeGreaterThan(0);
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(["إغلاق"]);
    expect(p.onChanged).toHaveBeenCalledWith({ granted: 1, refused: 1, messageAr: "تم منح ١ حساب، وتعذر منح ١." });
  });
  it("a refusal message that carries an address is scrubbed before it is shown", async () => {
    await open(fakeSend(ans(200, previewBody()), ans(200, runBody({ granted: 1, refused: [{ userId: U2, reason: "x", messageAr: "تعذر منح ahmed@gmail.com" }] }))));
    await click(runBtn()); await flush();
    expect(text()).not.toContain("ahmed@gmail.com");
    expect(onlyMasked()).toBeGreaterThan(0);
  });
  it("the reason is required and «other» needs a note; the note and reason go as typed", async () => {
    const send = fakeSend(ans(200, previewBody()), ans(200, runBody()));
    await open(send);
    const sel = document.querySelector('select[aria-label="سبب المنح الجماعي"]')!;
    await setVal(sel, "other");
    expect(runBtn()!.disabled).toBe(true);
    await setVal(document.querySelector('input[aria-label="ملاحظة المنح الجماعي"]')!, "تعويض دفعة");
    expect(runBtn()!.disabled).toBe(false);
    await click(runBtn()); await flush();
    expect(runCalls(send)[0]).toMatchObject({ reasonCode: "other", note: "تعويض دفعة" });
  });
  it("an unknown outcome (network) keeps the dialog open, says so, and the next press is a RESUME of the same token and ids", async () => {
    const store = memStore();
    const send = fakeSend(ans(200, previewBody()), { kind: "network" }, ans(200, runBody()));
    await open(send, { store });
    await click(runBtn()); await flush();
    expect(text()).toContain("انقطع الاتصال بالخادم");
    expect(runBtn()!.textContent).toBe("أكمل التنفيذ");
    expect(store.map.has(bulkPendingKey(HASH))).toBe(true);
    await click(runBtn()); await flush();
    const calls = runCalls(send);
    expect(calls.map((c) => c.resume)).toEqual([false, true]);
    expect(calls[1].listHash).toBe(HASH); expect(calls[1].userIds).toEqual([U1, U2]);
    expect(q("wg-bulk-report")).not.toBeNull();
    expect(store.map.size).toBe(0);
  });
  it("closing after an unknown outcome and opening again (a new preview, same list) resumes from the first press, with the notice, the old reason and no new confirmation needed", async () => {
    const store = memStore();
    const send1 = fakeSend(ans(200, previewBody()), { kind: "network" });
    await open(send1, { store });
    await setVal(document.querySelector('select[aria-label="سبب المنح الجماعي"]')!, "signup_glitch");
    await click(runBtn()); await flush();
    await unmount();
    const send2 = fakeSend(ans(200, previewBody({ confirmed: false, expiresAt: "2026-12-15T09:00:00.000Z" })), ans(200, runBody()));
    await open(send2, { store });
    expect(q("wg-bulk-kept")!.textContent).toContain("محاولة سابقة لهذه القائمة لم تكتمل");
    expect((document.querySelector('select[aria-label="سبب المنح الجماعي"]') as HTMLSelectElement).value).toBe("signup_glitch");
    expect(q("wg-bulk-confirm-box")).toBeNull(); // a started token is already confirmed and its expiry no longer applies
    expect(q("wg-bulk-expired")).toBeNull();
    expect(runBtn()!.textContent).toBe("أكمل التنفيذ");
    await click(runBtn()); await flush();
    expect(runCalls(send2)[0].resume).toBe(true);
    expect(runCalls(send2)[0].reasonCode).toBe("signup_glitch");
  });
  it("a 5xx with counts shows the progress so far (masked addresses) and keeps the dialog on the preview with «أكمل التنفيذ»", async () => {
    const store = memStore();
    await open(fakeSend(ans(200, previewBody()), ans(503, { ok: false, reason: "unavailable", messageAr: "الخدمة غير متاحة مؤقتًا. أعد المحاولة.", points: null, granted: 1, replayed: 0, overCap: 0, refused: [{ userId: U1, reason: "x", messageAr: "مرفوض لسبب ما." }], notAttempted: 1 })), { store });
    await click(runBtn()); await flush();
    expect(q("wg-bulk-partial")!.textContent).toContain("تم منح ١ · مرفوض: ١ · لم يُنفَّذ بعد: ١");
    expect(q("wg-bulk-partial")!.textContent).toContain("a***@gmail.com");
    expect(text()).toContain("الخدمة غير متاحة مؤقتًا");
    expect(runBtn()!.textContent).toBe("أكمل التنفيذ");
    expect(store.map.size).toBe(1);
  });
  it("token_expired: shows the server's sentence, ends the token (marker gone) and offers «معاينة جديدة», which makes a new preview", async () => {
    const store = memStore();
    const send = fakeSend(ans(200, previewBody()), ans(400, { ok: false, reason: "token_expired", messageAr: "انتهت صلاحية المعاينة أو بدأ تنفيذها من قبل. اعمل معاينة جديدة.", points: null, granted: 0, replayed: 0, overCap: 0, refused: [], notAttempted: 2 }));
    await open(send, { store });
    await click(runBtn()); await flush();
    expect(q("wg-bulk-stop")!.textContent).toBe("انتهت صلاحية المعاينة أو بدأ تنفيذها من قبل. اعمل معاينة جديدة.");
    expect(store.map.size).toBe(0);
    expect(runBtn()).toBeUndefined();
    await click(q("wg-bulk-again")!); await flush();
    expect(previewCalls(send)).toHaveLength(2);
    expect(q("wg-bulk-preview")).not.toBeNull();
    expect(runBtn()!.textContent).toBe("تنفيذ المنح الجماعي لـ ٢ حساب"); // a new token: it starts again, it does not resume
  });
  it("list_not_confirmed from the server (the list was not confirmed after all): the server's sentence and a new preview, no run button", async () => {
    await open(fakeSend(ans(200, previewBody()), ans(400, { ok: false, reason: "list_not_confirmed", messageAr: NOT_CONFIRMED_AR, points: null, granted: 0, replayed: 0, overCap: 0, refused: [], notAttempted: 2 })));
    await click(runBtn()); await flush();
    expect(q("wg-bulk-stop")!.textContent).toBe(NOT_CONFIRMED_AR);
    expect(q("wg-bulk-again")).not.toBeNull();
    expect(runBtn()).toBeUndefined();
  });
  it("daily_cap in the middle: partial counts, the override box appears, and the next press RESUMES with the override and its reason", async () => {
    const send = fakeSend(ans(200, previewBody({ remainingToday: 5 })),
      ans(400, { ok: false, reason: "daily_cap", messageAr: "تم الوصول إلى الحد اليومي لمنح الترحيب.", points: null, granted: 1, replayed: 0, overCap: 0, refused: [], notAttempted: 1 }),
      ans(200, runBody({ granted: 1, replayed: 1, overCap: 1 })));
    await open(send);
    expect(q("wg-bulk-override-box")).toBeNull();
    await click(runBtn()); await flush();
    expect(text()).toContain("تم الوصول إلى الحد اليومي لمنح الترحيب.");
    expect(q("wg-bulk-partial")!.textContent).toContain("تم منح ١");
    const box = q("wg-bulk-override-box")!;
    expect(box).not.toBeNull();
    await click(box.querySelector('input[type="checkbox"]')!);
    expect(runBtn()!.disabled).toBe(true);
    await setVal(document.querySelector('input[aria-label="سبب تجاوز الحد اليومي"]')!, "موافقة الإدارة");
    expect(runBtn()!.disabled).toBe(false);
    await click(runBtn()); await flush();
    expect(runCalls(send).map((c) => c.resume)).toEqual([false, true]);
    expect(runCalls(send)[1]).toMatchObject({ overrideCap: true, overrideReason: "موافقة الإدارة" });
    expect(q("wg-bulk-report")!.textContent).toContain("تم المنح بنجاح: ٢");
    expect(q("wg-bulk-report")!.textContent).toContain("بعد تجاوز الحد اليومي");
  });
  it("a hard stop (not_admin) leaves «إغلاق» only", async () => {
    await open(fakeSend(ans(200, previewBody()), ans(403, { ok: false, reason: "not_admin", messageAr: "هذه العملية للمشرفين فقط.", points: null, granted: 0, replayed: 0, overCap: 0, refused: [], notAttempted: 2 })));
    await click(runBtn()); await flush();
    expect(q("wg-bulk-stop")!.textContent).toBe("هذه العملية للمشرفين فقط.");
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(["إغلاق"]);
  });
  it("a sender that throws is an unknown outcome, never a crash", async () => {
    const send = vi.fn<Sender>(async (path) => { if (path === BULK_PREVIEW_PATH) return ans(200, previewBody()); throw new Error("boom"); });
    await open(send);
    await click(runBtn()); await flush();
    expect(text()).toContain("انقطع الاتصال بالخادم");
    expect(runBtn()!.textContent).toBe("أكمل التنفيذ");
  });
  it("the switch is off: the run button is disabled and the stop sentence shows", async () => {
    await open(fakeSend(ans(200, previewBody())), { enabled: false });
    expect(q("wg-bulk-off")).not.toBeNull();
    expect(runBtn()!.disabled).toBe(true);
  });
});

describe("W3b real DOM: expiry (10 minutes)", () => {
  it("when the preview's time passes, the run is blocked with the expiry sentence and «معاينة جديدة»; no run is sent", async () => {
    let t = T0;
    const send = fakeSend(ans(200, previewBody()), ans(200, runBody()));
    await open(send, { now: () => t });
    expect(runBtn()!.disabled).toBe(false);
    t = Date.parse(EXPIRES) + 1000;
    await sleep(30);
    expect(q("wg-bulk-expired")!.textContent).toContain(EXPIRED_AR);
    expect(q("wg-bulk-badge")).toBeNull();
    expect(runBtn()!.disabled).toBe(true);
    await click(runBtn());
    expect(runCalls(send)).toHaveLength(0);
    await click(q("wg-bulk-again")!); await flush();
    expect(previewCalls(send)).toHaveLength(2);
  });
  it("the timer stops when the dialog closes (no update after unmount)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await open(fakeSend(ans(200, previewBody())));
    await unmount();
    await sleep(30);
    expect(err).not.toHaveBeenCalled();
  });
});

describe("W3b real DOM: the screen opens the dialog", () => {
  const DATA = (enabled = true) => ({
    cards: { signupsToday: { count: 0, filter: {} }, grantsToday: { count: 0, filter: {}, cap: 10 }, eligibleNotGranted: { count: 0, filter: {} }, blocked: { count: 0, filter: {}, byReason: {} }, firstRequest: { count: 0, filter: {} }, toppedUp: { count: 0, filter: {} } },
    chips: { all: 0, granted: 0, eligible_pending: 0, blocked: 0, not_eligible: 0 }, rows: [], total: 0, page: 1, pageSize: 25, scanLimited: false, failed: [],
    settings: { enabled, points: 300, dailyCap: 10, from: "2026-11-14T00:00:00Z", emailsMode: "test_only" }, capReset: { cairoTime: "02:00" },
  });
  it("the toolbar slot holds the bulk button; pressing it reads the old accounts and makes the preview through the shared sender (a POST with the ids only)", async () => {
    api.adminFetch.mockImplementation(async (path: string, init?: any) => {
      if (path.startsWith("/api/admin/welcome-grants?") && path.includes("reason=before_from")) return { rows: ROWS, total: 3 };
      if (path.startsWith("/api/admin/welcome-grants?")) return DATA();
      if (path === BULK_PREVIEW_PATH) return previewBody({ confirmed: false });
      throw new Error(`unexpected ${path} ${init?.method ?? "GET"}`);
    });
    await mount(createElement(WelcomeGrantsScreen));
    const slot = document.querySelector('[data-slot="wg-toolbar-actions"]')!;
    const btn = slot.querySelector('[data-testid="wg-bulk-open"]') as HTMLButtonElement;
    expect(btn.textContent).toBe("منح جماعي للحسابات المؤهلة");
    expect(btn.disabled).toBe(false);
    await click(btn); await flush();
    const post = api.adminFetch.mock.calls.find((c) => c[0] === BULK_PREVIEW_PATH)!;
    expect(post[1].method).toBe("POST");
    expect(JSON.parse(post[1].body)).toEqual({ userIds: [U1, U2, U3] });
    expect(q("wg-bulk-not-confirmed")).not.toBeNull();
    expect(api.adminFetch.mock.calls.filter((c) => String(c[0]).includes("bulk/run"))).toHaveLength(0);
    await click(byText("إلغاء") ?? byText("إغلاق")); await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("the button is disabled while the grant switch is off, and then nothing opens", async () => {
    api.adminFetch.mockImplementation(async () => DATA(false));
    await mount(createElement(WelcomeGrantsScreen));
    const btn = document.querySelector('[data-testid="wg-bulk-open"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    await click(btn);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("a finished bulk run reloads the list behind the dialog without a page reload, and the report stays open", async () => {
    let listCalls = 0;
    api.adminFetch.mockImplementation(async (path: string) => {
      if (path.includes("reason=before_from")) return { rows: ROWS, total: 3 };
      if (path.startsWith("/api/admin/welcome-grants?")) { listCalls += 1; return DATA(); }
      if (path === BULK_PREVIEW_PATH) return previewBody();
      if (path === BULK_RUN_PATH) return runBody();
      throw new Error(`unexpected ${path}`);
    });
    await mount(createElement(WelcomeGrantsScreen));
    const before = listCalls;
    await click(document.querySelector('[data-testid="wg-bulk-open"]')!); await flush();
    await click(runBtn()); await flush();
    expect(q("wg-bulk-report")).not.toBeNull();
    expect(listCalls).toBeGreaterThan(before);
  });
});
