import { NextRequest, NextResponse } from "next/server";
import { authenticateAdmin } from "../../../../../lib/server/adminAuth";
import { createAdminClient } from "../../../../../lib/supabase/server";
import { grantWelcomeAsAdmin, publicOutcome, REQUEST_ID, statusOf } from "../../../../../lib/server/adminWelcomeGrant";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (reason: string, messageAr: string) => NextResponse.json({ ok: false, reason, messageAr, points: null }, { status: 400 });

/**
 * W2b «منح ٣٠٠ نقطة» (UI-SPEC 3.1): one welcome gift through admin_grant_signup_bonus. The route checks the admin; the database checks it again
 * and owns every rule (switch, paying, internal/guest, already granted, the daily cap and its override). The dialog makes the requestId once per
 * open, and the server NEVER invents one, so a double click replays the same grant.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdmin(req);
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => ({}));
  const userId = typeof body?.userId === "string" ? body.userId : "";
  if (!UUID.test(userId)) return bad("bad_user_id", "معرّف الحساب غير صالح.");
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";
  if (!REQUEST_ID.test(requestId)) return bad("bad_request_id", "معرّف الطلب مفقود أو غير صالح. أغلق النافذة وافتحها من جديد.");
  const ackWarnings = Array.isArray(body?.ackWarnings) ? body.ackWarnings.filter((w: unknown): w is string => typeof w === "string").slice(0, 5) : [];

  const outcome = await grantWelcomeAsAdmin(createAdminClient(), {
    adminId: auth.ctx.adminId,
    userId,
    reasonCode: typeof body?.reasonCode === "string" ? body.reasonCode : "",
    note: typeof body?.note === "string" ? body.note.trim() : "",
    requestId,
    overrideCap: body?.overrideCap === true,
    overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason.trim() : "",
    ackWarnings,
  });
  if (outcome.ok && !outcome.replay) await auth.ctx.audit("setting", "منحة ترحيب", userId, { targetType: "user", targetId: userId });
  return NextResponse.json(publicOutcome(outcome), { status: statusOf(outcome) });
}
