import { isMissingAtomicRpc } from "../../functions/shared/atomicRpc";
import { toArabicDigits } from "../arabicDigits";
import { type AdminMoneyOutcome, welcomeGrantRefusal } from "./adminWelcomeGrant";

/**
 * DT-20261214-welcome-grant-admin W3a: the bulk welcome gift for OLD accounts (UI-SPEC 3.3), on the W3a SQL functions.
 * - previewBulk → admin_bulk_preview: never grants. The eligible accounts (sorted), the skipped ones with a fixed reason, the list hash that
 *   Megz confirms (P2-11: the copy step), and whether that hash is confirmed already.
 * - runBulk → admin_bulk_start (unless resume), then ONE admin_bulk_grant_one per account, in the sorted order; each call is its own
 *   transaction. It stops at the first list-wide refusal and reports what it did not try.
 * The database owns every rule (admin, hash, confirmation, windows, eligibility, cap). Responses and logs carry ids, codes and counts only:
 * never an address, a note or a database message.
 */

export const BULK_MAX = 50;
export const LIST_HASH = /^[0-9a-f]{64}$/;

const UNAVAILABLE_AR = "المنح الجماعي غير متاح حاليًا لأن تحديث قاعدة البيانات لم يُطبَّق بعد.";
const FAILED_AR = "تعذر تنفيذ العملية الآن. لم تُسجَّل أي نقاط في هذه الخطوة.";

/** Bulk-only codes (plain admin wording; the Designer may replace it, no slot changes). The per-account codes reuse the single-grant text. */
const BULK_AR: Record<string, string> = {
  empty: "اختر حسابًا واحدًا على الأقل.",
  too_many: "الحد الأقصى ٥٠ حسابًا في المرة الواحدة.",
  no_start_date: "لم يُحدَّد تاريخ بداية منحة الترحيب بعد، فلا يمكن تحديد الحسابات القديمة.",
  none_eligible: "لا يوجد في القائمة حساب تنطبق عليه منحة الترحيب.",
  token_mismatch: "القائمة تغيّرت بعد المعاينة. اعمل معاينة جديدة.",
  token_expired: "انتهت صلاحية المعاينة أو بدأ تنفيذها من قبل. اعمل معاينة جديدة.",
  list_not_confirmed: "هذه القائمة لم تُعتمد بعد. انسخ بصمة القائمة وأرسلها للاعتماد، وبعد التأكيد اعمل معاينة جديدة.",
  not_in_list: "هذا الحساب ليس في القائمة المعتمدة.",
  new_account: "حساب جديد، تصله منحة الترحيب تلقائيًا.",
  excluded: "حساب في قائمة الاستبعاد.",
  needs_ack: "حساب عليه تحذير، ولا يُمنح ضمن المنح الجماعي.",
};

/** A refusal that holds for every account of the list: the run stops there. */
const STOP_REASONS = new Set([
  "not_admin", "token_mismatch", "token_expired", "list_not_confirmed", "disabled", "daily_cap", "bad_reason", "bad_note",
  "override_reason_required", "bad_list_hash", "failed", "unavailable",
]);

const refusal = (raw: unknown) => welcomeGrantRefusal(raw, BULK_AR);
const errorCode = (error: any) => (/^[A-Z0-9]{5}$/.test(String(error?.code ?? "")) ? String(error.code) : "unknown");
const num = (raw: unknown) => (raw !== null && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : 0);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (raw: unknown) => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && UUID.test(x)) : []);
/** The order SQL uses: distinct, lower case, sorted as text. */
export const sortedIds = (list: string[]) => [...new Set(list.map((x) => x.toLowerCase()))].sort();

function rpcFailure(action: "preview" | "start" | "run", fn: string, error: unknown): AdminMoneyOutcome {
  if (isMissingAtomicRpc(error, fn)) {
    console.warn(`[money:admin_bulk_${action}_unavailable] migration not applied`);
    return { ok: false, reason: "unavailable", messageAr: UNAVAILABLE_AR, points: null };
  }
  console.error(`[money:admin_bulk_${action}_failed] code=${errorCode(error)}`);
  return { ok: false, reason: "failed", messageAr: FAILED_AR, points: null };
}

export interface BulkPreview extends AdminMoneyOutcome {
  listHash: string | null;
  userIds: string[];
  count: number;
  pointsEach: number;
  remainingToday: number | null;
  confirmed: boolean;
  expiresAt: string | null;
  skipped: Array<{ userId: string; reason: string; messageAr: string }>;
}

export async function previewBulk(adminClient: any, input: { adminId: string; userIds: string[] }): Promise<BulkPreview> {
  const empty = { listHash: null, userIds: [], count: 0, pointsEach: 0, remainingToday: null, confirmed: false, expiresAt: null, skipped: [] };
  const { data, error } = await adminClient.rpc("admin_bulk_preview", { p_admin_id: input.adminId, p_user_ids: input.userIds });
  if (error) return { ...rpcFailure("preview", "admin_bulk_preview", error), ...empty };
  const skipped = (Array.isArray(data?.skipped) ? data.skipped : [])
    .filter((s: any) => typeof s?.user_id === "string" && UUID.test(s.user_id))
    .map((s: any) => ({ userId: s.user_id as string, ...refusal(s.reason) }));
  if (data?.ok !== true) {
    const r = refusal(data?.reason);
    console.info(`[money:admin_bulk_preview] reason=${r.reason} skipped=${skipped.length}`);
    return { ok: false, ...r, points: null, ...empty, skipped };
  }
  const listHash = typeof data.list_hash === "string" && LIST_HASH.test(data.list_hash) ? data.list_hash : null;
  const userIds = ids(data.user_ids);
  if (!listHash || userIds.length === 0) {
    console.error("[money:admin_bulk_preview_failed] code=bad_answer");
    return { ok: false, reason: "failed", messageAr: FAILED_AR, points: null, ...empty };
  }
  const count = num(data.count);
  const pointsEach = num(data.points_each);
  const total = num(data.total_points);
  console.info(`[money:admin_bulk_preview] reason=ok count=${count} skipped=${skipped.length} confirmed=${data.confirmed === true}`);
  return {
    ok: true, reason: "preview", points: total, listHash, userIds, count, pointsEach,
    remainingToday: data.remaining_today === null || data.remaining_today === undefined ? null : num(data.remaining_today),
    confirmed: data.confirmed === true,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : null,
    skipped,
    messageAr: `${toArabicDigits(count)} حساب تنطبق عليهم المنحة، بإجمالي ${toArabicDigits(total)} نقطة.`,
  };
}

export interface BulkRun extends AdminMoneyOutcome {
  granted: number;
  replayed: number;
  overCap: number;
  refused: Array<{ userId: string; reason: string; messageAr: string }>;
  notAttempted: number;
}

export async function runBulk(
  adminClient: any,
  input: { adminId: string; listHash: string; userIds: string[]; reasonCode: string; note: string; overrideCap: boolean; overrideReason: string; resume: boolean },
): Promise<BulkRun> {
  const list = sortedIds(input.userIds);
  const report = { granted: 0, replayed: 0, overCap: 0, refused: [] as BulkRun["refused"], notAttempted: list.length };
  const finish = (stop: AdminMoneyOutcome | null, points: number): BulkRun => {
    const reason = stop ? stop.reason : "done";
    console.info(`[money:admin_bulk_run] reason=${reason} granted=${report.granted} replayed=${report.replayed} over_cap=${report.overCap}`
      + ` refused=${report.refused.length} not_attempted=${report.notAttempted}`);
    if (stop) return { ...stop, points, ...report };
    return {
      ok: true, reason, points, ...report,
      messageAr: `تم منح ${toArabicDigits(report.granted + report.replayed)} حساب، وتعذر منح ${toArabicDigits(report.refused.length)}.`,
    };
  };

  if (!input.resume) {
    const { data, error } = await adminClient.rpc("admin_bulk_start", { p_admin_id: input.adminId, p_list_hash: input.listHash, p_user_ids: list });
    if (error) return finish(rpcFailure("start", "admin_bulk_start", error), 0);
    if (data?.ok !== true) return finish({ ok: false, ...refusal(data?.reason), points: null }, 0);
  }

  let points = 0;
  for (const userId of list) {
    const { data, error } = await adminClient.rpc("admin_bulk_grant_one", {
      p_admin_id: input.adminId,
      p_list_hash: input.listHash,
      p_user_ids: list,
      p_user_id: userId,
      p_reason_code: input.reasonCode,
      p_note: input.note || null,
      p_override_cap: input.overrideCap,
      p_override_reason: input.overrideReason || null,
    });
    if (error) return finish(rpcFailure("run", "admin_bulk_grant_one", error), points);
    report.notAttempted -= 1;
    if (data?.granted === true) {
      if (data.replay === true) report.replayed += 1;
      else {
        report.granted += 1;
        points += num(data.points);
      }
      if (data.over_cap === true) report.overCap += 1;
      continue;
    }
    const r = refusal(data?.reason);
    if (STOP_REASONS.has(r.reason)) {
      report.notAttempted += 1; // this account was refused for a list-wide reason: it can still be granted by a later run
      return finish({ ok: false, ...r, points: null }, points);
    }
    report.refused.push({ userId, ...r });
  }
  return finish(null, points);
}
