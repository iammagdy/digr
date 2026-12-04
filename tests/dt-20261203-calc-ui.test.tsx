import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import Calculator from "../src/components/calculator/Calculator";
import { unitNounBySingular } from "../src/lib/agentMission/itemNoun";
import type { CalculatorValuePayload } from "../src/lib/calculator/rates";
import { CATALOG_EMPTY } from "../src/lib/calculator/copy";

const FIXTURE_RATES: CalculatorValuePayload = {
  cv: 0.1,
  minTopupPoints: 1000,
  capPoints: 25000,
  ceilingRows: 5000,
  rows: [
    { id: "news", labelAr: "أخبار", scopeAr: "من نتايج البحث عن موضوع", noun: unitNounBySingular("خبر")! },
    { id: "companies", labelAr: "شركات", scopeAr: "ببياناتها المتاحة", noun: unitNounBySingular("شركة")! },
    { id: "facebook-posts", labelAr: "بوستات فيسبوك", scopeAr: "من صفحة فيسبوك معروفة", noun: unitNounBySingular("منشور")! },
    { id: "youtube-comments", labelAr: "كومنتات يوتيوب", scopeAr: "على فيديو يوتيوب معيّن", noun: unitNounBySingular("تعليق")! },
    { id: "tiktok-comments", labelAr: "كومنتات تيك توك", scopeAr: "على فيديو تيك توك معيّن", noun: unitNounBySingular("تعليق")! },
    { id: "youtube-videos", labelAr: "فيديوهات يوتيوب", scopeAr: "من قناة يوتيوب", noun: unitNounBySingular("فيديو")! },
    { id: "x-posts", labelAr: "بوستات إكس", scopeAr: "عن موضوع", noun: unitNounBySingular("منشور")! },
    { id: "places", labelAr: "أماكن", scopeAr: "من الخرائط", noun: unitNounBySingular("مكان")! },
  ],
  presets: [
    { points: 1000, egp: 100, counts: { news: 1127, companies: 161 } },
    { points: 2500, egp: 250, counts: { news: 2970, companies: 424 } },
    { points: 5000, egp: 500, counts: { news: 5000, companies: 848 } },
    { points: 10000, egp: 1000, counts: { news: 5000, companies: 1696 } },
  ],
};

describe("DT-20261203-calc-ui (P0 footer, P1 skeletons + Eastern digits, P2 layout + NBSP)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("react");
  });

  it("P0: SiteFrame wraps children in flex shrink-0 grow flex-col before InnerFooter without touching AppShell", () => {
    const src = readFileSync("src/components/app/SiteFrame.tsx", "utf8");
    expect(src).toContain('<div className="flex shrink-0 grow flex-col">{children}</div>');
    expect(src).toContain("<InnerFooter />");
  });

  it("P1 skeletons (§1): first load renders aria-busy result skeleton, 8 row skeletons, reduced-motion, and sr-only status", () => {
    const html = renderToStaticMarkup(createElement(Calculator));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-testid="calculator-skeleton"');
    expect(html).toContain("motion-reduce:animate-none");
    expect(html).toContain('<span class="sr-only">جارٍ تحميل الأسعار</span>');
    expect(html).not.toContain("جارٍ تحميل الأسعار…");

    const rowSkeletonMatches = html.match(/data-testid="calculator-row-skeleton"/g) ?? [];
    expect(rowSkeletonMatches).toHaveLength(8);
  });

  it("P1 skeletons (§1C): target mode pending renders skeleton without bare '...'", async () => {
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
          // 0=mode, 10=targetPending
          if (myIdx === 0) return ["target", () => {}];
          if (myIdx === 10) return [true, () => {}];
          return [init, () => {}];
        },
      };
    });
    const { default: MockedCalc } = await import("../src/components/calculator/Calculator");
    const { renderToStaticMarkup: render } = await import("react-dom/server");
    const html = render(createElement(MockedCalc, { initialRates: FIXTURE_RATES }));
    expect(html).toContain('data-testid="calculator-skeleton"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain(">...</p>");
    expect(html).not.toContain(">...<");
    expect(html).toContain('data-testid="calculator-target-kinds"');
    expect(html).toContain("grid grid-cols-2 gap-2 min-[640px]:grid-cols-4");
  });

  it("P1 Eastern digits: budget and target inputs default to Eastern Arabic digits; the budget box has inputMode=decimal, the count box numeric", async () => {
    const budgetHtml = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES }));
    expect(budgetHtml).toContain('value="١٠٠"');
    // DT-20261204: the budget box takes decimals, so a phone shows the keypad with a decimal mark; the count box (whole numbers, target mode) stays numeric
    expect(budgetHtml).toContain('inputMode="decimal"');
    expect(budgetHtml).not.toContain('inputMode="numeric"');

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
          if (myIdx === 0) return ["target", () => {}];
          return [init, () => {}];
        },
      };
    });
    const { default: MockedCalc } = await import("../src/components/calculator/Calculator");
    const { renderToStaticMarkup: render } = await import("react-dom/server");
    const targetHtml = render(createElement(MockedCalc, { initialRates: FIXTURE_RATES }));
    expect(targetHtml).toContain('id="calc-target-count"');
    expect(targetHtml).toContain('value="٢٠"');
    expect(targetHtml).toContain('inputMode="numeric"');
  });

  it("P2 layout & spacing (§2, §3, §4): suffix inside border, 2x4/4x2 chip grid, colon space, and NBSP", () => {
    const html = renderToStaticMarkup(createElement(Calculator, { initialRates: FIXTURE_RATES }));
    expect(html).toContain("focus-within:border-ac");
    expect(html).toContain('data-testid="calculator-chips"');
    expect(html).toContain("grid grid-cols-2 gap-2 min-[560px]:grid-cols-4");
    expect(html).toContain(`١٠٠\u00A0جنيه`);
    expect(html).toContain(`النقطة = ٠٫١\u00A0جنيه`);
    expect(html).toContain(`أقصى حد للطلب الواحد: ٢٥٬٠٠٠\u00A0نقطة · ٢٬٥٠٠\u00A0جنيه.`);
    expect(html).not.toContain("أقل طلب يُحسب");
    expect(html).not.toContain(CATALOG_EMPTY);
  });
});
