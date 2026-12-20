import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { Metadata } from "next";

import * as RootLayoutModule from "../src/app/layout";
import * as HomeModule from "../src/app/page";
import * as ServicesModule from "../src/app/services/page";
import * as PricingModule from "../src/app/pricing/page";
import * as HelpModule from "../src/app/help/page";
import * as ContactModule from "../src/app/contact/page";
import * as CalculatorModule from "../src/app/calculator/layout";
import * as TermsModule from "../src/app/legal/terms/page";
import * as PrivacyModule from "../src/app/legal/privacy/page";
import * as RefundsModule from "../src/app/legal/refunds/page";
import * as AcceptableUseModule from "../src/app/legal/acceptable-use/page";
import * as CookiesModule from "../src/app/legal/cookies/page";
import * as LoginModule from "../src/app/login/layout";
import * as RegisterModule from "../src/app/register/layout";
import * as NotFoundModule from "../src/app/not-found";
import * as PlatformModule from "../src/app/services/[platform]/page";
import * as SegmentModule from "../src/app/for/[segment]/page";

import sitemap from "../src/app/sitemap";
import { getPlatformEntries, getPlatformEntryBySlug } from "../src/lib/servicesCatalogView";
import { servicesCountAr } from "../src/lib/servicesCatalogText";
import { SEGMENTS } from "../src/lib/segments";
import { SITE_NAME } from "../src/lib/site";
import { pageMetadata } from "../src/lib/pageMetadata";
import { LATIN_WORD_ISSUE, checkCustomerText } from "../src/lib/agentMission/text";

vi.mock("next/font/local", () => ({
  default: () => ({ variable: "--font-stub", className: "font-stub" }),
}));

type RouteModule = { metadata?: Metadata };

const TITLE = "ديجر — مصادر متاحة جاهزة للتحليل";
const DESCRIPTION =
  "منصة عربية تجمع البيانات من مصادر متاحة علنًا وتجهّزها للتحليل في ملف Excel أو CSV، وتدفع مقابل ما يصلك فقط.";
const PEOPLE_DESCRIPTION =
  "من يقرر في الشركة: مسمّاه الوظيفي وشركته وبريد عمله وهاتف مكتبه، ما توفّر منها في المصدر.";
const OG_MEDIA = [
  { url: "/og-image.png", width: 1200, height: 630, alt: "ديجر — ماذا تريد أن تعرف؟" },
];

const APPROVED_PLATFORMS = new Set([
  "google", "web", "ai-search", "facebook", "tiktok", "instagram", "youtube",
  "x", "linkedin", "meta-ads", "tiktok-ads", "companies", "people", "amazon",
]);

const EXPECTED_SITEMAP_DATES: Record<string, string> = {
  "/": "2026-12-20T17:18:41Z",
  "/calculator": "2026-12-20T19:06:12Z",
  "/contact": "2026-12-20T14:36:14Z",
  "/for/journalists": "2026-12-20T14:36:14Z",
  "/for/marketing-agencies": "2026-12-20T14:36:14Z",
  "/for/researchers": "2026-12-20T14:36:14Z",
  "/for/sales-teams": "2026-12-20T14:36:14Z",
  "/help": "2026-12-20T14:36:14Z",
  "/legal/acceptable-use": "2026-12-20T17:18:41Z",
  "/legal/cookies": "2026-12-20T17:18:41Z",
  "/legal/privacy": "2026-12-20T17:18:41Z",
  "/legal/refunds": "2026-12-20T17:18:41Z",
  "/legal/terms": "2026-12-20T17:18:41Z",
  "/pricing": "2026-12-20T17:18:41Z",
  "/services": "2026-12-20T14:36:14Z",
  "/services/ai-search": "2026-12-20T14:36:14Z",
  "/services/amazon": "2026-12-20T14:36:14Z",
  "/services/companies": "2026-12-20T14:36:14Z",
  "/services/facebook": "2026-12-20T14:36:14Z",
  "/services/google": "2026-12-20T14:36:14Z",
  "/services/instagram": "2026-12-20T14:36:14Z",
  "/services/linkedin": "2026-12-20T14:36:14Z",
  "/services/meta-ads": "2026-12-20T14:36:14Z",
  "/services/people": "2026-12-20T14:36:14Z",
  "/services/tiktok": "2026-12-20T14:36:14Z",
  "/services/tiktok-ads": "2026-12-20T14:36:14Z",
  "/services/web": "2026-12-20T14:36:14Z",
  "/services/x": "2026-12-20T14:36:14Z",
  "/services/youtube": "2026-12-20T14:36:14Z",
};

const literalRoutes: Record<string, () => Promise<RouteModule>> = {
  "/": async () => HomeModule,
  "/services": async () => ServicesModule,
  "/pricing": async () => PricingModule,
  "/help": async () => HelpModule,
  "/contact": async () => ContactModule,
  "/calculator": async () => CalculatorModule,
  "/legal/terms": async () => TermsModule,
  "/legal/privacy": async () => PrivacyModule,
  "/legal/refunds": async () => RefundsModule,
  "/legal/acceptable-use": async () => AcceptableUseModule,
  "/legal/cookies": async () => CookiesModule,
  "/login": async () => LoginModule,
  "/register": async () => RegisterModule,
};

async function metadataForPath(pathname: string): Promise<Metadata> {
  const loader = literalRoutes[pathname];
  if (loader) return (await loader()).metadata ?? {};
  const platformMatch = /^\/services\/([^/]+)$/.exec(pathname);
  if (platformMatch) {
    return PlatformModule.generateMetadata({ params: Promise.resolve({ platform: platformMatch[1] }) });
  }
  const segmentMatch = /^\/for\/([^/]+)$/.exec(pathname);
  if (segmentMatch) {
    return SegmentModule.generateMetadata({ params: Promise.resolve({ segment: segmentMatch[1] }) });
  }
  throw new Error(`seo-canonical: no route mapped for ${pathname}`);
}

const FIXED_COPY: Record<string, { title?: string; description?: string }> = {
  "/": {},
  "/services": {
    title: "خدماتنا",
    description:
      "تصفح خدمات ديجر على كل منصة ومصدر: تعليقات ومنشورات وشركات وصناع قرار وبيانات تواصل، مع عدد الخدمات في كل منصة، والسعر يظهر بالنقاط قبل الموافقة.",
  },
  "/pricing": {
    title: "الأسعار",
    description:
      "تعرّف على تكلفة التسليم الكامل والحجز المؤقت قبل موافقتك، وكم تساوي النقطة الواحدة، وكيف تشحن رصيدك عبر إنستاباي خطوة بخطوة.",
  },
  "/help": {
    title: "مركز المساعدة",
    description:
      "أجوبة قصيرة عن أسئلة العملاء: كيف أطلب، وكيف تعمل النقاط، وماذا يحدث عند الاعتماد، وكيف أستلم ملفاتي، وماذا لو وصلني أقل مما طلبت أو تعذّر الطلب.",
  },
  "/contact": {
    title: "تواصل معنا",
    description:
      "راسل فريق ديجر في أي وقت: اكتب سؤالك أو مشكلتك في طلب بعينه، وسنرد عليك على بريدك الإلكتروني، أو كلّمنا مباشرة على واتساب من نفس الصفحة.",
  },
  "/calculator": {
    title: "حاسبة تكلفة طلبك",
    description:
      "حاسبة تكلفة طلبك بطريقتين: اكتب مبلغًا بالجنيه لترى كم نتيجة تقريبًا يشتريه لكل نوع بيانات، أو اختر نوع البيانات وعددها لترى النقاط والجنيه.",
  },
  "/legal/terms": {
    title: "الشروط والأحكام",
    description:
      "شروط وأحكام استخدام منصة ديجر: ما تقدّمه الخدمة، والمصادر المتاحة التي نجمع منها، وكيف تُحتسب النقاط، وماذا يحدث لبقية رصيدك.",
  },
  "/legal/privacy": {
    title: "سياسة الخصوصية",
    description:
      "سياسة خصوصية ديجر: ما البيانات التي نجمعها منك، ولماذا نحتاجها، ومن يطّلع عليها، ومتى نحذفها، وحقوقك في طلب نسخة أو تصحيح أو حذف.",
  },
  "/legal/refunds": {
    title: "سياسة الرصيد وإلغاء الطلبات",
    description:
      "سياسة الرصيد في ديجر: كيف تشحن نقاطك، ومتى يحجز الطلب مبلغًا مؤقتًا، ومتى يُخصم منك مقابل ما وصل فقط، وماذا يحدث لغير المستخدم.",
  },
  "/legal/acceptable-use": {
    title: "سياسة الاستخدام المقبول",
    description:
      "سياسة الاستخدام المقبول: ما يُسمح بجمعه من البيانات وما يُمنع، ومسؤوليتك عن مشروعية الغرض، وحقنا في إيقاف أي طلب يخالف هذه السياسة.",
  },
  "/legal/cookies": {
    title: "إشعار ملفات تعريف الارتباط",
    description:
      "إشعار ملفات تعريف الارتباط: ما الملفات التي نستخدمها لتشغيل المنصة وحفظ جلستك، وكيف تتحكم فيها أو تحذفها من متصفحك في أي وقت.",
  },
  "/login": {
    title: "تسجيل الدخول",
    description:
      "سجّل الدخول إلى حسابك في ديجر لمتابعة طلباتك، ومعرفة رصيد نقاطك، وتنزيل الملفات التي سُلّمت لك في كل طلب بالتفصيل من مكان واحد.",
  },
  "/register": {
    title: "إنشاء حساب جديد",
    description:
      "أنشئ حسابك في ديجر وابدأ طلبك الأول: اشحن رصيدك، واكتب طلبك بالعربية كما تقوله لزميل، وراجع الخطة وسعرها في النقاط قبل أن توافق.",
  },
};

const NOT_FOUND_COPY = {
  title: "الصفحة غير موجودة",
  description:
    "الرابط الذي فتحته غير موجود أو تم نقل الصفحة. ابدأ من الصفحة الرئيسية، أو تصفّح كتالوج الخدمات، أو اكتب لنا سؤالك وسنساعدك.",
};

const SEGMENT_LENGTHS = {
  "marketing-agencies": 151,
  researchers: 153,
  journalists: 141,
  "sales-teams": 144,
} as const;

const SEGMENT_OUTPUTS: Record<keyof typeof SEGMENT_LENGTHS, string> = {
  "marketing-agencies":
    "وكالات التسويق: اسمع جمهور العلامة وجمهور منافسيها من تعليقاتهم في ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.",
  researchers:
    "الباحثون والأكاديميون: عيّنة منظمة من النقاش العام حول موضوع بحثك في ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.",
  journalists:
    "الصحفيون: كيف تفاعل الناس مع الحدث؟ اجمع الردود بسرعة في ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.",
  "sales-teams":
    "فرق المبيعات للشركات: قائمة شركات مستهدفة، ومن يقرر فيها في ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.",
};

function expectedPlatformDescription(slug: string): string {
  const entry = getPlatformEntryBySlug(slug)!;
  const p = entry.platform;
  const countPart = `${servicesCountAr(p.services.length)} في ديجر`;
  const tails = [
    "والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة.",
    "اطلب البيانات بالعربية، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة.",
    "اطلب البيانات بالعربية من ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتظهر النتائج في ملف منظم.",
    "اطلب البيانات بالعربية من ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتظهر النتائج في ملف منظم جاهز للتحليل.",
  ];
  const headWithDesc = `${p.nameAr}: ${p.descAr.replace(/\.$/, "")}`;
  for (const head of [headWithDesc, p.nameAr]) {
    for (const tail of tails) {
      const candidate = `${head} ${countPart}، ${tail}`;
      if (candidate.length >= 120 && candidate.length <= 155) return candidate;
    }
  }
  throw new Error(`No fitting description for platform ${slug}`);
}

const ALL_PLATFORM_SLUGS = getPlatformEntries().map((e) => e.platform.slug);
const ROUTE_URLS = [
  ...Object.keys(FIXED_COPY),
  ...ALL_PLATFORM_SLUGS.map((s) => `/services/${s}`),
  ...SEGMENTS.map((s) => `/for/${s.slug}`),
].map((p) => new URL(p, "https://diger.tech/").href);

const SITEMAP_URLS = sitemap().map((entry) => entry.url);

describe("E2E4 · R1 copy and length contracts", () => {
  it("each fixed route keeps its exact title and description (only home inherits root description)", async () => {
    for (const [pathname, copy] of Object.entries(FIXED_COPY)) {
      const metadata = await metadataForPath(pathname);
      expect(metadata.title, pathname).toEqual(copy.title);
      expect(metadata.description, pathname).toEqual(copy.description);
      if (copy.title) {
        expect(checkCustomerText(copy.title).issues, `${pathname} title`).toEqual([]);
        expect(copy.title, `${pathname} title`).not.toMatch(/[A-Za-z0-9]/);
      }
      if (copy.description) {
        expect(checkCustomerText(copy.description).issues, `${pathname} desc`).toEqual([]);
        expect(copy.description, `${pathname} desc`).not.toMatch(/[A-Za-z0-9]/);
        expect(copy.description.length, `${pathname} len`).toBeGreaterThanOrEqual(120);
        expect(copy.description.length, `${pathname} len`).toBeLessThanOrEqual(155);
      }
    }
  });

  it("404 exports its own title, description, noindex, and zero canonical/og:url", () => {
    const meta = NotFoundModule.metadata!;
    expect(meta).toBeDefined();
    expect(meta.title).toBe(NOT_FOUND_COPY.title);
    expect(meta.description).toBe(NOT_FOUND_COPY.description);
    expect(meta.robots).toMatchObject({ index: false });
    expect(meta.alternates?.canonical).toBeUndefined();
    expect(meta.openGraph?.url).toBeUndefined();
    expect(checkCustomerText(NOT_FOUND_COPY.description).issues).toEqual([]);
    expect(NOT_FOUND_COPY.description.length).toBeGreaterThanOrEqual(120);
    expect(NOT_FOUND_COPY.description.length).toBeLessThanOrEqual(155);
  });

  it("the root layout keeps the same default title and description", () => {
    const root = RootLayoutModule.metadata!;
    expect(root.title).toEqual({ default: TITLE, template: "%s — ديجر" });
    expect(root.description).toBe(DESCRIPTION);
    expect(DESCRIPTION.length).toBe(108);
  });

  it("the owner-approved home description passes the customer-text guard with only the accepted Latin issue", () => {
    expect(checkCustomerText(DESCRIPTION).issues).toEqual([LATIN_WORD_ISSUE]);
  });

  it("each platform page keeps its catalog name, services suffix and COPY §2 description (120–155)", async () => {
    const lengths: Array<{ slug: string; len: number }> = [];
    for (const { platform } of PlatformModule.generateStaticParams()) {
      const entry = getPlatformEntryBySlug(platform)!;
      const expected = expectedPlatformDescription(platform);
      const metadata = await metadataForPath(`/services/${platform}`);
      expect(metadata.title, platform).toBe(`${entry.platform.nameAr} — خدماتنا`);
      expect(metadata.description, platform).toBe(expected);
      expect(expected.length, platform).toBeGreaterThanOrEqual(120);
      expect(expected.length, platform).toBeLessThanOrEqual(155);
      expect(checkCustomerText(expected).issues, platform).toEqual([]);
      expect(expected, platform).not.toMatch(/[A-Za-z0-9]/);
      lengths.push({ slug: platform, len: expected.length });
    }
    const naver = lengths.find((x) => x.slug === "naver")!;
    const kick = lengths.find((x) => x.slug === "kick")!;
    expect(naver.len).toBe(120);
    expect(kick.len).toBe(153);
  });

  it("each segment page keeps its segment name and COPY §3 description with exact lengths", async () => {
    for (const segment of SEGMENTS) {
      const slug = segment.slug as keyof typeof SEGMENT_LENGTHS;
      const metadata = await metadataForPath(`/for/${slug}`);
      expect(metadata.title, slug).toBe(segment.nameAr);
      expect(metadata.description, slug).toBe(SEGMENT_OUTPUTS[slug]);
      expect(String(metadata.description).length, slug).toBe(SEGMENT_LENGTHS[slug]);
      expect(String(metadata.description).length, slug).toBeGreaterThanOrEqual(120);
      expect(String(metadata.description).length, slug).toBeLessThanOrEqual(155);
      expect(checkCustomerText(String(metadata.description)).issues, slug).toEqual([]);
      expect(String(metadata.description), slug).not.toMatch(/[A-Za-z0-9]/);
    }
  });
});

describe("E2E4 · R2 route inventory, sitemap, and self canonical", () => {
  it("route inventory is 101 platforms + 4 segments + 13 fixed = 118, and static params match sources", () => {
    expect(ALL_PLATFORM_SLUGS).toHaveLength(101);
    expect(SEGMENTS).toHaveLength(4);
    expect(Object.keys(FIXED_COPY)).toHaveLength(13);
    expect(ROUTE_URLS).toHaveLength(118);

    const staticPlatforms = PlatformModule.generateStaticParams().map((p) => p.platform);
    expect(new Set(staticPlatforms).size).toBe(staticPlatforms.length);
    expect([...staticPlatforms].sort()).toEqual([...ALL_PLATFORM_SLUGS].sort());

    const staticSegments = SegmentModule.generateStaticParams().map((s) => s.segment);
    expect(new Set(staticSegments).size).toBe(staticSegments.length);
    expect([...staticSegments].sort()).toEqual(SEGMENTS.map((s) => s.slug).sort());

    for (const slug of APPROVED_PLATFORMS) {
      expect(ALL_PLATFORM_SLUGS, slug).toContain(slug);
    }
  });

  it("sitemap contains exactly 29 approved URLs (11 fixed + 4 segments + 14 approved platforms)", () => {
    const expectedPaths = [
      ...Object.keys(FIXED_COPY).filter((p) => p !== "/login" && p !== "/register"),
      ...SEGMENTS.map((s) => `/for/${s.slug}`),
      ...[...APPROVED_PLATFORMS].map((s) => `/services/${s}`),
    ];
    const expectedUrls = expectedPaths.map((p) => new URL(p, "https://diger.tech/").href).sort();
    expect(SITEMAP_URLS).toHaveLength(29);
    expect(new Set(SITEMAP_URLS).size).toBe(29);
    expect([...SITEMAP_URLS].sort()).toEqual(expectedUrls);
    expect(SITEMAP_URLS.filter((u) => new URL(u).pathname === "/")).toHaveLength(1);
    for (const slug of ALL_PLATFORM_SLUGS) {
      const url = `https://diger.tech/services/${slug}`;
      expect(SITEMAP_URLS.includes(url), slug).toBe(APPROVED_PLATFORMS.has(slug));
    }
  });

  it("sitemap lastModified dates are deterministic across two frozen clocks (2030 and 2040)", async () => {
    const expectedPairs = Object.entries(EXPECTED_SITEMAP_DATES).sort(([a], [b]) => a.localeCompare(b));
    for (const isoNow of ["2030-01-01T00:00:00.000Z", "2040-01-01T00:00:00.000Z"]) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(isoNow));
      try {
        vi.resetModules();
        const mod = (await import("../src/app/sitemap")) as { default: typeof sitemap };
        const entries = mod.default();
        const actualPairs = entries
          .map((e) => {
            const lm = e.lastModified instanceof Date ? e.lastModified.toISOString() : String(e.lastModified);
            expect(new Date(lm).toISOString().replace(".000Z", "Z")).toBe(lm);
            return [new URL(e.url).pathname, lm] as [string, string];
          })
          .sort(([a], [b]) => a.localeCompare(b));
        expect(actualPairs, isoNow).toEqual(expectedPairs);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("an unmapped path fails with its path", async () => {
    await expect(metadataForPath("/no-such-route")).rejects.toThrow("/no-such-route");
  });

  it("the root layout declares metadataBase https://diger.tech/", () => {
    const root = RootLayoutModule.metadata!;
    expect(String(root.metadataBase)).toBe("https://diger.tech/");
  });

  it.each(ROUTE_URLS.map((url) => [url]))("self metadata %s", async (url) => {
    const pathname = new URL(url).pathname;
    const metadata = await metadataForPath(pathname);
    expect(metadata.alternates?.canonical, pathname).toBe(pathname);
    expect(metadata.openGraph?.url, pathname).toBe(pathname);
    expect(String(metadata.alternates?.canonical), pathname).not.toMatch(/[?#]/);
    expect(String(metadata.openGraph?.url), pathname).not.toMatch(/[?#]/);
    const base = RootLayoutModule.metadata!.metadataBase!;
    expect(new URL(String(metadata.alternates!.canonical), base).href, pathname).toBe(url);
    expect(new URL(String(metadata.openGraph!.url), base).href, pathname).toBe(url);
  });
});

describe("E2E4 · R3 inputs never leak", () => {
  it.each([
    ["platform", async () => PlatformModule.generateMetadata({ params: Promise.resolve({ platform: "no-such-platform" }) })],
    ["segment", async () => SegmentModule.generateMetadata({ params: Promise.resolve({ segment: "no-such-segment" }) })],
  ])("an absent %s slug returns {}", async (_label, run) => {
    expect(await run()).toEqual({});
  });

  it("the root layout keeps no canonical and no og:url", () => {
    const root = RootLayoutModule.metadata!;
    expect(root.alternates?.canonical).toBeUndefined();
    expect(root.openGraph?.url).toBeUndefined();
  });

  it("pageMetadata strips a query and a hash and rejects bad paths", () => {
    const clean = pageMetadata("/help?src=test#part");
    expect(clean.alternates?.canonical).toBe("/help");
    expect(clean.openGraph?.url).toBe("/help");
    expect(() => pageMetadata("relative")).toThrow();
    expect(() => pageMetadata("")).toThrow();
    expect(() => pageMetadata("/help/")).toThrow();
    expect(() => pageMetadata("//help")).toThrow();
  });

  it("dynamic generators ignore sibling searchParams without casting", async () => {
    const cleanPlatform = await PlatformModule.generateMetadata({ params: Promise.resolve({ platform: "google" }) });
    const platformVar = {
      params: Promise.resolve({ platform: "google" }),
      searchParams: Promise.resolve({ q: "?src=test#part" }),
    };
    const withSearchPlatform = await PlatformModule.generateMetadata(platformVar);
    expect(withSearchPlatform).toEqual(cleanPlatform);

    const cleanSegment = await SegmentModule.generateMetadata({ params: Promise.resolve({ segment: "marketing-agencies" }) });
    const segmentVar = {
      params: Promise.resolve({ segment: "marketing-agencies" }),
      searchParams: Promise.resolve({ q: "?src=test#part" }),
    };
    const withSearchSegment = await SegmentModule.generateMetadata(segmentVar);
    expect(withSearchSegment).toEqual(cleanSegment);
  });
});

describe("E2E4 · R4 robots policy (accounts + excluded platforms)", () => {
  it("the login and register layouts are noindex", async () => {
    expect((await metadataForPath("/login")).robots, "/login").toMatchObject({ index: false });
    expect((await metadataForPath("/register")).robots, "/register").toMatchObject({ index: false });
  });

  it("excluded platforms export { index: false, follow: true } and KEEP platforms omit robots", async () => {
    for (const slug of ALL_PLATFORM_SLUGS) {
      const meta = await metadataForPath(`/services/${slug}`);
      if (APPROVED_PLATFORMS.has(slug)) {
        expect(meta.robots, slug).toBeUndefined();
      } else {
        expect(meta.robots, slug).toEqual({ index: false, follow: true });
      }
    }
  });

  it("the admin area keeps its X-Robots-Tag noindex", async () => {
    const config = (await import("../next.config.mjs")) as { default: { headers(): Promise<{ source: string; headers: { key: string; value: string }[] }[]> } };
    const rules = await config.default.headers();
    const admin = rules.find((rule) => rule.source === "/admin/:path*");
    expect(admin).toBeDefined();
    expect(admin!.headers).toEqual(expect.arrayContaining([{ key: "X-Robots-Tag", value: "noindex, nofollow" }]));
  });
});

describe("E2E4 · R5 social cards kept across all 118 routes", () => {
  it("the root keeps the full Open Graph and Twitter card", () => {
    const root = RootLayoutModule.metadata!;
    expect(root.openGraph).toMatchObject({
      type: "website",
      siteName: SITE_NAME,
      locale: "ar_EG",
      images: OG_MEDIA,
      title: TITLE,
      description: DESCRIPTION,
    });
    expect(root.twitter).toEqual({
      card: "summary_large_image",
      title: TITLE,
      description: DESCRIPTION,
      images: ["/og-image.png"],
    });
  });

  it("every route keeps the shared media and does not override the root Twitter card", async () => {
    for (const url of ROUTE_URLS) {
      const pathname = new URL(url).pathname;
      const metadata = await metadataForPath(pathname);
      expect(metadata.openGraph, pathname).toMatchObject({
        type: "website",
        siteName: SITE_NAME,
        locale: "ar_EG",
        images: OG_MEDIA,
      });
      expect(metadata.openGraph?.title, pathname).toBeUndefined();
      expect(metadata.openGraph?.description, pathname).toBeUndefined();
      expect(metadata.twitter, pathname).toBeUndefined();
    }
  });
});

describe.runIf(process.env.E1_BUILT === "1")("E2E4 · rendered HTML (E1_BUILT=1, 117 built + _not-found)", () => {
  type JsdomInstance = { window: { document: Document; close(): void } };
  const loadDom = (file: string): JsdomInstance => {
    const req = createRequire(import.meta.url);
    const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
    return new JSDOM(readFileSync(file, "utf8"));
  };

  function oneValue(doc: Document, selector: string, attr?: string): string {
    const nodes = doc.querySelectorAll(selector);
    expect(nodes, selector).toHaveLength(1);
    const raw = attr ? nodes[0].getAttribute(attr) : nodes[0].textContent;
    expect(raw, selector).not.toBeNull();
    expect(raw!.trim().length, selector).toBeGreaterThan(0);
    return raw!;
  }

  const DYNAMIC_EXCEPTION = "/contact";
  const renderedUrls = ROUTE_URLS.filter((url) => new URL(url).pathname !== DYNAMIC_EXCEPTION);
  const htmlFileFor = (pathname: string) =>
    pathname === "/" ? ".next/server/app/index.html" : `.next/server/app${pathname}.html`;

  const expectedTitleAndDescription = (pathname: string): { title: string; description: string } => {
    const fixed = FIXED_COPY[pathname];
    if (fixed) {
      return {
        title: fixed.title ? `${fixed.title} — ديجر` : TITLE,
        description: fixed.description ?? DESCRIPTION,
      };
    }
    const platformMatch = /^\/services\/([^/]+)$/.exec(pathname);
    if (platformMatch) {
      const entry = getPlatformEntryBySlug(platformMatch[1])!;
      return {
        title: `${entry.platform.nameAr} — خدماتنا — ديجر`,
        description: expectedPlatformDescription(platformMatch[1]),
      };
    }
    const segmentMatch = /^\/for\/([^/]+)$/.exec(pathname);
    if (segmentMatch) {
      const segment = SEGMENTS.find((entry) => entry.slug === segmentMatch[1])!;
      return {
        title: `${segment.nameAr} — ديجر`,
        description: SEGMENT_OUTPUTS[segment.slug as keyof typeof SEGMENT_LENGTHS],
      };
    }
    throw new Error(`seo-canonical rendered: no copy mapped for ${pathname}`);
  };

  it("rendered inventory has 117 built files", () => {
    expect(renderedUrls).toHaveLength(117);
  });

  it.each(renderedUrls.map((url) => [url]))("rendered %s", (url) => {
    const pathname = new URL(url).pathname;
    const file = htmlFileFor(pathname);
    expect(existsSync(file), `missing expected HTML ${file}`).toBe(true);
    const dom = loadDom(file);
    try {
      const doc = dom.window.document;
      expect(new URL(oneValue(doc, 'link[rel="canonical"]', "href")).href, pathname).toBe(url);
      expect(new URL(oneValue(doc, 'meta[property="og:url"]', "content")).href, pathname).toBe(url);

      const { title, description } = expectedTitleAndDescription(pathname);
      expect(oneValue(doc, "title"), pathname).toBe(title);
      expect(oneValue(doc, 'meta[property="og:title"]', "content"), pathname).toBe(title);
      expect(oneValue(doc, 'meta[name="description"]', "content"), pathname).toBe(description);
      expect(oneValue(doc, 'meta[property="og:description"]', "content"), pathname).toBe(description);

      expect(oneValue(doc, 'meta[property="og:type"]', "content"), pathname).toBe("website");
      expect(oneValue(doc, 'meta[property="og:site_name"]', "content"), pathname).toBe(SITE_NAME);
      expect(oneValue(doc, 'meta[property="og:locale"]', "content"), pathname).toBe("ar_EG");
      expect(new URL(oneValue(doc, 'meta[property="og:image"]', "content")).pathname, pathname).toBe("/og-image.png");
      expect(oneValue(doc, 'meta[property="og:image:width"]', "content"), pathname).toBe("1200");
      expect(oneValue(doc, 'meta[property="og:image:height"]', "content"), pathname).toBe("630");
      expect(oneValue(doc, 'meta[property="og:image:alt"]', "content"), pathname).toBe("ديجر — ماذا تريد أن تعرف؟");
      expect(oneValue(doc, 'meta[name="twitter:card"]', "content"), pathname).toBe("summary_large_image");
      expect(oneValue(doc, 'meta[name="twitter:title"]', "content"), pathname).toBe(TITLE);
      expect(oneValue(doc, 'meta[name="twitter:description"]', "content"), pathname).toBe(DESCRIPTION);
      expect(new URL(oneValue(doc, 'meta[name="twitter:image"]', "content")).pathname, pathname).toBe("/og-image.png");

      const platformMatch = /^\/services\/([^/]+)$/.exec(pathname);
      if (platformMatch) {
        const slug = platformMatch[1];
        if (APPROVED_PLATFORMS.has(slug)) {
          const robots = Array.from(doc.querySelectorAll('meta[name="robots"]'));
          for (const node of robots) {
            expect(node.getAttribute("content") ?? "", slug).not.toMatch(/\b(noindex|none)\b/i);
          }
        } else {
          const tokens = oneValue(doc, 'meta[name="robots"]', "content")
            .split(",")
            .map((t) => t.trim().toLowerCase())
            .sort();
          expect(tokens, slug).toEqual(["follow", "noindex"]);
        }
      }
    } finally {
      dom.window.close();
    }
  });

  it("404 built HTML (_not-found.html) has unique title, description, noindex, and zero canonical/og:url", () => {
    const file = ".next/server/app/_not-found.html";
    expect(existsSync(file)).toBe(true);
    const dom = loadDom(file);
    try {
      const doc = dom.window.document;
      expect(oneValue(doc, "title")).toBe(`${NOT_FOUND_COPY.title} — ديجر`);
      expect(oneValue(doc, 'meta[name="description"]', "content")).toBe(NOT_FOUND_COPY.description);
      const robots = Array.from(doc.querySelectorAll('meta[name="robots"]')).map((n) => n.getAttribute("content") ?? "");
      expect(robots.length).toBeGreaterThanOrEqual(1);
      expect(robots.some((c) => /\bnoindex\b/i.test(c))).toBe(true);
      expect(robots.some((c) => /\bindex\b/i.test(c))).toBe(false);
      expect(doc.querySelectorAll('link[rel="canonical"]')).toHaveLength(0);
      expect(doc.querySelectorAll('meta[property="og:url"]')).toHaveLength(0);
    } finally {
      dom.window.close();
    }
  });

  it("oneValue rejects absent, empty, identical duplicate, and conflicting duplicate tags", () => {
    const req = createRequire(import.meta.url);
    const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
    const baseHtml = readFileSync(htmlFileFor("/services"), "utf8");

    const checkRejects = (html: string, selector: string, attr?: string) => {
      const d = new JSDOM(html);
      try {
        expect(() => oneValue(d.window.document, selector, attr)).toThrow();
      } finally {
        d.window.close();
      }
    };

    checkRejects(baseHtml.replace(/<meta property="og:title"[^>]*>/g, ""), 'meta[property="og:title"]', "content");
    checkRejects(baseHtml.replace(/<meta name="description"[^>]*>/, '<meta name="description" content="   ">'), 'meta[name="description"]', "content");
    checkRejects(baseHtml.replace("</head>", '<meta property="og:title" content="dup"></head>'), 'meta[property="og:title"]', "content");
    checkRejects(baseHtml.replace("</head>", '<meta name="twitter:image" content="https://diger.tech/og-image.png"></head>'), 'meta[name="twitter:image"]', "content");
  });

  it("the people page shows the approved description in the document, in the social card and in the visible paragraph", () => {
    const dom = loadDom(htmlFileFor("/services/people"));
    try {
      const doc = dom.window.document;
      expect(oneValue(doc, 'meta[name="description"]', "content")).toBe(expectedPlatformDescription("people"));
      expect(oneValue(doc, 'meta[property="og:description"]', "content")).toBe(expectedPlatformDescription("people"));
      const visibleParagraphs = Array.from(doc.querySelectorAll("p")).filter((p) =>
        (p.textContent ?? "").includes(PEOPLE_DESCRIPTION)
      );
      expect(visibleParagraphs).toHaveLength(1);
      expect(doc.body.textContent).not.toContain("مع حالة التحقق");
    } finally {
      dom.window.close();
    }
  });

  it("the renamed people service is on the page exactly once, with its approved explanation", () => {
    const dom = loadDom(htmlFileFor("/services/people"));
    try {
      const doc = dom.window.document;
      const items = Array.from(doc.querySelectorAll("li")).filter((item) => (item.textContent ?? "").includes("إثراء بيانات شخص"));
      expect(items).toHaveLength(1);
      expect(items[0].textContent).toContain("تثري بيانات شخص معيّن عندما يتوفّر له بريد إلكتروني في المصدر.");
      expect(doc.body.textContent).not.toContain("إثراء بيانات شخص مع اشتراط بريد");
    } finally {
      dom.window.close();
    }
  });

  it("the terms page shows the approved first and fifth sections", () => {
    const dom = loadDom(htmlFileFor("/legal/terms"));
    try {
      const doc = dom.window.document;
      const body = doc.body.textContent ?? "";
      expect(body).toContain("ديجر منصة متخصصة تساعد الباحثين والمؤسسات على تصميم خطط استخراج وتنظيم البيانات من المصادر العامة المتاحة وتنفيذها بعد موافقتهم الصريحة، وتسليم النتائج في ملفات إكسل منظمة أو ملفات جدولية مفصولة بفواصل.");
      expect(body).toContain("٥. حدود المسؤولية");
      expect(body).toContain("نبذل أقصى جهد للتحقق، ولا نضمن حداثة كل معلومة. تقع على العميل مسؤولية استخدام النتائج وفق الأنظمة وشروط المصادر.");
      expect(body).not.toContain("ونوضح حالة التحقق لكل خانة");
      expect(body).not.toContain("٥. حدود المسؤولية والتحقق المنهجي");
      expect(body).not.toContain("النتائج المعتمدة");
    } finally {
      dom.window.close();
    }
  });

  it("the login and register pages render a noindex robots tag", () => {
    for (const pathname of ["/login", "/register"]) {
      const dom = loadDom(htmlFileFor(pathname));
      try {
        const robots = dom.window.document.querySelectorAll('meta[name="robots"]');
        expect(robots, pathname).toHaveLength(1);
        expect(robots[0].getAttribute("content"), pathname).toContain("noindex");
      } finally {
        dom.window.close();
      }
    }
  });
});
