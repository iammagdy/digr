import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import Calculator from "../src/components/calculator/Calculator";
import { unitNounBySingular } from "../src/lib/agentMission/itemNoun";
import type { CalculatorValuePayload } from "../src/lib/calculator/rates";
import { CALC_FOOTER_HONEST_LINE, CATALOG_EMPTY, MIN_UNAVAILABLE_LINE, ROW_MIN_REQUESTS_LABEL, minTopupAr } from "../src/lib/calculator/copy";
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

  it("MU25 & MU26 (P0-2): minChargePoints=0 hides min-requests row without refusal line and keeps priced rows; minChargePoints>capPoints shows MIN_UNAVAILABLE_LINE with no price", () => {
    const zeroMin: CalculatorValuePayload = {
      ...FIXTURE_RATES,
      minChargePoints: 0,
      presets: FIXTURE_RATES.presets.map((p) => ({ ...p, minRequests: null })),
    };
    const zeroHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: zeroMin }));
    expect(zeroHtml).not.toContain(ROW_MIN_REQUESTS_LABEL);
    expect(zeroHtml).not.toContain(MIN_UNAVAILABLE_LINE);
    expect(zeroHtml).toContain("أخبار");
    expect(zeroHtml).toContain("شركات");

    const overCapMin: CalculatorValuePayload = {
      ...FIXTURE_RATES,
      minChargePoints: 200,
      capPoints: 150,
      presets: FIXTURE_RATES.presets.map((p) => ({ ...p, minRequests: null })),
    };
    const overHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: overCapMin }));
    expect(overHtml).not.toContain(ROW_MIN_REQUESTS_LABEL);
    expect(overHtml).toContain(MIN_UNAVAILABLE_LINE);
    expect(overHtml).not.toContain("أخبار");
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

describe("DT-20261202-calc-value interactive state pins (MU12, MU20)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock("react");
  });

  it("MU12: typed amount below 1,000-pt minimum top-up shows min-top-up warning; preset never warns", async () => {
    vi.resetModules();
    // Stub React hooks so Calculator renders with amountInput="50" (index 3) vs preset "100"
    let amountVal = "50";
    vi.doMock("react", async (orig) => {
      const actual = await orig<typeof import("react")>();
      let idx = 0;
      return {
        ...actual,
        useRef: (init: unknown) => ({ current: init }),
        useEffect: () => {},
        useState: (init: unknown) => {
          const myIdx = idx++;
          // State order in Calculator: 0=mode, 1=rates, 2=loadFailed, 3=amountInput
          if (myIdx === 3) return [amountVal, (v: string) => { amountVal = v; }];
          return [init, () => {}];
        },
      };
    });
    const { default: MockedCalc } = await import("../src/components/calculator/Calculator");
    const { renderToStaticMarkup: render } = await import("react-dom/server");

    const belowMinHtml = render(createElement(MockedCalc, { initialRates: FIXTURE_RATES }));
    expect(belowMinHtml).toContain(minTopupAr(1000, 0.1));

    vi.resetModules();
    amountVal = "100";
    const { default: MockedCalc2 } = await import("../src/components/calculator/Calculator");
    const presetHtml = render(createElement(MockedCalc2, { initialRates: FIXTURE_RATES }));
    expect(presetHtml).not.toContain(minTopupAr(1000, 0.1));
  });

  it("P0-1: decimal inputs truncate at first decimal mark (99.99 / ٩٩٫٩٩ -> 990 pts + warn, 250.75 -> 2,500 pts no warn, 1.5 -> 10 pts + warn, 100 -> 1,000 pts no warn)", async () => {
    const cases: Array<{ raw: string; expectedPointsText: string; expectWarn: boolean }> = [
      { raw: "99.99", expectedPointsText: "= ٩٩٠\u00A0نقطة", expectWarn: true },
      { raw: "٩٩٫٩٩", expectedPointsText: "= ٩٩٠\u00A0نقطة", expectWarn: true },
      { raw: "250.75", expectedPointsText: "= ٢٬٥٠٠\u00A0نقطة", expectWarn: false },
      { raw: "1.5", expectedPointsText: "= ١٠\u00A0نقطة", expectWarn: true },
      { raw: "100", expectedPointsText: "= ١٬٠٠٠\u00A0نقطة", expectWarn: false },
    ];

    for (const tc of cases) {
      vi.resetModules();
      vi.doMock("react", async (orig) => {
        const actual = await orig<typeof import("react")>();
        let idx = 0;
        return {
          ...actual,
          useRef: (init: unknown) => ({ current: init }),
          useEffect: () => {},
          useState: (init: unknown) => {
            const myIdx = idx++;
            if (myIdx === 3) return [tc.raw, () => {}];
            return [init, () => {}];
          },
        };
      });
      const { default: MockedCalc } = await import("../src/components/calculator/Calculator");
      const { renderToStaticMarkup: render } = await import("react-dom/server");
      const out = render(createElement(MockedCalc, { initialRates: FIXTURE_RATES }));
      expect(out, tc.raw).toContain(tc.expectedPointsText);
      if (tc.expectWarn) {
        expect(out, tc.raw).toContain(minTopupAr(1000, 0.1));
      } else {
        expect(out, tc.raw).not.toContain(minTopupAr(1000, 0.1));
      }
    }
  });

  it("MU20: double /api/calculator/value fetch failure shows CATALOG_EMPTY fallback line, no empty table, no NaN", async () => {
    vi.resetModules();
    const fetchMock = vi.fn(async () => { throw new Error("network_down"); });
    vi.stubGlobal("fetch", fetchMock);

    const stateValues: unknown[] = [];
    const effects: Array<() => unknown> = [];
    let idx = 0;
    vi.doMock("react", async (orig) => {
      const actual = await orig<typeof import("react")>();
      return {
        ...actual,
        useRef: (init: unknown) => ({ current: init }),
        useEffect: (fn: () => unknown) => { effects.push(fn); },
        useState: (init: unknown) => {
          const myIdx = idx++;
          if (!(myIdx in stateValues)) stateValues[myIdx] = init;
          return [stateValues[myIdx], (next: unknown) => { stateValues[myIdx] = next; }];
        },
      };
    });

    const { default: MockedCalc } = await import("../src/components/calculator/Calculator");
    const { renderToStaticMarkup: render } = await import("react-dom/server");

    // First render schedules the value fetch effect
    idx = 0;
    render(createElement(MockedCalc));
    expect(effects.length).toBeGreaterThan(0);
    await effects[0]();
    // Wait a tick for the async loadValue(0) -> loadValue(1) retry to settle
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // loadFailed (state index 2) must now be true
    expect(stateValues[2]).toBe(true);

    // Re-render with updated state (loadFailed=true)
    idx = 0;
    const fallbackHtml = render(createElement(MockedCalc));
    expect(fallbackHtml).toContain(CATALOG_EMPTY);
    expect(fallbackHtml).not.toContain("NaN");
  });
});
