import { describe, expect, it } from "vitest";
import { isAmountTooLarge, parseAmountInput } from "../src/lib/calculator/amountInput";
import { BUDGET_TOO_LARGE_HINT, BUDGET_ZERO_HINT } from "../src/lib/calculator/copy";
import { checkCustomerText } from "../src/lib/agentMission/text";

/** DT-20261204-launch-ui-fixes (D-0447, calc-followup v2): the hint for an amount over the box's 7-digit limit. The reading rules and the price are not touched: this only tells the two refusals apart. */
describe("isAmountTooLarge", () => {
  it.each([
    ["10000000", true], ["99999999999", true], ["١٢٣٤٥٦٧٨", true], ["12345678.5", true], ["12,345,678", true],
    ["9999999", false], ["0000009999999", false], ["9999999.99", false], ["1.5", false],
    ["-99999999999", false], ["−99999999999", false], ["1.2.3", false], ["", false], ["abc", false], [".", false],
    // DT-20261204-launch-next: more than 7 whole digits AND two decimal marks is a malformed entry, not a too-large amount (the zero hint stays)
    ["12345678.1.2", false], ["99999999999.5.5", false], ["12345678..", false], ["١٢٣٤٥٦٧٨٫١٫٢", false],
  ])("T1 %s -> %s, and it is true only when the amount reader refuses a well-formed non-negative entry", (raw, large) => {
    expect(isAmountTooLarge(raw)).toBe(large);
    if (large) expect(parseAmountInput(raw)).toBeNull();
  });
});

describe("the too-large line", () => {
  it("T2 is Arabic only, has no digit and no price claim, differs from the zero hint, and passes the customer-text check", () => {
    expect(BUDGET_TOO_LARGE_HINT).toBe("المبلغ ده أكبر من اللي تقدر الحاسبة تحسبه. اكتب مبلغ أصغر.");
    expect(BUDGET_TOO_LARGE_HINT).not.toMatch(/[A-Za-z0-9٠-٩]/);
    expect(BUDGET_TOO_LARGE_HINT).not.toBe(BUDGET_ZERO_HINT);
    expect(checkCustomerText(BUDGET_TOO_LARGE_HINT).issues).toEqual([]);
  });
});
