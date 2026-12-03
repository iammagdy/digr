import { describe, expect, it } from "vitest";
import {
  CALC_FOOTER_HONEST_LINE,
  LIST_COL_CAP_V32,
  MIN_UNAVAILABLE_LINE,
  ROW_CEILING_VALUE,
  SCOPE_BY_KEY,
  minTopupAr,
  packageFitAr,
  pointsEgpAr,
  rowAr,
  targetResultAr,
  timesAr,
} from "../src/lib/calculator/copy";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { ITEM_NOUNS } from "../src/lib/agentMission/itemNoun";

const noun = (singular: string) => ITEM_NOUNS.find((n) => n.singular === singular)!;

describe("DT-20261202-calc-value copy (D1, N3, N4, C2, MU12, MU15, MU24)", () => {
  it("D1 pin (a) & MU24: no promise tokens in copy constants (only ROW_CEILING_VALUE may carry أقصى)", () => {
    const promiseRe = /على الأقل|لحد|بحد أقصى|أقصى تكلفة/;
    expect(LIST_COL_CAP_V32).toBe("تقريبًا لطلب زي ده");
    expect(LIST_COL_CAP_V32).not.toMatch(promiseRe);
    expect(CALC_FOOTER_HONEST_LINE).not.toMatch(promiseRe);
    expect(MIN_UNAVAILABLE_LINE).not.toMatch(promiseRe);
    expect(ROW_CEILING_VALUE).toBe("٥٬٠٠٠ (أقصى عدد في الطلب الواحد)");
    for (const s of Object.values(SCOPE_BY_KEY)) {
      expect(s).not.toMatch(promiseRe);
    }
  });

  it("N4 & MU15: timesAr and packageFitAr exact Arabic plurals", () => {
    expect(timesAr(1)).toBe("مرة واحدة");
    expect(timesAr(2)).toBe("مرتين");
    expect(timesAr(5)).toBe("٥\u00A0مرات");
    expect(timesAr(10)).toBe("١٠\u00A0مرات");
    expect(timesAr(11)).toBe("١١\u00A0مرة");
    expect(timesAr(12)).toBe("١٢\u00A0مرة");
    expect(packageFitAr(100, 5)).toBe("أصغر باقة تكفيه: ١٠٠\u00A0جنيه (تكفي الطلب ده ٥\u00A0مرات).");
  });

  it("pointsEgpAr, targetResultAr, rowAr, minTopupAr pass checkCustomerText with 0 issues", () => {
    const samples = [
      LIST_COL_CAP_V32,
      CALC_FOOTER_HONEST_LINE,
      ROW_CEILING_VALUE,
      MIN_UNAVAILABLE_LINE,
      pointsEgpAr(200, 0.1),
      pointsEgpAr(25_000, 0.1),
      targetResultAr(214, 21.4),
      packageFitAr(100, 4),
      rowAr(0, noun("تعليق"), 5_000),
      rowAr(3_636, noun("تعليق"), 5_000),
      rowAr(5_000, noun("تعليق"), 5_000),
      minTopupAr(1_000, 0.1),
      ...Object.values(SCOPE_BY_KEY),
    ];
    for (const s of samples) {
      expect(checkCustomerText(s).issues, s).toEqual([]);
    }
    expect(pointsEgpAr(200, 0.1)).toBe("٢٠٠\u00A0نقطة · ٢٠\u00A0جنيه");
    expect(pointsEgpAr(25_000, 0.1)).toBe("٢٥٬٠٠٠\u00A0نقطة · ٢٬٥٠٠\u00A0جنيه");
    expect(targetResultAr(214, 21.4)).toBe("حوالي ٢١٤\u00A0نقطة · ٢١٫٤\u00A0جنيه لطلب زي ده");
    expect(rowAr(3_636, noun("تعليق"), 5_000)).toBe("٣٬٦٣٦ تعليقًا");
    expect(rowAr(5_000, noun("تعليق"), 5_000)).toBe("٥٬٠٠٠ (أقصى عدد في الطلب الواحد)");
  });
});
