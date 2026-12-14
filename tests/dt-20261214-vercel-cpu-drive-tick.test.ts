import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_IDLE_MS, MIN_IDLE_MS } from "../src/lib/server/driverLimits";
import { STALL_AFTER_MS } from "../src/lib/jobStall";
import { CHAIN_CAPABILITY_SLUG } from "../src/lib/multiProvider/routes";
import { jobNoticeId } from "../src/lib/server/jobNotices";
import { DRIVER_LIVE_WINDOW_MS } from "../src/lib/driverMode";

/**
 * DT-20261214-vercel-cpu part A: docs/ops/DT-20261214-drive-tick-v2.sql (the canonical SQL, applied by the CTO; proof of its behaviour: the PGlite run in the plan's handoff folder) decides in the DATABASE
 * whether /api/cron/drive has work. If the route's rules change and the SQL does not, the driver would stop picking something up: these tests fail first.
 */
const sql = readFileSync("docs/ops/DT-20261214-drive-tick-v2.sql", "utf8");
const route = readFileSync("src/app/api/cron/drive/route.ts", "utf8");
const secs = (ms: number) => ms / 1000;

describe("the SQL mirrors the route's constants", () => {
  it("resume window: idle at least MIN_IDLE_MS and at most MAX_IDLE_MS", () => {
    expect(sql).toContain(`j.updated_at > now() - interval '${MAX_IDLE_MS / 60000} minutes'`);
    expect(sql).toContain(`j.updated_at < now() - interval '${secs(MIN_IDLE_MS)} seconds'`);
    expect(route).toContain("MAX_IDLE_MS");
    expect(route).toContain("MIN_IDLE_MS");
  });
  it("stalled notice: STALL_AFTER_MS, the deterministic notice id, a customer, no live lease", () => {
    expect(sql).toContain(`j.updated_at < now() - interval '${STALL_AFTER_MS / 60000} minutes'`);
    const id = jobNoticeId("stalled", "JOB");
    expect(id).toBe("notif_stalled_JOB");
    expect(sql).toContain("'notif_stalled_' || j.id");
    expect(readFileSync("src/lib/server/jobStallNotifier.ts", "utf8")).toContain("job?.user_id && isJobStalled");
  });
  it("final line safety net: the chain slug, the group-quote marker, the 180 s quiet time, the 7 days, the line prefix", () => {
    expect(sql).toContain(`->> 'capabilitySlug' = '${CHAIN_CAPABILITY_SLUG}'`);
    const backfill = readFileSync("src/lib/server/multiProvider/finalLineBackfill.ts", "utf8");
    expect(backfill).toContain("updatedAt > opts.nowMs - 180_000");
    expect(sql).toContain("interval '180 seconds'");
    expect(backfill).toContain("7 * DAY_MS");
    expect(sql).toContain("interval '7 days'");
    expect(readFileSync("src/lib/server/multiProvider/jobGroupPlan.ts", "utf8")).toContain("params?.split?.v === 3");
    expect(sql).toContain("'params' -> 'split' ->> 'v', '') <> '3'");
    const prefix = backfill.match(/startsWith\("([^"]+)"\)/)![1];
    expect(sql).toContain(`LIKE '${prefix}%'`);
    expect(backfill).toContain("`job_quote_${createHash(\"md5\")");
    expect(sql).toContain("'job_quote_' || md5(q.id::text)");
  });
  it("the heartbeat: the page reads last_tick_at, the route writes both columns, the idle tick writes ONLY last_tick_at (updated_at stays the route's own proof)", () => {
    const hb = readFileSync("src/lib/server/driverHeartbeat.ts", "utf8");
    expect(hb).toContain("upsert({ id: 1, last_tick_at: at, last_dispatched: Math.max(0, Math.floor(dispatched)), updated_at: at }, { onConflict: \"id\" })");
    expect(hb).toContain('.select("last_tick_at").eq("id", 1)'); // the page's «تقدر تقفل الصفحة» reads last_tick_at only
    expect(sql).toContain("UPDATE public.driver_heartbeat SET last_tick_at = now() WHERE id = 1;");
    expect(DRIVER_LIVE_WINDOW_MS).toBe(3 * 60_000); // one minute of ticks with margin: the SQL heartbeat stays inside this window
  });
  it("R2 proof call: when the route's own updated_at is older than 15 minutes (or the row is missing) the idle tick calls once; 15 minutes is longer than the 3-minute window, so a broken route stops the promise", () => {
    expect(sql).toContain("h.id = 1 AND h.updated_at >= now() - interval '15 minutes'");
    expect(sql).toContain("SELECT NOT EXISTS (SELECT 1 FROM public.driver_heartbeat h");
    expect(15 * 60_000).toBeGreaterThan(DRIVER_LIVE_WINDOW_MS);
    expect(24 * 60 / 15).toBe(96); // calls a day when idle, against 1 440
  });
});

describe("the route's per-tick work is the inventory the SQL covers (a new kind of work in the route must be added to the SQL first)", () => {
  it("the route does exactly: due jobs, stalled notices, job groups, chain final lines, and the heartbeat", () => {
    const calls = [...route.matchAll(/\b(notifyStalledJobs|reconcileJobGroups|backfillChainFinalLines|dispatchWorkerChunk|recordDriverTick|resumeStalePlanningSessions)\(/g)].map((m) => m[1]);
    expect([...new Set(calls)].sort()).toEqual(["backfillChainFinalLines", "dispatchWorkerChunk", "notifyStalledJobs", "reconcileJobGroups", "recordDriverTick"]);
    // the retired planning-session resume (commit 8e07838d, D-0248 C-1) is NOT in the route, so the SQL has no rule for it
    expect(route).not.toContain("resumeStalePlanningSessions");
    expect(sql).not.toMatch(/planning_session|mission_planning|resume_stale/);
    expect(route).toContain("await recordDriverTick(admin, 0, now);");
  });
  it("job-group work stays covered by 'any open group' (the route reads job_groups only through reconcileJobGroups / claim_next_job_group)", () => {
    expect(sql).toContain("g.status = ''open''");
    expect(readFileSync("src/lib/server/multiProvider/jobGroups.ts", "utf8")).toContain("claim_next_job_group");
  });
});

describe("the SQL cannot touch money or anything but the heartbeat", () => {
  const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  it("the only data write is `UPDATE public.driver_heartbeat SET last_tick_at = now() WHERE id = 1`; no INSERT, DELETE, TRUNCATE; no money function or table", () => {
    expect([...code.matchAll(/\bUPDATE\s+(public\.\w+)\s+SET\s+([^;]*);/gi)].map((m) => `${m[1]} SET ${m[2]}`)).toEqual(["public.driver_heartbeat SET last_tick_at = now() WHERE id = 1"]);
    expect(code).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(code).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|\bDROP\s+(TABLE|SCHEMA)\b|\bALTER\s+TABLE\b/i);
    expect(code).not.toMatch(/ledger|wallet|credit|points|reserve|hold|settle|refund|charge|balance|price/i);
    expect([...code.matchAll(/\bPERFORM\s+([\w.]+)/gi)].map((m) => m[1])).toEqual(["net.http_get"]);
  });
  it("the schedule is not touched (no cron.schedule / unschedule)", () => {
    expect(code).not.toMatch(/cron\.(un)?schedule/);
  });
  it("R2 P1-2: today's ACL is recorded on the legacy copy, and the cron job's role is checked before and granted + re-checked after the REVOKE", () => {
    expect(code).toContain("'DT-20261214-vercel-cpu original acl=' || v_acl || ' owner=' || v_owner");
    expect(code).toContain("SELECT j.username INTO v_user FROM cron.job j WHERE j.jobname = 'diger-drive-jobs';");
    expect(code).toContain("has_function_privilege(v_user, 'public.drive_jobs_tick()', 'EXECUTE')");
    expect(code).toContain("GRANT EXECUTE ON FUNCTION public.drive_jobs_tick() TO %I");
    expect(code.indexOf("diger-drive-jobs")).toBeLessThan(code.indexOf("CREATE OR REPLACE FUNCTION public.drive_jobs_tick()")); // the pre-check runs before any change
  });
  it("R3 P1-3: the apply stops BEFORE any change when driver_heartbeat has an UPDATE trigger or rule (it could set updated_at and hide a broken route)", () => {
    expect(code).toContain("t.tgrelid = to_regclass('public.driver_heartbeat') AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND (t.tgtype & 16) <> 0");
    expect(code).toContain("cardinality(t.tgattr::int2[]) = 0"); // an empty column list = fires on any UPDATE; NOT "= '{}'::int2[]", which is false for an empty int2vector
    expect(code).toContain("r.ev_class = to_regclass('public.driver_heartbeat') AND r.rulename <> '_RETURN' AND r.ev_type = '2'");
    expect(code).toContain("driver_heartbeat has an UPDATE trigger or rule");
    expect(code.indexOf("driver_heartbeat has an UPDATE trigger or rule")).toBeLessThan(code.indexOf("CREATE OR REPLACE FUNCTION public.drive_jobs_tick()"));
    expect(code.indexOf("driver_heartbeat has an UPDATE trigger or rule")).toBeLessThan(code.indexOf("drive_jobs_tick_legacy() FROM PUBLIC"));
  });
  it("R3: the whole apply is ONE transaction: it starts with BEGIN; and ends with COMMIT; (a RAISE changes nothing, with any client)", () => {
    const statements = sql.split("\n").filter((l) => !l.startsWith("--") && l.trim() !== "");
    expect(statements[0]).toBe("BEGIN;");
    expect(statements[statements.length - 1]).toBe("COMMIT;");
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
  });
  it("keeps the privileges: SECURITY DEFINER, fixed search_path, no PUBLIC/anon/authenticated, service_role only", () => {
    expect(code).toContain("SECURITY DEFINER");
    expect(code).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(code).toContain("REVOKE ALL ON FUNCTION public.drive_jobs_tick() FROM PUBLIC, anon, authenticated;");
    expect(code).toContain("GRANT EXECUTE ON FUNCTION public.drive_jobs_tick() TO service_role;");
  });
});
