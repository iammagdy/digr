import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261212-iran-split-p0 A (A-PLAN v3.1, D-0566/D-0567/D-0570): a card of several items where an item is a tree (videos → comments + another tree) is priced, held and settled ITEM BY ITEM: each tree at
 * its own standalone price, never a share of the other tree's unit. Synthetic stages and costs only (HoCR's replays); the money is the fake client (the SQL's arithmetic, proved on local PG by
 * tests/sql/dt-20261212-iran-split-items.local-pg.test.ts and tests/sql/dt-20261212-item-accept-claim.local-pg.test.ts). No provider, no network.
 */
const planner = vi.hoisted(() => ({ plan: null as any }));
vi.mock("../agent/src/llmPlanner/run", async (orig) => {
  const real = await orig<typeof import("../agent/src/llmPlanner/run")>();
  return { ...real, runLlmPlanning: vi.fn(async () => ({ kind: "plan", plan: JSON.parse(JSON.stringify(planner.plan)), understanding: null, costUsd: 0, asked: 0 })) };
});

import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { runPlanning, type RunnerDeps } from "../agent/src/runMission";
import { createSupabaseStore } from "../agent/src/supabaseStore";
import { createWorker } from "../agent/src/worker";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { SPLIT_BASKET_END_AR } from "../src/lib/agentMission/basketShape";
import { approveForCustomer, editPlanForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { ITEM_SETTLEMENT_CAP, ITEM_SETTLEMENT_MODE_LOCK, itemBillableOf, itemSettlementCharge, itemSettlementOf, refusesBasket } from "../src/lib/agentMission/itemSettlement";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { chargeForDelivered, priceMissionByCode } from "../src/lib/agentMission/price";
import { planStageWeights, weightedSettlementCharge } from "../src/lib/agentMission/stageWeights";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
const START = Date.parse("2026-12-12T10:00:00Z");
beforeEach(() => { vi.stubEnv("JOB_MAX_POINTS_CAP", ""); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

const stage = (key: string, parent: string | null, rows: number, usd: number, extra: Record<string, unknown> = {}) => ({
  key, parent_key: parent, title_ar: "مرحلة", endpoint_id: `synthetic.${key}`, planned_rows: rows, expected_rows: rows, measured_cost_per_row_usd: usd, deliver: true, yield_share: 1, review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }], sample_rows: [], ...extra,
}) as any;
const priced = (stages: any[], extra: Record<string, unknown> = {}): PricedPlan => ({ summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(stagePriceInputs(stages)), ...extra }) as PricedPlan;
/** the reported 4-stage card (HoCR's replay): two video trees, 3 videos → 15 comments each */
const videoStages = () => [stage("fb_videos", null, 3, 0.001), stage("fb_comments", "fb_videos", 15, 0.02), stage("x_videos", null, 3, 0.001), stage("x_comments", "x_videos", 15, 0.02)];
const hocrStages = () => [stage("places", null, 100, 0.0195), stage("reviews", "places", 500, 0.0000195), stage("news", null, 100, 0.0195)];
const VIDEO = () => priced(videoStages());
const HOCR = () => priced(hocrStages());
/** a tree priced as its own card */
const alone = (stages: any[], keys: string[]) => priced(stages.filter((s) => keys.includes(s.key)));
/** what that tree alone charges for its billable rows (its standalone settlement: by weight for two delivered stages, its one unit for one) */
const standalone = (card: PricedPlan, billable: Record<string, number>): number => {
  const keys = card.stages.map((s) => s.key);
  const own = Object.fromEntries(keys.map((k) => [k, billable[k] ?? 0]));
  const n = Object.values(own).reduce((a, b) => a + b, 0);
  if (n === 0) return 0;
  const w = planStageWeights(card);
  return w ? weightedSettlementCharge({ unitPricePoints: card.price.unitPricePoints, weights: w, billable: own, reservedPoints: card.price.reservePoints }) : Math.min(chargeForDelivered(n, card.price.unitPricePoints), card.price.reservePoints);
};

/** a ready mission row behind the guarded acceptance (the money fake + the atomic wrapper, as the web and the worker call it) */
function moneyWorld(plan: PricedPlan, itemAdmission: boolean | "error" | "missing" = true, balance = 100_000) {
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance, itemAdmission: itemAdmission === "missing" ? undefined : itemAdmission });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{ id: "msn_items01", user_id: USER_ID, status: "plan_ready", request_text: "طلب تجريبي", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints, updated_at: "2026-12-12T09:00:00.000Z", created_at: "2026-12-12T08:00:00.000Z" }]);
  const client: any = { from: (t: string) => { if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID }))); return db.from(t); }, rpc: atomic.rpc };
  const approve = () => approveMission(client, { id: "msn_items01", user_id: USER_ID, plan }, { atomicMission: { actorId: USER_ID, expectedUpdatedAt: "2026-12-12T09:00:00.000Z" } });
  const holds = () => money.ledger.filter((r) => r.type === "reserve");
  const holdCalls = () => money.rpcCalls.filter((c) => ["create_quote_atomic", "accept_quote_atomic", "claim_job_chunk", "accept_mission_quote_atomic"].includes(c.name));
  return { db, money, client, approve, holds, holdCalls };
}

describe("1 the reported shape: two trees, each priced and held as its own card", () => {
  it("not refused; each item = that tree priced alone; the hold = the sum of the item holds", () => {
    const plan = VIDEO();
    expect(refusesBasket(plan)).toBe(false);
    expect(plan.price.items).toHaveLength(2);
    const trees = [["fb_videos", "fb_comments"], ["x_videos", "x_comments"]];
    plan.price.items!.forEach((item, i) => {
      const own = alone(videoStages(), trees[i]).price;
      expect(item.stageKeys).toEqual(trees[i]);
      expect([item.unitPricePoints, item.maxChargePoints, item.reservePoints]).toEqual([own.unitPricePoints, own.maxChargePoints, own.reservePoints]);
    });
    expect(plan.price.reservePoints).toBe(plan.price.items!.reduce((n, i) => n + i.reservePoints, 0));
  });

  it("approveMission (guarded acceptance, admission true): ok, one quote, itemSettlement + the lock sealed, no stageWeights, hold = the sum", async () => {
    const plan = VIDEO();
    const w = moneyWorld(plan);
    const r = await w.approve();
    expect(r).toMatchObject({ ok: true, reservePoints: plan.price.reservePoints });
    expect(w.money.quotes.size).toBe(1);
    const item = [...w.money.quotes.values()][0].items[0];
    expect(item.itemSettlement).toEqual(itemSettlementOf(plan));
    expect(item.stageUnitsPoints).toEqual(ITEM_SETTLEMENT_MODE_LOCK);
    expect(item).not.toHaveProperty("stageWeights");
    expect(w.holds().map((h) => h.delta)).toEqual([-plan.price.reservePoints]);
  });

  it("the planner publishes the reported card (plan_ready, one card, the price as built), never the honest end", async () => {
    planner.plan = VIDEO();
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    store.missions.set("msn_pub1", newMission({ id: "msn_pub1", user_id: USER_ID, status: "planning", request_text: "طلب تجريبي" }));
    const deps: RunnerDeps = { store, client: money.client, catalog: loadTregCatalog(), driver: createFakeDriver([]), recorder: rec.recorder, commit: rec.commit, call: vi.fn(async () => { throw new Error("no paid call"); }) as any, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, plannerModel: (async () => null) as any, notify: async () => undefined };
    await runPlanning(deps, store.missions.get("msn_pub1")!);
    const m = store.missions.get("msn_pub1")!;
    expect(m.status).toBe("plan_ready");
    expect(m.summary_ar).not.toBe(SPLIT_BASKET_END_AR);
    expect((m.plan as any).price).toEqual(planner.plan.price);
    expect(store.events.filter((e: any) => e.kind === "plan")).toHaveLength(1);
    expect(money.calls).toEqual([]);
  });
});

describe("2 the settlement oracle: Σ each tree's standalone settlement; release = hold − charge", () => {
  const plan = HOCR();
  const c = itemSettlementOf(plan)!;
  const H = plan.price.reservePoints;
  const trees = [alone(hocrStages(), ["places", "reviews"]), alone(hocrStages(), ["news"])];
  it.each([
    ["both trees full", { places: 100, reviews: 500, news: 100 }],
    ["one tree entirely empty", { places: 100, reviews: 500, news: 0 }],
    ["one child only missing", { places: 100, reviews: 0, news: 100 }],
    ["only the dear item", { places: 0, reviews: 0, news: 50 }],
    ["only the cheap item", { places: 50, reviews: 100, news: 0 }],
    ["zero billable (release whole)", { places: 0, reviews: 0, news: 0 }],
  ] as const)("%s", (_n, billable) => {
    const charge = itemSettlementCharge({ contract: c, billable, reservedPoints: H });
    expect(charge).toBe(trees.reduce((n, t) => n + standalone(t, billable), 0));
    expect(H - charge).toBe(H - trees.reduce((n, t) => n + standalone(t, billable), 0));
  });
  it("the video card: same rule for every case", () => {
    const v = VIDEO();
    const vt = [alone(videoStages(), ["fb_videos", "fb_comments"]), alone(videoStages(), ["x_videos", "x_comments"])];
    for (const b of [{ fb_videos: 3, fb_comments: 15, x_videos: 3, x_comments: 15 }, { fb_videos: 3, fb_comments: 0, x_videos: 0, x_comments: 0 }, { fb_videos: 3, fb_comments: 15, x_videos: 0, x_comments: 0 }, { fb_videos: 2, fb_comments: 7, x_videos: 1, x_comments: 3 }]) {
      expect(itemSettlementCharge({ contract: itemSettlementOf(v)!, billable: b, reservedPoints: v.price.reservePoints })).toBe(vt.reduce((n, t) => n + standalone(t, b), 0));
    }
  });
});

describe("4 + 5 + 6 witnesses and the unchanged shapes", () => {
  it("WITNESS historical places/reviews/news 100 / 250 / 0: 6,371 charged, 18,605 released from 24,976", () => {
    const plan = HOCR();
    expect(plan.price.reservePoints).toBe(24976);
    const charge = itemSettlementCharge({ contract: itemSettlementOf(plan)!, billable: { places: 100, reviews: 250, news: 0 }, reservedPoints: 24976 });
    expect(charge).toBe(6371);
    expect(24976 - charge).toBe(18605);
  });
  it("WITNESS two video trees, only 3 videos delivered: 41 (not 302)", () => {
    const plan = VIDEO();
    expect(itemSettlementCharge({ contract: itemSettlementOf(plan)!, billable: { fb_videos: 3, fb_comments: 0, x_videos: 0, x_comments: 0 }, reservedPoints: plan.price.reservePoints })).toBe(41);
    expect(Math.ceil(3 * plan.price.items![0].unitPricePoints)).toBe(302);
  });
  it("one root with a child: price, hold and settlement as on main (12,560 hold / 6,371 partial), no contract", () => {
    const plan = alone(hocrStages(), ["places", "reviews"]);
    expect(plan.price.items).toBeUndefined();
    expect(plan.price.reservePoints).toBe(12560);
    expect(itemSettlementOf(plan)).toBeNull();
    expect(refusesBasket(plan)).toBe(false);
    expect(weightedSettlementCharge({ unitPricePoints: plan.price.unitPricePoints, weights: planStageWeights(plan)!, billable: { places: 100, reviews: 250 }, reservedPoints: 12560 })).toBe(6371);
  });
  it("two root-only items: D-0543 unchanged (169 for 3 / 0), the quote has stageWeights and no itemSettlement", async () => {
    const st = () => [stage("companies", null, 10, 0.00894), stage("news", null, 10, 0.049)];
    const plan = { summary_ar: "شركات وأخبار", stages: st(), price: priceMissionByCode(stagePriceInputs(st()), { byItems: true }) } as unknown as PricedPlan;
    expect(itemSettlementOf(plan)).toBeNull();
    const money = fakeMoneyClient({ balance: 10_000 });
    const approved = await approveMission(money.client, { id: "msn_rootonly", user_id: USER_ID, plan });
    expect(approved.ok).toBe(true);
    const item = money.calls.find((c) => c.name === "create_quote_atomic")!.args.p_items[0];
    expect(item).not.toHaveProperty("itemSettlement");
    expect(item.stageWeights).toBeDefined();
    expect(money.calls.map((c) => c.name)).not.toContain("agent_item_settlement_ready");
    expect(weightedSettlementCharge({ unitPricePoints: plan.price.unitPricePoints, weights: planStageWeights(plan)!, billable: { companies: 3, news: 0 }, reservedPoints: plan.price.reservePoints })).toBe(169);
  });
});

describe("7 malformed or unsupported: refused, no card, no hold, no RPC", () => {
  const g = (key: string, parent: string | null) => stage(key, parent, 10, 0.0195);
  it.each([
    ["duplicate key", [g("a", null), g("b", "a"), g("a", null)]],
    ["missing parent", [g("a", null), g("b", "ghost"), g("c", null)]],
    ["self-parent", [g("a", null), g("b", "b"), g("c", null)]],
    ["cycle", [g("a", "b"), g("b", "a"), g("c", null)]],
    ["a helper root outside the trees", [stage("helper", null, 1, 0.0195, { deliver: false }), ...hocrStages()]],
  ])("%s → refused, approveMission plan_changed with 0 RPC", async (_n, stages) => {
    const plan = priced(stages);
    expect(refusesBasket(plan)).toBe(true);
    const w = moneyWorld(plan);
    expect(await w.approve()).toMatchObject({ ok: false, code: "plan_changed" });
    expect(w.money.rpcCalls).toEqual([]);
  });
  it("a forged seal (an item edited), a missing seal (basket-priced), a mismatched seal (another card's items): refused", () => {
    const plan = HOCR();
    const forged = { ...plan, price: { ...plan.price, items: plan.price.items!.map((i, k) => (k === 1 ? { ...i, unitPricePoints: i.unitPricePoints / 2 } : i)) } } as PricedPlan;
    const basket = { ...plan, price: priceMissionByCode(stagePriceInputs(hocrStages()).map(({ itemKey: _i, parentKey: _p, stageKey: _s, ...rest }: any) => rest)) } as PricedPlan;
    const mismatched = { ...plan, price: VIDEO().price } as PricedPlan;
    for (const p of [forged, basket, mismatched]) { expect(itemSettlementOf(p)).toBeNull(); expect(refusesBasket(p)).toBe(true); }
  });
  it("an estimated-people multi-item card and an item with listedRate stay fenced", () => {
    const plan = HOCR();
    const listed = { ...plan, price: { ...plan.price, items: plan.price.items!.map((i, k) => (k === 0 ? { ...i, listedRate: 1 } : i)) } } as PricedPlan;
    expect(itemSettlementOf(listed)).toBeNull();
    const people = priced([stage("companies", null, 10, 0.0195), stage("people", "companies", 30, 0.0195, { estimated: true, contact_kind: "people", rows_estimated: true }), stage("news", null, 10, 0.0195)]);
    expect(people.price.items).toHaveLength(2);
    expect(itemSettlementOf(people)).toBeNull();
    expect(refusesBasket(people)).toBe(true);
  });
  it.each([[false], ["error" as const], ["missing" as const]])("admission %s → settle_unavailable, ZERO hold RPCs", async (admission) => {
    const w = moneyWorld(VIDEO(), admission);
    expect(await w.approve()).toMatchObject({ ok: false, code: "settle_unavailable" });
    expect(w.holdCalls()).toEqual([]);
    expect(w.holds()).toEqual([]);
  });
  it("admission true at the preflight but false inside the guarded acceptance (switched off in between) → settle_unavailable, no hold", async () => {
    const w = moneyWorld(VIDEO());
    const rpc = w.client.rpc;
    w.client.rpc = async (name: string, args: any) => { if (name === "accept_mission_quote_atomic") w.money.setItemAdmission(false); return rpc(name, args); };
    expect(await w.approve()).toMatchObject({ ok: false, code: "settle_unavailable" });
    expect(w.holds()).toEqual([]);
    expect(w.money.quotes.size).toBe(0);
  });
  it("the non-atomic approval path → settle_unavailable before any RPC; a legacy card on it still runs create → accept → claim", async () => {
    const money = fakeMoneyClient({ itemAdmission: true });
    expect(await approveMission(money.client, { id: "msn_na1", user_id: USER_ID, plan: VIDEO() })).toMatchObject({ ok: false, code: "settle_unavailable" });
    expect(money.rpcCalls).toEqual([]);
    const legacy = fakeMoneyClient();
    expect((await approveMission(legacy.client, { id: "msn_na2", user_id: USER_ID, plan: alone(hocrStages(), ["places", "reviews"]) })).ok).toBe(true);
    expect(legacy.calls.map((c) => c.name).filter((n) => /quote|claim/.test(n))).toEqual(["create_quote_atomic", "accept_quote_atomic", "claim_job_chunk"]);
  });
});

describe("7 the web writers: the edit and the smaller offer", () => {
  const versionOf = async (client: any): Promise<unknown> => {
    const loaded: any = await loadCustomerMission(client, { id: "msn_items01", userId: USER_ID });
    const find = (v: any): unknown => (v && typeof v === "object" ? ("approvalVersion" in v ? v.approvalVersion : Object.values(v).map(find).find((x) => x !== undefined)) : undefined);
    return find(loaded);
  };
  it("an edit of the admitted card is saved re-priced by items (still a proven contract)", async () => {
    const w = moneyWorld(VIDEO());
    const r: any = await editPlanForCustomer(w.client, { id: "msn_items01", userId: USER_ID, edits: { stages: [{ key: "fb_comments", per_parent: 3 }] } });
    expect(r).toMatchObject({ ok: true, status: "plan_ready" });
    const saved = w.db.rows("missions")[0].plan as PricedPlan;
    expect(saved.price.items).toHaveLength(2);
    expect(itemSettlementOf(saved)).not.toBeNull();
  });
  it("an edit that would save a refused card (an estimated-people multi-item card, still fenced) is refused (409), the row unchanged", async () => {
    const basket = priced([stage("companies", null, 10, 0.0195), stage("people", "companies", 30, 0.0195, { estimated: true, contact_kind: "people", rows_estimated: true }), stage("news", null, 10, 0.0195)]);
    expect(refusesBasket(basket)).toBe(true);
    const w = moneyWorld(basket);
    const before = JSON.stringify(w.db.rows("missions")[0]);
    const r: any = await editPlanForCustomer(w.client, { id: "msn_items01", userId: USER_ID, edits: { stages: [{ key: "news", columns: ["text"] }] } });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(JSON.stringify(w.db.rows("missions")[0])).toBe(before);
    expect(w.db.rows("mission_events")).toEqual([]);
  });
  it("the smaller offer (real overLimit, no stub) for the reported card with a wallet below its hold: no offer is saved, the row unchanged, nothing held", async () => {
    const plan = VIDEO();
    const w = moneyWorld(plan, true, Math.floor(plan.price.reservePoints / 2));
    const v = await versionOf(w.client);
    const before = JSON.stringify(w.db.rows("missions")[0]);
    const a: any = await approveForCustomer(w.client, { id: "msn_items01", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: v });
    expect(a.ok).toBe(false);
    const r: any = await smallerVersionForCustomer(w.client, { id: "msn_items01", userId: USER_ID, approvalVersion: v, offer: { kind: "per_post", count: 1, reservePoints: 1 } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(w.db.rows("missions")[0])).toBe(before);
    expect(w.holds()).toEqual([]);
  });
});

describe("3 the worker delivers an item-settled card: item_billable in the manifest and the RPC, settled once", () => {
  const MISSION = "msn_items01";
  const NOTES = { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };
  const rowsOf = (prefix: string, n: number, parents: string[] = []) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}`, text: `${prefix} ${i}`, ...(parents.length ? { parent_id: parents[i % parents.length] } : {}) }));
  async function deliver(plan: PricedPlan, rows: Record<string, any[]>) {
    const w = moneyWorld(plan);
    const approved = await w.approve();
    if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
    const store = createMemoryStore();
    store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER_ID, plan, status: "executing", worker_id: "first", job_id: approved.jobId, quote_id: approved.quoteId, lease_until: new Date(START + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints }));
    w.money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const deps = { store, client: w.money.client, ownerId: "first", call: vi.fn(async () => { throw new Error("a provider was called"); }), driver: { run: vi.fn() }, models: { execution: "fixture" } } as unknown as RunnerDeps;
    const output = await buildMissionFiles(plan, rows);
    const result = await advanceMissionDelivery(deps, { ...store.missions.get(MISSION)! }, async () => ({ workbook: output, notes: NOTES }));
    if (typeof result === "string") throw new Error(result);
    const manifest = JSON.parse((await store.getFileBytes(MISSION, "settlement/v1.json"))!.toString("utf8"));
    return { ...w, store, deps, approved, receipt: result.receipt, manifest };
  }
  const fb = rowsOf("fv", 3);
  const x = rowsOf("xv", 3);
  it("full delivery: item_billable = every stage, the RPC carries it, the charge = Σ standalone; a retry replays, no second row", async () => {
    const plan = VIDEO();
    const d = await deliver(plan, { fb_videos: fb, fb_comments: rowsOf("fc", 15, fb.map((r) => r.id)), x_videos: x, x_comments: rowsOf("xc", 15, x.map((r) => r.id)) });
    const split = { fb_videos: 3, fb_comments: 15, x_videos: 3, x_comments: 15 };
    expect(d.manifest.item_billable).toEqual(split);
    expect(d.manifest).not.toHaveProperty("stage_billable");
    const fin = d.money.rpcCalls.filter((c) => c.name === "finalize_agent_delivery_atomic");
    expect(fin.at(-1)!.args.p_delivery.item_billable).toEqual(split);
    expect(d.receipt.charged_credits).toBe(itemSettlementCharge({ contract: itemSettlementOf(plan)!, billable: split, reservedPoints: plan.price.reservePoints }));
    expect(d.money.calls.map((c) => c.name)).toContain("settle_job_by_items_atomic");
    const rows = d.money.ledger.length;
    const again = await advanceMissionDelivery(d.deps, { ...d.store.missions.get(MISSION)! });
    expect(typeof again === "string" ? again : again.receipt).toEqual(d.receipt);
    expect(d.money.ledger.length).toBe(rows);
  });
  it("WITNESS only 3 fb videos delivered (children missing): item_billable states the zeros; 41 charged (not 302)", async () => {
    const plan = VIDEO();
    const d = await deliver(plan, { fb_videos: fb });
    expect(d.manifest.item_billable).toEqual({ fb_videos: 3, fb_comments: 0, x_videos: 0, x_comments: 0 });
    expect(d.receipt).toMatchObject({ charged_credits: 41, refunded_credits: plan.price.reservePoints - 41 });
    expect(d.money.ledger.filter((r) => r.job_id === d.approved.jobId).map((r) => [r.id.slice(0, 4), r.delta])).toEqual([["res_", -plan.price.reservePoints], ["rel_", plan.price.reservePoints], ["chg_", -41]]);
  });
  it("the split is never guessed: a count outside the contract or a sum that is not the billed rows gives null", () => {
    const c = itemSettlementOf(VIDEO())!;
    expect(itemBillableOf(c, { fb_videos: 3, zzz: 1 }, {}, 3)).toBeNull();
    expect(itemBillableOf(c, { fb_videos: 3 }, {}, 2)).toBeNull();
    expect(itemBillableOf(c, { fb_videos: 3, zzz: 0 }, {}, 3)).toEqual({ fb_videos: 3, fb_comments: 0, x_videos: 0, x_comments: 0 });
  });
});

describe("8 + 10 the worker states its capability; only a capable caller claims an itemized job", () => {
  const worker = (store: ReturnType<typeof createMemoryStore>, t: number) => createWorker({ store, workerId: "w_new", version: "v1", modelLabel: () => "m", runMission: () => new Promise(() => undefined), now: () => new Date(t), readMemory: () => ({ rssMb: 100, treeRssMb: 120 }), memoryAdmitLimitMb: 500 });
  it("one heartbeat writes caps [item_settlement_v1] with caps_at === beat_at", async () => {
    const store = createMemoryStore();
    await worker(store, START).heartbeat();
    const beat = store.heartbeats.at(-1)!;
    expect(beat.caps).toEqual([ITEM_SETTLEMENT_CAP]);
    expect(beat.caps_at).toBe(beat.beat_at);
  });
  it("the poll passes [ITEM_SETTLEMENT_CAP] to claimMission", async () => {
    const store = createMemoryStore([newMission({ id: "msn_c0", user_id: "u", status: "queued" })]);
    const spy = vi.spyOn(store, "claimMission");
    await worker(store, START).tick();
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls[0][2]).toEqual([ITEM_SETTLEMENT_CAP]);
  });
  it("memoryStore: an itemized job is claimed only with the cap (old caller, empty caps, another cap: none); a legacy job by anyone", async () => {
    const make = () => {
      const store = createMemoryStore([newMission({ id: "msn_item", user_id: "u", status: "approved", quote_id: "quote_item" })]);
      store.quoteItems.set("quote_item", { itemSettlement: itemSettlementOf(VIDEO()), stageUnitsPoints: ITEM_SETTLEMENT_MODE_LOCK });
      return store;
    };
    expect(await make().claimMission("old", 120)).toBeNull();
    expect(await make().claimMission("old", 120, [])).toBeNull();
    expect(await make().claimMission("old", 120, ["item_settlement_v2"])).toBeNull();
    expect(await make().claimMission("new", 120, [ITEM_SETTLEMENT_CAP])).toMatchObject({ id: "msn_item", status: "executing" });
    const legacy = createMemoryStore([newMission({ id: "msn_leg", user_id: "u", status: "approved", quote_id: "quote_leg" })]);
    legacy.quoteItems.set("quote_leg", { unitPricePoints: 10 });
    expect(await legacy.claimMission("old", 120)).toMatchObject({ id: "msn_leg" });
  });
  it("supabaseStore: with caps the 3-arg call; PGRST202 → the 2-arg once; any other error surfaces, no fallback", async () => {
    const calls: any[] = [];
    const client = (answers: any[]) => ({ rpc: async (name: string, args: any) => { calls.push([name, args]); return answers.shift(); }, from: () => { throw new Error("no table"); } });
    calls.length = 0;
    expect(await createSupabaseStore(client([{ data: [{ id: "msn_1" }], error: null }])).claimMission("w", 120, [ITEM_SETTLEMENT_CAP])).toMatchObject({ id: "msn_1" });
    expect(calls).toEqual([["agent_claim_mission", { p_worker_id: "w", p_lease_seconds: 120, p_caps: [ITEM_SETTLEMENT_CAP] }]]);
    calls.length = 0;
    expect(await createSupabaseStore(client([{ data: null, error: { code: "PGRST202", message: "missing" } }, { data: [{ id: "msn_2" }], error: null }])).claimMission("w", 120, [ITEM_SETTLEMENT_CAP])).toMatchObject({ id: "msn_2" });
    expect(calls).toEqual([["agent_claim_mission", { p_worker_id: "w", p_lease_seconds: 120, p_caps: [ITEM_SETTLEMENT_CAP] }], ["agent_claim_mission", { p_worker_id: "w", p_lease_seconds: 120 }]]);
    calls.length = 0;
    await expect(createSupabaseStore(client([{ data: null, error: { code: "57014", message: "timeout" } }])).claimMission("w", 120, [ITEM_SETTLEMENT_CAP])).rejects.toThrow("claim: timeout");
    expect(calls).toHaveLength(1);
    calls.length = 0;
    await createSupabaseStore(client([{ data: [], error: null }])).claimMission("w", 120);
    expect(calls).toEqual([["agent_claim_mission", { p_worker_id: "w", p_lease_seconds: 120 }]]);
  });
});
