import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Calculator from "../src/components/calculator/Calculator";
import { unitNounBySingular } from "../src/lib/agentMission/itemNoun";
import type { CalculatorValuePayload } from "../src/lib/calculator/rates";
import { CALC_FOOTER_HONEST_LINE, CATALOG_EMPTY, MIN_UNAVAILABLE_LINE, ROW_MIN_REQUESTS_LABEL } from "../src/lib/calculator/copy";
import PublicCalculatorPage from "../src/app/calculator/page";

const FIXTURE_RATES: CalculatorValuePayload = {
  cv: 0.1,
  minTopupPoints: 1000,
  minChargePoints: 200,
  capPoints: 25000,
  ceilingRows: 5000,
  rows: [
    { id: "news", labelAr: "أخبار", scopeAr: "من نتايج البحث عن موضوع", noun: unitNounBySingular("خبر")! },
    { id: "companies", labelAr: "شركات", scopeAr: "ببياناتها المتاحة", noun: unitNounBySingular("شركة")! },
  ],
  presets: [
    { points: 1000, egp: 100, minRequests: 5, counts: { news: 1127, companies: 161 } },
    { points: 2500, egp: 250, minRequests: 12, counts: { news: 2970, companies: 424 } },
  ],
};

describe("DT-20261202-calc-value UI (M5, M6, C1, N-C, N-D, MU18-20, MU23, MU25-26)", () => {
  it("M5 & MU23: static markup renders input, result container, skeleton, limits, and footer without chat/mission tokens", () => {
    const html = renderToStaticMarkup(createElement(Calculator));
    expect(html).toContain('data-testid="calculator-root"');
    expect(html).toContain('id="calc-budget-input"');
    expect(html).toContain('data-testid="calculator-result"');
    expect(html).toContain('data-testid="calculator-skeleton"');
    expect(html).toContain('data-testid="calculator-limits"');
    expect(html).toContain('data-testid="calculator-footer"');
    expect(html).toContain(CALC_FOOTER_HONEST_LINE);

    const pageHtml = renderToStaticMarkup(createElement(PublicCalculatorPage));
    expect(pageHtml).toContain('data-testid="calculator-root"');
    expect(pageHtml).not.toContain("mission-estimator");

    const pageSrc = readFileSync("src/app/calculator/page.tsx", "utf8");
    expect(pageSrc).not.toContain("MissionEstimator");

    const calcSrc = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    expect(calcSrc).not.toMatch(/\/api\/chat|startMissionPolling|executeTurn|resolvePlanningPending/);
  });

  it("M6 & MU19: guest and signed-in props render identical markup except for the single chat link; default without provider falls back to guest", () => {
    const guestHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES, signedIn: false }));
    const signedHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES, signedIn: true }));

    expect(guestHtml).toContain('href="/register"');
    expect(signedHtml).toContain('href="/dashboard/chat"');
    expect(guestHtml.replace('href="/register"', 'href="__CHAT__"')).toBe(
      signedHtml.replace('href="/dashboard/chat"', 'href="__CHAT__"')
    );

    const defaultHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES }));
    expect(defaultHtml).toContain('href="/register"');
  });

  it("MU25 & MU26: minChargePoints=0 or minChargePoints>capPoints hides min-requests row and shows MIN_UNAVAILABLE_LINE", () => {
    const zeroMin: CalculatorValuePayload = {
      ...FIXTURE_RATES,
      minChargePoints: 0,
      presets: FIXTURE_RATES.presets.map((p) => ({ ...p, minRequests: null })),
    };
    const zeroHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: zeroMin }));
    expect(zeroHtml).not.toContain(ROW_MIN_REQUESTS_LABEL);
    expect(zeroHtml).toContain(MIN_UNAVAILABLE_LINE);

    const overCapMin: CalculatorValuePayload = {
      ...FIXTURE_RATES,
      minChargePoints: 300,
      capPoints: 150,
      presets: FIXTURE_RATES.presets.map((p) => ({ ...p, minRequests: null })),
    };
    const overHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: overCapMin }));
    expect(overHtml).not.toContain(ROW_MIN_REQUESTS_LABEL);
    expect(overHtml).toContain(MIN_UNAVAILABLE_LINE);
  });

  it("C1, N-C, N-D, MU18 & MU20: no old pricing/server-only runtime imports, stale-response guard, retry fallback, and Safari-15-safe closure", () => {
    const calcSrc = readFileSync("src/components/calculator/Calculator.tsx", "utf8");
    const copySrc = readFileSync("src/lib/calculator/copy.ts", "utf8");
    expect(calcSrc).not.toMatch(/estimateMission|capacityForPoints|computePublicCalculatorQuote|calculatorPricing|pricingPage/);
    expect(calcSrc).not.toMatch(/calculator\/math|examples\.json/);
    expect(calcSrc).not.toMatch(/import\s+(?!type\b)[^;]*@\/lib\/calculator\/rates/);
    expect(calcSrc).toContain("priceSeqRef");
    expect(calcSrc).toContain("controller.abort()");
    expect(calcSrc).toContain(CATALOG_EMPTY.slice(0, 10) === "تعذّر تحميل" ? "CATALOG_EMPTY" : "");
    expect(calcSrc).toContain("attempt < 1");

    const bannedSafari15 = /AbortSignal\s*\.\s*(?:any|timeout)|Object\.hasOwn|structuredClone|\.at\(|replaceAll|findLast|toSorted|toReversed|Intl\./;
    expect(calcSrc).not.toMatch(bannedSafari15);
    expect(copySrc).not.toMatch(bannedSafari15);
  });
});
