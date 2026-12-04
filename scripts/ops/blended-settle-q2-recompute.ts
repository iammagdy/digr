/**
 * DT-20261203-blended-settle (D-0429), Q2: the settled mixed missions from before the delivery receipts (no per-stage counts in the database). READ-ONLY operator script, run by the CTO only.
 *
 * For each mission id given, it reads the mission's stored plan and job (SELECT only) and the mission's delivered workbook from storage (download only), counts the delivered rows of each stage, and computes
 * with the real functions (stageWeights.ts) what the per-stage settlement would have charged. It prints ONE CSV line per mission and nothing else: mission_id, charged, fair, over_points. No name, e-mail,
 * user id, file content or key is printed or written anywhere.
 *
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx tsx scripts/ops/blended-settle-q2-recompute.ts <mission id> [<mission id> …]
 *   (or --ids-file <path>, one id per line)
 *
 * `fair` is the per-stage charge (never above what was charged under the one unit). When the file shows rows that were delivered but not billed (people without the asked contact), the split of those rows
 * between the stages is not in the workbook: they are taken from the cheapest contact stage first, so `fair` is an UPPER bound and `over_points` a LOWER bound; both are then written with «<=» / «>=».
 * A mission that cannot be computed (no workbook, a stage not found in it, two delivered stages with the same title (ambiguous: skipped, never guessed), a card with one delivered stage, an estimated people group or a price from before the one rule) prints empty fair / over_points;
 * the reasons are counted on stderr (no id there).
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import { AGENT_BUCKET } from "../../src/lib/agentMission/constants";
import type { PricedPlan } from "../../src/lib/agentMission/plan";
import { SUMMARY_SHEET_AR } from "../../src/lib/modelPlanner/missionWorkbook";
import { planStageWeights, weightedSettlementCharge, type StageWeights } from "../../src/lib/agentMission/stageWeights";

export type Recompute =
  | { ok: true; charged: number; fair: number; over: number; bound: boolean }
  | { ok: false; charged: number | null; reason: "no_weights" | "no_workbook" | "stage_not_in_workbook" | "ambiguous_stage_titles" | "billed_above_file" | "unbilled_not_placeable" | "no_job" };

/**
 * The delivered rows of each delivered stage, read from the workbook's first sheet (one row per stage: title, sheet, count) or, failing that, one data sheet per delivered stage in plan order.
 * "ambiguous" (the mission is skipped, never guessed): two delivered stages share a title, or the summary lists a delivered stage's title twice.
 */
export async function stageCountsFromWorkbook(xlsx: Buffer, plan: Pick<PricedPlan, "stages">): Promise<Record<string, number> | "ambiguous" | null> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(xlsx as unknown as ArrayBuffer); } catch { return null; }
  const delivered = plan.stages.filter((stage) => stage.deliver);
  if (new Set(delivered.map((stage) => stage.title_ar)).size !== delivered.length) return "ambiguous";
  const summary = wb.worksheets[0]?.name === SUMMARY_SHEET_AR ? wb.worksheets[0] : undefined;
  if (summary) {
    const byTitle = new Map<string, number>();
    const seen = new Map<string, number>();
    summary.eachRow((row) => {
      const title = row.getCell(1).value;
      const count = row.getCell(3).value;
      if (!(typeof title === "string" && typeof count === "number" && Number.isInteger(count) && count >= 0)) return;
      // a stage row (title, sheet, a whole count); the later sections of the sheet repeat titles without a count
      seen.set(title, (seen.get(title) ?? 0) + 1);
      if (!byTitle.has(title)) byTitle.set(title, count);
    });
    if (delivered.some((stage) => (seen.get(stage.title_ar) ?? 0) > 1)) return "ambiguous";
    if (delivered.every((stage) => byTitle.has(stage.title_ar))) return Object.fromEntries(delivered.map((stage) => [stage.key, byTitle.get(stage.title_ar)!]));
  }
  const data = wb.worksheets.slice(summary ? 1 : 0);
  if (data.length !== delivered.length) return null;
  return Object.fromEntries(delivered.map((stage, i) => {
    let rows = 0;
    data[i].eachRow({ includeEmpty: false }, (row, n) => { if (n > 1 && row.hasValues) rows += 1; });
    return [stage.key, rows];
  }));
}

/** The per-stage charge of one settled mission. `billed` is the job's delivered_units (the billable rows the one unit was charged on). */
export function recompute(plan: PricedPlan, counts: Record<string, number> | "ambiguous" | null, job: { unit_price: number; reserved_credits: number; charged_credits: number; delivered_units: number }): Recompute {
  const charged = Number(job.charged_credits);
  const weights: StageWeights | null = planStageWeights(plan);
  if (!weights) return { ok: false, charged, reason: "no_weights" };
  if (counts === "ambiguous") return { ok: false, charged, reason: "ambiguous_stage_titles" };
  if (!counts) return { ok: false, charged, reason: "stage_not_in_workbook" };
  const billable: Record<string, number> = Object.fromEntries(Object.keys(weights).map((key) => [key, Math.max(0, Math.floor(counts[key] ?? 0))]));
  let gap = Object.values(billable).reduce((n, v) => n + v, 0) - Math.max(0, Math.floor(job.delivered_units));
  if (gap < 0) return { ok: false, charged, reason: "billed_above_file" };
  const bound = gap > 0;
  // rows delivered but not billed can only be people of a stage with person-level contact steps (no `level`): taken from the cheapest such stage first (the fair charge stays an upper bound)
  const contactStages = new Set((plan.contact_steps ?? []).filter((step) => (step as { level?: string }).level === undefined).map((step) => step.stage_key));
  for (const key of Object.keys(weights).filter((k) => contactStages.has(k)).sort((a, b) => weights[a].w - weights[b].w)) {
    const take = Math.min(gap, billable[key]);
    billable[key] -= take;
    gap -= take;
  }
  if (gap > 0) return { ok: false, charged, reason: "unbilled_not_placeable" };
  const fair = Math.min(charged, weightedSettlementCharge({ unitPricePoints: Number(job.unit_price), weights, billable, reservedPoints: Number(job.reserved_credits) }));
  return { ok: true, charged, fair, over: charged - fair, bound };
}

export function csvLine(missionId: string, r: Recompute): string {
  if (!r.ok) return `${missionId},${r.charged ?? ""},,`;
  return `${missionId},${r.charged},${r.bound ? "<=" : ""}${r.fair},${r.bound ? ">=" : ""}${r.over}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf("--ids-file");
  const ids = (at >= 0 ? readFileSync(args[at + 1], "utf8").split(/\s+/) : args).map((id) => id.trim()).filter((id) => /^[A-Za-z0-9_-]{3,80}$/.test(id));
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || ids.length === 0) {
    process.stderr.write("usage: SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx tsx scripts/ops/blended-settle-q2-recompute.ts <mission id>… | --ids-file <path>\n");
    process.exitCode = 2;
    return;
  }
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const reasons = new Map<string, number>();
  let total = 0;
  process.stdout.write("mission_id,charged,fair,over_points\n");
  for (const id of ids) {
    let result: Recompute;
    const mission = await client.from("missions").select("plan,job_id").eq("id", id).maybeSingle();
    const jobId = mission.data?.job_id as string | undefined;
    const job = jobId ? await client.from("jobs").select("unit_price,reserved_credits,charged_credits,delivered_units").eq("id", jobId).maybeSingle() : null;
    if (mission.error || !mission.data?.plan || !job || job.error || !job.data) result = { ok: false, charged: null, reason: "no_job" };
    else {
      const file = await client.storage.from(AGENT_BUCKET).download(`${id}/result/result.xlsx`);
      const bytes = file.error || !file.data ? null : Buffer.from(await file.data.arrayBuffer());
      const plan = mission.data.plan as PricedPlan;
      result = bytes ? recompute(plan, await stageCountsFromWorkbook(bytes, plan), job.data as never) : { ok: false, charged: Number(job.data.charged_credits), reason: "no_workbook" };
    }
    if (!result.ok) reasons.set(result.reason, (reasons.get(result.reason) ?? 0) + 1);
    else total += result.over;
    process.stdout.write(`${csvLine(id, result)}\n`);
  }
  process.stderr.write(`missions=${ids.length} over_points_total=${total} not_computed=${[...reasons].map(([r, n]) => `${r}:${n}`).join(",") || "0"}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
