import { NextRequest, NextResponse } from "next/server";
import { summarizeCspReport } from "@/lib/contentSecurityPolicy";
import { clientKey, createRateLimiter } from "@/lib/server/publicRateLimit";
import { readBoundedText } from "@/lib/server/readBoundedText";

export const dynamic = "force-dynamic";

const MAX_CSP_REPORT_BYTES = 8192;
const cspReportLimiter = createRateLimiter({ windowMs: 60_000, max: 60, maxKeys: 5000 });

/** Receives report-only Content-Security-Policy violations. Always 204; logs one short, non-secret line. */
export async function POST(req: NextRequest) {
  if (!cspReportLimiter.check(clientKey(req.headers)).allowed) {
    if (req.body) {
      void req.body.cancel().catch(() => {});
    }
    return new NextResponse(null, { status: 204 });
  }

  try {
    const result = await readBoundedText(req, MAX_CSP_REPORT_BYTES);
    if (result.ok) {
      const summary = summarizeCspReport(JSON.parse(result.text));
      if (summary) console.warn(`[csp:report] directive=${summary.directive} blocked=${summary.blocked}`);
    }
  } catch {
    /* malformed reports or read errors are ignored */
  }
  return new NextResponse(null, { status: 204 });
}
