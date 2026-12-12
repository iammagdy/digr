import { describe, expect, it } from "vitest";
import { customerPlanView, validateAndPricePlan, withUnavailableParts, type PlanLookup } from "../src/lib/agentMission/plan";

/**
 * DT-20261212-r6-followup (F-B1, Case B): an independent confirmedUnavailable part (e.g. internal profits) that matches no missing per-parent ask is carried into unserved_steps (tagged unavailable, no stage, no price), so customerPlanView renders «لم تُضَف إلى الخطة …».
 */
const calls = new Map([
  ["call_0001", { id: "call_0001", endpointId: "src.parents", ok: true, costUsd: 0.0005, rows: 20, params: { q: "x" } }],
  ["call_0002", { id: "call_0002", endpointId: "src.people", ok: true, costUsd: 0.002, rows: 10, params: { q: "x" } }],
]);

const REQ_COMPANIES_PROFITS = "أريد ٣ شركات مقاولات في السعودية ومعها بيانات أرباحها السنوية الداخلية";
const REQ_COMPANIES_ALONE = "أريد ٣ شركات مقاولات في السعودية";
const REQ_PEOPLE_PROFITS = "أريد ٣ شركات مقاولات في السعودية، ومن كل شركة مديرين، ومعها بيانات أرباحها السنوية الداخلية";
const REQ_PEOPLE_ALONE = "أريد ٣ شركات مقاولات في السعودية، ومن كل شركة مديرين";
const PROFITS = { what_ar: "بيانات الأرباح السنوية الداخلية للشركات", reason_ar: "الأرباح الداخلية الفعلية غير منشورة علنًا" };

const lookupFor = (requestText: string, extra: Partial<PlanLookup> = {}): PlanLookup => ({
  call: (id) => calls.get(id) ?? null,
  evidenceText: () => "orascom.com https://orascom.com p1 Ahmed Ali",
  endpointAllowed: () => true,
  requestText,
  ...extra,
});

const companies = () => ({
  key: "companies",
  title_ar: "شركات المقاولات في السعودية",
  endpoint_id: "src.parents",
  expected_rows: 3,
  parent_key: null,
  deliver: true,
  columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع" }],
  sample_rows: [{ id: "orascom.com", name: "Orascom Construction", website: "https://orascom.com" }],
  measured_by: ["call_0001"],
});

const people = () => ({
  key: "people",
  title_ar: "مديرين في كل شركة",
  endpoint_id: "src.people",
  expected_rows: 6,
  per_parent_rows: 2,
  parent_key: "companies",
  deliver: true,
  columns: [{ key: "full_name", title_ar: "الاسم" }, { key: "job_title", title_ar: "المسمى الوظيفي" }],
  sample_rows: [{ id: "p1", full_name: "Ahmed Ali", job_title: "Director" }],
  measured_by: ["call_0002"],
});

describe("DT-20261212-r6-followup — independent unavailable part on old-path card", () => {
  it("Must-pass (1): companies + profits shows «لم تُضَف إلى الخطة» with exact same stages and price (72 / 83)", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية؛ الأرباح الداخلية غير متاحة في مصادرنا.", stages: [companies()] };
    const withPart = validateAndPricePlan(proposal, lookupFor(REQ_COMPANIES_PROFITS, { confirmedUnavailable: [PROFITS] }));
    const withoutPart = validateAndPricePlan(proposal, lookupFor(REQ_COMPANIES_PROFITS));
    const alone = validateAndPricePlan(proposal, lookupFor(REQ_COMPANIES_ALONE));
    if (!withPart.ok || !withoutPart.ok || !alone.ok) throw new Error(JSON.stringify([withPart, withoutPart, alone]));
    expect(withPart.plan.unserved_steps).toEqual([{ ...PROFITS, unavailable: true }]);
    expect(withPart.plan.stages).toStrictEqual(withoutPart.plan.stages);
    expect(withPart.plan.price).toStrictEqual(alone.plan.price);
    expect(withPart.plan.price.maxChargePoints).toBe(72);
    expect(withPart.plan.price.reservePoints).toBe(83);
    const view = customerPlanView(withPart.plan);
    expect(view.unserved_ar?.some((l) => l.includes("لم تُضَف إلى الخطة") && l.includes(PROFITS.what_ar))).toBe(true);
    expect(withUnavailableParts(withPart.plan, [PROFITS])).toBe(withPart.plan);
  });

  it("Must-pass (2): people + profits after count answer shows «لم تُضَف إلى الخطة …» and max <= hold", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية مع مديريها.", stages: [companies(), people()] };
    const withPart = validateAndPricePlan(proposal, lookupFor(REQ_PEOPLE_PROFITS, { confirmedUnavailable: [PROFITS] }));
    const withoutPart = validateAndPricePlan(proposal, lookupFor(REQ_PEOPLE_PROFITS));
    const alone = validateAndPricePlan(proposal, lookupFor(REQ_PEOPLE_ALONE));
    if (!withPart.ok || !withoutPart.ok || !alone.ok) throw new Error(JSON.stringify([withPart, withoutPart, alone]));
    expect(withPart.plan.unserved_steps).toEqual([{ ...PROFITS, unavailable: true }]);
    expect(withPart.plan.stages).toStrictEqual(withoutPart.plan.stages);
    expect(withPart.plan.price).toStrictEqual(alone.plan.price);
    expect(withPart.plan.price.maxChargePoints).toBeLessThanOrEqual(withPart.plan.price.reservePoints);
    const view = customerPlanView(withPart.plan);
    expect(view.unserved_ar?.some((l) => l.includes("لم تُضَف إلى الخطة"))).toBe(true);
  });

  it("Counter: generic label «جزء من طلبك» waives nothing and adds no card line or price change", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية.", stages: [companies()] };
    const withGeneric = validateAndPricePlan(proposal, lookupFor(REQ_COMPANIES_ALONE, { confirmedUnavailable: [{ what_ar: "جزء من طلبك", reason_ar: "سبب عام" }] }));
    const alone = validateAndPricePlan(proposal, lookupFor(REQ_COMPANIES_ALONE));
    if (!withGeneric.ok || !alone.ok) throw new Error(JSON.stringify([withGeneric, alone]));
    expect(withGeneric.plan.unserved_steps).toBeUndefined();
    expect(withGeneric.plan.price).toStrictEqual(alone.plan.price);
    expect(customerPlanView(withGeneric.plan).unserved_ar).toBeUndefined();
  });

  it("Counter: no confirmedUnavailable leaves plan unchanged", () => {
    const proposal = { summary_ar: "شركات مقاولات سعودية.", stages: [companies()] };
    const res = validateAndPricePlan(proposal, lookupFor(REQ_COMPANIES_ALONE));
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(res.plan.unserved_steps).toBeUndefined();
  });
});
