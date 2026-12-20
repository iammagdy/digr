import { SITE_URL } from "@/lib/site";

export type Fact = Readonly<Record<string, unknown>>;

export function absUrl(path: string): string {
  return new URL(path, `${SITE_URL}/`).href;
}

export function breadcrumbs(items: readonly (readonly [string, string])[]): Fact {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map(([name, href], index) => ({
      "@type": "ListItem",
      position: index + 1,
      name,
      item: absUrl(href),
    })),
  };
}

export function faq(pairs: readonly (readonly [string, string])[]): Fact {
  return {
    "@type": "FAQPage",
    mainEntity: pairs.map(([name, text]) => ({
      "@type": "Question",
      name,
      acceptedAnswer: {
        "@type": "Answer",
        text,
      },
    })),
  };
}

export function service(path: string, name: string, description: string, sector?: string): Fact {
  return {
    "@type": "Service",
    name,
    url: absUrl(path),
    description,
    ...(sector ? { serviceType: sector } : {}),
  };
}

export function JsonLd({ nodes }: { nodes: readonly Fact[] }) {
  const payload = JSON.stringify({
    "@context": "https://schema.org",
    "@graph": nodes,
  }).replace(/</g, "\\u003c");

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: payload }}
    />
  );
}
