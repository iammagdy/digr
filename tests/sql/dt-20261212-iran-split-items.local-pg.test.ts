import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { replicaAvailable, startReplica, type ReplicaDb } from "../helpers/replicaDb";
import { priceMissionByCode } from "../../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../../src/lib/agentMission/plan";
import { ITEM_SETTLEMENT_MODE_LOCK, itemBillableOf, itemSettlementCharge, itemSettlementOf, type ItemSettlement } from "../../src/lib/agentMission/itemSettlement";

/**
 * DT-20261212-iran-split-p0 A (A-PLAN v3.1 §Tests SQL, 8, 9) in a real PostgreSQL: supabase/migrations/20261212010000 (settle_job_by_items_atomic + the itemized finalizer branch + the admission) on top of
 * the live money functions, 20261122010000 and 20261204010000. Fixtures: HoCR's historical card (places 100 → reviews 500 + news 100, hold 24,976) and the two video/comment trees (3 videos + 15 comments
 * each, $0.001 / $0.02 per raw row). Synthetic stages only; no provider.
 */
vi.stubEnv("JOB_MAX_POINTS_CAP", "");
const sqlFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const FINALIZE_1122 = "supabase/migrations/20261122010000_finalize_agent_delivery_atomic.sql";
const WEIGHTS_1204 = "supabase/migrations/20261204010000_settle_job_by_weights_atomic.sql";
const ITEMS_1212 = "supabase/migrations/20261212010000_settle_job_by_items_atomic.sql";
/** only the 20261122010000 finalizer body (its file also creates the journal tables, which already exist) */
const finalizer1122 = () => {
  const text = sqlFile(FINALIZE_1122);
  const start = text.indexOf("CREATE FUNCTION public.finalize_agent_delivery_atomic(");
  return text.slice(start, text.indexOf("\n$$;", start) + 4).replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION");
};
const quoteHash = "a".repeat(64);
const user = "00000000-0000-4000-8000-000000000001";
const mission = "msn_isettle01";
const quote = "quote_00000000000000000000is01";
const job = `job_quote_${createHash("md5").update(quote).digest("hex")}`;
const worker = "worker-one";
const xlsx = "a".repeat(64);
const csv = "b".repeat(64);
const prefix = `${user}/${job}/sealed/${xlsx}`;
const candidate = { path: "settlement/candidate-fixture.xlsx", xlsx_sha: xlsx };

const stage = (key: string, parent: string | null, rows: number, usd: number) => ({
  key, parent_key: parent, title_ar: "مرحلة", endpoint_id: `synthetic.${key}`, planned_rows: rows, expected_rows: rows, measured_cost_per_row_usd: usd, deliver: true, yield_share: 1, review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }], sample_rows: [],
}) as any;
const card = (stages: any[]): PricedPlan => ({ summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;
const HOCR = card([stage("places", null, 100, 0.0195), stage("reviews", "places", 500, 0.0000195), stage("news", null, 100, 0.0195)]);
const VIDEO = card([stage("fb_videos", null, 3, 0.001), stage("fb_comments", "fb_videos", 15, 0.02), stage("x_videos", null, 3, 0.001), stage("x_comments", "x_videos", 15, 0.02)]);
const HC = itemSettlementOf(HOCR)!;
const VC = itemSettlementOf(VIDEO)!;

const quoteItem = (plan: PricedPlan, extra: Record<string, unknown> = {}) => ({
  missionId: mission, endpointId: "agent-mission", capabilitySlug: "agent-mission", unitPricePoints: plan.price.unitPricePoints, targetVolumeMin: 1, targetVolumeMax: plan.price.deliveredRows, ...extra,
});
const sealed = (plan: PricedPlan, c: ItemSettlement) => quoteItem(plan, { itemSettlement: c, stageUnitsPoints: ITEM_SETTLEMENT_MODE_LOCK });
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
/** the manifest of a delivery: `counts` = the rows per stage in the file (a stage with no row is not listed, like the worker's workbook read); `split` = item_billable (undefined: not stated) */
const delivery = (counts: Record<string, number>, split?: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => {
  const physical = sum(counts);
  const files = physical > 0 ? { xlsx_sha: xlsx, csv_sha: csv, xlsx_path: `${prefix}/result.xlsx`, csv_path: `${prefix}/result.csv` } : { xlsx_sha: null, csv_sha: null, xlsx_path: null, csv_path: null };
  return {
    version: 1, job_id: job, snapshot_sha: "c".repeat(64), ...files, physical_units: physical, billable_units: physical,
    counts: Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)), stage_units: null, ...(split !== undefined ? { item_billable: split } : {}), cost_usd: 0.005, release_reason: null, ...extra,
  };
};

describe.skipIf(!replicaAvailable())("DT-20261212-iran-split-p0 A: the item settlement in PostgreSQL", () => {
  let db: ReplicaDb;
  const base = () => [
    "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;",
    sqlFile("docs/proposals/agent-worker/01_agent_tables.sql"),
    sqlFile("docs/proposals/agent-worker/02_agent_claim_function.sql"),
    sqlFile("supabase/migrations/20261119020000_settle_job_by_stage_atomic.sql"),
    sqlFile(FINALIZE_1122),
    sqlFile(WEIGHTS_1204),
  ];
  const extras = () => [...base(), sqlFile(ITEMS_1212)];

  beforeAll(async () => { db = await startReplica(); });
  afterAll(async () => { await db?.stop(); });
  beforeEach(async () => { await db.reset({ extraSql: extras() }); });

  async function seed(item: Record<string, unknown>, reserve: number, ids = { mission, quote, job }) {
    if (ids.mission === mission) {
      await db.pool.query("INSERT INTO auth.users (id) VALUES ($1)", [user]);
      await db.pool.query("INSERT INTO profiles (id) VALUES ($1)", [user]);
      await db.pool.query("INSERT INTO credit_ledger (id, user_id, type, delta) VALUES ('grant_fixture', $1, 'grant', 60000)", [user]);
    }
    await db.pool.query(`INSERT INTO plans_quotes (id,user_id,quote_hash,status,items,total_reserved_credits,expires_at)
      VALUES ($1,$2,$4,'quoted',$3,$5,now()+interval '1 hour')`, [ids.quote, user, JSON.stringify([{ ...item, missionId: ids.mission }]), quoteHash, reserve]);
    const { rows } = await db.pool.query("SELECT accept_quote_atomic($1,$2,$3) AS answer", [ids.quote, user, quoteHash]);
    expect(rows[0].answer, JSON.stringify(rows[0].answer)).toMatchObject({ success: true, job_id: ids.job });
    await db.pool.query("SELECT claim_job_chunk($1,0,21600)", [ids.job]);
    await db.pool.query(`INSERT INTO missions (id,user_id,status,request_text,plan,job_id,quote_id,reserved_points,unit_price_points,approved_at,worker_id,lease_until)
      VALUES ($1,$2,'executing','طلب تجريبي','{}',$3,$4,$5,$6,now(),$7,now()+interval '120 seconds')`, [ids.mission, user, ids.job, ids.quote, reserve, item.unitPricePoints, worker]);
  }
  async function journal(operation: string, trial: string | null = null, value: unknown = null, m = mission) {
    const { rows } = await db.pool.query("SELECT claim_agent_delivery_attempt_atomic($1,$2,$3,$4,$5) AS answer", [m, worker, operation, trial, value]);
    return rows[0].answer;
  }
  async function finalize(trial: string, value: unknown, m = mission) {
    const { rows } = await db.pool.query("SELECT finalize_agent_delivery_atomic($1,$2,$3,'deliver',$4) AS answer", [m, worker, value, trial]);
    return rows[0].answer;
  }
  async function verified(value: { physical_units: number }, m = mission) {
    await journal("begin", null, null, m);
    const trial = randomUUID();
    expect(await journal("claim", trial, null, m)).toMatchObject({ kind: "attempt", mode: "verify" });
    expect(await journal("bind_candidate", trial, value.physical_units === 0 ? { empty: true } : candidate, m)).toMatchObject({ kind: "bound" });
    expect(await journal("bind_snapshot", trial, value, m)).toMatchObject({ kind: "bound" });
    return trial;
  }
  async function ledger(j = job) {
    const { rows } = await db.pool.query("SELECT id,type,delta::text FROM credit_ledger WHERE job_id=$1 ORDER BY type", [j]);
    return rows;
  }
  /** every money-relevant row of the job: ledger, the job's step/status/units, receipts (row counts and sums) */
  async function moneyState(j = job) {
    const l = (await db.pool.query("SELECT count(*)::int AS n, COALESCE(sum(delta),0)::text AS s FROM credit_ledger WHERE job_id=$1", [j])).rows[0];
    const jb = (await db.pool.query("SELECT status,step,delivered_units,charged_credits::text FROM jobs WHERE id=$1", [j])).rows[0];
    const r = (await db.pool.query("SELECT count(*)::int AS n, COALESCE(sum(charged_credits),0)::text AS s FROM agent_delivery_receipts WHERE job_id=$1", [j])).rows[0];
    return { ledger: l, job: jb, receipts: r };
  }

  it("the fixtures: HoCR's card holds 24,976 as two items (12,560 + 12,416); the video card two trees of 18 rows", () => {
    expect(HOCR.price.reservePoints).toBe(24976);
    expect(HC.items.map((i) => i.reserve)).toEqual([12560, 12416]);
    expect(VC.items.map((i) => Object.keys(i.stages))).toEqual([["fb_videos", "fb_comments"], ["x_videos", "x_comments"]]);
  });

  const H = HOCR.price.reservePoints;
  it.each([
    ["both trees full", { places: 100, reviews: 500, news: 100 }],
    ["one tree entirely empty (news 0)", { places: 100, reviews: 500, news: 0 }],
    ["one child only missing (reviews 0)", { places: 100, reviews: 0, news: 100 }],
    ["only the dear item delivered (news 50)", { places: 0, reviews: 0, news: 50 }],
    ["only the cheap item delivered (places 50 / reviews 100)", { places: 50, reviews: 100, news: 0 }],
    ["WITNESS historical 100 / 250 / 0", { places: 100, reviews: 250, news: 0 }],
  ] as const)("%s: charge = the TS mirror, res_/rel_/chg_ only, a replay writes nothing", async (_name, split) => {
    await seed(sealed(HOCR, HC), H);
    const value = delivery(split, split);
    const trial = await verified(value);
    const charge = itemSettlementCharge({ contract: HC, billable: split, reservedPoints: H });
    const done = await finalize(trial, value);
    expect(done).toMatchObject({ success: true, kind: "settled", charged_credits: charge, refunded_credits: H - charge, replayed: false });
    expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["charge", String(-charge)], ["release", String(H)], ["reserve", String(-H)]]);
    expect(await finalize(trial, value)).toMatchObject({ success: true, replayed: true, charged_credits: charge, receipt: done.receipt });
    expect(await ledger()).toHaveLength(3);
  });

  it("WITNESS 100 / 250 / 0 charges 6,371 and releases 18,605 from 24,976", async () => {
    await seed(sealed(HOCR, HC), H);
    const split = { places: 100, reviews: 250, news: 0 };
    expect(await finalize(await verified(delivery(split, split)), delivery(split, split))).toMatchObject({ success: true, charged_credits: 6371, refunded_credits: 18605 });
  });

  it("WITNESS two video trees, only 3 videos delivered: 41 (not 302)", async () => {
    const R = VIDEO.price.reservePoints;
    await seed(sealed(VIDEO, VC), R);
    const split = { fb_videos: 3, fb_comments: 0, x_videos: 0, x_comments: 0 };
    const value = delivery({ fb_videos: 3 }, split);
    expect(await finalize(await verified(value), value)).toMatchObject({ success: true, charged_credits: 41, refunded_credits: R - 41 });
    expect(Math.ceil(3 * VIDEO.price.items![0].unitPricePoints)).toBe(302);
  });

  it("zero billable: the itemized zero delivery states every key at 0 and releases the whole hold", async () => {
    await seed(sealed(HOCR, HC), H);
    const value = delivery({}, { places: 0, reviews: 0, news: 0 });
    expect(await finalize(await verified(value), value)).toMatchObject({ success: true, kind: "released", charged_credits: 0, refunded_credits: H });
    expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["release", String(H)], ["reserve", String(-H)]]);
  });

  const contractCopy = () => JSON.parse(JSON.stringify(HC)) as ItemSettlement;
  it.each([
    ["missing contract (the lock alone)", () => quoteItem(HOCR, { stageUnitsPoints: ITEM_SETTLEMENT_MODE_LOCK }), { places: 100, reviews: 250, news: 0 }, "invalid_item_settlement"],
    ["the contract alone (no lock)", () => quoteItem(HOCR, { itemSettlement: HC }), { places: 100, reviews: 250, news: 0 }, "invalid_item_settlement"],
    ["malformed contract (a reserve of 0)", () => { const c = contractCopy(); c.items[1].reserve = 0; return sealed(HOCR, c); }, { places: 100, reviews: 250, news: 0 }, "invalid_item_settlement"],
    ["malformed contract (reserves not the hold)", () => { const c = contractCopy(); c.items[1].reserve -= 1; return sealed(HOCR, c); }, { places: 100, reviews: 250, news: 0 }, "invalid_item_settlement"],
    ["malformed contract (a repeated stage key)", () => { const c = contractCopy(); c.items[1].stages = { places: { w: 1, rows: 100 } }; return sealed(HOCR, c); }, { places: 100, reviews: 250, news: 0 }, "invalid_item_settlement"],
    ["missing item_billable", () => sealed(HOCR, HC), undefined, "invalid_item_settlement"],
    ["Σ mismatch", () => sealed(HOCR, HC), { places: 100, reviews: 249, news: 0 }, "invalid_item_settlement"],
    ["unknown key", () => sealed(HOCR, HC), { places: 100, reviews: 250, news: 0, zzz: 0 }, "invalid_item_settlement"],
    ["item_billable without a contract (a legacy quote)", () => quoteItem(HOCR), { places: 100, reviews: 250, news: 0 }, "unexpected_item_billable"],
    ["stageWeights + itemSettlement together", () => ({ ...sealed(HOCR, HC), stageWeights: { places: { w: 1, rows: 100 }, reviews: { w: 1, rows: 500 }, news: { w: 1, rows: 100 } } }), { places: 100, reviews: 250, news: 0 }, "invalid_item_settlement"],
  ] as const)("refused before any write: %s", async (_name, make, split, error) => {
    await seed(make(), H);
    const before = await moneyState();
    const value = delivery({ places: 100, reviews: 250 }, split as Record<string, number> | undefined);
    expect(await finalize(await verified(value), value)).toMatchObject({ success: false, error });
    expect(await moneyState()).toEqual(before);
    expect(before.ledger).toEqual({ n: 1, s: String(-H) });
  });

  describe("8 (v2, P0-1) mixed versions", () => {
    const ready = async () => (await db.pool.query("SELECT agent_item_settlement_ready() AS a")).rows[0].a;
    const switchOn = () => db.pool.query(`INSERT INTO agent_settings (key,value) VALUES ('item_settlement_admission','{"on":true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const beat = (id: string, ageSeconds: number, caps: boolean) => db.pool.query(
      `INSERT INTO agent_worker_heartbeat (worker_id,beat_at,caps,caps_at) VALUES ($1, now() - $2 * interval '1 second', $3, CASE WHEN $4 THEN now() - $2 * interval '1 second' END)
       ON CONFLICT (worker_id) DO UPDATE SET beat_at = EXCLUDED.beat_at, caps = EXCLUDED.caps, caps_at = EXCLUDED.caps_at`, [id, ageSeconds, caps ? '["item_settlement_v1"]' : null, caps]);

    it("admission: (i) no switch row; (ii) on, no live beat; (iii) a live old worker beside a new one; (iv) a reused id rewritten by an old build; (v) a dead old worker ignored; (vi) switched off", async () => {
      await beat("new-1", 1, true);
      expect(await ready()).toBe(false); // (i)
      await db.pool.query("DELETE FROM agent_worker_heartbeat");
      await switchOn();
      expect(await ready()).toBe(false); // (ii)
      await beat("new-1", 1, true);
      expect(await ready()).toBe(true);
      await beat("old-1", 1, false);
      expect(await ready()).toBe(false); // (iii)
      await db.pool.query("DELETE FROM agent_worker_heartbeat WHERE worker_id='old-1'");
      expect(await ready()).toBe(true);
      // (iv) the same id: an old build upserts beat_at only (supabaseStore.ts sends its row's fields), the earlier caps stay but no longer match the beat
      await db.pool.query("UPDATE agent_worker_heartbeat SET beat_at = now() WHERE worker_id='new-1'");
      expect(await ready()).toBe(false);
      await beat("new-1", 1, true);
      await beat("old-dead", 300, false);
      expect(await ready()).toBe(true); // (v)
      await db.pool.query(`UPDATE agent_settings SET value='{"on":false}' WHERE key='item_settlement_admission'`);
      expect(await ready()).toBe(false); // (vi)
    });

    it("forward skew: an OLD-worker manifest (no item_billable) on a contract job → invalid_item_settlement, nothing written, the same on retry; its only end is a whole release", async () => {
      await seed(sealed(HOCR, HC), H);
      const value = delivery({ places: 100, reviews: 250 });
      const trial = await verified(value);
      const before = await moneyState();
      expect(await finalize(trial, value)).toMatchObject({ success: false, error: "invalid_item_settlement" });
      expect(await finalize(trial, value)).toMatchObject({ success: false, error: "invalid_item_settlement" });
      expect(await moneyState()).toEqual(before);
      const released = (await db.pool.query("SELECT release_job_atomic($1,'إرجاع كامل',true) AS a", [job])).rows[0].a;
      expect(released).toMatchObject({ success: true, released_credits: H });
      expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["release", String(H)], ["reserve", String(-H)]]);
    });

    it("reverse skew: the old finalizer books 10,860 ONLY with the lock removed; with it present, zero writes (both old bodies) and a stage_units delivery raises; re-applying 20261212010000 settles the bound manifest 6,371 / 18,605 once", async () => {
      const split = { places: 100, reviews: 250, news: 0 };
      // fail-first control: the 20261204010000 finalizer (SQL rolled back) and a fixture copy of the quote WITHOUT the lock
      await db.exec(sqlFile(WEIGHTS_1204));
      await db.pool.query("DROP FUNCTION public.settle_job_by_items_atomic(text, jsonb, numeric, text)");
      await seed(quoteItem(HOCR, { itemSettlement: HC }), H);
      const control = delivery({ places: 100, reviews: 250 }, split);
      expect(await finalize(await verified(control), control)).toMatchObject({ success: true, charged_credits: 10860 });

      // the real quote (lock present) on a fresh database, the same rolled-back SQL
      await db.reset({ extraSql: extras() });
      await db.exec(sqlFile(WEIGHTS_1204));
      await db.pool.query("DROP FUNCTION public.settle_job_by_items_atomic(text, jsonb, numeric, text)");
      await seed(sealed(HOCR, HC), H);
      const value = delivery({ places: 100, reviews: 250 }, split);
      const trial = await verified(value);
      const before = await moneyState();
      expect(await finalize(trial, value)).toMatchObject({ success: false, error: "invalid_stage_counts" });
      expect(await moneyState()).toEqual(before);
      await db.exec(finalizer1122());
      expect(await finalize(trial, value)).toMatchObject({ success: false, error: "invalid_stage_counts" });
      expect(await moneyState()).toEqual(before);
      expect((await db.pool.query("SELECT count(*)::int AS n FROM credit_ledger WHERE delta = -10860")).rows[0].n).toBe(0);

      // re-apply ONLY 20261212010000 (20261212020000 is never removed): the SAME bound new-worker manifest settles exactly once
      await db.exec(sqlFile(ITEMS_1212));
      const done = await finalize(trial, value);
      expect(done).toMatchObject({ success: true, charged_credits: 6371, refunded_credits: 18605, replayed: false });
      expect(await finalize(trial, value)).toMatchObject({ success: true, replayed: true, receipt: done.receipt });
      expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["charge", "-6371"], ["release", String(H)], ["reserve", String(-H)]]);
    });

    it("reverse skew: a delivery that adds stage_units {base:350, estimated:0} to the old finalizer RAISES, no write", async () => {
      await db.exec(sqlFile(WEIGHTS_1204));
      await seed(sealed(HOCR, HC), H);
      const value = delivery({ places: 100, reviews: 250 }, undefined, { stage_units: { base: 350, estimated: 0 } });
      const trial = await verified(value);
      const before = await moneyState();
      await expect(finalize(trial, value)).rejects.toThrow();
      expect(await moneyState()).toEqual(before);
    });

    it("reverse skew, fixture B: a zero-billed delivery under the rolled-back finalizer releases the whole hold", async () => {
      await db.exec(sqlFile(WEIGHTS_1204));
      await db.pool.query("DROP FUNCTION public.settle_job_by_items_atomic(text, jsonb, numeric, text)");
      await seed(sealed(HOCR, HC), H);
      const value = delivery({});
      expect(await finalize(await verified(value), value)).toMatchObject({ success: true, kind: "released", charged_credits: 0, refunded_credits: H });
      expect((await ledger()).map((r) => [r.type, r.delta])).toEqual([["release", String(H)], ["reserve", String(-H)]]);
    });

    it("a direct call of settle_job_by_items_atomic as service_role is refused (permission denied)", async () => {
      await seed(sealed(HOCR, HC), H);
      const client = await db.pool.connect();
      try {
        await client.query("SET ROLE service_role");
        await expect(client.query("SELECT public.settle_job_by_items_atomic($1::text,$2::jsonb,25000::numeric,NULL::text)", [job, { places: 0, reviews: 0, news: 0 }])).rejects.toThrow(/permission denied/);
      } finally {
        await client.query("RESET ROLE").catch(() => undefined);
        client.release();
      }
    });
  });

  describe("9 (v2, P0-2) split bounds, billed 350 (the SQL and the TS mirror refuse the same splits)", () => {
    const refused = async (counts: Record<string, number>, split: Record<string, unknown>) => {
      await seed(sealed(HOCR, HC), H);
      const value = { ...delivery(counts, split), billable_units: 350 };
      const trial = await verified(value);
      const before = await moneyState();
      expect(await finalize(trial, value)).toMatchObject({ success: false, error: "invalid_item_settlement" });
      expect(await moneyState()).toEqual(before);
    };
    it("{places:0,reviews:250,news:100} on physical {places:100,reviews:250} → refused: 10,884 never booked", async () => {
      await refused({ places: 100, reviews: 250 }, { places: 0, reviews: 250, news: 100 });
      expect(itemBillableOf(HC, { places: 100, reviews: 250 }, {}, 350)).not.toBeNull(); // the mirror builds the honest split, never this one
      expect((await db.pool.query("SELECT count(*)::int AS n FROM credit_ledger WHERE delta = -10884")).rows[0].n).toBe(0);
    });
    it("explicit zero: news absent from counts → 6,371; counts.news = 0 → 6,371", async () => {
      await seed(sealed(HOCR, HC), H);
      const a = delivery({ places: 100, reviews: 250 }, { places: 100, reviews: 250, news: 0 });
      expect(await finalize(await verified(a), a)).toMatchObject({ success: true, charged_credits: 6371 });
      await db.reset({ extraSql: extras() });
      await seed(sealed(HOCR, HC), H);
      const b = { ...a, counts: { places: 100, reviews: 250, news: 0 } };
      expect(await finalize(await verified(b), b)).toMatchObject({ success: true, charged_credits: 6371 });
    });
    it("missing key {places:100,reviews:250} → refused", () => refused({ places: 100, reviews: 250 }, { places: 100, reviews: 250 }));
    it("over plan with a balanced total: counts {places:150,reviews:200}, split {places:150,reviews:200,news:0} → refused (150 > rows 100)", async () => {
      await refused({ places: 150, reviews: 200 }, { places: 150, reviews: 200, news: 0 });
      expect(itemBillableOf(HC, { places: 150, reviews: 200 }, {}, 350)).toBeNull();
    });
    it("unknown stage: counts zzz:5 → refused; zzz:0 → allowed", async () => {
      await refused({ places: 100, reviews: 245, zzz: 5 }, { places: 100, reviews: 245, news: 0 });
      expect(itemBillableOf(HC, { places: 100, reviews: 245, zzz: 5 }, {}, 345)).toBeNull();
      await db.reset({ extraSql: extras() });
      await seed(sealed(HOCR, HC), H);
      const ok = { ...delivery({ places: 100, reviews: 250 }, { places: 100, reviews: 250, news: 0 }), counts: { places: 100, reviews: 250, zzz: 0 } };
      expect(await finalize(await verified(ok), ok)).toMatchObject({ success: true, charged_credits: 6371 });
      expect(itemBillableOf(HC, { places: 100, reviews: 250, zzz: 0 }, {}, 350)).toEqual({ places: 100, reviews: 250, news: 0 });
    });
    it.each([["1e2"], [-1], [null], [1.5], ["00100100"]] as const)("malformed value %s → refused", async (bad) => {
      await refused({ places: 100, reviews: 250 }, { places: bad, reviews: 250, news: 0 });
    });
  });
});
