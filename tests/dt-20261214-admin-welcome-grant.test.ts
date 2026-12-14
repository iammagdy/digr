import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin W2b (PLAN-W-v1 T2.18): the two admin money routes of the «منح الترحيب» tab.
 * Non-admin 403, a missing requestId 400 (the server never invents one), the session's admin id only, every reason → its UI-SPEC 3.5 message,
 * and no '@' in any response or log line. The SQL behaviour itself is proven by the W2a PG suites (welcome-grant-admin.local-pg).
 */
const state = vi.hoisted(() => ({
  user: null as any,
  rpcCalls: [] as Array<{ fn: string; args: any }>,
  rpcResult: { data: null as any, error: null as any },
  rpcImpl: null as null | ((fn: string, args: any) => { data: any; error: any }),
  audits: [] as any[],
}));

vi.mock("../src/lib/supabase/server", () => {
  const client = {
    rpc: async (fn: string, args: any) => { state.rpcCalls.push({ fn, args }); return state.rpcImpl ? state.rpcImpl(fn, args) : state.rpcResult; },
    from: (table: string) => ({ insert: async (row: any) => { if (table === "admin_audit_log") state.audits.push(row); return { error: null }; } }),
  };
  return {
    createServerSideClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }),
    createAdminClient: () => client,
  };
});

import { POST as grantRoute } from "../src/app/api/admin/welcome-grants/grant/route";
import { POST as addRoute } from "../src/app/api/admin/welcome-grants/manual-add/route";
import { parseManualAddPoints, parseTypedPoints } from "../src/lib/server/adminWelcomeGrant";

const ADMIN = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "boss@diger.test", app_metadata: { role: "admin" }, user_metadata: {} };
const USER_ID = "11111111-1111-4111-8111-111111111111";
const REQ = "req-w2b-00000001";
const post = (url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const grant = (body: Record<string, unknown> = {}) =>
  grantRoute(post("/api/admin/welcome-grants/grant", { userId: USER_ID, requestId: REQ, reasonCode: "signup_glitch", note: "", ...body }));
const add = (body: Record<string, unknown> = {}) =>
  addRoute(post("/api/admin/welcome-grants/manual-add", { userId: USER_ID, requestId: REQ, points: 300, reasonCode: "order_compensation", note: "تعويض طلب", ...body }));

let logs: string[] = [];
beforeEach(() => {
  state.user = ADMIN;
  state.rpcCalls = [];
  state.audits = [];
  state.rpcResult = { data: null, error: null };
  state.rpcImpl = null;
  logs = [];
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  }
});
afterEach(() => vi.restoreAllMocks());

const ALLOWED_KEYS = ["balance", "messageAr", "ok", "points", "reason"];
async function read(res: Response) {
  const text = await res.text();
  const body = JSON.parse(text);
  return { status: res.status, body, text };
}

describe("W2b who may call [T2.18 admin_only]", () => {
  for (const [name, call] of [["grant", grant], ["manual-add", add]] as const) {
    it(`${name}: a signed-in non-admin gets 403 and no money function is called; a role in the body or user_metadata does not count`, async () => {
      state.user = { id: "22222222-2222-4222-8222-222222222222", email: "c@x.test", app_metadata: { role: "user" }, user_metadata: { role: "admin" } };
      const res = await call({ role: "admin", adminId: ADMIN.id });
      expect(res.status).toBe(403);
      expect(state.rpcCalls).toEqual([]);
      expect(state.audits).toEqual([]);
    });
    it(`${name}: no session gets 401 and no money function is called`, async () => {
      state.user = null;
      expect((await call()).status).toBe(401);
      expect(state.rpcCalls).toEqual([]);
    });
    it(`${name}: the database's not_admin answer is a 403 too (the role is checked twice)`, async () => {
      state.rpcResult = { data: name === "grant" ? { granted: false, reason: "not_admin" } : { success: false, error: "not_admin" }, error: null };
      const { status, body } = await read(await call());
      expect(status).toBe(403);
      expect(body).toEqual({ ok: false, reason: "not_admin", messageAr: "هذا الإجراء مخصص للمسؤولين فقط.", points: null });
    });
  }
});

describe("W2b the request id comes from the dialog only [T2.18 request_id]", () => {
  for (const [name, call] of [["grant", grant], ["manual-add", add]] as const) {
    for (const [label, requestId] of [["missing", undefined], ["empty", ""], ["too short", "abc"], ["bad characters", "req id with spaces!"], ["not a string", 12345678]] as const) {
      it(`${name}: requestId ${label} → 400 bad_request_id, nothing called, nothing audited`, async () => {
        const { status, body } = await read(await call({ requestId }));
        expect(status).toBe(400);
        expect(body.reason).toBe("bad_request_id");
        expect(state.rpcCalls).toEqual([]);
        expect(state.audits).toEqual([]);
      });
    }
    it(`${name}: a bad userId → 400 bad_user_id, nothing called`, async () => {
      for (const userId of [undefined, "", "not-a-uuid", `${USER_ID}x`, 7]) {
        const { status, body } = await read(await call({ userId }));
        expect([status, body.reason]).toEqual([400, "bad_user_id"]);
      }
      expect(state.rpcCalls).toEqual([]);
    });
  }
});

describe("W2b grant → admin_grant_signup_bonus [T2.18 grant_call]", () => {
  it("passes the dialog's fields as typed and the SESSION admin id (never one from the body); overrideCap only when it is literally true", async () => {
    state.rpcResult = { data: { granted: true, points: 300, ledger_id: `signup_${USER_ID}`, over_cap: false }, error: null };
    await grant({ adminId: "33333333-3333-4333-8333-333333333333", reasonCode: "other", note: "  حساب قديم  ", overrideCap: "true",
      overrideReason: " ضغط اليوم ", ackWarnings: ["test", 5, null, "excluded"] });
    expect(state.rpcCalls).toEqual([{ fn: "admin_grant_signup_bonus", args: {
      p_admin_id: ADMIN.id, p_user_id: USER_ID, p_reason_code: "other", p_note: "حساب قديم", p_request_id: REQ,
      p_override_cap: false, p_override_reason: "ضغط اليوم", p_ack_warnings: ["test", "excluded"] } }]);
    await grant({ overrideCap: true, overrideReason: "ضغط اليوم" });
    expect(state.rpcCalls[1].args.p_override_cap).toBe(true);
  });

  it("success: 200 with the UI-SPEC 3.5 text, points from the database, one audit line «منحة ترحيب»; the response has only the allowed keys", async () => {
    state.rpcResult = { data: { granted: true, points: 300, ledger_id: `signup_${USER_ID}`, over_cap: true }, error: null };
    const { status, body } = await read(await grant());
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, reason: "granted", points: 300, messageAr: "تم منح ٣٠٠ نقطة بنجاح وإدراج إيميل الترحيب في قائمة الإرسال." });
    expect(state.audits).toHaveLength(1);
    expect(state.audits[0]).toMatchObject({ actor_id: ADMIN.id, action: "setting", target_type: "user", target_id: USER_ID });
    expect(JSON.stringify(state.audits[0])).toContain("منحة ترحيب");
  });

  it("a double click replays: the same id answers the stored result again, 200, and the audit is NOT written twice", async () => {
    state.rpcResult = { data: { granted: true, points: 300, ledger_id: `signup_${USER_ID}`, over_cap: false, replay: true }, error: null };
    const { status, body } = await read(await grant());
    expect([status, body.ok, body.reason, body.points]).toEqual([200, true, "replay", 300]);
    expect(state.audits).toEqual([]);
  });

  // UI-SPEC 3.5, the rows verbatim; the rest are this PR's plain wording (Designer may replace).
  const GRANT_REFUSALS: Array<[string, Record<string, unknown>, number, string]> = [
    ["disabled", { reason: "disabled" }, 400, "منحة الترحيب متوقفة حاليًا من الإعدادات، ولا يمكن تجاوز هذا الإيقاف."],
    ["paid_account", { reason: "paid_account" }, 400, "هذا الحساب سبق له الشحن، ولا تنطبق عليه منحة الترحيب. يمكنك استخدام «إضافة نقط يدويًا»."],
    ["already_granted", { reason: "already_granted" }, 400, "سبق أن حصل هذا الحساب على منحة الترحيب من قبل، ولا يمكن منحها مرتين."],
    ["already_claimed", { reason: "already_claimed" }, 400, "سبق أن حصل هذا الحساب على منحة الترحيب من قبل، ولا يمكن منحها مرتين."],
    ["daily_cap", { reason: "daily_cap" }, 400, "وصلت منح اليوم للحد الأقصى (١٠/١٠). فعّل خيار «تجاوز الحد اليومي» واكتب السبب للمتابعة."],
    ["guest_or_internal", { reason: "guest_or_internal" }, 400, "هذا حساب داخلي أو حساب ضيف، ولا تنطبق عليه منحة الترحيب."],
    ["needs_ack test", { reason: "needs_ack", warning: "test" }, 400, "هذا الحساب مصنّف «حساب تجريبي». أقرّ بالتحذير لتأكيد المنح."],
    ["needs_ack excluded", { reason: "needs_ack", warning: "excluded" }, 400, "هذا الحساب مصنّف «حساب في قائمة الاستبعاد». أقرّ بالتحذير لتأكيد المنح."],
    ["override_reason_required", { reason: "override_reason_required" }, 400, "اكتب سبب تجاوز الحد اليومي (٣ أحرف على الأقل، وأقصاه ٢٠٠ حرف)."],
    ["bad_note", { reason: "bad_note" }, 400, "الملاحظة إلزامية عند اختيار «أخرى» (٣ أحرف على الأقل)، وأقصاها ٢٠٠ حرف."],
    ["bad_reason", { reason: "bad_reason" }, 400, "اختر السبب من القائمة."],
    ["request_id_conflict", { reason: "request_id_conflict" }, 409, "معرّف الطلب مستخدم من قبل لعملية مختلفة. أغلق النافذة وافتحها من جديد."],
    ["no_user", { reason: "no_user" }, 400, "تعذر العثور على الحساب."],
    ["grant_error", { reason: "grant_error" }, 400, "تعذر منح النقاط الآن. لم تُسجَّل أي نقاط."],
    ["an unknown reason", { reason: "something_new" }, 400, "تعذر منح النقاط الآن. لم تُسجَّل أي نقاط."],
    ["a prototype key is not a known reason", { reason: "constructor" }, 400, "تعذر منح النقاط الآن. لم تُسجَّل أي نقاط."],
  ];
  for (const [name, data, status, messageAr] of GRANT_REFUSALS) {
    it(`refusal ${name} → ${status} with its message, no audit [reason_map]`, async () => {
      state.rpcResult = { data: { granted: false, ...data }, error: null };
      const r = await read(await grant());
      const reason = name.startsWith("an unknown") || name.startsWith("a prototype") ? "other" : data.reason;
      expect([r.status, r.body]).toEqual([status, { ok: false, reason, messageAr, points: null }]);
      expect(state.audits).toEqual([]);
    });
  }

  it("the function not applied yet → 503; any other database error → 500; neither writes an audit", async () => {
    state.rpcResult = { data: null, error: { code: "PGRST202", message: "Could not find the function public.admin_grant_signup_bonus in the schema cache" } };
    expect((await read(await grant())).status).toBe(503);
    state.rpcResult = { data: null, error: { code: "57014", message: "canceling statement" } };
    const r = await read(await grant());
    expect([r.status, r.body.reason]).toEqual([500, "failed"]);
    expect(state.audits).toEqual([]);
  });
});

describe("W2b manual add → admin_manual_add_atomic [T2.18 manual_call]", () => {
  it("points go through parseManualAddPoints (Arabic digits accepted); the typed number goes on as typed and the route never compares it", async () => {
    state.rpcResult = { data: { success: false, error: "typed_mismatch" }, error: null };
    await add({ points: "١٠٠١", typedPoints: "١٠٠٢", note: " تعديل " });
    expect(state.rpcCalls).toEqual([{ fn: "admin_manual_add_atomic", args: {
      p_admin_id: ADMIN.id, p_user_id: USER_ID, p_points: 1001, p_reason_code: "order_compensation", p_note: "تعديل", p_request_id: REQ, p_typed_points: 1002 } }]);
    await add({ points: 1000 });
    expect(state.rpcCalls[1].args.p_typed_points).toBeNull();
    await add({ points: 1001, typedPoints: 1001 });
    expect(state.rpcCalls[2].args.p_typed_points).toBe(1001);
  });

  it("bad points → 400 invalid_amount before the database (0, negative, fraction, text, over the max)", async () => {
    for (const points of [0, -5, 1.5, "abc", 100001, null]) {
      const r = await read(await add({ points }));
      expect([r.status, r.body.reason]).toEqual([400, "invalid_amount"]);
    }
    expect(state.rpcCalls).toEqual([]);
  });

  it("parseTypedPoints: only the number itself matches; separators, signs, fractions, exponents and leading zeros become null [CTO 512fcdd8 #2]", () => {
    const accepted: Array<[unknown, number]> = [["1500", 1500], ["١٥٠٠ ", 1500], ["  1500  ", 1500], ["\t١٥٠٠\n", 1500], ["۱۵۰۰", 1500], [1500, 1500]];
    const refused: unknown[] = ["1,500", "١٬٥٠٠", "1 500", "1500.5", "1500.0", "١٥٠٠٫٥", "+1500", "-1500", "1e3", "0x5dc", "01500", "0", "", "   ",
      "1500 نقطة", "ألف وخمسمية", "1234567890", 1500.5, -1500, 0, Number.NaN, true, null, undefined, [1500], { v: 1500 }];
    expect(accepted.map(([raw]) => parseTypedPoints(raw))).toEqual(accepted.map(([, n]) => n));
    expect(refused.map((raw) => parseTypedPoints(raw))).toEqual(refused.map(() => null));
  });

  for (const typedPoints of [undefined, "", "   ", "ألف وواحد", "1,001", "+1001", "1001.0"]) {
    it(`over 1000 with typedPoints ${JSON.stringify(typedPoints)}: the route sends null, the database refuses typed_mismatch, no points, no audit [CTO 512fcdd8 #1]`, async () => {
      state.rpcResult = { data: { success: false, error: "typed_mismatch" }, error: null };
      const r = await read(await add({ points: 1001, typedPoints }));
      expect(state.rpcCalls).toHaveLength(1);
      expect(state.rpcCalls[0].args).toMatchObject({ p_points: 1001, p_typed_points: null });
      expect([r.status, r.body]).toEqual([400, { ok: false, reason: "typed_mismatch", points: null,
        messageAr: "الرقم المكتوب لا يطابق عدد النقاط المطلوب إضافته؛ راجع الرقم وأعد المحاولة." }]);
      expect(r.body).not.toHaveProperty("balance");
      expect(state.audits).toEqual([]);
    });
  }

  it("success: 200, the UI-SPEC 3.5 text with the amount, the balance, one audit line «إضافة نقط يدوية»; only the allowed keys", async () => {
    state.rpcResult = { data: { success: true, already_granted: false, points: 1500, balance: 1800, ledger_id: `adm_${REQ}` }, error: null };
    const { status, body } = await read(await add({ points: 1500, typedPoints: "1500" }));
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, reason: "added", points: 1500, balance: 1800, messageAr: "تمت إضافة ١٥٠٠ نقطة إلى رصيد المستخدم بنجاح." });
    expect(state.audits).toHaveLength(1);
    expect(JSON.stringify(state.audits[0])).toContain("إضافة نقط يدوية");
  });

  it("a replay of the same id: 200 replay, no second audit", async () => {
    state.rpcResult = { data: { success: true, already_granted: false, points: 300, balance: 600, ledger_id: `adm_${REQ}`, replay: true }, error: null };
    const r = await read(await add());
    expect([r.status, r.body.reason, r.body.balance]).toEqual([200, "replay", 600]);
    expect(state.audits).toEqual([]);
  });

  const ADD_REFUSALS: Array<[string, number, string]> = [
    ["typed_mismatch", 400, "الرقم المكتوب لا يطابق عدد النقاط المطلوب إضافته؛ راجع الرقم وأعد المحاولة."],
    ["request_id_conflict", 409, "معرّف الطلب مستخدم من قبل لعملية مختلفة. أغلق النافذة وافتحها من جديد."],
    ["invalid_request_id", 400, "معرّف الطلب غير صالح. أغلق النافذة وافتحها من جديد."],
    ["bad_reason", 400, "اختر السبب من القائمة."],
    ["invalid_note", 400, "اكتب ملاحظة الإضافة (٣ أحرف على الأقل، وأقصاها ٢٠٠ حرف)."],
    ["invalid_amount", 400, "عدد النقاط يجب أن يكون رقمًا صحيحًا موجبًا."],
    ["user_not_found", 400, "تعذر العثور على الحساب."],
    ["something_new", 400, "تعذرت إضافة النقاط الآن. لم تُسجَّل أي نقاط."],
  ];
  for (const [error, status, messageAr] of ADD_REFUSALS) {
    it(`refusal ${error} → ${status} with its message, no audit [reason_map]`, async () => {
      state.rpcResult = { data: { success: false, error, error_ar: "نص قاعدة البيانات" }, error: null };
      const r = await read(await add({ points: 1001, typedPoints: 1000 }));
      expect([r.status, r.body]).toEqual([status, { ok: false, reason: error === "something_new" ? "other" : error, messageAr, points: null }]);
      expect(state.audits).toEqual([]);
    });
  }
});

describe("W2b fix1: the session admin id and ONE number rule for both manual-add fields [HoCR G2 P2-1..P2-3]", () => {
  /** Stand-in for admin_manual_add_atomic's typed_mismatch branch (W2a SQL): above 1000 the typed number must equal the points exactly. */
  const sqlTypedRule = (_fn: string, args: any) =>
    args.p_points > 1000 && args.p_typed_points !== args.p_points
      ? { data: { success: false, error: "typed_mismatch" }, error: null }
      : { data: { success: true, already_granted: false, points: args.p_points, balance: args.p_points + 300, ledger_id: `adm_${REQ}` }, error: null };

  it("P2-1: manual add ignores an adminId in the body; the SESSION admin id goes to SQL", async () => {
    state.rpcResult = { data: { success: true, points: 300, balance: 600, ledger_id: `adm_${REQ}` }, error: null };
    await add({ adminId: "33333333-3333-4333-8333-333333333333" });
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0].args.p_admin_id).toBe(ADMIN.id);
  });

  // Written with \u escapes ON PURPOSE: U+200F/U+061C are invisible. Forms: ASCII, Arabic-Indic, Persian, full-width, RLM before, ALM after, spaces.
  const SAME_1500 = ["1500", "\u0661\u0665\u0660\u0660", "\u06f1\u06f5\u06f0\u06f0", "\uff11\uff15\uff10\uff10", "\u200f1500", "1500\u061c", " 1500 "];
  for (const form of SAME_1500) {
    it(`must-pass ${JSON.stringify(form)}: 1500 in both fields; points + the same typed form reach SQL as 1500/1500 and are added`, async () => {
      expect([parseManualAddPoints(form), parseTypedPoints(form)]).toEqual([1500, 1500]);
      state.rpcImpl = sqlTypedRule;
      const r = await read(await add({ points: form, typedPoints: form }));
      expect(state.rpcCalls).toHaveLength(1);
      expect(state.rpcCalls[0].args).toMatchObject({ p_points: 1500, p_typed_points: 1500 });
      expect([r.status, r.body.ok, r.body.reason, r.body.points]).toEqual([200, true, "added", 1500]);
      expect(state.audits).toHaveLength(1);
    });
  }

  it("other invisible marks (LRM, ZWSP, ZWJ, BOM, LRE/PDF, FSI/PDI, soft hyphen) are stripped in both fields", () => {
    for (const form of ["\u200e1500", "15\u200b00", "\u200d1500", "\ufeff1500", "\u202a1500\u202c", "\u20681500\u2069", "1\u00ad500"]) {
      expect([form, parseManualAddPoints(form), parseTypedPoints(form)]).toEqual([form, 1500, 1500]);
    }
  });

  it("leading zero: ONE rule, refused in BOTH fields (points 400 invalid_amount; typed null → SQL typed_mismatch)", async () => {
    for (const form of ["01500", "\u0660\u0661\u0665\u0660\u0660", "\u200f01500"]) {
      expect([parseManualAddPoints(form), parseTypedPoints(form)]).toEqual([null, null]);
    }
    state.rpcImpl = sqlTypedRule;
    const p = await read(await add({ points: "01500", typedPoints: "01500" }));
    expect([p.status, p.body.reason]).toEqual([400, "invalid_amount"]);
    expect(state.rpcCalls).toEqual([]);
    const t = await read(await add({ points: 1500, typedPoints: "01500" }));
    expect(state.rpcCalls[0].args).toMatchObject({ p_points: 1500, p_typed_points: null });
    expect([t.status, t.body.reason]).toEqual([400, "typed_mismatch"]);
    expect(state.audits).toEqual([]);
  });

  const COUNTER = ["1,500", "1500.5", "+1500", "-1500", "1e3", "15 00", "", "abc", "ألف وخمسمية", "\u0661\u066c\u0665\u0660\u0660"];
  for (const form of COUNTER) {
    it(`counter ${JSON.stringify(form)}: refused in both fields; as points 400 before SQL, as typed (points 1500) SQL gets null → typed_mismatch; no grant, no audit`, async () => {
      expect([parseManualAddPoints(form), parseTypedPoints(form)]).toEqual([null, null]);
      state.rpcImpl = sqlTypedRule;
      const p = await read(await add({ points: form, typedPoints: "1500" }));
      expect([p.status, p.body.ok, p.body.reason]).toEqual([400, false, "invalid_amount"]);
      expect(state.rpcCalls).toEqual([]);
      const t = await read(await add({ points: "1500", typedPoints: form }));
      expect(state.rpcCalls[0].args).toMatchObject({ p_points: 1500, p_typed_points: null });
      expect([t.status, t.body.ok, t.body.reason, t.body.points]).toEqual([400, false, "typed_mismatch", null]);
      expect(state.audits).toEqual([]);
    });
  }

  it("a typed number 1 off (1501 / 1499, any digit form) reaches SQL as typed and is refused typed_mismatch; no audit", async () => {
    state.rpcImpl = sqlTypedRule;
    for (const typedPoints of ["1501", "\u0661\u0664\u0669\u0669", "\u200f1501"]) {
      const r = await read(await add({ points: "1500", typedPoints }));
      expect([r.status, r.body.reason]).toEqual([400, "typed_mismatch"]);
    }
    expect(state.rpcCalls.map((c) => c.args.p_typed_points)).toEqual([1501, 1499, 1501]);
    expect(state.audits).toEqual([]);
  });

  it("over 1000 with typedPoints missing: SQL gets null and refuses; no audit", async () => {
    state.rpcImpl = sqlTypedRule;
    const r = await read(await add({ points: "\u06f1\u06f5\u06f0\u06f0" }));
    expect(state.rpcCalls[0].args).toMatchObject({ p_points: 1500, p_typed_points: null });
    expect([r.status, r.body.reason]).toEqual([400, "typed_mismatch"]);
    expect(state.audits).toEqual([]);
  });

  it("points bounds keep the old max: 100000 accepted, 100001 refused, in every digit form", () => {
    expect([parseManualAddPoints("100000"), parseManualAddPoints("\u06f1\u06f0\u06f0\u06f0\u06f0\u06f1"), parseManualAddPoints(100001)]).toEqual([100000, null, null]);
  });
});

describe("W2b no e-mail address leaves the server [T2.18 no_email]", () => {
  const LEAKY = "victim.person@gmail.com";
  const cases: Array<[string, () => Promise<Response>, { data: any; error: any }]> = [
    ["grant success with extra fields", grant, { data: { granted: true, points: 300, ledger_id: `signup_${USER_ID}`, email: LEAKY, note: LEAKY }, error: null }],
    ["grant refusal with an address in the reason", grant, { data: { granted: false, reason: `paid ${LEAKY}`, email: LEAKY }, error: null }],
    ["grant database error naming an address", grant, { data: null, error: { code: "P0001", message: `duplicate for ${LEAKY}`, details: LEAKY } }],
    ["grant error with an address as its code", grant, { data: null, error: { code: LEAKY, message: LEAKY } }],
    ["add success with extra fields", add, { data: { success: true, points: 300, balance: 600, note: LEAKY, email: LEAKY, ledger_id: "adm_x" }, error: null }],
    ["add refusal with an address", add, { data: { success: false, error: `x ${LEAKY}`, error_ar: LEAKY }, error: null }],
    ["add database error naming an address", add, { data: null, error: { code: "23505", message: LEAKY, hint: LEAKY } }],
  ];
  for (const [name, call, result] of cases) {
    it(`${name}: no '@' in the response body or any log line; the body has only {ok, reason, messageAr, points, balance?}`, async () => {
      state.rpcResult = result;
      const { body, text } = await read(await call());
      expect(text).not.toContain("@");
      for (const line of logs) expect(line).not.toContain("@");
      expect(Object.keys(body).every((k) => ALLOWED_KEYS.includes(k))).toBe(true);
      expect(logs.length).toBeGreaterThan(0);
    });
  }
  it("the log lines are fixed codes: «[money:admin_<action>] reason=<known code|other>» or «code=<SQLSTATE|unknown>»", async () => {
    state.rpcResult = { data: { granted: false, reason: "paid_account" }, error: null };
    await grant();
    state.rpcResult = { data: { granted: false, reason: `weird ${LEAKY}` }, error: null };
    await grant();
    state.rpcResult = { data: null, error: { code: "23505", message: LEAKY } };
    await add();
    expect(logs).toEqual(["[money:admin_welcome_grant] reason=paid_account", "[money:admin_welcome_grant] reason=other", "[money:admin_manual_add_failed] code=23505"]);
  });
});
