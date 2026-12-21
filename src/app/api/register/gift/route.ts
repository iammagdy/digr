import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { PUBLIC_LIMITS_PER_MINUTE, clientKey, createRateLimiter } from "@/lib/server/publicRateLimit";

export const dynamic = "force-dynamic";
const KEYS = ["signup_bonus_enabled", "signup_bonus_points", "trial_limits", "signup_bonus_from"];
const limiter = createRateLimiter({ windowMs: 60_000, max: PUBLIC_LIMITS_PER_MINUTE.status });
const reply = (enabled: boolean, points: number | null, status = 200, extra?: Record<string, string>) =>
  NextResponse.json({ enabled, points }, { status, headers: { "Cache-Control": "private, no-store", ...extra } });

export async function GET(req: NextRequest) {
  const decision = limiter.check(clientKey(req.headers));
  if (!decision.allowed) return reply(false, null, 429, { "Retry-After": String(decision.retryAfterSeconds) });
  try {
    const { data, error } = await createAdminClient()
      .from("settings_private").select("key,value").in("key", KEYS).abortSignal(AbortSignal.timeout(1000));
    if (error || !Array.isArray(data) || data.length !== 4) return reply(false, null);
    const m = new Map(data.map((r) => [r.key, r.value]));
    if (m.size !== 4) return reply(false, null);
    const pts = m.get("signup_bonus_points");
    const lim = m.get("trial_limits");
    const from = m.get("signup_bonus_from");
    const start = typeof from === "string" ? Date.parse(from) : NaN;
    const valid =
      m.get("signup_bonus_enabled") === true &&
      typeof pts === "number" && Number.isSafeInteger(pts) && pts > 0 &&
      typeof lim === "object" && lim !== null && !Array.isArray(lim) &&
      Object.getPrototypeOf(lim) === Object.prototype &&
      Object.hasOwn(lim, "mode") && (lim as { mode?: unknown }).mode === "enforce" &&
      Number.isFinite(start) && start <= Date.now();
    return valid ? reply(true, pts) : reply(false, null);
  } catch {
    return reply(false, null);
  }
}
