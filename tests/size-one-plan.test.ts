import { describe, expect, it } from "vitest";
import { validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";

/**
 * DT-20261205-size-one-pr (D-0468 1, 4): the plan check prices the ONE company list root and its people stage from the worker's proof, and refuses a company root with no proof.
 * Offline: fake endpoints, fake recorded calls, synthetic words.
 */
const COMPANIES = "fake.companies.ep";
const PEOPLE = "fake.people.ep";
const NEWS = "fake.news.ep";
const capability: Record<string, string> = { [COMPANIES]: "companies.search", [PEOPLE]: "people.search", [NEWS]: "news.search" };

function lookupOf(over: Partial<PlanLookup> & { requestText?: string } = {}): PlanLookup {
  const row = { id: "co_1", name: "Example Soft", industry: "Software", city: "Cairo", country: "EG", website: "example.test", phone: "+20223456700", address: "1 Example St", full_name: "A B", job_title: "CTO", headline: "news" };
  return {
    requestText: "عايز ٥ شركات برمجيات و٨ مديرين من كل شركة",
    call: (id) => ({ id, endpointId: id === "call_0002" ? PEOPLE : id === "call_0003" ? NEWS : COMPANIES, ok: true, costUsd: 0.002, rows: 1, params: {} }),
    evidenceText: () => JSON.stringify([row]),
    endpointCapability: (ep) => capability[ep] ?? null,
    endpointAllowed: () => true,
    isCompanyListEndpoint: (ep) => ep === COMPANIES,
    countGateActive: true,
    ...over,
  };
}
const companiesStage = (rows: number) => ({ key: "companies", title_ar: "شركات برمجيات", endpoint_id: COMPANIES, expected_rows: rows, parent_key: null, deliver: true,
  columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "industry", title_ar: "النشاط والتخصص" }, { key: "city", title_ar: "المدينة" }, { key: "country", title_ar: "الدولة" }, { key: "website", title_ar: "الموقع الإلكتروني" }, { key: "phone", title_ar: "هاتف المقر الرئيسي" }, { key: "address", title_ar: "العنوان" }], measured_by: ["call_0001"], yield_from: "out_0001" });
const peopleStage = (per: number, rows: number) => ({ key: "people", title_ar: "مديري كل شركة", endpoint_id: PEOPLE, expected_rows: rows, parent_key: "companies", per_parent_rows: per, deliver: true,
  columns: [{ key: "full_name", title_ar: "الاسم الكامل" }, { key: "job_title", title_ar: "المسمى الوظيفي" }], measured_by: ["call_0002"], yield_from: "out_0002" });
const newsStage = (rows: number) => ({ key: "news", title_ar: "أخبار البرمجيات", endpoint_id: NEWS, expected_rows: rows, parent_key: null, deliver: true,
  columns: [{ key: "headline", title_ar: "العنوان" }], measured_by: ["call_0003"], yield_from: "out_0003" });
const plan = (stages: unknown[]) => ({ summary_ar: "ستحصل على شركات برمجيات.", stages });

describe("the proof prices the company root and its people (A15 old path)", () => {
  it("proof 10×3 over a stale proposal 5 companies × 8 (80 people) and words that say 5 and 8 → 10 companies, 3 each, 30 people", () => {
    const r = validateAndPricePlan(plan([companiesStage(5), peopleStage(8, 40)]), lookupOf({ companyCount: 10, confirmedPerCompany: 3 }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    const [c, p] = r.plan.stages;
    expect(c.planned_rows).toBe(10);
    expect(p.per_parent_rows).toBe(3);
    expect(p.planned_rows).toBe(30);
  });
  it("M33: words with no per-company number and a proposal of 12 people → the confirmed 3 per company prices the people (10×3 = 30, not the proposal's rows)", () => {
    const r = validateAndPricePlan(plan([companiesStage(5), peopleStage(2, 12)]), lookupOf({ requestText: "عايز شركات برمجيات ومديريها", companyCount: 10, confirmedPerCompany: 3 }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    const [c, p] = r.plan.stages;
    expect([c.planned_rows, p.per_parent_rows, p.planned_rows]).toEqual([10, 3, 30]);
  });
  it("D-0468 r4b: the model's own proposal (companyShortAllowed) of 4 of the proven 10 with a source-shortage reason → 4 companies, the proven 3 each (12 people), the reason kept on the card", () => {
    const short = { ...companiesStage(4), target_reason_ar: "الشركات المطابقة قليلة في المصدر" };
    const r = validateAndPricePlan(plan([short, peopleStage(8, 32)]), lookupOf({ companyCount: 10, confirmedPerCompany: 3, companyShortAllowed: true }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    const [c, p] = r.plan.stages;
    expect([c.planned_rows, p.per_parent_rows, p.planned_rows]).toEqual([4, 3, 12]);
    expect(r.plan.quantity).toMatchObject({ requested: 10, target: 4, stage_key: "companies", reason_ar: "الشركات المطابقة قليلة في المصدر" });
  });
  describe("D-0468 fix 1 (P0-3): the model's own proposal below the proof with no reason → the count question, never scaled up", () => {
    const lookupShort = () => lookupOf({ companyCount: 10, confirmedPerCompany: 3, companyShortAllowed: true });
    it.each([
      ["omitted", {}],
      ["null", { target_reason_ar: null }],
      ["empty", { target_reason_ar: "" }],
      ["blank", { target_reason_ar: "   " }],
    ])("4×3 with the reason %s → countUnconfirmed (no priced plan, no over-cap plan)", (_name, reason) => {
      const r = validateAndPricePlan(plan([{ ...companiesStage(4), ...reason }, peopleStage(3, 12)]), lookupShort());
      expect(r).toMatchObject({ ok: false, countUnconfirmed: true, countShortUnreasoned: true });
      expect("plan" in r).toBe(false);
      expect("overCapPlan" in r && r.overCapPlan !== undefined).toBe(false);
    });
    it("counter: a proposal EQUAL to the proof with no reason plans as today (10 + 30)", () => {
      const r = validateAndPricePlan(plan([companiesStage(10), peopleStage(3, 30)]), lookupShort());
      if (!r.ok) throw new Error(r.issues.join("; "));
      expect(r.plan.stages.map((s) => s.planned_rows)).toEqual([10, 30]);
    });
    it("counter: 4×3 WITH a reason → 4 + 12 and the reason on the plan", () => {
      const r = validateAndPricePlan(plan([{ ...companiesStage(4), target_reason_ar: "الشركات المطابقة قليلة في المصدر" }, peopleStage(3, 12)]), lookupShort());
      if (!r.ok) throw new Error(r.issues.join("; "));
      expect(r.plan.stages.map((s) => s.planned_rows)).toEqual([4, 12]);
      expect(r.plan.quantity?.reason_ar).toBe("الشركات المطابقة قليلة في المصدر");
    });
  });
  it("r4b: the same proposal from a code-built / recovery path (no companyShortAllowed) stays strictly equal: priced at the proven 10", () => {
    const short = { ...companiesStage(4), target_reason_ar: "الشركات المطابقة قليلة في المصدر" };
    const r = validateAndPricePlan(plan([short, peopleStage(8, 32)]), lookupOf({ companyCount: 10, confirmedPerCompany: 3 }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    expect(r.plan.stages.map((s) => s.planned_rows)).toEqual([10, 30]);
  });
  it("r4b: a model proposal ABOVE the proof with a reason is priced at the proof, never above", () => {
    const over = { ...companiesStage(14), target_reason_ar: "الشركات المطابقة قليلة في المصدر" };
    const r = validateAndPricePlan(plan([over, peopleStage(3, 42)]), lookupOf({ companyCount: 10, confirmedPerCompany: 3, companyShortAllowed: true }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    expect(r.plan.stages.map((s) => s.planned_rows)).toEqual([10, 30]);
  });
  it("B11: the proof binds only the company list root (a news root first keeps its own 50)", () => {
    const r = validateAndPricePlan(plan([newsStage(50), companiesStage(25)]), lookupOf({ requestText: "عايز ٥٠ خبر و٢٥ شركة", companyCount: 25 }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    expect(r.plan.stages.map((s) => [s.key, s.planned_rows])).toEqual([["news", 50], ["companies", 25]]);
  });
  it("B20 / M15: a company list root with no proof → no plan, countUnconfirmed", () => {
    const r = validateAndPricePlan(plan([companiesStage(25)]), lookupOf({ requestText: "عايز ٢٥ شركة" }));
    expect(r).toMatchObject({ ok: false, countUnconfirmed: true });
  });
  it("two company list roots → no plan, countUnconfirmed", () => {
    const r = validateAndPricePlan(plan([companiesStage(10), { ...companiesStage(10), key: "companies2" }]), lookupOf({ companyCount: 10 }));
    expect(r).toMatchObject({ ok: false, countUnconfirmed: true });
  });
  it("D-0468 r4a (a): a model-written plan claiming «compiler» never carries the mark (only our code sets it) and is priced from the proof", () => {
    const r = validateAndPricePlan({ ...plan([companiesStage(5)]), compiled: { by: "compiler" } }, lookupOf({ requestText: "عايز ٥ شركات", companyCount: 10 }));
    if (!r.ok) throw new Error(r.issues.join("; "));
    expect((r.plan as { compiled?: unknown }).compiled).toBeUndefined();
    expect(r.plan.stages[0].planned_rows).toBe(10);
  });
  it("control: no gate (a context the worker did not mark) → today's behaviour", () => {
    const r = validateAndPricePlan(plan([companiesStage(25)]), lookupOf({ requestText: "عايز ٢٥ شركة", countGateActive: undefined }));
    expect(r.ok).toBe(true);
  });
});
