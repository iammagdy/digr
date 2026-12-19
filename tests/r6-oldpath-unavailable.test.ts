import { describe, expect, it } from "vitest";
import { isDeepStrictEqual } from "node:util";

/**
 * DT-20261212-r6-oldpath (D-0535, R6 flag 3 of D-0526): a part the index cannot serve is told on an older-path card as the new path tells it (#797),
 * and the money of the card stays that of the parts it serves. Synthetic stages and synthetic Arabic only; no provider, no word list.
 */
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { customerPlanView, fixedCountBasket, stagePriceInputs, unservedStepLineAr, validateAndPricePlan, withUnavailableParts, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { affordableVersionOf } from "../src/lib/agentMission/overLimit";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { planStageWeights, weightedSettlementCharge } from "../src/lib/agentMission/stageWeights";
import { chargeAtUnit } from "../src/lib/missionPricing";

const stage = (key: string, parent: string | null, rows: number, usd: number) => ({
  key, parent_key: parent, title_ar: key === "places" ? "الأماكن" : "التقييمات", endpoint_id: `synthetic.${key}`, planned_rows: rows, expected_rows: rows,
  measured_cost_per_row_usd: usd, deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [],
}) as any;
const priced = (stages: any[], extra: Record<string, unknown> = {}): PricedPlan => ({ summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(stagePriceInputs(stages)), ...extra }) as PricedPlan;
const onePlace = () => priced([stage("places", null, 100, 0.0195)]);
const PART_B = { what_ar: "أرقام هواتف المالكين", reason_ar: "لا يتوفر لدينا مصدر يعطيه الآن" };
const PART_A = { what_ar: "من كل مكان اتنين من المديرين", reason_ar: "سبب آخر" };

describe("Task 1: withUnavailableParts adds the told parts, never the money", () => {
  it("returns the same plan when there are no parts (case 2: byte-identical to main)", () => {
    const p = onePlace();
    const before = JSON.stringify(p);
    expect(withUnavailableParts(p, [])).toBe(p);
    expect(JSON.stringify(p)).toBe(before);
  });
  it("skips a compiled plan (the new path already carries its lines)", () => {
    const p = { ...onePlace(), compiled: { platform: "x" } } as unknown as PricedPlan;
    expect(withUnavailableParts(p, [PART_B])).toBe(p);
  });
  it("adds tagged lines after the plan's own lines, one per what_ar", () => {
    const p = { ...onePlace(), unserved_steps: [{ what_ar: PART_A.what_ar, reason_ar: "x" }] } as PricedPlan;
    const out = withUnavailableParts(p, [PART_A, PART_B, { ...PART_B, reason_ar: "تكرار" }]);
    expect(out.unserved_steps).toEqual([{ what_ar: PART_A.what_ar, reason_ar: "x" }, { ...PART_B, unavailable: true }]);
    expect(p.unserved_steps).toHaveLength(1); // the input is not changed
  });
  it("keeps stages, price and quantity exactly", () => {
    const p = { ...onePlace(), quantity: { requested: 100 } } as unknown as PricedPlan;
    const out = withUnavailableParts(p, [PART_B]);
    expect(out.stages).toStrictEqual(p.stages);
    expect(out.price).toStrictEqual(p.price);
    expect(out.quantity).toStrictEqual(p.quantity);
  });
  it("the card shows the «not added» line before approval and the result line after", () => {
    const view = customerPlanView(withUnavailableParts(onePlace(), [PART_B]));
    expect(view.unserved_ar).toEqual([unservedStepLineAr(PART_B)]);
    expect(view.unserved_result_ar?.[0]).toContain(PART_B.what_ar);
  });
});

describe("Task 2: the money of a card with told parts is the money of the parts it serves", () => {
  it("fixedCountBasket ignores tagged lines", () => {
    const p = onePlace();
    expect(fixedCountBasket(p)).not.toBeNull();
    expect(fixedCountBasket(withUnavailableParts(p, [PART_B]))).toStrictEqual(fixedCountBasket(p));
  });
  it("an untagged line (a per-parent step the plan leaves out) still turns the basket off, as on main", () => {
    expect(fixedCountBasket({ ...onePlace(), unserved_steps: [PART_A] } as PricedPlan)).toBeNull();
    expect(fixedCountBasket({ ...withUnavailableParts(onePlace(), [PART_B]), unserved_steps: [PART_A, { ...PART_B, unavailable: true as const }] } as PricedPlan)).toBeNull();
  });
  it("the smaller-count offer under a limit is the same with or without the told parts", () => {
    const p = onePlace();
    const limit = Math.floor(p.price.reservePoints / 2);
    const plain = affordableVersionOf(p, limit);
    const told = affordableVersionOf(withUnavailableParts(p, [PART_B]), limit);
    expect(plain).not.toBeNull();
    expect(told?.kind).toBe(plain?.kind);
    expect(told?.count).toBe(plain?.count);
    expect(told?.plan.price).toStrictEqual(plain?.plan.price);
    expect(told?.plan.stages).toStrictEqual(plain?.plan.stages);
  });
  it("a re-quote decision does not depend on the told parts", () => {
    const card = (extra: Record<string, unknown>) => ({ stages: [{ endpoint_id: "sixtyfour.people.email.reverse" }], price: { pricedUnder: 3 }, ...extra }) as never;
    expect(planNeedsRequote(card({ unserved_steps: [{ ...PART_B, unavailable: true }] }))).toBe(planNeedsRequote(card({})));
  });
  it("case 1 money: the settlement of any delivered count is the possible-only card's, and never above the hold", () => {
    const plain = onePlace();
    const told = withUnavailableParts(plain, [PART_B]);
    expect(isDeepStrictEqual(told.price, plain.price)).toBe(true);
    for (const d of [0, 1, 37, 100]) {
      expect(chargeAtUnit(d, told.price.unitPricePoints), `delivered ${d}`).toBe(chargeAtUnit(d, plain.price.unitPricePoints));
      expect(chargeAtUnit(d, told.price.unitPricePoints), `delivered ${d}`).toBeLessThanOrEqual(told.price.reservePoints);
    }
    expect(chargeAtUnit(0, told.price.unitPricePoints)).toBe(0);
    // a card with a child stage: the per-stage weights the settlement reads are the same
    const two = priced([stage("places", null, 100, 0.0195), stage("reviews", "places", 500, 0.0000195)]);
    const twoTold = withUnavailableParts(two, [PART_B]);
    expect(planStageWeights(twoTold)).not.toBeNull();
    expect(planStageWeights(twoTold)).toStrictEqual(planStageWeights(two));
    const settle = (p: PricedPlan) => weightedSettlementCharge({ unitPricePoints: p.price.unitPricePoints, weights: planStageWeights(p)!, billable: { places: 100, reviews: 250 }, reservedPoints: p.price.reservePoints });
    expect(settle(twoTold)).toBe(settle(two));
    expect(settle(twoTold)).toBeLessThanOrEqual(twoTold.price.reservePoints);
  });
});

/**
 * DT-20261219-r6-partial-rest PR-2 (B6): a confirmed part whose reason is empty or blank is told with the fixed Arabic reason («لا يتوفر لدينا مصدر يعطيه الآن»), never with an empty line; the money of the card does not move.
 */
const callsB6 = new Map([
  ["call_0001", { id: "call_0001", endpointId: "src.parents", ok: true, costUsd: 0.0005, rows: 20, params: { q: "x" } }],
]);
const lookupB6 = (requestText: string, extra: Partial<PlanLookup> = {}): PlanLookup => ({
  call: (id) => callsB6.get(id) ?? null,
  evidenceText: () => "co0.com https://co0.com p1 Ahmed Ali",
  endpointAllowed: () => true,
  requestText,
  ...extra,
});
const companiesB6 = () => ({
  key: "companies",
  title_ar: "شركات المقاولات في السعودية",
  endpoint_id: "src.parents",
  expected_rows: 3,
  parent_key: null,
  deliver: true,
  columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع" }],
  sample_rows: [{ id: "co0.com", name: "Company 0", website: "https://co0.com" }],
  measured_by: ["call_0001"],
});
const REQ_B6 = "أريد ٣ شركات مقاولات في السعودية ومعها أرباحها السنوية";
const FALLBACK_AR = "لا يتوفر لدينا مصدر يعطيه الآن";
const LINE_AR = (what: string) => `لم تُضَف إلى الخطة خطوة «${what}»: ${FALLBACK_AR}. يمكنك اعتماد باقي الخطة كما هي، أو تعديل طلبك قبل الاعتماد.`;

describe("DT-20261219-r6-partial-rest PR-2 (B6): an empty reason is told with the fixed words, never with nothing", () => {
  it("an empty reason → the fixed reason, and the card line is exactly the customer's line", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية.", stages: [companiesB6()] };
    const part = { what_ar: "أرباح الشركات السنوية", reason_ar: "" };
    const withPart = validateAndPricePlan(proposal, lookupB6(REQ_B6, { confirmedUnavailable: [part] }));
    const withoutPart = validateAndPricePlan(proposal, lookupB6(REQ_B6));
    if (!withPart.ok || !withoutPart.ok) throw new Error(JSON.stringify([withPart, withoutPart]));
    expect(withPart.plan.unserved_steps).toEqual([{ what_ar: part.what_ar, reason_ar: FALLBACK_AR, unavailable: true }]);
    expect(unservedStepLineAr(withPart.plan.unserved_steps![0])).toBe(LINE_AR(part.what_ar));
    expect(withPart.plan.price).toStrictEqual(withoutPart.plan.price);
    expect(withPart.plan.stages).toStrictEqual(withoutPart.plan.stages);
  });

  it("a blank reason (spaces only) → the same fixed reason", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية.", stages: [companiesB6()] };
    const part = { what_ar: "أرباح الشركات السنوية", reason_ar: "  " };
    const withPart = validateAndPricePlan(proposal, lookupB6(REQ_B6, { confirmedUnavailable: [part] }));
    const withoutPart = validateAndPricePlan(proposal, lookupB6(REQ_B6));
    if (!withPart.ok || !withoutPart.ok) throw new Error(JSON.stringify([withPart, withoutPart]));
    expect(withPart.plan.unserved_steps).toEqual([{ what_ar: part.what_ar, reason_ar: FALLBACK_AR, unavailable: true }]);
    expect(unservedStepLineAr(withPart.plan.unserved_steps![0])).toBe(LINE_AR(part.what_ar));
    expect(withPart.plan.price).toStrictEqual(withoutPart.plan.price);
  });

  it("a reason the model wrote is kept word for word (the fallback is only for an empty one)", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية.", stages: [companiesB6()] };
    const part = { what_ar: "أرباح الشركات السنوية", reason_ar: "الأرباح الداخلية غير منشورة علنًا" };
    const withPart = validateAndPricePlan(proposal, lookupB6(REQ_B6, { confirmedUnavailable: [part] }));
    if (!withPart.ok) throw new Error(JSON.stringify(withPart));
    expect(withPart.plan.unserved_steps).toEqual([{ ...part, unavailable: true }]);
  });
});
