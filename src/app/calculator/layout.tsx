import type { ReactNode } from "react";
import SiteFrame from "@/components/app/SiteFrame";
import { pageMetadata } from "@/lib/pageMetadata";

export const metadata = pageMetadata("/calculator", { title: "حاسبة التكلفة" });

export default function CalculatorLayout({ children }: { children: ReactNode }) {
  return <SiteFrame>{children}</SiteFrame>;
}
