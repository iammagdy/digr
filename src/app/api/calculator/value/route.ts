import { NextRequest, NextResponse } from "next/server";
import { buildCalculatorValuePayload, loadCalculatorRates } from "@/lib/calculator/rates";
import { PUBLIC_LIMITS_PER_MINUTE, RATE_LIMITED_MESSAGE_AR, clientKey, createRateLimiter } from "@/lib/server/publicRateLimit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const limiter = createRateLimiter({ windowMs: 60_000, max: PUBLIC_LIMITS_PER_MINUTE.value });

export async function GET(req: NextRequest) {
  const decision = limiter.check(clientKey(req.headers));
  if (!decision.allowed) {
    return NextResponse.json(
      { success: false, error: RATE_LIMITED_MESSAGE_AR },
      { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds), "Cache-Control": "no-store" } },
    );
  }
  try {
    const loaded = await loadCalculatorRates(createAdminClient());
    const payload = buildCalculatorValuePayload(loaded);
    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "public, max-age=60, s-maxage=60" },
    });
  } catch {
    return NextResponse.json(
      { success: false },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
