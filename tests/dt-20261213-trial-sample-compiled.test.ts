import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261213-trial-points PR-G (PLAN-G §4, HoCR G1-G P1-2/P1-4, P2-1/P2-2/P2-5; P0 Step 4): THE TRIAL SAMPLE OF A COMPILED SINGLE-STAGE COUNT PLAN.
 * The fixture is the stored plan of the live case (`tests/fixtures/trial-compiled-x-500.json`: only the plan; no user, no request text, placeholder sample rows):
 * 500 tweets, 240 points (hold 275), unit 0.478157. A trial wallet of 226 is offered the 410-tweet sample at the full card's unit, the full price and the «up to» rest.
 * The names in [brackets] are the invariants the mutants (HANDOFF-G.md: M1-M3, M5-M8) are matched on. No provider, no model, no network.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
// the production hold cap (25,000): the suite default is a 600-point test cap
vi.stubEnv("JOB_MAX_POINTS_CAP", "");

import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { chargeForDelivered, reservePointsFor } from "../src/lib/agentMission/price";
import { sampleShapeOf, type PricedPlan } from "../src/lib/agentMission/plan";
import { repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { affordableVersionOf, publicPlanOf, sampleVersionOf } from "../src/lib/agentMission/overLimit";
import { approveForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { SAMPLE_REQUOTED_AR } from "../src/lib/agentMission/sampleContinuation";
import { SAMPLE_OFFER_AR } from "../src/components/mission/AgentMissionCard";
import { USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

const FIXTURE_PATH = "tests/fixtures/trial-compiled-x-500.json";
const GOLDEN_PATH = "tests/fixtures/trial-compiled-x-500.golden.json";
// DT-20261219-treg-undercharge-sweep (rev 10): the golden's one change is the revision stamp `pricedUnder` 9 -> 10 (the X tools in this plan are not rev-10 ids; every price field is byte-identical)
// OPS-TREG-cloro-reprice CHANGED (revision 11): only the price stamp pricedUnder 10 -> 11 was re-pinned; the run where ONLY the stamps were 11 (no Cloro price moved) gives the same pins byte for byte, so rows, prices, holds and money are unchanged.
// OPS-TREG-price-rev12 CHANGED (revision 12): only the price stamp pricedUnder 11 -> 12 was re-pinned; the run where ONLY the stamps were 12 (no price moved) gives the same pins byte for byte, so rows, prices, holds and money are unchanged.
// OPS-TREG-price-rev13 CHANGED (revision 13, D-0781): only the price stamp pricedUnder 12 -> 13 was re-pinned in the golden (1 place); every other field deep-equals the old golden.
// OPS-TREG-price-rev16 CHANGED (revision 16, D-0810): only the price stamp pricedUnder 15 -> 16 was re-pinned in the golden (1 place); every other field deep-equals the old golden (none of the 7 revision-16 ids is used here).
// OPS-TREG-price-rev17 CHANGED (revision 17, D-0838): only the price stamp pricedUnder 16 -> 17 was re-pinned in the golden (1 place); every other field deep-equals the old golden (no revision-17 id is used here).
// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the price stamp pricedUnder 17 -> 18 was re-pinned in tests/fixtures/trial-compiled-x-500.golden.json; every other number is byte-identical.
// DT-20261216-treg-repricing (rev 6): the golden's one change is the revision stamp `pricedUnder` 5 -> 6 (the X tools in this plan were not repriced; every price field is byte-identical)
const STORED = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as PricedPlan;
const fresh = (): PricedPlan => structuredClone(STORED);
const WALLET = 226;
const U = 0.478157;

type Standing = "paying" | "enforce" | "shadow" | "account_error" | "limits_error" | "throws";
/** the C2 suite's world (tests/dt-20261213-trial-sample.test.ts, copied so that file stays unedited), with the mission id a parameter (HoCR P2-1: no shared once-set key between tests) */
function world(plan: PricedPlan, balance: number, initial: Standing, mission = "msn_compiled0001") {
  let standing = initial;
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{ id: mission, user_id: USER_ID, created_by: USER_ID, status: "plan_ready", request_text: "طلب تجريبي", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints, updated_at: "2026-12-14T10:00:00.000Z", created_at: "2026-12-14T09:00:00.000Z" }]);
  const trialCalls: string[] = [];
  const rpc = async (name: string, args: any) => {
    if (name === "trial_account" || name === "trial_limits") {
      trialCalls.push(name);
      if (standing === "throws") throw new Error("network down");
      if (name === "trial_account") return standing === "account_error" ? { data: null, error: { message: "timeout" } } : { data: standing !== "paying", error: null };
      return standing === "limits_error" ? { data: null, error: { message: "timeout" } } : { data: { mode: standing === "enforce" ? "enforce" : "shadow", maxOutputTokens: 8192 }, error: null };
    }
    return atomic.rpc(name, args);
  };
  const client: any = { from: (t: string) => { if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID }))); return db.from(t); }, rpc };
  return { db, money, client, mission, trialCalls, setStanding: (next: Standing) => { standing = next; }, row: () => db.rows("missions").find((m: any) => m.id === mission) };
}
type World = ReturnType<typeof world>;
const view = async (w: World) => (await loadCustomerMission(w.client, { id: w.mission, userId: USER_ID }) as any).view;
const versionOf = (v: any): unknown => (v && typeof v === "object" ? ("approvalVersion" in v ? v.approvalVersion : Object.values(v).map(versionOf).find((x) => x !== undefined)) : undefined);
const logs = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((c: any[]) => { try { return JSON.parse(String(c[0])); } catch { return null; } }).filter((l: any) => l && String(l.tag).startsWith("trial."));
const selectOffer = async (w: World) => {
  const v = await view(w);
  const o = v.affordability.offer;
  return smallerVersionForCustomer(w.client, { id: w.mission, userId: USER_ID, approvalVersion: versionOf(v), offer: o && { kind: o.kind, count: o.count, reservePoints: o.reservePoints } });
};
const approveNow = async (w: World) => approveForCustomer(w.client, { id: w.mission, userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: versionOf(await view(w)) }) as any;
const planEvents = (w: World) => (w.db.rows("mission_events") ?? []).filter((e: any) => e.kind === "plan").length;

/** the stored card under another stage key and platform (HoCR P2-5: the scope is the shape, not X) */
function rekeyed(plan: PricedPlan, key: string, platform: string): PricedPlan {
  const p = structuredClone(plan) as any;
  const old = p.stages[0].key;
  p.stages[0].key = key;
  p.compiled.platform = platform;
  p.compiled.promises = { [key]: p.compiled.promises[old] };
  p.compiled.constraints = { [key]: p.compiled.constraints[old] };
  p.compiled.llm.steps = p.compiled.llm.steps.map((s: any) => ({ ...s, key, platform }));
  return p;
}
const mutate = (f: (p: any) => void) => () => { const p = fresh() as any; f(p); return p as PricedPlan; };
const child = (p: any, extra: Record<string, unknown> = {}) => ({ ...structuredClone(p.stages[0]), key: "ai_replies", parent_key: p.stages[0].key, per_parent_rows: 5, planned_rows: p.stages[0].planned_rows * 5, expected_rows: p.stages[0].planned_rows * 5, ...extra });

/** must-pass 3: every shape but the one root with one exact promise stays outside (no sample, today's top_up) */
const UNSUPPORTED: Array<[string, () => PricedPlan]> = [
  ["a child stage (per_parent_rows 5)", mutate((p) => { p.stages.push(child(p)); })],
  ["the real per-post shape: posts + comments, promises exact / counter, 2 steps", mutate((p) => {
    p.compiled.platform = "facebook";
    p.stages.push(child(p));
    p.compiled.promises = { ai_tweets: { type: "exact", n: 500 }, ai_replies: { type: "counter" } };
    p.compiled.llm.steps.push({ ...p.compiled.llm.steps[0], key: "ai_replies" });
  })],
  ["a replies stage (replies_of)", mutate((p) => { p.stages[0].replies_of = "ai_tweets"; })],
  ["replies_open", mutate((p) => { p.stages[0].replies_open = true; })],
  ["replies_off", mutate((p) => { p.replies_off = true; })],
  ["a promise of type open", mutate((p) => { p.compiled.promises.ai_tweets = { type: "open" }; })],
  ["a promise of type counter", mutate((p) => { p.compiled.promises.ai_tweets = { type: "counter", n: 500 }; })],
  ["estimated", mutate((p) => { p.stages[0].estimated = true; })],
  ["promise_total", mutate((p) => { p.stages[0].promise_total = 500; })],
  ["pinned_rows", mutate((p) => { p.stages[0].pinned_rows = ["ph_1"]; })],
  ["2 promises", mutate((p) => { p.compiled.promises.other = { type: "exact", n: 10 }; })],
  ["no promise", mutate((p) => { p.compiled.promises = {}; })],
  ["llm.steps: 2 steps", mutate((p) => { p.compiled.llm.steps.push({ ...p.compiled.llm.steps[0] }); })],
  ["llm.steps: another key", mutate((p) => { p.compiled.llm.steps[0].key = "other"; })],
  ["by is not the compiler", mutate((p) => { p.compiled.by = "model"; })],
];

afterEach(() => vi.restoreAllMocks());

describe("PR-G G1 the compiled single-stage plan gets the sample [compiled_sample]", () => {
  it("the stored plan is the live card: 500 rows, 240 points, hold 275, unit 0.478157, no basket for pricing", () => {
    const full = repriceStoredPlan(fresh());
    expect({ rows: full.deliveredRows, max: full.maxChargePoints, reserve: full.reservePoints, unit: full.unitPricePoints, overCap: full.overCap, listed: full.listedRate ?? null })
      .toEqual({ rows: 500, max: 240, reserve: 275, unit: U, overCap: false, listed: null });
    expect(full.reservePoints).toBeGreaterThan(WALLET);
  });

  it("sampleVersionOf(stored, 226): N = the largest count whose hold at the full unit fits (brute loop), hold 226, max 197, pin {sample, 500, 240, u}; compiled untouched [compiled_sample]", () => {
    let largest = 0;
    for (let n = 1; n < 500; n += 1) if (reservePointsFor(n, U) <= WALLET) largest = n;
    expect(largest).toBe(410);
    const s = sampleVersionOf(fresh(), WALLET);
    if (!s.ok) throw new Error(s.reason);
    const p = s.version.plan;
    expect(s.version.count).toBe(largest);
    expect({ reserve: p.price.reservePoints, max: p.price.maxChargePoints, unit: p.price.unitPricePoints, rows: p.price.deliveredRows }).toEqual({ reserve: 226, max: 197, unit: U, rows: 410 });
    expect(reservePointsFor(411, U)).toBe(227);
    expect(p.price.maxChargePoints).toBe(chargeForDelivered(410, U));
    expect(p.price_pin).toEqual({ kind: "sample", full_rows: 500, full_price_points: 240, unit_points: U });
    expect(s.version.sample).toEqual({ fullRows: 500, fullPricePoints: 240, restUpToPoints: 43 });
    expect(p.stages[0].planned_rows).toBe(410);
    // HoCR P2-4 (R1): the compiled mark is the stored one, byte for byte (promises.n stays 500; the runner stops on planned_rows)
    expect(p.compiled).toEqual(STORED.compiled);
    expect(sampleShapeOf(fresh()).ok).toBe(true);
  });

  it("the view: mode offer, 410 rows held at 226, the full price 240 and the rest up to 43 on the card [compiled_sample]", async () => {
    const w = world(fresh(), WALLET, "enforce", "msn_compiled_g1view");
    const v = await view(w);
    expect(v.affordability.mode).toBe("offer");
    expect(v.affordability.offer).toMatchObject({ kind: "count", count: 410, reservePoints: 226, maxChargePoints: 197, sample: { fullRows: 500, fullPricePoints: 240, restUpToPoints: 43 } });
    const line = SAMPLE_OFFER_AR(500, 240, 43);
    for (const n of ["٥٠٠", "٢٤٠", "٤٣"]) expect(line).toContain(n);
    expect(w.money.calls).toEqual([]);
  });

  it("select saves the pinned 410-row card; approve (still a trial in enforce) holds 226 at u; 0 model calls, one mission [compiled_sample]", async () => {
    const w = world(fresh(), WALLET, "enforce", "msn_compiled_g1select");
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const stored = w.row().plan as PricedPlan;
    expect(stored.price_pin).toEqual({ kind: "sample", full_rows: 500, full_price_points: 240, unit_points: U });
    expect(stored.stages).toHaveLength(1);
    expect(stored.stages[0].planned_rows).toBe(410);
    expect(stored.compiled).toEqual(STORED.compiled);
    expect([w.row().reserved_points, w.row().unit_price_points]).toEqual([226, U]);
    expect(w.money.calls).toEqual([]);
    const r = await approveNow(w);
    expect(r).toMatchObject({ ok: true, reservePoints: 226 });
    const quote = w.money.calls.find((c) => c.name === "create_quote_atomic");
    expect([quote?.args.p_items[0].unitPricePoints, quote?.args.p_total_points]).toEqual([U, 226]);
    expect(w.db.rows("missions")).toHaveLength(1);
    expect(new Set(w.trialCalls)).toEqual(new Set(["trial_account", "trial_limits"]));
  });

  it("HoCR P2-5 (R2): a single-stage non-X compiled posts plan with one exact promise is admitted the same way (the scope is the shape) [compiled_sample]", () => {
    const tiktok = rekeyed(fresh(), "videos", "tiktok");
    expect(sampleShapeOf(tiktok).ok).toBe(true);
    const s = sampleVersionOf(tiktok, WALLET);
    if (!s.ok) throw new Error(s.reason);
    expect([s.version.count, s.version.plan.price.reservePoints, s.version.plan.price.maxChargePoints]).toEqual([410, 226, 197]);
    expect(s.version.plan.compiled).toEqual(tiktok.compiled);
  });
});

/** the paying, non-trial, shadow and standing-error answers of origin/main for the stored plan (recorded by RECORD_GOLDEN=1 on the base head; HANDOFF-G.md names it) */
async function goldenNow() {
  const out: Record<string, unknown> = {};
  for (const standing of ["paying", "shadow", "account_error", "limits_error", "throws"] as const) {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const w = world(fresh(), WALLET, standing, `msn_compiled_golden_${standing}`);
    const affordability = (await view(w)).affordability;
    const select = await selectOffer(w);
    out[standing] = { affordability, select, planUnchanged: isDeepStrictEqual(w.row().plan, STORED), money: w.money.calls };
  }
  out.affordableVersionOf = affordableVersionOf(fresh(), WALLET);
  const plain = { ...fresh(), compiled: null } as unknown as PricedPlan;
  const s = sampleVersionOf(plain, WALLET);
  out.compiledNull = s.ok ? { count: s.version.count, sample: s.version.sample, pin: s.version.plan.price_pin, price: s.version.plan.price, stages: s.version.plan.stages } : s;
  return JSON.parse(JSON.stringify(out));
}

describe("PR-G G2 every account that is not a trial in enforce sees exactly origin/main [paying_unchanged]", () => {
  // title kept as the trace key; since A4M M1 (D-0878) affordableVersionOf is a count offer, see (a)
  it("paying, shadow and standing errors: the view and the select deep-equal the golden of the base; affordableVersionOf is null as on main [paying_unchanged]", async () => {
    const now = await goldenNow();
    if (process.env.RECORD_GOLDEN === "1") writeFileSync(GOLDEN_PATH, `${JSON.stringify(now, null, 2)}\n`);
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
    expect(now).toEqual(golden);
    // A4M M1 CHANGED: paying, shadow and standing-error accounts now get the plain count offer for a compiled one-root plan (affordableVersionOf → count 373 at wallet 226) (CTO D-0878)
    expect(golden.affordableVersionOf).toMatchObject({ kind: "count", count: 373 });
    // A4M M1 CHANGED: paying, shadow and standing-error accounts now get the plain count offer for a compiled one-root plan (affordableVersionOf → count 373 at wallet 226) (unit 0.526846)
    expect(golden.affordableVersionOf.plan.price).toMatchObject({ reservePoints: 226, maxChargePoints: 197 });
    for (const s of ["paying", "shadow", "account_error", "limits_error", "throws"]) {
      // A4M M1 CHANGED: paying, shadow and standing-error accounts now get the plain count offer for a compiled one-root plan (affordableVersionOf → count 373 at wallet 226)
      expect(golden[s].affordability.offer).toMatchObject({ kind: "count", count: 373, reservePoints: 226, maxChargePoints: 197 });
      // A4M M1 CHANGED: paying, shadow and standing-error accounts now get the plain count offer for a compiled one-root plan (affordableVersionOf → count 373 at wallet 226)
      expect(golden[s].affordability.offer.sample).toBeUndefined();
    }
  });
});

describe("PR-G G3 every other compiled shape stays outside [compiled_unsupported]", () => {
  it.each(UNSUPPORTED)("%s: sample_shape_unsupported, and the trial's card is a paying account's card (no offer) [compiled_unsupported]", async (name, make) => {
    expect(sampleVersionOf(make(), WALLET)).toEqual({ ok: false, reason: "sample_shape_unsupported" });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const id = `msn_g3_${name.replace(/[^a-z0-9]+/gi, "_")}`;
    const trial = (await view(world(make(), WALLET, "enforce", id))).affordability;
    const paying = (await view(world(make(), WALLET, "paying", id))).affordability;
    expect(trial.offer).toBeUndefined();
    expect(trial).toEqual(paying);
    expect(["top_up", "edit"]).toContain(trial.mode);
  });

  it("compiled: null takes the old path, deep-equal to origin/main's answer (the golden) [compiled_unsupported]", () => {
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
    const plain = { ...fresh(), compiled: null } as unknown as PricedPlan;
    const s = sampleVersionOf(plain, WALLET);
    const now = JSON.parse(JSON.stringify(s.ok ? { count: s.version.count, sample: s.version.sample, pin: s.version.plan.price_pin, price: s.version.plan.price, stages: s.version.plan.stages } : s));
    expect(now).toEqual(golden.compiledNull);
  });
});

describe("PR-G HoCR P1-2 sample_after_topup on a compiled sample [paying_not_sample]", () => {
  it("selected as a trial, topped up, then approved: 409 SAMPLE_REQUOTED_AR, the saved card is the stored 500-row card (275/240/u), no hold, one plan event [paying_not_sample]", async () => {
    const w = world(fresh(), WALLET, "enforce", "msn_compiled_requote");
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    expect((w.row().plan as PricedPlan).price_pin?.kind).toBe("sample");
    const events = planEvents(w);
    w.setStanding("paying");
    w.trialCalls.length = 0;
    expect(await approveNow(w)).toMatchObject({ ok: false, status: 409, error: SAMPLE_REQUOTED_AR });
    const plan = w.row().plan as PricedPlan;
    expect("price_pin" in plan).toBe(false);
    expect(plan.stages).toEqual(STORED.stages);
    expect(plan.compiled).toEqual(STORED.compiled);
    expect([plan.price.deliveredRows, plan.price.reservePoints, plan.price.maxChargePoints, plan.price.unitPricePoints]).toEqual([500, 275, 240, U]);
    expect([w.row().status, w.row().reserved_points, w.row().unit_price_points]).toEqual(["plan_ready", 275, U]);
    expect(w.money.calls).toEqual([]);
    expect(planEvents(w) - events).toBe(1);
    expect(w.trialCalls).toEqual(["trial_account"]);
  });
});

describe("PR-G HoCR P2-1/P2-2 the trial logs are written once per mission plan, not on every poll [skip_logged_once]", () => {
  const twoPromises = UNSUPPORTED.find(([n]) => n === "2 promises")![1];
  it("enforce skip: 3 views of one plan = 1 line; a changed plan = 1 more; another mission = 1 more; the payload is {tag, reason} [skip_logged_once]", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const w = world(twoPromises(), WALLET, "enforce", "msn_g6_skip_a");
    for (let i = 0; i < 3; i += 1) expect((await view(w)).affordability.mode).toBe("top_up");
    expect(logs(spy)).toEqual([{ tag: "trial.sample_skip", reason: "sample_shape_unsupported" }]);
    const edited = twoPromises() as any;
    edited.summary_ar = "خطة معدّلة";
    w.row().plan = edited;
    for (let i = 0; i < 2; i += 1) await view(w);
    expect(logs(spy)).toHaveLength(2);
    const other = world(twoPromises(), WALLET, "enforce", "msn_g6_skip_b");
    for (let i = 0; i < 2; i += 1) await view(other);
    expect(logs(spy)).toEqual(Array.from({ length: 3 }, () => ({ tag: "trial.sample_skip", reason: "sample_shape_unsupported" })));
  });

  it("shadow would_offer on the compiled plan: 3 views = 1 line, and the card is today's [skip_logged_once]", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const w = world(fresh(), WALLET, "shadow", "msn_g6_shadow");
    for (let i = 0; i < 3; i += 1) {
      const offer = (await view(w)).affordability.offer;
      // A4M M1 CHANGED: paying, shadow and standing-error accounts now get the plain count offer for a compiled one-root plan (affordableVersionOf → count 373 at wallet 226)
      expect(offer).toMatchObject({ kind: "count", count: 373 });
      // A4M M1 CHANGED: paying, shadow and standing-error accounts now get the plain count offer for a compiled one-root plan (affordableVersionOf → count 373 at wallet 226)
      expect(offer.sample).toBeUndefined();
    }
    expect(logs(spy)).toEqual([{ tag: "trial.sample_would_offer", count: 410, full_rows: 500 }]);
  });
});
