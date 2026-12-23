import { describe, expect, it } from "vitest";
import { billProblem, MAX_CALL_FEE_USD } from "../src/lib/treg/billRows";

/**
 * DT-20261223-DFS-PER-RESULT (Tier A; D-0796): the relaxed call-fee rule of `billProblem`, in a NEW test (tests/dt-20261218-treg-price-holds.test.ts T5 is not edited: a fee of 0.0101 on a 0.001 unit price with no rows stays refused there).
 * A fee above ten unit prices is allowed only when the bill declares SENT rows, at most the price of a full page (usd x max) and at most MAX_CALL_FEE_USD. No TREG call is made (0 USD).
 */
const inputs = new Set(["limit"]);
const exact = (v: unknown) => (typeof v === "number" ? v : null);
const rows = (max: number, extra: Record<string, unknown> = {}) => ({ path: "limit", default: 10, max, send: true as const, ...extra });

describe("DFS-FEE the call fee: DataForSEO per_result fees are 10x to 100x an item", () => {
  it("the ceiling is 0.15 USD", () => {
    expect(MAX_CALL_FEE_USD).toBe(0.15);
  });
  it("accepts the five real shapes: fee 0.012 / usd 0.00012 / max 1000, fee 0.012 / 0.00036 / 1000, fee 0.1 / 0.001 / 700, fee 0.012 / 0.0012 / 600, fee 0.12 / 0.0012 / 500", () => {
    expect(billProblem({ rows: rows(1000), call_fee_usd: 0.012, request_cap_x: 1.2 }, 0.00012, inputs, exact)).toBeNull();
    expect(billProblem({ rows: rows(1000), call_fee_usd: 0.012, request_cap_x: 1.2 }, 0.00036, inputs, exact)).toBeNull();
    expect(billProblem({ rows: rows(700), call_fee_usd: 0.1, request_cap_x: 1.2 }, 0.001, inputs, exact)).toBeNull();
    expect(billProblem({ rows: rows(600), call_fee_usd: 0.012, request_cap_x: 1.2 }, 0.0012, inputs, exact)).toBeNull();
    expect(billProblem({ rows: rows(500), call_fee_usd: 0.12, request_cap_x: 1.2 }, 0.0012, inputs, exact)).toBeNull();
  });
  it("accepts the ceiling itself: fee 0.15 with usd 0.001 and max 700 (0.15 <= 0.001 x 700 = 0.7)", () => {
    expect(billProblem({ rows: rows(700), call_fee_usd: 0.15 }, 0.001, inputs, exact)).toBeNull();
  });
  it("refuses a fee above the ceiling: 0.16 with usd 0.001 and max 700", () => {
    expect(billProblem({ rows: rows(700), call_fee_usd: 0.16 }, 0.001, inputs, exact)).toBe("bill fee");
  });
  it("refuses a fee above ten unit prices with no rows at all", () => {
    expect(billProblem({ call_fee_usd: 0.012 }, 0.00012, inputs, exact)).toBe("bill fee");
  });
  it("refuses a fee above ten unit prices when the rows are not sent (`send` absent)", () => {
    expect(billProblem({ rows: { path: "limit", default: 10, max: 1000 }, call_fee_usd: 0.012 }, 0.00012, inputs, exact)).toBe("bill fee");
  });
  it("refuses a fee above the price of a full page: fee 0.012, usd 0.00012, max 50 (0.012 > 0.006)", () => {
    expect(billProblem({ rows: rows(50), call_fee_usd: 0.012 }, 0.00012, inputs, exact)).toBe("bill fee");
  });
  it("keeps the old rule for a bill without sent rows: fee 0.0101 on usd 0.001 is refused, 0.01 is accepted (the same cases as tests/dt-20261218-treg-price-holds.test.ts T5)", () => {
    expect(billProblem({ call_fee_usd: 0.0101 }, 0.001, inputs, exact)).toBe("bill fee");
    expect(billProblem({ call_fee_usd: 0.01 }, 0.001, inputs, exact)).toBeNull();
  });
  it("a fee that is not an exact amount is refused even with sent rows", () => {
    expect(billProblem({ rows: rows(1000), call_fee_usd: 0.0123456789 as number }, 0.00012, inputs, () => null)).toBe("bill fee");
  });
});
