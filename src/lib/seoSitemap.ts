import seoSitemapData from "./seoSitemap.data.json";

const data: {
  indexedPlatformSlugs: string[];
  lastmod: Record<string, string>;
} = seoSitemapData;

export const INDEXED_PLATFORM_SLUGS: ReadonlySet<string> = new Set(data.indexedPlatformSlugs);

export function isPlatformIndexed(slug: string): boolean {
  return INDEXED_PLATFORM_SLUGS.has(slug);
}

export const SITEMAP_LASTMOD: Readonly<Record<string, string>> = data.lastmod;

export function lastmodFor(path: string): string {
  if (!Object.prototype.hasOwnProperty.call(SITEMAP_LASTMOD, path)) {
    throw new Error(`seoSitemap: missing lastmod for ${path}`);
  }
  return SITEMAP_LASTMOD[path]!;
}
