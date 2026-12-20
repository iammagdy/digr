import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { isIP } from "node:net";

/** The only origins a production server-to-server worker call (which carries the worker signature) may go to. */
export const INTERNAL_ORIGIN_ALLOWLIST: readonly string[] = ["https://diger.tech", "https://diger-web-c600a5e614bf.herokuapp.com"];
export const DEFAULT_INTERNAL_ORIGIN = "https://diger.tech";

/**
 * Resolves the internal base URL for server-to-server worker calls. DT-20261220-S1: it never reads the incoming request
 * (Host / X-Forwarded-Host / nextUrl are client-controlled off Vercel), only fixed configuration:
 *  - Vercel preview (VERCEL_ENV=preview): the platform-set deployment URL https://$VERCEL_URL (*.vercel.app).
 *  - production (NODE_ENV=production, VERCEL_ENV=production or DYNO set: Heroku included): APP_URL when it is an allowlisted origin,
 *    https://diger.tech when APP_URL is unset; any other APP_URL throws (fail closed: no request, no signature).
 *  - development / test: APP_URL, NEXT_PUBLIC_SITE_URL, VERCEL_PROJECT_PRODUCTION_URL, VERCEL_URL, else http://127.0.0.1:3000.
 */
export function resolveInternalBaseUrl(): string {
  if (process.env.VERCEL_ENV === "preview") {
    const host = (process.env.VERCEL_URL || "").trim().toLowerCase();
    if (!host.endsWith(".vercel.app")) throw new InvalidInternalOriginError();
    return validateInternalOrigin(`https://${host}`, true);
  }
  // Heroku: the standalone server.js sets NODE_ENV=production itself; DYNO (set by Heroku on every dyno) is the second, independent signal.
  if (process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production" || Boolean(process.env.DYNO)) {
    const configured = (process.env.APP_URL || "").trim();
    if (!configured) return DEFAULT_INTERNAL_ORIGIN;
    const origin = validateInternalOrigin(configured, true);
    if (!INTERNAL_ORIGIN_ALLOWLIST.includes(origin)) throw new InvalidInternalOriginError();
    return origin;
  }

  if (process.env.APP_URL) {
    return validateInternalOrigin(process.env.APP_URL, false);
  }

  if (process.env.NEXT_PUBLIC_SITE_URL) {
    return validateInternalOrigin(process.env.NEXT_PUBLIC_SITE_URL, false);
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return validateInternalOrigin(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`, false);
  }
  if (process.env.VERCEL_URL) {
    return validateInternalOrigin(`https://${process.env.VERCEL_URL}`, false);
  }
  return "http://127.0.0.1:3000";
}

export class InvalidInternalOriginError extends Error {
  constructor() {
    super("The internal worker origin is invalid.");
    this.name = "InvalidInternalOriginError";
  }
}

function validateInternalOrigin(value: string, requireHttps: boolean): string {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const isLoopback = hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
    if (
      !["http:", "https:"].includes(url.protocol) ||
      (requireHttps && url.protocol !== "https:") ||
      !url.hostname || url.username || url.password || (requireHttps && (isLoopback || isIP(hostname) !== 0)) ||
      url.pathname !== "/" || url.search || url.hash
    ) {
      throw new InvalidInternalOriginError();
    }
    return url.origin;
  } catch {
    throw new InvalidInternalOriginError();
  }
}

function getWorkerSigningSecret(): string {
  return (process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

/**
 * Creates authentication headers for internal server-to-server worker execution: an HMAC-SHA256 signature only
 * (x-worker-signature / x-worker-timestamp / x-worker-job-id). The raw CRON_SECRET is never sent (DT-20261220-S1);
 * verifyCronSecret still accepts the scheduler's Bearer CRON_SECRET on the receiving side.
 */
export function createInternalWorkerAuthHeaders(jobId?: string): Record<string, string> {
  const secret = getWorkerSigningSecret();
  const headers: Record<string, string> = {};

  if (secret) {
    const timestamp = Date.now().toString();
    const signature = crypto
      .createHmac("sha256", secret)
      .update(`worker:${timestamp}:${jobId || "*"}`)
      .digest("hex");
    headers["x-worker-signature"] = signature;
    headers["x-worker-timestamp"] = timestamp;
    if (jobId) {
      headers["x-worker-job-id"] = jobId;
    }
  }

  // Vercel Preview deployments protected by Deployment Protection need this
  // server-only bypass header for same-deployment worker dispatch. The worker
  // still validates its own HMAC/cron authorization after the edge bypass.
  const protectionBypass = (process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "").trim();
  if (protectionBypass) headers["x-vercel-protection-bypass"] = protectionBypass;

  return headers;
}

/**
 * Timing-safe authentication for Vercel Cron and internal worker self-chaining.
 * Authenticates against:
 * 1. process.env.CRON_SECRET via Authorization: Bearer <secret> or x-cron-secret: <secret>
 * 2. Internal signed HMAC token using CRON_SECRET or SUPABASE_SERVICE_ROLE_KEY
 */
export function verifyCronSecret(req: NextRequest, targetJobId?: string): boolean {
  // 1. Direct CRON_SECRET verification (standard Vercel Cron)
  const cronSecret = (process.env.CRON_SECRET || "").trim();
  if (cronSecret.length > 0) {
    const authHeader = req.headers.get("authorization");
    let providedToken = "";

    if (authHeader?.startsWith("Bearer ")) {
      providedToken = authHeader.substring(7).trim();
    } else {
      providedToken = req.headers.get("x-cron-secret")?.trim() || "";
    }

    if (providedToken) {
      const providedBuffer = Buffer.from(providedToken, "utf8");
      const secretBuffer = Buffer.from(cronSecret, "utf8");
      if (providedBuffer.length === secretBuffer.length && crypto.timingSafeEqual(providedBuffer, secretBuffer)) {
        return true;
      }
    }
  }

  // 2. Internal signed HMAC verification (accept-quote and chunk-chaining)
  const signingSecret = getWorkerSigningSecret();
  if (signingSecret.length > 0) {
    const signature = req.headers.get("x-worker-signature")?.trim();
    const timestampStr = req.headers.get("x-worker-timestamp")?.trim();
    const headerJobId = req.headers.get("x-worker-job-id")?.trim();

    if (signature && timestampStr) {
      const timestamp = Number(timestampStr);
      const now = Date.now();
      // Allow +/- 10 minutes to accommodate clock skew across serverless instances
      if (Number.isFinite(timestamp) && Math.abs(now - timestamp) <= 10 * 60 * 1000) {
        const candidateJobIds = [targetJobId, headerJobId, "*"].filter(Boolean) as string[];
        for (const jId of candidateJobIds) {
          const expectedSig = crypto
            .createHmac("sha256", signingSecret)
            .update(`worker:${timestampStr}:${jId}`)
            .digest("hex");

          const sigBuf = Buffer.from(signature, "utf8");
          const expectedBuf = Buffer.from(expectedSig, "utf8");
          if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
            return true;
          }
        }
      }
    }
  }

  return false;
}
