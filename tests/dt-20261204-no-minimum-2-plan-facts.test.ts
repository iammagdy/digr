import { describe, expect, it } from "vitest";
import { openPlanFactsOf, planFactsLinesAr, planFollowUpAnswerAr } from "../src/lib/agentMission/openPlanFacts";
import { NO_MINIMUM_LINE_AR } from "../src/lib/missionPricing";

function makePlanPublic(price: Record<string, unknown>) {
  return {
    summary_ar: "ملخص تجريبي للخطة.",
    stages: [
      {
        key: "companies",
        title_ar: "شركات التجربة",
        expected_rows: 10,
        parent_key: null,
        deliver: true,
        columns: [{ key: "name", title_ar: "الاسم" }],
      },
    ],
    assumptions_ar: [],
    notes_ar: [],
    price,
  };
}

describe("DT-20261204-no-minimum-2 Part 2: openPlanFacts reads stored minimum_line_ar (S1)", () => {
  it("uses the stored no-minimum line verbatim on a new plan", () => {
    const facts = openPlanFactsOf(
      makePlanPublic({
        unit_price_points: 5.5,
        reserve_points: 63,
        max_charge_points: 55,
        delivered_rows: 10,
        min_charge_points: 0,
        minimum_line_ar: NO_MINIMUM_LINE_AR,
      }),
    )!;
    expect(facts.price?.line).toBe(NO_MINIMUM_LINE_AR);
    expect(planFactsLinesAr(facts).join("\n")).toContain(NO_MINIMUM_LINE_AR);
    expect(planFollowUpAnswerAr("price", facts)).toContain(NO_MINIMUM_LINE_AR);
  });

  it("uses the stored line verbatim on an old stored 200-minimum plan", () => {
    const oldStoredLine = "الحد الأدنى للمهمة ٢٠٠ نقطة، ولا خصم إن لم يُسلَّم شيء.";
    const facts = openPlanFactsOf(
      makePlanPublic({
        unit_price_points: 10,
        reserve_points: 209,
        max_charge_points: 200,
        delivered_rows: 10,
        min_charge_points: 200,
        minimum_line_ar: oldStoredLine,
      }),
    )!;
    expect(facts.price?.line).toBe(oldStoredLine);
    expect(planFactsLinesAr(facts).join("\n")).toContain(oldStoredLine);
    expect(planFollowUpAnswerAr("price", facts)).toContain(oldStoredLine);

    const customStoredLine = "سطر محفوظ مخصص للخطة القديمة.";
    const customFacts = openPlanFactsOf(
      makePlanPublic({
        unit_price_points: 10,
        reserve_points: 209,
        max_charge_points: 200,
        delivered_rows: 10,
        min_charge_points: 200,
        minimum_line_ar: customStoredLine,
      }),
    )!;
    expect(customFacts.price?.line).toBe(customStoredLine);
    expect(planFactsLinesAr(customFacts).join("\n")).toContain(customStoredLine);
    expect(planFollowUpAnswerAr("price", customFacts)).toContain(customStoredLine);
  });

  it("falls back without «٠ نقطة» when no stored line is present", () => {
    const zeroMin = openPlanFactsOf(
      makePlanPublic({
        unit_price_points: 5.5,
        reserve_points: 63,
        max_charge_points: 55,
        delivered_rows: 10,
        min_charge_points: 0,
      }),
    )!;
    expect(zeroMin.price?.line).toBeNull();
    const zeroLines = planFactsLinesAr(zeroMin).join("\n");
    const zeroPrice = planFollowUpAnswerAr("price", zeroMin)!;
    expect(zeroLines).toContain(NO_MINIMUM_LINE_AR);
    expect(zeroPrice).toContain(NO_MINIMUM_LINE_AR);
    expect(zeroLines).not.toContain("٠ نقطة");
    expect(zeroPrice).not.toContain("٠ نقطة");

    const oldMin = openPlanFactsOf(
      makePlanPublic({
        unit_price_points: 10,
        reserve_points: 209,
        max_charge_points: 200,
        delivered_rows: 10,
        min_charge_points: 200,
      }),
    )!;
    expect(oldMin.price?.line).toBeNull();
    expect(planFactsLinesAr(oldMin).join("\n")).toContain("٢٠٠ نقطة");
    expect(planFollowUpAnswerAr("price", oldMin)).toContain("٢٠٠ نقطة");
  });
});
