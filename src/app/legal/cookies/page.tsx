import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { COOKIES_INTRO, COOKIES_SECTIONS } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

export const metadata: Metadata = pageMetadata("/legal/cookies", fixedCopy["/legal/cookies"]);

export default function CookiesPage() {
  return (
    <>
      <LegalPage tab="cookies" title="إشعار ملفات تعريف الارتباط وتقنيات التخزين" intro={COOKIES_INTRO} sections={COOKIES_SECTIONS} />
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["إشعار ملفات تعريف الارتباط وتقنيات التخزين", "/legal/cookies"],
          ]),
          { "@type": "WebPage", name: "إشعار ملفات تعريف الارتباط وتقنيات التخزين", url: absUrl("/legal/cookies") },
        ]}
      />
    </>
  );
}
