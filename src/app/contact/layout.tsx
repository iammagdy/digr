import type { ReactNode } from "react";
import SiteFrame from "@/components/app/SiteFrame";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteFrame>{children}</SiteFrame>
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["تواصل معنا", "/contact"],
          ]),
          { "@type": "ContactPage", name: "تواصل معنا", url: absUrl("/contact") },
        ]}
      />
    </>
  );
}
