import { describe, expect, it } from "vitest";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { deliveryDenominatorOf } from "../src/lib/agentMission/plan";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { deliveredChargedLineAr } from "../src/lib/jobs/requestStatus";
import { normalizeDigits } from "../src/lib/arabicDigits";

// Pasted from Designer A4-COPY.md sha 2ebcb06e. The test does not invent a sentence.
const FOUR_BODY = "طلبك {المطلوب}، وخُطّط لِـ {الخطة}، وتم تسليم {المسلَّم}، والمحسوب {المحسوب}.";
const THREE_BODY = "طلبك {المطلوب}، وخُطّط لِـ {الخطة}، وتم تسليم {المسلَّم}.";
const FOUR_LINE = "طلبك ١٠٠٠، وخُطّط لِـ ٢١٦، وتم تسليم ١٢٥، والمحسوب ١١٤.";
const THREE_LINE = "طلبك ١٠٠٠، وخُطّط لِـ ٢١٦، وتم تسليم ١٢٥.";

function mission(over: Partial<MissionRowForCustomer> = {}, planRows = 216, asked = 1000): MissionRowForCustomer {
  return {
    id: "msn_a4b",
    status: "completed",
    question_ar: null,
    plan_public: {
      summary_ar: "جمع التغريدات",
      stages: [{ key: "posts", title_ar: "التغريدات", expected_rows: planRows, deliver: true }],
      quantity: { requested: asked, target: planRows },
    },
    reserved_points: null,
    unit_price_points: null,
    delivered_units: 125,
    charged_points: null,
    summary_ar: null,
    files: null,
    created_at: "2026-12-28T00:00:00Z",
    ...over,
  };
}

function countsIn(line: string): number[] {
  return (normalizeDigits(line).replace(/(?<=\d)[,٬](?=\d)/g, "").match(/\d+/g) ?? []).map(Number);
}

describe("A4b: the result line keeps the ask", () => {
  it("gap: 1000 / 216 / 125 with 114 billable rows keeps the three-part line and the contact reason", () => {
    const view = customerMissionView({
      mission: mission({ charged_units: 114, summary_ar: FOUR_LINE }),
      events: [],
    });
    expect(view.resultLinesAr[0]).toBe(THREE_LINE);
    expect(view.resultLinesAr[1]).toBe(deliveredChargedLineAr({ delivered: 125, charged: 114 }));
    expect(view.resultLinesAr.join("\n")).not.toContain("المحسوب");
    expect(checkCustomerText(FOUR_BODY).issues).toEqual([]);
    expect(checkCustomerText(view.resultLinesAr[0]).issues).toEqual([]);
    expect(checkCustomerText(view.resultLinesAr[1]).issues).toEqual([]);
    expect(view.resultSummaryAr).toBeNull();
  });

  it("genuine-zero: charged 0 is a contact gap, so the reason names ٠ and the card has no bare count", () => {
    const view = customerMissionView({ mission: mission({ charged_units: 0 }), events: [] });
    expect(view.resultLinesAr[0]).toBe(THREE_LINE);
    expect(view.resultLinesAr[1]).toBe(deliveredChargedLineAr({ delivered: 125, charged: 0 }));
    expect(view.resultLinesAr[1]).toContain("٠");
    expect(view.resultLinesAr.join("\n")).not.toContain("المحسوب");
    expect(view.resultLinesAr.join("\n")).not.toContain(THREE_BODY);
  });

  it("unknown: a null charge keeps 1000, 216 and 125 and does not add a fourth count", () => {
    const view = customerMissionView({ mission: mission({ charged_units: null }), events: [] });
    const line = view.resultLinesAr[0];
    expect(line).toBe(THREE_LINE);
    expect(countsIn(line)).toEqual([1000, 216, 125]);
    expect(line).not.toBe(FOUR_LINE);
    expect(line).not.toContain("المحسوب");
    expect(countsIn(line)).not.toContain(0);
    expect(checkCustomerText(THREE_BODY).issues).toEqual([]);
    expect(checkCustomerText(line).issues).toEqual([]);
  });

  it("filled: 216 / 216 / 1000 stays today's denominator line", () => {
    expect(deliveryDenominatorOf(216, 216, 1000)).toBe(1000);
    const view = customerMissionView({
      mission: mission({ delivered_units: 216, charged_units: null }, 216, 1000),
      events: [],
    });
    expect(view.resultLinesAr[0]).toBe("تم تسليم ٢١٦ من ١٬٠٠٠ تغريدة.");
    expect(view.resultLinesAr[0]).not.toContain("المحسوب");
  });

  it("pinned: deliveryDenominatorOf(73, 129, 136) is 129", () => {
    expect(deliveryDenominatorOf(73, 129, 136)).toBe(129);
  });
});
