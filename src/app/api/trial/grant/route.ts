import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createServerSideClient } from "@/lib/supabase/server";
import { isEmailConfirmedByAuth } from "@/lib/server/trustedEmailVerification";
import { ensureSignupBonus } from "@/lib/server/signupBonus";
import { suspensionBlock } from "@/lib/server/accountSuspension";

export const dynamic = "force-dynamic";

/**
 * Called by /verify right after the e-mail is confirmed (DT-20261213-trial-points PR-A2). Reads NO body: the user is
 * the server session, the confirmation is read from the sign-in service (auth.admin.getUserById), the points come
 * from settings in SQL. A suspended account (or one whose ban cannot be checked) is never granted. Always 200 {ok:true}:
 * the reason is never shown (the dashboard and the cron retry anyway).
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = await createServerSideClient();
    const authHeader = req.headers.get("authorization");
    const bearer = authHeader?.startsWith("Bearer ") ? authHeader.substring(7).trim() : null;
    const { data } = bearer ? await supabase.auth.getUser(bearer) : await supabase.auth.getUser();
    const sessionUser = data?.user;
    if (sessionUser?.id) {
      const admin = createAdminClient();
      const found = await admin.auth.admin.getUserById(sessionUser.id).catch(() => null);
      const fresh = found?.data?.user ?? null;
      // A suspended account never receives points: asked fresh of the sign-in service, fails closed (no grant when unknown).
      const blocked = fresh && fresh.id === sessionUser.id ? await suspensionBlock(() => admin, fresh as { id: string; banned_until?: string | null }) : null;
      if (fresh && fresh.id === sessionUser.id && !blocked) {
        await ensureSignupBonus(admin, { id: fresh.id, email: fresh.email ?? null, confirmed: isEmailConfirmedByAuth(fresh) }, "verify");
      }
    }
  } catch (err: any) {
    console.error("[api/trial/grant] error:", err?.message || err);
  }
  return NextResponse.json({ ok: true });
}
