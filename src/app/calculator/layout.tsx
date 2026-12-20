import type { ReactNode } from "react";
import SiteFrame from "@/components/app/SiteFrame";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";

export const metadata = pageMetadata("/calculator", fixedCopy["/calculator"]);

export default function CalculatorLayout({ children }: { children: ReactNode }) {
  return <SiteFrame>{children}</SiteFrame>;
}
