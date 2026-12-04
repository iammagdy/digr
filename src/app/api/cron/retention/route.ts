import type { NextRequest } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/server";
import { retentionDb } from "../../../../lib/retention/db";
import { handleRetentionCron } from "../../../../lib/retention/handler";

// DT-retention-90-job (D-0460, D-0461): DRY RUN ONLY. Counts what a later, separately approved live job could delete; deletes nothing.
// Called once a day by the database scheduler (docs/proposals/retention-90/02_retention_cron.sql), like the long-job driver.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleRetentionCron(req, () => retentionDb(createAdminClient()));
}
