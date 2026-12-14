import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";
import * as S from "./helpers/trialScenarios";
import type { PricedPlan } from "../../src/lib/agentMission/plan";
import { sampleVersionOf } from "../../src/lib/agentMission/overLimit";
import { chargeForDelivered } from "../../src/lib/agentMission/price";
import { sampleKeysSha } from "../../src/lib/agentMission/priorDelivery";

/**
 * DT-20261213-trial-points PR-G (HoCR G1-G P1-3, G4): the compiled X sample of the stored plan (wallet 226) settles through the REAL
 * accept_mission_quote_atomic and finalize_agent_delivery_atomic on the real migrations in a scratch Postgres (DIGR_TEST_PG). Never Supabase.
 * The numbers: N = 410 at u = 0.478157, hold 226, charge ceil(410 x u) = 197; F = 500, P = 240, so the rest is 90 rows up to 43 (197 + 43 = 240).
 * No SQL changes in PR-G: this proves the existing functions accept the compiled sample's pin as it is.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

type Json = Record<string, unknown>;
const STORED = JSON.parse(readFileSync("tests/fixtures/trial-compiled-x-500.json", "utf8")) as PricedPlan;
const WALLET = 226;
const U = 0.478157;
const WORKER = "worker-prg";
const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Json).sort(([p], [q2]) => (p < q2 ? -1 : p > q2 ? 1 : 0))) : x));

async function val<T = unknown>(c: Client, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await c.query({ text: sql, values: params, rowMode: "array" });
  return rows.rows[0]?.[0] as T;
}
const num = async (c: Client, sql: string, params: unknown[] = []) => Number(await val(c, sql, params));
async function rpc(c: Client, fn: string, ...args: unknown[]): Promise<Json> {
  return (await val<Json>(c, `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")})`, args)) ?? {};
}

/** A trial user: a signup grant of exactly the wallet (226), no top-up. */
async function trialUser(c: Client): Promise<string> {
  const id = randomUUID();
  await c.query(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())`, [id, `u${hex(10)}@example.com`]);
  await c.query(`INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, `p${hex(10)}@example.com`]);
  await c.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, $3, 'grant', 'seed')`, [`grant_${hex(12)}`, id, WALLET]);
  return id;
}
const topup = (c: Client, user: string) =>
  c.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 1000, 'topup', 'seed')`, [`top_${hex(12)}`, user]);
const balance = (c: Client, user: string) => num(c, `SELECT coalesce(sum(delta), 0) FROM public.credit_ledger WHERE user_id = $1`, [user]);

/** The pinned compiled sample exactly as sampleVersionOf(stored, 226) publishes it, on a plan_ready mission. */
async function samplePlanReady(c: Client, user: string): Promise<{ mission: string; plan: PricedPlan }> {
  const s = sampleVersionOf(structuredClone(STORED), WALLET);
  if (!s.ok) throw new Error(`fixture: ${s.reason}`);
  const mission = `msn_${hex(20)}`;
  await c.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, 'synthetic request', 'plan_ready', $3::jsonb)`,
    [mission, user, JSON.stringify(s.version.plan)]);
  return { mission, plan: s.version.plan };
}

/** The real approval with the lifecycle.ts argument shape: one agent-mission item at the pinned unit, max = the plan's rows, hold = reservePoints. */
const approve = (c: Client, mission: string, plan: PricedPlan) => val<Json>(c, `SELECT public.accept_mission_quote_atomic(m.id, m.user_id, m.user_id, m.plan,
  m.updated_at, $2, $3, $4::jsonb, $5, ARRAY['xlsx'], now() + interval '1 hour', 21600) FROM public.missions m WHERE m.id = $1`,
  [mission, `quote_${hex(24)}`, "a".repeat(64), JSON.stringify([{ missionId: mission, endpointId: "agent-mission", capabilitySlug: "agent-mission",
    unitPricePoints: plan.price.unitPricePoints, targetVolumeMin: 1, targetVolumeMax: plan.price.deliveredRows }]), plan.price.reservePoints]);

/** The worker's claim, lease and delivery journal, then the real finalize for `billable` rows with the bound sample proof. */
async function deliver(c: Client, mission: string, job: string, user: string, billable: number, extra: Json = {}): Promise<Json> {
  await c.query(`SELECT public.claim_job_chunk($1, 0, 21600)`, [job]);
  await c.query(`UPDATE public.missions SET status = 'executing', worker_id = $2, lease_until = now() + interval '120 seconds' WHERE id = $1`, [mission, WORKER]);
  const x = "e".repeat(64);
  const prefix = `${user}/${job}/sealed/${x}`;
  const value: Json = { version: 1, job_id: job, snapshot_sha: "c".repeat(64), xlsx_sha: x, csv_sha: "f".repeat(64),
    xlsx_path: `${prefix}/result.xlsx`, csv_path: `${prefix}/result.csv`, physical_units: billable, billable_units: billable,
    counts: { rows: billable }, stage_units: null, cost_usd: 0.005, release_reason: null, ...extra };
  const journal = (op: string, trial: string | null, v: unknown) =>
    rpc(c, "claim_agent_delivery_attempt_atomic", mission, WORKER, op, trial, v === null ? null : JSON.stringify(v));
  await journal("begin", null, null);
  const trial = randomUUID();
  const steps = [await journal("claim", trial, null), await journal("bind_candidate", trial, { path: "settlement/candidate-g.xlsx", xlsx_sha: x }),
    await journal("bind_snapshot", trial, value)];
  if (steps[0].kind !== "attempt" || steps[1].kind !== "bound" || steps[2].kind !== "bound") throw new Error(`fixture: journal ${JSON.stringify(steps)}`);
  return rpc(c, "finalize_agent_delivery_atomic", mission, WORKER, JSON.stringify(value), "deliver", trial);
}

describe.skipIf(!scratchPgTarget())("PR-G: the compiled X sample settles on scratch PostgreSQL (HoCR G1-G P1-3)", () => {
  let db: ScratchDb;
  let c: Client;
  const extra: Client[] = [];

  beforeAll(async () => {
    db = createScratchDb();
    db.sql(readFileSync("docs/proposals/agent-worker/01_agent_tables.sql", "utf8"));
    const database = db.sql("SELECT current_database()");
    const open = async () => { const x = await S.connectTo(database); extra.push(x); return x; };
    await S.loadSampleSchema(await open());
    c = await open();
    await c.query(`UPDATE public.settings_private SET value = 'false'::jsonb WHERE key = 'signup_bonus_enabled'`);
  }, 180_000);

  afterAll(async () => {
    await S.closeSide();
    await Promise.all(extra.map((x) => x.end().catch(() => undefined)));
    db?.drop();
  });

  it("hold 226 -> finalize 410 rows charges 197 (chg_ = 197, hold released) -> sample_terms {complete, 90, 197, 43} -> continue marker 90 / 43; 197 + 43 = 240 in SQL [compiled_sample_pg]", async () => {
    const user = await trialUser(c);
    const { mission, plan } = await samplePlanReady(c, user);
    expect(plan.price_pin).toEqual({ kind: "sample", full_rows: 500, full_price_points: 240, unit_points: U });

    const held = await approve(c, mission, plan);
    expect(held.success, JSON.stringify(held)).toBe(true);
    expect(Number(held.reserved_credits)).toBe(226);
    const job = String(held.job_id);
    expect(await num(c, `SELECT -delta FROM public.credit_ledger WHERE id = 'res_' || $1 AND type = 'reserve'`, [job])).toBe(226);
    expect(await balance(c, user)).toBe(0);

    const keys = Array.from({ length: 410 }, (_, i) => [`x:tweet:${i}`, `link:x.com/i/status/${i}`]);
    const done = await deliver(c, mission, job, user, 410, { sample_keys: keys, sample_keys_sha: sampleKeysSha(keys) });
    expect(done.success, JSON.stringify(done)).toBe(true);
    expect(Number(done.charged_credits)).toBe(197);
    expect(chargeForDelivered(410, U)).toBe(197);
    expect(await num(c, `SELECT -delta FROM public.credit_ledger WHERE id = 'chg_' || $1 AND job_id = $1 AND type = 'charge'`, [job])).toBe(197);
    // the hold is released: the reserve is returned in full (rel_), so the wallet is 226 - 197 = 29 and nothing is still held
    expect(await num(c, `SELECT delta FROM public.credit_ledger WHERE id = 'rel_' || $1 AND job_id = $1`, [job])).toBe(226);
    expect(await balance(c, user)).toBe(WALLET - 197);
    expect(await val(c, `SELECT disposition || ':' || billable_units || ':' || charged_credits FROM public.agent_delivery_receipts WHERE job_id = $1`, [job]))
      .toBe("settled:410:197");
    await c.query(`UPDATE public.missions SET status = 'completed', worker_id = NULL, lease_until = NULL WHERE id = $1`, [mission]);

    const terms = await rpc(c, "sample_terms", JSON.stringify(plan.price_pin), job);
    expect({ complete: terms.complete, rows: terms.rows, prior_rows: terms.prior_rows, prior_charged: Number(terms.prior_charged), remainder: Number(terms.remainder_points),
      unit: Number(terms.unit_points), full: Number(terms.full_price_points), proof: terms.proof_sha })
      .toEqual({ complete: true, rows: 90, prior_rows: 410, prior_charged: 197, remainder: 43, unit: U, full: 240, proof: sampleKeysSha(keys) });

    // a trial user has no top-up yet: no continuation
    expect(await rpc(c, "continue_sample_atomic", mission, user)).toEqual({ ok: false, reason: "no_topup" });
    await topup(c, user);
    const made = await rpc(c, "continue_sample_atomic", mission, user);
    expect(made.ok, JSON.stringify(made)).toBe(true);
    const marker = await val<Json>(c, `SELECT plan -> 'sampleContinuation' FROM public.missions WHERE id = $1`, [made.id]);
    expect(canon(marker)).toBe(canon({ of: mission, rows: 90, unit_points: U, full_price_points: 240, prior_rows: 410, prior_charged: 197,
      remainder_points: 43, proof_sha: sampleKeysSha(keys) }));
    // D-0600: the sample charge plus the continuation's cap is the full card's price, asserted in SQL on the stored rows
    expect(await val(c, `SELECT (-l.delta + (m.plan -> 'sampleContinuation' ->> 'remainder_points')::numeric) = 240
      AND (m.plan -> 'sampleContinuation' ->> 'prior_charged')::numeric = -l.delta
      FROM public.credit_ledger l, public.missions m WHERE l.id = 'chg_' || $1 AND m.id = $2`, [job, made.id])).toBe(true);
  }, 120_000);

  it("the same pinned compiled sample after a top-up is refused stale_plan / sample_after_topup and nothing moves [paying_not_sample_pg]", async () => {
    const user = await trialUser(c);
    const { mission, plan } = await samplePlanReady(c, user);
    await topup(c, user);
    const state = async () => canon({
      ledger: (await c.query(`SELECT id, delta::text, type FROM public.credit_ledger WHERE user_id = $1 ORDER BY id`, [user])).rows,
      quotes: await num(c, `SELECT count(*) FROM public.plans_quotes WHERE user_id = $1`, [user]),
      jobs: await num(c, `SELECT count(*) FROM public.jobs WHERE user_id = $1`, [user]),
      mission: await val(c, `SELECT to_jsonb(m) FROM public.missions m WHERE m.id = $1`, [mission]),
    });
    const before = await state();
    const r = await approve(c, mission, plan);
    expect(canon(r)).toBe(canon({ success: false, error: "stale_plan", reason: "sample_after_topup" }));
    expect(await state()).toBe(before);
  }, 60_000);
});
