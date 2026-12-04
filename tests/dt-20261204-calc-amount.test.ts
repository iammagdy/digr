import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAmountInput, sanitizeAmountInput, sanitizeCountInput } from "../src/lib/calculator/amountInput";
import { parseTopupPointsInput } from "../src/lib/topupAmount";

describe("DT-20261204-calc-followup: budget amount reading", () => {
  it.each([
    ["1.5", 1.5],
    ["١٫٥", 1.5],
    ["۱٫۵", 1.5],
    ["1,000.50", 1000.5],
    ["١٬٠٠٠٫٥٠", 1000.5],
    ["1,000", 1000],
    ["١٬٠٠٠", 1000],
    [".5", 0.5],
    ["5.", 5],
    ["100", 100],
    ["١٠٠", 100],
    ["1.999", 1.99],
    ["12abc", 12],
    ["9999999", 9999999],
    ["0000001", 1],
    ["00000001", 1],
    ["0", 0],
  ])("reads %j as %s", (raw, expected) => {
    expect(parseAmountInput(raw)).toBe(expected);
  });

  it.each([[""], ["   "], ["abc"], ["."], ["٫"], ["-5"], ["−5"], ["−٥"], ["-1.5"], ["1.2.3"], ["١٫٢٫٣"], ["1..2"], ["10000000"], ["99999999999"], ["١٢٣٤٥٦٧٨"], ["12345678.5"]])("refuses %j (null, never NaN, never cut to 7 digits)", (raw) => {
    expect(parseAmountInput(raw)).toBeNull();
  });

  it("keeps whole-number entries identical to the shared top-up reader, so the price path gets the same number", () => {
    for (const raw of ["0", "1", "50", "99", "100", "250", "1000", "1,000", "١٬٠٠٠", "12abc", "007", "9999999", " 75 "]) {
      expect(parseAmountInput(raw), raw).toBe(parseTopupPointsInput(raw) ?? null);
    }
  });

  it("the one deliberate difference from the shared top-up reader: an amount over 7 whole digits is refused, not cut", () => {
    expect(parseTopupPointsInput("99999999999")).toBe(9999999);
    expect(parseAmountInput("99999999999")).toBeNull();
  });

  it.each([
    ["1.5", "١٫٥"],
    ["١٫٥", "١٫٥"],
    ["1,000.50", "١٠٠٠٫٥٠"],
    ["١٬٠٠٠٫٥٠", "١٠٠٠٫٥٠"],
    ["100", "١٠٠"],
    ["5.", "٥٫"],
    ["1.999", "١٫٩٩"],
    ["abc", ""],
    ["1.2.3", "١٫٢٫٣"],
    ["-5", "-٥"],
    ["123456789", "١٢٣٤٥٦٧٨٩"],
    ["99999999999", "٩٩٩٩٩٩٩٩٩٩٩"],
    ["123456789012345678901234", "١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦٧٨٩٠"],
  ])("shows %j as %j (Arabic digits only, one decimal mark style)", (raw, shown) => {
    expect(sanitizeAmountInput(raw)).toBe(shown);
    expect(sanitizeAmountInput(raw)).not.toMatch(/[0-9.,]/);
  });

  it("the shown text reads back as the same number", () => {
    for (const raw of ["1.5", "1,000.50", "١٬٠٠٠٫٥٠", "250", "٫٥"]) {
      expect(parseAmountInput(sanitizeAmountInput(raw)), raw).toBe(parseAmountInput(raw));
    }
  });

  it("count box: whole number, Arabic digits, a decimal mark ends the number", () => {
    expect(sanitizeCountInput("20")).toBe("٢٠");
    expect(sanitizeCountInput("1,000")).toBe("١٠٠٠");
    expect(sanitizeCountInput("1.5")).toBe("١");
    expect(sanitizeCountInput("abc")).toBe("");
    expect(sanitizeCountInput("123456789")).toBe("١٢٣٤٥٦٧");
  });

  it("the screen uses the readers and no longer the Latin-punctuation path or the top-up validity check", () => {
    const src = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    expect(src).toContain("setAmountInput(sanitizeAmountInput(e.target.value))");
    expect(src).toContain("setTargetCountInput(sanitizeCountInput(e.target.value))");
    expect(src).toContain("parseAmountInput(amountInput) ?? 0");
    expect(src).toMatch(/inputMode="decimal"\s+value=\{amountInput\}/);
    expect(src).toMatch(/inputMode="numeric"\s+value=\{targetCountInput\}/);
    expect(src).not.toContain("setAmountInput(toArabicDigits(e.target.value))");
    expect(src).not.toContain("setTargetCountInput(toArabicDigits(e.target.value))");
    expect(src).not.toContain("validateSubmittedEgp");
  });
});
