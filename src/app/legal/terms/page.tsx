import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { TERMS } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

export const metadata: Metadata = pageMetadata("/legal/terms", fixedCopy["/legal/terms"]);

export default function TermsPage() {
  return (
    <>
      <LegalPage tab="terms" title="الشروط والأحكام" sections={TERMS} />
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["الشروط والأحكام", "/legal/terms"],
          ]),
          { "@type": "WebPage", name: "الشروط والأحكام", url: absUrl("/legal/terms") },
        ]}
      />
    </>
  );
}
