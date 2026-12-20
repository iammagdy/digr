import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { withoutJsonLd } from "./helpers/withoutJsonLd";

vi.mock("next/font/local", () => ({
  default: () => ({ variable: "--font-stub", className: "font-stub" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/contact",
  useSearchParams: () => new URLSearchParams(),
}));

import HomePage from "../src/app/page";
import ServicesCatalogPage from "../src/app/services/page";
import PlatformServicesPage from "../src/app/services/[platform]/page";
import SegmentPage from "../src/app/for/[segment]/page";
import PricingPage from "../src/app/pricing/page";
import HelpPage from "../src/app/help/page";
import CalculatorPage from "../src/app/calculator/page";
import ContactLayout from "../src/app/contact/layout";
import ContactForm from "../src/app/contact/ContactForm";
import TermsPage from "../src/app/legal/terms/page";
import PrivacyPage from "../src/app/legal/privacy/page";
import RefundsPage from "../src/app/legal/refunds/page";
import AcceptableUsePage from "../src/app/legal/acceptable-use/page";
import CookiesPage from "../src/app/legal/cookies/page";
import { ThemeProvider } from "../src/lib/theme";
import { AuthProvider } from "../src/hooks/useUser";
import { InnerFooter } from "../src/components/layout/InnerFooter";
import { getPlatformEntries } from "../src/lib/servicesCatalogView";
import { SEGMENTS } from "../src/lib/segments";
import { PRICING_FAQ_AR } from "../src/lib/pricingPage";
import { HELP_SECTIONS } from "../src/lib/helpContent";
import { PLATFORM_GUIDE } from "../src/functions/shared/platformGuide";

type JsdomInstance = { window: { document: Document; close(): void } };
const loadDom = (html: string): JsdomInstance => {
  const req = createRequire(import.meta.url);
  const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
  return new JSDOM(html);
};

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

function extractJsonLd(html: string): { nodes: Record<string, unknown>[]; rawScripts: string[] } {
  const dom = loadDom(html);
  try {
    const scripts = Array.from(
      dom.window.document.querySelectorAll('script[type="application/ld+json"]')
    );
    const rawScripts = scripts.map((s) => s.textContent ?? "");
    const parsed = rawScripts.map((raw) => JSON.parse(raw) as { "@context": string; "@graph": Record<string, unknown>[] });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]["@context"]).toBe("https://schema.org");
    return { nodes: parsed[0]["@graph"], rawScripts };
  } finally {
    dom.window.close();
  }
}

describe("E2E4 · P01 withoutJsonLd isolation", () => {
  it("strips only script[type='application/ld+json'] and preserves other scripts, escaped text, and visible probes", () => {
    const sample =
      '<div>LatinProbe 7</div>' +
      '<script type="text/plain">{"@type":"Fake"}</script>' +
      '<script data-type="application/ld+json">{"keep":true}</script>' +
      '<script id="a" type="application/ld+json">{"@type":"Service","position":1}</script>' +
      '<span>&lt;script type="application/ld+json"&gt;</span>' +
      '<script type="application/ld+json" data-x="1">{"@type":"WebSite"}</script>';
    const stripped = withoutJsonLd(sample);
    expect(stripped).toContain("LatinProbe");
    expect(stripped).toContain("7");
    expect(stripped).toContain('type="text/plain"');
    expect(stripped).toContain('data-type="application/ld+json"');
    expect(stripped).toContain('&lt;script type="application/ld+json"&gt;');
    expect(stripped).not.toContain('"@type":"Service"');
    expect(stripped).not.toContain('"@type":"WebSite"');
  });
});

describe("E2E4 · P15 structured data graphs on live server renders", () => {
  it("Home page has Organization + WebSite, no BreadcrumbList, no FAQPage, no logo", () => {
    const html = renderToStaticMarkup(
      createElement(ThemeProvider, null, createElement(AuthProvider, null, createElement(HomePage)))
    );
    const { nodes } = extractJsonLd(html);
    expect(nodes).toEqual([
      { "@type": "Organization", name: "ديجر", url: "https://diger.tech/" },
      { "@type": "WebSite", name: "ديجر", url: "https://diger.tech/", inLanguage: "ar" },
    ]);
  });

  it("Services catalog page has BreadcrumbList + CollectionPage + Service matching DOM H1 and product description", () => {
    const html = renderToStaticMarkup(createElement(Fragment, null, createElement(ServicesCatalogPage), createElement(InnerFooter)));
    const dom = loadDom(html);
    try {
      const doc = dom.window.document;
      const h1 = norm(doc.querySelector("h1")?.textContent);
      const firstP = norm(doc.querySelector("header p")?.textContent);
      expect(firstP).toBe(PLATFORM_GUIDE.product.descriptionAr);
      const { nodes } = extractJsonLd(html);
      expect(nodes).toEqual([
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: h1, item: "https://diger.tech/services" },
          ],
        },
        { "@type": "CollectionPage", name: h1, url: "https://diger.tech/services", description: firstP },
        { "@type": "Service", name: h1, url: "https://diger.tech/services", description: firstP },
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("Platform page has BreadcrumbList (with sector fragment) + Service matching DOM", async () => {
    const { platform, sector } = getPlatformEntries()[0]!;
    const html = renderToStaticMarkup(await PlatformServicesPage({ params: Promise.resolve({ platform: platform.slug }) }));
    const dom = loadDom(html);
    try {
      const doc = dom.window.document;
      const h1 = norm(doc.querySelector("h1")?.textContent);
      const { nodes } = extractJsonLd(html);
      expect(nodes).toEqual([
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "خدماتنا", item: "https://diger.tech/services" },
            { "@type": "ListItem", position: 2, name: sector.nameAr, item: `https://diger.tech/services#${sector.id}` },
            { "@type": "ListItem", position: 3, name: h1, item: `https://diger.tech/services/${platform.slug}` },
          ],
        },
        {
          "@type": "Service",
          name: platform.nameAr,
          url: `https://diger.tech/services/${platform.slug}`,
          description: platform.descAr,
          serviceType: sector.nameAr,
        },
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("Pricing page has BreadcrumbList + FAQPage with exact 5 questions from PRICING_FAQ_AR and DOM", () => {
    const html = renderToStaticMarkup(createElement(Fragment, null, createElement(PricingPage), createElement(InnerFooter)));
    const dom = loadDom(html);
    try {
      const doc = dom.window.document;
      const h1 = norm(doc.querySelector("h1")?.textContent);
      const faqSection = doc.querySelector('section[aria-labelledby="faq-title"]')!;
      const qs = Array.from(faqSection.querySelectorAll("h3")).map((n) => norm(n.textContent));
      const ans = Array.from(faqSection.querySelectorAll("p")).map((n) => norm(n.textContent));
      expect(qs).toHaveLength(5);
      expect(PRICING_FAQ_AR).toHaveLength(5);
      const { nodes } = extractJsonLd(html);
      expect(nodes).toEqual([
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: h1, item: "https://diger.tech/pricing" },
          ],
        },
        {
          "@type": "FAQPage",
          mainEntity: qs.map((q, i) => ({
            "@type": "Question",
            name: q,
            acceptedAnswer: { "@type": "Answer", text: ans[i] },
          })),
        },
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("Help page has BreadcrumbList + FAQPage with exact 5 sections from HELP_SECTIONS and DOM", () => {
    const html = renderToStaticMarkup(createElement(Fragment, null, createElement(HelpPage), createElement(InnerFooter)));
    const dom = loadDom(html);
    try {
      const doc = dom.window.document;
      const h1 = norm(doc.querySelector("h1")?.textContent);
      const sections = Array.from(doc.querySelectorAll("main section, article section, section")).filter(
        (s) => s.querySelector("h2") && s.getAttribute("data-testid") !== "help-support"
      );
      expect(sections).toHaveLength(5);
      expect(HELP_SECTIONS).toHaveLength(5);
      const pairs = sections.map((s) => [
        norm(s.querySelector("h2")?.textContent),
        Array.from(s.querySelectorAll(":scope > p, :scope > div > p")).map((p) => norm(p.textContent)).join(" "),
      ]);
      const { nodes } = extractJsonLd(html);
      expect(nodes).toEqual([
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: h1, item: "https://diger.tech/help" },
          ],
        },
        {
          "@type": "FAQPage",
          mainEntity: pairs.map(([q, a]) => ({
            "@type": "Question",
            name: q,
            acceptedAnswer: { "@type": "Answer", text: a },
          })),
        },
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("Calculator page renders intro, 2 lines with links to /pricing and /help, no middle line, and WebPage schema", () => {
    const html = renderToStaticMarkup(createElement(Fragment, null, createElement(CalculatorPage), createElement(InnerFooter)));
    const dom = loadDom(html);
    try {
      const doc = dom.window.document;
      const h1 = norm(doc.querySelector("h1")?.textContent);
      expect(h1).toBe("حاسبة التكلفة");
      const body = norm(doc.body.textContent);
      expect(body).toContain("الحاسبة لها وضعان: «معايا كام؟» فتكتب مبلغًا بالجنيه وتشوف كم نتيجة يشتريه لكل نوع بيانات، و«عايز كام؟» فتختر النوع والعدد وتشوف النقاط والجنيه.");
      expect(body).toContain("— الأرقام محسوبة بنفس معادلة السعر على طلبات حقيقية، والسعر النهائي لطلبك يظهر في الخطة قبل الموافقة، وتدفع فقط مقابل ما وصلك.");
      expect(body).toContain("— راجع صفحة الأسعار ومركز المساعدة لو محتاج تفسيرًا للسعر.");
      expect(doc.querySelector('a[href="/pricing"]')?.textContent).toBe("الأسعار");
      expect(doc.querySelector('a[href="/help"]')?.textContent).toBe("مركز المساعدة");
      expect(doc.querySelector("#calc-budget-input")).not.toBeNull();
      const { nodes } = extractJsonLd(html);
      expect(nodes).toEqual([
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: h1, item: "https://diger.tech/calculator" },
          ],
        },
        { "@type": "WebPage", name: h1, url: "https://diger.tech/calculator" },
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("Segment and Legal pages have BreadcrumbList + WebPage matching H1", async () => {
    for (const seg of SEGMENTS) {
      const html = renderToStaticMarkup(await SegmentPage({ params: Promise.resolve({ segment: seg.slug }) }));
      const dom = loadDom(html);
      try {
        const h1 = norm(dom.window.document.querySelector("h1")?.textContent);
        const { nodes } = extractJsonLd(html);
        expect(nodes).toEqual([
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
              { "@type": "ListItem", position: 2, name: h1, item: `https://diger.tech/for/${seg.slug}` },
            ],
          },
          { "@type": "WebPage", name: h1, url: `https://diger.tech/for/${seg.slug}` },
        ]);
      } finally {
        dom.window.close();
      }
    }

    const legalPages: Array<[string, () => ReturnType<typeof TermsPage>]> = [
      ["/legal/terms", TermsPage],
      ["/legal/privacy", PrivacyPage],
      ["/legal/refunds", RefundsPage],
      ["/legal/acceptable-use", AcceptableUsePage],
      ["/legal/cookies", CookiesPage],
    ];
    for (const [pathname, Comp] of legalPages) {
      const html = renderToStaticMarkup(createElement(Comp));
      const dom = loadDom(html);
      try {
        const h1 = norm(dom.window.document.querySelector("h1")?.textContent);
        const { nodes } = extractJsonLd(html);
        expect(nodes).toEqual([
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
              { "@type": "ListItem", position: 2, name: h1, item: `https://diger.tech${pathname}` },
            ],
          },
          { "@type": "WebPage", name: h1, url: `https://diger.tech${pathname}` },
        ]);
      } finally {
        dom.window.close();
      }
    }
  });

  it("Contact layout renders BreadcrumbList + ContactPage with zero email/contactPoint even with populated settings", () => {
    for (const initialSettings of [
      { supportEmail: "", whatsappNumber: "" },
      { supportEmail: "support@diger.tech", whatsappNumber: "+201000000000" },
    ]) {
      const html = renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            AuthProvider,
            null,
            createElement(ContactLayout, {
              children: createElement(ContactForm, { initialSettings }),
            })
          )
        )
      );
      const { nodes, rawScripts } = extractJsonLd(html);
      expect(rawScripts[0]).not.toContain("support@diger.tech");
      expect(rawScripts[0]).not.toContain("contactPoint");
      expect(nodes).toEqual([
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "الرئيسية", item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: "تواصل معنا", item: "https://diger.tech/contact" },
          ],
        },
        { "@type": "ContactPage", name: "تواصل معنا", url: "https://diger.tech/contact" },
      ]);
    }
  });
});

describe("E2E4 · P15 JsonLd serializer escaping & seoSitemap missing-key", () => {
  it("escapes < as \\u003c and round-trips hostile strings safely", async () => {
    const { JsonLd } = await import("../src/components/seo/JsonLd");
    const hostile = "a<b</script><img src=x>";
    const html = renderToStaticMarkup(createElement(JsonLd, { nodes: [{ "@type": "WebPage", name: hostile }] }));
    const rawInner = html.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
    expect(rawInner).not.toContain("<");
    expect(rawInner).toContain("\\u003c/script>");
    const { nodes } = extractJsonLd(html);
    expect(nodes).toEqual([{ "@type": "WebPage", name: hostile }]);
  });

  it("lastmodFor throws with path on missing key", async () => {
    const { lastmodFor } = await import("../src/lib/seoSitemap");
    expect(() => lastmodFor("/no-such-sitemap-path")).toThrow("/no-such-sitemap-path");
  });
});

describe.runIf(process.env.E1_BUILT === "1")("E2E4 · built HTML schema sweep (117 pages + _not-found)", () => {
  const htmlFiles: Array<[string, string]> = [
    ["/", ".next/server/app/index.html"],
    ["/services", ".next/server/app/services.html"],
    ["/pricing", ".next/server/app/pricing.html"],
    ["/help", ".next/server/app/help.html"],
    ["/calculator", ".next/server/app/calculator.html"],
    ["/legal/terms", ".next/server/app/legal/terms.html"],
    ["/legal/privacy", ".next/server/app/legal/privacy.html"],
    ["/legal/refunds", ".next/server/app/legal/refunds.html"],
    ["/legal/acceptable-use", ".next/server/app/legal/acceptable-use.html"],
    ["/legal/cookies", ".next/server/app/legal/cookies.html"],
    ...SEGMENTS.map((s) => [`/for/${s.slug}`, `.next/server/app/for/${s.slug}.html`] as [string, string]),
    ...getPlatformEntries().map(({ platform }) => [`/services/${platform.slug}`, `.next/server/app/services/${platform.slug}.html`] as [string, string]),
  ];

  it.each(htmlFiles)("built schema present on %s", (pathname, file) => {
    expect(existsSync(file), file).toBe(true);
    const { nodes } = extractJsonLd(readFileSync(file, "utf8"));
    expect(nodes.length, pathname).toBeGreaterThanOrEqual(2);
  });

  it.each(["/login", "/register", "/_not-found"])("zero JSON-LD scripts on %s", (pathname) => {
    const file = `.next/server/app${pathname}.html`;
    expect(existsSync(file), file).toBe(true);
    const dom = loadDom(readFileSync(file, "utf8"));
    try {
      expect(dom.window.document.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(0);
    } finally {
      dom.window.close();
    }
  });
});
