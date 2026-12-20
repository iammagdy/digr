import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { PRIVACY } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

export const metadata: Metadata = pageMetadata("/legal/privacy", fixedCopy["/legal/privacy"]);

export default function PrivacyPage() {
  return (
    <>
      <LegalPage tab="privacy" title="سياسة الخصوصية" sections={PRIVACY} />
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["سياسة الخصوصية", "/legal/privacy"],
          ]),
          { "@type": "WebPage", name: "سياسة الخصوصية", url: absUrl("/legal/privacy") },
        ]}
      />
    </>
  );
}
