import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { withoutJsonLd } from "./helpers/withoutJsonLd";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: any) => createElement("a", { href, ...rest }, children) }));

import PricingPage from "../src/app/pricing/page";
import { CAPACITY_AMOUNTS_EGP, PRICING_FAQ_AR, buildPriceRows, capacityForAmount, capacityLineAr, pointsForAmountEgp } from "../src/lib/pricingPage";
import { computePublicCalculatorQuote } from "../src/lib/calculatorPricing";
import { volumeForPointsCap } from "../src/lib/pointsCap";
import { FAILURE_STATE_AR } from "../src/lib/publicCopy";
import { DEFAULT_CREDIT_VALUE_EGP } from "../src/lib/creditValue";
import { formatAr } from "../src/lib/arabicDigits";
import { topupReviewSentenceAr } from "../src/lib/topupConfig";
import { checkCustomerText } from "../src/lib/agentMission/text";

type JsdomInstance = { window: { document: Document; close(): void } };

/** The rendered pricing page as a real DOM, so the new section is checked by its structure. */
const parseDom = (markup: string): Document => {
  const req = createRequire(import.meta.url);
  const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
  return new JSDOM(markup).window.document;
};

const html = renderToStaticMarkup(createElement(PricingPage));
const text = withoutJsonLd(html).replace(/<[^>]+>/g, " ");

describe("the pricing page", () => {
  it("lists a price per type taken from the shared pricing function", () => {
    const rows = buildPriceRows();
    expect(rows.length).toBeGreaterThanOrEqual(6);
    const youtube = rows.find((row) => row.id === "youtube-comments")!;
    expect(youtube.unitPricePoints).toBe(computePublicCalculatorQuote("social-youtube-comments", 1, 1).unitPricePoints);
    expect(html).not.toContain('data-testid="price-table"');
    expect(html).toContain('href="/calculator"');
  });

  it("a capacity is what the amount DELIVERS at the real unit price (no reserve buffer), never above the amount", () => {
    for (const amount of CAPACITY_AMOUNTS_EGP) {
      const points = pointsForAmountEgp(amount);
      expect(points).toBe(amount * 10);
      for (const row of buildPriceRows()) {
        const records = capacityForAmount(amount).find((line) => line.id === row.id)!.records;
        expect(records).toBe(volumeForPointsCap(points, row.unitPricePoints, 0));
        expect(Math.ceil(records * row.unitPricePoints)).toBeLessThanOrEqual(points);
        expect(Math.ceil((records + 1) * row.unitPricePoints)).toBeGreaterThan(points);
      }
    }
  });

  it("every capacity is worded «حتى حوالي» and a too-small amount says so plainly", () => {
    expect(capacityLineAr({ id: "x", labelAr: "x", unitLabelAr: "تعليق", records: 12 })).toBe("حتى حوالي ١٢ تعليق");
    expect(capacityLineAr({ id: "x", labelAr: "x", unitLabelAr: "تعليق", records: 0 })).toBe("لا يكفي لسجل واحد");
    expect(html).not.toContain('data-testid="capacity-table"');
  });

  it("explains when money is taken, the failure state, the one-job limit and the honest limits", () => {
    const faq = PRICING_FAQ_AR.map(([q, a]) => `${q} ${a}`).join(" ");
    expect(faq).toContain("لا يُخصم شيء أثناء المحادثة");
    expect(faq).toContain(FAILURE_STATE_AR);
    expect(FAILURE_STATE_AR).toContain("لم يُخصم أي رصيد");
    expect(faq).toContain("تراجع العدد المناسب من الخطة قبل الموافقة");
    expect(text).toContain("حدود نذكرها بصراحة");
    expect(html).toContain('href="/calculator"');
    expect(html).toContain('href="/register"');
  });

  it("is Arabic only: no digits, vendor names, dollars, «100%» or technical words", () => {
    expect(text).not.toMatch(/[0-9]|undefined|null|NaN|USD|\$|treg|scrapecreators|tikhub|serpapi|openai|anthropic|100\s*%/i);
    expect(text).not.toMatch(/endpoint|API|JSON/);
  });

  it("does not advertise bundles, bonuses or referral rewards (those wait for the owner's approval)", () => {
    expect(text).not.toMatch(/باقة|باقات|بونص|مكافأة|هدية|إحالة|خصم على الشحن|رصيد إضافي|عرض خاص/);
  });

  it("is linked from the header, the footer and the sitemap", () => {
    expect(readFileSync("src/components/landing/GlassHeader.tsx", "utf8")).toContain('href="/pricing"');
    expect(readFileSync("src/components/landing/Sections.tsx", "utf8")).toContain('href="/pricing"');
    expect(readFileSync("src/app/sitemap.ts", "utf8")).toContain("/pricing");
  });

  it("says what one point is worth and how to top up, between the limits and the FAQ", () => {
    const doc = parseDom(html);
    const sections = doc.querySelectorAll('section[aria-labelledby="points-title"]');
    expect(sections).toHaveLength(1);
    const section = sections[0];

    const heading = section.querySelector("h2")?.textContent ?? "";
    expect(heading).toBe("النقاط والشحن");

    const paragraphs = Array.from(section.querySelectorAll("p")).map((node) => node.textContent ?? "");
    expect(paragraphs[0]).toBe(`النقطة الواحدة = ${formatAr(DEFAULT_CREDIT_VALUE_EGP, 2)} جنيه`);
    expect(paragraphs[1]).toBe("اشحن رصيدك من محفظتك في ثلاث خطوات:");
    expect(paragraphs[2]).toBe(topupReviewSentenceAr());

    const steps = Array.from(section.querySelectorAll("ol > li")).map((node) => (node.textContent ?? "").replace(/^—\s*/, "").trim());
    expect(steps).toEqual([
      "اختر عدد النقاط الذي تريده.",
      "حوّل المبلغ من تطبيق إنستاباي إلى عنوان الدفع الذي يظهر لك.",
      "ارفع صورة الإيصال وأرسل الطلب، وتُضاف النقاط إلى محفظتك بعد الاعتماد.",
    ]);

    const link = section.querySelector('a[href="/dashboard/topup"]');
    expect(link?.textContent).toBe("اشحن رصيدك");

    // the section sits between the limits and the FAQ
    const order = Array.from(doc.querySelectorAll("section")).map((node) => node.getAttribute("aria-labelledby"));
    expect(order.indexOf("points-title")).toBe(order.indexOf("limits-title") + 1);
    expect(order.indexOf("faq-title")).toBe(order.indexOf("points-title") + 1);

    // the calculator and the registration links are untouched
    expect(html).toContain('href="/calculator"');
    expect(html).toContain('href="/register"');

    // no instant credit, and no payment address on a public page
    expect(text).not.toMatch(/فورًا|فوراً|فوري|لحظي/);
    expect(text).not.toMatch(/ipn\.eg|instapay|@/i);

    // the amount comes from the shared setting, it is never typed in
    const source = readFileSync("src/app/pricing/page.tsx", "utf8");
    const sectionSource = source.slice(source.indexOf('aria-labelledby="points-title"'), source.indexOf('aria-labelledby="faq-title"'));
    expect(sectionSource.replace(/\s+/g, " ")).toContain("formatAr(DEFAULT_CREDIT_VALUE_EGP, 2)");
    expect(sectionSource.replace(/\s+/g, " ")).toContain("topupReviewSentenceAr()");
    expect(sectionSource).not.toContain("٠٫١٠");

    // every new visible line passes the customer-text guard on its own
    for (const line of [heading, ...paragraphs, ...steps, "اشحن رصيدك"]) {
      expect(checkCustomerText(line).issues, line.slice(0, 30)).toEqual([]);
    }
  });
});
