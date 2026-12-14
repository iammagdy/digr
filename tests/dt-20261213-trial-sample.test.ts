import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261213-trial-points PR-C2 (PLAN §C1-§C2, SPLIT gaps 1, 2 and 4; test 8): the trial sample pin. A trial account in enforce whose wallet cannot hold a one-root card is offered the largest
 * count its wallet holds AT THE FULL CARD'S UNIT, pinned by the server (`price_pin {kind:'sample', F, P, u}`); every other account and every other shape sees today's card.
 * Synthetic stages only; no provider, no model. The names in [brackets] are the invariants the TS mutants (GATES: S3, S11, P1, P2) are matched on.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
// the production hold cap (25,000): the suite default is a 600-point test cap
vi.stubEnv("JOB_MAX_POINTS_CAP", "");

import { priceMissionByCode, chargeForDelivered, reservePointsFor } from "../src/lib/agentMission/price";
import { sampleShapeOf, stagePriceInputs, stripPin, type PricedPlan } from "../src/lib/agentMission/plan";
import { repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { affordableVersionOf, publicPlanOf, sampleVersionOf } from "../src/lib/agentMission/overLimit";
import { answerForCustomer, approveForCustomer, editPlanForCustomer, loadCustomerMission, previewPlanEditForCustomer, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { askEditForCustomer } from "../src/lib/agentMission/stage2/askEditAction";
import { CONTINUATION_CARD_AR, CONTINUATION_FIXED_AR, CONTINUE_NOTHING_LEFT_AR, CONTINUE_NOT_ELIGIBLE_AR, CONTINUE_NO_TOPUP_AR, CONTINUE_SIGN_IN_AR, CONTINUE_UNAVAILABLE_AR, SAMPLE_REQUOTED_AR } from "../src/lib/agentMission/sampleContinuation";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { readFileSync } from "node:fs";
import { USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

const MISSION = "msn_trial0001";
const stage = (key: string, parent: string | null, rows: number, usd: number, extra: Record<string, unknown> = {}) => ({
  key, parent_key: parent, title_ar: key === "places" ? "الأماكن" : key === "reviews" ? "التقييمات" : key === "comments" ? "التعليقات" : "الأخبار",
  endpoint_id: `synthetic.${key}`, planned_rows: rows, expected_rows: rows, measured_cost_per_row_usd: usd, deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [], ...extra,
}) as any;
const priced = (stages: any[], extra: Record<string, unknown> = {}, byItems = false): PricedPlan =>
  ({ summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(stagePriceInputs(stages), byItems ? { byItems: true } : {}), ...extra }) as PricedPlan;

/** one root, no child: the only shape a sample is offered on */
const singleRoot = () => priced([stage("places", null, 200, 0.0195)]);
const SHAPES: Array<[string, () => PricedPlan]> = [
  ["root + child", () => priced([stage("places", null, 100, 0.0195), stage("reviews", "places", 500, 0.0000195, { per_parent_rows: 5 })])],
  ["multi-item card", () => priced([stage("places", null, 100, 0.0195), stage("news", null, 100, 0.0195)], {}, true)],
  ["weighted stages", () => priced([stage("places", null, 100, 0.0195), stage("news", null, 100, 0.0195)])],
  ["stage units", () => priced([stage("places", null, 200, 0.0195, { estimated: true })])],
  ["per-post", () => priced([stage("places", null, 200, 0.0195)], { compiled: { by: "compiler", platform: "facebook", promises: {} } })],
  ["no count", () => priced([stage("places", null, 200, 0.0195, { promise_total: 200 })])],
];

type Standing = "paying" | "enforce" | "shadow" | "account_error" | "limits_error" | "throws" | "sync_throws";
function world(plan: PricedPlan, balance: number, initial: Standing) {
  let standing = initial;
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{ id: MISSION, user_id: USER_ID, created_by: USER_ID, status: "plan_ready", request_text: "طلب تجريبي", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints, updated_at: "2026-12-13T10:00:00.000Z", created_at: "2026-12-13T09:00:00.000Z" }]);
  const trialCalls: string[] = [];
  // sync_throws: the client throws before it returns a promise (the reader then rejects; only the approval's own catch sees it)
  const rpc = (name: string, args: any) => {
    if (standing === "sync_throws" && name === "trial_account") { trialCalls.push(name); throw new Error("client broken"); }
    return rpcAsync(name, args);
  };
  const rpcAsync = async (name: string, args: any) => {
    if (name === "trial_account" || name === "trial_limits") {
      trialCalls.push(name);
      if (standing === "throws") throw new Error("network down");
      if (name === "trial_account") return standing === "account_error" ? { data: null, error: { message: "timeout" } } : { data: standing !== "paying", error: null };
      return standing === "limits_error" ? { data: null, error: { message: "timeout" } } : { data: { mode: standing === "enforce" ? "enforce" : "shadow", maxOutputTokens: 8192 }, error: null };
    }
    return atomic.rpc(name, args);
  };
  const client: any = { from: (t: string) => { if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID }))); return db.from(t); }, rpc };
  return { db, money, client, trialCalls, setStanding: (next: Standing) => { standing = next; }, row: () => db.rows("missions").find((m: any) => m.id === MISSION) };
}
const view = async (w: ReturnType<typeof world>) => (await loadCustomerMission(w.client, { id: MISSION, userId: USER_ID }) as any).view;
const versionOf = (v: any): unknown => (v && typeof v === "object" ? ("approvalVersion" in v ? v.approvalVersion : Object.values(v).map(versionOf).find((x) => x !== undefined)) : undefined);
const logs = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((c: any[]) => { try { return JSON.parse(String(c[0])); } catch { return null; } }).filter((l: any) => l && String(l.tag).startsWith("trial."));
const selectOffer = async (w: ReturnType<typeof world>) => {
  const v = await view(w);
  const o = v.affordability.offer;
  return smallerVersionForCustomer(w.client, { id: MISSION, userId: USER_ID, approvalVersion: versionOf(v), offer: o && { kind: o.kind, count: o.count, reservePoints: o.reservePoints } });
};

afterEach(() => vi.restoreAllMocks());

describe("PR-C2 the trial sample pin (test 8)", () => {
  it("trial wallet 300, one-root card: offered the sample at the full unit, hold ≤ 300, P and the «up to» rest; pinned on select; 0 model calls, no new mission [unit_points]", async () => {
    const plan = singleRoot();
    const full = repriceStoredPlan(plan);
    expect(full.reservePoints).toBeGreaterThan(300);
    const w = world(plan, 300, "enforce");
    const v = await view(w);
    const offer = v.affordability.offer;
    expect(v.affordability.mode).toBe("offer");
    expect(offer.reservePoints).toBeLessThanOrEqual(300);
    expect(offer.sample).toEqual({ fullRows: 200, fullPricePoints: full.maxChargePoints, restUpToPoints: full.maxChargePoints - offer.maxChargePoints });
    // the largest count whose hold at the full unit fits 300
    expect(reservePointsFor(offer.count, full.unitPricePoints)).toBeLessThanOrEqual(300);
    expect(reservePointsFor(offer.count + 1, full.unitPricePoints)).toBeGreaterThan(300);
    expect(offer.maxChargePoints).toBe(chargeForDelivered(offer.count, full.unitPricePoints));

    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const stored = w.row().plan as PricedPlan;
    expect(stored.price_pin).toEqual({ kind: "sample", full_rows: 200, full_price_points: full.maxChargePoints, unit_points: full.unitPricePoints });
    expect(stored.stages[0].planned_rows).toBe(offer.count);
    expect(stored.price.unitPricePoints).toBe(full.unitPricePoints);
    expect(w.row().unit_price_points).toBe(full.unitPricePoints);
    expect(w.row().reserved_points).toBe(offer.reservePoints);
    // the pin decides the unit: the same card at its own count is priced at another unit
    expect(repriceStoredPlan(stripPin(stored)).unitPricePoints).not.toBe(full.unitPricePoints);
    // no model, no mission, no money call while offering and selecting (only the standing read)
    expect(w.db.rows("missions")).toHaveLength(1);
    expect(w.money.calls).toEqual([]);
    expect(new Set(w.trialCalls)).toEqual(new Set(["trial_account", "trial_limits"]));
  });

  it("stored = recomputed with the pin: the approval path (lifecycle approveMission) holds exactly the sample [unit_points]", async () => {
    const w = world(singleRoot(), 300, "enforce");
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const stored = w.row().plan as PricedPlan;
    const again = repriceStoredPlan(stored);
    expect({ unit: again.unitPricePoints, reserve: again.reservePoints, rows: again.deliveredRows, items: again.items ?? null, overCap: again.overCap })
      .toEqual({ unit: stored.price.unitPricePoints, reserve: stored.price.reservePoints, rows: stored.price.deliveredRows, items: stored.price.items ?? null, overCap: false });
    expect((await view(w)).affordability.mode).toBe("ready");
    const r: any = await approveForCustomer(w.client, { id: MISSION, userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: versionOf(await view(w)) });
    expect(r).toMatchObject({ ok: true, reservePoints: stored.price.reservePoints });
    const quote = w.money.calls.find((c) => c.name === "create_quote_atomic");
    expect(quote?.args.p_items[0].unitPricePoints).toBe(stored.price_pin && "unit_points" in stored.price_pin ? stored.price_pin.unit_points : NaN);
    expect(quote?.args.p_total_points).toBe(stored.price.reservePoints);
  });

  it("a pin that is not valid in full is never held; a valid continuation pin prices unit u with hold = charge = the remainder [unit_points]", () => {
    const full = repriceStoredPlan(singleRoot());
    const sample = sampleVersionOf(singleRoot(), 300);
    if (!sample.ok) throw new Error(sample.reason);
    const pinned = sample.version.plan;
    for (const bad of [{ ...pinned.price_pin, unit_points: 0 }, { ...pinned.price_pin, full_rows: sample.version.count }, { ...pinned.price_pin, full_price_points: 1.5 }, { kind: "other" }])
      expect(repriceStoredPlan({ ...pinned, price_pin: bad } as PricedPlan).overCap).toBe(true);
    const marker = { of: "msn_src", rows: 50, unit_points: full.unitPricePoints, full_price_points: full.maxChargePoints, prior_rows: 150, prior_charged: 600, remainder_points: full.maxChargePoints - 600, proof_sha: "a".repeat(64) };
    const cont = { ...priced([stage("places", null, 50, 0.0195)]), sampleContinuation: marker, price_pin: { kind: "continuation" as const, ...marker } };
    const p = repriceStoredPlan(cont);
    expect({ unit: p.unitPricePoints, max: p.maxChargePoints, reserve: p.reservePoints, overCap: p.overCap }).toEqual({ unit: full.unitPricePoints, max: marker.remainder_points, reserve: marker.remainder_points, overCap: false });
    expect(repriceStoredPlan({ ...cont, price_pin: { ...cont.price_pin, remainder_points: 1 } }).overCap).toBe(true);
    expect(repriceStoredPlan({ ...cont, sampleContinuation: undefined }).overCap).toBe(true);
    expect(repriceStoredPlan({ ...cont, stages: [stage("places", null, 49, 0.0195)] }).overCap).toBe(true);
  });

  it.each(SHAPES)("shape %s: no sample; top_up and ONE trial.sample_skip sample_shape_unsupported [shape_admitted]", async (_name, make) => {
    const plan = make();
    expect(sampleShapeOf(plan).ok).toBe(false);
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const w = world(plan, 300, "enforce");
    const v = await view(w);
    expect(v.affordability.mode).toBe("top_up");
    expect(v.affordability.offer).toBeUndefined();
    expect(logs(spy)).toEqual([{ tag: "trial.sample_skip", reason: "sample_shape_unsupported" }]);
  });

  it("the single root is the one shape admitted [shape_admitted]", () => {
    expect(sampleShapeOf(singleRoot()).ok).toBe(true);
    for (const [, make] of SHAPES) expect(sampleVersionOf(make(), 300)).toEqual({ ok: false, reason: "sample_shape_unsupported" });
  });

  it("a paying account: the view and the saved smaller card are today's affordableVersionOf, deep-equal, no pin [paying_offer_equal]", async () => {
    const plan = singleRoot();
    const today = affordableVersionOf(plan, 300);
    if (!today) throw new Error("no affordable version");
    const w = world(plan, 300, "paying");
    const v = await view(w);
    expect(v.affordability.offer).toEqual({ kind: today.kind, count: today.count, countAr: today.countAr, reservePoints: today.plan.price.reservePoints, maxChargePoints: today.plan.price.maxChargePoints });
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const { hold_cap_preview: _p, ...expected } = today.plan;
    expect(w.row().plan).toEqual(expected);
    expect("price_pin" in w.row().plan).toBe(false);
  });

  it("shadow: today's offer, and the sample that would have been offered is logged [paying_offer_equal]", async () => {
    const plan = singleRoot();
    const today = affordableVersionOf(plan, 300)!;
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const w = world(plan, 300, "shadow");
    const v = await view(w);
    expect(v.affordability.offer).toEqual({ kind: today.kind, count: today.count, countAr: today.countAr, reservePoints: today.plan.price.reservePoints, maxChargePoints: today.plan.price.maxChargePoints });
    const sample = sampleVersionOf(plan, 300);
    if (!sample.ok) throw new Error(sample.reason);
    expect(logs(spy)).toEqual([{ tag: "trial.sample_would_offer", count: sample.version.count, full_rows: 200 }]);
  });

  it.each(["account_error", "limits_error", "throws"] as const)("standing %s (blocked or no answer): today's offer, never a sample [paying_offer_equal]", async (standing) => {
    const plan = singleRoot();
    const today = affordableVersionOf(plan, 300)!;
    const w = world(plan, 300, standing);
    const v = await view(w);
    expect(v.affordability.offer).toEqual({ kind: today.kind, count: today.count, countAr: today.countAr, reservePoints: today.plan.price.reservePoints, maxChargePoints: today.plan.price.maxChargePoints });
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    expect("price_pin" in w.row().plan).toBe(false);
  });

  it("edit_plan on a pinned sample: the pin is stripped and the card is priced as today [pin_after_edit]", async () => {
    const w = world(singleRoot(), 300, "enforce");
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const pinned = w.row().plan as PricedPlan;
    expect(pinned.price_pin?.kind).toBe("sample");
    const preview: any = await previewPlanEditForCustomer(w.client, { id: MISSION, userId: USER_ID, edits: { count: 5 } });
    expect(preview.ok).toBe(true);
    expect(preview.preview.reservePoints).toBe(repriceStoredPlan(stripPin({ ...pinned, stages: [{ ...pinned.stages[0], planned_rows: 5, expected_rows: 5 }] })).reservePoints);
    const r: any = await editPlanForCustomer(w.client, { id: MISSION, userId: USER_ID, edits: { count: 5 } });
    expect(r).toMatchObject({ ok: true });
    const edited = w.row().plan as PricedPlan;
    expect("price_pin" in edited).toBe(false);
    expect(edited.stages[0].planned_rows).toBe(5);
    const again = repriceStoredPlan(edited);
    expect([again.unitPricePoints, again.reservePoints]).toEqual([edited.price.unitPricePoints, edited.price.reservePoints]);
  });

  it("the sample hold is reservePointsFor(N, u) on an ordinary card (HoCR C2 P2-3, H8): the offer, the stored row and the reprice agree [sample_hold]", async () => {
    const full = repriceStoredPlan(singleRoot());
    const w = world(singleRoot(), 300, "enforce");
    const offer = (await view(w)).affordability.offer;
    expect(offer.reservePoints).toBe(reservePointsFor(offer.count, full.unitPricePoints));
    expect(offer.reservePoints).toBeGreaterThan(offer.maxChargePoints);
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    expect(w.row().reserved_points).toBe(reservePointsFor(offer.count, full.unitPricePoints));
    expect(repriceStoredPlan(w.row().plan).reservePoints).toBe(reservePointsFor(offer.count, full.unitPricePoints));
  });

  it("a listed-rate sample (HoCR C2 P2-3, H9): offered at the listed unit, hold = charge = chargeForDelivered(N, u), no margin [sample_hold]", async () => {
    const listed = () => priced([stage("places", null, 200, 0.0195, { listed_rate: { unitPoints: 2, nounAr: "مكان" } })]);
    const full = repriceStoredPlan(listed());
    expect(full.listedRate).toBeDefined();
    expect(full.reservePoints).toBeGreaterThan(300);
    const w = world(listed(), 300, "enforce");
    const v = await view(w);
    expect(v.affordability.mode).toBe("offer");
    const offer = v.affordability.offer;
    expect(offer.sample).toBeDefined();
    expect(offer.count).toBe(150);
    expect([offer.reservePoints, offer.maxChargePoints]).toEqual([chargeForDelivered(150, full.unitPricePoints), chargeForDelivered(150, full.unitPricePoints)]);
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    expect(w.row().reserved_points).toBe(chargeForDelivered(150, full.unitPricePoints));
  });

  it("a preview on a pinned sample is the preview of the same card without its pin (HoCR C2 P2-4, H5) [preview_strip]", async () => {
    const w = world(singleRoot(), 300, "enforce");
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const pinned = w.row().plan as PricedPlan;
    const plain = world(stripPin(pinned), 300, "enforce");
    for (const edits of [{ count: 5 }, { count: 200 }]) {
      const got: any = await previewPlanEditForCustomer(w.client, { id: MISSION, userId: USER_ID, edits });
      const want: any = await previewPlanEditForCustomer(plain.client, { id: MISSION, userId: USER_ID, edits });
      expect(got.ok && want.ok).toBe(true);
      const { approvalVersion: _a, ...gotView } = got.preview;
      const { approvalVersion: _b, ...wantView } = want.preview;
      expect(gotView).toEqual(wantView);
    }
  });

  it("no sample when the full card does not fit the job cap (HoCR C2 P2-6, H12): today's offer, no trial read [full_fits_cap]", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "20000");
    try {
      const plan = singleRoot();
      const full = repriceStoredPlan(plan);
      expect(full.overCap).toBe(false);
      expect(full.reservePoints).toBeGreaterThan(20000);
      const today = affordableVersionOf(plan, 300)!;
      const w = world(plan, 300, "enforce");
      const v = await view(w);
      expect(v.affordability.offer).toEqual({ kind: today.kind, count: today.count, countAr: today.countAr, reservePoints: today.plan.price.reservePoints, maxChargePoints: today.plan.price.maxChargePoints });
      expect(w.trialCalls).toEqual([]);
    } finally {
      vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    }
  });

  // C4a (HoCR C2 P2-1, CTO D-0624): sample terms only for an account that is STILL a trial in enforce at approval
  const approveNow = async (w: ReturnType<typeof world>) => approveForCustomer(w.client, { id: MISSION, userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: versionOf(await view(w)) }) as any;
  const pinnedSample = async (standingAtApproval: Standing) => {
    const w = world(singleRoot(), 300, "enforce");
    expect(await selectOffer(w)).toMatchObject({ ok: true });
    const pinned = structuredClone(w.row().plan) as PricedPlan;
    expect(pinned.price_pin?.kind).toBe("sample");
    w.setStanding(standingAtApproval);
    w.trialCalls.length = 0;
    return { w, pinned };
  };
  // C5: the final copy (PR-C/C5/COPY-C4.md): line 9 after a requote, line 8 on a continuation
  const requoted = "حدّثنا الخطة بسعرها الكامل، ولم يُحجز أو يُخصم شيء من رصيدك. راجع الخطة المحدّثة قبل الموافقة.";
  const fixed = "خطة الاستكمال مرتبطة بالعيّنة السابقة ولا يمكن تعديلها، ولم يُخصم شيء من رصيدك. يمكنك اعتمادها كما هي أو بدء طلب جديد.";

  it("topped up before approval: 409, the card is today's full card (no pin, F rows, today's unit), one plan event, 0 money calls [paying_not_sample]", async () => {
    const { w } = await pinnedSample("paying");
    const full = repriceStoredPlan(singleRoot());
    expect(await approveNow(w)).toMatchObject({ ok: false, status: 409, error: requoted });
    const plan = w.row().plan as PricedPlan;
    expect("price_pin" in plan).toBe(false);
    expect(plan.stages[0].planned_rows).toBe(200);
    expect([plan.price.unitPricePoints, plan.price.reservePoints, plan.price.maxChargePoints]).toEqual([full.unitPricePoints, full.reservePoints, full.maxChargePoints]);
    expect([w.row().status, w.row().unit_price_points, w.row().reserved_points]).toEqual(["plan_ready", full.unitPricePoints, full.reservePoints]);
    expect(w.money.calls).toEqual([]);
    expect(w.trialCalls).toEqual(["trial_account"]);
    expect((w.db.rows("mission_events") ?? []).filter((e: any) => e.kind === "plan")).toHaveLength(2);
    // the next view is a paying customer's: today's smaller card, no sample
    const today = affordableVersionOf(plan, 300)!;
    expect((await view(w)).affordability.offer).toEqual({ kind: today.kind, count: today.count, countAr: today.countAr, reservePoints: today.plan.price.reservePoints, maxChargePoints: today.plan.price.maxChargePoints });
  });

  it.each(["shadow", "account_error", "limits_error", "throws", "sync_throws"] as const)("standing %s at approval (not an enforce trial, or unknown): re-quoted, never sample terms [paying_not_sample]", async (standing) => {
    const { w } = await pinnedSample(standing);
    expect(await approveNow(w)).toMatchObject({ ok: false, status: 409, error: requoted });
    expect("price_pin" in w.row().plan).toBe(false);
    expect(w.row().plan.stages[0].planned_rows).toBe(200);
    expect(w.money.calls).toEqual([]);
  });

  it("the full count cannot be restored (no valid pin, or the edit path refuses): the card keeps its N rows without the pin, today's unit for N [paying_not_sample]", async () => {
    const { w, pinned } = await pinnedSample("paying");
    w.row().plan = { ...pinned, price_pin: { ...pinned.price_pin, full_rows: 1_000_000 } };
    expect(await approveNow(w)).toMatchObject({ ok: false, status: 409, error: requoted });
    const plan = w.row().plan as PricedPlan;
    const today = repriceStoredPlan(stripPin(pinned));
    expect("price_pin" in plan).toBe(false);
    expect(plan.stages[0].planned_rows).toBe(pinned.stages[0].planned_rows);
    expect([plan.price.unitPricePoints, plan.price.reservePoints]).toEqual([today.unitPricePoints, today.reservePoints]);
    expect(plan.price.unitPricePoints).not.toBe(pinned.price.unitPricePoints);
    expect(w.money.calls).toEqual([]);
  });

  it("still a trial in enforce: the sample is approved exactly as in C2 (the pinned plan untouched, hold = the sample's), one standing read [sample_still_trial]", async () => {
    const { w, pinned } = await pinnedSample("enforce");
    const r = await approveNow(w);
    expect(r).toMatchObject({ ok: true, reservePoints: pinned.price.reservePoints });
    expect(w.row().plan).toEqual(pinned);
    const quote = w.money.calls.find((c) => c.name === "create_quote_atomic");
    expect([quote?.args.p_items[0].unitPricePoints, quote?.args.p_total_points]).toEqual([pinned.price.unitPricePoints, pinned.price.reservePoints]);
    expect(w.trialCalls).toEqual(["trial_account", "trial_limits"]);
  });

  it("a card with no pin: the approval reads no standing at all (byte-identical to base) [paying_no_pin]", async () => {
    for (const standing of ["paying", "enforce"] as const) {
      const w = world(singleRoot(), 100_000, standing);
      expect((await view(w)).affordability.mode).toBe("ready");
      w.trialCalls.length = 0;
      expect(await approveNow(w)).toMatchObject({ ok: true, reservePoints: repriceStoredPlan(singleRoot()).reservePoints });
      expect(w.trialCalls).toEqual([]);
    }
  });

  it("ask_edit and answer on a continuation: 409 with the «fixed» text (C5 line 8) before any write; no row change, no event, no re-queue [continuation_refused]", async () => {
    const full = repriceStoredPlan(singleRoot());
    const marker = { of: "msn_src", rows: 50, unit_points: full.unitPricePoints, full_price_points: full.maxChargePoints, prior_rows: 150, prior_charged: 600, remainder_points: full.maxChargePoints - 600, proof_sha: "c".repeat(64) };
    const cont = { ...priced([stage("places", null, 50, 0.0195)]), sampleContinuation: marker, price_pin: { kind: "continuation" as const, ...marker } } as PricedPlan;
    cont.price = repriceStoredPlan(cont);
    for (const status of ["plan_ready", "needs_input"]) {
      const w = world(cont, 10, "enforce");
      w.row().status = status;
      const storage = vi.fn(() => { throw new Error("storage must not be touched"); });
      w.client.storage = { from: storage };
      const before = JSON.stringify(w.db.rows("missions"));
      expect(await askEditForCustomer(w.client, { id: MISSION, userId: USER_ID, edit: { field: "count", value: 10 } })).toMatchObject({ ok: false, status: 409, error: fixed });
      expect(await answerForCustomer(w.client, { id: MISSION, userId: USER_ID, text: "نعم" })).toMatchObject({ ok: false, status: 409, error: fixed });
      expect(JSON.stringify(w.db.rows("missions"))).toBe(before);
      expect(w.db.rows("mission_events") ?? []).toEqual([]);
      expect(storage).not.toHaveBeenCalled();
      expect(w.money.calls).toEqual([]);
    }
  });

  it("edit, preview and smaller on a continuation: 409 with the «fixed» text (C5 line 8) before any write [continuation_refused]", async () => {
    const full = repriceStoredPlan(singleRoot());
    const marker = { of: "msn_src", rows: 50, unit_points: full.unitPricePoints, full_price_points: full.maxChargePoints, prior_rows: 150, prior_charged: 600, remainder_points: full.maxChargePoints - 600, proof_sha: "b".repeat(64) };
    const base = priced([stage("places", null, 50, 0.0195)]);
    const cont = { ...base, sampleContinuation: marker, price_pin: { kind: "continuation" as const, ...marker } } as PricedPlan;
    cont.price = repriceStoredPlan(cont);
    const w = world(cont, 10, "enforce");
    const before = JSON.stringify(w.db.rows("missions"));
    expect(await editPlanForCustomer(w.client, { id: MISSION, userId: USER_ID, edits: { count: 10 } })).toMatchObject({ ok: false, status: 409, error: fixed });
    expect(await previewPlanEditForCustomer(w.client, { id: MISSION, userId: USER_ID, edits: { count: 10 } })).toMatchObject({ ok: false, status: 409, error: fixed });
    const v = await view(w);
    expect(v.affordability.offer).toBeUndefined();
    expect(await smallerVersionForCustomer(w.client, { id: MISSION, userId: USER_ID, approvalVersion: versionOf(v), offer: { kind: "count", count: 1, reservePoints: 1 } })).toMatchObject({ ok: false, status: 409, error: fixed });
    expect(JSON.stringify(w.db.rows("missions"))).toBe(before);
    expect(w.db.rows("mission_events") ?? []).toEqual([]);
    expect(w.money.calls).toEqual([]);
  });
});

describe("C5 the final customer copy (PR-C/C5/COPY-C4.md: the Designer's lines 1, 3-8 and the CTO's line 9, verbatim; line 2 is the worker's, in C5b)", () => {
  const LINES: Array<[string, string, string]> = [
    ["1 CONTINUATION_CARD_AR", CONTINUATION_CARD_AR, "نُجهّز لك الآن باقي النتائج بعد العيّنة، وسيظهر لك السعر كاملًا قبل أي خصم من رصيدك."],
    ["3 CONTINUE_UNAVAILABLE_AR", CONTINUE_UNAVAILABLE_AR, "تعذّر استكمال باقي النتائج حاليًا، ولم يُخصم شيء من رصيدك. يُرجى المحاولة مرة أخرى بعد قليل."],
    ["4 CONTINUE_NO_TOPUP_AR", CONTINUE_NO_TOPUP_AR, "اشحن رصيدك أولًا لاستكمال باقي النتائج، ولم يُخصم شيء منك حتى الآن."],
    ["5 CONTINUE_NOTHING_LEFT_AR", CONTINUE_NOTHING_LEFT_AR, "شملت العيّنة جميع النتائج المتاحة بالفعل، ولا يوجد باقٍ لاستكماله. لم يُخصم منك شيء إضافي."],
    ["6 CONTINUE_NOT_ELIGIBLE_AR", CONTINUE_NOT_ELIGIBLE_AR, "هذه المهمة غير متاحة للاستكمال الآن، ولم يُخصم منك شيء إضافي. يمكنك بدء طلب جديد عند الحاجة."],
    ["7 CONTINUE_SIGN_IN_AR", CONTINUE_SIGN_IN_AR, "سجّل الدخول أولًا لاستكمال باقي النتائج، ولم يُخصم شيء من رصيدك."],
    ["8 CONTINUATION_FIXED_AR", CONTINUATION_FIXED_AR, "خطة الاستكمال مرتبطة بالعيّنة السابقة ولا يمكن تعديلها، ولم يُخصم شيء من رصيدك. يمكنك اعتمادها كما هي أو بدء طلب جديد."],
    ["9 SAMPLE_REQUOTED_AR", SAMPLE_REQUOTED_AR, "حدّثنا الخطة بسعرها الكامل، ولم يُحجز أو يُخصم شيء من رصيدك. راجع الخطة المحدّثة قبل الموافقة."],
  ];
  it.each(LINES)("line %s is the approved text and passes checkCustomerText [final_copy]", (_name, actual, expected) => {
    expect(actual).toBe(expected);
    expect(checkCustomerText(actual).issues).toEqual([]);
  });
  it("the route answers a guest with line 7, and no draft text is left in the changed files [final_copy]", () => {
    const route = readFileSync("src/app/api/missions/[id]/route.ts", "utf8");
    expect(route).toContain("error: CONTINUE_SIGN_IN_AR }");
    const DRAFTS = ["سجّل الدخول علشان تكمّل", "مقدرناش نكمّل دلوقتي", "اشحن رصيدك الأول علشان", "العيّنة جابت كل", "المهمة دي مينفعش", "بنجهّز لك باقي الخطة"];
    for (const f of ["src/app/api/missions/[id]/route.ts", "src/lib/agentMission/sampleContinuation.ts", "src/lib/agentMission/customerActions.ts", "src/lib/agentMission/stage2/askEditAction.ts"]) {
      const src = readFileSync(f, "utf8");
      for (const d of DRAFTS) expect(src, `${f}: ${d}`).not.toContain(d);
    }
  });
  it("ordinary missions keep today's «changed» sentence: only the 4 continuation refusals and the requote changed [ordinary_copy_kept]", () => {
    const src = readFileSync("src/lib/agentMission/customerActions.ts", "utf8");
    expect(src).toContain('plan_changed: "تغيّر سعر الخطة في النظام، ولم يُخصم شيء من رصيدك. أعد إرسال الطلب ليُحسب لك بالسعر المحدّث.",');
    expect(src.split("bad(409, CONTINUATION_FIXED_AR)").length - 1).toBe(4);
    expect(src.split("bad(409, SAMPLE_REQUOTED_AR)").length - 1).toBe(1);
    expect(src.split("bad(409, APPROVE_MESSAGES.plan_changed)").length - 1).toBe(3);
  });
});
