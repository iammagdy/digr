import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { TERMS } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";

export const metadata: Metadata = pageMetadata("/legal/terms", { title: "الشروط والأحكام" });

export default function TermsPage() {
  return <LegalPage tab="terms" title="الشروط والأحكام" sections={TERMS} />;
}
