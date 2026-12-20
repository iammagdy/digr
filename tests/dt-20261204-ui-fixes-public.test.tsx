import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import PlatformServicesPage from "../src/app/services/[platform]/page";
import { CapabilityCard } from "../src/components/services/CapabilityCard";
import { CatalogDynamicView } from "../src/components/services/CatalogDynamicView";
import { InnerFooter } from "../src/components/layout/InnerFooter";
import { PLATFORM_ENTRIES, getSellableCatalogView, type SellableCapabilityItem } from "../src/lib/servicesCatalogView";

/**
 * DT-20261204-launch-ui-fixes PR-1 (public pages), rows 3, 5, 6, 8, 9 of the launch UX audit. The repo has no DOM test environment, so these tests pin what the server markup and the source
 * can show (classes, text, digits); the real size and position at 1440 and 390 px are measured by QA in a browser (STEPS-B §6).
 */
const view = getSellableCatalogView();
const textOf = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ");
const catalog = () => renderToStaticMarkup(createElement(CatalogDynamicView, { groups: view.groups, initialMounted: true }));
const item = (cols: string[]): SellableCapabilityItem => ({ id: "abc1234", titleAr: "حصر الشركات", summaryAr: "ملخص", outputColumnsAr: cols, sampleQueryAr: "أريد حصر الشركات", badgeAr: null, pricingUnitLabelAr: null } as unknown as SellableCapabilityItem);

describe("row 5: every count on the catalog is written with Arabic-Indic digits", () => {
  it("U5a the section chips and the section badges show Arabic digits and the same numbers as before", () => {
    const html = catalog();
    const nav = html.slice(html.indexOf('data-testid="catalog-groups-nav"'), html.indexOf("</nav>"));
    expect(textOf(nav.slice(nav.indexOf(">") + 1))).not.toMatch(/[0-9]/);
    for (const g of view.groups) expect(nav).toContain(`(${new Intl.NumberFormat("ar-EG").format(g.items.length)})`);
    const badges = [...html.matchAll(/rounded-full bg-sf2 px-2\.5 py-0\.5 text-\[12px\] font-medium text-mut">([^<]*)</g)].map((m) => m[1]);
    expect(badges).toHaveLength(view.groups.length);
    for (const b of badges) expect(b).not.toMatch(/[0-9]/);
  });
  it.each([[5, "عرض ١ من الأعمدة الإضافية"], [6, "عرض ٢ من الأعمدة الإضافية"], [26, "عرض ٢٢ من الأعمدة الإضافية"]])("U5b a card with %s columns says «%s»; never «+ n»", (n, line) => {
    const html = renderToStaticMarkup(createElement(CapabilityCard, { item: item(Array.from({ length: n }, (_, i) => `عمود ${i}`)) }));
    expect(html).toContain(line);
    expect(textOf(html)).not.toMatch(/\+ [0-9٠-٩]/);
  });
  it("U5c counter: a card with 4 columns or fewer has no extra-columns button", () => {
    const html = renderToStaticMarkup(createElement(CapabilityCard, { item: item(["أ", "ب", "ج", "د"]) }));
    expect(html).not.toContain("الأعمدة الإضافية");
  });
});

describe("rows 3 and 6: one visible clear action, and a hint that fits a phone", () => {
  it("U6 the search hint is the short one; the label above it is unchanged", () => {
    const html = catalog();
    expect(html).toContain('placeholder="مثال: شركات، مطاعم، تعليقات"');
    expect(html).toContain("ابحث في الخدمات المتاحة");
    expect(html).not.toContain("مدير تسويق، تقييمات");
  });
  it("U3a the input hides the browser's own × and keeps room at its end; U3b the «مسح» button is 44 × 44 and gives focus back", () => {
    const html = catalog();
    const input = html.match(/<input[^>]*data-testid="catalog-search-input"[^>]*>/)![0];
    expect(input).toContain("[&amp;::-webkit-search-cancel-button]:hidden");
    expect(input).toMatch(/\bpe-16\b/);
    const src = readFileSync("src/components/services/CatalogDynamicView.tsx", "utf8");
    const clear = src.slice(src.indexOf("<button"), src.indexOf("مسح"));
    expect(clear).toMatch(/\bh-11\b/);
    expect(clear).toMatch(/\bmin-w-11\b/);
    expect(clear).toContain('setSearchQuery(""); searchRef.current?.focus();');
  });
});

describe("row 9: the breadcrumb links on a service page are touch targets", () => {
  it("U9 both links are at least 44px high; the chevron stays", async () => {
    const entry = PLATFORM_ENTRIES[0]!;
    const html = renderToStaticMarkup(await PlatformServicesPage({ params: Promise.resolve({ platform: entry.platform.slug }) }));
    const nav = html.slice(html.indexOf('aria-label="مسار الصفحة"'), html.indexOf("</nav>"));
    const links = nav.match(/<a [^>]*>/g) ?? [];
    expect(links).toHaveLength(2);
    for (const a of links) { expect(a).toMatch(/\bmin-h-11\b/); expect(a).toMatch(/\bpx-2\b/); }
    expect(nav).toContain('aria-hidden="true">›</span>');
    expect(nav).toContain('href="/services"');
    expect(nav).toContain(`href="/services#${entry.sector.id}"`);
  });
});

describe("row 8: the shared footer links are touch targets on a phone and unchanged on a desktop", () => {
  const html = renderToStaticMarkup(createElement(InnerFooter));
  const links = html.match(/<a [^>]*>/g) ?? [];
  const fullLinks = html.match(/<a [^>]*>[^<]*<\/a>/g) ?? [];
  it("U8a all fifteen links, same destinations and same order", () => {
    const pairs = fullLinks.map((a) => [
      a.match(/href="([^"]*)"/)![1],
      a.replace(/<[^>]*>/g, "").trim(),
    ]);
    expect(pairs).toEqual([
      ["/", "الرئيسية"],
      ["/services", "خدماتنا"],
      ["/for/marketing-agencies", "لمن نخدم"],
      ["/for/researchers", "للباحثين"],
      ["/for/journalists", "للصحفيين"],
      ["/for/sales-teams", "لفرق المبيعات"],
      ["/pricing", "الأسعار"],
      ["/calculator", "احسب طلبك"],
      ["/help", "مركز المساعدة"],
      ["/contact", "اتصل بنا"],
      ["/legal/terms", "الشروط والأحكام"],
      ["/legal/privacy", "سياسة الخصوصية"],
      ["/legal/refunds", "سياسة الرصيد"],
      ["/legal/acceptable-use", "الاستخدام المقبول"],
      ["/legal/cookies", "ملفات تعريف الارتباط"],
    ]);
  });
  it("U8b each link has min-h-11 min-w-11 on a phone and returns to its natural size from sm up", () => {
    for (const a of links) { expect(a).toMatch(/\bmin-h-11\b/); expect(a).toMatch(/\bmin-w-11\b/); expect(a).toContain("sm:min-h-0"); expect(a).toContain("sm:min-w-0"); }
  });
  it("U8c counter: the wrapper keeps the old row gap from sm up", () => {
    expect(html).toContain("gap-y-0");
    expect(html).toContain("sm:gap-y-2");
  });
});
