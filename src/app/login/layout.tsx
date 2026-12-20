import type { ReactNode } from "react";
import type { Metadata } from "next";
import { pageMetadata } from "@/lib/pageMetadata";
import { fixedCopy } from "@/lib/seoMetadata";

/**
 * The login page is public but must never be indexed (E1 canonical/OG work). The client page is untouched: this server
 * layout adds only the self canonical/og:url and the noindex directive.
 */
export const metadata: Metadata = { ...pageMetadata("/login", fixedCopy["/login"]), robots: { index: false } };

export default function LoginLayout({ children }: { children: ReactNode }) {
  return children;
}
