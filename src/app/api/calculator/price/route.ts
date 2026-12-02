import { NextRequest, NextResponse } from "next/server";
import { egpOf, largestFitting, minRequests, packageFor, priceFor } from "@/lib/calculator/math";
import { loadCalculatorRates } from "@/lib/calculator/rates";
import { PUBLIC_LIMITS_PER_MINUTE, RATE_LIMITED_MESSAGE_AR, clientKey, createRateLimiter } from "@/lib/server/publicRateLimit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const limiter = createRateLimiter({ windowMs: 60_000, max: PUBLIC_LIMITS_PER_MINUTE.price });
const STRICT_INT_RE = /^\d{1,8}$/;
const MAX_PARAM_INT = 10_000_000;

function parseStrictInt(raw: string | null, min: number, max: number): number | null {
  if (raw === null || !STRICT_INT_RE.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

function badRequest() {
  return NextResponse.json({ success: false }, { status: 400, headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: NextRequest) {
  const decision = limiter.check(clientKey(req.headers));
  if (!decision.allowed) {
    return NextResponse.json(
      { success: false, error: RATE_LIMITED_MESSAGE_AR },
      { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds), "Cache-Control": "no-store" } },
    );
  }

  const sp = req.nextUrl.searchParams;
  const rawPoints = sp.get("points");
  const rawRow = sp.get("row");
  const rawCount = sp.get("count");

  const hasPoints = rawPoints !== null;
  const hasTarget = rawRow !== null || rawCount !== null;
  if ((hasPoints && hasTarget) || (!hasPoints && !hasTarget)) {
    return badRequest();
  }

  if (hasPoints) {
    const points = parseStrictInt(rawPoints, 0, MAX_PARAM_INT);
    if (points === null) return badRequest();
    try {
      const loaded = await loadCalculatorRates(createAdminClient());
      const counts: Record<string, number> = {};
      for (let i = 0; i < loaded.rows.length; i += 1) {
        const r = loaded.rows[i];
        counts[r.id] = largestFitting(r, points, loaded.ctx);
      }
      const minReqs = minRequests(points, loaded.ctx.settings.minChargePoints, loaded.ctx.capPoints);
      return NextResponse.json(
        {
          points,
          egp: egpOf(points, loaded.ctx.cv),
          minRequests: minReqs,
          counts,
        },
        { status: 200, headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } },
      );
    } catch {
      return NextResponse.json({ success: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }

  const count = parseStrictInt(rawCount, 1, MAX_PARAM_INT);
  if (!rawRow || count === null) return badRequest();

  try {
    const loaded = await loadCalculatorRates(createAdminClient());
    const row = loaded.rows.find((r) => r.id === rawRow);
    if (!row) return badRequest();

    const priced = priceFor(row, count, loaded.ctx);
    const pkg = priced.overCap || priced.aboveCeiling ? null : packageFor(priced.reservePoints, loaded.ctx.presets, loaded.ctx.cv);

    return NextResponse.json(
      {
        row: row.id,
        count,
        maxChargePoints: priced.maxChargePoints,
        maxChargeEgp: egpOf(priced.maxChargePoints, loaded.ctx.cv),
        reservePoints: priced.reservePoints,
        overCap: priced.overCap,
        aboveCeiling: priced.aboveCeiling,
        largestAllowed: priced.largestAllowed,
        package: pkg ? { egp: pkg.egp, times: pkg.times } : null,
      },
      { status: 200, headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } },
    );
  } catch {
    return NextResponse.json({ success: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
