import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { replicaAvailable, startReplica, type ReplicaDb } from "../helpers/replicaDb";
import { priceMissionByCode, stageWeightsOf } from "../../src/lib/agentMission/price";
import { weightedSettlementCharge } from "../../src/lib/agentMission/stageWeights";

/**
 * DT-20261203-blended-settle (D-0429) in a real PostgreSQL: supabase/migrations/20261204010000 (settle_job_by_weights_atomic + finalize_agent_delivery_atomic with the weighted branch) on top of the live
 * money functions and 20261122010000. The fixture is HoCR's mixed card: 10 rows at $0.00894 + 10 rows at $0.049 (real priceMissionByCode: unit 166.485, hold 3,830, full charge 3,330).
 */
const sqlFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const FINALIZE = "supabase/migrations/20261122010000_finalize_agent_delivery_atomic.sql";
const WEIGHTS = "supabase/migrations/20261204010000_settle_job_by_weights_atomic.sql";
const quoteHash = "a".repeat(64);
const user = "00000000-0000-4000-8000-000000000001";
const mission = "msn_bsettle01";
const quote = "quote_00000000000000000000bs01";
const job = `job_quote_${createHash("md5").update(quote).digest("hex")}`;
const worker = "worker-one";
const xlsx = "a".repeat(64);
const csv = "b".repeat(64);
const prefix = `${user}/${job}/sealed/${xlsx}`;
const candidate = { path: "settlement/candidate-fixture.xlsx", xlsx_sha: xlsx };

const STAGES = [{ rows: 10, costPerRowUsd: 0.00894, deliver: true }, { rows: 10, costPerRowUsd: 0.049, deliver: true }];
const PRICE = priceMissionByCode(STAGES);
const W = stageWeightsOf(STAGES, ["companies", "similar"])!;
const item = (extra: Record<string, unknown> = {}) => ({ missionId: mission, endpointId: "agent-mission", capabilitySlug: "agent-mission",
  unitPricePoints: PRICE.unitPricePoints, targetVolumeMin: 1, targetVolumeMax: 20, ...extra });
/** the manifest of a delivery of c companies and s similar companies (every row billable); a stage with no row is not in `counts`, like the worker's workbook read */
const delivery = (c: number, s: number, split: Record<string, number> | null = { companies: c, similar: s }) => ({
  version: 1, job_id: job, snapshot_sha: "c".repeat(64), xlsx_sha: xlsx, csv_sha: csv, xlsx_path: `${prefix}/result.xlsx`, csv_path: `${prefix}/result.csv`,
  physical_units: c + s, billable_units: c + s, counts: Object.fromEntries(Object.entries({ companies: c, similar: s }).filter(([, n]) => n > 0)), stage_units: null,
  ...(split ? { stage_billable: split } : {}), cost_usd: 0.005, release_reason: null,
});

describe.skipIf(!replicaAvailable())("DT-20261203-blended-settle: the weighted settlement in PostgreSQL", () => {
  let db: ReplicaDb;
  const extras = (withWeights = true) => [
    "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;",
    sqlFile("docs/proposals/agent-worker/01_agent_tables.sql"),
    sqlFile("docs/proposals/agent-worker/02_agent_claim_function.sql"),
    sqlFile("supabase/migrations/20261119020000_settle_job_by_stage_atomic.sql"),
    sqlFile(FINALIZE),
    ...(withWeights ? [sqlFile(WEIGHTS)] : []),
  ];

  beforeAll(async () => { db = await startReplica(); });
  afterAll(async () => { await db?.stop(); });
  beforeEach(async () => { await db.reset({ extraSql: extras() }); });

  async function seed(quoteItem: Record<string, unknown> = item({ stageWeights: W }), reserve = PRICE.reservePoints) {
    await db.pool.query("INSERT INTO auth.users (id) VALUES ($1)", [user]);
    await db.pool.query("INSERT INTO profiles (id) VALUES ($1)", [user]);
    await db.pool.query("INSERT INTO credit_ledger (id, user_id, type, delta) VALUES ('grant_fixture', $1, 'grant', 10000)", [user]);
    await db.pool.query(`INSERT INTO plans_quotes (id,user_id,quote_hash,status,items,total_reserved_credits,expires_at)
      VALUES ($1,$2,$4,'quoted',$3,$5,now()+interval '1 hour')`, [quote, user, JSON.stringify([quoteItem]), quoteHash, reserve]);
    const { rows } = await db.pool.query("SELECT accept_quote_atomic($1,$2,$3) AS answer", [quote, user, quoteHash]);
    expect(rows[0].answer, JSON.stringify(rows[0].answer)).toMatchObject({ success: true, job_id: job });
    await db.pool.query("SELECT claim_job_chunk($1,0,21600)", [job]);
    await db.pool.query(`INSERT INTO missions (id,user_id,status,request_text,plan,job_id,quote_id,reserved_points,unit_price_points,approved_at,worker_id,lease_until)
      VALUES ($1,$2,'executing','طلب تجريبي','{}',$3,$4,$5,$6,now(),$7,now()+interval '120 seconds')`, [mission, user, job, quote, reserve, quoteItem.unitPricePoints, worker]);
  }
  async function journal(operation: string, trial: string | null = null, value: unknown = null) {
    const { rows } = await db.pool.query("SELECT claim_agent_delivery_attempt_atomic($1,$2,$3,$4,$5) AS answer", [mission, worker, operation, trial, value]);
    return rows[0].answer;
  }
  async function finalize(trial: string, value: unknown) {
    const { rows } = await db.pool.query("SELECT finalize_agent_delivery_atomic($1,$2,$3,'deliver',$4) AS answer", [mission, worker, value, trial]);
    return rows[0].answer;
  }
  async function verified(value: unknown) {
    await journal("begin");
    const trial = randomUUID();
    expect(await journal("claim", trial)).toMatchObject({ kind: "attempt", mode: "verify" });
    expect(await journal("bind_candidate", trial, candidate)).toMatchObject({ kind: "bound" });
    expect(await journal("bind_snapshot", trial, value)).toMatchObject({ kind: "bound" });
    return trial;
  }
  async function ledger() {
    const { rows } = await db.pool.query("SELECT id,type,delta::text,note FROM credit_ledger WHERE job_id=$1 ORDER BY type", [job]);
    return rows;
  }
  async function deliver(value: ReturnType<typeof delivery>) {
    return finalize(await verified(value), value);
  }

  it("the fixture is HoCR's: unit 166.485, hold 3,830, full charge 3,330, two weights", () => {
    expect([PRICE.unitPricePoints, PRICE.reservePoints, PRICE.maxChargePoints]).toEqual([166.485, 3830, 3330]);
    expect(Object.keys(W)).toEqual(["companies", "similar"]);
  });

  it.each([
    ["M1 one stage delivered nothing (10 + 0)", 10, 0, 564],
    ["M2 full delivery (10 + 10) = the one unit", 10, 10, 3330],
    ["M3 the dear stage delivered half (10 + 5)", 10, 5, 1947],
    ["M4 the cheap stage delivered half (5 + 10): never above the one unit", 5, 10, 2498],
    ["the cheap stage delivered nothing (0 + 10): never above the one unit", 0, 10, 1665],
  ] as const)("%s: the rest of the hold released, one rel_ and one chg_ (M6)", async (_name, c, s, charge) => {
    await seed();
    const done = await deliver(delivery(c, s));
    expect(done).toMatchObject({ success: true, kind: "settled", charged_credits: charge, refunded_credits: 3830 - charge, replayed: false });
    expect(charge).toBe(weightedSettlementCharge({ unitPricePoints: PRICE.unitPricePoints, weights: W, billable: { companies: c, similar: s }, reservedPoints: 3830 }));
    expect(charge).toBeLessThanOrEqual(Math.ceil((c + s) * PRICE.unitPricePoints));
    expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["charge", String(-charge)], ["release", "3830"], ["reserve", "-3830"]]);
    const { rows } = await db.pool.query("SELECT status,charged_credits::text,delivered_units FROM jobs WHERE id=$1", [job]);
    expect(rows).toEqual([{ status: "completed", charged_credits: String(charge), delivered_units: c + s }]);
  });

  it("M2 a full delivery is the same money as main: same ledger rows (ids, amounts, notes), the same job, the same receipt amounts as the one-unit path", async () => {
    await seed();
    const weighted = await deliver(delivery(10, 10));
    const weightedLedger = await ledger();
    const weightedJob = (await db.pool.query("SELECT status,charged_credits::text,delivered_units,result_file_id FROM jobs WHERE id=$1", [job])).rows;
    await db.reset({ extraSql: extras(false) });
    await seed(item());
    const main = await deliver(delivery(10, 10, null));
    expect(await ledger()).toEqual(weightedLedger);
    expect((await db.pool.query("SELECT status,charged_credits::text,delivered_units,result_file_id FROM jobs WHERE id=$1", [job])).rows).toEqual(weightedJob);
    for (const key of ["kind", "charged_credits", "refunded_credits"]) expect(weighted[key]).toEqual(main[key]);
  });

  it("M5 the hold is never exceeded: a hold below the charge caps it", async () => {
    await seed(item({ stageWeights: W }), 600);
    expect(await deliver(delivery(10, 5))).toMatchObject({ success: true, charged_credits: 600, refunded_credits: 0 });
    expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["charge", "-600"], ["release", "600"], ["reserve", "-600"]]);
  });

  it("M7 an idempotent retry: finalize replays the receipt, the settle function answers already_settled; no second charge", async () => {
    await seed();
    const value = delivery(10, 0);
    const trial = await verified(value);
    const done = await finalize(trial, value);
    expect(await finalize(trial, value)).toMatchObject({ success: true, replayed: true, charged_credits: 564, receipt: done.receipt });
    const again = (await db.pool.query("SELECT settle_job_by_weights_atomic($1,$2,25000,NULL) AS a", [job, { companies: 10, similar: 0 }])).rows[0].a;
    expect(again).toMatchObject({ success: true, already_settled: true, charged_credits: 564 });
    expect((await ledger()).filter((r) => r.type === "charge")).toHaveLength(1);
  });

  it("M9 an estimated-people quote still settles through settle_job_by_stage_atomic, unchanged", async () => {
    await seed({ ...item(), unitPricePoints: 80, targetVolumeMax: 15, stageUnitsPoints: { base: 100, estimated: 50 }, stageRowsPlanned: { base: 5, estimated: 10 } }, 1400);
    const value = { ...delivery(5, 5, null), counts: { companies: 5, people: 5 }, stage_units: { base: 5, estimated: 5 } };
    expect(await deliver(value as unknown as ReturnType<typeof delivery>)).toMatchObject({ success: true, charged_credits: 750, refunded_credits: 650 });
  });

  it("C1 an old quote (no weights) with a new worker's split → the one unit, as on main", async () => {
    await seed(item());
    expect(await deliver(delivery(10, 0))).toMatchObject({ success: true, charged_credits: 1665 });
  });

  it("R2 a new quote with an old worker's manifest (no split), every row billed → the split is the file's counts: 564 by weight, never the blended 1,665", async () => {
    await seed();
    expect(await deliver(delivery(10, 0, null))).toMatchObject({ success: true, charged_credits: 564 });
    expect((await ledger()).map((row) => [row.type, row.delta])).toEqual([["charge", "-564"], ["release", "3830"], ["reserve", "-3830"]]);
  });

  it("R2 COUNTER an old worker's manifest with rows not billed (the split is not certain) → the one unit, never refused; a full one → main's 3,330", async () => {
    await seed();
    expect(await deliver({ ...delivery(10, 2, null), billable_units: 10 })).toMatchObject({ success: true, charged_credits: 1665 });
    await db.reset({ extraSql: extras() });
    await seed();
    expect(await deliver(delivery(10, 10, null))).toMatchObject({ success: true, charged_credits: 3330 });
  });

  it("R1 the worker's forced release of an unbound delivery (fix 1): unreadable binding_mismatch → the next claim is release_unsettled → finalize releases the whole hold, 0 charged; a replay charges nothing", async () => {
    await seed();
    await journal("begin");
    const first = randomUUID();
    expect(await journal("claim", first)).toMatchObject({ kind: "attempt", mode: "verify" });
    expect(await journal("bind_candidate", first, candidate)).toMatchObject({ kind: "bound" });
    expect(await journal("unreadable", first, { code: "binding_mismatch" })).toMatchObject({ kind: "recorded" });
    const second = randomUUID();
    expect(await journal("claim", second)).toMatchObject({ kind: "attempt", mode: "release_unsettled" });
    const release = async (trial: string) => (await db.pool.query("SELECT finalize_agent_delivery_atomic($1,$2,NULL,'release_unsettled',$3) AS answer", [mission, worker, trial])).rows[0].answer;
    expect(await release(second)).toMatchObject({ success: true, receipt: { kind: "released", charged_credits: 0, refunded_credits: 3830 } });
    expect(await release(second)).toMatchObject({ success: true, receipt: { kind: "released", charged_credits: 0 } });
    expect((await ledger()).map((row) => [row.type, row.delta])).toEqual([["release", "3830"], ["reserve", "-3830"]]);
  });

  it("C2 weights that are not well formed → the one unit, never refused", async () => {
    await seed(item({ stageWeights: { companies: { w: 0, rows: 10 }, similar: W.similar } }));
    expect(await deliver(delivery(10, 0))).toMatchObject({ success: true, charged_credits: 1665 });
  });

  it.each([
    ["the sum is not the billed rows", { companies: 9, similar: 0 }],
    ["an unknown stage", { companies: 10, similar: 0, other: 0 }],
    ["more than the stage's rows in the file", { companies: 5, similar: 5 }],
    ["not a whole number", { companies: 9.5, similar: 0.5 }],
  ] as const)("C4 a stated split with %s is refused before any write (the hold untouched, the job still running)", async (_name, split) => {
    await seed();
    const value = delivery(10, 0, split as Record<string, number>);
    expect(await deliver(value)).toMatchObject({ success: false, error: "invalid_stage_counts" });
    expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["reserve", "-3830"]]);
    expect((await db.pool.query("SELECT status,delivered_units FROM jobs WHERE id=$1", [job])).rows).toEqual([{ status: "running", delivered_units: 0 }]);
  });

  it("the settle function refuses a split the job did not record, before any write", async () => {
    await seed();
    await db.pool.query("SELECT complete_chunk($1,0,'completed',10,0)", [job]);
    await expect(db.pool.query("SELECT settle_job_by_weights_atomic($1,$2,25000,NULL)", [job, { companies: 5, similar: 0 }])).rejects.toThrow(/do not match/);
    await expect(db.pool.query("SELECT settle_job_by_weights_atomic($1,$2,25000,NULL)", [job, { nope: 10 }])).rejects.toThrow(/Invalid delivered units/);
    expect((await ledger()).map((r) => r.type)).toEqual(["reserve"]);
  });

  it("the migration is idempotent and rolls back as its header says", async () => {
    await db.pool.query(sqlFile(WEIGHTS));
    await seed();
    const { rows } = await db.pool.query("SELECT has_function_privilege('authenticated','settle_job_by_weights_atomic(text,jsonb,numeric,text)','EXECUTE') AS a, has_function_privilege('service_role','settle_job_by_weights_atomic(text,jsonb,numeric,text)','EXECUTE') AS s");
    expect(rows).toEqual([{ a: false, s: true }]);
    // rollback: the 20261122010000 finalize again, then the new function dropped → the one unit
    const old = sqlFile(FINALIZE);
    const body = old.slice(old.indexOf("CREATE FUNCTION public.finalize_agent_delivery_atomic("), old.indexOf("REVOKE ALL ON FUNCTION public.agent_delivery_lock"));
    await db.pool.query(body.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"));
    await db.pool.query("DROP FUNCTION public.settle_job_by_weights_atomic(text, jsonb, numeric, text)");
    expect(await deliver(delivery(10, 0))).toMatchObject({ success: true, charged_credits: 1665 });
  });
});
