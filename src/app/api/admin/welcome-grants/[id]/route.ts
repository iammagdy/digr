import { NextRequest, NextResponse } from "next/server";
import { authenticateAdmin } from "../../../../../lib/server/adminAuth";
import { createAdminClient } from "../../../../../lib/supabase/server";
import { buildRows, loadWorld, publicRow, readBalancesFor, scrubEmails } from "../../../../../lib/server/welcomeGrants";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEDGER_LIMIT = 50;

/** The drawer of one account: its status, its grant events and its newest ledger rows. READ ONLY, masked, e-mail text inside notes removed. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticateAdmin(req);
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "معرّف الحساب غير صالح." }, { status: 400 });
  const client = createAdminClient();
  const world = await loadWorld(client, Date.now(), { userId: id });
  const row = buildRows(world)[0];
  if (!row) return NextResponse.json({ error: "الحساب غير موجود." }, { status: 404 });
  const [{ data: ledger }, balances] = await Promise.all([
    client.from("credit_ledger").select("id,type,delta,note,created_at").eq("user_id", id).order("created_at", { ascending: false }).limit(LEDGER_LIMIT),
    readBalancesFor(client, [id]),
  ]);
  const all: any[] = Array.isArray(ledger) ? ledger : [];
  const events = world.events.filter((e) => e.user_id === id).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return NextResponse.json({
    row: publicRow(row, balances.get(id) ?? 0),
    events: events.map((e) => ({ reason: e.reason, source: e.source ?? null, detail: scrubEmails(e.detail), createdAt: e.created_at })),
    ledger: all.map((r) => ({ id: scrubEmails(r.id), type: r.type, delta: Number(r.delta) || 0, note: scrubEmails(r.note), createdAt: r.created_at })),
    settings: world.settings, failed: world.failed,
  });
}
