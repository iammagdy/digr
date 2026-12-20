export const INDEXED_PLATFORM_SLUGS: ReadonlySet<string> = new Set([
  "google",
  "web",
  "ai-search",
  "facebook",
  "tiktok",
  "instagram",
  "youtube",
  "x",
  "linkedin",
  "meta-ads",
  "tiktok-ads",
  "companies",
  "people",
  "amazon",
]);

export function isPlatformIndexed(slug: string): boolean {
  return INDEXED_PLATFORM_SLUGS.has(slug);
}

export const SITEMAP_LASTMOD: Readonly<Record<string, string>> = {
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

export function lastmodFor(path: string): string {
  if (!Object.prototype.hasOwnProperty.call(SITEMAP_LASTMOD, path)) {
    throw new Error(`seoSitemap: missing lastmod for ${path}`);
  }
  return SITEMAP_LASTMOD[path]!;
}
