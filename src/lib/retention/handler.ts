import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "../server/cronAuth";
import { RETENTION_TIME_BUDGET_MS } from "./constants";
import type { RetentionDb } from "./db";
import { errorCodeOf, liveRequested, pageOf, retentionModeOf, runRetentionDryRun } from "./run";

/** The cron entry of the DRY-RUN retention job (D-0461). No query parameter is read; the body holds counts and codes only. */
export async function handleRetentionCron(req: NextRequest, makeDb: () => RetentionDb, env: Record<string, string | undefined> = process.env): Promise<NextResponse> {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ success: false, error: "غير مصرح. رمز الأمان الخاص بالمهام المجدولة غير صالح." }, { status: 401 });
  }
  try {
    if (retentionModeOf(env.RETENTION_MODE) === "off") return NextResponse.json({ success: true, mode: "off" });
    const counts = await runRetentionDryRun(makeDb(), {
      page: pageOf(env.RETENTION_PAGE),
      liveRequested: liveRequested(env.RETENTION_MODE),
      nowMs: Date.now(),
      budgetMs: RETENTION_TIME_BUDGET_MS,
    });
    return NextResponse.json({ success: true, mode: "dry_run", ...counts });
  } catch (e) {
    console.error("[retention] failed", errorCodeOf(e));
    return NextResponse.json({ success: false, error: "retention_failed" }, { status: 500 });
  }
}
