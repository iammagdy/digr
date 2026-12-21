import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";
import { approveMission, PLAN_CHANGED_AR } from "../src/lib/agentMission/lifecycle";
import { planEndpointIds, planUsesWithdrawnEndpoint } from "../src/lib/agentMission/catalogPriceGuard";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode, stageWeightsOf } from "../src/lib/agentMission/price";
import { planStageWeights, stageBillableOf, weightedSettlementCharge } from "../src/lib/agentMission/stageWeights";
import { g1 } from "./helpers/g1World";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";

/**
 * DT-20261203-blended-settle (D-0429): a card with two or more delivered stages is settled by each stage's share of its price (weights sealed in the quote at approval, the billable rows of each stage stated
 * by the worker, the charge computed by the database: never above the one-unit charge, the hold or the cap). The fixture is HoCR's mixed card: 10 rows at $0.00894 + 10 rows at $0.049 (unit 166.485, hold
 * 3,830, full charge 3,330; the live stage alone: unit 56.32, 10 rows = 564). The SQL replica runs the same table: tests/sql/dt-20261203-blended-settle.local-pg.test.ts.
 */
const USER = "fixture-user";
const MISSION = "msn_bsettle";
const START = Date.parse("2026-12-03T20:00:00Z");
const LIVE = "fixture.companies.live";
const DEAD = "fixture.companies.withdrawn";
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
afterEach(() => vi.useRealTimers());

const stage = (key: string, endpoint_id: string, planned_rows: number, usd: number, parent_key: string | null = null): PricedStage => ({
  key, title_ar: key === "companies" ? "الشركات" : "شركات مشابهة", planned_rows, expected_rows: planned_rows, parent_key, deliver: true, endpoint_id,
  columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: usd,
} as unknown as PricedStage);
const card = (stages: PricedStage[]): PricedPlan => ({ summary_ar: "شركات ومشابهاتها", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan);
const MIXED = card([stage("companies", LIVE, 10, 0.00894), stage("similar", DEAD, 10, 0.049)]);
const SINGLE = card([stage("companies", LIVE, 10, 0.00894)]);
const rows = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}`, name: `${prefix} ${i}` }));
const NOTES = { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };
const MAIN_ITEM_KEYS = ["capabilitySlug", "endpointId", "missionId", "summaryAr", "targetVolumeMax", "targetVolumeMin", "unitCostUsd", "unitPricePoints"];

/** an approved mission on the money fake, exactly as approveMission makes it; `oldQuote`: the quote a worker from before this change approved (no weights) */
async function world(plan: PricedPlan, options: { oldQuote?: boolean; withoutWeightedSettlement?: boolean } = {}) {
  const money = fakeMoneyClient({ balance: 10_000, withoutWeightedSettlement: options.withoutWeightedSettlement });
  if (options.oldQuote) {
    const realRpc = money.client.rpc;
    money.client.rpc = async (name: string, args: any) => realRpc(name, name === "create_quote_atomic" ? { ...args, p_items: args.p_items.map(({ stageWeights: _drop, ...item }: any) => item) } : args);
  }
  const approved = await approveMission(money.client, { id: MISSION, user_id: USER, plan });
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
  const provider = vi.fn(async () => { throw new Error("a provider was called"); });
  const model = vi.fn(async () => { throw new Error("a model was called"); });
  const deps = (ownerId: string, extra: Partial<RunnerDeps> = {}) => ({ store, client: money.client, ownerId, call: provider, driver: { run: model }, models: { execution: "fixture" }, ...extra }) as unknown as RunnerDeps;
  const record = () => ({ ...store.missions.get(MISSION)! });
  const jobLedger = () => money.ledger.filter((row) => row.job_id === approved.jobId).map((row) => [row.id.slice(0, 4), row.delta]);
  return { money, store, deps, record, approved, provider, model, jobLedger };
}
async function deliver(plan: PricedPlan, companies: number, similar: number, options: Parameters<typeof world>[1] = {}) {
  const w = await world(plan, options);
  const output = await buildMissionFiles(plan, { companies: rows("c", companies), ...(plan.stages.length > 1 ? { similar: rows("s", similar) } : {}) });
  const result = await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: output, notes: NOTES }));
  if (typeof result === "string") throw new Error(result);
  return { ...w, receipt: result.receipt, manifest: JSON.parse((await w.store.getFileBytes(MISSION, "settlement/v1.json"))!.toString("utf8")) };
}

describe("W the weights are sealed in the quote at approval", () => {
  it("the fixture is HoCR's (unit 166.485, hold 3,830, full 3,330) and its two weights come from the price's own inputs", () => {
    expect([MIXED.price.unitPricePoints, MIXED.price.reservePoints, MIXED.price.maxChargePoints]).toEqual([166.485, 3830, 3330]);
    expect([SINGLE.price.unitPricePoints, SINGLE.price.reservePoints]).toEqual([56.32, 648]);
    expect(planStageWeights(MIXED)).toEqual({ companies: { w: 10_240_000, rows: 10 }, similar: { w: 50_300_000, rows: 10 } });
    expect(planStageWeights(MIXED)).toEqual(stageWeightsOf(stagePriceInputs(MIXED.stages), ["companies", "similar"]));
  });

  it("a mixed card's quote item carries the weights; every other key is the one main writes", async () => {
    const w = await world(MIXED);
    const item = [...w.money.quotes.values()][0].items[0];
    expect(item.stageWeights).toEqual(planStageWeights(MIXED));
    expect(Object.keys(item).filter((k) => k !== "stageWeights").sort()).toEqual(MAIN_ITEM_KEYS);
    expect(w.approved).toMatchObject({ reservePoints: 3830, unitPricePoints: 166.485, deliveredRows: 20 });
  });

  it("M8 a single-stage card: no weights, the quote item is main's, and it settles at main's charge", async () => {
    expect(planStageWeights(SINGLE)).toBeNull();
    const d = await deliver(SINGLE, 10, 0);
    expect(Object.keys([...d.money.quotes.values()][0].items[0]).sort()).toEqual(MAIN_ITEM_KEYS);
    expect(d.manifest).not.toHaveProperty("stage_billable");
    expect(d.receipt).toMatchObject({ charged_credits: 564, refunded_credits: 648 - 564 });
    expect(d.money.calls.map((c) => c.name)).toContain("settle_job_atomic");
  });

  it("M9 an estimated-people plan keeps its two-unit prices and gets no weights", async () => {
    vi.useRealTimers();
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    const base = (await g1({})).mission as any;
    vi.unstubAllEnvs();
    const estimated = { ...base.plan, stages: base.plan.stages.map((s: any) => (s.parent_key ? { ...s, estimated: true } : s)) };
    expect(planStageWeights(estimated)).toBeNull();
    const m = fakeMoneyClient({ balance: 100_000 });
    const approved = await approveMission(m.client, { id: "m9", user_id: "u9", plan: estimated });
    expect(approved.ok).toBe(true);
    const item = [...m.quotes.values()][0].items[0];
    expect(item.stageUnitsPoints).toEqual({ base: 83.655, estimated: 191 }); // OPS-TREG-price-rev12: anyapi.linkedin.email.work.find 0.011 -> 0.012, people 187.1 -> 191 (D-0722 ruling 2); DT-20261212-catalog-cost-drift PR-2: the g1 companies stage (tomba) at its real page price, D-0555 (was 74.415); DT-20261219-treg-undercharge-sweep (rev 10): the people finders blitzapi.people.{email,phone}.find 0.000495 -> 0.001 (people was 186.1)
    expect(item).not.toHaveProperty("stageWeights");
  }, 60_000);

  it("COUNTER a card priced before the one rule (no rule on its price) gets no weights", () => {
    expect(planStageWeights({ ...MIXED, price: { ...MIXED.price, rule: undefined } } as unknown as PricedPlan)).toBeNull();
  });
});

describe("D + S the worker states each stage's billable rows; the settlement charges by weight (money fake = the SQL's arithmetic)", () => {
  it.each([
    ["M1 the withdrawn stage delivered nothing (10 + 0): the live stage's own price", 10, 0, 564, true],
    ["M2 full delivery (10 + 10): main's charge, main's path", 10, 10, 3330, false],
    ["M3 the dear stage delivered half (10 + 5)", 10, 5, 1947, true],
    ["M4 the cheap stage delivered half (5 + 10): main's charge and path, never above it", 5, 10, 2498, false],
    ["the cheap stage delivered nothing (0 + 10): main's charge and path, never above it", 0, 10, 1665, false],
  ] as const)("%s", async (_name, c, s, charge, lower) => {
    const d = await deliver(MIXED, c, s);
    // the split is stated only when the weights lower the charge; otherwise the manifest and the settle function are main's
    if (lower) expect(d.manifest.stage_billable).toEqual({ companies: c, similar: s });
    else expect(d.manifest).not.toHaveProperty("stage_billable");
    expect(d.money.calls.map((call) => call.name).filter((name) => name.startsWith("settle_"))).toEqual([lower ? "settle_job_by_weights_atomic" : "settle_job_atomic"]);
    expect(d.receipt).toMatchObject({ kind: "settled", billable_units: c + s, charged_credits: charge, refunded_credits: 3830 - charge });
    expect(charge).toBe(weightedSettlementCharge({ unitPricePoints: 166.485, weights: planStageWeights(MIXED)!, billable: { companies: c, similar: s }, reservedPoints: 3830 }));
    expect(charge).toBeLessThanOrEqual(Math.ceil((c + s) * 166.485));
    // M6 one release of the whole hold, one charge: released = reserved - charged
    expect(d.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -charge]]);
    expect(d.money.balance()).toBe(10_000 - charge);
  });

  it("M2 a full delivery is byte-identical to main: the same manifest, receipt, money calls, ledger rows and job as a quote without weights (the job id aside)", async () => {
    const weighted = await deliver(MIXED, 10, 10);
    const main = await deliver(MIXED, 10, 10, { oldQuote: true });
    const same = (d: typeof weighted, value: unknown) => JSON.stringify(value).replaceAll(d.approved.jobId, "JOB");
    expect(same(weighted, weighted.manifest)).toBe(same(main, main.manifest));
    // the receipt too (its snapshot_sha is the hash of the manifest bytes, which hold the job id: compared above)
    const receipt = (d: typeof weighted) => same(d, { ...d.receipt, snapshot_sha: undefined });
    expect(receipt(weighted)).toBe(receipt(main));
    const settleCalls = (d: typeof weighted) => same(d, d.money.calls.filter((call) => !["create_quote_atomic", "accept_quote_atomic"].includes(call.name)));
    expect(settleCalls(weighted)).toBe(settleCalls(main));
    expect(weighted.money.ledger).toEqual(main.money.ledger.map((row) => ({ ...row, ...(row.job_id ? { id: row.id.replace(main.approved.jobId, weighted.approved.jobId), job_id: weighted.approved.jobId } : {}) })));
    const job = (d: typeof weighted) => { const { id: _id, result_file_id, ...rest } = d.money.jobs.get(d.approved.jobId)!; return { ...rest, result_file_id: String(result_file_id).replace(d.approved.jobId, "JOB") }; };
    expect(job(weighted)).toEqual(job(main));
    for (const key of ["kind", "physical_units", "billable_units", "charged_credits", "refunded_credits"] as const) expect(weighted.receipt[key]).toEqual(main.receipt[key]);
  });

  it("M5 never above the cap: the settle function with a cap below the charge charges the cap", async () => {
    const w = await world(MIXED);
    const job = w.approved.jobId;
    await w.money.client.rpc("complete_chunk", { p_job_id: job, p_expected_step: 0, p_new_cursor: "completed", p_new_delivered_units: 15, p_cost_usd: 0 });
    expect((await w.money.client.rpc("settle_job_by_weights_atomic", { p_job_id: job, p_units: { companies: 10, similar: 5 }, p_points_cap: 600 })).data).toMatchObject({ charged_credits: 600 });
  });

  it("M7 an idempotent retry: the next attempt replays the receipt, no second charge", async () => {
    const d = await deliver(MIXED, 10, 0);
    const again = await advanceMissionDelivery(d.deps("first"), d.record());
    expect(again).toMatchObject({ receipt: { charged_credits: 564 } });
    expect(d.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -564]]);
    expect((await d.money.client.rpc("settle_job_by_weights_atomic", { p_job_id: d.approved.jobId, p_units: { companies: 10, similar: 0 } })).data).toMatchObject({ already_settled: true, charged_credits: 564 });
  });

  it("C1 an old quote (no weights) and a new worker → the one unit, as on main", async () => {
    const d = await deliver(MIXED, 10, 0, { oldQuote: true });
    expect(d.manifest.stage_billable).toEqual({ companies: 10, similar: 0 });
    expect(d.receipt).toMatchObject({ charged_credits: 1665 });
  });

  it("C2 the TS deployed before the SQL (finalize ignores the split) → the one unit, as on main, never refused", async () => {
    const d = await deliver(MIXED, 10, 0, { withoutWeightedSettlement: true });
    expect(d.receipt).toMatchObject({ kind: "settled", charged_credits: 1665 });
  });

  it("C4 the split is never guessed: a counted stage the weights do not know, or a sum that is not the billed rows, has no split (the delivery is refused as binding_mismatch)", () => {
    const weights = planStageWeights(MIXED)!;
    expect(stageBillableOf(weights, { companies: 10 }, {}, 10)).toEqual({ companies: 10, similar: 0 });
    expect(stageBillableOf(weights, { companies: 10, similar: 4 }, { similar: 2 }, 12)).toEqual({ companies: 10, similar: 2 });
    expect(stageBillableOf(weights, { companies: 10, other: 1 }, {}, 11)).toBeNull();
    expect(stageBillableOf(weights, { companies: 10 }, {}, 9)).toBeNull();
  });

  it("C4 the database refuses a stated split that is not exact, before any write", async () => {
    const w = await world(MIXED);
    const job = w.approved.jobId;
    const rpc = (name: string, args: Record<string, unknown>) => w.money.client.rpc(name, { p_mission_id: MISSION, p_worker_id: "first", ...args });
    await rpc("claim_agent_delivery_attempt_atomic", { p_operation: "begin" });
    await rpc("claim_agent_delivery_attempt_atomic", { p_operation: "claim", p_trial_id: "t1" });
    await rpc("claim_agent_delivery_attempt_atomic", { p_operation: "bind_candidate", p_trial_id: "t1", p_binding: { empty: false, xlsx_sha: "a".repeat(64) } });
    const bad = { version: 1, job_id: job, xlsx_sha: "a".repeat(64), physical_units: 10, billable_units: 10, counts: { companies: 10 }, stage_units: null, stage_billable: { companies: 9, similar: 1 }, cost_usd: "0.000000" };
    await rpc("claim_agent_delivery_attempt_atomic", { p_operation: "bind_snapshot", p_trial_id: "t1", p_binding: bad });
    expect((await rpc("finalize_agent_delivery_atomic", { p_delivery: bad, p_mode: "deliver", p_trial_id: "t1" })).data).toEqual({ success: false, error: "invalid_stage_counts" });
    expect(w.jobLedger()).toEqual([["res_", -3830]]);
    expect(w.money.jobs.get(job)).toMatchObject({ status: "running", delivered_units: 0 });
  });
});

describe("G the worker never executes an approved job whose card depends on a withdrawn tool", () => {
  const catalogWith = (withdrawn: string[]) => ({ byId: new Map(), endpoints: [], withdrawnIds: new Set(withdrawn) }) as unknown as RunnerDeps["catalog"];

  beforeAll(() => {
    expect(planEndpointIds(MIXED).sort()).toEqual([DEAD, LIVE].sort());
  });

  it("M10 not started, rows saved by an earlier run: nothing is called, nothing is delivered, 0 charged, the whole hold released, the customer asked to plan again", async () => {
    const w = await world(MIXED);
    const items = await ItemStore.open(w.store, MISSION);
    await items.commit(rows("c", 10).map((row) => ({ t: "item" as const, stage: "companies", id: row.id, state: "accepted" as const, by: "rule" as const, row })));
    await runExecution(w.deps("first", { catalog: catalogWith([DEAD]) }), w.record());
    expect(w.provider).not.toHaveBeenCalled();
    expect(w.model).not.toHaveBeenCalled();
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830]]);
    expect(w.money.calls.map((call) => call.name)).not.toContain("settle_job_atomic");
    expect(w.record()).toMatchObject({ charged_points: 0, delivered_units: 0 });
    expect(w.store.events.some((e) => e.kind === "result" && e.message_ar === PLAN_CHANGED_AR)).toBe(true);
    expect(w.store.published).toHaveLength(0);
  });

  it("M11 COUNTER the same job with no withdrawal (main's data): the guard is inert and the run goes on to main's next check", async () => {
    expect(planUsesWithdrawnEndpoint(MIXED, new Set())).toBe(false);
    expect(planUsesWithdrawnEndpoint(SINGLE, new Set([DEAD]))).toBe(false);
    expect(planUsesWithdrawnEndpoint(MIXED, new Set([DEAD]))).toBe(true);
    const w = await world(MIXED);
    await runExecution(w.deps("first", { catalog: catalogWith([]) }), w.record()).catch(() => undefined);
    expect(w.store.events.some((e) => e.message_ar === PLAN_CHANGED_AR)).toBe(false);
    expect(String(w.record().error ?? "")).not.toContain("withdrawn_endpoint");
  });
});

describe("fix 1 (HoCR Gate 1+2 r1 P0): every resume path runs the withdrawal guard first; a resumed or legacy manifest under a quote with weights is settled by weight", () => {
  const catalogWith = (withdrawn: string[]) => ({ byId: new Map(), endpoints: [], withdrawnIds: new Set(withdrawn) }) as unknown as RunnerDeps["catalog"];
  /**
   * HoCR's interruption: a first worker builds the 10 + 0 delivery, saves its candidate and writes settlement/v1.json, then stops. `legacy`: the manifest is the one of a worker from before the split (no
   * stage_billable, otherwise the same bytes). `at`: "before_bind" = the second read of v1.json fails (the snapshot never bound); "after_bind" = the snapshot is bound and the publication fails (a sealed delivery).
   * Then a second worker claims the mission and runs the real runExecution.
   */
  async function interrupted(options: { oldQuote?: boolean; legacy: boolean; at: "before_bind" | "after_bind" }) {
    vi.setSystemTime(START);
    const w = await world(MIXED, { oldQuote: options.oldQuote });
    const output = await buildMissionFiles(MIXED, { companies: rows("c", 10), similar: [] });
    const realRead = w.store.getFileBytes.bind(w.store);
    const realPublish = w.store.publishResult.bind(w.store);
    let first = true;
    let manifestReads = 0;
    w.store.getFileBytes = async (id, path) => {
      if (first && options.at === "before_bind" && path === "settlement/v1.json" && ++manifestReads === 2) throw new Error("the first worker stopped here");
      return realRead(id, path);
    };
    w.store.publishResult = async (args) => {
      if (first && options.at === "after_bind") throw new Error("the first worker stopped here");
      return realPublish(args);
    };
    // a worker from before the split writes the same manifest without it: here, the first worker is shown no unit price, so the weights never lower its charge and it states no split
    const firstRecord = options.legacy ? { ...w.record(), unit_price_points: 0 } : w.record();
    expect(await advanceMissionDelivery(w.deps("first"), firstRecord, async () => ({ workbook: output, notes: NOTES }))).toBe("parked");
    first = false;
    const journal = w.money.attempts.get(w.approved.jobId);
    expect(Boolean(journal?.candidate)).toBe(true);
    expect(Boolean(journal?.delivery)).toBe(options.at === "after_bind");
    const stored = JSON.parse((await w.store.getFileBytes(MISSION, "settlement/v1.json"))!.toString("utf8"));
    expect(Object.hasOwn(stored, "stage_billable")).toBe(!options.legacy);
    vi.setSystemTime(START + 15_001);
    const resume = async (withdrawn: string[]) => {
      const next = await w.store.claimMission("second", 120);
      await runExecution(w.deps("second", { catalog: catalogWith(withdrawn) }), next!);
    };
    return { ...w, resume };
  }
  const moneyCalls = (w: { money: { calls: { name: string }[] } }) => w.money.calls.map((call) => call.name).filter((name) => /^(settle_|release_job)/.test(name));

  it.each([
    ["the old quote (HoCR's exact case)", true],
    ["a quote with weights", false],
  ] as const)("R1 %s, a legacy manifest written but never bound, the stage withdrawn: 0 charged, the whole hold released, nothing called or published", async (_name, oldQuote) => {
    const w = await interrupted({ oldQuote, legacy: true, at: "before_bind" });
    await w.resume([DEAD]);
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830]]);
    expect(moneyCalls(w)).toEqual(["release_job_atomic"]);
    expect(w.money.balance()).toBe(10_000);
    expect(w.provider).not.toHaveBeenCalled();
    expect(w.model).not.toHaveBeenCalled();
    expect(w.store.published).toHaveLength(0);
    expect(w.store.events.some((e) => e.kind === "result" && e.message_ar === PLAN_CHANGED_AR)).toBe(true);
    // idempotent re-resume: the receipt replays, nothing more is written
    vi.setSystemTime(START + 600_000);
    w.store.missions.set(MISSION, { ...w.store.missions.get(MISSION)!, status: "executing", worker_id: "third" });
    await runExecution(w.deps("third", { catalog: catalogWith([DEAD]) }), w.record());
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830]]);
    expect(moneyCalls(w)).toEqual(["release_job_atomic"]);
  });

  it("R1 a new manifest (split stated) written but never bound, the stage withdrawn: also released whole", async () => {
    const w = await interrupted({ legacy: false, at: "before_bind" });
    await w.resume([DEAD]);
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830]]);
  });

  it("R2 the same interruption, no withdrawn id, mixed partial delivery: settled by the quote's weights → 564, not 1,665; the old v1.json is left as it is", async () => {
    const w = await interrupted({ legacy: true, at: "before_bind" });
    await w.resume([]);
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -564]]);
    expect(moneyCalls(w)).toEqual(["settle_job_by_weights_atomic"]);
    expect(JSON.parse((await w.store.getFileBytes(MISSION, "settlement/v1.json"))!.toString("utf8"))).not.toHaveProperty("stage_billable");
    expect(JSON.parse((await w.store.getFileBytes(MISSION, "settlement/v1-split.json"))!.toString("utf8")).stage_billable).toEqual({ companies: 10, similar: 0 });
    expect(w.provider).not.toHaveBeenCalled();
    // idempotent re-resume: no second charge
    vi.setSystemTime(START + 600_000);
    w.store.missions.set(MISSION, { ...w.store.missions.get(MISSION)!, status: "executing", worker_id: "third" });
    await runExecution(w.deps("third", { catalog: catalogWith([]) }), w.record());
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -564]]);
  });

  it("R2 a legacy manifest already BOUND (sealed) under a quote with weights: the database takes the split from the file's counts (all rows billed) → 564; an old quote stays on the one unit (1,665)", async () => {
    const w = await interrupted({ legacy: true, at: "after_bind" });
    await w.resume([]);
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -564]]);
    expect(await w.store.getFileBytes(MISSION, "settlement/v1-split.json")).toBeFalsy();
    const old = await interrupted({ oldQuote: true, legacy: true, at: "after_bind" });
    await old.resume([]);
    expect(old.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -1665]]);
  });

  it("R3 no journal, rows saved, the stage withdrawn: 3,830 released, 0 calls (M10's case through the reordered guard)", async () => {
    const w = await world(MIXED);
    const items = await ItemStore.open(w.store, MISSION);
    await items.commit(rows("c", 10).map((row) => ({ t: "item" as const, stage: "companies", id: row.id, state: "accepted" as const, by: "rule" as const, row })));
    await runExecution(w.deps("first", { catalog: catalogWith([DEAD]) }), w.record());
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830]]);
    expect(w.provider).not.toHaveBeenCalled();
    expect(w.model).not.toHaveBeenCalled();
  });

  it("R4 CONTROL a weighted delivery already bound (sealed), the stage withdrawn afterwards: it is settled as bound → 564, once", async () => {
    const w = await interrupted({ legacy: false, at: "after_bind" });
    await w.resume([DEAD]);
    expect(w.jobLedger()).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -564]]);
    expect(moneyCalls(w)).toEqual(["settle_job_by_weights_atomic"]);
    expect(w.store.published).toHaveLength(1);
  });

  it("R5 a full delivery whose v1 manifest is the legacy one (no split): main's path and charge (3,330), the database derives no lower split", async () => {
    const w = await world(MIXED);
    const output = await buildMissionFiles(MIXED, { companies: rows("c", 10), similar: rows("s", 10) });
    const result = await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: output, notes: NOTES }));
    expect(result).toMatchObject({ receipt: { charged_credits: 3330 } });
    expect(moneyCalls(w)).toEqual(["settle_job_atomic"]);
    expect(await w.store.getFileBytes(MISSION, "settlement/v1-split.json")).toBeFalsy();
  });
});

it("the hold, the cap and nothing delivered (the TS mirror of the SQL)", () => {
  const weights = planStageWeights(MIXED)!;
  const charge = (billable: Record<string, number>, reservedPoints = 3830, capPoints?: number) => weightedSettlementCharge({ unitPricePoints: 166.485, weights, billable, reservedPoints, capPoints });
  expect(charge({ companies: 10, similar: 10 }, 1000)).toBe(1000);
  expect(charge({ companies: 10, similar: 10 }, 3830, 2000)).toBe(2000);
  expect(charge({ companies: 0, similar: 0 })).toBe(0);
  expect(quoteJobId("x")).toMatch(/^job_quote_/);
});

describe("the read-only Q2 operator script (scripts/ops/blended-settle-q2-recompute.ts): its arithmetic on a real workbook, no network", () => {
  it("HoCR's mixed card charged 1,665 on the one unit for 10 + 0 → fair 564, over 1,101; a full delivery → over 0; a single-stage card is not computed", async () => {
    const { recompute, stageCountsFromWorkbook, csvLine } = await import("../scripts/ops/blended-settle-q2-recompute");
    const partial = await buildMissionFiles(MIXED, { companies: rows("c", 10), similar: [] });
    const counts = await stageCountsFromWorkbook(partial.xlsx, MIXED);
    expect(counts).toEqual({ companies: 10, similar: 0 });
    const r = recompute(MIXED, counts, { unit_price: 166.485, reserved_credits: 3830, charged_credits: 1665, delivered_units: 10 });
    expect(r).toEqual({ ok: true, charged: 1665, fair: 564, over: 1101, bound: false });
    expect(csvLine("msn_x", r)).toBe("msn_x,1665,564,1101");
    const full = await buildMissionFiles(MIXED, { companies: rows("c", 10), similar: rows("s", 10) });
    expect(recompute(MIXED, await stageCountsFromWorkbook(full.xlsx, MIXED), { unit_price: 166.485, reserved_credits: 3830, charged_credits: 3330, delivered_units: 20 })).toMatchObject({ fair: 3330, over: 0 });
    expect(recompute(SINGLE, { companies: 10 }, { unit_price: 56.32, reserved_credits: 648, charged_credits: 564, delivered_units: 10 })).toMatchObject({ ok: false, reason: "no_weights" });
    expect(csvLine("msn_y", { ok: false, charged: 564, reason: "no_weights" })).toBe("msn_y,564,,");
  });

  it("fix 1: the production rule with a yield and a contact step, (depth + contacts + names) / yield: HoCR's example → fair 2,155 (not Q1b-r0's 1,807) of 2,461", async () => {
    const { recompute } = await import("../scripts/ops/blended-settle-q2-recompute");
    const stages = [{ ...stage("companies", LIVE, 10, 0.00894), yield_share: 0.5 }, stage("similar", DEAD, 10, 0.049)] as PricedStage[];
    const steps = [{ kind: "email", stage_key: "companies", column_key: "email", status_key: "email_status", per_person_usd: 0.01 }] as unknown as NonNullable<PricedPlan["contact_steps"]>;
    const plan = { summary_ar: "y", stages, contact_steps: steps, price: priceMissionByCode(stagePriceInputs(stages, steps)) } as PricedPlan;
    expect(plan.price.unitPricePoints).toBe(246.07);
    expect(recompute(plan, { companies: 10, similar: 0 }, { unit_price: 246.07, reserved_credits: plan.price.reservePoints, charged_credits: 2461, delivered_units: 10 })).toEqual({ ok: true, charged: 2461, fair: 2155, over: 306, bound: false });
  });

  it("fix 1: a workbook whose delivered stages share a title is skipped (ambiguous), never counted by the first title", async () => {
    const { recompute, stageCountsFromWorkbook, csvLine } = await import("../scripts/ops/blended-settle-q2-recompute");
    const twins = card([stage("companies", LIVE, 10, 0.00894), { ...stage("similar", DEAD, 10, 0.049), title_ar: "الشركات" } as PricedStage]);
    const file = await buildMissionFiles(twins, { companies: rows("c", 10), similar: rows("s", 3) });
    const counts = await stageCountsFromWorkbook(file.xlsx, twins);
    expect(counts).toBe("ambiguous");
    const r = recompute(twins, counts, { unit_price: twins.price.unitPricePoints, reserved_credits: twins.price.reservePoints, charged_credits: 2165, delivered_units: 13 });
    expect(r).toMatchObject({ ok: false, reason: "ambiguous_stage_titles" });
    expect(csvLine("m", r)).toBe("m,2165,,");
  });

  it("rows delivered but not billed are taken from the cheapest contact stage first: fair is an upper bound, marked «<=» / «>=»", async () => {
    const { recompute, csvLine } = await import("../scripts/ops/blended-settle-q2-recompute");
    const withContacts = { ...MIXED, contact_steps: [{ kind: "email", stage_key: "companies", column_key: "e", status_key: "s", per_person_usd: 0, finders: [] }] } as unknown as PricedPlan;
    const r = recompute(withContacts, { companies: 10, similar: 10 }, { unit_price: 166.485, reserved_credits: 3830, charged_credits: 2498, delivered_units: 15 });
    expect(r).toMatchObject({ ok: true, bound: true, fair: 2498, over: 0 });
    expect(csvLine("m", r)).toBe("m,2498,<=2498,>=0");
    expect(recompute(MIXED, { companies: 10, similar: 10 }, { unit_price: 166.485, reserved_credits: 3830, charged_credits: 2498, delivered_units: 15 })).toMatchObject({ ok: false, reason: "unbilled_not_placeable" });
  });
});
