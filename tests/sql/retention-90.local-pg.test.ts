import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { replicaAvailable, startReplica, type ReplicaDb } from "../helpers/replicaDb";

/**
 * DT-retention-90-job (D-0460, D-0461), Part A: the DRY-RUN retention SQL on a real local PostgreSQL. Synthetic rows only (ids `msn_ret…`,
 * `job_ret…`, one synthetic user). Proves: the full anchor over every resource of a mission family (P0-2), fail-closed blockers, the 90-day guard
 * on every cutoff-taking function, counts-only audit with allowlisted codes (P0-3), and that nothing but the audit is ever written (RN2, RN4/R8).
 */
const sqlFile = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
export const RETENTION_MIGRATION = "supabase/migrations/20261205010000_retention_90_dry_run.sql";
const U = "00000000-0000-4000-8000-0000000000a1";
const OLD = "now() - interval '120 days'";
const YOUNG = "now() - interval '10 days'";
const CUT = "now() - interval '90 days'";

/** artifact_versions is not in the replica money schema; take its exact DDL from the base migration. */
const artifactDdl = () => sqlFile("supabase/migrations/20261012122004_tables_and_indexes.sql").match(/CREATE TABLE IF NOT EXISTS public\.artifact_versions \([\s\S]*?\);/)![0];
const STORAGE = `DROP SCHEMA IF EXISTS storage CASCADE; CREATE SCHEMA storage;
  CREATE TABLE storage.objects (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, bucket_id text, name text, owner uuid,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());`;
const extras = () => [
  "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;",
  "GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;", // as on Supabase
  STORAGE,
  artifactDdl(),
  sqlFile("supabase/migrations/20261018140500_promo_codes_and_admin_grants.sql"),
  sqlFile("supabase/migrations/20261031120000_admin_invoices.sql"),
  sqlFile("docs/proposals/job-groups-one-hold/01_job_groups_one_hold.sql"),
  sqlFile("docs/proposals/agent-worker/01_agent_tables.sql"),
  sqlFile("docs/proposals/agent-worker/02_agent_claim_function.sql"),
  sqlFile("supabase/migrations/20261119020000_settle_job_by_stage_atomic.sql"),
  sqlFile("supabase/migrations/20261122010000_finalize_agent_delivery_atomic.sql"),
  sqlFile(RETENTION_MIGRATION),
];

describe.skipIf(!replicaAvailable())("DT-retention-90-job: dry-run retention SQL", () => {
  let db: ReplicaDb;
  const q = async (text: string, params: unknown[] = []) => (await db.pool.query(text, params)).rows;
  const one = async (text: string, params: unknown[] = []) => (await q(text, params))[0];
  const blocker = async (id: string) => (await one(`SELECT public.retention_mission_blocker($1, ${CUT}) AS b`, [id])).b as string | null;
  const jobBlocker = async (id: string) => (await one(`SELECT public.retention_job_blocker($1, ${CUT}) AS b`, [id])).b as string | null;
  const objects = async (id: string) => (await q(`SELECT bucket_id || ':' || name AS o FROM public.retention_mission_objects($1, ${CUT}) ORDER BY 1`, [id])).map((r) => r.o as string);
  const raises = async (text: string, params: unknown[] = []) => {
    try { await db.pool.query(text, params); } catch (e) { return e as { code?: string; hint?: string; message: string }; }
    return null;
  };

  async function job(id: string, status = "completed", at = OLD) {
    await q(`INSERT INTO public.jobs (id, user_id, status, created_at, updated_at) VALUES ($1, $2, $3, ${at}, ${at})`, [id, U, status]);
  }
  async function obj(bucket: string, name: string, created = OLD, updated = created) {
    await q(`INSERT INTO storage.objects (bucket_id, name, created_at, updated_at) VALUES ($1, $2, ${created}, ${updated})`, [bucket, name]);
  }
  async function receipt(mission: string, jobId: string, at = OLD) {
    await q(`INSERT INTO public.agent_delivery_receipts (job_id, mission_id, user_id, disposition, physical_units, billable_units, charged_credits, refunded_credits, created_at)
      VALUES ($1, $2, $3, 'settled', 1, 1, 0, 0, ${at})`, [jobId, mission, U]);
  }
  async function attempt(mission: string, jobId: string) {
    await q("INSERT INTO public.agent_delivery_attempts (job_id, mission_id, started_at, next_at) VALUES ($1, $2, now(), now())", [jobId, mission]);
  }
  /** B(id): a completed root, every clock 120 days old, with events, a call, a receipt, a completed job (event + artifact) and 5 objects. */
  async function base(id: string, opts: { status?: string; jobStatus?: string; noJob?: boolean; noReceipt?: boolean } = {}) {
    const jobId = opts.noJob ? null : `job_${id.slice(4)}`;
    if (jobId) await job(jobId, opts.jobStatus ?? "completed");
    await q(`INSERT INTO public.missions (id, user_id, status, request_text, plan, job_id, created_at, updated_at)
      VALUES ($1, $2, $3, 'طلب تجريبي', '{"price":{"maxChargePoints":10}}', $4, ${OLD}, ${OLD})`, [id, U, opts.status ?? "completed", jobId]);
    await q(`INSERT INTO public.mission_events (mission_id, kind, message_ar, created_at) VALUES ($1, 'progress', 'تقدم', ${OLD}), ($1, 'result', 'نتيجة', ${OLD})`, [id]);
    await q(`INSERT INTO public.mission_calls (id, mission_id, phase, endpoint_id, status, storage_path, created_at)
      VALUES ($1 || ':call_0001', $1, 'execution', 'ep_fixture', 'ok', 'agent-missions/' || $1 || '/raw/call_0001.json', ${OLD})`, [id]);
    await obj("agent-missions", `${id}/result/r.xlsx`);
    await obj("agent-missions", `${id}/raw/call_0001.json`);
    if (jobId) {
      if (!opts.noReceipt) await receipt(id, jobId);
      await q(`INSERT INTO public.job_events (job_id, user_id, message, created_at) VALUES ($1, $2, 'fixture', ${OLD})`, [jobId, U]);
      await q(`INSERT INTO public.artifact_versions (id, job_id, user_id, version_number, created_at) VALUES ('av_' || $1, $1, $2, 1, ${OLD})`, [jobId, U]);
      await obj("results", `${U}/${jobId}/sealed/${"a".repeat(64)}/result.xlsx`);
      await obj("results", `${U}/${jobId}/result.csv`);
      await obj("partials", `${jobId}/step_1.json`);
    }
    return jobId;
  }
  /** A(id, root): a completed add-on of root, all clocks old, its own completed job and receipt, 1 object. */
  async function addon(id: string, root: string, status = "completed") {
    const jobId = `job_${id.slice(4)}`;
    await job(jobId);
    await q(`INSERT INTO public.missions (id, user_id, status, request_text, plan, job_id, created_at, updated_at)
      VALUES ($1, $2, $3, 'مراجعة تجريبية', jsonb_build_object('addon', jsonb_build_object('of', $4::text, 'request', 'نص')), $5, ${OLD}, ${OLD})`, [id, U, status, root, jobId]);
    await receipt(id, jobId);
    await obj("agent-missions", `${id}/out/a.csv`);
    return jobId;
  }

  beforeAll(async () => {
    db = await startReplica();
    await db.reset({ extraSql: extras() });
    await q("INSERT INTO auth.users (id) VALUES ($1)", [U]);
    await q("INSERT INTO public.profiles (id) VALUES ($1)", [U]);
    await q("INSERT INTO public.credit_ledger (id, user_id, type, delta) VALUES ('grant_ret_fixture', $1, 'grant', 100)", [U]);
  }, 120_000);
  afterAll(async () => { await db?.stop(); });

  it("R1 a completed root, all clocks 120 days old, is eligible and lists exactly its 5 objects", async () => {
    await base("msn_ret00001");
    expect(await blocker("msn_ret00001")).toBeNull();
    const jobId = "job_ret00001";
    expect(await objects("msn_ret00001")).toEqual([
      `agent-missions:msn_ret00001/raw/call_0001.json`, `agent-missions:msn_ret00001/result/r.xlsx`,
      `partials:${jobId}/step_1.json`, `results:${U}/${jobId}/result.csv`, `results:${U}/${jobId}/sealed/${"a".repeat(64)}/result.xlsx`,
    ].sort());
  });

  it("R2 failed/unserved/cancelled are eligible (D2); every open status is status_open even at 400 days", async () => {
    for (const [i, s] of ["failed", "unserved", "cancelled"].entries()) {
      const id = `msn_ret0002${i}`;
      await base(id, { status: s, noReceipt: true, jobStatus: "failed" });
      expect(await blocker(id), s).toBeNull();
    }
    for (const [i, s] of ["queued", "planning", "needs_input", "plan_ready", "approved", "executing"].entries()) {
      const id = `msn_ret0003${i}`;
      await base(id, { status: s });
      await q(`UPDATE public.missions SET created_at = now() - interval '400 days', updated_at = now() - interval '400 days' WHERE id = $1`, [id]);
      expect(await blocker(id), s).toBe("status_open");
    }
  });

  it("R3 add-ons: an old completed add-on goes with its root (6 objects); an open add-on blocks; an add-on is never an item", async () => {
    await base("msn_ret00040");
    await addon("msn_ret00041", "msn_ret00040");
    expect(await blocker("msn_ret00040")).toBeNull();
    expect(await objects("msn_ret00040")).toHaveLength(6);
    expect(await objects("msn_ret00040")).toContain("agent-missions:msn_ret00041/out/a.csv");
    expect(await blocker("msn_ret00041")).toBe("addon_row");
    await base("msn_ret00042");
    await addon("msn_ret00043", "msn_ret00042", "plan_ready");
    expect(await blocker("msn_ret00042")).toBe("status_open");
  });

  describe("R4 deep anchor: one young resource anywhere in the family keeps the whole family (P0-2)", () => {
    const cases: Array<[string, string, (root: string, rootJob: string, add: string, addJob: string) => Promise<void>, string]> = [
      ["a", "linked job updated 10 days ago", async (_r, rj) => { await q(`UPDATE public.jobs SET updated_at = ${YOUNG} WHERE id = $1`, [rj]); }, "too_recent"],
      ["b", "add-on job updated 10 days ago", async (_r, _rj, _a, aj) => { await q(`UPDATE public.jobs SET updated_at = ${YOUNG} WHERE id = $1`, [aj]); }, "too_recent"],
      ["c", "a delivery attempt of the add-on", async (_r, _rj, a, aj) => { await attempt(a, aj); }, "delivery_attempt"],
      ["d", "add-on receipt 10 days ago", async (_r, _rj, a) => { await q(`UPDATE public.agent_delivery_receipts SET created_at = ${YOUNG} WHERE mission_id = $1`, [a]); }, "too_recent"],
      ["e", "add-on event 10 days ago", async (_r, _rj, a) => { await q(`INSERT INTO public.mission_events (mission_id, kind, message_ar, created_at) VALUES ($1, 'progress', 'تقدم', ${YOUNG})`, [a]); }, "too_recent"],
      ["f", "root call 10 days ago", async (r) => { await q(`UPDATE public.mission_calls SET created_at = ${YOUNG} WHERE mission_id = $1`, [r]); }, "too_recent"],
      ["g", "linked job event 10 days ago", async (_r, rj) => { await q(`INSERT INTO public.job_events (job_id, user_id, message, created_at) VALUES ($1, $2, 'fixture', ${YOUNG})`, [rj, U]); }, "too_recent"],
      ["h", "linked job artifact 10 days ago", async (_r, rj) => { await q(`INSERT INTO public.artifact_versions (id, job_id, user_id, version_number, created_at) VALUES ('av2_' || $1, $1, $2, 2, ${YOUNG})`, [rj, U]); }, "too_recent"],
      ["i", "root object created old, updated 10 days ago", async (r) => { await obj("agent-missions", `${r}/out/x.csv`, OLD, YOUNG); }, "too_recent"],
      ["j", "object under the add-on prefix created 10 days ago", async (_r, _rj, a) => { await obj("agent-missions", `${a}/reviews/v.json`, YOUNG); }, "too_recent"],
      ["k", "object under the add-on job's results prefix 10 days ago", async (_r, _rj, _a, aj) => { await obj("results", `${U}/${aj}/result.csv`, YOUNG); }, "too_recent"],
      ["k2", "object under the linked job's partials prefix 10 days ago", async (_r, rj) => { await obj("partials", `${rj}/step_9.json`, YOUNG); }, "too_recent"],
      ["l", "an attempt on the add-on's job under another mission id", async (_r, _rj, _a, aj) => {
        await q(`INSERT INTO public.missions (id, user_id, status, request_text, plan, created_at, updated_at) VALUES ('msn_retother1', $1, 'executing', 'طلب آخر', '{}', ${OLD}, ${OLD})`, [U]);
        await attempt("msn_retother1", aj);
      }, "delivery_attempt"],
    ];
    for (const [tag, what, mutate, expected] of cases) {
      it(`R4${tag} ${what} → ${expected}`, async () => {
        const root = `msn_ret4${tag.padEnd(2, "x")}0001`;
        const add = `msn_ret4${tag.padEnd(2, "x")}0002`;
        const rootJob = (await base(root))!;
        const addJob = await addon(add, root);
        expect(await blocker(root)).toBeNull();
        await mutate(root, rootJob, add, addJob);
        expect(await blocker(root)).toBe(expected);
      });
    }
  });

  it("R5 fail-closed: missing delivery evidence, a missing job row, an open job, a root attempt, an object without time", async () => {
    await base("msn_ret00051", { noReceipt: true, jobStatus: "failed" });
    expect(await blocker("msn_ret00051")).toBe("no_delivery_evidence");
    await base("msn_ret00052", { noJob: true });
    expect(await blocker("msn_ret00052")).toBe("no_delivery_evidence");
    await base("msn_ret00053", { noJob: true });
    await q("UPDATE public.missions SET job_id = 'job_ret_nowhere' WHERE id = 'msn_ret00053'");
    expect(await blocker("msn_ret00053")).toBe("job_missing");
    await base("msn_ret00054", { jobStatus: "running" });
    expect(await blocker("msn_ret00054")).toBe("job_open");
    const j55 = (await base("msn_ret00055"))!;
    await attempt("msn_ret00055", j55);
    expect(await blocker("msn_ret00055")).toBe("delivery_attempt");
    await base("msn_ret00056");
    await q("UPDATE storage.objects SET updated_at = NULL WHERE name = 'msn_ret00056/result/r.xlsx'");
    expect(await blocker("msn_ret00056")).toBe("object_time_missing");
    expect(await blocker("msn_ret_nonexistent")).toBe("not_found");
  });

  it("R6 legacy jobs: eligible when every clock is old; a young artifact, event or object, an attempt or an open status blocks; a mission's job is never scanned", async () => {
    await job("job_ret00061");
    await q(`INSERT INTO public.job_events (job_id, user_id, message, created_at) VALUES ('job_ret00061', $1, 'fixture', ${OLD})`, [U]);
    await q(`INSERT INTO public.artifact_versions (id, job_id, user_id, version_number, created_at) VALUES ('av_ret00061', 'job_ret00061', $1, 1, ${OLD})`, [U]);
    await obj("results", `${U}/job_ret00061/x.pdf`);
    expect(await jobBlocker("job_ret00061")).toBeNull();
    expect((await q(`SELECT name FROM public.retention_job_objects('job_ret00061', ${CUT})`)).map((r) => r.name)).toEqual([`${U}/job_ret00061/x.pdf`]);
    const young: Array<[string, () => Promise<void>, string]> = [
      ["job_ret00062", async () => { await q(`INSERT INTO public.artifact_versions (id, job_id, user_id, version_number, created_at) VALUES ('av_ret00062', 'job_ret00062', $1, 1, ${YOUNG})`, [U]); }, "too_recent"],
      ["job_ret00063", async () => { await q(`INSERT INTO public.job_events (job_id, user_id, message, created_at) VALUES ('job_ret00063', $1, 'fixture', ${YOUNG})`, [U]); }, "too_recent"],
      ["job_ret00064", async () => { await obj("partials", "job_ret00064/step_1.json", YOUNG); }, "too_recent"],
      ["job_ret00065", async () => {
        await q(`INSERT INTO public.missions (id, user_id, status, request_text, plan, created_at, updated_at) VALUES ('msn_retatt065', $1, 'executing', 'طلب', '{}', ${OLD}, ${OLD})`, [U]);
        await attempt("msn_retatt065", "job_ret00065");
      }, "delivery_attempt"],
    ];
    for (const [id, mutate, expected] of young) {
      await job(id);
      expect(await jobBlocker(id), id).toBeNull();
      await mutate();
      expect(await jobBlocker(id), id).toBe(expected);
    }
    await job("job_ret00066", "running", "now() - interval '400 days'");
    expect(await jobBlocker("job_ret00066")).toBe("status_open");
    // every job a mission points at is outside the legacy scan
    const scanned = await q(`SELECT * FROM public.retention_dry_run_jobs(${CUT}, NULL, NULL, 200)`);
    const all = Number((await one(`SELECT count(*) AS n FROM public.jobs j WHERE j.created_at < ${CUT} AND NOT EXISTS (SELECT 1 FROM public.missions m WHERE m.job_id = j.id)`)).n);
    expect(scanned[0].scanned).toBe(all);
    expect(scanned[0].eligible).toBe(1);
    expect(scanned[0].objects).toBe(1);
  });

  it("R7 every cutoff-taking function refuses NULL and an 89-day cutoff; the page and start functions refuse limits 0 and 201", async () => {
    const fns = await q(`SELECT p.proname, p.proargnames[1:p.pronargs] AS proargnames, p.oid::regprocedure::text AS sig FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'retention\\_%' AND 'p_cutoff' = ANY (p.proargnames) ORDER BY 1`);
    expect(fns.map((f) => f.proname)).toEqual([
      "retention_check_cutoff", "retention_dry_run_jobs", "retention_dry_run_missions", "retention_job_anchor", "retention_job_blocker",
      "retention_job_objects", "retention_mission_anchor", "retention_mission_blocker", "retention_mission_objects", "retention_run_start",
    ]);
    const argFor = (name: string, cutoff: string) => ({ p_cutoff: cutoff, p_root: "'msn_ret00001'", p_job: "'job_ret00061'", p_after_created: "NULL", p_after_id: "NULL", p_limit: "10", p_page_limit: "10", p_live_requested: "false" } as Record<string, string>)[name];
    for (const f of fns) {
      for (const cutoff of ["NULL::timestamptz", "now() - interval '89 days'"]) {
        const call = `SELECT * FROM public.${f.proname}(${(f.proargnames as string[]).map((a) => argFor(a, cutoff)).join(", ")})`;
        const e = await raises(call);
        expect(e?.hint, `${call}`).toBe("retention_guard_cutoff");
      }
      // exactly 90 days passes the guard
      const ok = `SELECT * FROM public.${f.proname}(${(f.proargnames as string[]).map((a) => argFor(a, "now() - interval '90 days 1 second'")).join(", ")})`;
      expect(await raises(ok), ok).toBeNull();
    }
    for (const lim of [0, 201]) {
      expect((await raises(`SELECT * FROM public.retention_dry_run_missions(${CUT}, NULL, NULL, ${lim})`))?.hint).toBe("retention_guard_limit");
      expect((await raises(`SELECT * FROM public.retention_dry_run_jobs(${CUT}, NULL, NULL, ${lim})`))?.hint).toBe("retention_guard_limit");
      expect((await raises(`SELECT public.retention_run_start(${CUT}, ${lim}, false)`))?.hint).toBe("retention_guard_limit");
    }
  });

  it("R9 LIKE trap: a wildcard look-alike and a longer id never join the family, and a young look-alike does not move its anchor", async () => {
    await base("msn_ret00009");
    await obj("agent-missions", "msnzret00009/b.json", YOUNG);
    await q(`INSERT INTO public.missions (id, user_id, status, request_text, plan, created_at, updated_at) VALUES ('msn_ret000099', $1, 'completed', 'طلب', '{}', now() - interval '1 day', now() - interval '1 day')`, [U]);
    await obj("agent-missions", "msn_ret000099/c.json", YOUNG);
    const listed = await objects("msn_ret00009");
    expect(listed.some((o) => o.includes("msnzret00009") || o.includes("msn_ret000099"))).toBe(false);
    expect(await blocker("msn_ret00009")).toBeNull();
  });

  it("R11 grants: anon/authenticated can run nothing; service_role runs only the two pages and the two audit writers, and only reads the audit", async () => {
    const fns = (await q("SELECT p.oid::regprocedure::text AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'retention\\_%'"));
    const granted = ["retention_dry_run_jobs", "retention_dry_run_missions", "retention_run_finish", "retention_run_start"];
    for (const f of fns) {
      for (const role of ["anon", "authenticated", "PUBLIC"]) {
        if (role === "PUBLIC") {
          const acl = (await one("SELECT proacl::text AS a FROM pg_proc WHERE oid = $1::regprocedure", [f.sig])).a as string | null;
          expect(acl ?? "", f.sig).not.toMatch(/(^|[{,])=X/);
        } else expect((await one("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, f.sig])).ok, `${role} ${f.sig}`).toBe(false);
      }
      expect((await one("SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS ok", [f.sig])).ok, f.sig).toBe(granted.includes(f.proname));
    }
    expect(fns.filter((f) => granted.includes(f.proname))).toHaveLength(4);
    for (const role of ["anon", "authenticated"]) expect((await one("SELECT has_table_privilege($1, 'public.retention_runs', 'SELECT') AS ok", [role])).ok).toBe(false);
    expect((await one("SELECT has_table_privilege('service_role', 'public.retention_runs', 'SELECT') AS ok")).ok).toBe(true);
    for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect((await one("SELECT has_table_privilege('service_role', 'public.retention_runs', $1) AS ok", [p])).ok, p).toBe(false);
    // as the role itself
    const client = await db.pool.connect();
    try {
      await client.query("SET ROLE authenticated");
      await expect(client.query(`SELECT * FROM public.retention_dry_run_missions(${CUT}, NULL, NULL, 10)`)).rejects.toMatchObject({ code: "42501" });
      await client.query("RESET ROLE");
      await client.query("SET ROLE service_role");
      await expect(client.query(`SELECT public.retention_mission_blocker('msn_ret00001', ${CUT})`)).rejects.toMatchObject({ code: "42501" });
      const page = (await client.query(`SELECT * FROM public.retention_dry_run_missions(${CUT}, NULL, NULL, 10)`)).rows;
      expect(page).toHaveLength(1);
    } finally { await client.query("RESET ROLE").catch(() => undefined); client.release(); }
  });

  it("R12 the audit keeps counts and allowlisted codes only: a path as a key, a string value or an unknown field is refused and changes nothing", async () => {
    const run = Number((await one(`SELECT public.retention_run_start(${CUT}, 50, false) AS id`)).id);
    const before = await one("SELECT row_to_json(r)::text AS t FROM public.retention_runs r WHERE id = $1", [run]);
    for (const bad of [
      { errors: { "agent-missions/msn_ret00001/raw/call_0001.json": 1 } },
      { errors: { rpc_error: "x" } },
      { errors: { rpc_error: 1.5 } },
      { blocked: { [`results/${U}/x`]: 1 } },
      { note: `results/${U}/x` },
    ]) {
      const e = await raises("SELECT public.retention_run_finish($1, $2::jsonb)", [run, JSON.stringify(bad)]);
      expect(e, JSON.stringify(bad)).not.toBeNull();
      expect(["23514", "P0001"]).toContain(e!.code);
    }
    expect(await one("SELECT row_to_json(r)::text AS t FROM public.retention_runs r WHERE id = $1", [run])).toEqual(before);
    await q("SELECT public.retention_run_finish($1, $2::jsonb)", [run, JSON.stringify({ complete: true, pages: 2, mission_roots_scanned: 3, errors: { rpc_timeout: 1 }, blocked: { too_recent: 2 }, error_count: 1 })]);
    expect(await one("SELECT complete, pages, mission_roots_scanned, errors, blocked, finished_at IS NOT NULL AS done FROM public.retention_runs WHERE id = $1", [run]))
      .toEqual({ complete: true, pages: 2, mission_roots_scanned: 3, errors: { rpc_timeout: 1 }, blocked: { too_recent: 2 }, done: true });
    const textCols = await q("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'retention_runs' AND data_type IN ('text', 'character varying', 'character')");
    expect(textCols.map((c) => c.column_name)).toEqual(["mode"]);
    expect(await raises("INSERT INTO public.retention_runs (cutoff, page_limit, mode) VALUES (now(), 1, 'live')")).toMatchObject({ code: "23514" });
  });

  it("RN2 catalog: only the two audit writers are VOLATILE, no function holds DELETE/TRUNCATE/MERGE or writes outside retention_runs, there is no purge function and no trigger, and missions has no new column", async () => {
    const fns = await q("SELECT proname, provolatile, prosrc FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'retention\\_%' ORDER BY 1");
    expect(fns.length).toBe(13);
    for (const f of fns) {
      const writer = f.proname === "retention_run_start" || f.proname === "retention_run_finish";
      expect(f.provolatile, f.proname).toBe(writer ? "v" : f.proname === "retention_codes_ok" ? "i" : "s");
      const src = (f.prosrc as string).replace(/--[^\n]*/g, "");
      expect(src, f.proname).not.toMatch(/\b(delete|truncate|merge)\b/i);
      expect(src, f.proname).not.toMatch(/purged_at/i);
      const writes = [...src.matchAll(/\b(?:insert\s+into|update)\s+([a-z_.]+)/gi)].map((m) => m[1].toLowerCase());
      expect(writes.every((t) => t === "public.retention_runs"), `${f.proname}: ${writes}`).toBe(true);
      if (!writer) expect(writes, f.proname).toEqual([]);
    }
    expect(fns.some((f) => /purge|remove|delete/i.test(f.proname))).toBe(false);
    expect(Number((await one("SELECT count(*) AS n FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE p.proname LIKE 'retention%' OR t.tgname LIKE 'retention%'")).n)).toBe(0);
    expect(Number((await one("SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'missions' AND column_name = 'purged_at'")).n)).toBe(0);
  });

  it("R8/RN4 a full dry run over every fixture writes nothing anywhere, money included, except one audit row; receipts-bucket look-alikes are never listed", async () => {
    // receipts objects named exactly like a results path of B: matched only if the bucket were ignored
    await obj("receipts", `${U}/job_ret00001/result.csv`);
    await obj("receipts", "msn_ret00001/result/r.xlsx");
    const tables = (await q(`SELECT table_schema || '.' || table_name AS t FROM information_schema.tables
      WHERE table_schema IN ('public', 'storage') AND table_type = 'BASE TABLE' ORDER BY 1`)).map((r) => r.t as string);
    const named = ["credit_ledger", "credit_ledger_kinds", "topups", "jobs", "job_events", "plans_quotes", "provider_costs", "promo_codes", "promo_redemptions",
      "agent_delivery_attempts", "agent_delivery_receipts", "artifact_versions", "missions", "mission_events", "mission_calls"].map((t) => `public.${t}`);
    for (const t of named) expect(tables, t).toContain(t);
    expect(tables.filter((t) => t.startsWith("public.invoice_")).length).toBeGreaterThan(0);
    expect(tables.filter((t) => t.startsWith("public.job_group")).length).toBeGreaterThan(0);
    expect(tables).toContain("storage.objects");
    const snap = async () => {
      const out: Record<string, string> = {};
      for (const t of tables.filter((x) => x !== "public.retention_runs")) {
        const r = await one(`SELECT count(*)::text || ':' || md5(COALESCE(string_agg(x::text, ',' ORDER BY x::text), '')) AS s FROM ${t} x`);
        out[t] = r.s;
      }
      return out;
    };
    const before = await snap();
    const runsBefore = Number((await one("SELECT count(*) AS n FROM public.retention_runs")).n);
    const run = Number((await one(`SELECT public.retention_run_start(${CUT}, 200, true) AS id`)).id);
    let listed = 0;
    for (const kind of ["missions", "jobs"]) {
      let after: [string | null, string | null] = [null, null];
      for (;;) {
        const p = await one(`SELECT next_created::text AS next_created, next_id, scanned, objects FROM public.retention_dry_run_${kind}(${CUT}, $1, $2, 200)`, after);
        listed += p.objects;
        if (p.scanned < 200 || p.next_id === null) break;
        after = [p.next_created, p.next_id];
      }
    }
    await q("SELECT public.retention_run_finish($1, $2::jsonb)", [run, JSON.stringify({ complete: true, pages: 2 })]);
    expect(listed).toBeGreaterThan(0);
    expect(await snap()).toEqual(before);
    expect(Number((await one("SELECT count(*) AS n FROM public.retention_runs")).n)).toBe(runsBefore + 1);
    expect(Number((await one("SELECT count(*) AS n FROM storage.objects WHERE bucket_id = 'receipts'")).n)).toBe(2);
    const everyListed = await q(`SELECT DISTINCT o.bucket_id FROM public.missions m, LATERAL public.retention_mission_objects(m.id, ${CUT}) o`);
    expect(everyListed.map((r) => r.bucket_id).sort()).toEqual(["agent-missions", "partials", "results"]);
  });

  it("R10 paging (fresh schema): 7 eligible roots, limit 3 → pages 3/3/1, then an empty page; the cursor never repeats an id", async () => {
    await db.reset({ extraSql: extras() });
    await q("INSERT INTO auth.users (id) VALUES ($1)", [U]);
    const ids = Array.from({ length: 7 }, (_, i) => `msn_retpage0${i}`);
    for (const id of ids) await base(id);
    const seen: string[] = [];
    const sizes: number[] = [];
    let after: [string | null, string | null] = [null, null];
    let total = 0;
    for (let i = 0; i < 5; i++) {
      const p = await one(`SELECT next_created::text AS next_created, next_id, scanned, eligible FROM public.retention_dry_run_missions(${CUT}, $1, $2, 3)`, after);
      sizes.push(p.scanned);
      total += p.eligible;
      if (p.next_id === null) break;
      expect(seen).not.toContain(p.next_id);
      seen.push(p.next_id);
      after = [p.next_created, p.next_id];
    }
    expect(sizes).toEqual([3, 3, 1, 0]);
    expect(total).toBe(7);
  });
});
