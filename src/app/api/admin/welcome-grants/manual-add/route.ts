import { NextRequest, NextResponse } from "next/server";
import { authenticateAdmin } from "../../../../../lib/server/adminAuth";
import { createAdminClient } from "../../../../../lib/supabase/server";
import { addPointsAsAdmin, parseManualAddPoints, parseTypedPoints, publicOutcome, REQUEST_ID, statusOf } from "../../../../../lib/server/adminWelcomeGrant";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (reason: string, messageAr: string) => NextResponse.json({ ok: false, reason, messageAr, points: null }, { status: 400 });

/**
 * W2b «إضافة نقط يدويًا» (UI-SPEC 3.2): any account, paying ones too, through admin_manual_add_atomic. It is not a welcome gift: no switch, no
 * daily cap. Points and the typed number go through ONE normalizer and ONE whole-number rule (parseAdminWholeNumber). Its >1000 check lives in SQL (typed_mismatch), and this route never compares it.
 * The requestId comes from the dialog. The server never invents one.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdmin(req);
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => ({}));
  const userId = typeof body?.userId === "string" ? body.userId : "";
  if (!UUID.test(userId)) return bad("bad_user_id", "معرّف الحساب غير صالح.");
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";
  if (!REQUEST_ID.test(requestId)) return bad("bad_request_id", "معرّف الطلب مفقود أو غير صالح. أغلق النافذة وافتحها من جديد.");
  const points = parseManualAddPoints(body?.points);
  if (points === null) return bad("invalid_amount", "عدد النقاط يجب أن يكون رقمًا صحيحًا موجبًا.");

  const outcome = await addPointsAsAdmin(createAdminClient(), {
    adminId: auth.ctx.adminId,
    userId,
    points,
    reasonCode: typeof body?.reasonCode === "string" ? body.reasonCode : "",
    note: typeof body?.note === "string" ? body.note.trim() : "",
    requestId,
    typedPoints: parseTypedPoints(body?.typedPoints),
  });
  if (outcome.ok && !outcome.replay) await auth.ctx.audit("setting", "إضافة نقط يدوية", userId, { targetType: "user", targetId: userId });
  return NextResponse.json(publicOutcome(outcome), { status: statusOf(outcome) });
}
