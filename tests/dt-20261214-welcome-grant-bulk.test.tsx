import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin / W3b: the bulk grant dialog, pure logic and static markup (node environment: effects do not run here; the sibling `.dom.test.tsx` runs the real DOM).
 * Nothing here sends: every sender is a fake, no route is called, no e-mail is sent and no point is granted.
 */
vi.mock("../src/components/admin/AdminShell", () => ({ useAdmin: () => ({ isMobile: false, toast: () => {} }) }));
vi.mock("../src/lib/adminApi", () => ({ adminFetch: vi.fn(async () => ({})) }));

import {
  AFTER_CONFIRM_AR, BULK_DEFAULT_REASON, BULK_LIST_PATH, BULK_MAX, BULK_PREVIEW_PATH, BULK_RUN_PATH, BulkGrantDialog, EXPIRED_AR, LIST_HASH_RE, NOT_CONFIRMED_AR, REPREVIEW_REASONS, TOKEN_BADGE_AR,
  approvalText, bulkPendingKey, candidatesUrl, createBulkRunFlow, interpretPreview, interpretRun, isHardBulk, isMasked, maskedLabel, plainMsg, previewBody, previewState, readCandidates, runBody, runCanSubmit, truncatedNote,
} from "../src/components/admin/WelcomeGrantBulk";
import { GRANT_REASONS, type Answer, type PendingAttempt, type PendingStore, type Sender } from "../src/components/admin/WelcomeGrantDialogs";
import { WelcomeGrantsScreen } from "../src/components/admin/WelcomeGrantsView";

const HASH = "a".repeat(64);
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const html = (el: any) => renderToStaticMarkup(el);
const src = (p: string) => readFileSync(p, "utf8");
const ans = (status: number, body: any): Answer => ({ kind: "answer", status, body });
const memStore = (): PendingStore & { map: Map<string, PendingAttempt> } => {
  const map = new Map<string, PendingAttempt>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, a) => { map.set(k, a); }, clear: (k) => { map.delete(k); } };
};
const previewOk = (over: Record<string, unknown> = {}) => ({ ok: true, reason: "previewed", messageAr: "ok", points: 600, listHash: HASH, userIds: [U1, U2], count: 2, pointsEach: 300, remainingToday: 10, confirmed: true, expiresAt: "2026-12-15T10:10:00.000Z", skipped: [], ...over });
const runDone = (over: Record<string, unknown> = {}) => ({ ok: true, reason: "done", messageAr: "تم منح ٢ حساب، وتعذر منح ٠.", points: 600, granted: 2, replayed: 0, overCap: 0, refused: [], notAttempted: 0, ...over });
const fields = (over: Record<string, unknown> = {}) => ({ listHash: HASH, userIds: [U1, U2], reasonCode: BULK_DEFAULT_REASON, note: "", overrideCap: false, overrideReason: "", ...over });

describe("W3b drift: the dialog copies the routes' own facts", () => {
  const bulk = src("src/lib/server/adminWelcomeBulk.ts");
  it("paths are the two frozen W3a routes and both route files exist", () => {
    expect(BULK_PREVIEW_PATH).toBe("/api/admin/welcome-grants/bulk/preview");
    expect(BULK_RUN_PATH).toBe("/api/admin/welcome-grants/bulk/run");
    expect(BULK_LIST_PATH).toBe("/api/admin/welcome-grants");
    expect(existsSync("src/app/api/admin/welcome-grants/bulk/preview/route.ts")).toBe(true);
    expect(existsSync("src/app/api/admin/welcome-grants/bulk/run/route.ts")).toBe(true);
  });
  it("the max (50), the hash shape and the not-confirmed sentence are the server's (source drift)", () => {
    expect(bulk).toContain(`export const BULK_MAX = ${BULK_MAX};`);
    expect(bulk).toContain(`export const LIST_HASH = ${LIST_HASH_RE.toString()};`);
    expect(bulk).toContain(NOT_CONFIRMED_AR);
    expect(NOT_CONFIRMED_AR).toContain("بعد التأكيد اعمل معاينة جديدة");
  });
  it("the stop reasons that need a new preview are in the server's STOP set; token_expired/token_mismatch/list_not_confirmed texts exist there", () => {
    for (const r of REPREVIEW_REASONS) { expect(bulk, r).toContain(`"${r}"`); }
    expect(bulk).toContain("انتهت صلاحية المعاينة أو بدأ تنفيذها من قبل. اعمل معاينة جديدة.");
  });
  it("the default reason is one of the grant reasons the server accepts", () => {
    expect(GRANT_REASONS.map(([c]) => c)).toContain(BULK_DEFAULT_REASON);
  });
  it("the UI-SPEC sentences: 10-minute badge, expiry text, and the note after the confirmation", () => {
    expect(TOKEN_BADGE_AR).toBe("رمز المعاينة صالح لمدة ١٠ دقائق فقط.");
    expect(EXPIRED_AR).toBe("انتهت صلاحية هذه المعاينة (١٠ دقائق) أو تغيّرت القائمة؛ أعد المعاينة قبل التنفيذ.");
    expect(AFTER_CONFIRM_AR).toContain("اعمل معاينة جديدة");
    expect(AFTER_CONFIRM_AR).toContain("١٠ دقائق");
  });
});

describe("W3b masked e-mail only", () => {
  it("shows the server's masked form and nothing else", () => {
    expect(isMasked("a***@gmail.com")).toBe(true);
    expect(isMasked("***")).toBe(true);
    for (const bad of ["a@gmail.com", "abc***@gmail.com", "ahmed@gmail.com", "", null, undefined, 5]) expect(isMasked(bad as any), String(bad)).toBe(false);
    expect(maskedLabel("a***@gmail.com")).toBe("a***@gmail.com");
    expect(maskedLabel("ahmed@gmail.com")).not.toContain("@");
    expect(maskedLabel(undefined)).not.toContain("@");
  });
  it("a server sentence with an address inside is scrubbed", () => {
    expect(plainMsg("تعذر منح ahmed@gmail.com الآن")).toBe("تعذر منح *** الآن");
    expect(plainMsg(7)).toBe("");
  });
  it("readCandidates keeps only UUID ids, removes duplicates, masks anything unmasked, caps at 50", () => {
    const rows = [{ id: U1.toUpperCase(), email: "a***@g.com" }, { id: U1, email: "dup***@g.com" }, { id: "nope", email: "x***@g.com" }, { id: U2, email: "plain@g.com" }];
    const c = readCandidates({ rows, total: 120 })!;
    expect(c.rows.map((r) => r.id)).toEqual([U1, U2]);
    expect(c.rows[0].email).toBe("a***@g.com");
    expect(c.rows[1].email).not.toContain("@");
    expect(c.total).toBe(120);
    expect(readCandidates({})).toBeNull();
    expect(readCandidates(null)).toBeNull();
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, email: "a***@g.com" }));
    expect(readCandidates({ rows: many, total: 60 })!.rows).toHaveLength(50);
  });
  it("the truncation note appears only when the range holds more than the page, in Arabic digits", () => {
    expect(truncatedNote({ rows: new Array(50).fill({ id: U1, email: "" }), total: 120 })).toContain("٥٠");
    expect(truncatedNote({ rows: new Array(50).fill({ id: U1, email: "" }), total: 120 })).toContain("١٢٠");
    expect(truncatedNote({ rows: [{ id: U1, email: "" }], total: 1 })).toBeNull();
  });
});

describe("W3b which accounts are asked for", () => {
  it("the old accounts of the tab's range: the not-eligible group with the before-start reason, one page of 50, by sign-up date", () => {
    const u = new URL(candidatesUrl({ range: "7d" }), "http://x");
    expect(u.pathname).toBe("/api/admin/welcome-grants");
    expect(Object.fromEntries(u.searchParams)).toEqual({ status: "not_eligible", reason: "before_from", range: "7d", dateBy: "signup", page: "1", pageSize: "50", q: "" });
  });
  it("custom range carries the two dates; any other range drops them", () => {
    const c = new URL(candidatesUrl({ range: "custom", from: "2026-11-01", to: "2026-11-30" }), "http://x").searchParams;
    expect(c.get("from")).toBe("2026-11-01"); expect(c.get("to")).toBe("2026-11-30");
    const o = new URL(candidatesUrl({ range: "today", from: "2026-11-01", to: "2026-11-30" }), "http://x").searchParams;
    expect(o.has("from")).toBe(false); expect(o.has("to")).toBe(false);
    expect(new URL(candidatesUrl({ range: "" }), "http://x").searchParams.get("range")).toBe("all");
  });
  it("the preview body is the ids only", () => { expect(previewBody([U1, U2])).toEqual({ userIds: [U1, U2] }); });
});

describe("W3b interpretPreview", () => {
  it("reads a good preview (hash, ids, totals, remaining, confirmed, expiry, skipped)", () => {
    const r = interpretPreview(ans(200, previewOk({ skipped: [{ userId: U3.toUpperCase(), reason: "needs_ack", messageAr: "حساب عليه تحذير، ولا يُمنح ضمن المنح الجماعي." }] })));
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.p).toMatchObject({ listHash: HASH, userIds: [U1, U2], count: 2, points: 600, pointsEach: 300, remainingToday: 10, confirmed: true });
    expect(r.p.skipped).toEqual([{ userId: U3, reason: "needs_ack", messageAr: "حساب عليه تحذير، ولا يُمنح ضمن المنح الجماعي." }]);
  });
  it("confirmed false and remaining null are read as they are", () => {
    const r = interpretPreview(ans(200, previewOk({ confirmed: false, remainingToday: null })));
    expect(r.kind === "ok" && r.p.confirmed).toBe(false);
    expect(r.kind === "ok" && r.p.remainingToday).toBeNull();
    expect(interpretPreview(ans(200, previewOk({ confirmed: "yes" }))).kind === "ok" && (interpretPreview(ans(200, previewOk({ confirmed: "yes" }))) as any).p.confirmed).toBe(false);
  });
  it("a 200 that is not a whole preview is NOT trusted: bad hash, count mismatch, no ids, no total, bad date", () => {
    for (const bad of [{ listHash: "xyz" }, { listHash: "A".repeat(64) }, { count: 3 }, { userIds: [] , count: 0 }, { userIds: new Array(51).fill(U1), count: 51 }, { points: "600" }, { expiresAt: "soon" }, { userIds: [U1, 5], count: 2 }]) {
      expect(interpretPreview(ans(200, previewOk(bad))).kind, JSON.stringify(bad)).toBe("retry");
    }
  });
  it("a refusal shows the route's own sentence and its skipped list; a 403 without messageAr is a not-admin refusal; the network and junk are retry", () => {
    const r = interpretPreview(ans(400, { ok: false, reason: "none_eligible", messageAr: "لا يوجد حساب مؤهل.", skipped: [{ userId: U1, reason: "excluded", messageAr: "مستبعد." }] }));
    expect(r).toMatchObject({ kind: "refused", reason: "none_eligible", messageAr: "لا يوجد حساب مؤهل." });
    expect((r as any).skipped).toHaveLength(1);
    expect(interpretPreview(ans(403, { error: "غير مصرح" }))).toMatchObject({ kind: "refused", reason: "not_admin" });
    expect(interpretPreview({ kind: "network" }).kind).toBe("retry");
    expect(interpretPreview(ans(500, {})).kind).toBe("retry");
    expect(interpretPreview(ans(200, { ok: false })).kind).toBe("retry");
  });
});

describe("W3b previewState", () => {
  const p: any = { count: 5, remainingToday: 3, confirmed: false, expiresAt: "2026-12-15T10:10:00.000Z" };
  const at = (iso: string) => Date.parse(iso);
  it("expired is advisory and only before the token is used; overCap only when the day's room is known and too small; a started token needs no new confirmation", () => {
    expect(previewState(p, at("2026-12-15T10:09:59Z"), false).expired).toBe(false);
    expect(previewState(p, at("2026-12-15T10:10:00Z"), false).expired).toBe(true);
    expect(previewState(p, at("2026-12-15T11:00:00Z"), true).expired).toBe(false);
    expect(previewState(p, 0, false)).toMatchObject({ overCap: true, needsConfirmation: true });
    expect(previewState({ ...p, remainingToday: 5 }, 0, false).overCap).toBe(false);
    expect(previewState({ ...p, remainingToday: null }, 0, false).overCap).toBe(false);
    expect(previewState(p, 0, true).needsConfirmation).toBe(false);
    expect(previewState({ ...p, confirmed: true }, 0, false).needsConfirmation).toBe(false);
  });
});

describe("W3b run body and submit rule", () => {
  it("has exactly the route's keys: no request id, no admin id; override reason dropped when no override; resume as given", () => {
    const b = runBody(fields({ overrideCap: false, overrideReason: "left over" }), false);
    expect(Object.keys(b).sort()).toEqual(["listHash", "note", "overrideCap", "overrideReason", "reasonCode", "resume", "userIds"]);
    expect(b).toMatchObject({ resume: false, overrideCap: false, overrideReason: "" });
    expect(runBody(fields({ overrideCap: true, overrideReason: "سبب" }), true)).toMatchObject({ resume: true, overrideCap: true, overrideReason: "سبب" });
  });
  it("submit needs a reason; «other» needs a note; an override needs its reason; never while blocked or working", () => {
    const ok = { reason: "signup_glitch", note: "", capShown: false, override: false, overrideReason: "", blocked: false, working: false };
    expect(runCanSubmit(ok)).toBe(true);
    expect(runCanSubmit({ ...ok, reason: "" })).toBe(false);
    expect(runCanSubmit({ ...ok, reason: "other" })).toBe(false);
    expect(runCanSubmit({ ...ok, reason: "other", note: "تفصيل" })).toBe(true);
    expect(runCanSubmit({ ...ok, capShown: true, override: true })).toBe(false);
    expect(runCanSubmit({ ...ok, capShown: true, override: true, overrideReason: "سبب" })).toBe(true);
    expect(runCanSubmit({ ...ok, capShown: false, override: true })).toBe(true);
    expect(runCanSubmit({ ...ok, blocked: true })).toBe(false);
    expect(runCanSubmit({ ...ok, working: true })).toBe(false);
  });
});

describe("W3b interpretRun", () => {
  it("done: the whole list was walked", () => {
    const r = interpretRun(ans(200, runDone()));
    expect(r.kind).toBe("done");
    expect(r.kind === "done" && r.counts).toMatchObject({ granted: 2, replayed: 0, notAttempted: 0 });
  });
  it("per-account refusals come back inside a done result with the server's sentence", () => {
    const r = interpretRun(ans(200, runDone({ granted: 1, refused: [{ userId: U2, reason: "excluded", messageAr: "هذا الحساب مستبعد." }], messageAr: "تم منح ١ حساب، وتعذر منح ١." })));
    expect(r.kind === "done" && r.counts.refused).toEqual([{ userId: U2, reason: "excluded", messageAr: "هذا الحساب مستبعد." }]);
  });
  it("a stop below 500: a new preview for the token reasons, «إغلاق» only for the hard ones, a fixable stop for the rest; counts are kept", () => {
    for (const reason of ["token_expired", "token_mismatch", "list_not_confirmed", "bad_list_hash"]) {
      expect(interpretRun(ans(400, { ok: false, reason, messageAr: "س", granted: 0, replayed: 0, overCap: 0, refused: [], notAttempted: 2 })), reason).toMatchObject({ kind: "stopped", repreview: true, hard: false });
    }
    for (const reason of ["not_admin", "disabled"]) expect(interpretRun(ans(403, { ok: false, reason, messageAr: "س", granted: 0, notAttempted: 2 })), reason).toMatchObject({ kind: "stopped", hard: true, repreview: false });
    const cap = interpretRun(ans(400, { ok: false, reason: "daily_cap", messageAr: "الحد اليومي", granted: 1, replayed: 0, overCap: 0, refused: [{ userId: U1, reason: "x", messageAr: "ر" }], notAttempted: 1 }));
    expect(cap).toMatchObject({ kind: "stopped", reason: "daily_cap", repreview: false, hard: false });
    expect(cap.kind === "stopped" && cap.counts).toMatchObject({ granted: 1, notAttempted: 1 });
    for (const reason of ["bad_reason", "bad_note", "override_reason_required"]) expect(interpretRun(ans(400, { ok: false, reason, messageAr: "س", granted: 0, notAttempted: 2 })), reason).toMatchObject({ repreview: false, hard: false });
  });
  it("a 5xx, the network and unreadable answers are UNKNOWN (never a definite refusal); counts shown when the route sent them", () => {
    expect(interpretRun({ kind: "network" })).toMatchObject({ kind: "unknown", counts: null });
    expect(interpretRun(ans(503, { ok: false, reason: "unavailable", messageAr: "الخدمة غير متاحة", granted: 1, replayed: 0, overCap: 0, refused: [], notAttempted: 1 }))).toMatchObject({ kind: "unknown", counts: { granted: 1, notAttempted: 1 } });
    expect(interpretRun(ans(500, {})).kind).toBe("unknown");
    expect(interpretRun(ans(200, {})).kind).toBe("unknown");
    expect(interpretRun(ans(200, { ok: true })).kind).toBe("unknown");
    expect(interpretRun(ans(502, "<html>")).kind).toBe("unknown");
  });
  it("no raw code ever reaches the admin: only messageAr is returned as text", () => {
    const r = interpretRun(ans(400, { ok: false, reason: "needs_ack", messageAr: "حساب عليه تحذير", granted: 0, notAttempted: 1 }));
    expect(r.kind === "stopped" && r.messageAr).toBe("حساب عليه تحذير");
  });
  it("hard reasons are the W2c hard set (not_admin, disabled, request_id_conflict ...)", () => {
    for (const r of ["not_admin", "disabled", "request_id_conflict"]) expect(isHardBulk(r), r).toBe(true);
    for (const r of ["daily_cap", "token_expired", "failed"]) expect(isHardBulk(r), r).toBe(false);
  });
});

describe("W3b the one-shot token (createBulkRunFlow)", () => {
  const sender = (...answers: Answer[]) => { const q = [...answers]; return vi.fn<Sender>(async () => q.shift() ?? { kind: "network" }); };
  it("the first send starts (resume false); every later send of the token resumes", async () => {
    const send = sender({ kind: "network" }, ans(200, runDone()));
    const store = memStore(); const flow = createBulkRunFlow({ send, store, key: bulkPendingKey(HASH) });
    expect(flow.isResume()).toBe(false);
    const r1 = await flow.submit(fields())!;
    expect(r1.kind).toBe("unknown");
    expect((send.mock.calls[0][1] as any).resume).toBe(false);
    expect(store.map.has(bulkPendingKey(HASH))).toBe(true);
    expect(flow.isResume()).toBe(true);
    const r2 = await flow.submit(fields())!;
    expect(r2.kind).toBe("done");
    expect((send.mock.calls[1][1] as any).resume).toBe(true);
    expect((send.mock.calls[1][1] as any).userIds).toEqual([U1, U2]);
    expect(store.map.size).toBe(0);
  });
  it("a double click is ONE send (submit returns null while one runs)", async () => {
    let res!: (a: Answer) => void;
    const send = vi.fn<Sender>(() => new Promise((r) => { res = r; }));
    const flow = createBulkRunFlow({ send, store: memStore(), key: "k" });
    const a = flow.submit(fields()); const b = flow.submit(fields()); const c = flow.submit(fields());
    expect(a).not.toBeNull(); expect(b).toBeNull(); expect(c).toBeNull();
    res(ans(200, runDone())); await a;
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("a reopened dialog (a new flow over the same store) resumes from its FIRST send", async () => {
    const send = sender({ kind: "network" }, ans(200, runDone()));
    const store = memStore();
    await createBulkRunFlow({ send, store, key: "k" }).submit(fields())!;
    const again = createBulkRunFlow({ send, store, key: "k" });
    expect(again.pending).not.toBeNull();
    expect(again.isResume()).toBe(true);
    await again.submit(fields())!;
    expect((send.mock.calls[1][1] as any).resume).toBe(true);
  });
  it("the marker goes only when the token is finished or useless: done and the new-preview reasons; a fixable stop and a 5xx keep it", async () => {
    const stop = (reason: string, status = 400) => ans(status, { ok: false, reason, messageAr: "س", granted: 0, replayed: 0, overCap: 0, refused: [], notAttempted: 2 });
    const left = async (a: Answer) => { const store = memStore(); await createBulkRunFlow({ send: sender(a), store, key: "k" }).submit(fields())!; return store.map.size; };
    expect(await left(ans(200, runDone()))).toBe(0);
    expect(await left(stop("token_expired"))).toBe(0);
    expect(await left(stop("token_mismatch"))).toBe(0);
    expect(await left(stop("list_not_confirmed"))).toBe(0);
    expect(await left(stop("daily_cap"))).toBe(1);
    expect(await left(stop("bad_reason"))).toBe(1);
    expect(await left(stop("unavailable", 503))).toBe(1);
    expect(await left({ kind: "network" })).toBe(1);
  });
  it("a sender that THROWS is a network error, not an uncaught rejection", async () => {
    const flow = createBulkRunFlow({ send: vi.fn<Sender>(async () => { throw new Error("boom"); }), store: memStore(), key: "k" });
    expect((await flow.submit(fields())!).kind).toBe("unknown");
  });
  it("after a finished token a new flow for another hash starts fresh (resume false)", async () => {
    const send = sender(ans(200, runDone()), ans(200, runDone()));
    const store = memStore();
    await createBulkRunFlow({ send, store, key: bulkPendingKey(HASH) }).submit(fields())!;
    await createBulkRunFlow({ send, store, key: bulkPendingKey("b".repeat(64)) }).submit(fields({ listHash: "b".repeat(64) }))!;
    expect((send.mock.calls[1][1] as any).resume).toBe(false);
  });
});

describe("W3b the text for the approval", () => {
  it("the hash line is the Latin hash, untouched; the count and the masked lines follow", () => {
    const t = approvalText({ listHash: HASH, count: 2 }, ["a***@g.com", "b***@h.com"]);
    expect(t.split("\n")).toEqual([`بصمة القائمة: ${HASH}`, "عدد الحسابات: 2", "a***@g.com", "b***@h.com"]);
    expect(t.split("\n")[0]).not.toMatch(/[٠-٩]/);
  });
});

describe("W3b the screen and the source", () => {
  it("the dialog's first (loading) state: RTL-safe markup, a real dialog, closable, no confirm button and no e-mail", () => {
    const h = html(createElement(BulkGrantDialog, { range: { range: "all" }, onClose: () => {} }));
    expect(h).toContain('role="dialog"');
    expect(h).toContain("منح جماعي للحسابات المؤهلة");
    expect(h).toContain("جارٍ قراءة الحسابات وتجهيز المعاينة");
    expect(h).toContain(">إغلاق<");
    expect(h).not.toContain("تنفيذ المنح الجماعي");
    expect(h).not.toContain("@");
  });
  it("the screen shows no bulk button before the data arrives (the toolbar slot stays in place)", () => {
    const h = html(createElement(WelcomeGrantsScreen));
    expect(h).toContain('data-slot="wg-toolbar-actions"');
    expect(h).not.toContain("wg-bulk-open");
  });
  it("the view stays read only and only opens the dialog; the dialog file owns the POSTs, through the shared sender", () => {
    const view = src("src/components/admin/WelcomeGrantsView.tsx");
    expect(view).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)/i);
    expect(view).not.toContain("location.reload");
    expect(view).toContain("BulkGrantDialog");
    expect(view).toContain('data-slot="wg-toolbar-actions"');
    expect(view).toContain("منح جماعي للحسابات المؤهلة");
    const dlg = src("src/components/admin/WelcomeGrantBulk.tsx");
    expect(dlg).toContain("sendWithAdminFetch");
    expect(dlg).not.toContain("location.reload");
    expect(dlg).not.toMatch(/requestId/);
  });
  it("RTL and touch rules in the new markup: logical properties only, 44px controls, 16px inputs, no emoji", () => {
    const dlg = src("src/components/admin/WelcomeGrantBulk.tsx");
    expect(dlg).not.toMatch(/\b(left|right)-(\d|\[|auto)|margin(Left|Right)|\b(ml|mr|pl|pr)-(\d|\[|auto)|text-(left|right)\b/);
    expect(dlg).toContain("min-h-11");
    expect(dlg).toContain("text-base");
    expect(dlg).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(dlg.match(/<bdi dir="ltr"/g)!.length).toBeGreaterThanOrEqual(2);
    const view = src("src/components/admin/WelcomeGrantsView.tsx");
    expect(view).toContain("min-h-[46px]");
  });
  it("no full e-mail pattern or hard-coded address lives in the dialog file", () => {
    const dlg = src("src/components/admin/WelcomeGrantBulk.tsx");
    expect(dlg).not.toMatch(/[A-Za-z0-9._-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
  });
});
