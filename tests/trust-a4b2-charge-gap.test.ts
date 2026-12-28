import { describe, expect, it } from "vitest";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { settlementCharge } from "../src/lib/agentMission/price";
import { deliveredChargedLineAr } from "../src/lib/jobs/requestStatus";
import { toArabicDigits } from "../src/lib/arabicDigits";

// HoCR G2-967-r1 add-on cases. Fakes only. The numbers come from billedUnits and settlementCharge.
type Sc = { id: string; ask: number; plan: number; physical: number; unbilled: number; price: number; billed: number; points: number };

const CASES: Sc[] = [
  { id: "R1", ask: 300, plan: 300, physical: 250, unbilled: 70, price: 1.12, billed: 180, points: 202 },
  { id: "R2", ask: 300, plan: 300, physical: 300, unbilled: 70, price: 1.12, billed: 230, points: 258 },
  { id: "R3", ask: 300, plan: 300, physical: 250, unbilled: 0, price: 0.8, billed: 250, points: 200 },
  { id: "R4", ask: 216, plan: 216, physical: 125, unbilled: 0, price: 1, billed: 125, points: 125 },
];

function three(ask: number, plan: number, delivered: number): string {
  return `طلبك ${toArabicDigits(ask)}، وخُطّط لِـ ${toArabicDigits(plan)}، وتم تسليم ${toArabicDigits(delivered)}.`;
}

function run(sc: Sc) {
  const billed = billedUnits({ delivered: sc.physical, unbilledTotal: sc.unbilled, unbilledInGroup: 0, stageCounts: null });
  const reserve = Math.ceil(sc.plan * sc.price);
  const settled = settlementCharge({ deliveredUnits: billed.deliveredUnits, unitPricePoints: sc.price, reservedPoints: reserve });
  const mission = {
    id: "msn_cf",
    status: "completed",
    question_ar: null,
    plan_public: {
      summary_ar: "جمع الشركات",
      stages: [{ key: "co", title_ar: "الشركات", expected_rows: sc.plan, deliver: true }],
      quantity: { requested: sc.ask, target: sc.plan },
    },
    reserved_points: reserve,
    unit_price_points: sc.price,
    delivered_units: sc.physical,
    charged_points: settled.chargedPoints,
    charged_units: billed.deliveredUnits,
    summary_ar: null,
    files: null,
    created_at: "2026-12-28T00:00:00Z",
  } as MissionRowForCustomer;
  return { billed, settled, view: customerMissionView({ mission, events: [] }) };
}

/** A billable count that is not the delivered count may appear only with the contact-data reason. */
function expectNoConflictingCharge(lines: string[], sc: Sc) {
  expect(lines.join("\n")).not.toContain("المحسوب");
  const billedAr = toArabicDigits(sc.billed);
  if (sc.billed !== sc.physical) {
    expect(lines.some((line) => line.includes(billedAr) && line.includes("بيانات الاتصال"))).toBe(true);
    for (const line of lines) {
      if (line.includes(billedAr)) expect(line).toContain("بيانات الاتصال");
    }
  } else {
    expect(lines.some((line) => line.includes("بيانات الاتصال"))).toBe(false);
  }
  expect(lines.filter((line) => line.includes(`خُصم ${toArabicDigits(sc.points)} نقطة`))).toHaveLength(1);
}

describe("A4b-2: a contact gap keeps its reason, and an equal charge drops the bare count", () => {
  it("R1: short delivery with rows that have no contact data", () => {
    const sc = CASES[0];
    const { billed, settled, view } = run(sc);
    expect(billed.deliveredUnits).toBe(sc.billed);
    expect(settled.chargedPoints).toBe(sc.points);
    expect(view.phase).toBe("partial");
    expect(view.resultLinesAr[0]).toBe(three(sc.ask, sc.plan, sc.physical));
    expect(view.resultLinesAr[1]).toBe(deliveredChargedLineAr({ delivered: sc.physical, charged: sc.billed }));
    expect(view.resultLinesAr[2]).toContain("خُصم ٢٠٢ نقطة مقابل ٢٥٠");
    expectNoConflictingCharge(view.resultLinesAr, sc);
  });

  it("R2: a full card with a contact gap keeps the reason and drops the bare count", () => {
    const sc = CASES[1];
    const { billed, settled, view } = run(sc);
    expect(billed.deliveredUnits).toBe(sc.billed);
    expect(settled.chargedPoints).toBe(sc.points);
    expect(view.phase).toBe("done");
    expect(view.resultLinesAr[0]).toBe(deliveredChargedLineAr({ delivered: sc.physical, charged: sc.billed }));
    expect(view.resultLinesAr.some((line) => line.startsWith("تم تسليم ٣٠٠ من"))).toBe(false);
    expect(view.resultLinesAr[1]).toContain("خُصم ٢٥٨ نقطة مقابل ٣٠٠");
    expectNoConflictingCharge(view.resultLinesAr, sc);
  });

  it("R3: a short card whose billable rows equal the file uses the three-part line", () => {
    const sc = CASES[2];
    const { billed, settled, view } = run(sc);
    expect(billed.deliveredUnits).toBe(sc.billed);
    expect(settled.chargedPoints).toBe(sc.points);
    expect(view.resultLinesAr[0]).toBe(three(sc.ask, sc.plan, sc.physical));
    expect(view.resultLinesAr[1]).toContain("خُصم ٢٠٠ نقطة مقابل ٢٥٠");
    expectNoConflictingCharge(view.resultLinesAr, sc);
  });

  it("R4: price 1 stays one count on the three-part line and the footer", () => {
    const sc = CASES[3];
    const { billed, settled, view } = run(sc);
    expect(billed.deliveredUnits).toBe(sc.billed);
    expect(settled.chargedPoints).toBe(sc.points);
    expect(view.resultLinesAr[0]).toBe(three(sc.ask, sc.plan, sc.physical));
    expect(view.resultLinesAr[1]).toContain("خُصم ١٢٥ نقطة");
    expectNoConflictingCharge(view.resultLinesAr, sc);
  });
});
