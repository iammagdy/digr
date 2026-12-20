import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { ACCEPTABLE_USE_INTRO, ACCEPTABLE_USE_SECTIONS } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

export const metadata: Metadata = pageMetadata("/legal/acceptable-use", fixedCopy["/legal/acceptable-use"]);

export default function AcceptableUsePage() {
  return (
    <>
      <LegalPage tab="acceptable-use" title="سياسة الاستخدام المقبول وضوابط المصادر المتاحة" intro={ACCEPTABLE_USE_INTRO} sections={ACCEPTABLE_USE_SECTIONS} />
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["سياسة الاستخدام المقبول وضوابط المصادر المتاحة", "/legal/acceptable-use"],
          ]),
          { "@type": "WebPage", name: "سياسة الاستخدام المقبول وضوابط المصادر المتاحة", url: absUrl("/legal/acceptable-use") },
        ]}
      />
    </>
  );
}
