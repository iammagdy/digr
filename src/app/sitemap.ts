import type { MetadataRoute } from "next";
import { SITE_URL } from "../lib/site";
import { SEGMENTS } from "../lib/segments";
import { getPlatformEntries, platformHref } from "../lib/servicesCatalogView";
import { isPlatformIndexed, lastmodFor } from "../lib/seoSitemap";

/** Public indexed pages only; accounts and excluded platforms stay out of the sitemap. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, lastModified: lastmodFor("/"), changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/services`, lastModified: lastmodFor("/services"), changeFrequency: "monthly", priority: 0.8 },
    ...getPlatformEntries()
      .filter(({ platform }) => isPlatformIndexed(platform.slug))
      .map(({ platform }) => {
        const path = platformHref(platform.slug);
        return { url: `${SITE_URL}${path}`, lastModified: lastmodFor(path), changeFrequency: "monthly" as const, priority: 0.5 };
      }),
    { url: `${SITE_URL}/pricing`, lastModified: lastmodFor("/pricing"), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/calculator`, lastModified: lastmodFor("/calculator"), changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/help`, lastModified: lastmodFor("/help"), changeFrequency: "monthly", priority: 0.7 },
    ...SEGMENTS.map((segment) => {
      const path = `/for/${segment.slug}`;
      return { url: `${SITE_URL}${path}`, lastModified: lastmodFor(path), changeFrequency: "monthly" as const, priority: 0.6 };
    }),
    { url: `${SITE_URL}/contact`, lastModified: lastmodFor("/contact"), changeFrequency: "yearly", priority: 0.3 },
    { url: `${SITE_URL}/legal/terms`, lastModified: lastmodFor("/legal/terms"), changeFrequency: "yearly", priority: 0.3 },
    { url: `${SITE_URL}/legal/privacy`, lastModified: lastmodFor("/legal/privacy"), changeFrequency: "yearly", priority: 0.3 },
    { url: `${SITE_URL}/legal/refunds`, lastModified: lastmodFor("/legal/refunds"), changeFrequency: "yearly", priority: 0.3 },
    { url: `${SITE_URL}/legal/acceptable-use`, lastModified: lastmodFor("/legal/acceptable-use"), changeFrequency: "yearly", priority: 0.3 },
    { url: `${SITE_URL}/legal/cookies`, lastModified: lastmodFor("/legal/cookies"), changeFrequency: "yearly", priority: 0.3 },
  ];
}
