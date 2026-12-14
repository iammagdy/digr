import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import type { RunnerDeps } from "../agent/src/runMission";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { stagePriceInputs, type PricedPlan, type PricedStage, type SamplePin } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import {
  PRIOR_DELIVERY_PATH, SAMPLE_PROOF_MAX_ROWS, deliveryKeysOf, parsePriorDeliverySnapshot, priorDeliveryFromProof, priorDeliverySnapshotOf, sampleKeysSha, sampleProofOf,
} from "../src/lib/agentMission/priorDelivery";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { assertScratchPgTarget, createScratchDb, scratchPgTarget, type ScratchDb } from "./sql/localPg";
import { buildTemplate, dropDatabase, expectKilled, runMutant, type Mutant } from "./sql/helpers/mutantDb";
import * as S from "./sql/helpers/trialScenarios";

/**
 * DT-20261213-trial-points PR-C3 (PLAN v2.1 §C5, CTO D-0622): THE SAMPLE'S PROOF. A trial sample's delivery binds, in its receipt, the identities of each billable row it delivered (`sample_keys`) and their
 * sha; SQL `sample_terms` reads them, and the continuation excludes exactly those items (`priorDeliveryFromProof`, the prior-delivery snapshot format). Every other delivery is byte-identical to base.
 * Titles carry the invariant each TS mutant (K1-K4) must break: [binding_deterministic] [proof_rows] [proof_size] [base_binding_equal]. The SQL half (round trip, H2/H5/H7/H10 pins and their mutants)
 * runs on a scratch PostgreSQL (DIGR_TEST_PG), never Supabase.
 */
const USER = "fixture-user";
const MISSION = "msn_sampleproof";
const START = Date.parse("2026-12-13T20:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
afterEach(() => vi.useRealTimers());

const peopleStage = (planned: number): PricedStage => ({
  key: "people", title_ar: "الأشخاص", planned_rows: planned, expected_rows: planned, parent_key: null, deliver: true, endpoint_id: "fixture.people.live",
  columns: [{ key: "name", title_ar: "الاسم" }, { key: "email", title_ar: "الإيميل", kind: "work_email" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.00894,
} as unknown as PricedStage);
function cardOf(planned: number): PricedPlan {
  const stages = [peopleStage(planned)];
  return {
    summary_ar: "أشخاص وإيميلاتهم", stages, price: priceMissionByCode(stagePriceInputs(stages)),
    contact_steps: [{ kind: "email", column_key: "email", stage_key: "people", status_key: "email_status", per_person_usd: 0, finders: [] }],
  } as unknown as PricedPlan;
}
const pinOf = (plan: PricedPlan, fullRows: number): SamplePin => ({ kind: "sample", full_rows: fullRows, full_price_points: Math.ceil(fullRows * plan.price.unitPricePoints), unit_points: plan.price.unitPricePoints });
const person = (n: number, email: boolean) => ({ id: `p${n}`, name: `شخص ${n}`, link: `https://people.example.test/in/p${n}`, ...(email ? { email: `p${n}@example.test` } : {}) });
/** log order is NOT the order of the first keys; p2 and p4 carry no e-mail (delivered, not billable) */
const LOGGED = [person(7, true), person(2, false), person(9, true), person(4, false), person(1, true), person(5, true)];
const BILLABLE = LOGGED.filter((r) => "email" in r);
const NOTES = { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };

/** an approved mission on the money fake; `plan` is the mission's own (pinned) plan, the approval is the unpinned card's (the hold does not matter here) */
async function world(plan: PricedPlan, rows: Array<Record<string, unknown>>, fileRows?: Array<Record<string, unknown>>) {
  const money = fakeMoneyClient({ balance: 10_000 });
  const { price_pin: _pin, ...unpinned } = plan;
  const approved = await approveMission(money.client, { id: MISSION, user_id: USER, plan: unpinned as PricedPlan });
  if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
  const store = createMemoryStore();
  store.missions.set(MISSION, newMission({
    id: MISSION, user_id: USER, plan, status: "executing", worker_id: "first", job_id: approved.jobId, quote_id: approved.quoteId,
    lease_until: new Date(START + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints,
  }));
  money.bindDeliveryMissions({
    get: (id) => store.missions.get(id),
    park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }),
  });
  const items = await ItemStore.open(store, MISSION);
  const key = plan.stages[0].key;
  await items.commit(rows.map((row) => ({ t: "item" as const, stage: key, id: String(row.id), state: "accepted" as const, by: "rule" as const, row })));
  const deps = (ownerId: string) => ({ store, client: money.client, ownerId, call: vi.fn(), driver: { run: vi.fn() }, models: { execution: "fixture" } }) as unknown as RunnerDeps;
  const output = await buildMissionFiles(plan, { [key]: fileRows ?? rows.slice(0, plan.stages[0].planned_rows) });
  const bound = () => money.attempts.get(approved.jobId)?.delivery as Record<string, any> | undefined;
  return { money, store, deps, approved, output, bound, record: () => ({ ...store.missions.get(MISSION)! }) };
}
async function deliver(plan: PricedPlan, rows: Array<Record<string, unknown>> = LOGGED, fileRows?: Array<Record<string, unknown>>) {
  const w = await world(plan, rows, fileRows);
  const realList = w.store.listFiles.bind(w.store);
  let itemReads = 0;
  w.store.listFiles = async (id, dir) => { if (dir === "items") itemReads += 1; return realList(id, dir); };
  const result = await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: w.output, notes: NOTES }));
  if (typeof result === "string") throw new Error(result);
  const manifest = JSON.parse((await w.store.getFileBytes(MISSION, "settlement/v1.json"))!.toString("utf8"));
  return { ...w, receipt: result.receipt as Record<string, any>, manifest, itemReads };
}
const expectedKeys = (rows: Array<Record<string, unknown>>) => rows.map((r) => [...deliveryKeysOf(r)].sort()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const PLAIN = cardOf(6);
const SAMPLE: PricedPlan = { ...PLAIN, price_pin: pinOf(PLAIN, 20) };

describe("C3 the sample's binding carries its proof", () => {
  it("sample binding = the sorted deliveryKeysOf of the BILLABLE rows, length = billable_units, sha of the exact JSON [proof_rows] [binding_deterministic]", async () => {
    const d = await deliver(SAMPLE);
    const keys = expectedKeys(BILLABLE);
    expect(d.receipt).toMatchObject({ kind: "settled", physical_units: 6, billable_units: 4 });
    expect(d.receipt.sample_keys).toEqual(keys);
    expect(d.receipt.sample_keys).toHaveLength(d.receipt.billable_units);
    expect(d.receipt.sample_keys.map((k: string[]) => k[0])).toEqual(["id:p1", "id:p5", "id:p7", "id:p9"]);
    expect(d.receipt.sample_keys_sha).toBe(sha(JSON.stringify(keys)));
    expect(d.bound()).toMatchObject({ sample_keys: keys, sample_keys_sha: sha(JSON.stringify(keys)) });
    // the proof is in the binding only: the stored manifest is the one every delivery writes
    expect(d.manifest).not.toHaveProperty("sample_keys");
    expect(d.manifest).not.toHaveProperty("sample_keys_sha");
  });

  it("the proof is the same bytes whatever the order the rows come in [binding_deterministic]", () => {
    const a = sampleProofOf(BILLABLE)!;
    const b = sampleProofOf([...BILLABLE].reverse())!;
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.sample_keys).toEqual(expectedKeys(BILLABLE));
    expect(a.sample_keys_sha).toBe(sampleKeysSha(a.sample_keys));
  });

  it("only the billable rows: two delivered rows without the asked e-mail are not in the proof [proof_rows]", async () => {
    const d = await deliver(SAMPLE);
    const flat = d.receipt.sample_keys.flat();
    for (const r of LOGGED.filter((x) => !("email" in x))) for (const k of deliveryKeysOf(r)) expect(flat).not.toContain(k);
  });

  it("journal replay binds the same bytes: the first worker stops after the bind, a second one settles with the identical binding [binding_deterministic]", async () => {
    const w = await world(SAMPLE, LOGGED);
    const realPublish = w.store.publishResult.bind(w.store);
    let first = true;
    w.store.publishResult = async (args) => { if (first) throw new Error("the first worker stopped here"); return realPublish(args); };
    expect(await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: w.output, notes: NOTES }))).toBe("parked");
    first = false;
    const sealed = structuredClone(w.bound());
    expect(sealed?.sample_keys).toEqual(expectedKeys(BILLABLE));
    vi.setSystemTime(START + 15_001);
    const next = await w.store.claimMission("second", 120);
    const result = await advanceMissionDelivery(w.deps("second"), next!);
    if (typeof result === "string") throw new Error(result);
    expect(JSON.stringify(w.bound())).toBe(JSON.stringify(sealed));
    expect((result.receipt as Record<string, unknown>).sample_keys_sha).toBe(sealed!.sample_keys_sha);
  });

  it("a delivery bound WITHOUT a proof (a worker from before C3) replays without one: the same bytes settle, nothing else is bound", async () => {
    const w = await world(SAMPLE, LOGGED);
    const realRpc = w.money.client.rpc;
    let first = true;
    w.money.client.rpc = async (name: string, args: any) => realRpc(name, first && args?.p_operation === "bind_snapshot"
      ? { ...args, p_binding: (({ sample_keys: _k, sample_keys_sha: _s, ...rest }) => rest)(args.p_binding) } : args);
    const realPublish = w.store.publishResult.bind(w.store);
    w.store.publishResult = async (args) => { if (first) throw new Error("the first worker stopped here"); return realPublish(args); };
    expect(await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: w.output, notes: NOTES }))).toBe("parked");
    first = false;
    vi.setSystemTime(START + 15_001);
    const result = await advanceMissionDelivery(w.deps("second"), (await w.store.claimMission("second", 120))!);
    if (typeof result === "string") throw new Error(result);
    expect(result.receipt).toMatchObject({ kind: "settled", billable_units: 4 });
    expect(result.receipt).not.toHaveProperty("sample_keys");
  });

  it("a bound proof whose rows cannot be read again parks the delivery (never other bytes, never a release)", async () => {
    const w = await world(SAMPLE, LOGGED);
    const realPublish = w.store.publishResult.bind(w.store);
    w.store.publishResult = async () => { throw new Error("the first worker stopped here"); };
    expect(await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: w.output, notes: NOTES }))).toBe("parked");
    const sealed = structuredClone(w.bound());
    w.store.publishResult = realPublish;
    const realList = w.store.listFiles.bind(w.store);
    w.store.listFiles = async (id, dir) => (dir === "items" ? [] : realList(id, dir));
    vi.setSystemTime(START + 15_001);
    expect(await advanceMissionDelivery(w.deps("second"), (await w.store.claimMission("second", 120))!)).toBe("parked");
    expect(w.bound()).toEqual(sealed);
    expect(w.money.calls.map((c) => c.name).filter((n) => /^(settle_|release_job)/.test(n))).toEqual([]);
  });

  it("rows that are not the file's rows give no proof; the delivery still settles", async () => {
    // the log holds a row the file does not (the file was built from 5): counts differ, so no proof
    const w = await world({ ...SAMPLE, stages: [peopleStage(6)] } as PricedPlan, LOGGED);
    const short = await buildMissionFiles(SAMPLE, { people: LOGGED.slice(0, 5) });
    const result = await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: short, notes: NOTES }));
    if (typeof result === "string") throw new Error(result);
    expect(result.receipt).toMatchObject({ kind: "settled", physical_units: 5 });
    expect(result.receipt).not.toHaveProperty("sample_keys");
  });

  it("a company sample: the proof is the file's rows (duplicates dropped as the file drops them), not the first rows of the log [proof_rows]", async () => {
    const companies = {
      ...peopleStage(3), key: "companies", title_ar: "الشركات",
      columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع الإلكتروني" }, { key: "city", title_ar: "المدينة" }, { key: "street_address", title_ar: "العنوان" }],
    } as unknown as PricedStage;
    const base = { summary_ar: "شركات", stages: [companies], price: priceMissionByCode(stagePriceInputs([companies])) } as unknown as PricedPlan;
    const plan: PricedPlan = { ...base, price_pin: pinOf(base, 20) };
    const nile = { name: "Nile Retail", website: "https://nileretail.example", registration_number: "CR-7788", country: "EG", city: "Cairo" };
    const a = { ...nile, id: "co_a", street_address: "10 Abbas El Akkad St" };
    const dup = { ...nile, id: "co_a_dup", street_address: "10 Abbas El Akkad St" };
    const b = { ...nile, id: "co_b", street_address: "25 Road 9" };
    const c = { id: "co_c", name: "Delta Foods", website: "https://deltafoods.example", city: "Tanta", street_address: "1 Main St" };
    const d = await deliver(plan, [a, dup, b, c], [a, b, c]);
    expect(d.receipt).toMatchObject({ physical_units: 3, billable_units: 3 });
    expect(d.receipt.sample_keys).toEqual(expectedKeys([a, b, c]));
  });

  it("fail closed: a row without an identity, or one identity in two rows, gives no proof [proof_rows]", () => {
    expect(sampleProofOf([...BILLABLE, { name: "no id, no link" }])).toBeNull();
    expect(sampleProofOf([...BILLABLE, { id: "other", link: BILLABLE[0].link }])).toBeNull();
    expect(sampleProofOf([])).toEqual({ sample_keys: [], sample_keys_sha: sampleKeysSha([]) });
  });

  it(">5,000 billable rows: no proof [proof_size]", () => {
    const rows = Array.from({ length: SAMPLE_PROOF_MAX_ROWS + 1 }, (_, i) => ({ id: `r${i}` }));
    expect(sampleProofOf(rows.slice(0, SAMPLE_PROOF_MAX_ROWS))?.sample_keys).toHaveLength(SAMPLE_PROOF_MAX_ROWS);
    expect(sampleProofOf(rows)).toBeNull();
  });
});

describe("C3 every other delivery is byte-identical to base", () => {
  it("a delivery without a sample pin: the binding is the stored manifest + snapshot_sha, nothing more, and the item store is never read [base_binding_equal]", async () => {
    const d = await deliver(PLAIN);
    const stored = (await d.store.getFileBytes(MISSION, "settlement/v1.json"))!;
    expect(JSON.stringify(d.bound())).toBe(JSON.stringify({ ...d.manifest, snapshot_sha: sha(stored.toString("utf8")) }));
    expect(d.receipt).not.toHaveProperty("sample_keys");
    expect(d.receipt).not.toHaveProperty("sample_keys_sha");
    expect(d.receipt).toMatchObject({ kind: "settled", billable_units: 4 });
    expect(d.itemReads).toBe(0);
    expect((await deliver(SAMPLE)).itemReads).toBeGreaterThan(0);
  });

  it("a continuation pin or a pin that is not valid is not a sample: no proof [base_binding_equal]", async () => {
    const bad = { ...SAMPLE, price_pin: { ...SAMPLE.price_pin!, unit_points: 0 } } as PricedPlan;
    const d = await deliver(bad);
    expect(d.bound()).not.toHaveProperty("sample_keys");
    expect(Object.keys(d.bound()!).sort()).toEqual([...Object.keys(d.manifest), "snapshot_sha"].sort());
  });
});

describe("C3 priorDeliveryFromProof: the continuation's exclusion", () => {
  it("items = S, keys = the proof's keys, the same digest format as priorDeliverySnapshotOf (line 56's digestOf)", () => {
    const proof = sampleProofOf(BILLABLE)!;
    const snap = priorDeliveryFromProof(proof.sample_keys, "msn_source0001")!;
    expect(snap.items).toBe(BILLABLE.length);
    expect(snap).toEqual(priorDeliverySnapshotOf([{ id: "msn_source0001", rows: BILLABLE }]));
    expect(snap.digest).toBe(sha(JSON.stringify({ missions: ["msn_source0001"], keys: snap.keys })));
    // the stored copy reads back through the existing execution path (PRIOR_DELIVERY_PATH)
    expect(PRIOR_DELIVERY_PATH).toBe("inputs/prior-delivered.json");
    expect(parsePriorDeliverySnapshot(JSON.parse(JSON.stringify(snap)))).toEqual(snap);
  });

  it("keys that are not a proof's shape give null", () => {
    expect(priorDeliveryFromProof(null, "msn_source0001")).toBeNull();
    expect(priorDeliveryFromProof([["id:a"], []], "msn_source0001")).toBeNull();
    expect(priorDeliveryFromProof([["id:a"], [""]], "msn_source0001")).toBeNull();
    expect(priorDeliveryFromProof([["id:a"], [7]], "msn_source0001")).toBeNull();
    expect(priorDeliveryFromProof([["id:a"]], "")).toBeNull();
    expect(priorDeliveryFromProof(Array.from({ length: SAMPLE_PROOF_MAX_ROWS + 1 }, (_, i) => [`id:${i}`]), "msn_source0001")).toBeNull();
  });
});

/* ------------------------------------------------------------------ the SQL half: scratch PostgreSQL only */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const SAMPLE_FILE = S.SAMPLE_MIGRATION;
/** One SQL mutant per CTO pin (H2/H5/H7/H10), applied to a copy of the sample template; each must turn red on exactly its invariant. */
const PIN_MUTANTS: Mutant[] = [
  { id: "H2", file: SAMPLE_FILE, field: "remainder_cap", scenario: S.sampleRemainderCap,
    from: "        - (v_cont ->> 'prior_charged')::numeric, (v_cont ->> 'remainder_points')::numeric));", to: "        - (v_cont ->> 'prior_charged')::numeric, 999999999));" },
  { id: "H5", file: SAMPLE_FILE, field: "source_completed", scenario: S.sampleSourceCompleted,
    from: "  FROM public.missions m WHERE m.id = p_source_id AND m.user_id = p_user_id FOR UPDATE;\n  IF NOT FOUND OR v_status IS DISTINCT FROM 'completed' OR",
    to: "  FROM public.missions m WHERE m.id = p_source_id AND m.user_id = p_user_id FOR UPDATE;\n  IF NOT FOUND OR v_status IS NULL OR" },
  { id: "H7", file: SAMPLE_FILE, field: "nothing_left", scenario: S.sampleNothingLeft,
    from: "  IF (v_terms ->> 'rows')::integer <= 0 THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'nothing_left');",
    to: "  IF (v_terms ->> 'rows')::integer < 0 THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'nothing_left');" },
  { id: "H7-status", file: SAMPLE_FILE, field: "nothing_left_status", scenario: S.sampleNothingLeft,
    from: "  IF (v_terms ->> 'rows')::integer <= 0 THEN\n    RETURN jsonb_build_object('complete', false, 'reason', 'nothing_left');",
    to: "  IF false THEN\n    RETURN jsonb_build_object('complete', false, 'reason', 'nothing_left');" },
  { id: "H10", file: SAMPLE_FILE, field: "topup_same_user", scenario: S.sampleTopupOtherUser,
    from: "  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup'",
    to: "  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.type = 'topup'" },
];
const PIN_ANCHOR = "DROP TRIGGER IF EXISTS missions_keep_sample_continuation ON public.missions;";

describe.skipIf(!scratchPgTarget())("C3 the proof and the CTO pins on scratch PostgreSQL", () => {
  let db: ScratchDb;
  let ctx: S.Ctx;
  const extra: Client[] = [];

  beforeAll(async () => {
    vi.useRealTimers();
    db = createScratchDb();
    db.sql(readFileSync("docs/proposals/agent-worker/01_agent_tables.sql", "utf8"));
    const database = db.sql("SELECT current_database()");
    const open = async () => { const c = await S.connectTo(database); extra.push(c); return c; };
    await S.loadSampleSchema(await open());
    ctx = { database, a: await open(), b: await open(), open };
  }, 180_000);

  afterAll(async () => {
    await S.closeSide();
    await Promise.all(extra.map((c) => c.end().catch(() => undefined)));
    db?.drop();
  });

  it("a real SQL round trip: the worker's TS binding passes sample_continuation_status; the continuation's exclusion is built from what the receipt holds [sql_round_trip]", async () => {
    // the worker's own binding: 2 billable of 3 delivered rows (the SQL fixture's N = 2 sample)
    const d = await deliver({ ...cardOf(3), price_pin: pinOf(cardOf(3), 5) } as PricedPlan, [person(3, true), person(8, false), person(6, true)]);
    vi.useRealTimers();
    const proof = { sample_keys: d.receipt.sample_keys as string[][], sample_keys_sha: d.receipt.sample_keys_sha as string };
    expect(proof.sample_keys).toHaveLength(2);
    let checked = false;
    await S.sampleProofRoundTrip(proof, (keys, source) => {
      expect(priorDeliveryFromProof(keys, source)).toEqual(priorDeliveryFromProof(proof.sample_keys, source));
      expect(sampleKeysSha(keys as string[][])).toBe(proof.sample_keys_sha);
      checked = true;
    })(ctx);
    expect(checked).toBe(true);
  }, 120_000);

  for (const [name, run] of Object.entries(S.SAMPLE_PINS)) {
    it(`pin ${name}`, async () => { vi.useRealTimers(); await run(ctx); }, 120_000);
  }
});

describe.skipIf(!scratchPgTarget())("C3 SQL mutants: each CTO pin turns red on its own invariant", () => {
  const template = `trial_c3_${process.pid}`;
  beforeAll(async () => {
    vi.useRealTimers();
    buildTemplate(template);
    const c = await S.connectTo(template);
    try { await S.loadSampleSchema(c); } finally { await c.end(); }
  }, 180_000);
  afterAll(() => dropDatabase(template));

  it("self-test: the null mutant is GREEN for every pin", async () => {
    vi.useRealTimers();
    for (const [name, scenario] of Object.entries(S.SAMPLE_PINS)) {
      expect(await runMutant({ id: `null_c3_${name}`, file: SAMPLE_FILE, field: "-", scenario, from: PIN_ANCHOR, to: PIN_ANCHOR }, { template }), name).toEqual({ outcome: "green" });
    }
  }, 600_000);

  for (const m of PIN_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => { vi.useRealTimers(); await expectKilled(m, { template }); }, 180_000);
  }
});
