import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/server";
import { verifyCronSecret } from "../../../../lib/server/cronAuth";
import { runSignupBonusCron } from "../../../../lib/server/signupBonus";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The trial-points retry net (DT-20261213-trial-points PR-A2): the SQL sweep, then the admin alerts. Its own route, so the
 * watchdog's releases and its response stay exactly as they were. Scheduled by pg_cron every 15 minutes (owner step after
 * merge, like /api/cron/chat-reminder). Grants nothing itself: the SQL decides; returns counts only and never throws.
 */
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) return NextResponse.json({ success: false, error: "غير مصرح." }, { status: 401 });
  try {
    const result = await runSignupBonusCron(createAdminClient());
    return NextResponse.json({ success: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("[signup-bonus-cron] failed");
    return NextResponse.json({ success: false, error: "failed" }, { status: 500 });
  }
}
