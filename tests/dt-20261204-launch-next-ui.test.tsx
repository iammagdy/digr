import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: any) => createElement("a", { href, ...rest }, children) }));

import PricingPage from "../src/app/pricing/page";
import { AMOUNT_MAX_POINTS } from "../src/lib/calculator/amountInput";
import { BUDGET_TOO_LARGE_HINT, BUDGET_ZERO_HINT, CATALOG_EMPTY } from "../src/lib/calculator/copy";
import { unitNounBySingular } from "../src/lib/agentMission/itemNoun";
import type { CalculatorValuePayload } from "../src/lib/calculator/rates";

/**
 * The limits section only: the pricing page grew a points section between the limits and the FAQ, so the digit check
 * must look at the limits section alone (the points section shows a price on purpose).
 */
const limitsSection = (markup: string): { count: number; text: string; items: string[] } => {
  const req = createRequire(import.meta.url);
  const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => { window: { document: Document; close(): void } } };
  const dom = new JSDOM(markup);
  const doc = dom.window.document;
  const sections = Array.from(doc.querySelectorAll('section[aria-labelledby="limits-title"]'));
  const section = sections[0];
  const items = section ? Array.from(section.querySelectorAll("li")).map((li) => (li.textContent ?? "").replace(/^—\s*/, "").trim()) : [];
  const text = (section?.textContent ?? "").replace(/\s+/g, " ").trim();
  dom.window.close();
  return { count: sections.length, text, items };
};

/**
 * DT-20261204-launch-next (items 2, 3, 4a). Non-money: wording swap (meaning and numbers unchanged) and an input limit between the calculator box and the price route.
 */
const RATES = (cv: number): CalculatorValuePayload => ({
  cv,
  minTopupPoints: 1000,
  capPoints: 25000,
  ceilingRows: 5000,
  rows: [{ id: "news", labelAr: "أخبار", scopeAr: "من نتايج البحث عن موضوع", noun: unitNounBySingular("خبر")! }],
  presets: [{ points: 1000, egp: 100, counts: { news: 1127 } }, { points: 2500, egp: 250, counts: { news: 2970 } }],
});

describe("item 2: the /pricing limits list uses «نتائج», not «سجلات»", () => {
  const html = renderToStaticMarkup(createElement(PricingPage));
  const text = html.replace(/<[^>]+>/g, " ");
  it("L1 the line reads «نتائج كافية», keeps its meaning (less may arrive, pay for what arrived), and no «سجلات» is left on the page", () => {
    expect(text).toContain("قد يصلك أقل مما طلبت إن لم تتوفر نتائج كافية في المصدر، وتدفع مقابل ما وصل فقط.");
    expect(text).not.toContain("سجلات");
  });
  it("L2 counter: the other three limit lines are byte-identical and no digit was added or lost in the list", () => {
    for (const line of [
      "لو كان الحجز أعلى من الحد المتاح، افتح الخطة لمراجعة العدد المناسب.",
      "لا يوجد حد أدنى: تدفع مقابل ما يُسلَّم لك فعلًا فقط، ولا يُخصم أي رصيد إذا لم يُسلَّم شيء.",
      "نجمع من المصادر المتاحة علنًا فقط، ولا نصل إلى محتوى خاص.",
    ]) expect(text).toContain(line);
    // the limits section alone (the pricing page grew a points section after it)
    const limits = limitsSection(html);
    expect(limits.count).toBe(1);
    expect(limits.items).toHaveLength(4);
    expect(limits.items).toContain("قد يصلك أقل مما طلبت إن لم تتوفر نتائج كافية في المصدر، وتدفع مقابل ما وصل فقط.");
    expect(limits.text.length).toBeGreaterThan(100);
    expect(limits.text.match(/[0-9٠-٩]/g)).toBeNull();
  });
  it("L3 counter: a digit inside a limit is still caught, the check is about the limits section only", () => {
    const limits = limitsSection(html).text;
    expect(limits.match(/[0-9٠-٩]/g)).toBeNull();
    const withDigit = limits.replace("نجمع من المصادر المتاحة", "نجمع ٥ من المصادر المتاحة");
    expect(withDigit).not.toBe(limits);
    expect(withDigit.match(/[0-9٠-٩]/g)).not.toBeNull();
  });
});

describe("item 3: an amount the price route cannot take is refused on the screen, not sent", () => {
  const renderWith = async (raw: string, cv: number) => {
    vi.resetModules();
    vi.doMock("react", async (orig) => {
      const actual = await orig<typeof import("react")>();
      let idx = 0;
      return {
        ...actual,
        useRef: (init: unknown) => ({ current: init }),
        useEffect: () => {},
        useState: (init: unknown) => {
          const i = idx++;
          if (i === 3) return [raw, () => {}]; // amountInput (same index the older calculator tests use)
          return [init, () => {}];
        },
      };
    });
    const { default: Calc } = await import("../src/components/calculator/Calculator");
    const { renderToStaticMarkup: render } = await import("react-dom/server");
    return render(createElement(Calc, { initialRates: RATES(cv) }));
  };
  afterEach(() => { vi.doUnmock("react"); vi.resetModules(); });

  it("R1 the limit equals the price route's own limit (the route is not edited; this pins them together)", () => {
    const route = readFileSync("src/app/api/calculator/price/route.ts", "utf8");
    const m = /const MAX_PARAM_INT = ([0-9_]+);/.exec(route);
    expect(m).not.toBeNull();
    expect(AMOUNT_MAX_POINTS).toBe(Number(m![1].replace(/_/g, "")));
  });

  it.each([["1234567"], ["1000001"], ["9999999"], ["١٢٣٤٥٦٧"]])("C1 %s EGP at 0.1 per point is over the limit: the too-large line, no estimate, no «catalog could not load»", async (raw) => {
    const out = await renderWith(raw, 0.1);
    expect(out).toContain(BUDGET_TOO_LARGE_HINT);
    expect(out).not.toContain(BUDGET_ZERO_HINT);
    expect(out).not.toContain(CATALOG_EMPTY);
    expect(out).not.toMatch(/<span>= /);
  });

  it("C2 counter: exactly the limit still computes (1,000,000 EGP = 10,000,000 points), with no hint", async () => {
    const out = await renderWith("1000000", 0.1);
    expect(out).toContain("= ١٠٬٠٠٠٬٠٠٠");
    expect(out).not.toContain(BUDGET_TOO_LARGE_HINT);
    expect(out).not.toContain(BUDGET_ZERO_HINT);
  });

  it("C3 the limit is in POINTS, so it follows the credit value: at 0.2 per point 1,234,567 EGP (6,172,835 points) computes, and 2,000,001 EGP is too large", async () => {
    const ok = await renderWith("1234567", 0.2);
    expect(ok).toContain("= ٦٬١٧٢٬٨٣٥");
    expect(ok).not.toContain(BUDGET_TOO_LARGE_HINT);
    const big = await renderWith("2000001", 0.2);
    expect(big).toContain(BUDGET_TOO_LARGE_HINT);
  });

  it("C4 counter: ordinary amounts and the non-amount entries are unchanged (a preset computes; empty and letters keep the zero hint)", async () => {
    expect(await renderWith("100", 0.1)).toContain("= ١٬٠٠٠");
    for (const raw of ["", "abc", "-5", "0"]) {
      const out = await renderWith(raw, 0.1);
      expect(out, raw).toContain(BUDGET_ZERO_HINT);
      expect(out, raw).not.toContain(BUDGET_TOO_LARGE_HINT);
    }
  });
});

describe("item 4a: more than 7 whole digits with two decimal marks is malformed, not too large", () => {
  it("D1 the screen shows the zero hint for it (the too-large line is only for a well-formed amount)", async () => {
    vi.resetModules();
    vi.doMock("react", async (orig) => {
      const actual = await orig<typeof import("react")>();
      let idx = 0;
      return { ...actual, useRef: (init: unknown) => ({ current: init }), useEffect: () => {}, useState: (init: unknown) => { const i = idx++; return i === 3 ? ["12345678.1.2", () => {}] : [init, () => {}]; } };
    });
    const { default: Calc } = await import("../src/components/calculator/Calculator");
    const { renderToStaticMarkup: render } = await import("react-dom/server");
    const out = render(createElement(Calc, { initialRates: RATES(0.1) }));
    expect(out).toContain(BUDGET_ZERO_HINT);
    expect(out).not.toContain(BUDGET_TOO_LARGE_HINT);
    vi.doUnmock("react");
    vi.resetModules();
  });
});
