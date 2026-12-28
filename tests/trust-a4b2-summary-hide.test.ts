import { describe, expect, it } from "vitest";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { deliveredChargedLineAr } from "../src/lib/jobs/requestStatus";
import { normalizeDigits } from "../src/lib/arabicDigits";

// A4b-2. The sentences are the order's hidden and shown cases. No new wording.
const THREE_LINE = "طلبك ١٠٠٠، وخُطّط لِـ ٢١٦، وتم تسليم ١٢٥.";
const FOUR_LINE = "طلبك ١٠٠٠، وخُطّط لِـ ٢١٦، وتم تسليم ١٢٥، والمحسوب ١١٤.";

function mission(over: Partial<MissionRowForCustomer> = {}, planRows = 216, asked = 1000): MissionRowForCustomer {
  return {
    id: "msn_a4b2",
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
    charged_points: 114,
    summary_ar: null,
    files: null,
    created_at: "2026-12-28T00:00:00Z",
    ...over,
  };
}

describe("A4b-2: a stored summary hides a disagreeing number unless it repeats the card line", () => {
  it("hides a false charge that also states the delivery, on a failed run", () => {
    const view = customerMissionView({
      mission: mission({ status: "failed", summary_ar: "تم خصم ١٠٠٠ نقطة، ووصلك ١٢٥" }),
      events: [],
    });
    expect(view.phase).toBe("failed");
    expect(view.resultSummaryAr).toBeNull();
    expect(view.resultLinesAr[0]).toBe(THREE_LINE);
  });

  it("hides a comma-grouped charge that also states the delivery", () => {
    const view = customerMissionView({
      mission: mission({ summary_ar: "خصمنا 1,000 نقطة، ووصلك 125" }),
      events: [],
    });
    expect(view.phase).toBe("partial");
    expect(view.resultSummaryAr).toBeNull();
  });

  it("hides a comma-grouped delivery claim that also states the real count", () => {
    const view = customerMissionView({
      mission: mission({ summary_ar: "تم تسليم 1,000 تغريدة، ووصلك 125" }),
      events: [],
    });
    expect(view.phase).toBe("partial");
    expect(view.resultSummaryAr).toBeNull();
  });

  it("hides a delivery claim that uses the ask and also states the real count", () => {
    const view = customerMissionView({
      mission: mission({ summary_ar: "سلّمت ١٠٠٠ تغريدة، ووصلك منها ١٢٥" }),
      events: [],
    });
    expect(view.resultSummaryAr).toBeNull();
  });

  it("hides the older summary that names 300 when 250 arrived", () => {
    const view = customerMissionView({
      mission: mission({ delivered_units: 250, charged_points: 202, summary_ar: "سلّمت ٣٠٠ تغريدة عن الموضوع كلها" }, 300, 300),
      events: [],
    });
    expect(view.resultSummaryAr).toBeNull();
    expect(view.resultLinesAr[0]).toBe("طلبك ٣٠٠، وخُطّط لِـ ٣٠٠، وتم تسليم ٢٥٠.");
  });

  it("shows a summary that repeats the printed card line, in Arabic-Indic and Latin digits", () => {
    const indic = customerMissionView({ mission: mission({ summary_ar: THREE_LINE }), events: [] });
    expect(indic.resultLinesAr[0]).toBe(THREE_LINE);
    expect(indic.resultSummaryAr).toBe(THREE_LINE);
    const latinText = normalizeDigits(THREE_LINE);
    const latin = customerMissionView({ mission: mission({ summary_ar: latinText }), events: [] });
    expect(normalizeDigits(latin.resultLinesAr[0] ?? "")).toBe(latinText);
    expect(latin.resultSummaryAr).toBe(THREE_LINE);
  });

  it("shows a summary whose only number is the real delivered count", () => {
    const view = customerMissionView({
      mission: mission({ summary_ar: "وصلك ١٢٥ تغريدة." }),
      events: [],
    });
    expect(view.resultSummaryAr).toBe("وصلك ١٢٥ تغريدة.");
  });

  it("hides a summary that contains the card line and then another allowed number", () => {
    const extra = `${THREE_LINE} ووصلك ١١٤.`;
    const view = customerMissionView({ mission: mission({ summary_ar: extra }), events: [] });
    expect(view.resultLinesAr[0]).toBe(THREE_LINE);
    expect(view.resultSummaryAr).toBeNull();
  });

  it("keeps the three-part line, explains a lower billable count, and shows only an exact repeat", () => {
    const three = customerMissionView({ mission: mission(), events: [] });
    expect(three.resultLinesAr[0]).toBe(THREE_LINE);
    expect(three.resultLinesAr.join("\n")).not.toContain("المحسوب");
    const gap = customerMissionView({ mission: mission({ charged_units: 114 }), events: [] });
    expect(gap.resultLinesAr[0]).toBe(THREE_LINE);
    expect(gap.resultLinesAr[1]).toBe(deliveredChargedLineAr({ delivered: 125, charged: 114 }));
    expect(gap.resultLinesAr.join("\n")).not.toContain("المحسوب");
    const repeated = customerMissionView({ mission: mission({ charged_units: 114, summary_ar: THREE_LINE }), events: [] });
    expect(repeated.resultSummaryAr).toBe(THREE_LINE);
    const oldFour = customerMissionView({ mission: mission({ charged_units: 114, summary_ar: FOUR_LINE }), events: [] });
    expect(oldFour.resultSummaryAr).toBeNull();
  });
});
