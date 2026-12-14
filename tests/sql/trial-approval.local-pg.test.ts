import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { types, type Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { approveMissionOnce } from "../../src/lib/agentMission/approval";
import { addonJobId, addonQuoteId, approveAddonOnce } from "../../src/lib/agentMission/addonSettlement";
import { priceMissionByCode } from "../../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../../src/lib/agentMission/plan";
import { TRIAL_DAY_DONE_AR } from "../../src/lib/trialText";
import { SPEND_CAP_REASON_AR } from "../../src/functions/shared/rateLimits";
import { addonRowOf } from "../helpers/addonWorld";
import { cleanMutants, loadMutant } from "../helpers/mutants";
import { assertScratchPgTarget, createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";
import * as S from "./helpers/trialScenarios";

/**
 * DT-20261213-trial-points PR-B7 (PLAN §B6, P0-3, D-0603(3); CTO D-0621 GAP 2 (a)): the approval's trial run admission is owned by ONE attempt and
 * given back ONLY on a clean refusal that the SQL proves (no job, no res_ hold of the mission quote OR of its add-on quote).
 *
 * What is real here: the scratch PostgreSQL with every repo migration (trial caps B1 + the B7 release proof), the money SQL
 * (`accept_mission_quote_atomic`, `create_quote_atomic`, `accept_quote_atomic`, `claim_job_chunk`), `approveMissionOnce` and `approveAddonOnce`.
 * What is stubbed: ONLY the pricing layer of `approveMission` (lifecycle.ts: plan re-price checks). The stub calls the REAL
 * `accept_mission_quote_atomic` and maps its answer exactly like lifecycle.ts:146-176 (success / clean refusal body / error = approval_pending).
 * Never Supabase. Mutants: TS ones here (loadMutant), the SQL one in trial-mutants.local-pg.test.ts (X15) and inline below.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

type Step = "real" | "lost_after_commit" | "error_before" | { code: string; afterReal?: boolean };
const money = vi.hoisted(() => ({ next: [] as Array<unknown> }));
vi.mock("../../src/lib/agentMission/lifecycle", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, approveMission: (client: any, mission: any, options: any) => (money.next.shift() as any)(client, mission, options) };
});

const RESERVE = 215;
const HASH = "a".repeat(64);
/** The money step of approveMission (lifecycle.ts:146-176) without the plan pricing: the REAL accept_mission_quote_atomic, the same answer mapping. */
const moneyStep = (step: Step) => async (client: any, mission: any, options: any) => {
  const pending = { ok: false, code: "approval_pending", messageAr: "pending" };
  if (step === "error_before") return pending;
  const quoteId = `quote_${randomUUID().replace(/-/g, "").slice(0, 24)}`; // the SQL takes quote_ + 24 hex
  const response = await client.rpc("accept_mission_quote_atomic", {
    p_mission_id: mission.id, p_user_id: mission.user_id, p_actor_id: options.atomicMission.actorId,
    p_expected_plan: mission.plan, p_expected_updated_at: options.atomicMission.expectedUpdatedAt,
    p_quote_id: quoteId, p_quote_hash: HASH,
    p_items: [{ missionId: mission.id, capabilitySlug: "agent-mission", endpointId: "agent-mission", unitPricePoints: 10, targetVolumeMin: 1, targetVolumeMax: 20 }],
    p_total_points: RESERVE, p_output_formats: ["xlsx"], p_expires_at: new Date(Date.now() + 3_600_000).toISOString(), p_lease_seconds: 21_600,
  });
  if (step === "lost_after_commit") return pending; // committed, the answer never arrived
  if (typeof step === "object") return { ok: false, code: step.code, messageAr: step.code }; // a clean refusal body (after the real call ran)
  if (response?.error) return pending;
  const body = response?.data;
  if (body?.success === true) return { ok: true, jobId: body.job_id, quoteId, reservePoints: RESERVE, unitPricePoints: 10 };
  if (body?.success !== false) return pending;
  return { ok: false, code: body.error, messageAr: body.error };
};

// ------------------------------------------------------------ a supabase-shaped client over one pg session (only what the two approval paths use)
types.setTypeParser(1184, (v: string) => new Date(v).toISOString()); // timestamptz -> ISO string, as supabase-js returns it
types.setTypeParser(1700, (v: string) => Number(v)); // numeric -> number (reserved_credits, delta)
interface Calls { rpc: Array<{ name: string; args: any }> }
function pgClient(c: Client, calls: Calls = { rpc: [] }, wrap: Record<string, (real: () => Promise<any>) => Promise<any>> = {}) {
  const jsonish = (v: unknown) => (v !== null && typeof v === "object" && !(Array.isArray(v) && v.every((x) => typeof x === "string")) ? JSON.stringify(v) : v);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    calls.rpc.push({ name, args });
    const keys = Object.keys(args);
    const run = async () => {
      try {
        const r = await c.query(`SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) AS r`, keys.map((k) => jsonish(args[k])));
        return { data: r.rows[0].r, error: null };
      } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
    };
    return wrap[name] ? wrap[name](run) : run();
  };
  const from = (table: string) => {
    let op: "select" | "update" | "insert" = "select";
    let cols = "*";
    let returning = false;
    let values: Record<string, unknown> = {};
    const where: Array<[string, "=" | "is", unknown]> = [];
    const exec = async (single: boolean) => {
      const params: unknown[] = [];
      const p = (v: unknown) => { params.push(jsonish(v)); return `$${params.length}`; };
      const cond = where.length ? ` WHERE ${where.map(([k, o, v]) => (o === "is" ? `${k} IS ${v === null ? "NULL" : p(v)}` : `${k} = ${p(v)}`)).join(" AND ")}` : "";
      let sql: string;
      if (op === "select") sql = `SELECT ${cols} FROM public.${table}${cond}`;
      else if (op === "update") sql = `UPDATE public.${table} SET ${Object.keys(values).map((k) => `${k} = ${p(values[k])}`).join(", ")}${cond}${returning ? ` RETURNING ${cols}` : ""}`;
      else sql = `INSERT INTO public.${table} (${Object.keys(values).join(", ")}) VALUES (${Object.keys(values).map((k) => p(values[k])).join(", ")})`;
      try {
        const r = await c.query(sql, params);
        if (single) return { data: r.rows[0] ?? null, error: null };
        return { data: op === "select" || returning ? r.rows : null, error: null };
      } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
    };
    const q: any = {
      select: (s = "*") => { cols = s; if (op !== "select") returning = true; return q; },
      update: (v: Record<string, unknown>) => { op = "update"; values = v; return q; },
      insert: (v: Record<string, unknown>) => { op = "insert"; values = v; return q; },
      eq: (k: string, v: unknown) => { where.push([k, "=", v]); return q; },
      is: (k: string, v: unknown) => { where.push([k, "is", v]); return q; },
      maybeSingle: () => exec(true),
      then: (res: any, rej: any) => exec(false).then(res, rej),
    };
    return q;
  };
  return { rpc, from, calls };
}

// ------------------------------------------------------------ fixtures
const oneStagePlan = (): PricedPlan => {
  const stages = [{ key: "places", parent_key: null, title_ar: "الأماكن", endpoint_id: "synthetic.places", planned_rows: 10, expected_rows: 10,
    measured_cost_per_row_usd: 0.0195, deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [] }] as any;
  return { summary_ar: "خطة.", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
};
const STAMP = "2026-12-13T10:00:00.123Z";

describe.skipIf(!scratchPgTarget())("trial approval: owned attempts, release only on proof (PR-B7)", () => {
  let db: ScratchDb;
  let a: Client;
  let b: Client;
  const extra: Client[] = [];

  beforeAll(async () => {
    db = createScratchDb();
    db.sql(readFileSync("docs/proposals/agent-worker/01_agent_tables.sql", "utf8"));
    // the mission money function needs the missions tables (as in mission-approval.local-pg.test.ts): applied again once they exist
    db.sql(readFileSync("supabase/migrations/20261121010000_accept_mission_quote_atomic.sql", "utf8"));
    db.sql("GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role");
    const database = db.sql("SELECT current_database()");
    a = await S.connectTo(database);
    b = await S.connectTo(database);
    extra.push(a, b);
  }, 180_000);
  afterAll(async () => {
    cleanMutants();
    await S.closeSide();
    await Promise.all(extra.map((c) => c.end().catch(() => undefined)));
    db?.drop();
  });
  beforeEach(async () => { money.next.length = 0; vi.stubEnv("JOB_MAX_POINTS_CAP", ""); await S.reset(a); }); // the code cap, not this host's env
  afterEach(() => { vi.unstubAllEnvs(); });

  /** A trial account (no top-up; its points are a grant) or a paying one (a top-up). */
  async function user(points: number, paying = false): Promise<string> {
    const id = randomUUID();
    const email = `u${id.slice(0, 8)}@example.com`;
    await a.query(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())`, [id, email]);
    await a.query(`INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, email]);
    if (points > 0) await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, $3, $4, 'seed')`, [`seed_${id}`, id, points, paying ? "topup" : "grant"]);
    return id;
  }
  async function mission(owner: string): Promise<string> {
    const id = `msn_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan, updated_at) VALUES ($1, $2, $2, 'synthetic', 'plan_ready', $3::jsonb, $4)`,
      [id, owner, JSON.stringify(oneStagePlan()), STAMP]);
    return id;
  }
  async function addon(owner: string, attempt = 1): Promise<string> {
    const row = addonRowOf({ kind: "review", userId: owner, attempt, of: `msn_${randomUUID().replace(/-/g, "").slice(0, 20)}` });
    await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, $3, 'plan_ready', $4::jsonb)`,
      [row.id, owner, row.request_text, JSON.stringify(row.plan)]);
    return row.id;
  }
  const runAdmissions = async (m: string) => (await a.query(`SELECT attempt_id, state FROM public.trial_admissions WHERE mission_id = $1 AND phase = 'run' ORDER BY id`, [m])).rows as Array<{ attempt_id: string | null; state: string }>;
  const row = async (m: string) => (await a.query(`SELECT status, job_id, quote_id FROM public.missions WHERE id = $1`, [m])).rows[0];
  const reserves = async (u: string) => Number((await a.query(`SELECT count(*) n FROM public.credit_ledger WHERE user_id = $1 AND type = 'reserve'`, [u])).rows[0].n);
  const attemptOf = (calls: Calls) => calls.rpc.find((r) => r.name === "trial_admit_atomic")?.args.p_attempt_id as string;
  const releaseCalls = (calls: Calls) => calls.rpc.filter((r) => r.name === "trial_release_admission_atomic");
  const approve = (client: ReturnType<typeof pgClient>, id: string, owner: string, mod: { approveMissionOnce: typeof approveMissionOnce } = { approveMissionOnce }) =>
    mod.approveMissionOnce(client, { id, actorId: owner, expectUserId: owner, llmCap: "admitted" });
  const approveAddon = (client: ReturnType<typeof pgClient>, id: string, owner: string, mod: { approveAddonOnce: typeof approveAddonOnce } = { approveAddonOnce }) =>
    mod.approveAddonOnce(client, { id, actorId: owner, expectUserId: owner });

  // ------------------------------------------------------------ must-pass (PLAN §6 row P0-3)
  it("concurrent approve: loser keeps winner's admission (8 real races on two sessions)", async () => {
    for (let i = 0; i < 8; i += 1) {
      await S.reset(a); // each race starts on an empty pool (8 run admissions would fill the pool day cap)
      const u = await user(10_000);
      const m = await mission(u);
      money.next.push(moneyStep("real"), moneyStep("real"));
      const [r1, r2] = await Promise.all([approve(pgClient(a), m, u), approve(pgClient(b), m, u)]);
      expect([r1, r2].filter((r) => r.ok), `race ${i}`).toHaveLength(1);
      expect([r1, r2].find((r) => !r.ok)).toMatchObject({ ok: false, code: expect.stringMatching(/^(already_approved|not_plan_ready|stale_plan|trial_cap)$/) });
      expect(await row(m)).toMatchObject({ status: "approved", job_id: expect.any(String) });
      const adm = await runAdmissions(m);
      expect(adm, `race ${i}: one admission, still counted`).toEqual([{ attempt_id: expect.any(String), state: "open" }]);
      expect(await reserves(u)).toBe(1);
    }
  }, 120_000);

  it("concurrent approve: the OWNER loses with a clean code after the other attempt won: its release is refused by the SQL, the admission stays", async () => {
    const u = await user(10_000);
    const m = await mission(u);
    const owner = pgClient(a);
    // the owner admits first; before its money step runs, the second attempt (reusing the owner's admission, owned:false) approves for real
    money.next.push(async (client: any, mission: any, options: any) => {
      money.next.push(moneyStep("real"));
      const other = await approve(pgClient(b), m, u);
      expect(other).toMatchObject({ ok: true });
      return moneyStep({ code: "stale_plan" })(client, mission, options); // the owner's own accept answers a clean refusal
    });
    const out = await approve(owner, m, u);
    expect(out).toMatchObject({ ok: false, code: "stale_plan" });
    expect(releaseCalls(owner.calls)).toHaveLength(1); // the owner asked (stale_plan is a clean code) ...
    expect(await runAdmissions(m)).toEqual([{ attempt_id: attemptOf(owner.calls), state: "open" }]); // ... and the SQL refused: job set, status approved
  });

  it("lost success reply keeps admission (the accept committed, the answer never arrived: approval_pending)", async () => {
    const u = await user(10_000);
    const m = await mission(u);
    const c = pgClient(a);
    money.next.push(moneyStep("lost_after_commit"));
    expect(await approve(c, m, u)).toMatchObject({ ok: false, code: "approval_pending" });
    expect(releaseCalls(c.calls)).toHaveLength(0);
    expect(await runAdmissions(m)).toEqual([{ attempt_id: attemptOf(c.calls), state: "open" }]);
    expect(await row(m)).toMatchObject({ status: "approved", job_id: expect.any(String) });
  });

  it("an rpc error before any money (approval_pending) keeps the admission too: never released without a clean refusal body", async () => {
    const u = await user(10_000);
    const m = await mission(u);
    const c = pgClient(a);
    money.next.push(moneyStep("error_before"));
    expect(await approve(c, m, u)).toMatchObject({ ok: false, code: "approval_pending" });
    expect(releaseCalls(c.calls)).toHaveLength(0);
    expect(await runAdmissions(m)).toEqual([{ attempt_id: attemptOf(c.calls), state: "open" }]);
  });

  it("clean insufficient_balance releases exactly the owned attempt", async () => {
    await S.reset(a, { accountDayUsd: 5 }); // room for two run admissions on one account (this one + the other tab's)
    const u = await user(10); // a grant far below the 215-point hold
    const m = await mission(u);
    const other = await mission(u);
    await a.query(`SELECT public.trial_admit_atomic($1, 'run', 'att_other_tab')`, [other]);
    const c = pgClient(a);
    money.next.push(moneyStep("real"));
    expect(await approve(c, m, u)).toMatchObject({ ok: false, status: 402, code: "insufficient_balance" });
    expect(releaseCalls(c.calls)).toHaveLength(1);
    expect(await runAdmissions(m)).toEqual([{ attempt_id: attemptOf(c.calls), state: "released" }]);
    expect(await runAdmissions(other)).toEqual([{ attempt_id: "att_other_tab", state: "open" }]);
    expect(await row(m)).toMatchObject({ status: "plan_ready", job_id: null });
    expect(await reserves(u)).toBe(0);
  });

  it("insufficient_balance on an admission another attempt owns: no release is asked, it stays counted", async () => {
    const u = await user(10);
    const m = await mission(u);
    await a.query(`SELECT public.trial_admit_atomic($1, 'run', 'att_other_tab')`, [m]);
    const c = pgClient(a);
    money.next.push(moneyStep("real"));
    expect(await approve(c, m, u)).toMatchObject({ ok: false, code: "insufficient_balance" });
    expect(releaseCalls(c.calls)).toHaveLength(0);
    expect(await runAdmissions(m)).toEqual([{ attempt_id: "att_other_tab", state: "open" }]);
  });

  it("trial at its day cap: refused 429 with the approved Arabic text BEFORE any money call; no quote, no hold", async () => {
    const u = await user(10_000);
    const m = await mission(u);
    await a.query(`UPDATE public.settings_private SET value = value || '{"accountDayUsd": 0}'::jsonb WHERE key = 'trial_limits'`);
    const c = pgClient(a);
    expect(await approve(c, m, u)).toEqual({ ok: false, status: 429, error: TRIAL_DAY_DONE_AR, code: "trial_cap" });
    expect(c.calls.rpc.map((r) => r.name)).toEqual(["trial_admit_atomic"]);
    expect(await row(m)).toMatchObject({ status: "plan_ready", job_id: null });
    expect(await runAdmissions(m)).toEqual([]);
  });

  it("the admission rpc fails: refused 503 (fail closed), no money call", async () => {
    const u = await user(10_000);
    const m = await mission(u);
    const c = pgClient(a, { rpc: [] }, { trial_admit_atomic: async () => ({ data: null, error: { message: "boom" } }) });
    expect(await approve(c, m, u)).toEqual({ ok: false, status: 503, error: SPEND_CAP_REASON_AR, code: "trial_cap" });
    expect(c.calls.rpc.map((r) => r.name)).toEqual(["trial_admit_atomic"]);
    expect(await reserves(u)).toBe(0);
  });

  it("shadow mode at the cap: the approval goes through (logs only), one admission marked would_refuse", async () => {
    const u = await user(10_000);
    const m = await mission(u);
    await a.query(`UPDATE public.settings_private SET value = value || '{"mode": "shadow", "accountDayUsd": 0}'::jsonb WHERE key = 'trial_limits'`);
    money.next.push(moneyStep("real"));
    expect(await approve(pgClient(a), m, u)).toMatchObject({ ok: true });
    expect((await a.query(`SELECT would_refuse FROM public.trial_admissions WHERE mission_id = $1`, [m])).rows).toEqual([{ would_refuse: "account_day" }]);
  });

  it("paying account: approved, no admission row, no release rpc", async () => {
    const u = await user(10_000, true);
    const m = await mission(u);
    const c = pgClient(a);
    money.next.push(moneyStep("real"));
    expect(await approve(c, m, u)).toMatchObject({ ok: true });
    expect(await runAdmissions(m)).toEqual([]);
    expect(releaseCalls(c.calls)).toHaveLength(0);
  });

  // ------------------------------------------------------------ add-ons (the real add-on money SQL)
  it("add-on: concurrent + approval_unverified keep admission", async () => {
    // concurrent: one claim wins, the other answers already_approved; the one admission stays counted
    const u = await user(10_000);
    const id = await addon(u);
    const [r1, r2] = await Promise.all([approveAddon(pgClient(a), id, u), approveAddon(pgClient(b), id, u)]);
    expect([r1, r2].filter((r) => r.ok)).toHaveLength(1);
    expect(await runAdmissions(id)).toEqual([{ attempt_id: expect.any(String), state: "open" }]);
    expect(await reserves(u)).toBe(1);
    // approval_unverified: accept committed but answered an error; the row goes back to waiting, the admission stays counted
    const u2 = await user(10_000);
    const id2 = await addon(u2);
    const c = pgClient(a, { rpc: [] }, { accept_quote_atomic: async (run) => { await run(); return { data: null, error: { message: "lost" } }; } });
    expect(await approveAddon(c, id2, u2)).toMatchObject({ ok: false, code: "approval_unverified" });
    expect(releaseCalls(c.calls)).toHaveLength(0);
    expect(await runAdmissions(id2)).toEqual([{ attempt_id: attemptOf(c.calls), state: "open" }]);
    expect(await reserves(u2)).toBe(1);
  });

  it("add-on success reply lost keeps admission (the SQL proof covers the add-on quote, CTO D-0621 GAP 2)", async () => {
    const u = await user(10_000);
    const id = await addon(u);
    const c = pgClient(a, { rpc: [] }, { accept_quote_atomic: async (run) => { await run(); throw new Error("the answer of accept_quote_atomic was lost"); } });
    const out = await approveAddon(c, id, u);
    expect(out.ok).toBe(false);
    const attempt = attemptOf(c.calls);
    expect(await runAdmissions(id)).toEqual([{ attempt_id: attempt, state: "open" }]);
    expect(await row(id)).toMatchObject({ status: "plan_ready", job_id: null, quote_id: null }); // nothing on the row says money moved ...
    expect(Number((await a.query(`SELECT count(*) n FROM public.credit_ledger WHERE id = 'res_' || $1`, [addonJobId(addonQuoteId(id))])).rows[0].n)).toBe(1); // ... but the hold is there
    // so even a release asked by the owner itself is refused: the B7 EXISTS sees the add-on's res_ row
    expect((await a.query(`SELECT public.trial_release_admission_atomic($1, $2) r`, [id, attempt])).rows[0].r).toEqual({ released: false, reason: "not_proved" });
    expect(await runAdmissions(id)).toEqual([{ attempt_id: attempt, state: "open" }]);
    // the mutant inline (D-0621: drop the add-on check = RED): the B1 body releases this very admission
    const mutated = readFileSync("supabase/migrations/20261213110100_trial_release_addon.sql", "utf8")
      .replace(/\n {5}OR EXISTS \(\n {11}SELECT 1 FROM public\.credit_ledger l WHERE l\.id = 'res_job_quote_' \|\| md5\('quote_addon_' \|\| p_mission_id\)\)/, "");
    expect(mutated).not.toContain("md5('quote_addon_' || p_mission_id)"); // the check itself is gone (the header comment still names it)
    await a.query("BEGIN");
    try {
      await a.query(mutated);
      expect((await a.query(`SELECT public.trial_release_admission_atomic($1, $2) r`, [id, attempt])).rows[0].r).toEqual({ released: true });
    } finally { await a.query("ROLLBACK"); }
    expect(await runAdmissions(id)).toEqual([{ attempt_id: attempt, state: "open" }]);
  });

  it("add-on clean insufficient_balance releases exactly the owned attempt (inside revertAfterCleanRefusal only)", async () => {
    const u = await user(1);
    const id = await addon(u);
    const c = pgClient(a);
    expect(await approveAddon(c, id, u)).toMatchObject({ ok: false, status: 402, code: "insufficient_balance" });
    expect(releaseCalls(c.calls)).toHaveLength(1);
    expect(await runAdmissions(id)).toEqual([{ attempt_id: attemptOf(c.calls), state: "released" }]);
    expect(await row(id)).toMatchObject({ status: "plan_ready", job_id: null });
  });

  it("add-on at the trial cap: refused 429 before the claim, the row untouched", async () => {
    const u = await user(10_000);
    const id = await addon(u);
    await a.query(`UPDATE public.settings_private SET value = value || '{"accountDayUsd": 0}'::jsonb WHERE key = 'trial_limits'`);
    const c = pgClient(a);
    expect(await approveAddon(c, id, u)).toEqual({ ok: false, status: 429, error: TRIAL_DAY_DONE_AR, code: "trial_cap" });
    expect(c.calls.rpc.map((r) => r.name)).toEqual(["trial_admit_atomic"]);
    expect(await row(id)).toMatchObject({ status: "plan_ready" });
  });

  // ------------------------------------------------------------ TS mutants (each must turn a test above RED)
  const APPROVAL = "src/lib/agentMission/approval.ts";
  const ADDON = "src/lib/agentMission/addonSettlement.ts";
  it("mutant B7-T1: release on ANY refusal (not only a clean body) = RED (approval_pending released)", async () => {
    const mod = (await loadMutant<{ approveMissionOnce: typeof approveMissionOnce }>(APPROVAL, [{ from: " && TRIAL_RELEASE_CODES.has(result.code)) {", to: ") {" }])).module;
    const u = await user(10_000);
    const m = await mission(u);
    money.next.push(moneyStep("error_before"));
    await approve(pgClient(a), m, u, mod);
    expect((await runAdmissions(m))[0].state).toBe("released"); // the guarded code keeps it open (test above)
  });
  it("mutant B7-T2: release without owning the admission = RED (a release rpc is asked for another tab's admission)", async () => {
    const mod = (await loadMutant<{ approveMissionOnce: typeof approveMissionOnce }>(APPROVAL, [{ from: "admitted.trial === true && admitted.owned === true && TRIAL_RELEASE", to: "admitted.trial === true && TRIAL_RELEASE" }])).module;
    const u = await user(10);
    const m = await mission(u);
    await a.query(`SELECT public.trial_admit_atomic($1, 'run', 'att_other_tab')`, [m]);
    const c = pgClient(a);
    money.next.push(moneyStep("real"));
    await approve(c, m, u, mod);
    expect(releaseCalls(c.calls)).toHaveLength(1);
  });
  it("mutant B7-T3: an admission rpc error treated as admitted = RED (money moves)", async () => {
    const mod = (await loadMutant<{ approveMissionOnce: typeof approveMissionOnce }>(APPROVAL, [{ from: "  if (!admitted) return bad(503, SPEND_CAP_REASON_AR, \"trial_cap\");", to: "  if (!admitted) admitted = { ok: true, trial: false };" }])).module;
    const u = await user(10_000);
    const m = await mission(u);
    money.next.push(moneyStep("real"));
    const c = pgClient(a, { rpc: [] }, { trial_admit_atomic: async () => ({ data: null, error: { message: "boom" } }) });
    expect(await approve(c, m, u, mod)).toMatchObject({ ok: true });
    expect(await reserves(u)).toBe(1);
  });
  it("mutant B7-T4: the trial refusal ignored = RED (approved past the cap)", async () => {
    const mod = (await loadMutant<{ approveMissionOnce: typeof approveMissionOnce }>(APPROVAL, [{ from: "  if (admitted.ok !== true) return bad(429, TRIAL_DAY_DONE_AR, \"trial_cap\");", to: "" }])).module;
    const u = await user(10_000);
    const m = await mission(u);
    await a.query(`UPDATE public.settings_private SET value = value || '{"accountDayUsd": 0}'::jsonb WHERE key = 'trial_limits'`);
    money.next.push(moneyStep("real"));
    expect(await approve(pgClient(a), m, u, mod)).toMatchObject({ ok: true });
  });
  it("mutant B7-A1: the add-on releases an admission it does not own = RED", async () => {
    const mod = (await loadMutant<{ approveAddonOnce: typeof approveAddonOnce }>(ADDON, [{ from: "  const ownsTrialAdmission = admitted.trial === true && admitted.owned === true;", to: "  const ownsTrialAdmission = admitted.trial === true;" }])).module;
    const u = await user(1);
    const id = await addon(u);
    await a.query(`SELECT public.trial_admit_atomic($1, 'run', 'att_other_tab')`, [id]);
    const c = pgClient(a);
    await approveAddon(c, id, u, mod);
    expect(releaseCalls(c.calls)).toHaveLength(1);
  });
  it("mutant B7-A2: the add-on's trial refusal ignored = RED (claimed past the cap)", async () => {
    const mod = (await loadMutant<{ approveAddonOnce: typeof approveAddonOnce }>(ADDON, [{ from: "  if (admitted.ok !== true) return { ok: false, status: 429, error: TRIAL_DAY_DONE_AR, code: \"trial_cap\" };", to: "" }])).module;
    const u = await user(10_000);
    const id = await addon(u);
    await a.query(`UPDATE public.settings_private SET value = value || '{"accountDayUsd": 0}'::jsonb WHERE key = 'trial_limits'`);
    expect(await approveAddon(pgClient(a), id, u, mod)).toMatchObject({ ok: true });
  });
  it("mutant B7-A3: the add-on releases on approval_unverified = RED (the hold exists, but the TS asked anyway)", async () => {
    const mod = (await loadMutant<{ approveAddonOnce: typeof approveAddonOnce }>(ADDON, [{
      from: "    if (accepted?.error) { await revert(\"approval_unverified\");",
      to: "    if (accepted?.error) { if (ownsTrialAdmission) await client.rpc(\"trial_release_admission_atomic\", { p_mission_id: input.id, p_attempt_id: attemptId }); await revert(\"approval_unverified\");" }])).module;
    const u = await user(10_000);
    const id = await addon(u);
    const c = pgClient(a, { rpc: [] }, { accept_quote_atomic: async (run) => { await run(); return { data: null, error: { message: "lost" } }; } });
    await approveAddon(c, id, u, mod);
    expect(releaseCalls(c.calls)).toHaveLength(1);
  });
});
