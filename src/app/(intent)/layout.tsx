import type { ReactNode } from "react";
import SiteFrame from "@/components/app/SiteFrame";

/**
 * The layout of the E5 buying-intent pages (DT-20261220-sec-seo-audit, PR-C): the shared customer frame, exactly like
 * the other public pages. It is a static route group, so the segment in the parentheses never appears in a URL, and no
 * page file exists here yet: PR-C prepares the render layer without publishing a route.
 */
export default function Layout({ children }: { children: ReactNode }) {
  return <SiteFrame>{children}</SiteFrame>;
}
