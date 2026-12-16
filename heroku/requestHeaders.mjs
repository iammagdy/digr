// DT-20261216-heroku-web-trial (C4). Pure functions: what the Heroku web wrapper does to every incoming request before Next sees it.
// Off Vercel nothing in front of Next cleans these headers, and the app trusts some of them:
//  - src/lib/server/cronAuth.ts:21-22  x-forwarded-proto / x-forwarded-host build the origin of the internal call that carries the CRON_SECRET (jobs/[id]/nudge),
//  - src/lib/server/publicRateLimit.ts:49-51, adminAuth.ts:18, support/messages/route.ts:43, account/delete/route.ts:84  first hop of x-forwarded-for, then x-real-ip,
//  - src/lib/analytics/privacy.ts:84  x-vercel-ip-country,
//  - Next itself (next/dist/server/lib/router-server.js:161 already drops its INTERNAL_HEADERS; the wrapper repeats them and adds the x-middleware-* / x-invoke-* / x-vercel-* families).
// The Heroku router APPENDS the connecting address to a client-sent x-forwarded-for, so the LAST hop is the only one the platform wrote.
import { isIP } from "node:net";

/** Header names removed whatever their value. */
export const DROP_EXACT = new Set([
  "x-real-ip", "forwarded", "x-forwarded-server", "x-original-url", "x-rewrite-url",
  "x-matched-path", "x-nextjs-data", "x-next-resume-state-length", "next-resume", "x-nextjs-rewritten-path", "x-action-forwarded", "x-invocation-id",
]);
/** Header name prefixes removed (Vercel platform headers, Next middleware/invoke/route-match internals). */
export const DROP_PREFIX = ["x-vercel-", "x-middleware-", "x-invoke-", "x-now-"];

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/i;

function lastHop(value) {
  if (typeof value !== "string") return "";
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

/**
 * Mutates `headers` (Node's req.headers: lower-case names). Returns { ok:false } for a request with no usable Host (answer 400, never reaches Next);
 * otherwise { ok:true, host, noindex }.
 */
export function sanitizeIncomingHeaders(headers) {
  const host = typeof headers.host === "string" ? headers.host.trim() : "";
  if (!host || !HOST_RE.test(host)) return { ok: false };

  for (const name of Object.keys(headers)) {
    if (DROP_EXACT.has(name) || DROP_PREFIX.some((p) => name.startsWith(p))) delete headers[name];
  }

  // the host the router delivered, never a client-sent x-forwarded-host
  headers["x-forwarded-host"] = host;

  const ip = lastHop(headers["x-forwarded-for"]);
  if (ip && isIP(ip)) headers["x-forwarded-for"] = ip; else delete headers["x-forwarded-for"];

  const proto = lastHop(headers["x-forwarded-proto"]).toLowerCase();
  if (proto === "http" || proto === "https") headers["x-forwarded-proto"] = proto; else delete headers["x-forwarded-proto"];

  const port = lastHop(headers["x-forwarded-port"]);
  if (/^[0-9]{1,5}$/.test(port)) headers["x-forwarded-port"] = port; else delete headers["x-forwarded-port"];

  const bareHost = host.replace(/:[0-9]{1,5}$/, "").toLowerCase();
  return { ok: true, host, noindex: bareHost.endsWith(".herokuapp.com") };
}

/** Wraps a Node request listener. Exported for the tests; heroku/web.mjs applies it to the listener Next passes to http.createServer. */
export function guardListener(inner) {
  return function guarded(req, res) {
    const result = sanitizeIncomingHeaders(req.headers);
    if (!result.ok) {
      res.statusCode = 400;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Bad Request");
      return undefined;
    }
    if (result.noindex) res.setHeader("x-robots-tag", "noindex, nofollow");
    return inner.call(this, req, res);
  };
}
