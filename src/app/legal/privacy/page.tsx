import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { PRIVACY } from "@/lib/legalText";
import { pageMetadata } from "@/lib/pageMetadata";

export const metadata: Metadata = pageMetadata("/legal/privacy", { title: "سياسة الخصوصية" });

export default function PrivacyPage() {
  return <LegalPage tab="privacy" title="سياسة الخصوصية" sections={PRIVACY} />;
}
