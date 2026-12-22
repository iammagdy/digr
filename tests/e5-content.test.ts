import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { INTENT_PAGES, intentByPath, intentLinkLabel, type IntentPage } from "../src/lib/intentPages";
import { intentSeoMeta } from "../src/lib/seoMetadata";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * E5 buying-intent pages — the frozen page data (PR-B, DT-20261220-sec-seo-audit).
 *
 * Every expectation here is transcribed INDEPENDENTLY from the approved copy (COPY.md r4, Megz D-0758 + D-0761), not
 * from the data module: a wrong string in the module fails here, and a changed expectation here fails too.
 *
 * Three claims from the code review drive this file:
 *
 * - P1: the data AND these assertions come from r4. The three retired claims («جمع ولا خصم», «وبتشوف النتيجة قبل»,
 *   «بتقولك أنهي حقل») must not appear in the source, and the three r4 replacements must be on the page.
 * - P2-2: no point amount is written in the E5 source or in a fixture. Only the example counts are literal. The
 *   detector below is proved on a sample that is BUILT AT RUNTIME, so no amount is ever written in the repository.
 * - P2-3: the About example carries the existing «حاسبة التكلفة» target.
 */

const SOURCE_FILE = new URL("../src/lib/intentPages.ts", import.meta.url);
const SOURCE_TEXT = readFileSync(SOURCE_FILE, "utf8");

/** The Arabic-Indic digits, so a sample amount can be built without writing one in the repository. */
const ARABIC_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];

function arabicNumber(value: number): string {
  return String(value)
    .split("")
    .map((digit) => ARABIC_DIGITS[Number(digit)])
    .join("");
}

/** A point amount: digits immediately before the word «نقطة». The counts («حتى ١٠ شركات») never match it. */
const POINT_AMOUNT = /[0-9٠-٩][0-9٠-٩٬,.\s]*نقطة/;

/** The three claims that r4 retired. They must not survive anywhere in the source. */
const RETIRED_CLAIMS = ["جمع ولا خصم", "وبتشوف النتيجة قبل", "بتقولك أنهي حقل"];

/** The approved records, transcribed from the copy: the table order, the raw titles, the descriptions and the H1s. */
const APPROVED = [
  {
    path: "/data/egypt-companies",
    kind: "hub",
    title: "بيانات شركات في مصر: الاسم والنشاط والتواصل",
    description:
      "قوائم شركات في مصر بالقطاع والمدينة: الاسم والنشاط والموقع الإلكتروني والهاتف المنشور، وتختار الشركة بنشاطها، بس مفيش ضمان لقائمة كاملة.",
    h1: "بيانات شركات في مصر",
    row: "companies",
    count: "١٠",
  },
  {
    path: "/data/egypt-contractors",
    kind: "sector",
    title: "شركات المقاولات في مصر: الاسم والنشاط والموقع",
    description:
      "شركات المقاولات في مصر: الاسم ونشاط البناء والموقع الإلكتروني والمدينة لو اتوفرت، وبتفرق بين المقاول ومورّد الخامات من النشاط والوصف.",
    h1: "شركات المقاولات في مصر",
    row: "companies",
    count: "٥٠",
  },
  {
    path: "/data/cairo-restaurants",
    kind: "sector",
    title: "مطاعم القاهرة: العنوان والهاتف والتقييم",
    description:
      "مطاعم القاهرة: اسم المكان والعنوان ورابط الخريطة والهاتف المنشور والتقييم مع عدد التقييمات، والفروع ممكن تكون لنشاط واحد.",
    h1: "مطاعم في القاهرة",
    row: "places",
    count: "١٠",
  },
  {
    path: "/data/egypt-real-estate",
    kind: "sector",
    title: "شركات العقارات في مصر: النشاط والموقع والعنوان",
    description:
      "شركات العقارات في مصر: الاسم والنشاط والموقع الإلكتروني وعنوان الشركة، وبتفرق بين الوسيط والمطوّر من النشاط، والعنوان بتاع الشركة مش بتاع العقار.",
    h1: "شركات العقارات في مصر",
    row: "companies",
    count: "٢٠",
  },
  {
    path: "/data/egypt-textile-manufacturers",
    kind: "sector",
    title: "شركات النسيج في مصر: النشاط والموقع والوصف",
    description:
      "شركات النسيج في مصر: الاسم والنشاط والموقع الإلكتروني ووصف أو عنوان الشركة، وبتفرق بين تصنيع النسيج وبيع الملابس من النشاط.",
    h1: "شركات النسيج في مصر",
    row: "companies",
    count: "٢٥",
  },
  {
    path: "/data/egypt-marketing-agencies",
    kind: "sector",
    title: "وكالات التسويق في مصر: النشاط والموقع والهاتف",
    description:
      "وكالات التسويق في مصر: الاسم والنشاط والموقع الإلكتروني والهاتف التجاري المنشور، وبتفرق بين وكالة التسويق والوكالة اللي بتعمل إنتاج بس.",
    h1: "وكالات التسويق في مصر",
    row: "companies",
    count: "١٥",
  },
  {
    path: "/use-cases/b2b-leads",
    kind: "leads",
    title: "عملاء محتملين من قوائم الشركات في مصر",
    description:
      "قوائم شركات برمجيات في مصر لحساب مبيعاتك الأول: الاسم والنشاط والموقع الإلكتروني والهاتف أو العنوان المتاح، من غير ضمان وجود مشتري.",
    h1: "عملاء محتملين من قوائم الشركات في مصر",
    row: "companies",
    count: "٣٠",
  },
  {
    path: "/guides/workbook-or-csv",
    kind: "guide",
    title: "ملف إكسل ولا ملف مفصول بفواصل: أيهم يناسب تحليلك",
    description:
      "ملف إكسل ولا ملف مفصول بفواصل: الفرق في طريقة الفتح والفلترة والربط بالأنظمة، وبنفس البيانات، وأمثلة من مطاعم القاهرة بأرقامها.",
    h1: "ملف إكسل ولا ملف مفصول بفواصل: أيهم يناسب تحليلك",
    row: "places",
    count: "٢٠",
  },
  {
    path: "/guides/company-or-contact",
    kind: "guide",
    title: "شركات ولا بيانات تواصل: إيه الأول اللي تطلبه في طلبك؟",
    description:
      "شركات ولا بيانات تواصل: الفرق بين طلب بيانات الشركة وطلب بيانات المسؤول في الشركة، وأيهما تطلب الأول، وأيهما بيحتاج خطة منفصلة.",
    h1: "شركات ولا بيانات تواصل: إيه الأول اللي تطلبه في طلبك؟",
    row: "companies",
    count: "١٠",
  },
  {
    path: "/about",
    kind: "about",
    title: "من نحن",
    description:
      "منصة عربية بتجمع البيانات المتاحة علنًا من مصادر مفتوحة وتجهّزها في ملفات منظمة جاهزة للتحليل، والسعر بيظهر في خطة طلبك قبل ما توافق.",
    h1: "من نحن",
    row: "companies",
    count: "١٠",
  },
] as const;

/** The five sector paths, in the approved order. */
const SECTOR_PATHS = [
  "/data/egypt-contractors",
  "/data/cairo-restaurants",
  "/data/egypt-real-estate",
  "/data/egypt-textile-manufacturers",
  "/data/egypt-marketing-agencies",
];

/** The four shared lines of every sector page, byte for byte. */
const SHARED_SECTOR_FIELD_NOTE = "كل حقل بيظهر بس لو كان موجود فعلًا في المصدر، ومفيش عمود فاضي في الملف.";
const SHARED_SECTOR_DEMO_NOTE = "ده مثال توضيحي. خطتك وسعرك الفعلي بيظهروا لك قبل ما توافق.";
const SHARED_SECTOR_PAYMENT =
  "سعر طلبك الفعلي والحجز المؤقت بيظهروا في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.";
const SHARED_SECTOR_HONESTY = "لو الحقل مش موجود في المصدر، مش بنكتبه.";

/** The shared CTA block, byte for byte. */
const CTA_HEADING = "جاهز تبدأ؟";
const CTA_BUTTON = "ابدأ طلبك";
const CTA_LINE = "مفيش أي خصم قبل موافقتك.";

/** The r4 replacement of the collecting answer, on the hub and the five sectors. */
const FAQ_COLLECT_ANSWER =
  "لأ. بنجمع ما هو متاح علنًا، وبتختار القطاع والمكان والعدد في طلبك، وبتشوف الخطة وسعرها قبل ما توافق.";

/** Every visible line of a page, flattened: the section paragraphs and the body of every item. */
function allLines(page: IntentPage): string[] {
  const out: string[] = [];
  for (const section of page.sections) {
    out.push(...section.paragraphs);
    for (const item of section.items) {
      if (item.text) out.push(item.text);
    }
  }
  return out;
}

/** Every visible string of a page, flattened. The two price fragments are checked separately, after the substitution. */
function visibleStrings(page: IntentPage): string[] {
  const out: string[] = [page.title, page.description, page.h1, page.intent, page.hubLine];
  for (const section of page.sections) {
    if (section.heading) out.push(section.heading);
    out.push(...section.paragraphs);
    for (const item of section.items) {
      if (item.heading) out.push(item.heading);
      if (item.text) out.push(item.text);
    }
  }
  for (const link of page.links) {
    if (link.label) out.push(link.label);
  }
  return out.filter((value) => value.length > 0);
}

/** Every string of the module, including the parts no page shows, so a dormant amount cannot hide. */
function everyStringOf(value: unknown, seen: Set<string> = new Set<string>()): string[] {
  if (typeof value === "string") {
    seen.add(value);
    return [...seen];
  }
  if (Array.isArray(value)) {
    for (const entry of value) everyStringOf(entry, seen);
    return [...seen];
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) everyStringOf(entry, seen);
  }
  return [...seen];
}

describe("E5 content · the ten approved pages", () => {
  it("holds exactly the ten approved records, in the approved table order", () => {
    expect(INTENT_PAGES.map((page) => page.path)).toEqual(APPROVED.map((page) => page.path));
    expect(INTENT_PAGES).toHaveLength(10);
  });

  it("gives every record its approved kind, raw title, description and H1", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path);
      expect(page, approved.path).toBeDefined();
      expect(page?.kind).toBe(approved.kind);
      expect(page?.title).toBe(approved.title);
      expect(page?.description).toBe(approved.description);
      expect(page?.h1).toBe(approved.h1);
    }
  });

  it("keeps the titles unique and free of a duplicated brand", () => {
    const titles = INTENT_PAGES.map((page) => page.title);
    const descriptions = INTENT_PAGES.map((page) => page.description);
    expect(new Set(titles).size).toBe(titles.length);
    expect(new Set(descriptions).size).toBe(descriptions.length);
    for (const title of titles) {
      expect(title).not.toContain("ديجر");
      expect(title.match(/—/g) ?? []).toHaveLength(0);
    }
  });

  it("resolves a page by its exact full path only", () => {
    for (const approved of APPROVED) {
      expect(intentByPath(approved.path)?.path).toBe(approved.path);
    }
    for (const wrong of [
      "",
      "/",
      "/data",
      "/data/",
      "/data/egypt-companies/",
      "/data/egypt-companies?x=1",
      "/data/egypt-companies#top",
      "egypt-companies",
      "/use-cases",
      "/use-cases/",
      "/guides",
      "/guides/",
      "/about-us",
      "/about/team",
      "/pricing",
      "/services",
      "/for/sales-teams",
      "/guides/keyword-or-industry",
      "/guides/sample-or-source",
      "/data/egypt-medical",
      "/data/egypt-doctors",
    ]) {
      expect(intentByPath(wrong), wrong).toBeUndefined();
    }
  });

  it("splits the pages into their families", () => {
    const byKind = (kind: string) => INTENT_PAGES.filter((page) => page.kind === kind).map((page) => page.path);
    expect(byKind("hub")).toEqual(["/data/egypt-companies"]);
    expect(byKind("sector")).toEqual(SECTOR_PATHS);
    expect(byKind("leads")).toEqual(["/use-cases/b2b-leads"]);
    expect(byKind("guide")).toEqual(["/guides/workbook-or-csv", "/guides/company-or-contact"]);
    expect(byKind("about")).toEqual(["/about"]);
  });

  it("builds no medical page and no page outside the approved ten", () => {
    const medical = ["طبيب", "دكتور", "عيادة", "مستشفى", "مرضى"];
    for (const page of INTENT_PAGES) {
      for (const value of visibleStrings(page)) {
        for (const word of medical) expect(value, page.path).not.toContain(word);
      }
    }
  });
});

describe("E5 content · the example of every page", () => {
  it("keeps the approved row and count, and never a point amount", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path);
      expect(page?.example.row, approved.path).toBe(approved.row);
      expect(page?.example.count, approved.path).toBe(approved.count);
      expect(POINT_AMOUNT.test(page?.example.priceBefore ?? ""), approved.path).toBe(false);
      expect(POINT_AMOUNT.test(page?.example.priceAfter ?? ""), approved.path).toBe(false);
    }
  });

  it("keeps the Arabic count in the example sentence of the page", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path);
      const sentences = page?.sections.flatMap((section) => section.paragraphs) ?? [];
      const priceSentence = `${page?.example.priceBefore}${arabicNumber(123)}${page?.example.priceAfter}`;
      const keeps = [...sentences, priceSentence].some((sentence) => sentence.includes(approved.count));
      expect(keeps, `${approved.path} keeps its count in the sentence`).toBe(true);
    }
  });

  it("keeps the grammar around the slot and lets only the number change", () => {
    const hub = intentByPath("/data/egypt-companies");
    expect(hub?.example.priceBefore).toBe("سعر تقريبي: من حوالي ");
    expect(hub?.example.priceAfter).toBe(" نقطة");
    const leads = intentByPath("/use-cases/b2b-leads");
    expect(leads?.example.priceBefore).toBe("سعر تقريبي ");
    expect(leads?.example.priceAfter).toBe(" نقطة لطلب ٣٠ شركة.");
    const about = intentByPath("/about");
    expect(about?.example.priceBefore).toBe(
      "مثال: تبحث عن ١٠ شركات برمجيات في مصر، فتحصل على الاسم والنشاط والموقع الإلكتروني، والسعر التقريبي ",
    );
    expect(about?.example.priceAfter).toBe(" نقطة.");
  });

  it("rejects a written point amount, in the source and in the data", () => {
    const sample = `سعر تقريبي: من حوالي ${arabicNumber(121)} نقطة`;
    expect(POINT_AMOUNT.test(sample)).toBe(true);
    expect(POINT_AMOUNT.test("سعر تقريبي: من حوالي")).toBe(false);

    expect(POINT_AMOUNT.test(SOURCE_TEXT)).toBe(false);
    for (const value of everyStringOf(INTENT_PAGES)) {
      expect(POINT_AMOUNT.test(value), value).toBe(false);
    }
  });

  it("writes no ASCII digit in the visible text", () => {
    for (const page of INTENT_PAGES) {
      for (const value of visibleStrings(page)) {
        expect(/[0-9]/.test(value), `${page.path}: ${value}`).toBe(false);
      }
    }
  });
});

describe("E5 content · the shared lines and the r4 replacements", () => {
  it("puts the four shared sector lines, byte for byte, on every sector", () => {
    for (const path of SECTOR_PATHS) {
      const page = intentByPath(path);
      const lines = allLines(page!);
      expect(lines, path).toContain(SHARED_SECTOR_FIELD_NOTE);
      expect(lines, path).toContain(SHARED_SECTOR_DEMO_NOTE);
      expect(lines, path).toContain(SHARED_SECTOR_PAYMENT);
      expect(lines, path).toContain(SHARED_SECTOR_HONESTY);
    }
  });

  it("puts the shared CTA block, byte for byte, on the nine pages that carry it", () => {
    const withCta = INTENT_PAGES.filter((page) => page.path !== "/about");
    expect(withCta).toHaveLength(9);
    for (const page of withCta) {
      const cta = page.sections.find((section) => section.id === "cta");
      expect(cta?.heading, page.path).toBe(CTA_HEADING);
      expect(cta?.paragraphs, page.path).toContain(CTA_LINE);
      expect(cta?.items.map((item) => item.text), page.path).toContain(CTA_BUTTON);
    }
  });

  it("puts the r4 collecting answer on the hub and the five sectors", () => {
    for (const path of ["/data/egypt-companies", ...SECTOR_PATHS]) {
      const page = intentByPath(path);
      const answers = page?.sections.flatMap((section) => section.items.map((item) => item.text)) ?? [];
      expect(answers, path).toContain(FAQ_COLLECT_ANSWER);
    }
  });
  it("puts the r4 hub field line on the hub", () => {
    const hub = intentByPath("/data/egypt-companies");
    const paragraphs = hub?.sections.flatMap((section) => section.paragraphs) ?? [];
    expect(paragraphs).toContain("تختار الشركة بنشاطها والفرع بمكانه.");
  });

  it("keeps the three retired claims out of the source", () => {
    for (const retired of RETIRED_CLAIMS) {
      expect(SOURCE_TEXT.includes(retired), retired).toBe(false);
    }
    for (const value of everyStringOf(INTENT_PAGES)) {
      for (const retired of RETIRED_CLAIMS) {
        expect(value.includes(retired), value).toBe(false);
      }
    }
  });

  it("keeps the G4 limits line on its approved wording", () => {
    const guide = intentByPath("/guides/company-or-contact");
    const paragraphs = guide?.sections.flatMap((section) => section.paragraphs) ?? [];
    expect(paragraphs).toContain("مفيش توفير تلقائي لو طلبت الاتنين، لأن كل جزء بيتسعّر لوحده.");
  });
});

describe("E5 content · the hub and its sectors", () => {
  it("summarizes the five sectors on the hub, in order, by reference", () => {
    const hub = intentByPath("/data/egypt-companies");
    const sectorSection = hub?.sections.find((section) => section.id === "sectors");
    expect(sectorSection?.sectorRefs).toEqual(SECTOR_PATHS);
    const hubLines = [
      "شركات المقاولات في مصر: الاسم ونشاط البناء والموقع والمدينة",
      "مطاعم القاهرة: العنوان ورابط الخريطة والهاتف والتقييم",
      "شركات العقارات في مصر: النشاط والموقع وعنوان الشركة",
      "شركات النسيج في مصر: النشاط والموقع والوصف",
      "وكالات التسويق في مصر: النشاط والموقع والهاتف",
    ];
    for (const [index, path] of SECTOR_PATHS.entries()) {
      const sector = intentByPath(path);
      expect(sector?.hubLine, path).toBe(hubLines[index]);
      const hubLink = hub?.links.find((link) => link.href === path);
      expect(hubLink, path).toBeDefined();
      expect(intentLinkLabel(hubLink!), path).toBe(hubLines[index]);
    }
  });

  it("gives every sector the hub and its four siblings, once each", () => {
    for (const path of SECTOR_PATHS) {
      const page = intentByPath(path);
      const nav = page?.links.filter((link) => link.context === "nav").map((link) => link.href) ?? [];
      expect(nav, path).toContain("/data/egypt-companies");
      for (const sibling of SECTOR_PATHS) {
        const times = nav.filter((href) => href === sibling).length;
        expect(times, `${path} → ${sibling}`).toBe(sibling === path ? 0 : 1);
      }
    }
  });
});

describe("E5 content · the destinations", () => {
  it("uses only real paths, never a dummy anchor", () => {
    for (const page of INTENT_PAGES) {
      for (const link of page.links) {
        expect(link.href.startsWith("/"), `${page.path} → ${link.href}`).toBe(true);
        expect(link.href, page.path).not.toBe("/");
        expect(link.href, page.path).not.toContain("#");
        expect(link.href, page.path).not.toContain(" ");
      }
    }
  });

  it("gives the About page its approved destinations and the calculator of its example", () => {
    const about = intentByPath("/about");
    const nav = about?.links.filter((link) => link.context === "nav").map((link) => link.href) ?? [];
    expect(nav).toEqual([
      "/data/egypt-companies",
      "/contact",
      "/legal/terms",
      "/legal/privacy",
      "/services",
      "/pricing",
    ]);
    const exampleLink = about?.links.find((link) => link.context === "example");
    expect(exampleLink?.label).toBe("حاسبة التكلفة");
    expect(exampleLink?.href).toBe("/calculator");
    const coverage = about?.sections.find((section) => section.id === "coverage");
    expect(coverage?.items.some((item) => item.priceSlot)).toBe(true);
  });

  it("keeps the existing calculator target of the site", () => {
    const footer = readFileSync(new URL("../src/components/layout/InnerFooter.tsx", import.meta.url), "utf8");
    expect(footer).toContain('href="/calculator"');
  });

  it("keeps the standard labels of the standard destinations", () => {
    const hub = intentByPath("/data/egypt-companies");
    const labels = (page: IntentPage | undefined) =>
      (page?.links ?? []).map((link) => [link.href, link.label ?? intentLinkLabel(link)] as const);
    const hubLabels = labels(hub);
    expect(hubLabels).toContainEqual(["/use-cases/b2b-leads", "عملاء محتملين من قوائم الشركات"]);
    expect(hubLabels).toContainEqual(["/services/companies", "خدمات البحث عن الشركات"]);
    expect(hubLabels).toContainEqual(["/for/sales-teams", "قوائم لفرق المبيعات"]);
    expect(hubLabels).toContainEqual(["/pricing", "الأسعار"]);
    expect(hubLabels).toContainEqual(["/calculator", "حاسبة التكلفة"]);
    expect(hubLabels).toContainEqual(["/services", "خدماتنا"]);
    expect(hubLabels).toContainEqual(["/help", "مركز المساعدة"]);

    const restaurants = intentByPath("/data/cairo-restaurants");
    expect(labels(restaurants)).toContainEqual(["/services/google", "بحث عن الأماكن"]);
    const agencies = intentByPath("/data/egypt-marketing-agencies");
    expect(labels(agencies)).toContainEqual(["/for/marketing-agencies", "وكالات التسويق"]);
    const guide = intentByPath("/guides/company-or-contact");
    expect(labels(guide)).toContainEqual(["/services/people", "بيانات المسؤول"]);
  });

  it("sends every sector to the approved extra destinations", () => {
    const hrefs = (path: string) =>
      intentByPath(path)?.links.filter((link) => link.context === "nav").map((link) => link.href) ?? [];
    expect(hrefs("/data/egypt-contractors")).toEqual(expect.arrayContaining(["/services/companies", "/for/sales-teams"]));
    expect(hrefs("/data/egypt-textile-manufacturers")).toEqual(
      expect.arrayContaining(["/services/companies", "/for/sales-teams"]),
    );
    expect(hrefs("/data/cairo-restaurants")).toEqual(
      expect.arrayContaining(["/services/google", "/for/marketing-agencies", "/guides/workbook-or-csv"]),
    );
    expect(hrefs("/data/egypt-real-estate")).toEqual(
      expect.arrayContaining(["/services/companies", "/use-cases/b2b-leads"]),
    );
    expect(hrefs("/data/egypt-marketing-agencies")).toEqual(
      expect.arrayContaining(["/services/companies", "/for/marketing-agencies", "/guides/company-or-contact"]),
    );
    expect(hrefs("/use-cases/b2b-leads")).toEqual(
      expect.arrayContaining([
        "/data/egypt-companies",
        "/data/egypt-marketing-agencies",
        "/for/sales-teams",
        "/services/companies",
        "/guides/workbook-or-csv",
        "/guides/company-or-contact",
      ]),
    );
    expect(hrefs("/guides/workbook-or-csv")).toEqual(
      expect.arrayContaining([
        "/data/egypt-companies",
        "/data/cairo-restaurants",
        "/services/google",
        "/help",
        "/guides/company-or-contact",
      ]),
    );
    expect(hrefs("/guides/company-or-contact")).toEqual(
      expect.arrayContaining([
        "/data/egypt-marketing-agencies",
        "/use-cases/b2b-leads",
        "/services/companies",
        "/services/people",
        "/guides/workbook-or-csv",
      ]),
    );
  });
});

describe("E5 content · the language guard", () => {
  it("passes checkCustomerText on every visible string, with the text unchanged", () => {
    for (const page of INTENT_PAGES) {
      for (const value of visibleStrings(page)) {
        const result = checkCustomerText(value);
        expect(result.issues, `${page.path}: ${value}`).toEqual([]);
        expect(result.text, `${page.path}: ${value}`).toBe(value);
      }
    }
  });

  it("passes checkCustomerText on the price sentence of every page, after the substitution", () => {
    for (const page of INTENT_PAGES) {
      const sentence = `${page.example.priceBefore}${arabicNumber(123)}${page.example.priceAfter}`;
      const result = checkCustomerText(sentence);
      expect(result.issues, page.path).toEqual([]);
      expect(result.text, page.path).toBe(sentence);
    }
  });
});

describe("E5 content · the metadata", () => {
  it("returns the raw title and the description verbatim", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path);
      const meta = intentSeoMeta(page!);
      expect(meta.title).toBe(approved.title);
      expect(meta.description).toBe(approved.description);
    }
  });

  it("keeps the title and description lengths of the approved copy", () => {
    // The rendered title of the copy carries the brand suffix once (« — ديجر», seven characters); the raw title here
    // is that title without it, so the raw length is the rendered length minus seven.
    const expected: Record<string, { title: number; description: number }> = {
      "/data/egypt-companies": { title: 43, description: 136 },
      "/data/egypt-contractors": { title: 45, description: 133 },
      "/data/cairo-restaurants": { title: 39, description: 121 },
      "/data/egypt-real-estate": { title: 46, description: 145 },
      "/data/egypt-textile-manufacturers": { title: 42, description: 123 },
      "/data/egypt-marketing-agencies": { title: 45, description: 135 },
      "/use-cases/b2b-leads": { title: 37, description: 131 },
      "/guides/workbook-or-csv": { title: 48, description: 127 },
      "/guides/company-or-contact": { title: 53, description: 127 },
      "/about": { title: 6, description: 133 },
    };
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path);
      expect(page?.title.length, approved.path).toBe(expected[approved.path].title);
      expect(page?.description.length, approved.path).toBe(expected[approved.path].description);
      expect(page?.description.length, approved.path).toBeGreaterThanOrEqual(120);
      expect(page?.description.length, approved.path).toBeLessThanOrEqual(155);
    }
  });
});
