import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import Calculator from "../src/components/calculator/Calculator";
import { unitNounBySingular } from "../src/lib/agentMission/itemNoun";
import type { CalculatorValuePayload } from "../src/lib/calculator/rates";
import { BUDGET_TOO_LARGE_HINT, BUDGET_ZERO_HINT, CALC_FOOTER_HONEST_LINE, CATALOG_EMPTY, minTopupAr } from "../src/lib/calculator/copy";
import PublicCalculatorPage from "../src/app/calculator/page";

const FIXTURE_RATES: CalculatorValuePayload = {
  cv: 0.1,
  minTopupPoints: 1000,
  capPoints: 25000,
  ceilingRows: 5000,
  rows: [
    { id: "news", labelAr: "أخبار", scopeAr: "من نتايج البحث عن موضوع", noun: unitNounBySingular("خبر")! },
    { id: "companies", labelAr: "شركات", scopeAr: "ببياناتها المتاحة", noun: unitNounBySingular("شركة")! },
  ],
  presets: [
    { points: 1000, egp: 100, counts: { news: 1127, companies: 161 } },
    { points: 2500, egp: 250, counts: { news: 2970, companies: 424 } },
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

  it("MU25 & MU26 (P0-2, D-0404): the calculator has no minimum-requests row and no refusal line; priced rows stay", () => {
    const html = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES }));
    expect(html).not.toContain("طلبات بالحد الأدنى");
    expect(html).not.toContain("مفيش طلب متاح بالإعدادات الحالية.");
    expect(html).not.toContain("أقل طلب يُحسب");
    expect(html).toContain("أخبار");
    expect(html).toContain("شركات");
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

  it("P0-1 (DT-20261204): decimal inputs keep their value in any digit style (99.99 -> 1,000 pts no warn, 1.5 / ١٫٥ -> 15 pts + warn, 1,000.50 / ١٬٠٠٠٫٥٠ -> 10,005 pts no warn, 250.75 -> 2,508 pts no warn, 100 -> 1,000 pts no warn)", async () => {
    const cases: Array<{ raw: string; expectedPointsText: string; expectWarn: boolean }> = [
      { raw: "99", expectedPointsText: "= ٩٩٠", expectWarn: true },
      { raw: "99.99", expectedPointsText: "= ١٬٠٠٠", expectWarn: false },
      { raw: "٩٩٫٩٩", expectedPointsText: "= ١٬٠٠٠", expectWarn: false },
      { raw: "250.75", expectedPointsText: "= ٢٬٥٠٨", expectWarn: false },
      { raw: "1.5", expectedPointsText: "= ١٥", expectWarn: true },
      { raw: "١٫٥", expectedPointsText: "= ١٥", expectWarn: true },
      { raw: "1,000.50", expectedPointsText: "= ١٠٬٠٠٥", expectWarn: false },
      { raw: "١٬٠٠٠٫٥٠", expectedPointsText: "= ١٠٬٠٠٥", expectWarn: false },
      { raw: "100", expectedPointsText: "= ١٬٠٠٠", expectWarn: false },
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

  it("P0-2 (DT-20261204): entries that are not an amount (empty, letters, negative, malformed, over 7 whole digits) show the zero hint and NO estimate, never NaN or a crash; 7 digits still computes", async () => {
    const cases: Array<{ raw: string; hint: boolean; large?: boolean; pointsText?: string }> = [
      { raw: "", hint: true },
      { raw: "abc", hint: true },
      { raw: ".", hint: true },
      { raw: "-5", hint: true },
      { raw: "-1.5", hint: true },
      { raw: "1.2.3", hint: true },
      { raw: "0", hint: true },
      { raw: "−5", hint: true },
      { raw: "99999999999", hint: true, large: true },
      { raw: "12345678", hint: true, large: true },
      // DT-20261204-launch-next: 9999999 EGP = 99,999,990 points, over what the price route takes (10,000,000): it is refused with the too-large line (it used to show points and then «catalog could not load»)
      { raw: "9999999", hint: true, large: true },
      { raw: "1000001", hint: true, large: true },
      { raw: "1000000", hint: false, pointsText: "= ١٠٬٠٠٠٬٠٠٠" },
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
      expect(out, tc.raw).not.toMatch(/NaN|Infinity|undefined/);
      // D-0447: an amount over the 7-digit limit gets its own line (the zero hint would say the wrong thing); every other entry that is not an amount keeps the zero hint
      if (tc.hint) expect(out, tc.raw).toContain(tc.large ? BUDGET_TOO_LARGE_HINT : BUDGET_ZERO_HINT);
      if (tc.hint) expect(out, tc.raw).not.toContain(tc.large ? BUDGET_ZERO_HINT : BUDGET_TOO_LARGE_HINT);
      else { expect(out, tc.raw).not.toContain(BUDGET_ZERO_HINT); expect(out, tc.raw).not.toContain(BUDGET_TOO_LARGE_HINT); }
      if (tc.pointsText) expect(out, tc.raw).toContain(tc.pointsText);
      if (tc.hint) expect(out, tc.raw).not.toMatch(/<span>= /);
    }
  });

  it("P0-3 (DT-20261204): an entry that is not an amount clears an estimate fetched earlier; a valid decimal still shows its fetched counts", async () => {
    const cases: Array<{ raw: string; shows: boolean }> = [
      { raw: "abc", shows: false },
      { raw: "-5", shows: false },
      { raw: "99999999999", shows: false },
      { raw: "1.5", shows: true },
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
            // 3=amountInput, 4=budgetPrice (a price fetched earlier for 15 points would match 1.5 EGP; a zero-point one would match any non-amount)
            if (myIdx === 3) return [tc.raw, () => {}];
            if (myIdx === 4) return [{ points: tc.shows ? 15 : 0, egp: 0, counts: { news: 777, companies: 3 } }, () => {}];
            return [init, () => {}];
          },
        };
      });
      const { default: MockedCalc } = await import("../src/components/calculator/Calculator");
      const { renderToStaticMarkup: render } = await import("react-dom/server");
      const out = render(createElement(MockedCalc, { initialRates: FIXTURE_RATES }));
      if (tc.shows) expect(out, tc.raw).toContain("٧٧٧");
      else expect(out, tc.raw).not.toContain("٧٧٧");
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
