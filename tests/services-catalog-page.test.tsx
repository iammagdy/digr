import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withoutJsonLd } from "./helpers/withoutJsonLd";
import ServicesCatalogPage from "../src/app/services/page";
import { CatalogBrowser } from "../src/components/services/CatalogBrowser";
import {
  getLiveServicesCatalog,
  SERVICE_STATUS_LINE_AR,
  catalogCounts,
  coreServices,
} from "../src/lib/liveServicesCatalog";
import { SERVICES_PRIMARY_CTA_AR } from "../src/lib/servicesAvailability";
import { normalizeArabicSearch, platformsCountAr, sectorsCountAr, servicesCountAr } from "../src/lib/servicesCatalogText";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { SERVICES_CATALOG as GENERATED } from "../src/lib/servicesCatalog";
import { FEATURED_CORE_NAMES, getSellableCatalogView } from "../src/lib/servicesCatalogView";
import { hasCodeExecutor, isProven } from "../src/lib/servicesAvailability";
import { TERMS } from "../src/lib/legalText";
import { checkCustomerText } from "../src/lib/agentMission/text";

type Row = { idx: number; sector: string; platform: string; key: string; en: string; cls: string; group: string; nameAr: string };
const ROWS: Row[] = JSON.parse(readFileSync("scripts/catalog/classification.json", "utf8"));
const PLATFORMS_FILE = JSON.parse(readFileSync("scripts/catalog/platforms.json", "utf8")) as {
  sectors: Record<string, { nameAr: string; descAr: string }>;
  platforms: Record<string, { nameAr: string; descAr: string }>;
};
const EXPLANATIONS: Record<string, string> = JSON.parse(readFileSync("scripts/catalog/explanations.json", "utf8"));
const catalog = getLiveServicesCatalog();
const SERVICES_CATALOG = catalog.sectors;

/** The approved copy (D-0672), as independent literals: never read from the module under test. */
const SECTOR_S4_DESCRIPTION = "الشركات وصناع القرار فيها وبيانات التواصل المهنية عند توفّرها في المصدر.";
const PEOPLE_DESCRIPTION = "من يقرر في الشركة: مسمّاه الوظيفي وشركته وبريد عمله وهاتف مكتبه، ما توفّر منها في المصدر.";
const SERVICE_NAME = "إثراء بيانات شخص";
const SERVICE_EXPLANATION = "تثري بيانات شخص معيّن عندما يتوفّر له بريد إلكتروني في المصدر.";
/** The names this service carried before the rename (none of them may survive). */
const SUPERSEDED_NAMES = [
  "إثراء بيانات شخص مع اشتراط بريد موثّق",
  "إثراء بيانات شخص مع اشتراط بريد مهني",
  "إثراء بيانات شخص مع بريد مهني",
];
/** The slug of the same service in each of the two catalogs: they are two different lists and never the same one. */
const GENERATED_SERVICE_ID = "bdb522a";
const LIVE_SERVICE_ID = "930fe28";
/** The people service lists of each catalog, in order, as they are measured (the rename changes no id). */
const GENERATED_PEOPLE_IDS =
  "c2b4625 e345dd3 e4e1389 2ae437a bdb522a 3f25c32 977ee92 d7ea051 ca026f5 79cb7e3 f04ccb1 53bdc62 3acce05 d3323c1 bda3c43 12857cf ab64094 f3182e1 17b7135 d1315a7 86f6a31 6ee52e4 717e2be 88f22fa 7cd5264 dd052c9 05f49ba 1167f25 c2e3991 1c9f59c";
const LIVE_PEOPLE_IDS =
  "3f537f4 d5b642c b303663 4a4bdc6 72b7386 930fe28 ea02e17 aa873cc 595c730 59458ea c256e3e 4d85f7f bb5ca28 ff15c9f 9ba4300 0fef816 9dc4c6f 54dd86c 93fc9e0 2cfabd1 9cac017 0e17580 656c1df c7fc5b3 e22ec9a b6f43c2 81fe590 72ee2e5 1d68409 1cd0195 e8b0702 c74e14d 311ac20 005cb61 8da529b 195f02f 0a04028";
/** The generated module after the regeneration (the Facebook pages of #753 included). */
const GENERATED_SERVICE_COUNT = 959;
const LIVE_SERVICE_COUNT = 1011; // DT-20261229-RETIRED-41: 2 rows whose only tools TREG retired leave (1013 -> 1011). Earlier: O-RETIRED-HOLD-2 (D-0828): the 28 held ids leave the live catalog (1016 -> 1013)

/** Provider, endpoint and model-vendor words that must never reach a customer (Latin and Arabic spellings). */
const BANNED = [
  PROVIDER_NAME_PATTERN, /treg|tikhub|scrapecreators|icypeas|apify|serpapi|anyapi|crawl4ai|firecrawl|context\.dev|supabase|vercel|resend/i,
  /openai|anthropic|claude|haiku|sonnet|opus|gpt|gemini|veo|sora|kling|hailuo|seedance|wan\b|flux|lyria|fish ?audio|nano banana|midjourney|elevenlabs|runway/i,
  /usd|endpoint|capability|\bapi\b|json|sha-?256|containers\.|\.lookup/i,
  /تريج|تيك ?هب|أنثروبيك|كلود|هايكو|جيميني|سيدانس|هايلو|كلينج|فلوكس|لايريا|ميدجورني|إيليفن|أوبن ?إيه/,
];
const EMOJI = /\p{Extended_Pictographic}/u;
const MARKDOWN = /[*_`~#]|\]\(|\[\w/;
const LATIN = /[A-Za-z]/;
const textOf = (html: string) => withoutJsonLd(html).replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ");

const everyText = () => SERVICES_CATALOG.flatMap((sector) => [sector.nameAr, sector.descAr, ...sector.platforms.flatMap((platform) => [platform.nameAr, platform.descAr, ...platform.services.flatMap((service) => [service.nameAr, service.explainAr, service.group])])]);

describe("/services: the full catalog, from one data module", () => {
  it("no English, no emoji, no markdown symbol, no banned word in any text of the data", () => {
    const texts = everyText();
    expect(texts.length).toBeGreaterThan(500);
    for (const text of texts) {
      expect(text, text).not.toMatch(LATIN);
      expect(text, text).not.toMatch(EMOJI);
      expect(text, text).not.toMatch(MARKDOWN);
      for (const pattern of BANNED) expect(text, text).not.toMatch(pattern);
    }
  });

  it("the rendered page and its search box carry no English and no banned word", () => {
    const page = textOf(renderToStaticMarkup(createElement(ServicesCatalogPage)));
    expect(page).not.toMatch(LATIN);
    expect(page).not.toMatch(EMOJI);
    for (const pattern of BANNED) expect(page).not.toMatch(pattern);
    const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
    expect(html.match(PROVIDER_NAME_PATTERN)).toBeNull();
  });

  it("every sector and platform has an Arabic name and a one-line Arabic description; slugs are opaque and unique", () => {
    const slugs = new Set<string>();
    for (const sector of SERVICES_CATALOG) {
      expect(sector.nameAr).toMatch(/[؀-ۿ]/u);
      expect(sector.descAr).toMatch(/[؀-ۿ]/u);
      expect(sector.platforms.length).toBeGreaterThan(0);
      for (const platform of sector.platforms) {
        expect(platform.nameAr.trim(), platform.slug).not.toBe("");
        expect(platform.nameAr, platform.slug).toMatch(/[؀-ۿ]/u);
        expect(platform.descAr, platform.slug).toMatch(/[؀-ۿ]/u);
        expect(platform.descAr, platform.slug).not.toMatch(/\n/);
        expect(platform.services.length, platform.slug).toBeGreaterThan(0);
        const names = new Set<string>();
        for (const service of platform.services) {
          expect(service.slug, service.nameAr).toMatch(/^[0-9a-f]{7}$/);
          expect(slugs.has(service.slug), service.slug).toBe(false);
          slugs.add(service.slug);
          expect(names.has(service.nameAr), `${platform.slug}: ${service.nameAr}`).toBe(false); // one line per distinct name inside a platform
          names.add(service.nameAr);
        }
      }
    }
  });

  it("every count on the page is computed from the data (and equals the classification file)", () => {
    const counts = catalog.counts;
    expect(counts.sectors).toBe(catalog.sectors.length);
    expect(counts.platforms).toBe(SERVICES_CATALOG.reduce((sum, sector) => sum + sector.platforms.length, 0));
    expect(counts.services).toBe(SERVICES_CATALOG.reduce((sum, sector) => sum + sector.platforms.reduce((inner, platform) => inner + platform.services.length, 0), 0));
    expect(counts.services).toBeGreaterThan(500);
    expect(counts.platforms).toBeGreaterThan(80);
    const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
    const line = /data-testid="services-counts"[^>]*>([^<]*)</.exec(html)?.[1] ?? "";
    expect(line).toBe(`تجد هنا ${sectorsCountAr(counts.sectors)} و${platformsCountAr(counts.platforms)} و${servicesCountAr(counts.services)}.`);
    // no hand-typed number of the source's header («٢٬٦٠٠») anywhere
    expect(JSON.stringify(everyText())).not.toMatch(/٢٬?٦٠٠|2,?600|١٬?٣٠٠/);
    expect(readFileSync("src/app/services/page.tsx", "utf8")).not.toMatch(/2,?600|2600/);
  });

  it("write, own-account and helper lines are absent (private lines: listed by the data policy since D-0430, pinned in dt-20261204-personal-data-listing); core B2B lines are present", () => {
    const shownNames = new Set(SERVICES_CATALOG.flatMap((sector) => sector.platforms.flatMap((platform) => platform.services.map((service) => `${platform.slug}|${service.nameAr}`))));
    for (const cls of ["write", "own", "helper"]) {
      const rows = ROWS.filter((row) => row.cls === cls);
      expect(rows.length, cls).toBeGreaterThan(0);
      for (const row of rows) {
        const sharesNameWithShown = ROWS.some((other) => other.platform === row.platform && other.nameAr === row.nameAr && (other.cls === "read" || other.cls === "core"));
        if (!sharesNameWithShown) expect(shownNames.has(`${row.platform}|${row.nameAr}`), `${cls}: ${row.platform} ${row.en}`).toBe(false);
      }
    }
    // the platforms that are only the customer's own account or paused have no card at all
    const platformSlugs = new Set(SERVICES_CATALOG.flatMap((sector) => sector.platforms.map((platform) => platform.slug)));
    for (const slug of ["google-analytics", "google-tag-manager", "slack", "apollo", "datagma"]) expect(platformSlugs.has(slug), slug).toBe(false);
    for (const slug of ["google-ads", "search-console"]) expect(platformSlugs.has(slug), slug).toBe(true);
    // personal-contact and identifier lines the owner named
    const privateEn = ROWS.filter((row) => row.cls === "private").map((row) => row.en).join("\n");
    for (const needle of ["personal email", "hashed email", "advertising", "DISC", "postal address", "Where on the web an email address was seen", "social profiles"]) expect(privateEn).toContain(needle);

    const core = catalog.core;
    expect(core.length).toBeGreaterThan(20);
    const coreNames = core.map((service) => service.nameAr).join("\n");
    for (const needle of ["بيانات التواصل المهنية", "رقم هاتف العمل لشخص", "البريد المهني لشخص", "ترتيب صناع القرار في شركة", "عناوين البريد الوظيفية لشركة", "صيغة البريد المهني لشركة", "موظفو شركة"]) expect(coreNames, needle).toContain(needle);
    const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
    expect(html).toContain('data-testid="core-b2b"');
    expect(html).toContain("صناع القرار وبيانات التواصل المهنية");
    for (const service of core) expect(html).toContain(service.nameAr);
  });

  it("one honest line from one constant, no status of any kind, and one primary call to action from one constant", () => {
    expect(SERVICE_STATUS_LINE_AR).toBe("نعرض لك الخطة والسعر قبل أي خصم، ولا تدفع إلا على ما يُسلَّم فعلًا");
    expect(SERVICES_PRIMARY_CTA_AR).toBe("ابدأ طلبك");
    const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
    expect(html.split(SERVICE_STATUS_LINE_AR).length - 1).toBe(1);
    for (const forbidden of ["قريباً", "قريبًا", "متاح الآن", "ستُضاف تدريجيًا", "اطلبها الآن", "قيد التقييم", "قيد الدراسة", "سيتوفر"]) {
      expect(html).not.toContain(forbidden);
      expect(JSON.stringify(everyText())).not.toContain(forbidden);
    }
    // the page types no availability or delivery rate: the only percent sign or «٪» would be a number typed by hand
    expect(textOf(html)).not.toMatch(/[٪%]/);
    // the label text exists only through the constants
    const pageSource = readFileSync("src/app/services/page.tsx", "utf8") + readFileSync("src/components/services/CatalogBrowser.tsx", "utf8");
    expect(pageSource).not.toContain("اطلبها الآن");
    expect(pageSource).not.toContain("نعرض لك الخطة");
    expect(pageSource).not.toContain(SERVICES_PRIMARY_CTA_AR);
  });

  it("the page is static and fast: force-static, no request data, one card per platform, and no service of a platform is in the first HTML of the browser", () => {
    const source = readFileSync("src/app/services/page.tsx", "utf8");
    expect(source).toContain('export const dynamic = "force-static"');
    expect(source).not.toMatch(/cookies\(|headers\(|searchParams|noStore|revalidate/);
    const browser = renderToStaticMarkup(createElement(CatalogBrowser, { sectors: catalog.sectors }));
    const cards = browser.match(/<a [^>]*href="\/services\/[a-z0-9-]+"/g) ?? [];
    expect(cards.length).toBe(catalog.counts.platforms);
    expect(new Set(cards).size).toBe(catalog.counts.platforms);
    expect(browser).not.toContain("<li");
    for (const sector of SERVICES_CATALOG) for (const platform of sector.platforms) for (const service of platform.services.slice(0, 3)) expect(browser, `${platform.slug}: ${service.explainAr}`).not.toContain(service.explainAr);
    // the whole page stays small: far fewer elements than services
    const elements = renderToStaticMarkup(createElement(ServicesCatalogPage)).match(/<[a-z][^>]*>/g)?.length ?? 0;
    expect(elements).toBeLessThan(catalog.counts.services + 400);
  });

  it("the header links to «خدماتنا», the sitemap lists the page, and /pricing and /calculator are untouched", () => {
    const header = readFileSync("src/components/landing/GlassHeader.tsx", "utf8");
    expect(header).toContain('href="/services"');
    expect(header).toContain("خدماتنا");
    expect(header).toContain('href="/pricing"');
    expect(readFileSync("src/app/sitemap.ts", "utf8")).toContain("/services");
  });

  it("Arabic search: marks and spellings do not matter and every word of the query must be found", () => {
    expect(normalizeArabicSearch("  الْبَرِيدُ   المهنيّ ")).toBe("البريد المهني");
    expect(normalizeArabicSearch("إنستغرام")).toBe(normalizeArabicSearch("انستغرام"));
    expect(normalizeArabicSearch("مكتبة ٢")).toBe("مكتبه 2");
    const text = normalizeArabicSearch("البريد المهني لشخص");
    expect(["بريد", "مهني"].every((word) => text.includes(normalizeArabicSearch(word)))).toBe(true);
    expect(text.includes("هاتف")).toBe(false);
  });
});

describe("/services: the renamed people service and the two descriptions (D-0672)", () => {
  it("the classification row keeps its identity and carries the approved name only", () => {
    const rows = ROWS.filter((row) => row.idx === 922);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      idx: 922,
      sector: "Enrichment",
      platform: "people",
      key: "enrich.verified",
      en: "Enrich one person and require verified email data",
      cls: "core",
      group: "الأشخاص وصناع القرار",
      nameAr: SERVICE_NAME,
    });
    expect(ROWS.filter((row) => row.nameAr === SERVICE_NAME)).toHaveLength(1);
    for (const old of SUPERSEDED_NAMES) {
      expect(ROWS.filter((row) => row.nameAr === old), old).toHaveLength(0);
    }
  });

  it("the explanation moves with the name: one new key, the exact value, no old key", () => {
    const peopleKeys = Object.keys(EXPLANATIONS).filter((key) => key.startsWith("people|"));
    expect(peopleKeys.filter((key) => key === `people|${SERVICE_NAME}`)).toHaveLength(1);
    expect(EXPLANATIONS[`people|${SERVICE_NAME}`]).toBe(SERVICE_EXPLANATION);
    for (const old of SUPERSEDED_NAMES) {
      expect(EXPLANATIONS[`people|${old}`], old).toBeUndefined();
    }
    const others = peopleKeys.filter((key) => key !== `people|${SERVICE_NAME}`).map((key) => EXPLANATIONS[key]);
    expect(others).not.toContain(SERVICE_EXPLANATION);
  });

  it("the sector and the platform descriptions are the approved ones", () => {
    expect(PLATFORMS_FILE.sectors.Enrichment.descAr).toBe(SECTOR_S4_DESCRIPTION);
    expect(PLATFORMS_FILE.platforms.people.descAr).toBe(PEOPLE_DESCRIPTION);
  });

  it("the renamed service is no featured name and has neither a proven flag nor a code executor", () => {
    expect(FEATURED_CORE_NAMES.includes(SERVICE_NAME)).toBe(false);
    expect(isProven("people", SERVICE_NAME)).toBe(false);
    expect(hasCodeExecutor("people", SERVICE_NAME)).toBe(false);
  });

  it("the generated module carries the approved copy, in its own list and with its own id", () => {
    const generatedTotal = GENERATED.flatMap((sector) => sector.platforms).reduce((sum, platform) => sum + platform.services.length, 0);
    expect(generatedTotal).toBe(GENERATED_SERVICE_COUNT);
    const generatedSector = GENERATED.find((sector) => sector.platforms.some((platform) => platform.slug === "people"))!;
    expect(generatedSector.descAr).toBe(SECTOR_S4_DESCRIPTION);
    const generatedPeople = generatedSector.platforms.find((platform) => platform.slug === "people")!;
    expect(generatedPeople.descAr).toBe(PEOPLE_DESCRIPTION);
    const generatedHits = generatedPeople.services.filter((service) => service.nameAr === SERVICE_NAME);
    expect(generatedHits).toHaveLength(1);
    expect(generatedHits[0].slug).toBe(GENERATED_SERVICE_ID);
    expect(generatedHits[0].explainAr).toBe(SERVICE_EXPLANATION);
    expect(generatedHits[0].group).toBe("الأشخاص وصناع القرار");
    expect(generatedHits[0].core).toBe(true);
    expect(generatedPeople.services.map((service) => service.slug).join(" ")).toBe(GENERATED_PEOPLE_IDS);
    for (const old of SUPERSEDED_NAMES) {
      expect(generatedSector.platforms.flatMap((platform) => platform.services).filter((service) => service.nameAr === old), old).toHaveLength(0);
    }
    // no generic fallback, and the slugs stay opaque and unique
    expect(generatedPeople.services.filter((service) => service.nameAr === "جمع بيانات عامة من المنصة")).toHaveLength(0);
    const generatedIds = generatedSector.platforms.flatMap((platform) => platform.services).map((service) => service.slug);
    expect(new Set(generatedIds).size).toBe(generatedIds.length);
    for (const id of generatedIds) expect(id).toMatch(/^[0-9a-f]{7}$/);
  });

  it("the live catalog carries the approved copy too, in its own list and with its own id", () => {
    expect(catalog.counts.services).toBe(LIVE_SERVICE_COUNT);
    const liveSector = SERVICES_CATALOG.find((sector) => sector.platforms.some((platform) => platform.slug === "people"))!;
    expect(liveSector.descAr).toBe(SECTOR_S4_DESCRIPTION);
    const livePeople = liveSector.platforms.find((platform) => platform.slug === "people")!;
    expect(livePeople.descAr).toBe(PEOPLE_DESCRIPTION);
    const liveHits = livePeople.services.filter((service) => service.nameAr === SERVICE_NAME);
    expect(liveHits).toHaveLength(1);
    expect(liveHits[0].slug).toBe(LIVE_SERVICE_ID);
    expect(liveHits[0].explainAr).toBe(SERVICE_EXPLANATION);
    expect(liveHits[0].group).toBe("الأشخاص وصناع القرار");
    expect(liveHits[0].core).toBe(true);
    expect(livePeople.services.map((service) => service.slug).join(" ")).toBe(LIVE_PEOPLE_IDS);
    for (const old of SUPERSEDED_NAMES) {
      expect(liveSector.platforms.flatMap((platform) => platform.services).filter((service) => service.nameAr === old), old).toHaveLength(0);
    }
    expect(livePeople.services.filter((service) => service.nameAr === "جمع بيانات عامة من المنصة")).toHaveLength(0);
    // the two catalogs are two different lists: they are never equated
    expect(LIVE_PEOPLE_IDS).not.toBe(GENERATED_PEOPLE_IDS);
    expect(LIVE_SERVICE_COUNT).not.toBe(GENERATED_SERVICE_COUNT);
  });

  it("the sellable catalog view shows the new name, its explanation and its ready-made request", () => {
    const view = getSellableCatalogView(catalog);
    const group = view.groups.find((entry) => entry.id === "s4")!;
    expect(group.descAr).toBe(SECTOR_S4_DESCRIPTION);
    const peopleGroup = view.groups.find((entry) => entry.items.some((item) => item.titleAr === SERVICE_NAME))!;
    const item = peopleGroup.items.filter((entry) => entry.titleAr === SERVICE_NAME);
    expect(item).toHaveLength(1);
    expect(item[0].id).toBe(LIVE_SERVICE_ID);
    expect(item[0].summaryAr).toBe(SERVICE_EXPLANATION);
    expect(item[0].sampleQueryAr).toBe("أريد إثراء بيانات شخص");
    for (const old of SUPERSEDED_NAMES) {
      expect(view.groups.flatMap((entry) => entry.items).filter((entry) => entry.titleAr === old), old).toHaveLength(0);
    }
  });

  it("the rendered catalog page shows both descriptions and the renamed service with its explanation in the core list", () => {
    const html = renderToStaticMarkup(createElement(ServicesCatalogPage));
    expect(html).toContain(SECTOR_S4_DESCRIPTION);
    expect(html).toContain(PEOPLE_DESCRIPTION);
    const coreAll = html.slice(html.indexOf('data-testid="core-all"'));
    const items = coreAll.split("<li").slice(1);
    const hits = items.filter((item) => item.includes(SERVICE_NAME));
    expect(hits.length).toBe(1);
    expect(hits[0]).toContain(SERVICE_EXPLANATION);
    expect(hits[0]).not.toContain("إثراء بيانات شخص مع اشتراط بريد");
  });

  it("every new public string passes the customer-text guard on its own", () => {
    for (const line of [
      TERMS[0][1],
      TERMS[4][0],
      TERMS[4][1],
      SECTOR_S4_DESCRIPTION,
      PEOPLE_DESCRIPTION,
      SERVICE_NAME,
      SERVICE_EXPLANATION,
    ]) {
      expect(checkCustomerText(line).issues, line.slice(0, 30)).toEqual([]);
    }
  });
});
