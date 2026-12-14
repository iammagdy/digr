import { isMissingAtomicRpc } from "../../functions/shared/atomicRpc";
import { toArabicDigits } from "../arabicDigits";
import { foldDigits, stripInvisible } from "../arabicNormalize";
import { ADMIN_GRANT_MAX_POINTS } from "./adminCredit";

/**
 * DT-20261214-welcome-grant-admin W2b: the two admin money actions of the «منح الترحيب» tab, each ONE call to its W2a SQL function.
 * - grantWelcomeAsAdmin → admin_grant_signup_bonus: the 300-point welcome gift. The switch is never bypassed, a paying, internal or guest
 *   account is a hard refusal, and a full day passes only with an explicit override plus its reason (D-0631).
 * - addPointsAsAdmin → admin_manual_add_atomic: a manual add for any account. Above 1000 points the typed number must match, and SQL checks it.
 * The database checks the admin role again and owns every rule. Here each reason becomes the UI-SPEC 3.5 message. The log holds fixed codes
 * only (never an address, a note or a database message), and the outcome holds no e-mail and no ledger note.
 */

export const WELCOME_GRANT_REASONS = ["eligible_old_account", "signup_glitch", "admin_exception", "other"] as const;
export const MANUAL_ADD_REASONS = ["order_compensation", "special_welcome_gift", "balance_adjustment", "other"] as const;
export const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

export interface AdminMoneyOutcome {
  ok: boolean;
  reason: string;
  messageAr: string;
  points: number | null;
  balance?: number;
  replay?: boolean;
}

const UNAVAILABLE_AR = "منح الترحيب والإضافة اليدوية غير متاحين حاليًا لأن تحديث قاعدة البيانات لم يُطبَّق بعد.";
const GRANT_FAILED_AR = "تعذر منح النقاط الآن. لم تُسجَّل أي نقاط.";
const ADD_FAILED_AR = "تعذرت إضافة النقاط الآن. لم تُسجَّل أي نقاط.";

/** UI-SPEC 3.5 (rows quoted verbatim) and, for the reasons 3.5 does not name, plain admin wording (Designer may replace; no slot changes). */
const SHARED_AR: Record<string, string> = {
  not_admin: "هذا الإجراء مخصص للمسؤولين فقط.",
  bad_request_id: "معرّف الطلب غير صالح. أغلق النافذة وافتحها من جديد.",
  request_id_conflict: "معرّف الطلب مستخدم من قبل لعملية مختلفة. أغلق النافذة وافتحها من جديد.",
  no_user: "تعذر العثور على الحساب.",
  bad_reason: "اختر السبب من القائمة.",
};

const GRANT_AR: Record<string, string> = {
  ...SHARED_AR,
  disabled: "منحة الترحيب متوقفة حاليًا من الإعدادات، ولا يمكن تجاوز هذا الإيقاف.",
  paid_account: "هذا الحساب سبق له الشحن، ولا تنطبق عليه منحة الترحيب. يمكنك استخدام «إضافة نقط يدويًا».",
  already_granted: "سبق أن حصل هذا الحساب على منحة الترحيب من قبل، ولا يمكن منحها مرتين.",
  already_claimed: "سبق أن حصل هذا الحساب على منحة الترحيب من قبل، ولا يمكن منحها مرتين.",
  daily_cap: "وصلت منح اليوم للحد الأقصى (١٠/١٠). فعّل خيار «تجاوز الحد اليومي» واكتب السبب للمتابعة.",
  guest_or_internal: "هذا حساب داخلي أو حساب ضيف، ولا تنطبق عليه منحة الترحيب.",
  email_key_used: "هذا البريد حصل على منحة الترحيب من قبل على حساب آخر، ولا يمكن منحها مرتين.",
  disposable_domain: "بريد هذا الحساب من نطاق مؤقت، ولا تنطبق عليه منحة الترحيب.",
  unconfirmed: "هذا الحساب لم يؤكد بريده بعد، ولا تنطبق عليه منحة الترحيب قبل التأكيد.",
  suspended: "هذا الحساب موقوف، ولا يمكن منحه منحة الترحيب.",
  old_account: "هذا الحساب أقدم من بداية منحة الترحيب.",
  bad_note: "الملاحظة إلزامية عند اختيار «أخرى» (٣ أحرف على الأقل)، وأقصاها ٢٠٠ حرف.",
  override_reason_required: "اكتب سبب تجاوز الحد اليومي (٣ أحرف على الأقل، وأقصاه ٢٠٠ حرف).",
};

const ADD_AR: Record<string, string> = {
  ...SHARED_AR,
  invalid_request_id: SHARED_AR.bad_request_id,
  user_not_found: SHARED_AR.no_user,
  typed_mismatch: "الرقم المكتوب لا يطابق عدد النقاط المطلوب إضافته؛ راجع الرقم وأعد المحاولة.",
  invalid_amount: "عدد النقاط يجب أن يكون رقمًا صحيحًا موجبًا.",
  invalid_note: "اكتب ملاحظة الإضافة (٣ أحرف على الأقل، وأقصاها ٢٠٠ حرف).",
};

const WARNING_AR: Record<string, string> = { test: "حساب تجريبي", excluded: "حساب في قائمة الاستبعاد" };

/** Database codes this PR knows without an own message (they show the generic failure text). */
const GRANT_GENERIC = new Set(["needs_ack", "grant_error", "bad_source", "bad_list_hash"]);

/**
 * A reason from the database becomes a FIXED code: a known one as is, anything else "other". The raw text never reaches the response or
 * the log (it could carry an address). Own keys only, so "constructor" or "toString" stay "other" too.
 */
function fixedReason(raw: unknown, known: Record<string, string>, extra?: Set<string>): string {
  if (typeof raw !== "string") return "failed";
  return Object.prototype.hasOwnProperty.call(known, raw) || (extra?.has(raw) ?? false) ? raw : "other";
}

/** The log line: an action and a fixed code, nothing else. */
function logOutcome(action: "welcome_grant" | "manual_add", code: string): void {
  console.info(`[money:admin_${action}] reason=${code}`);
}
const errorCode = (error: any) => (/^[A-Z0-9]{5}$/.test(String(error?.code ?? "")) ? String(error.code) : "unknown");
const numberOr = (raw: unknown, fallback: number | null) => (Number.isFinite(Number(raw)) && raw !== null && raw !== "" ? Number(raw) : fallback);

/** Invisible marks that stripInvisible (U+200B-U+200F, U+202A-U+202E, U+2060-U+2069, U+FEFF, U+00AD) does not cover: the Arabic letter mark and the Mongolian vowel separator. */
const EXTRA_INVISIBLE = /[\u061C\u180E]/g;
const FULL_WIDTH_DIGIT = /[\uFF10-\uFF19]/g;

/**
 * W2b fix1 (HoCR G2 P2-2/P2-3): the ONE text normalizer of BOTH manual-add number fields (points and the typed confirmation). It removes the
 * invisible direction and zero-width marks that Arabic keyboards and copy-paste add, folds Arabic-Indic, Persian and full-width digits to
 * ASCII, and trims spaces around the text. Nothing else changes, so a separator, sign, dot or inner space stays and is refused later.
 */
export function normalizeAdminNumberText(raw: string): string {
  const visible = stripInvisible(raw).replace(EXTRA_INVISIBLE, "");
  return foldDigits(visible.replace(FULL_WIDTH_DIGIT, (d) => String(d.charCodeAt(0) - 0xff10))).trim();
}

/**
 * The ONE whole-number rule of both fields: after normalizeAdminNumberText, 1-9 digits with NO leading zero (so "01500" is refused in both
 * fields alike), or a JSON positive safe integer. Refused (null): "1,500", "1 500", "15 00", "1500.5", "+1500", "-1500", "1e3", "0x5dc",
 * "01500", "0", "", text, any other type.
 */
export function parseAdminWholeNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw !== "string") return null;
  const text = normalizeAdminNumberText(raw);
  return /^[1-9][0-9]{0,8}$/.test(text) ? Number(text) : null;
}

/** Manual-add points: the shared rule, then 1..ADMIN_GRANT_MAX_POINTS (the old /credit route keeps its own parseGrantPoints, unchanged). */
export function parseManualAddPoints(raw: unknown): number | null {
  const n = parseAdminWholeNumber(raw);
  return n !== null && n <= ADMIN_GRANT_MAX_POINTS ? n : null;
}

/** The number the admin typed again, or null: the same rule as the points. NO comparison here: the >1000 check lives in SQL (null there = typed_mismatch). */
export function parseTypedPoints(raw: unknown): number | null {
  return parseAdminWholeNumber(raw);
}

export async function grantWelcomeAsAdmin(
  adminClient: any,
  input: { adminId: string; userId: string; reasonCode: string; note: string; requestId: string; overrideCap: boolean; overrideReason: string; ackWarnings: string[] },
): Promise<AdminMoneyOutcome> {
  const { data, error } = await adminClient.rpc("admin_grant_signup_bonus", {
    p_admin_id: input.adminId,
    p_user_id: input.userId,
    p_reason_code: input.reasonCode,
    p_note: input.note || null,
    p_request_id: input.requestId,
    p_override_cap: input.overrideCap,
    p_override_reason: input.overrideReason || null,
    p_ack_warnings: input.ackWarnings,
  });
  if (error) {
    if (isMissingAtomicRpc(error, "admin_grant_signup_bonus")) {
      console.warn("[money:admin_welcome_grant_unavailable] migration not applied");
      return { ok: false, reason: "unavailable", messageAr: UNAVAILABLE_AR, points: null };
    }
    console.error(`[money:admin_welcome_grant_failed] code=${errorCode(error)}`);
    return { ok: false, reason: "failed", messageAr: GRANT_FAILED_AR, points: null };
  }
  if (data?.granted === true) {
    const points = numberOr(data.points, null);
    const replay = data.replay === true;
    logOutcome("welcome_grant", replay ? "replay" : "granted");
    return {
      ok: true, reason: replay ? "replay" : "granted", replay, points,
      messageAr: `تم منح ${toArabicDigits(points ?? 0)} نقطة بنجاح وإدراج إيميل الترحيب في قائمة الإرسال.`,
    };
  }
  const reason = fixedReason(data?.reason, GRANT_AR, GRANT_GENERIC);
  logOutcome("welcome_grant", reason);
  if (reason === "needs_ack") {
    const label = Object.prototype.hasOwnProperty.call(WARNING_AR, String(data?.warning)) ? WARNING_AR[String(data.warning)] : "حساب عليه تحذير";
    return { ok: false, reason, points: null, messageAr: `هذا الحساب مصنّف «${label}». أقرّ بالتحذير لتأكيد المنح.` };
  }
  return { ok: false, reason, points: null, messageAr: Object.prototype.hasOwnProperty.call(GRANT_AR, reason) ? GRANT_AR[reason] : GRANT_FAILED_AR };
}

export async function addPointsAsAdmin(
  adminClient: any,
  input: { adminId: string; userId: string; points: number; reasonCode: string; note: string; requestId: string; typedPoints: number | null },
): Promise<AdminMoneyOutcome> {
  const { data, error } = await adminClient.rpc("admin_manual_add_atomic", {
    p_admin_id: input.adminId,
    p_user_id: input.userId,
    p_points: input.points,
    p_reason_code: input.reasonCode,
    p_note: input.note,
    p_request_id: input.requestId,
    p_typed_points: input.typedPoints,
  });
  if (error) {
    if (isMissingAtomicRpc(error, "admin_manual_add_atomic")) {
      console.warn("[money:admin_manual_add_unavailable] migration not applied");
      return { ok: false, reason: "unavailable", messageAr: UNAVAILABLE_AR, points: null };
    }
    console.error(`[money:admin_manual_add_failed] code=${errorCode(error)}`);
    return { ok: false, reason: "failed", messageAr: ADD_FAILED_AR, points: null };
  }
  if (data?.success === true) {
    const points = numberOr(data.points, input.points) as number;
    const balance = numberOr(data.balance, null);
    const replay = data.replay === true;
    logOutcome("manual_add", replay ? "replay" : "added");
    return {
      ok: true, reason: replay ? "replay" : "added", replay, points, ...(balance === null ? {} : { balance }),
      messageAr: `تمت إضافة ${toArabicDigits(points)} نقطة إلى رصيد المستخدم بنجاح.`,
    };
  }
  const reason = fixedReason(data?.error, ADD_AR);
  logOutcome("manual_add", reason);
  return { ok: false, reason, points: null, messageAr: Object.prototype.hasOwnProperty.call(ADD_AR, reason) ? ADD_AR[reason] : ADD_FAILED_AR };
}

/**
 * W3a: the fixed code and message of one welcome-grant refusal, for the bulk report (the same rule and wording as the single grant).
 * `known` adds the bulk-only codes; anything else becomes "other" with the generic failure text.
 */
export function welcomeGrantRefusal(raw: unknown, known: Record<string, string> = {}): { reason: string; messageAr: string } {
  const all = { ...GRANT_AR, ...known };
  const reason = fixedReason(raw, all, GRANT_GENERIC);
  return { reason, messageAr: Object.prototype.hasOwnProperty.call(all, reason) ? all[reason] : GRANT_FAILED_AR };
}

/** HTTP status of an outcome: 403 not admin, 409 a used request id, 503 not applied, 500 a database failure, 400 any other refusal. */
export function statusOf(outcome: AdminMoneyOutcome): number {
  if (outcome.ok) return 200;
  if (outcome.reason === "not_admin") return 403;
  if (outcome.reason === "request_id_conflict") return 409;
  if (outcome.reason === "unavailable") return 503;
  if (outcome.reason === "failed") return 500;
  return 400;
}

/** The ONLY body a route returns: {ok, reason, messageAr, points, balance?}. No e-mail, no note, no ledger id. */
export function publicOutcome(outcome: AdminMoneyOutcome): { ok: boolean; reason: string; messageAr: string; points: number | null; balance?: number } {
  return { ok: outcome.ok, reason: outcome.reason, messageAr: outcome.messageAr, points: outcome.points,
    ...(outcome.balance === undefined ? {} : { balance: outcome.balance }) };
}
