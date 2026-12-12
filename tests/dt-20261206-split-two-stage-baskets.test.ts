import { describe, expect, it, vi } from "vitest";

/**
 * DT-20261206-split-two-stage-baskets (D-0483, D-0484): a card of two or more items where one item has a follow-up stage is never published, saved or approved as one basket (HoCR main-exposure
 * replay: 100 places → 500 reviews + 100 news, delivered 100 / 250 / 0, settles 10,860 as a basket vs 6,371 for the places/reviews card alone). Synthetic stages only; no provider, no word list.
 */
const planner = vi.hoisted(() => ({ plan: null as any, compiled: null as any, recovered: null as any, offer: null as any }));
vi.mock("../agent/src/llmPlanner/run", async (orig) => {
  const real = await orig<typeof import("../agent/src/llmPlanner/run")>();
  return { ...real, runLlmPlanning: vi.fn(async () => ({ kind: "plan", plan: JSON.parse(JSON.stringify(planner.plan)), understanding: null, costUsd: 0, asked: 0 })) };
});

vi.mock("../agent/src/compiled", async (orig) => {
  const real = await orig<typeof import("../agent/src/compiled")>();
  return {
    ...real,
    compiledPlatformActive: vi.fn(() => planner.compiled !== null),
    planByCompiler: vi.fn(async () => ({ kind: "plan", plan: JSON.parse(JSON.stringify(planner.compiled)), reads: { pool: 0, exposure: 0, fresh: 0 }, llmCostUsd: 0 })),
  };
});

vi.mock("../agent/src/tools", async (orig) => {
  const real = await orig<typeof import("../agent/src/tools")>();
  return { ...real, recoverCompanyPeoplePlan: vi.fn(async (ctx: any) => { if (!planner.recovered) return real.recoverCompanyPeoplePlan(ctx); ctx.state.proposedPlan = JSON.parse(JSON.stringify(planner.recovered)); return { kind: "plan" }; }) };
});
vi.mock("../agent/src/companyPeopleRecovery", async (orig) => {
  const real = await orig<typeof import("../agent/src/companyPeopleRecovery")>();
  const option = { label: "سلّم المتاح", kind: "deliver", callId: "call_0001", endpointId: "synthetic.places", applied: [], waived: [], noteAr: "ملاحظة" };
  return {
    ...real,
    readRecoveryChoice: vi.fn(async (...a: any[]) => (planner.recovered ? { version: 1, question: "سؤال", options: [option], digest: "d" } : (real.readRecoveryChoice as any)(...a))),
    selectedRecoveryOption: vi.fn((c: any, answer: any) => (planner.recovered ? option : real.selectedRecoveryOption(c, answer))),
  };
});

vi.mock("../src/lib/agentMission/overLimit", async (orig) => {
  const real = await orig<typeof import("../src/lib/agentMission/overLimit")>();
  return { ...real, affordableVersionOf: vi.fn((plan: any, limit: number) => (planner.offer ? JSON.parse(JSON.stringify(planner.offer)) : real.affordableVersionOf(plan, limit))) };
});

import { isSplitBasket, shapeOf, SPLIT_BASKET_END_AR } from "../src/lib/agentMission/basketShape";
import { itemSettlementOf, refusesBasket } from "../src/lib/agentMission/itemSettlement";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { planStageWeights, weightedSettlementCharge } from "../src/lib/agentMission/stageWeights";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { approveMissionOnce } from "../src/lib/agentMission/approval";
import { approveForCustomer, editPlanForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runPlanning, type RunnerDeps } from "../agent/src/runMission";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
// the real hold cap (25,000) of production: HoCR's replay holds 24,976 (the suite default is a 600-point test cap)
vi.stubEnv("JOB_MAX_POINTS_CAP", "");

type S = { key: string; parent_key: string | null; deliver?: boolean; planned_rows?: number };
const g = (key: string, parent_key: string | null, deliver = true, planned_rows = 10): S => ({ key, parent_key, deliver, planned_rows });

// the stage shape and measured costs of HoCR's main-exposure replay (code-built pricing, synthetic endpoints)
const stage = (key: string, parent: string | null, rows: number, usd: number, extra: Record<string, unknown> = {}) => ({
  key, parent_key: parent, title_ar: key === "places" ? "الأماكن" : key === "reviews" ? "التقييمات" : key === "comments" ? "التعليقات" : key === "replies" ? "الردود" : "الأخبار",
  endpoint_id: `synthetic.${key}`, planned_rows: rows, expected_rows: rows, measured_cost_per_row_usd: usd, deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [], ...extra,
}) as any;
// DT-20261212-iran-split-p0 A (HoCR P1-1): the historical BASKET price (the item keys stripped from the inputs), so the stored plans stay basket-priced as on main
const basketInputs = (stages: any[]) => stagePriceInputs(stages).map(({ itemKey: _i, parentKey: _p, stageKey: _s, ...rest }: any) => rest);
const priced = (stages: any[], extra: Record<string, unknown> = {}): PricedPlan => ({ summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(basketInputs(stages)), ...extra }) as PricedPlan;
const hocrStages = () => [stage("places", null, 100, 0.0195), stage("reviews", "places", 500, 0.0000195), stage("news", null, 100, 0.0195)];
const hocrPlan = () => priced(hocrStages());
const placesReviews = () => priced(hocrStages().slice(0, 2));

describe("S1: the shape rule (roots and parent links only)", () => {
  it.each([
    ["a: places→reviews + news", [g("p", null), g("r", "p"), g("n", null)], true],
    ["b: + an undelivered helper root with no child: a helper never hides the two-stage item", [g("h", null, false), g("p", null), g("r", "p"), g("n", null)], true],
    ["c: one delivering item + a wholly undelivered helper tree", [g("p", null), g("r", "p"), g("h", null, false), g("hc", "h", false)], false],
    ["c2: a helper tree whose stages deliver no rows (deliver true, 0 rows) is no item", [g("p", null), g("r", "p"), g("h", null, true, 0)], false],
    ["d: an undelivered bridge above delivered reviews, alone", [g("p", null, false), g("r", "p")], false],
    ["d2: an undelivered bridge → reviews + news: the bridge's tree delivers, so it is an item", [g("p", null, false), g("r", "p"), g("n", null)], true],
    ["e: a lone stage whose parent is not a stage of the card", [g("x", "ghost")], true],
    ["f: a one-stage self-cycle", [g("x", "x")], true],
    ["g: a two-stage cycle", [g("x", "y"), g("y", "x")], true],
    ["h: a duplicate key", [g("x", null), g("x", null)], true],
    ["i: two one-stage items (D-0478)", [g("a", null), g("b", null)], false],
    ["j: one item of two stages alone (companies→people)", [g("c", null), g("pp", "c")], false],
    ["k: one stage", [g("a", null)], false],
  ])("%s", (_name, stages, split) => {
    expect(isSplitBasket(stages as any)).toBe(split);
  });
  it("items are the delivering trees, in plan order; malformed is its own answer", () => {
    expect(shapeOf([g("h", null, false), g("p", null), g("r", "p"), g("n", null)] as any)).toEqual({ kind: "ok", items: [{ rootKey: "p", stageKeys: ["p", "r"] }, { rootKey: "n", stageKeys: ["n"] }] });
    expect(shapeOf([g("x", "x")] as any)).toEqual({ kind: "malformed" });
    expect(isSplitBasket(undefined)).toBe(false);
  });
  it("the honest end is the Designer's approved line and passes the customer text rules", () => {
    expect(SPLIT_BASKET_END_AR).toBe("ما قدرناش نجهّز خطة للأجزاء مع بعض. لم يُخصم منك شيء. ابعت كل جزء في رسالة لوحده.");
    expect(checkCustomerText(SPLIT_BASKET_END_AR).issues).toEqual([]);
    expect(SPLIT_BASKET_END_AR).not.toMatch(/[A-Za-z0-9٠-٩؟?]/);
  });
});

describe("HoCR's main-exposure replay: the basket is never held", () => {
  it("the exposure itself (pricing helpers of main, unchanged): basket 10,860 vs 6,371 alone for 100 / 250 / 0", () => {
    const basket = hocrPlan();
    expect(basket.price).toMatchObject({ reservePoints: 24976, maxChargePoints: 21719 });
    const w = planStageWeights(basket)!;
    expect(weightedSettlementCharge({ unitPricePoints: basket.price.unitPricePoints, weights: w, billable: { places: 100, reviews: 250, news: 0 }, reservedPoints: basket.price.reservePoints })).toBe(10860);
    const alone = placesReviews();
    expect(alone.price.reservePoints).toBe(12560);
    expect(weightedSettlementCharge({ unitPricePoints: alone.price.unitPricePoints, weights: planStageWeights(alone)!, billable: { places: 100, reviews: 250 }, reservedPoints: alone.price.reservePoints })).toBe(6371);
  });
  it("approveMission: plan_changed before any price or RPC; 0 hold", async () => {
    const money = fakeMoneyClient();
    const r = await approveMission(money.client, { id: "msn_split01", user_id: USER_ID, plan: hocrPlan() });
    expect(r).toMatchObject({ ok: false, code: "plan_changed" });
    expect(money.calls).toEqual([]);
    expect(money.rpcCalls).toEqual([]);
    expect(money.ledger.filter((row) => row.type === "reserve")).toEqual([]);
  });
  it("approveMission: the same with an extra undelivered helper root (HoCR r2)", async () => {
    const money = fakeMoneyClient();
    const plan = priced([stage("helper", null, 1, 0.0195, { deliver: false }), ...hocrStages()]);
    expect((await approveMission(money.client, { id: "msn_split02", user_id: USER_ID, plan })).ok).toBe(false);
    expect(money.calls).toEqual([]);
  });
  it("counter: the places→reviews card alone is approved exactly as today (hold 12,560)", async () => {
    const money = fakeMoneyClient();
    const r = await approveMission(money.client, { id: "msn_alone01", user_id: USER_ID, plan: placesReviews() });
    expect(r).toMatchObject({ ok: true, reservePoints: 12560 });
  });
  it("counter: two one-stage items are approved as today", async () => {
    const money = fakeMoneyClient();
    const r = await approveMission(money.client, { id: "msn_two01", user_id: USER_ID, plan: priced([stage("news", null, 100, 0.0195), stage("posts", null, 50, 0.0195)]) });
    expect(r.ok).toBe(true);
  });
  it("approveMissionOnce (the admin approvals come through it): plan_changed before the cap check, 0 RPC", async () => {
    // a cap below the card's hold (24,976): the cap check would answer quote_failed, so plan_changed proves the shape fence runs first
    vi.stubEnv("JOB_MAX_POINTS_CAP", "600");
    const money = fakeMoneyClient();
    const snapshot = { id: "msn_split03", user_id: USER_ID, status: "plan_ready", plan: hocrPlan(), updated_at: "2026-12-06T10:00:00.000Z" };
    try {
      const r = await approveMissionOnce(money.client, { id: snapshot.id, actorId: USER_ID, expectUserId: USER_ID, snapshot });
      expect(r).toMatchObject({ ok: false, status: 409, code: "plan_changed" });
      expect(money.calls).toEqual([]);
    } finally {
      vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    }
  });
});

function webWorld(plan: PricedPlan, balance = 100_000) {
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{ id: "msn_web0001", user_id: USER_ID, status: "plan_ready", request_text: "طلب تجريبي", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints, updated_at: "2026-12-06T10:00:00.000Z", created_at: "2026-12-06T09:00:00.000Z" }]);
  const read: string[] = [];
  const client: any = { from: (t: string) => { read.push(t); if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID }))); return db.from(t); }, rpc: atomic.rpc };
  return { db, money, client, read };
}
const versionOf = async (client: any): Promise<unknown> => {
  const loaded: any = await loadCustomerMission(client, { id: "msn_web0001", userId: USER_ID });
  const find = (v: any): unknown => (v && typeof v === "object" ? ("approvalVersion" in v ? v.approvalVersion : Object.values(v).map(find).find((x) => x !== undefined)) : undefined);
  return find(loaded);
};

describe("the web writers and the customer's approval", () => {
  it("approveForCustomer: a split card with a wallet below its hold gets plan_changed (409) before the wallet is read, never a top-up answer; nothing held", async () => {
    const w = webWorld(hocrPlan(), 100);
    const v = await versionOf(w.client);
    w.read.length = 0;
    const r: any = await approveForCustomer(w.client, { id: "msn_web0001", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: v });
    expect(r).toMatchObject({ ok: false, status: 409, error: "تغيّر سعر الخطة في النظام، ولم يُخصم شيء من رصيدك. أعد إرسال الطلب ليُحسب لك بالسعر المحدّث." });
    expect(w.read).not.toContain("credit_ledger");
    expect(w.money.calls).toEqual([]);
    expect(w.money.ledger.filter((row) => row.type === "reserve")).toEqual([]);
  });
  it("counter: the places→reviews card goes on to the wallet check as today (the fence does not stop it)", async () => {
    const w = webWorld(priced([stage("places", null, 10, 0.0195), stage("reviews", "places", 50, 0.0000195)]), 100);
    const v = await versionOf(w.client);
    w.read.length = 0;
    const r: any = await approveForCustomer(w.client, { id: "msn_web0001", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: v });
    expect(w.read).toContain("credit_ledger");
    expect(r.error).not.toBe("تغيّر سعر الخطة في النظام، ولم يُخصم شيء من رصيدك. أعد إرسال الطلب ليُحسب لك بالسعر المحدّث.");
  });
  it("HoCR's edit repro: comments (replies off) + news; turning the replies back on is saved as an ITEM-SETTLED card (DT-20261212-iran-split-p0 A, D-0570): two items, a proven contract, priced exactly as a fresh card of the same trees (D4), 0 RPC", async () => {
    const replies = stage("replies", "comments", 40, 0.0000195, { replies_of: "comments" });
    const plan = priced([stage("comments", null, 20, 0.0195), stage("news", null, 30, 0.0195)], { replies_off: replies, replies_status: "off" });
    const w = webWorld(plan);
    const r: any = await editPlanForCustomer(w.client, { id: "msn_web0001", userId: USER_ID, edits: { stages: [{ key: "comments", replies: true }] } });
    expect(r).toMatchObject({ ok: true, status: "plan_ready" });
    const saved = w.db.rows("missions")[0].plan as PricedPlan;
    expect(saved.price.items).toHaveLength(2);
    expect(itemSettlementOf(saved)).not.toBeNull();
    expect(refusesBasket(saved)).toBe(false);
    const fresh = priceMissionByCode(stagePriceInputs(saved.stages, saved.contact_steps));
    expect({ items: saved.price.items, max: saved.price.maxChargePoints, hold: saved.price.reservePoints }).toEqual({ items: fresh.items, max: fresh.maxChargePoints, hold: fresh.reservePoints });
    expect(w.money.calls).toEqual([]);
  });
  it("counter (DT-20261212-iran-split-p0 A): an estimated-people multi-item card (still fenced) edited is refused (409); the row is unchanged, no plan event, 0 RPC", async () => {
    const plan = priced([stage("companies", null, 10, 0.0195), stage("people", "companies", 30, 0.0195, { estimated: true, contact_kind: "people", rows_estimated: true }), stage("news", null, 10, 0.0195)]);
    expect(refusesBasket(plan)).toBe(true);
    const w = webWorld(plan);
    const before = JSON.stringify(w.db.rows("missions")[0]);
    const r: any = await editPlanForCustomer(w.client, { id: "msn_web0001", userId: USER_ID, edits: { stages: [{ key: "news", columns: ["text"] }] } });
    expect(r).toMatchObject({ ok: false, status: 409, error: "تغيّر سعر الخطة في النظام، ولم يُخصم شيء من رصيدك. أعد إرسال الطلب ليُحسب لك بالسعر المحدّث." });
    expect(JSON.stringify(w.db.rows("missions")[0])).toBe(before);
    expect(w.db.rows("mission_events")).toEqual([]);
    expect(w.money.calls).toEqual([]);
  });
  it("counter: the same edit on a one-item comments card restores the replies and saves as today", async () => {
    const replies = stage("replies", "comments", 40, 0.0000195, { replies_of: "comments" });
    const w = webWorld(priced([stage("comments", null, 20, 0.0195)], { replies_off: replies, replies_status: "off" }));
    const r: any = await editPlanForCustomer(w.client, { id: "msn_web0001", userId: USER_ID, edits: { stages: [{ key: "comments", replies: true }] } });
    expect(r).toMatchObject({ ok: true, status: "plan_ready" });
    expect(w.db.rows("missions")[0].plan.stages.map((s: any) => s.key)).toEqual(["comments", "replies"]);
  });
});

describe("the worker never publishes the card (the planner's own card path)", () => {
  const catalog = loadTregCatalog();
  const run = async (plan: PricedPlan) => {
    planner.plan = plan;
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    store.missions.set("msn_w1", newMission({ id: "msn_w1", user_id: USER_ID, status: "planning", request_text: "طلب تجريبي" }));
    const driver = createFakeDriver([]);
    const deps: RunnerDeps = { store, client: money.client, catalog, driver, recorder: rec.recorder, commit: rec.commit, call: vi.fn(async () => { throw new Error("no paid call"); }) as any, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, plannerModel: (async () => null) as any, notify: async () => undefined };
    await runPlanning(deps, store.missions.get("msn_w1")!);
    return { mission: store.missions.get("msn_w1")!, events: store.events, money };
  };
  it("HoCR's replay: no card, the honest end (Designer line), plan cleared, 0 hold, 0 money call", async () => {
    const r = await run(hocrPlan());
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.mission.summary_ar).toBe(SPLIT_BASKET_END_AR);
    expect(r.events.some((e: any) => e.kind === "plan")).toBe(false);
    expect(r.events.some((e: any) => e.kind === "result" && e.message_ar === SPLIT_BASKET_END_AR)).toBe(true);
    expect(r.money.calls).toEqual([]);
  });
  it("counter: the places→reviews card alone is published exactly as built (same plan, same price)", async () => {
    const plan = placesReviews();
    const r = await run(plan);
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as any).price).toEqual(plan.price);
    expect((r.mission.plan as any).stages.map((s: any) => s.key)).toEqual(["places", "reviews"]);
  });
  it("counter: two one-stage items are published as today", async () => {
    const plan = priced([stage("news", null, 100, 0.0195), stage("posts", null, 50, 0.0195)]);
    const r = await run(plan);
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as any).price).toEqual(plan.price);
  });
});

describe("the worker never publishes the card (the agent path: a card built by code)", () => {
  const catalog = loadTregCatalog();
  const run = async (plan: PricedPlan) => {
    planner.compiled = plan;
    try {
      const store = createMemoryStore();
      const money = fakeMoneyClient();
      const rec = fakeRecorder();
      store.missions.set("msn_a1", newMission({ id: "msn_a1", user_id: USER_ID, status: "planning", request_text: "طلب تجريبي" }));
      const deps: RunnerDeps = { store, client: money.client, catalog, driver: createFakeDriver([]), recorder: rec.recorder, commit: rec.commit, call: vi.fn(async () => { throw new Error("no paid call"); }) as any, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined };
      await runPlanning(deps, store.missions.get("msn_a1")!);
      return { mission: store.missions.get("msn_a1")!, events: store.events, money };
    } finally { planner.compiled = null; }
  };
  it("HoCR's replay through the agent path: no card, the honest end, plan cleared, 0 money call", async () => {
    const r = await run(hocrPlan());
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.mission.summary_ar).toBe(SPLIT_BASKET_END_AR);
    expect(r.events.some((e: any) => e.kind === "plan")).toBe(false);
    expect(r.money.calls).toEqual([]);
  });
  it("counter: the places→reviews card alone is published as built", async () => {
    const plan = placesReviews();
    const r = await run(plan);
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as any).price).toEqual(plan.price);
  });
});

describe("the worker never publishes the card (the recovery answer's card)", () => {
  const catalog = loadTregCatalog();
  const run = async (plan: PricedPlan) => {
    planner.recovered = plan;
    try {
      const store = createMemoryStore();
      const money = fakeMoneyClient();
      const rec = fakeRecorder();
      store.missions.set("msn_r1", newMission({ id: "msn_r1", user_id: USER_ID, status: "planning", request_text: "طلب تجريبي", answer_text: "سلّم المتاح" } as any));
      const deps: RunnerDeps = { store, client: money.client, catalog, driver: createFakeDriver([]), recorder: rec.recorder, commit: rec.commit, call: vi.fn(async () => { throw new Error("no paid call"); }) as any, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined };
      await runPlanning(deps, store.missions.get("msn_r1")!);
      return { mission: store.missions.get("msn_r1")!, events: store.events, money };
    } finally { planner.recovered = null; }
  };
  it("a recovered card of the blocked shape: no card, the honest end, 0 money call", async () => {
    const r = await run(hocrPlan());
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.mission.summary_ar).toBe(SPLIT_BASKET_END_AR);
    expect(r.money.calls).toEqual([]);
  });
  it("counter: a recovered one-item card is published as built", async () => {
    const plan = placesReviews();
    const r = await run(plan);
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as any).price).toEqual(plan.price);
  });
});

/** A wallet the customer actions can read (the exact count + paged rows they verify), so the smaller-version offer is really computed. */
function walletWorld(stored: PricedPlan, balance: number) {
  const w = webWorld(stored, balance);
  const rows = () => w.money.ledger.map((r) => ({ id: r.id, delta: String(r.delta) }));
  const ledger = () => { const st: any = { head: false, r: [0, 0] }; const b: any = { select: (_c: string, o?: { head?: boolean }) => { st.head = o?.head === true; return b; }, eq: () => b, order: () => b, range: (x: number, y: number) => { st.r = [x, y]; return b; }, then: (res: any) => res(st.head ? { count: rows().length, error: null } : { data: rows().slice(st.r[0], st.r[1] + 1), error: null }) }; return b; };
  const from = w.client.from;
  w.client.from = (t: string) => (t === "credit_ledger" ? ledger() : from(t));
  return w;
}

describe("the smaller-version save never stores the blocked shape", () => {
  const stored = () => priced([stage("news", null, 100, 0.0195), stage("posts", null, 100, 0.0195)]);
  const smallSplit = () => priced([stage("places", null, 5, 0.0195), stage("reviews", "places", 10, 0.0000195), stage("news", null, 5, 0.0195)]);
  const smallOne = () => priced([stage("news", null, 5, 0.0195), stage("posts", null, 5, 0.0195)]);
  const select = async (candidate: PricedPlan) => {
    planner.offer = { kind: "per_post", count: 5, plan: candidate, countAr: "خمسة" };
    try {
      const w = walletWorld(stored(), 3000);
      const v = await versionOf(w.client);
      const before = JSON.stringify(w.db.rows("missions")[0]);
      const r: any = await smallerVersionForCustomer(w.client, { id: "msn_web0001", userId: USER_ID, approvalVersion: v, offer: { kind: "per_post", count: 5, reservePoints: candidate.price.reservePoints } });
      return { r, w, before };
    } finally { planner.offer = null; }
  };
  it("an offer whose plan has the blocked shape is refused (409), the row unchanged, no plan event", async () => {
    expect(smallSplit().price.reservePoints).toBeLessThan(3000);
    const { r, w, before } = await select(smallSplit());
    expect(r).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(JSON.stringify(w.db.rows("missions")[0])).toBe(before);
    expect(w.db.rows("mission_events")).toEqual([]);
  });
  it("counter: an offer of two one-stage items is saved as today", async () => {
    const { r, w } = await select(smallOne());
    expect(r).toMatchObject({ ok: true, status: "plan_ready" });
    expect(w.db.rows("missions")[0].plan.stages.map((s: any) => s.planned_rows)).toEqual([5, 5]);
  });
});
