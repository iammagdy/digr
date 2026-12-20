import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { REFUNDS_INTRO, REFUNDS_SECTIONS } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

export const metadata: Metadata = pageMetadata("/legal/refunds", fixedCopy["/legal/refunds"]);

export default function RefundsPage() {
  return (
    <>
      <LegalPage tab="refunds" title="سياسة الرصيد وإلغاء الطلبات" intro={REFUNDS_INTRO} sections={REFUNDS_SECTIONS} />
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["سياسة الرصيد وإلغاء الطلبات", "/legal/refunds"],
          ]),
          { "@type": "WebPage", name: "سياسة الرصيد وإلغاء الطلبات", url: absUrl("/legal/refunds") },
        ]}
      />
    </>
  );
}
