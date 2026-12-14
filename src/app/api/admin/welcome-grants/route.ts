import { NextRequest, NextResponse } from "next/server";
import { authenticateAdmin } from "../../../../lib/server/adminAuth";
import { createAdminClient } from "../../../../lib/supabase/server";
import { buildRows, capReset, claimsGrantedToday, computeCards, computeChips, filterRows, loadWorld, parseGrantFilter, publicRow, readBalancesFor } from "../../../../lib/server/welcomeGrants";

export const dynamic = "force-dynamic";

/**
 * The welcome-grant tab (DT-20261214-welcome-grant-admin / W1): cards, chips and one page of masked rows. READ ONLY: the admin is checked first (403 for anyone else),
 * the reads use the service client, nothing is written, and the answer carries no full e-mail address (and does not echo the search text).
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateAdmin(req);
  if (!auth.ok) return auth.response;
  const { filter, page, pageSize } = parseGrantFilter(req.nextUrl.searchParams);
  const now = Date.now();
  const client = createAdminClient();
  const world = await loadWorld(client, now);
  const rows = buildRows(world);
  const hit = filterRows(rows, filter, now);
  const slice = hit.slice((page - 1) * pageSize, page * pageSize);
  const balances = await readBalancesFor(client, slice.map((r) => r.id));
  return NextResponse.json({
    cards: computeCards(rows, world.settings.dailyCap, now, claimsGrantedToday(world.claims, now)),
    chips: computeChips(rows, filter, now),
    rows: slice.map((r) => publicRow(r, balances.get(r.id) ?? 0)),
    total: hit.length, page, pageSize,
    settings: world.settings, capReset: capReset(now), scanLimited: world.scanLimited, failed: world.failed,
  });
}
