import { NextRequest, NextResponse } from "next/server";
import { authenticateAdmin } from "../../../../../../lib/server/adminAuth";
import { createAdminClient } from "../../../../../../lib/supabase/server";
import { publicOutcome, statusOf } from "../../../../../../lib/server/adminWelcomeGrant";
import { BULK_MAX, LIST_HASH, runBulk } from "../../../../../../lib/server/adminWelcomeBulk";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (reason: string, messageAr: string) => NextResponse.json({ ok: false, reason, messageAr, points: null }, { status: 400 });

/**
 * W3a bulk run (UI-SPEC 3.3, step 2): admin_bulk_start, then ONE admin_bulk_grant_one per account in the sorted order. `resume: true` skips
 * the start, so the same token and ids re-run inside the 15-minute window replay the granted accounts and grant the rest (P2-7).
 * The body holds counts, ids and fixed codes only.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdmin(req);
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => ({}));
  const listHash = typeof body?.listHash === "string" ? body.listHash : "";
  if (!LIST_HASH.test(listHash)) return bad("token_mismatch", "القائمة تغيّرت بعد المعاينة. اعمل معاينة جديدة.");
  const raw: unknown[] = Array.isArray(body?.userIds) ? body.userIds : [];
  if (raw.length === 0 || raw.length > BULK_MAX || !raw.every((x) => typeof x === "string" && UUID.test(x))) {
    return bad("token_mismatch", "القائمة تغيّرت بعد المعاينة. اعمل معاينة جديدة.");
  }

  const r = await runBulk(createAdminClient(), {
    adminId: auth.ctx.adminId,
    listHash,
    userIds: raw as string[],
    reasonCode: typeof body?.reasonCode === "string" ? body.reasonCode : "",
    note: typeof body?.note === "string" ? body.note.trim() : "",
    overrideCap: body?.overrideCap === true,
    overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason.trim() : "",
    resume: body?.resume === true,
  });
  if (r.granted > 0) {
    await auth.ctx.audit("setting", `منحة ترحيب جماعية (${r.granted})`, listHash.slice(0, 12), { targetType: "bulk_list", targetId: listHash });
  }
  return NextResponse.json({
    ...publicOutcome(r),
    granted: r.granted, replayed: r.replayed, overCap: r.overCap, refused: r.refused, notAttempted: r.notAttempted,
  }, { status: r.ok ? 200 : statusOf(r) });
}
