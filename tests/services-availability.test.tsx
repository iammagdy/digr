import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withoutJsonLd } from "./helpers/withoutJsonLd";
import ServicesCatalogPage from "../src/app/services/page";
import { CatalogBrowser } from "../src/components/services/CatalogBrowser";
import { APPROVED_CAPABILITY_CATALOG } from "../src/functions/shared/capabilityRegistry";
import { getLiveServicesCatalog, catalogCounts, coreServices } from "../src/lib/liveServicesCatalog";
import { SERVICES_CATALOG as STATIC_CATALOG } from "../src/lib/servicesCatalog";
import { FEATURED_CORE_NAMES } from "../src/lib/servicesCatalogView";
import { formatAr } from "../src/lib/arabicDigits";
import {
  PROVEN_REGISTRY_SLUGS, REGISTRY_SERVICE_MAP, SERVICES_PRIMARY_CTA_AR, DECISION_MAKERS_LINE_AR, isProven, platformProvenCount, platformsProvenFirst,
} from "../src/lib/servicesAvailability";
import { PLATFORM_REQUEST_GROUPS } from "../src/lib/servicesRequestExamples";

const catalog = getLiveServicesCatalog();
const SERVICES_CATALOG = catalog.sectors;

const OWNER_LIST = ["icypeas-companies-search", "social-x-posts", "social-facebook-keyword-comments", "social-facebook-posts", "social-facebook-comments", "social-tiktok-comments"];
const allServices = SERVICES_CATALOG.flatMap((sector) => sector.platforms.flatMap((platform) => platform.services.map((service) => ({ platform: platform.slug, ...service }))));
const textOf = (html: string) => withoutJsonLd(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
/** Every status word, status line and per-service call to action that used to exist. None may be rendered or typed on the public surface any more. */
const STATUS_TEXT = ["متاح الآن", "قريبًا", "قريباً", "ستُضاف تدريجيًا", "اطلبها الآن", "قيد التقييم", "قيد الدراسة", "سيتوفر"];

describe("the internal proven list: it only orders the platforms, it is never shown", () => {
  it("is exactly the owner's list (people search left out until it is proven live again), and every slug is a real registry slug", () => {
    expect([...PROVEN_REGISTRY_SLUGS].sort()).toEqual([...OWNER_LIST].sort());
    const registry = new Set(APPROVED_CAPABILITY_CATALOG.map((capability) => capability.slug));
    for (const slug of PROVEN_REGISTRY_SLUGS) expect(registry.has(slug), slug).toBe(true);
    // every other mapped id is a registry slug too, except the two named exceptions (a field of a registry service, and the contact chain that exists only behind its flag)
    for (const entry of REGISTRY_SERVICE_MAP) if (!entry.id.includes(":") && entry.id !== "mp-business-contacts") expect(registry.has(entry.id), entry.id).toBe(true);
  });

  it("every registry mapping names a service that exists in the catalog, and the proven services are exactly the mapped proven slugs", () => {
    for (const entry of REGISTRY_SERVICE_MAP) expect(allServices.some((service) => service.platform === entry.platform && service.nameAr === entry.nameAr), entry.id).toBe(true);
    const expected = new Set(REGISTRY_SERVICE_MAP.filter((entry) => PROVEN_REGISTRY_SLUGS.includes(entry.id)).map((entry) => `${entry.platform}|${entry.nameAr}`));
    const actual = new Set(allServices.filter((service) => isProven(service.platform, service.nameAr)).map((service) => `${service.platform}|${service.nameAr}`));
    expect(actual).toEqual(expected);
    expect(actual.size).toBe(6);
  });

  it("services that have an executor but were not proven live are not on the proven list", () => {
    for (const [platform, nameAr] of [["instagram", "بيانات ملف مستخدم عام"], ["instagram", "التعليقات على منشور"], ["youtube", "التعليقات على فيديو"], ["youtube", "البحث عن فيديوهات بكلمة مفتاحية"], ["reddit", "التعليقات على منشور"], ["linkedin", "ملف عضو"], ["tiktok", "بيانات ملف مستخدم عام"], ["tiktok", "البحث عن فيديوهات بكلمة مفتاحية"], ["people", "البريد المهني لشخص من الاسم أو نطاق الشركة أو الملف"], ["people", "رقم هاتف العمل لشخص"], ["people", "البحث عن أشخاص بالدور أو الشركة أو الموقع"]]) {
      expect(isProven(platform, nameAr), `${platform} ${nameAr}`).toBe(false);
    }
    expect(PROVEN_REGISTRY_SLUGS).not.toContain("professional-people-search");
  });

  it("the catalog data and the classification file carry no status of any kind", () => {
    expect(readFileSync("src/lib/servicesCatalog.ts", "utf8")).not.toMatch(/\bstatus\??\s*:|"available"|"soon"|proven/i);
    expect(readFileSync("scripts/catalog/classification.json", "utf8")).not.toMatch(/"status"/);
  });

  it("inside a sector, platforms with at least one proven service come first; the catalog's own order otherwise", () => {
    for (const sector of SERVICES_CATALOG) {
      const ordered = platformsProvenFirst(sector.platforms);
      expect(ordered).toHaveLength(sector.platforms.length);
      const flags = ordered.map((platform) => platformProvenCount(platform) > 0);
      expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)));
      const rest = ordered.filter((platform) => platformProvenCount(platform) === 0);
      expect(rest.map((platform) => platform.slug)).toEqual(sector.platforms.filter((platform) => platformProvenCount(platform) === 0).map((platform) => platform.slug));
    }
    // the rendered browser shows them in that order, and shows no sign of why
    const html = renderToStaticMarkup(createElement(CatalogBrowser, { sectors: SERVICES_CATALOG }));
    const social = SERVICES_CATALOG.find((sector) => sector.platforms.some((platform) => platform.slug === "tiktok"))!;
    const first = platformsProvenFirst(social.platforms)[0];
    expect(platformProvenCount(first)).toBeGreaterThan(0);
    expect(html.indexOf(first.nameAr)).toBeLessThan(html.indexOf(social.platforms.find((platform) => platformProvenCount(platform) === 0)!.nameAr));
  });
});

describe("the public page shows no status, no per-service call to action", () => {
  const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
  const text = textOf(html);

  it("no status text of any kind is rendered (page, browser, or the source of either), and no status marker attribute exists", () => {
    const browser = renderToStaticMarkup(createElement(CatalogBrowser, { sectors: SERVICES_CATALOG }));
    for (const word of STATUS_TEXT) {
      expect(text, word).not.toContain(word);
      expect(browser, word).not.toContain(word);
      for (const file of ["src/app/services/page.tsx", "src/components/services/CatalogBrowser.tsx", "src/lib/servicesCatalog.ts", "src/lib/servicesAvailability.ts"]) expect(readFileSync(file, "utf8"), `${file}: ${word}`).not.toContain(word);
    }
    expect(html).not.toMatch(/data-status=|platform-available|platform-soon|services-status-counts/);
    // the only count line is the one computed from the data: sectors, platforms, services
    expect(html.match(/data-testid="[a-z-]*counts"/g)).toEqual(['data-testid="services-counts"']);
  });

  it("one primary call to action «ابدأ طلبك», at the top and at the bottom, and none inside any service row", () => {
    expect(SERVICES_PRIMARY_CTA_AR).toBe("ابدأ طلبك");
    const allRegister = html.match(/<a [^>]*href="\/register"[^>]*>[^<]*<\/a>/g) ?? [];
    const links = allRegister.filter((link) => link.replace(/<[^>]+>/g, "").trim() === SERVICES_PRIMARY_CTA_AR);
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toContain(SERVICES_PRIMARY_CTA_AR);
    expect(html.indexOf(links[0]!)).toBeLessThan(html.indexOf('data-testid="core-b2b"'));
    expect(html.indexOf(links[1]!)).toBeGreaterThan(html.indexOf('data-testid="services-bottom-cta"') - 1);
    expect(html.indexOf('data-testid="services-bottom-cta"')).toBeGreaterThan(html.indexOf('id="browse-title"'));
    for (const li of html.split("<li").slice(1).map((chunk) => chunk.split("</li>")[0])) {
      expect(li).not.toContain("<a");
      expect(li).not.toContain("href=");
      expect(li).not.toContain(SERVICES_PRIMARY_CTA_AR);
    }
    expect(readFileSync("src/components/services/CatalogBrowser.tsx", "utf8")).not.toMatch(/SERVICES_PRIMARY_CTA_AR|\/register/);
    expect(PLATFORM_REQUEST_GROUPS).toHaveLength(5);
    expect(allRegister).toHaveLength(2 + PLATFORM_REQUEST_GROUPS.length);
    for (const group of PLATFORM_REQUEST_GROUPS) {
      const marker = `data-testid="request-group-${group.id}"`;
      const article = html.split(marker)[1]!.split("</article>")[0]!;
      const anchors = article.match(/<a [^>]*>[^<]*<\/a>/g) ?? [];
      expect(anchors).toHaveLength(1);
      expect(anchors[0]).toContain('href="/register"');
      expect(anchors[0]).toContain("ابدأ طلبًا");
      expect(article).not.toContain("/dashboard/chat");
    }
  });

  it("the decision-makers block: the six chosen services as cards, every other core service behind «عرض باقي»; each row is its name and its explanation, nothing else", () => {
    const core = coreServices();
    for (const name of FEATURED_CORE_NAMES) expect(core.some((service) => service.nameAr === name), name).toBe(true);
    const block = html.split('data-testid="core-b2b"')[1].split('data-testid="services-bottom-cta"')[0];
    const featured = block.split('data-testid="core-featured"')[1].split("</ul>")[0].split("<li").slice(1);
    const rest = block.split('data-testid="core-all"')[1].split("<li").slice(1);
    expect(featured).toHaveLength(FEATURED_CORE_NAMES.length);
    expect(rest).toHaveLength(core.length - FEATURED_CORE_NAMES.length);
    FEATURED_CORE_NAMES.forEach((name, index) => {
      const service = core.find((entry) => entry.nameAr === name)!;
      expect(textOf(featured[index]!).replace(/^[^>]*>/, "").trim(), name).toBe(`${service.nameAr} ${service.explainAr}`);
    });
    const others = core.filter((service) => !FEATURED_CORE_NAMES.includes(service.nameAr));
    others.forEach((service, index) => expect(textOf(rest[index]!.split("</li>")[0]!).replace(/^[^>]*>/, "").trim(), service.nameAr).toBe(`${service.nameAr} ${service.explainAr}`));
    expect(html).toContain(`عرض باقي خدمات صناع القرار (${formatAr(others.length)})`);
  });

  it("counts equal the data, with nothing about status", () => {
    const counts = catalogCounts();
    expect(counts.services).toBe(allServices.length);
    expect(counts.platforms).toBe(SERVICES_CATALOG.reduce((sum, sector) => sum + sector.platforms.length, 0));
    expect(counts.sectors).toBe(SERVICES_CATALOG.length);
  });

  it("no price anywhere on the catalog page, a platform page or the browser, and no pricing code is imported by them", () => {
    for (const file of ["src/app/services/page.tsx", "src/app/services/[platform]/page.tsx", "src/components/services/CatalogBrowser.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/calculatorPricing|pointsFormat|decisionMakerPricing|computePublicCalculatorQuote|unitPriceLabelAr|buildPlatformGuideServices/);
    }
    const pages = [html, renderToStaticMarkup(createElement(CatalogBrowser, { sectors: SERVICES_CATALOG }))];
    for (const page of pages) {
      expect(page).not.toContain("السعر:");
      expect(textOf(page)).not.toMatch(/نقطة|نقاط|ج\.م|جنيه|دولار|\$/);
    }
  });

  it("no English, no emoji, no provider word in the rendered text of the page", () => {
    expect(text).not.toMatch(/[A-Za-z]/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toMatch(/treg|tikhub|scrapecreators|icypeas|apify|serpapi|openai|anthropic/i);
  });

  it("the page stays static and the header is untouched", () => {
    expect(readFileSync("src/app/services/page.tsx", "utf8")).toContain('export const dynamic = "force-static"');
    const header = readFileSync("src/components/landing/GlassHeader.tsx", "utf8");
    expect(header).toContain('href="/services"');
    expect(header).toContain("min-[520px]:flex min-[760px]:px-3.5");
  });
});

describe("the honest line above the decision-makers block", () => {
  it("is one constant, shown once, above the block, with no status, price or call to action of its own", () => {
    expect(DECISION_MAKERS_LINE_AR).toBe("بيانات صناع القرار تُسلَّم الآن بحسب الطلب، وتُعرض خطتها وسعرها قبل أي خصم.");
    const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
    expect(html.split(DECISION_MAKERS_LINE_AR).length - 1).toBe(1);
    expect(html.indexOf(DECISION_MAKERS_LINE_AR)).toBeLessThan(html.indexOf('data-testid="core-b2b"'));
    const line = /data-testid="decision-makers-line"[^>]*>([^<]*)</.exec(html)?.[1] ?? "";
    expect(line).toBe(DECISION_MAKERS_LINE_AR);
    expect(readFileSync("src/app/services/page.tsx", "utf8")).not.toContain("بيانات صناع القرار تُسلَّم");
  });
});

describe("docs/FUTURE_SERVICES.md (internal, generated from the same data)", () => {
  const doc = readFileSync("docs/FUTURE_SERVICES.md", "utf8");
  const staticServices = STATIC_CATALOG.flatMap((sector) => sector.platforms.flatMap((platform) => platform.services.map((service) => ({ platform: platform.slug, ...service }))));
  const total = staticServices.length;
  const proven = staticServices.filter((service) => isProven(service.platform, service.nameAr)).length;

  it("says at its top that it is internal and never shown to customers, and its counts equal the data", () => {
    expect(doc.split("\n").slice(0, 4).join("\n")).toContain("INTERNAL, not shown to customers");
    expect(doc).toContain(`| total shown | ${total} |`);
    expect(doc).toContain(`| متاح الآن | ${proven} |`);
    expect(doc).toContain(`| قريبًا | ${total - proven} |`);
  });

  it("it carries the sections the owner asked for", () => {
    expect(doc).toContain("## Prerequisites");
    for (const step of ["discovery", "entry persistence", "input mapping", "row reading", "unit counting", "price basis", "safety"]) expect(doc, step).toContain(step);
    expect(doc).toContain("## Proposed rollout order");
    expect(doc).toContain("Keyword-search services on text-bearing endpoints");
    expect(doc).toContain("One small live test per service BEFORE it is flipped");
    expect(doc).toContain("## ما يجب قياسه");
    expect(doc).toContain("cost per DELIVERED record");
    expect(doc).toContain("UNKNOWN");
  });

  it("it lists every not-yet-proven service once, by sector and platform, with its class, and none that is proven", () => {
    const entries = doc.split("## «قريبًا» services by sector and platform")[1];
    expect(entries).toBeDefined();
    const lines = entries.split("\n").filter((line) => line.startsWith("- "));
    expect(lines.length).toBeGreaterThanOrEqual(total - proven);
    for (const line of lines) expect(line).toMatch(/\[(read|core)\]/);
    for (const sector of STATIC_CATALOG) expect(entries).toContain(`### ${sector.nameAr}`);
    const rows = JSON.parse(readFileSync("scripts/catalog/classification.json", "utf8")) as Array<{ platform: string; nameAr: string; en: string; cls: string }>;
    for (const row of rows.filter((entry) => (entry.cls === "read" || entry.cls === "core") && isProven(entry.platform, entry.nameAr))) {
      const block = entries.split("#### ").find((chunk) => chunk.includes(`(${row.platform}) - `)) ?? "";
      expect(block.includes(`- ${row.en} [`), `${row.platform} ${row.en}`).toBe(false);
    }
  });
});
