import { NextRequest, NextResponse } from "next/server";
import { createServerSideClient, createAdminClient } from "@/lib/supabase/server";
import { calculateBalance } from "@/lib/supabase/ledger";
import { isEmailConfirmedByAuth, resolveTrustedEmailVerified } from "@/lib/server/trustedEmailVerification";
import { ensureSignupBonusOnDashboard } from "@/lib/server/signupBonus";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const supabase = await createServerSideClient();
    const authHeader = req.headers.get("authorization");
    let user = null;
    let bearerJwt: string | undefined;

    if (authHeader?.startsWith("Bearer ")) {
      bearerJwt = authHeader.substring(7).trim();
      const { data, error } = await supabase.auth.getUser(bearerJwt);
      if (!error && data?.user) {
        user = data.user;
      }
    } else {
      const { data, error } = await supabase.auth.getUser();
      if (!error && data?.user) {
        user = data.user;
      }
    }

    if (!user) {
      return NextResponse.json({ success: false, error: "غير مصرح" }, { status: 401 });
    }

    const adminClient = createAdminClient();
    // Trial grant retry (DT-20261213-trial-points): only when no grant row and no claim exist; bounded 2 s (the helper's default); skips a
    // suspended account (fresh check, fails closed); never blocks the balance.
    const signedIn = user;
    await ensureSignupBonusOnDashboard(adminClient, { id: signedIn.id, email: signedIn.email ?? null, confirmed: isEmailConfirmedByAuth(signedIn) }, {
      isConfirmed: () => resolveTrustedEmailVerified(supabase, signedIn, bearerJwt),
    }).catch(() => null);
    const balance = await calculateBalance(adminClient, user.id);

    return NextResponse.json({
      success: true,
      balance,
      userId: user.id,
    });
  } catch (err: any) {
    console.error("[api/wallet/balance] Error calculating balance:", err?.message || err);
    return NextResponse.json(
      { success: false, error: "تعذر احتساب الرصيد" },
      { status: 500 }
    );
  }
}
