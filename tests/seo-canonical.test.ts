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
import * as PlatformModule from "../src/app/services/[platform]/page";
import * as SegmentModule from "../src/app/for/[segment]/page";

import sitemap from "../src/app/sitemap";
import { getPlatformEntryBySlug } from "../src/lib/servicesCatalogView";
import { SEGMENTS } from "../src/lib/segments";
import { SITE_NAME } from "../src/lib/site";
import { pageMetadata } from "../src/lib/pageMetadata";
import { LATIN_WORD_ISSUE, checkCustomerText } from "../src/lib/agentMission/text";

/**
 * E1 canonical and Open Graph (DT-20261220-sec-seo-audit).
 *
 * Every sitemap URL must carry its OWN self canonical and its own og:url, match the rendered title and
 * description exactly, and keep the shared social media. The root layout must stop pointing every page at the home URL.
 *
 * Two groups:
 *  - the export walk runs always (CI, no build): imports the real route modules and sitemap and checks the route exports.
 *  - the rendered walk runs only with E1_BUILT=1 against a fresh local build (`.next/server/app/*.html`), so a normal
 *    test run never needs a build.
 *
 * `next/font/local` is a compile-time boundary: only it is stubbed, so the root layout module can be imported in node.
 * The page components are imported but never rendered; no Supabase, server or provider is touched.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ variable: "--font-stub", className: "font-stub" }),
}));

type RouteModule = { metadata?: Metadata };

const TITLE = "ديجر — مصادر متاحة جاهزة للتحليل";
/** The owner-approved home description (Megz, D-0670): the delivery is Excel or CSV, and nothing else is promised. */
const DESCRIPTION =
  "منصة عربية تجمع البيانات من مصادر متاحة علنًا وتجهّزها للتحليل في ملف Excel أو CSV، وتدفع مقابل ما يصلك فقط.";
/** The people platform description (D-0672): an independent literal, never read from the module under test. */
const PEOPLE_DESCRIPTION =
  "من يقرر في الشركة: مسمّاه الوظيفي وشركته وبريد عمله وهاتف مكتبه، ما توفّر منها في المصدر.";
const OG_MEDIA = [
  { url: "/og-image.png", width: 1200, height: 630, alt: "ديجر — ماذا تريد أن تعرف؟" },
];

/** Literal paths from the point table, each mapped to its route module. Login/register layouts may be absent on a base checkout. */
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
  "/login": async () => optionalModule("../src/app/login/layout"),
  "/register": async () => optionalModule("../src/app/register/layout"),
};

/** A route module that may not exist yet: a missing login/register layout yields empty metadata, never a skipped row. */
async function optionalModule(path: string): Promise<RouteModule> {
  try {
    return (await import(/* @vite-ignore */ path)) as RouteModule;
  } catch {
    return {};
  }
}

/** The metadata a route exports for one pathname (static export or the dynamic generator), or a hard failure when unmapped. */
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

/** The exact copy each fixed route must keep (independent literals, not read from the route under test). Title-only entries keep the root description. */
const FIXED_COPY: Record<string, { title?: string; description?: string }> = {
  "/": {},
  "/services": {
    title: "خدماتنا",
    description:
      "كل ما يجمعه ديجر من بيانات: القطاعات والمنصات والخدمات، وصناع القرار وبيانات التواصل المهنية.",
  },
  "/pricing": { title: "الأسعار", description: "تعرّف على تكلفة التسليم الكامل والحجز المؤقت لخطة طلبك." },
  "/help": {
    title: "مركز المساعدة",
    description:
      "كيف تطلب، وكيف تعمل النقاط، وماذا يحدث عند الاعتماد، وكيف تستلم ملفاتك، وما سياسة الحجز المؤقت.",
  },
  "/contact": { title: "تواصل معنا", description: "اكتب لنا مشكلتك أو سؤالك وسنرد عليك على بريدك الإلكتروني." },
  "/calculator": { title: "حاسبة التكلفة" },
  "/legal/terms": { title: "الشروط والأحكام" },
  "/legal/privacy": { title: "سياسة الخصوصية" },
  "/legal/refunds": { title: "سياسة الرصيد وإلغاء الطلبات" },
  "/legal/acceptable-use": { title: "سياسة الاستخدام المقبول" },
  "/legal/cookies": { title: "إشعار ملفات تعريف الارتباط" },
  "/login": {},
  "/register": {},
};

/** The routes that carry no description of their own, so they show the root description (the E3 matrix). */
const INHERITED_ROOT_DESCRIPTION = [
  "/",
  "/calculator",
  "/legal/terms",
  "/legal/privacy",
  "/legal/refunds",
  "/legal/acceptable-use",
  "/legal/cookies",
  "/login",
  "/register",
];

const SITEMAP_URLS = sitemap().map((entry) => entry.url);

describe("E1 · R1 copy", () => {
  it("each fixed route keeps its exact title and description (title-only entries keep the root description)", async () => {
    for (const [pathname, copy] of Object.entries(FIXED_COPY)) {
      const metadata = await metadataForPath(pathname);
      expect(metadata.title, pathname).toEqual(copy.title);
      expect(metadata.description, pathname).toEqual(copy.description);
    }
  });

  it("the root layout keeps the same default title and description", () => {
    const root = RootLayoutModule.metadata!;
    expect(root.title).toEqual({ default: TITLE, template: "%s — ديجر" });
    expect(root.description).toBe(DESCRIPTION);
  });

  it("the owner-approved description passes the customer-text guard with only the accepted Latin issue", () => {
    expect(checkCustomerText(DESCRIPTION).issues).toEqual([LATIN_WORD_ISSUE]);
  });

  it("the nine routes without a description of their own show the root description", async () => {
    const root = RootLayoutModule.metadata!;
    expect(root.description).toBe(DESCRIPTION);
    for (const pathname of INHERITED_ROOT_DESCRIPTION) {
      const metadata = await metadataForPath(pathname);
      expect(metadata.description ?? root.description, pathname).toBe(DESCRIPTION);
    }
  });

  it("each platform page keeps its catalog name, services suffix and description", async () => {
    for (const { platform } of PlatformModule.generateStaticParams()) {
      const entry = getPlatformEntryBySlug(platform)!;
      const metadata = await metadataForPath(`/services/${platform}`);
      expect(metadata.title, platform).toBe(`${entry.platform.nameAr} — خدماتنا`);
      expect(metadata.description, platform).toBe(entry.platform.descAr);
    }
  });

  it("each segment page keeps its segment name and headline", async () => {
    for (const segment of SEGMENTS) {
      const metadata = await metadataForPath(`/for/${segment.slug}`);
      expect(metadata.title, segment.slug).toBe(segment.nameAr);
      expect(metadata.description, segment.slug).toBe(segment.headlineAr);
    }
  });
});

describe("E1 · R2 self canonical and og:url", () => {
  it("the sitemap inventory is distinct, has exactly one root, and covers the fixed and both dynamic families", () => {
    const paths = SITEMAP_URLS.map((url) => new URL(url).pathname);
    expect(new Set(SITEMAP_URLS).size).toBe(SITEMAP_URLS.length);
    expect(paths.filter((pathname) => pathname === "/")).toHaveLength(1);
    for (const pathname of Object.keys(FIXED_COPY)) expect(paths, pathname).toContain(pathname);
    const platformPaths = new Set(
      PlatformModule.generateStaticParams().map((entry) => `/services/${entry.platform}`),
    );
    const segmentPaths = new Set(SegmentModule.generateStaticParams().map((entry) => `/for/${entry.segment}`));
    expect(new Set(paths.filter((pathname) => pathname.startsWith("/services/")))).toEqual(platformPaths);
    expect(new Set(paths.filter((pathname) => pathname.startsWith("/for/")))).toEqual(segmentPaths);
    expect(SITEMAP_URLS).toContain("https://diger.tech/services/google");
    expect(SITEMAP_URLS).toContain("https://diger.tech/");
    expect(SITEMAP_URLS).toContain("https://diger.tech/services");
    expect(SITEMAP_URLS).toContain("https://diger.tech/pricing");
    expect(SITEMAP_URLS).toContain("https://diger.tech/help");
  });

  it("an unmapped path fails with its path", async () => {
    await expect(metadataForPath("/no-such-route")).rejects.toThrow("/no-such-route");
  });

  it("the root layout declares metadataBase https://diger.tech/", () => {
    const root = RootLayoutModule.metadata!;
    expect(String(root.metadataBase)).toBe("https://diger.tech/");
  });

  it.each(SITEMAP_URLS.map((url) => [url]))("self metadata %s", async (url) => {
    const pathname = new URL(url).pathname;
    const metadata = await metadataForPath(pathname);
    // On the route export itself, the path is stored verbatim (never the home URL, never an absolute URL).
    expect(metadata.alternates?.canonical, pathname).toBe(pathname);
    expect(metadata.openGraph?.url, pathname).toBe(pathname);
    // No query and no fragment may leak into either field.
    expect(String(metadata.alternates?.canonical), pathname).not.toMatch(/[?#]/);
    expect(String(metadata.openGraph?.url), pathname).not.toMatch(/[?#]/);
    // Resolved against the root base, each field must equal the exact sitemap URL (the root means https://diger.tech/).
    const base = RootLayoutModule.metadata!.metadataBase!;
    expect(new URL(String(metadata.alternates!.canonical), base).href, pathname).toBe(url);
    expect(new URL(String(metadata.openGraph!.url), base).href, pathname).toBe(url);
  });
});

describe("E1 · R3 inputs never leak", () => {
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

  it("a dynamic generator ignores extra props (no query reaches the canonical)", async () => {
    const clean = await PlatformModule.generateMetadata({ params: Promise.resolve({ platform: "google" }) });
    const withExtra = await PlatformModule.generateMetadata({
      params: Promise.resolve({ platform: "google", q: "?src=test#part" }),
    } as { params: Promise<{ platform: string }> });
    expect(withExtra).toEqual(clean);
  });
});

describe("E1 · R4 noindex stays", () => {
  it("the login and register layouts are noindex", async () => {
    expect((await metadataForPath("/login")).robots, "/login").toMatchObject({ index: false });
    expect((await metadataForPath("/register")).robots, "/register").toMatchObject({ index: false });
  });

  it("the admin area keeps its X-Robots-Tag noindex", async () => {
    const config = (await import("../next.config.mjs")) as { default: { headers(): Promise<{ source: string; headers: { key: string; value: string }[] }[]> } };
    const rules = await config.default.headers();
    const admin = rules.find((rule) => rule.source === "/admin/:path*");
    expect(admin).toBeDefined();
    expect(admin!.headers).toEqual(expect.arrayContaining([{ key: "X-Robots-Tag", value: "noindex, nofollow" }]));
  });
});

describe("E1 · R5 social cards kept", () => {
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

  it("every sitemap route keeps the shared media and does not override the root Twitter card", async () => {
    for (const url of SITEMAP_URLS) {
      const pathname = new URL(url).pathname;
      const metadata = await metadataForPath(pathname);
      expect(metadata.openGraph, pathname).toMatchObject({
        type: "website",
        siteName: SITE_NAME,
        locale: "ar_EG",
        images: OG_MEDIA,
      });
      // OG text is left empty on purpose: Next fills it from the resolved page title/description.
      expect(metadata.openGraph?.title, pathname).toBeUndefined();
      expect(metadata.openGraph?.description, pathname).toBeUndefined();
      expect(metadata.twitter, pathname).toBeUndefined();
    }
  });
});

describe.runIf(process.env.E1_BUILT === "1")("E1 · rendered HTML (E1_BUILT=1)", () => {
  type JsdomInstance = { window: { document: Document; close(): void } };
  // jsdom is loaded lazily so a normal run (no build) never needs it; the built run needs the dev dependency.
  const loadDom = (file: string): JsdomInstance => {
    const req = createRequire(import.meta.url);
    const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
    return new JSDOM(readFileSync(file, "utf8"));
  };

  // /contact is force-dynamic: it has no prerendered HTML, so its canonical/noindex is checked by the export walk and by QA live.
  const DYNAMIC_EXCEPTION = "/contact";
  const renderedUrls = SITEMAP_URLS.filter((url) => new URL(url).pathname !== DYNAMIC_EXCEPTION);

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
        // The people page is pinned to the approved literal, never to the module under test.
        description: platformMatch[1] === "people" ? PEOPLE_DESCRIPTION : entry.platform.descAr,
      };
    }
    const segmentMatch = /^\/for\/([^/]+)$/.exec(pathname);
    if (segmentMatch) {
      const segment = SEGMENTS.find((entry) => entry.slug === segmentMatch[1])!;
      return { title: `${segment.nameAr} — ديجر`, description: segment.headlineAr };
    }
    throw new Error(`seo-canonical rendered: no copy mapped for ${pathname}`);
  };

  it.each(renderedUrls.map((url) => [url]))("rendered %s", (url) => {
    const pathname = new URL(url).pathname;
    const file = htmlFileFor(pathname);
    expect(existsSync(file), `missing expected HTML ${file}`).toBe(true);
    const dom = loadDom(file);
    try {
      const doc = dom.window.document;
      const canonical = doc.querySelectorAll('link[rel="canonical"]');
      expect(canonical, pathname).toHaveLength(1);
      expect(new URL(canonical[0].getAttribute("href")!).href, pathname).toBe(url);
      const ogUrl = doc.querySelectorAll('meta[property="og:url"]');
      expect(ogUrl, pathname).toHaveLength(1);
      expect(new URL(ogUrl[0].getAttribute("content")!).href, pathname).toBe(url);

      const { title, description } = expectedTitleAndDescription(pathname);
      expect(doc.title, pathname).toBe(title);
      expect(doc.querySelector('meta[property="og:title"]')?.getAttribute("content"), pathname).toBe(doc.title);
      expect(doc.querySelector('meta[name="description"]')?.getAttribute("content"), pathname).toBe(description);
      expect(doc.querySelector('meta[property="og:description"]')?.getAttribute("content"), pathname).toBe(description);

      expect(doc.querySelector('meta[property="og:type"]')?.getAttribute("content"), pathname).toBe("website");
      expect(doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content"), pathname).toBe(SITE_NAME);
      expect(doc.querySelector('meta[property="og:locale"]')?.getAttribute("content"), pathname).toBe("ar_EG");
      expect(new URL(doc.querySelector('meta[property="og:image"]')!.getAttribute("content")!).pathname, pathname).toBe("/og-image.png");
      expect(doc.querySelector('meta[property="og:image:width"]')?.getAttribute("content"), pathname).toBe("1200");
      expect(doc.querySelector('meta[property="og:image:height"]')?.getAttribute("content"), pathname).toBe("630");
      expect(doc.querySelector('meta[property="og:image:alt"]')?.getAttribute("content"), pathname).toBe("ديجر — ماذا تريد أن تعرف؟");
      expect(doc.querySelector('meta[name="twitter:card"]')?.getAttribute("content"), pathname).toBe("summary_large_image");
      expect(doc.querySelector('meta[name="twitter:title"]')?.getAttribute("content"), pathname).toBe(TITLE);
      expect(doc.querySelector('meta[name="twitter:description"]')?.getAttribute("content"), pathname).toBe(DESCRIPTION);
      expect(new URL(doc.querySelector('meta[name="twitter:image"]')!.getAttribute("content")!).pathname, pathname).toBe("/og-image.png");
    } finally {
      dom.window.close();
    }
  });

  it("the home page carries exactly one description, one Open Graph description and one Twitter description, all of them the approved text", () => {
    const dom = loadDom(htmlFileFor("/"));
    try {
      const doc = dom.window.document;
      const documentDescriptions = doc.querySelectorAll('meta[name="description"]');
      const openGraphDescriptions = doc.querySelectorAll('meta[property="og:description"]');
      const twitterDescriptions = doc.querySelectorAll('meta[name="twitter:description"]');
      expect(documentDescriptions).toHaveLength(1);
      expect(openGraphDescriptions).toHaveLength(1);
      expect(twitterDescriptions).toHaveLength(1);
      expect(documentDescriptions[0].getAttribute("content")).toBe(DESCRIPTION);
      expect(openGraphDescriptions[0].getAttribute("content")).toBe(DESCRIPTION);
      expect(twitterDescriptions[0].getAttribute("content")).toBe(DESCRIPTION);
    } finally {
      dom.window.close();
    }
  });

  it("the people page shows the approved description in the document, in the social card and in the visible paragraph", () => {
    const dom = loadDom(htmlFileFor("/services/people"));
    try {
      const doc = dom.window.document;
      expect(doc.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(PEOPLE_DESCRIPTION);
      expect(doc.querySelector('meta[property="og:description"]')?.getAttribute("content")).toBe(PEOPLE_DESCRIPTION);
      expect(doc.body.textContent).toContain(PEOPLE_DESCRIPTION);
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

  it("the not-found page carries neither a canonical nor an og:url", () => {
    const file = ".next/server/app/_not-found.html";
    expect(existsSync(file)).toBe(true);
    const dom = loadDom(file);
    try {
      const doc = dom.window.document;
      expect(doc.querySelectorAll('link[rel="canonical"]')).toHaveLength(0);
      expect(doc.querySelectorAll('meta[property="og:url"]')).toHaveLength(0);
    } finally {
      dom.window.close();
    }
  });
});
