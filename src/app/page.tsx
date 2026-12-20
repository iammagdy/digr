import { GlassHeader } from "@/components/landing/GlassHeader";
import { HeroLens } from "@/components/landing/HeroLens";
import { HowItWorks, PriceStrip, WhatYouCanAsk } from "@/components/landing/Overview";
import { Faq, FinalCta, SampleFile } from "@/components/landing/Sections";
import { FAQS } from "@/components/landing/landingFaq";
import { pageMetadata } from "@/lib/pageMetadata";
import { JsonLd, absUrl } from "@/components/seo/JsonLd";
import { SITE_NAME } from "@/lib/site";

/**
 * Static: the same HTML for everyone, served from the edge cache, no function run and no call to the sign-in service per visit (the
 * landing page and the QR path take most of the traffic at the conference). Who is signed in is decided in the browser from the session
 * it already holds; until then the header keeps its place and shows no button (no wrong-button flash).
 */
export const dynamic = "force-static";

/** Only the home page means `/`: its own canonical and og:url. The title and description stay the root defaults. */
export const metadata = pageMetadata("/");

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-bg text-ink2" style={{ containerType: "inline-size" }}>
      <GlassHeader />
      <HeroLens />
      <PriceStrip />
      <HowItWorks />
      <WhatYouCanAsk />
      <SampleFile />
      <Faq items={FAQS} />
      <FinalCta />
      <JsonLd
        nodes={[
          { "@type": "Organization", name: SITE_NAME, url: absUrl("/") },
          { "@type": "WebSite", name: SITE_NAME, url: absUrl("/"), inLanguage: "ar" },
        ]}
      />
    </div>
  );
}
