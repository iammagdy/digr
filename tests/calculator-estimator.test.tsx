import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Calculator from "../src/components/calculator/Calculator";
import PublicCalculatorPage from "../src/app/calculator/page";

const html = renderToStaticMarkup(createElement(Calculator));

describe("the instant public calculator", () => {
  it("renders the instant calculator in Arabic without provider or debug tokens", () => {
    expect(html).toContain('data-testid="calculator-root"');
    expect(html).toContain('id="calc-budget-input"');
    expect(html).toContain("معايا كام؟");
    expect(html).toContain("عايز كام؟");
    expect(html).not.toMatch(/undefined|null|NaN|USD|\$|treg|scrapecreators|tikhub|serpapi|openai|anthropic/i);
  });

  it("keeps approval in chat and promises no charge before approval", () => {
    const page = renderToStaticMarkup(createElement(PublicCalculatorPage));
    expect(page).toContain("لا يُخصم أي رصيد أثناء المحادثة أو إعداد الخطة");
    expect(page).toContain("بتدفع بس للي يوصلك");
    const source = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    expect(source).toContain('"/register"');
    expect(source).toContain('"/dashboard/chat"');
    expect(source).not.toContain('action: "approve"');
  });

  it("reads rates from /api/calculator/value without LLM or mission polling", () => {
    const source = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    expect(source).toContain("/api/calculator/value");
    expect(source).toContain("/api/calculator/price");
    expect(source).not.toMatch(/\/api\/chat|startMissionPolling|llm|openai|anthropic|executeTurn|resolvePlanningPending/i);
    expect(readFileSync("src/app/api/calculator/cap/route.ts", "utf8")).toContain("createRateLimiter");
  });

  it("the calculator page renders Calculator with no second per-service table or audit table", () => {
    const page = renderToStaticMarkup(createElement(PublicCalculatorPage));
    expect(page).toContain('data-testid="calculator-root"');
    expect(page).not.toContain("capability-select");
    expect(page).not.toContain("جدول التدقيق");
  });
});
