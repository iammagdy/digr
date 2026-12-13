import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/server";
import { verifyCronSecret } from "../../../../lib/server/cronAuth";
import { chatReminderModeOf, runChatReminders } from "../../../../lib/server/chatReminder";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The abandoned-chat reminder sweep (DT-20261213-trial-points part D). Called about every 30 minutes by pg_cron (owner step, see docs/diger-team/DT-20261213-trial-points/PR-D.md).
 * CHAT_REMINDER_MODE is off unless the owner sets «dry_run» (counts only) or «live». It reserves, charges, releases and grants nothing, and returns COUNTS only.
 */
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) return NextResponse.json({ success: false, error: "غير مصرح." }, { status: 401 });
  const mode = chatReminderModeOf(process.env.CHAT_REMINDER_MODE);
  if (mode === "off") return NextResponse.json({ success: true, mode }, { headers: { "Cache-Control": "no-store" } });
  try {
    const counts = await runChatReminders(createAdminClient(), { now: Date.now(), mode, siteUrl: process.env.NEXT_PUBLIC_SITE_URL });
    return NextResponse.json({ success: true, ...counts }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("[chat-reminder] failed");
    return NextResponse.json({ success: false, error: "failed" }, { status: 500 });
  }
}
