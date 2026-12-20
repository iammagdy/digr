import type { Metadata } from "next";
import { SITE_NAME } from "./site";

/**
 * The shared Open Graph properties every public page keeps (E1 canonical/OG work, DT-20261220-sec-seo-audit).
 *
 * A page that sets its own `openGraph` replaces the root layout's object entirely, so the site name, locale and social
 * image must travel with every page: this object is spread by the root layout and by `pageMetadata`. The `title` and
 * `description` are intentionally absent — Next fills them from the page's resolved title and description, so the
 * rendered `og:title`/`og:description` always equal the document's own values and the brand suffix appears once.
 */
export const websiteGraph = {
  type: "website",
  siteName: SITE_NAME,
  locale: "ar_EG",
  images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "ديجر — ماذا تريد أن تعرف؟" }],
} satisfies NonNullable<Metadata["openGraph"]>;

export interface PageCopy {
  title: string;
  description?: string;
}

/**
 * The metadata for one internal page: its own self canonical and its own og:url, both the page's path exactly as the
 * sitemap stores it (a single leading slash, no trailing slash except the root, no query and no fragment), plus the page
 * copy unchanged. The root layout no longer sets a canonical, so only the home page (`pageMetadata("/")`) means `/`.
 *
 * A bad path is a programming error: it throws instead of silently pointing the page at the home URL.
 */
export function pageMetadata(path: string, copy: PageCopy | undefined = undefined): Metadata {
  const pathname = path.split(/[?#]/, 1)[0];
  if (!pathname || pathname[0] !== "/" || pathname.startsWith("//") || (pathname !== "/" && pathname.endsWith("/"))) {
    throw new Error(`pageMetadata: invalid internal path "${path}"`);
  }
  const metadata: Metadata = {
    alternates: { canonical: pathname },
    openGraph: { ...websiteGraph, url: pathname },
  };
  if (copy) {
    metadata.title = copy.title;
    if (copy.description !== undefined) metadata.description = copy.description;
  }
  return metadata;
}
