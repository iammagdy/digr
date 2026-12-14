import { NextRequest, NextResponse } from "next/server";
import { authenticateAdmin } from "../../../../../../lib/server/adminAuth";
import { createAdminClient } from "../../../../../../lib/supabase/server";
import { publicOutcome, statusOf } from "../../../../../../lib/server/adminWelcomeGrant";
import { BULK_MAX, previewBulk } from "../../../../../../lib/server/adminWelcomeBulk";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (reason: string, messageAr: string) => NextResponse.json({ ok: false, reason, messageAr, points: null }, { status: 400 });

/**
 * W3a bulk preview (UI-SPEC 3.3, step 1): it never grants. It returns the eligible account ids (sorted), the skipped ones with a fixed reason,
 * the list hash for the copy step (P2-11) and whether it is confirmed. Ids and codes only: no address in the body.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdmin(req);
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => ({}));
  const raw: unknown[] = Array.isArray(body?.userIds) ? body.userIds : [];
  if (raw.length === 0) return bad("empty", "اختر حسابًا واحدًا على الأقل.");
  if (raw.length > BULK_MAX * 2) return bad("too_many", "الحد الأقصى ٥٠ حسابًا في المرة الواحدة.");
  if (!raw.every((x) => typeof x === "string" && UUID.test(x))) return bad("bad_user_id", "معرّف حساب غير صالح في القائمة.");

  const p = await previewBulk(createAdminClient(), { adminId: auth.ctx.adminId, userIds: raw as string[] });
  return NextResponse.json({
    ...publicOutcome(p),
    listHash: p.listHash, userIds: p.userIds, count: p.count, pointsEach: p.pointsEach, remainingToday: p.remainingToday,
    confirmed: p.confirmed, expiresAt: p.expiresAt, skipped: p.skipped,
  }, { status: p.ok ? 200 : statusOf(p) });
}
