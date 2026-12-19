import { describe, expect, it } from "vitest";
import { validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";

/**
 * DT-20261219-r6-partial-rest PR-2 (B6a): the missing per-parent ask of a confirmed-unavailable part reaches the plan check as a stage the plan does not have (plan.ts:1269), before pricing. An empty or blank reason there is told
 * with the fixed words, never an empty line, and the card is priced exactly as the same companies asked alone (fixed-count basket and cap preview kept). A reason the model wrote is kept word for word.
 */
const calls = new Map([["call_0001", { id: "call_0001", endpointId: "src.parents", ok: true, costUsd: 0.0005, rows: 20, params: { q: "x" } }]]);
const MIXED = "عايز ٣ شركات مقاولات في مصر، ومن كل شركة اتنين من المديرين";
const ALONE = "عايز ٣ شركات مقاولات في مصر";
const PART = { what_ar: "اتنين من المديرين لكل شركة", reason_ar: "لا يتوفر لدينا مصدر يعطيه الآن" };
const lookupFor = (requestText: string, extra: Partial<PlanLookup> = {}): PlanLookup => ({ call: (id) => calls.get(id) ?? null, evidenceText: () => "orascom.com https://orascom.com", endpointAllowed: () => true, requestText, ...extra });
const companies = () => ({ key: "companies", title_ar: "شركات المقاولات في مصر", endpoint_id: "src.parents", expected_rows: 3, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع" }], sample_rows: [{ id: "orascom.com", name: "Orascom Construction", website: "https://orascom.com" }], measured_by: ["call_0001"] });
const proposal = () => ({ summary_ar: "شركات مقاولات مصرية مع بياناتها العامة.", stages: [companies()] });

const FALLBACK = "لا يتوفر لدينا مصدر يعطيه الآن";

describe("DT-20261219-r6-partial-rest PR-2 (B6a): an empty reason on the missing per-parent ask is told with the fixed words", () => {
  it.each(["", "   ", "\n"])("empty/blank reason %j → fixed words, same price as companies asked alone", (r) => {
    const mixed = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [{ what_ar: PART.what_ar, reason_ar: r }] }));
    const alone = validateAndPricePlan(proposal(), lookupFor(ALONE));
    if (!mixed.ok || !alone.ok) throw new Error(JSON.stringify([mixed, alone]));
    expect(mixed.plan.unserved_steps).toEqual([{ what_ar: PART.what_ar, reason_ar: FALLBACK, unavailable: true }]);
    expect(mixed.plan.price).toStrictEqual(alone.plan.price);
    expect(mixed.plan.stages).toStrictEqual(alone.plan.stages);
  });

  it("a written reason stays word for word", () => {
    const m = validateAndPricePlan(proposal(), lookupFor(MIXED, { confirmedUnavailable: [PART] }));
    if (!m.ok) throw new Error(JSON.stringify(m));
    expect(m.plan.unserved_steps).toEqual([{ ...PART, unavailable: true }]);
  });
});
