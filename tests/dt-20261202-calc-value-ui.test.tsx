import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Calculator, { type CalculatorRatesPlaceholder } from "../src/components/calculator/Calculator";
import PublicCalculatorPage from "../src/app/calculator/page";

const FIXTURE_RATES: CalculatorRatesPlaceholder = {
  presetsEgp: [100, 250, 500, 1000],
  kinds: [
    { id: "news", labelAr: "أخبار", scopeAr: "من نتايج البحث عن موضوع", nounAr: "خبر" },
    { id: "companies", labelAr: "شركات", scopeAr: "ببياناتها المتاحة", nounAr: "شركة" },
  ],
};

describe("DT-20261202-calc-value UI (M5, M6, C1, MU18, MU23)", () => {
  it("M5: static markup renders input, result container, skeleton, limits, and footer without chat/mission tokens", () => {
    const html = renderToStaticMarkup(createElement(Calculator));
    expect(html).toContain('data-testid="calculator-root"');
    expect(html).toContain('id="calc-budget-input"');
    expect(html).toContain('data-testid="calculator-result"');
    expect(html).toContain('data-testid="calculator-skeleton"');
    expect(html).toContain('data-testid="calculator-limits"');
    expect(html).toContain('data-testid="calculator-footer"');
    expect(html).toContain("الأرقام دي محسوبة بنفس معادلة السعر على طلبات حقيقية");

    const pageHtml = renderToStaticMarkup(createElement(PublicCalculatorPage));
    expect(pageHtml).toContain('data-testid="calculator-root"');
    expect(pageHtml).not.toContain("mission-estimator");

    const pageSrc = readFileSync("src/app/calculator/page.tsx", "utf8");
    expect(pageSrc).not.toContain("MissionEstimator");

    const calcSrc = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    expect(calcSrc).not.toMatch(/\/api\/chat|startMissionPolling|executeTurn|resolvePlanningPending/);
  });

  it("M6: guest and signed-in props render identical markup except for the single chat link", () => {
    const guestHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES, signedIn: false }));
    const signedHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES, signedIn: true }));

    expect(guestHtml).toContain('href="/register"');
    expect(signedHtml).toContain('href="/dashboard/chat"');
    expect(guestHtml.replace('href="/register"', 'href="__CHAT__"')).toBe(
      signedHtml.replace('href="/dashboard/chat"', 'href="__CHAT__"')
    );
  });

  it("C1, N-C & N-D: Calculator.tsx has no old pricing or server-only imports, guards stale responses, and uses Safari-15-safe APIs", () => {
    const calcSrc = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    expect(calcSrc).not.toMatch(/estimateMission|capacityForPoints|computePublicCalculatorQuote|calculatorPricing|pricingPage/);
    expect(calcSrc).not.toMatch(/calculator\/math|calculator\/rates|examples\.json/);
    expect(calcSrc).toContain("priceSeqRef");
    expect(calcSrc).toContain("controller.abort()");
    expect(calcSrc).not.toMatch(/AbortSignal\s*\.\s*(?:any|timeout)|Object\.hasOwn|structuredClone|\.at\(|replaceAll|findLast|toSorted|toReversed|Intl\./);
  });
});
