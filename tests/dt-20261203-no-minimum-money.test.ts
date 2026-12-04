import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MISSION_PRICING_SETTINGS, FREE_SOURCE_UNIT_POINTS, MISSION_MIN_CHARGE_LIMITS, NO_MINIMUM_LINE_AR, chargeAtUnit, minimumLineAr, missionPricingSettingsProblemAr, normalizeMissionPricingSettings,
  priceByRule, reserveAtUnit, settlementChargeFor,
} from "../src/lib/missionPricing";
import { carriedRevision, priceMissionByCode, type StagePriceInput } from "../src/lib/agentMission/price";
import { stagePriceInputs, validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { sealFinalPrice } from "../src/lib/agentMission/finalPrice";
import { liveServiceUnitPoints } from "../src/lib/liveServicesCatalog";
import {
  ADDON_MIN_POINTS, FREE_DELIVERY_RELEASE_AR, LEGACY_ADDON_MIN_POINTS, addonChargePoints, addonQuotedUnitPoints, approveAddonOnce, checkAddon, readAddonPlan, reviewHoldPoints, settleAddon,
} from "../src/lib/agentMission/addonSettlement";
import { reviewCard } from "../src/lib/agentMission/stage4/addonQuote";
import { editQuote, reviewQuote } from "../src/lib/agentMission/stage4/quotes";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { TOPUP_MIN_POINTS } from "../src/lib/topupConfig";
import { ADDON_DONE_AR } from "../agent/src/stage4/addonText";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { NEW_SETTINGS, SETTINGS as LEGACY_SETTINGS, addonRowOf, checkAddonLedger, editPricing, fakeAddonWorld, reviewPricing, USER } from "./helpers/addonWorld";

/**
 * DT-20261203-no-minimum (Megz D-0404: «نحاسب العميل على اللي اتسلم بس، من غير حد أدنى»), S1 + S2, Tier A. PLAN-v2 §5 tables A, F, B, C, D4 and CTO-RULINGS-v3 (R-P0-2 legacy cap pin, R-P0-4 F4/F5).
 * Fakes only (the hardened money fake, no provider): `fetch` throws. The worker cases (B2 run part, B6-B9, B11) are in tests/stage4-e2e-edit.test.ts and tests/stage4-e2e-review.test.ts.
 */
const fetchSpy = vi.fn(() => { throw new Error("a real call was attempted"); });
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const OLD_200 = { markup: 10, minChargePoints: 200 };
const OLD_0 = { markup: 10, minChargePoints: 0 };
const F = FREE_SOURCE_UNIT_POINTS;
const WHO = "00000000-0000-0000-0000-0000000000aa";

/** A one-stage plan built the only way a plan is built (validateAndPricePlan over a recorded call): 20 rows at $0.001 per row. */
function onePostsPlan(rows = 20): PricedPlan {
  const calls = new Map([["call_0001", { id: "call_0001", endpointId: "x.x.search-posts-all", ok: true, costUsd: 0.01, rows: 10 }]]);
  const lookup: PlanLookup = { call: (id) => calls.get(id) ?? null, evidenceText: () => "9000 https://x.example/p/9000", endpointAllowed: () => true };
  const checked = validateAndPricePlan({
    summary_ar: "ستحصل على منشورات في ورقة واحدة.",
    stages: [{ key: "posts", title_ar: "المنشورات", endpoint_id: "x.x.search-posts-all", expected_rows: rows, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [{ id: "9000", text: "a", url: "https://x.example/p/9000" }], measured_by: ["call_0001"] }],
  }, lookup);
  if (!checked.ok) throw new Error(checked.issues.join("; "));
  return checked.plan;
}
/** The same plan as it was STORED before this change: priced by the code of that day (its settings, no provider-free marker). `free` makes its source cost the provider nothing. */
function storedBefore(settings: typeof OLD_200, free = false): PricedPlan {
  const plan = JSON.parse(JSON.stringify(onePostsPlan())) as PricedPlan;
  if (free) plan.stages = plan.stages.map((s) => ({ ...s, measured_cost_per_row_usd: 0 }));
  plan.price = priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps), { settings, freeSourceUnitPoints: null });
  return plan;
}
/** A NEW provider-free plan (the marker sealed now). */
function newFreePlan(): PricedPlan {
  const plan = JSON.parse(JSON.stringify(onePostsPlan())) as PricedPlan;
  plan.stages = plan.stages.map((s) => ({ ...s, measured_cost_per_row_usd: 0 }));
  plan.price = priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps));
  return plan;
}
const approve = (plan: PricedPlan) => approveMission(fakeMoneyClient().client, { id: "msn_nomin", user_id: WHO, plan });

describe("A. missions: no minimum on new plans; per-path hold rules kept; stored plans re-price unchanged", () => {
  it.each([
    // id, input, charge at full, hold
    ["A1 ordinary rule 20 rows @5.5", () => priceByRule({ volume: 20, costPerRowUsd: 0.001, listedUnitPoints: 5.5 }), 110, 127],
    ["A2 ordinary rule 1 row @5.5", () => priceByRule({ volume: 1, costPerRowUsd: 0.001, listedUnitPoints: 5.5 }), 6, 7],
    ["C2 large 100 rows @5.5", () => priceByRule({ volume: 100, costPerRowUsd: 0.001, listedUnitPoints: 5.5 }), 550, 633],
  ])("%s", (_id, price, charge, hold) => {
    const p = price();
    expect([p.chargeAtFullPoints, p.reservePoints, p.minApplied, p.settings.minChargePoints]).toEqual([charge, hold, false, 0]);
  });

  it("A1 settlement: 7 delivered of 20 @5.5 -> 39; nothing delivered -> 0", () => {
    const p = priceByRule({ volume: 20, costPerRowUsd: 0.001, listedUnitPoints: 5.5 });
    expect([settlementChargeFor(7, p), settlementChargeFor(0, p), settlementChargeFor(20, p)]).toEqual([39, 0, 110]);
  });

  it("A3 a full mission with the model estimate, min 0: 182 / 209, unit 9.075", () => {
    const p = priceMissionByCode([{ rows: 20, costPerRowUsd: 0.001, deliver: true }]);
    expect([p.maxChargePoints, p.reservePoints, p.unitPricePoints, p.minChargePoints, p.minApplied, p.providerFree]).toEqual([182, 209, 9.075, 0, false, undefined]);
  });

  it("A4 a listed single stage, 20 rows @5.5: hold = charge = 110 (the card's max is the approved hold)", async () => {
    const plan = onePostsPlan();
    plan.stages = plan.stages.map((s) => ({ ...s, listed_rate: { unitPoints: 5.5, nounAr: "منشور" } }));
    plan.price = priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps));
    expect([plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([110, 110]);
    const a = await approve(plan);
    expect(a).toMatchObject({ ok: true, reservePoints: 110, unitPricePoints: 5.5, deliveredRows: 20 });
  });

  it("A5 / D4 the settings: a stored 200 reads as 0; the validator refuses 200 and 500; the limits are {0, 0}", () => {
    expect(DEFAULT_MISSION_PRICING_SETTINGS).toEqual({ markup: 10, minChargePoints: 0 });
    expect(MISSION_MIN_CHARGE_LIMITS).toEqual({ min: 0, max: 0 });
    expect(normalizeMissionPricingSettings({ markup: 10, min_charge_points: 200 })).toEqual({ markup: 10, minChargePoints: 0 });
    for (const min of [200, 500]) expect(missionPricingSettingsProblemAr({ markup: 10, minChargePoints: min }), String(min)).not.toBeNull();
    expect(missionPricingSettingsProblemAr({ markup: 10, minChargePoints: 0 })).toBeNull();
  });

  it("D4 the admin page has no minimum input and the route writes no minimum audit line", () => {
    const page = readFileSync(path.join(process.cwd(), "src/app/admin/agent/page.tsx"), "utf8");
    const route = readFileSync(path.join(process.cwd(), "src/app/api/admin/agent/route.ts"), "utf8");
    expect([page.includes("agent-min-charge"), page.includes("setMinCharge"), page.includes("الحد الأدنى للمهمة"), route.includes("minChargePoints")]).toEqual([false, false, false, false]);
  });

  it("A7 a plan stored BEFORE the change with its 200 minimum re-prices 200 / 209 and still approves (no plan_changed)", async () => {
    const plan = storedBefore(OLD_200);
    expect([plan.price.maxChargePoints, plan.price.reservePoints, plan.price.minApplied]).toEqual([200, 209, true]);
    expect(repriceStoredPlan(plan)).toMatchObject({ maxChargePoints: 200, reservePoints: 209 });
    expect(await approve(plan)).toMatchObject({ ok: true, reservePoints: 209 });
  });

  it("D1 the card sentence of a new plan is the designer's T1, with no «الحد الأدنى»; a stored plan with a minimum keeps its sentence", () => {
    expect(minimumLineAr()).toBe(NO_MINIMUM_LINE_AR);
    expect(NO_MINIMUM_LINE_AR).toBe("بتدفع على اللي يتسلّم بس، من غير حد أدنى، ولو ما اتسلّمش حاجة ما بيتخصمش حاجة.");
    expect(minimumLineAr()).not.toContain("الحد الأدنى");
    expect(minimumLineAr(OLD_200)).toContain("الحد الأدنى للمهمة");
    expect(checkCustomerText(NO_MINIMUM_LINE_AR).issues).toEqual([]);
  });
});

describe("F. provider-free missions: the sealed FREE_SOURCE_UNIT_POINTS, carried through approval and re-pricing", () => {
  it("F1 20 rows whose source costs nothing: charge ceil(20F), hold ceil(20F x 1.15) (110 / 127 at 5.5), never the model fallback 72 / 83", () => {
    const p = priceMissionByCode([{ rows: 20, costPerRowUsd: 0, deliver: true }]);
    expect([p.maxChargePoints, p.reservePoints, p.unitPricePoints, p.providerFree, p.freeSourceUnitPoints]).toEqual([chargeAtUnit(20, F), reserveAtUnit(20, F), F, true, F]);
    expect([chargeAtUnit(20, 5.5), reserveAtUnit(20, 5.5)]).toEqual([110, 127]);
    expect([p.maxChargePoints, p.reservePoints]).not.toEqual([72, 83]);
    expect(p.modelCostUsd).toBeGreaterThan(0);
  });

  it("F2 the catalog shows the same unit as the price: liveServiceUnitPoints(0) === F === the card's unit", () => {
    expect(liveServiceUnitPoints(0)).toBe(F);
    expect(priceMissionByCode([{ rows: 1, costPerRowUsd: 0, deliver: true }]).ruleUnitPoints).toBe(liveServiceUnitPoints(0));
  });

  it("C1 every service with a cost keeps its catalog unit (the minimum never set the unit)", () => {
    for (const cost of [0.000001, 0.0001, 0.00144, 0.001, 0.0026335, 0.01, 0.05, 0.3]) expect(liveServiceUnitPoints(cost), String(cost)).toBe(priceByRule({ volume: 1, costPerRowUsd: cost, settings: OLD_200 }).unitPoints);
  });

  it.each([
    ["F3 stored before with min 200", OLD_200, 200, 200],
    ["F5 stored before with min 0 (the admin could set 0)", OLD_0, 72, 83],
  ])("%s: a provider-free card without the marker re-prices exactly as it did and approves unchanged", async (_id, settings, charge, hold) => {
    const plan = storedBefore(settings, true);
    expect(["freeSourceUnitPoints" in plan.price, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([false, charge, hold]);
    expect(repriceStoredPlan(plan)).toMatchObject({ maxChargePoints: charge, reservePoints: hold });
    expect(await approve(plan)).toMatchObject({ ok: true, reservePoints: hold });
    // the worker's final seal and a customer's edit re-price keep it too (no marker is invented)
    expect(sealFinalPrice(plan)).toEqual({ plan, drift: null });
    expect(carriedRevision(plan.price).freeSourceUnitPoints).toBeNull();
  });

  it("a NEW provider-free card carries its sealed unit through approval: 110 / 127 approves", async () => {
    const plan = newFreePlan();
    expect([plan.price.maxChargePoints, plan.price.reservePoints, plan.price.freeSourceUnitPoints]).toEqual([chargeAtUnit(20, F), reserveAtUnit(20, F), F]);
    expect(await approve(plan)).toMatchObject({ ok: true, reservePoints: reserveAtUnit(20, F), unitPricePoints: F });
    // the marker is the generation, not the minimum: a sealed plan re-prices with the unit it carries even if the constant moves
    const sealedAtOne = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    sealedAtOne.price = priceMissionByCode(stagePriceInputs(sealedAtOne.stages), { freeSourceUnitPoints: 1 });
    expect([sealedAtOne.price.maxChargePoints, sealedAtOne.price.reservePoints]).toEqual([20, 23]);
    expect(await approve(sealedAtOne)).toMatchObject({ ok: true, reservePoints: 23 });
  });

  it.each<[string, StagePriceInput[]]>([
    ["F4 a zero-cost parent with a PAID replies stage (code-only, positive cost)", [{ rows: 20, costPerRowUsd: 0, deliver: true }, { rows: 60, costPerRowUsd: 0.0003, deliver: true, codeOnly: true }]],
    ["a zero-cost stage with a paid execution route", [{ rows: 20, costPerRowUsd: 0, deliver: true, stageKey: "a", parentKey: null, executionFunding: [{ rowsPerPage: 20, callUsdMicro: 1000, mode: "one_shot" }] }]],
    ["an add-on (code-only stage only) that costs nothing", [{ rows: 3, costPerRowUsd: 0, deliver: true, codeOnly: true }]],
  ])("%s: the ordinary (paid) price, never F", (_id, stages) => {
    const now = priceMissionByCode(stages);
    const old = priceMissionByCode(stages, { freeSourceUnitPoints: null });
    expect(now.providerFree).toBeUndefined();
    expect([now.maxChargePoints, now.reservePoints, now.unitPricePoints]).toEqual([old.maxChargePoints, old.reservePoints, old.unitPricePoints]);
  });

  it("F4 on a stored plan: zero-cost posts + paid replies re-price at the paid rate", () => {
    const plan = JSON.parse(JSON.stringify(onePostsPlan())) as PricedPlan;
    const posts = { ...plan.stages[0], measured_cost_per_row_usd: 0 };
    const replies = { ...plan.stages[0], key: "replies", parent_key: "posts", replies_of: "posts", measured_cost_per_row_usd: 0.0003, planned_rows: 60, expected_rows: 60 } as PricedPlan["stages"][number];
    const inputs = stagePriceInputs([posts, replies]);
    expect(inputs.map((s) => s.codeOnly === true)).toEqual([false, true]);
    expect(priceMissionByCode(inputs).providerFree).toBeUndefined();
  });

  it("F6 the constant is a usable unit: at least 1 point, at most six decimals", () => {
    expect(F).toBeGreaterThanOrEqual(1);
    expect(Number.isSafeInteger(Math.round(F * 1_000_000))).toBe(true);
    expect(Math.abs(F * 1_000_000 - Math.round(F * 1_000_000))).toBeLessThan(1e-6);
  });
});

describe("B. add-ons: the stored floor is the generation; the edit charge is capped at the delivered units", () => {
  it("B1 / B3 / M5 a new review: 2,500 cells -> hold = charge = 25; 0 cells -> nothing_to_do; the displayed prices match", () => {
    expect([ADDON_MIN_POINTS, LEGACY_ADDON_MIN_POINTS]).toEqual([0, 100]);
    expect(reviewHoldPoints(2_500)).toBe(25);
    expect(reviewCard(2_500)).toMatchObject({ ok: true, holdPoints: 25, estimatePoints: 25 });
    expect(reviewCard(0)).toMatchObject({ ok: false, reason: "nothing_to_do" });
    expect([reviewQuote(2_500), editQuote(0.002), editQuote(0)]).toEqual([25, 11, 0]);
  });

  it("B2 a review STORED at 100 (2,500 cells): checkAddon ok, the approval holds 100, the settlement charges 100", async () => {
    const row = addonRowOf({ kind: "review", pricing: reviewPricing(2_500, LEGACY_SETTINGS) });
    expect(checkAddon(row.id, readAddonPlan(row.plan)!)).toEqual({ ok: true, holdPoints: 100, estimatePoints: 100 });
    const w = fakeAddonWorld();
    w.missions.set(row.id, row);
    const a = await approveAddonOnce(w.client, { id: row.id, actorId: USER });
    if (!a.ok) throw new Error(JSON.stringify(a));
    expect(a.holdPoints).toBe(100);
    const s = await settleAddon(w.client, { kind: "review", jobId: a.jobId, holdPoints: a.holdPoints, reportStored: true });
    expect(s.chargePoints).toBe(100);
    expect(checkAddonLedger(w, a.jobId, { reserved: 100, charged: 100 })).toEqual([]);
  });

  it("a stored floor that is neither 0 nor 100 is not a price this code made: plan_changed, nothing held", async () => {
    for (const floor of [50, 200]) {
      const settings = { markup: 10, minChargePoints: floor };
      const row = addonRowOf({ kind: "edit", pricing: { ...editPricing(40, 0.001, LEGACY_SETTINGS), settings } });
      expect(checkAddon(row.id, readAddonPlan(row.plan)!), String(floor)).toEqual({ ok: false, code: "plan_changed" });
    }
  });

  it.each([
    // id, settings, requested, cost per row, hold, quoted unit, real cost, filled, charge, the charge without the delivered cap
    ["B4 new: 40 attempted (40 paid lookups), 1 delivered", NEW_SETTINGS, 40, 0.001, 336, 7.2875, 0.04, 1, 8, 220],
    ["B5 new: full fill 40/40, real $0.002", NEW_SETTINGS, 40, 0.001, 336, 7.2875, 0.002, 40, 11, 11],
    ["R-P0-2 LEGACY (stored min 100): 40 requested, 1 filled, $0.04 -> 8, not 220", LEGACY_SETTINGS, 40, 0.001, 336, 7.2875, 0.04, 1, 8, 220],
    ["B10 legacy partial 10/40, real $0.001: min(336, max(6, 25), 73)", LEGACY_SETTINGS, 40, 0.001, 336, 7.2875, 0.001, 10, 25, 25],
    ["legacy full fill, no provider cost: the floor 100 (the quoted maximum reaches it)", LEGACY_SETTINGS, 40, 0.001, 336, 7.2875, 0, 40, 100, 100],
    ["new: values filled at no cost -> 0 (a free delivery)", NEW_SETTINGS, 3, 0, 0, 0, 0, 3, 0, 0],
  ])("%s", (_id, settings, requested, cost, hold, unit, real, filled, charge, uncapped) => {
    const pricing = editPricing(requested, cost, settings);
    if (hold > 0) expect([pricing.holdPoints, addonQuotedUnitPoints(pricing)]).toEqual([hold, unit]);
    const input = { realCostUsd: real, filled, requested, holdPoints: pricing.holdPoints, settings };
    expect(addonChargePoints({ ...input, quotedUnitPoints: addonQuotedUnitPoints(pricing) })).toBe(charge);
    expect(addonChargePoints(input)).toBe(uncapped);
    expect(addonChargePoints({ ...input, filled: 0, quotedUnitPoints: addonQuotedUnitPoints(pricing) })).toBe(0);
  });

  it.each([
    ["B4 new", NEW_SETTINGS],
    ["R-P0-2 legacy (already approved before the change)", LEGACY_SETTINGS],
  ])("%s edit through approval and settlement: hold 336, 1 of 40 filled, $0.04 spent -> charged 8; a settled-job retry charges the same and writes no second row", async (_id, settings) => {
    const row = addonRowOf({ kind: "edit", pricing: editPricing(40, 0.001, settings) });
    const w = fakeAddonWorld();
    w.missions.set(row.id, row);
    const a = await approveAddonOnce(w.client, { id: row.id, actorId: USER });
    if (!a.ok) throw new Error(JSON.stringify(a));
    expect(a.holdPoints).toBe(336);
    const input = { kind: "edit" as const, jobId: a.jobId, holdPoints: a.holdPoints, realCostUsd: 0.04, filled: 1, requested: 40, pricing: readAddonPlan(row.plan)!.pricing };
    const s = await settleAddon(w.client, input);
    expect([s.chargePoints, s.result.ok && s.result.kind === "settled" && s.result.chargedPoints, s.freeDelivered]).toEqual([8, 8, false]);
    const ledger = JSON.stringify(w.ledger);
    const again = await settleAddon(w.client, input);
    expect(again.chargePoints).toBe(8);
    expect(JSON.stringify(w.ledger)).toBe(ledger);
    expect(checkAddonLedger(w, a.jobId, { reserved: 336, charged: 8 })).toEqual([]);
  });

  it("a free delivery is released with FREE_DELIVERY_RELEASE_AR by our FIRST release only; the watchdog's earlier release keeps its reason and is never a free delivery", async () => {
    const make = async () => {
      const row = addonRowOf({ kind: "edit", pricing: editPricing(3, 0, NEW_SETTINGS) });
      const w = fakeAddonWorld();
      w.missions.set(row.id, row);
      const a = await approveAddonOnce(w.client, { id: row.id, actorId: USER });
      if (!a.ok) throw new Error(JSON.stringify(a));
      return { w, a, input: { kind: "edit" as const, jobId: a.jobId, holdPoints: a.holdPoints, realCostUsd: 0, filled: 3, requested: 3, pricing: readAddonPlan(row.plan)!.pricing } };
    };
    const ours = await make();
    const first = await settleAddon(ours.w.client, ours.input);
    expect([first.chargePoints, first.freeDelivered, first.result]).toEqual([0, true, { ok: true, kind: "released", chargedPoints: 0, releasedPoints: ours.a.holdPoints, firstRelease: true }]);
    expect(ours.w.jobs.get(ours.a.jobId)).toMatchObject({ status: "failed", error_message: FREE_DELIVERY_RELEASE_AR });
    expect(checkAddonLedger(ours.w, ours.a.jobId, { reserved: ours.a.holdPoints, charged: "none" })).toEqual([]);
    expect((await settleAddon(ours.w.client, ours.input)).freeDelivered).toBe(false);

    const raced = await make();
    const watchdog = "تم إلغاء الطلب تلقائياً لتأخر التنفيذ والنقاط المحجوزة: رجع لمحفظتك كاملًا.";
    await raced.w.client.rpc("release_job_atomic", { p_job_id: raced.a.jobId, p_error_message: watchdog, p_force: true });
    const ledger = JSON.stringify(raced.w.ledger);
    const late = await settleAddon(raced.w.client, raced.input);
    expect([late.freeDelivered, late.result.ok && late.result.kind === "released" && late.result.firstRelease]).toEqual([false, false]);
    expect(raced.w.jobs.get(raced.a.jobId)!.error_message).toBe(watchdog);
    expect(JSON.stringify(raced.w.ledger)).toBe(ledger);
  });

  it("the two new sentences pass the customer-text check", () => {
    for (const s of [FREE_DELIVERY_RELEASE_AR, ADDON_DONE_AR.versionFree(2)]) expect(checkCustomerText(s).issues, s).toEqual([]);
    expect(ADDON_DONE_AR.versionFree(2)).toBe("أُنشئت النسخة ٢ من ملفك دون خصم لأن التعديل لم يكلّف شيئًا، ورجع الحجز كاملًا لمحفظتك.");
  });
});

describe("C. counter-cases that must not change", () => {
  it("C4 / C5 the top-up minimum and the markup", () => {
    expect([TOPUP_MIN_POINTS, DEFAULT_MISSION_PRICING_SETTINGS.markup]).toEqual([1000, 10]);
  });
});
