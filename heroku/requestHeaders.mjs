// DT-20261216-heroku-web-trial (C4). Pure functions: what the Heroku web wrapper does to every incoming request before Next sees it.
// Off Vercel nothing in front of Next cleans these headers, and the app trusts some of them:
//  - (until DT-20261220-S1) src/lib/server/cronAuth.ts built the internal worker origin from x-forwarded-proto / x-forwarded-host; it now uses a fixed allowlisted origin only,
//  - src/lib/server/publicRateLimit.ts:49-51, adminAuth.ts:18, support/messages/route.ts:43, account/delete/route.ts:84  first hop of x-forwarded-for, then x-real-ip,
//  - src/lib/analytics/privacy.ts:84  x-vercel-ip-country,
//  - Next itself (next/dist/server/lib/router-server.js:161 already drops its INTERNAL_HEADERS; the wrapper repeats them and adds the x-middleware-* / x-invoke-* / x-vercel-* families).
// W1 (D-0644): only known hosts are served (WEB_ALLOWED_HOSTS or the built-in default), plain http from outside is redirected to https, the app always sees https.
// The Heroku router APPENDS the connecting address to a client-sent x-forwarded-for, so the LAST hop is the only one the platform wrote.
import { isIP } from "node:net";

/** Header names removed whatever their value. */
export const DROP_EXACT = new Set([
  "x-real-ip", "forwarded", "x-forwarded-server", "x-original-url", "x-rewrite-url",
  "x-matched-path", "x-nextjs-data", "x-next-resume-state-length", "next-resume", "x-nextjs-rewritten-path", "x-action-forwarded", "x-invocation-id",
]);
/** Header name prefixes removed (Vercel platform headers, Next middleware/invoke/route-match internals). */
export const DROP_PREFIX = ["x-vercel-", "x-middleware-", "x-invoke-", "x-now-"];

/** Served when WEB_ALLOWED_HOSTS is unset: the production names and the trial address. */
export const DEFAULT_ALLOWED_HOSTS = ["diger.tech", "www.diger.tech", "diger-web-c600a5e614bf.herokuapp.com"];
const ALLOWED_ENTRY_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The allowed host names as a Set (lower case, no port). `raw` = WEB_ALLOWED_HOSTS: comma separated bare host names.
 * undefined = the built-in default. ANY other problem (empty, a scheme, a port, a path, a wildcard, an empty entry) throws: the process then refuses to start.
 */
export function parseAllowedHosts(raw) {
  if (raw === undefined) return new Set(DEFAULT_ALLOWED_HOSTS);
  const entries = String(raw).split(",").map((e) => e.trim().toLowerCase());
  if (!entries.length || entries.some((e) => !ALLOWED_ENTRY_RE.test(e))) {
    throw new Error("WEB_ALLOWED_HOSTS is invalid: expected comma separated bare host names (no scheme, port, path or wildcard)");
  }
  return new Set(entries);
}

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/i;

function lastHop(value) {
  if (typeof value !== "string") return "";
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

/**
 * Mutates `headers` (Node's req.headers: lower-case names). Returns { ok:false } for a request whose Host is missing, malformed or not in `allowedHosts`
 * (answer 400, never reaches Next); otherwise { ok:true, host, bareHost, noindex, insecure } where `insecure` = the outside connection was plain http
 * (the caller redirects it; nothing is sent to Next). The proto Next sees is always https.
 */
export function sanitizeIncomingHeaders(headers, allowedHosts = parseAllowedHosts(undefined)) {
  const host = typeof headers.host === "string" ? headers.host.trim() : "";
  if (!host || !HOST_RE.test(host)) return { ok: false };
  const bareHost = host.replace(/:[0-9]{1,5}$/, "").toLowerCase();
  if (!allowedHosts.has(bareHost)) return { ok: false };

  for (const name of Object.keys(headers)) {
    if (DROP_EXACT.has(name) || DROP_PREFIX.some((p) => name.startsWith(p))) delete headers[name];
  }

  // the host the router delivered, never a client-sent x-forwarded-host
  headers["x-forwarded-host"] = host;

  const ip = lastHop(headers["x-forwarded-for"]);
  if (ip && isIP(ip)) headers["x-forwarded-for"] = ip; else delete headers["x-forwarded-for"];

  // the router writes the proto of the OUTSIDE connection; the last hop is its word. "http" is redirected by the caller; everything else is served as https.
  const insecure = lastHop(headers["x-forwarded-proto"]).toLowerCase() === "http";
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-port"] = "443";

  return { ok: true, host, bareHost, noindex: bareHost.endsWith(".herokuapp.com"), insecure };
}

/** Wraps a Node request listener. Exported for the tests; heroku/web.mjs applies it to the listener Next passes to http.createServer. */
export function guardListener(inner, allowedHosts = parseAllowedHosts(process.env.WEB_ALLOWED_HOSTS)) {
  return function guarded(req, res) {
    const result = sanitizeIncomingHeaders(req.headers, allowedHosts);
    if (!result.ok) {
      res.statusCode = 400;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Bad Request");
      return undefined;
    }
    if (result.noindex) res.setHeader("x-robots-tag", "noindex, nofollow");
    if (result.insecure) {
      // permanent, method-preserving, same (allowed) host, no port. Only an origin-form path is copied: anything else is not a request we serve.
      const target = typeof req.url === "string" && req.url.startsWith("/") ? req.url : null;
      if (!target) {
        res.statusCode = 400;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end("Bad Request");
        return undefined;
      }
      res.statusCode = 308;
      res.setHeader("location", `https://${result.bareHost}${target}`);
      res.setHeader("content-length", "0");
      res.end();
      return undefined;
    }
    return inner.call(this, req, res);
  };
}
