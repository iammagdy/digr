import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { replicaAvailable, startReplica, type ReplicaDb } from "../helpers/replicaDb";
import { priceMissionByCode } from "../../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../../src/lib/agentMission/plan";
import { ITEM_SETTLEMENT_MODE_LOCK, itemSettlementOf } from "../../src/lib/agentMission/itemSettlement";

/**
 * DT-20261212-iran-split-p0 A (A-PLAN v3.1 test 10, D-0567/D-0570): acceptance under the admission switch's lock, the claim by capability, and the final rollback state, in a real
 * PostgreSQL. 20261212020000 on top of 20261212010000. Fixture: the reported 4-stage card (fb_videos 3 → fb_comments, x_videos 3 → x_comments). Synthetic; no provider.
 * Fail-first: (a), (b), (d) and the guard fail with 20261212010000 alone (the v2 SQL); (c) is a counter-case (legacy parity, passes on v2 and v3 alike).
 */
vi.stubEnv("JOB_MAX_POINTS_CAP", "");
const sqlFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const V3 = "supabase/migrations/20261212020000_item_settlement_accept_and_claim.sql";
const ACCEPT_1121 = "supabase/migrations/20261121010000_accept_mission_quote_atomic.sql";
const ROLLBACK = "docs/proposals/agent-worker/item-settlement-rollback.sql";
const rollbackStep = (n: number) => {
  const text = sqlFile(ROLLBACK);
  const start = text.indexOf(`-- STEP ${n}:`);
  const end = text.indexOf("-- STEP ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
};
const SWITCH_OFF = rollbackStep(1);
const DRAIN = rollbackStep(2);

const stage = (key: string, parent: string | null, rows: number, usd: number) => ({
  key, parent_key: parent, title_ar: "مرحلة", endpoint_id: `synthetic.${key}`, planned_rows: rows, expected_rows: rows, measured_cost_per_row_usd: usd, deliver: true, yield_share: 1, review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }], sample_rows: [],
}) as any;
const stages = [stage("fb_videos", null, 3, 0.001), stage("fb_comments", "fb_videos", 15, 0.02), stage("x_videos", null, 3, 0.001), stage("x_comments", "x_videos", 15, 0.02)];
const CARD = { summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
const CONTRACT = itemSettlementOf(CARD)!;
const RESERVE = CARD.price.reservePoints;
const user = "00000000-0000-4000-8000-000000000001";
const stamp = "2026-12-12T00:00:00.123456Z";
const hash = "a".repeat(64);

describe.skipIf(!replicaAvailable())("DT-20261212-iran-split-p0 A test 10: acceptance under the lock, claim by capability, final rollback state", () => {
  let db: ReplicaDb;
  let seq = 0;
  const base = () => [
    "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;",
    sqlFile("docs/proposals/agent-worker/01_agent_tables.sql"),
    sqlFile("docs/proposals/agent-worker/02_agent_claim_function.sql"),
    sqlFile("supabase/migrations/20261104222000_record_production_quote_and_settle.sql"), // the live 25,000-point quote cap (D-0064)
    sqlFile("supabase/migrations/20261119020000_settle_job_by_stage_atomic.sql"),
    sqlFile("supabase/migrations/20261122010000_finalize_agent_delivery_atomic.sql"),
    sqlFile("supabase/migrations/20261204010000_settle_job_by_weights_atomic.sql"),
    sqlFile(ACCEPT_1121),
    sqlFile("supabase/migrations/20261212010000_settle_job_by_items_atomic.sql"),
  ];
  /** Supabase's default for service_role (the replica schema leaves it out): BYPASSRLS, schema usage, table rights. The accept is SECURITY INVOKER and runs as service_role. */
  const SUPABASE_SERVICE_ROLE = "ALTER ROLE service_role BYPASSRLS; GRANT USAGE ON SCHEMA public TO service_role; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;";
  const extras = () => [...base(), sqlFile(V3), SUPABASE_SERVICE_ROLE];

  beforeAll(async () => { db = await startReplica(); });
  afterAll(async () => { await db?.stop(); });
  beforeEach(async () => {
    await db.reset({ extraSql: extras() });
    await db.pool.query("INSERT INTO auth.users (id) VALUES ($1)", [user]);
    await db.pool.query("INSERT INTO profiles (id) VALUES ($1)", [user]);
    await db.pool.query("INSERT INTO credit_ledger (id, user_id, type, delta) VALUES ('grant_fixture', $1, 'grant', 60000)", [user]);
  });

  const switchOn = () => db.pool.query(`INSERT INTO agent_settings (key,value) VALUES ('item_settlement_admission','{"on":true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const beat = (id: string, ageSeconds: number, caps: boolean) => db.pool.query(
    `INSERT INTO agent_worker_heartbeat (worker_id,beat_at,caps,caps_at) VALUES ($1, now() - $2 * interval '1 second', $3, CASE WHEN $4 THEN now() - $2 * interval '1 second' END)
     ON CONFLICT (worker_id) DO UPDATE SET beat_at = EXCLUDED.beat_at, caps = EXCLUDED.caps, caps_at = EXCLUDED.caps_at`, [id, ageSeconds, caps ? '["item_settlement_v1"]' : null, caps]);
  /** switch on + one live new worker N: the state in which the v2 TS preflight says yes */
  const admissionOpen = async () => { await switchOn(); await beat("worker-n", 1, true); };

  /** a plan_ready mission and the acceptance payload approveMission builds for it (itemized: the contract + the lock inside the hashed item) */
  async function mission(itemized = true) {
    const n = String(++seq).padStart(12, "0");
    const id = `msn_${n}`;
    const plan = { summary_ar: "خطة", n };
    await db.pool.query("INSERT INTO missions (id,user_id,request_text,status,plan,updated_at) VALUES ($1,$2,'طلب تجريبي','plan_ready',$3,$4)", [id, user, plan, stamp]);
    const item = itemized
      ? { missionId: id, endpointId: "agent-mission", capabilitySlug: "agent-mission", unitPricePoints: CARD.price.unitPricePoints, targetVolumeMin: 1, targetVolumeMax: CARD.price.deliveredRows, itemSettlement: CONTRACT, stageUnitsPoints: ITEM_SETTLEMENT_MODE_LOCK }
      : { missionId: id, endpointId: "agent-mission", capabilitySlug: "agent-mission", unitPricePoints: 10, targetVolumeMin: 1, targetVolumeMax: 20 };
    const total = itemized ? RESERVE : 215;
    const params = [id, user, user, plan, stamp, `quote_${n}${"0".repeat(12)}`, hash, JSON.stringify([item]), total, ["xlsx"], new Date(Date.now() + 3_600_000).toISOString(), 21600];
    return { id, total, params };
  }
  const ACCEPT = "SELECT public.accept_mission_quote_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS a";
  /** the web's call: service_role, its own transaction */
  async function accept(m: { params: unknown[] }, client?: PoolClient) {
    const c = client ?? (await db.pool.connect());
    try {
      await c.query("SET ROLE service_role");
      return (await c.query(ACCEPT, m.params)).rows[0].a;
    } finally {
      await c.query("RESET ROLE");
      if (!client) c.release();
    }
  }
  async function claim(worker: string, caps?: string) {
    const c = await db.pool.connect();
    try {
      await c.query("SET ROLE service_role");
      const r = caps === undefined
        ? await c.query("SELECT id,status,worker_id FROM public.agent_claim_mission($1,120)", [worker])
        : await c.query("SELECT id,status,worker_id FROM public.agent_claim_mission($1,120,$2::jsonb)", [worker, caps]);
      return r.rows;
    } finally {
      await c.query("RESET ROLE");
      c.release();
    }
  }
  const drain = async (client?: PoolClient) => Number((await (client ?? db.pool).query(DRAIN)).rows[0].not_drained);
  const missionRow = async (id: string) => (await db.pool.query("SELECT status,job_id,quote_id,worker_id FROM missions WHERE id=$1", [id])).rows[0];
  const money = async () => (await db.pool.query(`SELECT
      (SELECT count(*)::int FROM plans_quotes) AS quotes, (SELECT count(*)::int FROM jobs) AS jobs,
      (SELECT count(*)::int FROM credit_ledger) AS ledger, (SELECT COALESCE(sum(delta),0)::text FROM credit_ledger) AS sum,
      (SELECT count(*)::int FROM credit_ledger WHERE id LIKE 'res_%') AS holds`)).rows[0];

  describe("(a) a paused in-flight approval", () => {
    it("ready() said yes, the switch goes off before the call: settle_unavailable, zero writes, mission still plan_ready, drain 0", async () => {
      await admissionOpen();
      const m = await mission();
      const a = await db.pool.connect();
      const b = await db.pool.connect();
      try {
        expect((await a.query("SELECT agent_item_settlement_ready() AS r")).rows[0].r).toBe(true);
        await b.query(SWITCH_OFF);
        expect(await drain(b)).toBe(0);
        const before = await money();
        expect(await accept(m, a)).toEqual({ success: false, error: "settle_unavailable" });
        expect(await money()).toEqual(before);
        expect(before.holds).toBe(0);
        expect(await missionRow(m.id)).toMatchObject({ status: "plan_ready", job_id: null, quote_id: null });
        expect(await drain()).toBe(0);
      } finally { a.release(); b.release(); }
    });

    it("lock variant: an open acceptance holds the row; switch-off waits; after A commits the drain sees its hold (1); a third acceptance is refused", async () => {
      await admissionOpen();
      const m = await mission();
      const late = await mission();
      const a = await db.pool.connect();
      const b = await db.pool.connect();
      try {
        await a.query("BEGIN");
        await a.query("SET LOCAL ROLE service_role");
        expect((await a.query("SELECT agent_item_settlement_admit_locked() AS r")).rows[0].r).toBe(true);
        await b.query("SET lock_timeout = '500ms'");
        await expect(b.query(SWITCH_OFF)).rejects.toThrow(/lock timeout/);
        expect((await a.query(ACCEPT, m.params)).rows[0].a).toMatchObject({ success: true, reserved_credits: RESERVE });
        await a.query("COMMIT");
        await b.query(SWITCH_OFF);
        expect(await drain(b)).toBe(1);
        const before = await money();
        expect(await accept(late)).toEqual({ success: false, error: "settle_unavailable" });
        expect(await money()).toEqual(before);
      } finally {
        await a.query("ROLLBACK").catch(() => undefined);
        a.release(); b.release();
      }
    });

    it("a legacy card with the switch off accepts as before (one hold)", async () => {
      const m = await mission(false);
      expect(await accept(m)).toMatchObject({ success: true, reserved_credits: 215 });
      expect((await money()).holds).toBe(1);
    });
  });

  describe("(b) only a compatible caller claims an itemized job", () => {
    async function approvedItemized() {
      await admissionOpen();
      const m = await mission();
      expect(await accept(m)).toMatchObject({ success: true });
      expect(await missionRow(m.id)).toMatchObject({ status: "approved", worker_id: null });
      return m;
    }
    const oldWorkers = async () => {
      await beat("old-stale", 300, false);
      await beat("worker-n", 0, false); // N's id, beat rewritten by an old build (no caps)
      return ["old-stale", "old-nobeat", "worker-n"];
    };

    it("old callers (stale beat, no beat row, a reused id) get 0 rows through the 2-arg form; N with the cap takes it; on takeover only N2 with the cap", async () => {
      const m = await approvedItemized();
      for (const o of await oldWorkers()) expect(await claim(o)).toEqual([]);
      expect(await missionRow(m.id)).toMatchObject({ status: "approved", worker_id: null });
      await beat("worker-n", 1, true);
      expect(await claim("worker-n", '["item_settlement_v1"]')).toEqual([{ id: m.id, status: "executing", worker_id: "worker-n" }]);
      await db.pool.query("UPDATE missions SET lease_until = now() - interval '1 second' WHERE id=$1", [m.id]);
      for (const o of await oldWorkers()) expect(await claim(o)).toEqual([]);
      expect(await claim("worker-n2", '["item_settlement_v1"]')).toEqual([{ id: m.id, status: "executing", worker_id: "worker-n2" }]);
    });

    it.each([["[]"], ["null"], ['{"item_settlement_v1":true}'], ['["item_settlement_v2"]']])("caps %s on the 3-arg form → 0 rows", async (caps) => {
      const m = await approvedItemized();
      expect(await claim("worker-n", caps)).toEqual([]);
      expect(await missionRow(m.id)).toMatchObject({ status: "approved", worker_id: null });
    });
  });

  describe("(c) counter-cases: legacy unchanged", () => {
    it.each([["2-arg", undefined], ["3-arg", '["item_settlement_v1"]']] as const)("a legacy accepted mission is claimed by the %s form", async (_n, caps) => {
      const m = await mission(false);
      expect(await accept(m)).toMatchObject({ success: true });
      expect(await claim("worker-x", caps)).toEqual([{ id: m.id, status: "executing", worker_id: "worker-x" }]);
    });
    it.each([["2-arg", undefined], ["3-arg", '["item_settlement_v1"]']] as const)("a planning-phase mission (no quote) is claimed by the %s form", async (_n, caps) => {
      await db.pool.query("INSERT INTO missions (id,user_id,request_text,status,plan) VALUES ('msn_queued01',$1,'طلب','queued','{}')", [user]);
      expect(await claim("worker-x", caps)).toEqual([{ id: "msn_queued01", status: "planning", worker_id: "worker-x" }]);
    });
    it("a legacy job claimed by the 2-arg form settles through the finalizer as on main (7 rows × 10 = 70)", async () => {
      const m = await mission(false);
      expect(await accept(m)).toMatchObject({ success: true });
      expect(await claim("worker-x")).toHaveLength(1);
      const { job_id: job } = await missionRow(m.id);
      const value = {
        version: 1, job_id: job, snapshot_sha: "c".repeat(64), xlsx_sha: "a".repeat(64), csv_sha: "b".repeat(64),
        xlsx_path: `${user}/${job}/sealed/${"a".repeat(64)}/result.xlsx`, csv_path: `${user}/${job}/sealed/${"a".repeat(64)}/result.csv`,
        physical_units: 7, billable_units: 7, counts: { base: 7 }, stage_units: null, cost_usd: 0.001, release_reason: null,
      };
      const j = (op: string, trial: string | null = null, v: unknown = null) =>
        db.pool.query("SELECT claim_agent_delivery_attempt_atomic($1,'worker-x',$2,$3,$4) AS a", [m.id, op, trial, v]).then((r) => r.rows[0].a);
      await j("begin");
      const trial = randomUUID();
      expect(await j("claim", trial)).toMatchObject({ kind: "attempt" });
      expect(await j("bind_candidate", trial, { path: "settlement/candidate-fixture.xlsx", xlsx_sha: "a".repeat(64) })).toMatchObject({ kind: "bound" });
      expect(await j("bind_snapshot", trial, value)).toMatchObject({ kind: "bound" });
      const done = (await db.pool.query("SELECT finalize_agent_delivery_atomic($1,'worker-x',$2,'deliver',$3) AS a", [m.id, value, trial])).rows[0].a;
      expect(done).toMatchObject({ success: true, kind: "settled", charged_credits: 70, refunded_credits: 145 });
    });
  });

  describe("(d) a late itemized payload across the final rollback state", () => {
    it("ready() yes → rollback steps 1, 2 (drain 0), 4 → the resumed payload gets settle_unavailable with zero writes and no claim; legacy accepts and claims", async () => {
      await admissionOpen();
      const m = await mission();
      const a = await db.pool.connect();
      const b = await db.pool.connect();
      try {
        expect((await a.query("SELECT agent_item_settlement_ready() AS r")).rows[0].r).toBe(true);
        await b.query(SWITCH_OFF);
        expect(await drain(b)).toBe(0);
        await b.query(rollbackStep(4));
        expect((await db.pool.query("SELECT to_regprocedure('public.settle_job_by_items_atomic(text,jsonb,numeric,text)') AS f")).rows[0].f).toBeNull();
        const before = await money();
        expect(await accept(m, a)).toEqual({ success: false, error: "settle_unavailable" });
        expect(await money()).toEqual(before);
        expect(await missionRow(m.id)).toMatchObject({ status: "plan_ready", job_id: null, quote_id: null });
        expect((await claim("old-1")).filter((r) => r.id === m.id)).toEqual([]);
        expect((await claim("worker-n", '["item_settlement_v1"]')).filter((r) => r.id === m.id)).toEqual([]);
        expect(await drain()).toBe(0);

        const legacy = await mission(false);
        expect(await accept(legacy)).toMatchObject({ success: true, reserved_credits: 215 });
        expect(await claim("old-1")).toEqual([{ id: legacy.id, status: "executing", worker_id: "old-1" }]);
      } finally { a.release(); b.release(); }
    });

    it("fail-first control: the restored 20261121010000 accept (v3's rollback) takes a hold for the same payload", async () => {
      await admissionOpen();
      const m = await mission();
      await db.exec(SWITCH_OFF);
      await db.exec(rollbackStep(4));
      await db.exec(sqlFile(ACCEPT_1121));
      expect(await accept(m)).toMatchObject({ success: true, reserved_credits: RESERVE });
      expect((await money()).holds).toBe(1);
    });
  });

  describe("migration 20261212020000 itself", () => {
    const bodies = `SELECT string_agg(pg_get_functiondef(p.oid), E'\\n' ORDER BY p.oid::regprocedure::text) AS d FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('accept_mission_quote_atomic','agent_claim_mission','agent_claim_mission_core','agent_quote_item_itemized','agent_item_settlement_admit_locked','agent_item_settlement_ready')`;
    it("re-applying it succeeds (the guard accepts its own wrapper) and leaves every body byte-identical", async () => {
      const before = (await db.pool.query(bodies)).rows[0].d;
      await db.exec(sqlFile(V3));
      expect((await db.pool.query(bodies)).rows[0].d).toBe(before);
    });
    it("the md5 guard: a one-space-different live 2-arg body → the migration fails and nothing is applied", async () => {
      await db.reset({ extraSql: [...base(), SUPABASE_SERVICE_ROLE] });
      const changed = sqlFile("docs/proposals/agent-worker/02_agent_claim_function.sql").replace("v_status text;", "v_status  text;");
      await db.exec(changed);
      const before = (await db.pool.query(bodies)).rows[0].d;
      await expect(db.exec(sqlFile(V3))).rejects.toThrow(/unknown live body/);
      await db.pool.query("ROLLBACK").catch(() => undefined);
      expect((await db.pool.query(bodies)).rows[0].d).toBe(before);
      expect((await db.pool.query("SELECT to_regprocedure('public.agent_claim_mission_core(text,integer,boolean)') AS f")).rows[0].f).toBeNull();
    });
    it("grants: the core and the items settle have no caller role; the wrappers, the accept and the helpers are service_role only", async () => {
      const priv = async (fn: string) => (await db.pool.query(
        `SELECT concat_ws(',', has_function_privilege('anon',$1,'EXECUTE'), has_function_privilege('authenticated',$1,'EXECUTE'), has_function_privilege('service_role',$1,'EXECUTE')) AS p`, [fn])).rows[0].p;
      expect(await priv("public.agent_claim_mission_core(text,integer,boolean)")).toBe("f,f,f");
      expect(await priv("public.settle_job_by_items_atomic(text,jsonb,numeric,text)")).toBe("f,f,f");
      for (const fn of ["public.agent_claim_mission(text,integer)", "public.agent_claim_mission(text,integer,jsonb)", "public.agent_quote_item_itemized(jsonb)",
        "public.agent_item_settlement_admit_locked()", "public.accept_mission_quote_atomic(text,uuid,uuid,jsonb,timestamptz,text,text,jsonb,numeric,text[],timestamptz,integer)"]) {
        expect(await priv(fn), fn).toBe("f,f,t");
      }
    });
  });
});
