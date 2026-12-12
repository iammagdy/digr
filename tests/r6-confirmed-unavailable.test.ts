import { describe, expect, it } from "vitest";
import { fixedCountBasket, validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";

/**
 * DT-20261212-r6-oldpath, Gate 1 r1 P0-1: the part the planner confirmed unavailable reaches the plan check BEFORE pricing (lookup.confirmedUnavailable). A companies-only proposal for «companies + N managers each», where the
 * planner confirmed the managers unavailable, passes with the missing step tagged `unavailable`, priced exactly as the same companies asked alone (the fixed-count basket and its cap preview kept). The source guards still decide
 * first: a step the catalog can serve, a step priced by estimate, or one whose saved calls returned rows is never waived, and a generic label that names no step waives nothing.
 */
const calls = new Map([["call_0001", { id: "call_0001", endpointId: "src.parents", ok: true, costUsd: 0.0005, rows: 20, params: { q: "x" } }]]);
const MIXED = "عايز ٣ شركات مقاولات في مصر، ومن كل شركة اتنين من المديرين";
const ALONE = "عايز ٣ شركات مقاولات في مصر";
const PART = { what_ar: "اتنين من المديرين لكل شركة", reason_ar: "لا يتوفر لدينا مصدر يعطيه الآن" };
const lookupFor = (requestText: string, extra: Partial<PlanLookup> = {}): PlanLookup => ({ call: (id) => calls.get(id) ?? null, evidenceText: () => "orascom.com https://orascom.com", endpointAllowed: () => true, requestText, ...extra });
const companies = () => ({ key: "companies", title_ar: "شركات المقاولات في مصر", endpoint_id: "src.parents", expected_rows: 3, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع" }], sample_rows: [{ id: "orascom.com", name: "Orascom Construction", website: "https://orascom.com" }], measured_by: ["call_0001"] });
const proposal = (extra: Record<string, unknown> = {}) => ({ summary_ar: "شركات مقاولات مصرية مع بياناتها العامة.", stages: [companies()], ...extra });

describe("the confirmed part is carried through the plan check, priced possible-only", () => {
  it("FAIL-FIRST control: without the handover the mixed companies-only proposal is refused (no reason given)", () => {
    expect(validateAndPricePlan(proposal(), lookupFor(MIXED)).ok).toBe(false);
  });
  it("with the confirmed part it passes: the step is tagged unavailable, the basket stands and the price equals the companies asked alone", () => {
    const mixed = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [PART] }));
    const alone = validateAndPricePlan(proposal(), lookupFor(ALONE));
    if (!mixed.ok || !alone.ok) throw new Error(JSON.stringify([mixed, alone]));
    expect(mixed.plan.unserved_steps).toEqual([{ ...PART, unavailable: true }]);
    expect(fixedCountBasket(mixed.plan)).not.toBeNull();
    expect(fixedCountBasket(alone.plan)).not.toBeNull();
    expect(mixed.plan.price).toStrictEqual(alone.plan.price);
    expect(mixed.plan.stages).toStrictEqual(alone.plan.stages);
  });
  it("the model's own legacy reason does not replace the confirmed part (the trusted one is carried, tagged): same price, basket kept", () => {
    const withReason = validateAndPricePlan(proposal({ unserved_steps: [{ reason_ar: "المصادر المتاحة لا تعطي أسماء المديرين" }] }), lookupFor(MIXED, { confirmedUnavailable: [PART] }));
    if (!withReason.ok) throw new Error(JSON.stringify(withReason));
    expect(withReason.plan.unserved_steps).toEqual([{ ...PART, unavailable: true }]);
    expect(fixedCountBasket(withReason.plan)).not.toBeNull();
  });
  it("over the job limit, the possible-only cap preview stays (hold_cap_preview, tagged line), exactly the preview of the companies asked alone", () => {
    const mixed = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [PART], holdCapPoints: 1 }));
    const alone = validateAndPricePlan(proposal(), lookupFor(ALONE, { holdCapPoints: 1 }));
    if (mixed.ok || alone.ok) throw new Error("expected over the cap");
    expect(mixed.overCapPlan?.hold_cap_preview).toBe(true);
    expect(mixed.overCapPlan?.unserved_steps).toEqual([{ ...PART, unavailable: true }]);
    expect(mixed.overCapPlan?.price).toStrictEqual(alone.overCapPlan?.price);
  });
  it("COUNTER (unchanged behaviour): a legacy reason with no handover is accepted UNTAGGED and keeps no basket", () => {
    const legacy = validateAndPricePlan(proposal({ unserved_steps: [{ reason_ar: "المصادر المتاحة لا تعطي أسماء المديرين" }] }), lookupFor(MIXED));
    if (!legacy.ok) throw new Error(JSON.stringify(legacy));
    expect(legacy.plan.unserved_steps?.[0].unavailable).toBeUndefined();
    expect(fixedCountBasket(legacy.plan)).toBeNull();
  });
});

describe("the confirmed part never waives a step that can be served", () => {
  it("a generic label that names no step (the planner's fallback words) waives nothing", () => {
    expect(validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [{ what_ar: "جزء من طلبك", reason_ar: PART.reason_ar }] })).ok).toBe(false);
  });
  it("a part that names another noun (short joining words never match) waives nothing", () => {
    expect(validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [{ what_ar: "و من أرقام هواتف الموظفين", reason_ar: PART.reason_ar }] })).ok).toBe(false);
  });
  it("the catalog has untried sources for the step: refused with «CAN be served»", () => {
    const r = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [PART], childStepSources: () => [{ id: "src.people.a", accepts: ["website"] }, { id: "src.people.b", accepts: ["domain"] }], endpointsCalled: () => new Map() }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join(" ")).toContain("CAN be served");
  });
  it("a saved people call already returned rows: refused (the rows are used, never waived)", () => {
    const r = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [PART], childStepSources: () => [{ id: "src.people.a", accepts: ["website"] }], endpointsCalled: () => new Map([["src.people.a", { rows: 4 }]]) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join(" ")).toContain("ALREADY returned rows");
  });
  it("a people step priced by estimate: refused", () => {
    const r = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [PART], peopleEstimate: { endpointIds: ["src.people.a"], costPerPersonUsd: 0.001 } as never }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join(" ")).toContain("ESTIMATE");
  });
});
