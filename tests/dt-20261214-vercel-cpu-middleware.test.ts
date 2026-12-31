import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-vercel-cpu, part C: the middleware runs only where it does something. The matcher (src/middleware.ts config) skips the public pages, /office, /models and every /api call that carries
 * `Authorization: Bearer ...`: for exactly those paths the function used to answer with a bare NextResponse.next (a bare invocation, billed as Active CPU).
 */
const h = vi.hoisted(() => ({
  user: null as null | Record<string, any>,
  clientCalls: 0,
  refresh: null as null | { name: string; value: string },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, o: { cookies: { setAll: (c: Array<{ name: string; value: string; options?: object }>) => void } }) => {
    h.clientCalls += 1;
    return { auth: { getUser: async () => { if (h.refresh) o.cookies.setAll([{ name: h.refresh.name, value: h.refresh.value, options: { path: "/" } }]); return { data: { user: h.user }, error: null }; } } };
  },
}));
import { middleware, config } from "../src/middleware";
import { isPublicPath } from "../src/lib/publicPaths";

/** The matcher BEFORE this change (origin/main 426be13d), frozen here so the before/after listing and the "never runs somewhere new" rule have a fixed left side. */
const BEFORE = { matcher: ["/dashboard/:path*", "/admin/:path*", "/((?!_next/static|_next/image|favicon.ico|samples/[^/]+\\.xlsx$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|ttf|woff|woff2|webmanifest)$).*)"] };
const BEARER = { authorization: "Bearer abc.def.ghi" };
const runs = (cfg: { matcher: unknown }, path: string, headers: Record<string, string> = {}, cookies: Record<string, string> = {}) =>
  unstable_doesMiddlewareMatch({ config: cfg as never, url: `https://diger.test${path}`, headers, cookies });

// E5 PR-A (D-0761, BUILD-PLAN section A): the buying-intent pages are public before they exist (they answer 404 until the page PRs). Written out here on purpose, independent of the product lists.
const E5_PAGES = ["/data/egypt-companies", "/data/egypt-contractors", "/data/cairo-restaurants", "/data/egypt-real-estate", "/data/egypt-textile-manufacturers", "/data/egypt-marketing-agencies", "/use-cases/b2b-leads", "/guides/workbook-or-csv", "/guides/company-or-contact", "/about"];
const E5_ROOTS = ["/data", "/use-cases", "/guides"];
const E5_MISSING = ["/data/no-such-page", "/use-cases/no-such-page", "/guides/no-such-page"];
const E5_PUBLIC = [...E5_PAGES, ...E5_ROOTS, ...E5_MISSING];
/** Siblings that only LOOK like a public family: they must keep the session refresh and the checks. */
const E5_LOOKALIKES = ["/database", "/data-private/x", "/use-casesx", "/guides2/a", "/about-us", "/about/team", "/about/", "/dashboard/data", "/admin/guides", "/login", "/register"];

type Case = { path: string; headers?: Record<string, string>; why: string };
const CASES: Case[] = [
  // skipped after: public pages and status endpoints (isPublicPath already returned next)
  ...["/", "/pricing", "/calculator", "/contact", "/help", "/services", "/join", "/robots.txt", "/sitemap.xml", "/legal/terms", "/for/restaurants", "/services/x", "/join/abc", "/brand/a", "/samples/a.xlsx", "/office", "/office/index.html", "/models/desk.glb"].map((path) => ({ path, why: "public page / static file" })),
  ...E5_PUBLIC.map((path) => ({ path, why: "public page / static file" })),
  ...["/api/busy-status", "/api/driver-status", "/api/csp-report", "/api/llm-enabled", "/api/analytics/collect", "/api/calculator/price"].map((path) => ({ path, why: "public status endpoint" })),
  // skipped after: bearer api
  ...["/api/missions/m1", "/api/wallet/balance", "/api/chat", "/api/cron/drive", "/api/worker/chunk", "/api/admin/export"].map((path) => ({ path, headers: BEARER, why: "api with a bearer token" })),
  // still run
  ...["/dashboard", "/dashboard/chat", "/dashboard/requests", "/admin", "/admin/agent", "/admin/x.xlsx"].map((path) => ({ path, why: "dashboard/admin" })),
  ...["/dashboard/chat", "/admin/agent"].map((path) => ({ path, headers: BEARER, why: "dashboard/admin with a bearer header (a page is never an api call)" })),
  ...["/login", "/register", "/verify", "/forgot", "/reset", "/auth/callback", "/wallet", "/legal", "/pricing/x", "/servicesx", "/officex", "/robotsXtxt", "/api", "/api/"].map((path) => ({ path, why: "other page" })),
  ...["/api/missions/m1", "/api/wallet/balance", "/api/chat", "/api/cron/drive", "/api/cron/watchdog", "/api/worker/chunk", "/api/jobs/j1", "/api/driver-status/x", "/api/jobs/x/download.xlsx"].map((path) => ({ path, why: "api with the cookie session / secret and no bearer" })),
  ...["/api/missions/m1", "/api/chat"].map((path) => ({ path, headers: { authorization: "Basic abc" }, why: "api with another authorization scheme" })),
  ...["/api/missions/m1"].map((path) => ({ path, headers: { authorization: "Bearer " }, why: "api with an empty bearer (the function does not skip it either)" })),
  // static assets: skipped before and after
  ...["/favicon.ico", "/og-image.png", "/fonts/x.woff2", "/_next/static/a.js", "/_next/image", "/brand/a.svg", "/api/x.png"].map((path) => ({ path, why: "static asset (unchanged)" })),
];
const outcome = (cfg: { matcher: unknown }, c: Case) => runs(cfg, c.path, c.headers ?? {});

describe("C7: which paths run the middleware, before and after (Next's own matcher: unstable_doesMiddlewareMatch)", () => {
  it("lists every case; the paths that stop running are EXACTLY the public pages, /office, /models and the bearer api calls", () => {
    const rows = CASES.map((c) => ({ c, before: outcome(BEFORE, c), after: outcome(config, c) }));
    const stopped = rows.filter((r) => r.before && !r.after).map((r) => r.c.why);
    expect(new Set(stopped)).toEqual(new Set(["public page / static file", "public status endpoint", "api with a bearer token"]));
    for (const r of rows) {
      const skipsAfter = !r.after;
      const publicOrBearerApi = isPublicPath(r.c.path) || (r.c.path.startsWith("/api/") && /^Bearer .+/.test(r.c.headers?.authorization ?? ""));
      const isAsset = r.c.why === "static asset (unchanged)" || r.c.path.startsWith("/_next/");
      // after: skip <=> already skipped before, or public, or a bearer api call (and never a dashboard/admin path)
      if (r.c.path.startsWith("/dashboard") || r.c.path.startsWith("/admin")) expect(r.after, r.c.path).toBe(true);
      else expect(skipsAfter, `${r.c.path} ${JSON.stringify(r.c.headers ?? {})}`).toBe(isAsset || publicOrBearerApi);
      // NEVER runs somewhere new
      if (!r.before) expect(r.after, r.c.path).toBe(false);
    }
    if (process.env.CPU_TABLE_OUT) {
      const md = ["| path | headers | before | after | kind |", "|---|---|---|---|---|", ...rows.map((r) => `| \`${r.c.path}\` | ${r.c.headers ? "`" + Object.keys(r.c.headers).join(",") + "`" : "-"} | ${r.before ? "RUNS" : "skips"} | ${r.after ? "RUNS" : "skips"} | ${r.c.why} |`)].join("\n");
      writeFileSync(process.env.CPU_TABLE_OUT, md + "\n");
    }
  });

  it("the three-entry shape: the same first two sources and the api entry carries `missing: authorization Bearer`", () => {
    expect(config.matcher[0]).toBe("/dashboard/:path*");
    expect(config.matcher[1]).toBe("/admin/:path*");
    const api = config.matcher[3] as { source: string; missing: Array<{ type: string; key: string; value: string }> };
    expect(api.missing).toEqual([{ type: "header", key: "authorization", value: "Bearer .+" }]);
  });

  it("only the exact scheme `Bearer ` is skipped, like the function (a lower-case scheme, another scheme or an empty token still run it). Node and the edge adapter give Next lower-case header names; a name Next failed to see would make the middleware RUN, the safe side", () => {
    expect(runs(config, "/api/missions/m1", { authorization: "Bearer abc" })).toBe(false);
    expect(runs(config, "/api/missions/m1", { authorization: "bearer abc" })).toBe(true);
  });
});

describe("the matcher lists equal isPublicPath (a page added to publicPaths.ts must be added to the matcher, and the other way round)", () => {
  const PAGES = ["/", "/pricing", "/calculator", "/contact", "/help", "/services", "/join", "/robots.txt", "/sitemap.xml", "/office", "/legal/a", "/for/a", "/services/a", "/join/a", "/brand/a", "/samples/a", "/office/a", "/models/a", ...E5_PAGES, ...E5_ROOTS];
  const NOT_PAGES = ["/pricing/", "/pricingx", "/legal", "/for", "/brand", "/samples", "/services-x", "/joinx", "/model", "/models", "/office-x", "/contact/x", "/help/x", "/calculator/x", "/login", "/dashboard", "/admin", "/sitemap.xmlx", "/robotsXtxt", "/sitemapXxml", "/database", "/data-private/x", "/use-casesx", "/guides2/a", "/about-us", "/about/team", "/about/"];
  it("non-api: skipped iff isPublicPath (the exact lists)", () => {
    for (const p of PAGES) { expect(isPublicPath(p), p).toBe(true); expect(runs(config, p), p).toBe(false); }
    for (const p of NOT_PAGES) { expect(isPublicPath(p), p).toBe(false); expect(runs(config, p), p).toBe(true); }
  });
  it("api: the public endpoints skip with and without a bearer; every other api path skips only with a bearer", () => {
    for (const p of ["/api/busy-status", "/api/driver-status", "/api/csp-report", "/api/llm-enabled", "/api/analytics/collect", "/api/calculator/cap"]) { expect(isPublicPath(p)).toBe(true); expect(runs(config, p), p).toBe(false); }
    for (const p of ["/api/busy-status/x", "/api/analytics", "/api/calculator", "/api/x"]) { expect(isPublicPath(p), p).toBe(false); expect(runs(config, p), p).toBe(true); expect(runs(config, p, BEARER), p).toBe(false); }
  });
  it("EVERY route.ts under src/app/api follows the one rule, so a new route is decided by publicPaths.ts, never forgotten", () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const f = join(d, n); statSync(f).isDirectory() ? walk(f) : n === "route.ts" && files.push(f); } };
    walk("src/app/api");
    expect(files.length).toBeGreaterThan(100);
    for (const f of files) {
      const path = "/" + f.split(sep).slice(1, -1).join("/").replace(/^app\//, "").replace(/\[\.\.\.[^\]]+\]/g, "a/b").replace(/\[[^\]]+\]/g, "x");
      const p = path.startsWith("/api") ? path : "/api/" + path;
      expect(runs(config, p), `${p} no bearer`).toBe(!isPublicPath(p));
      expect(runs(config, p, BEARER), `${p} bearer`).toBe(false);
    }
  });
});

describe("whatever the matcher skips, the function itself would have returned a bare next (so no gate is lost)", () => {
  const req = (path: string, headers: Record<string, string> = {}, cookies: Record<string, string> = {}) => new NextRequest(`https://diger.test${path}`, { headers: { ...headers, ...(Object.keys(cookies).length ? { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") } : {}) } });
  beforeEach(() => { h.user = null; h.clientCalls = 0; h.refresh = null; process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co"; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock"; });
  it("every skipped case: no sign-in client is built, no redirect, no 403, no cookie written", async () => {
    let n = 0;
    for (const c of CASES) {
      if (runs(config, c.path, c.headers ?? {})) continue;
      if (runs(BEFORE, c.path, c.headers ?? {}) === false) continue; // assets: not this change
      const res = await middleware(req(c.path, c.headers));
      expect(res.status, c.path).toBe(200);
      expect(res.headers.get("location"), c.path).toBeNull();
      expect(res.headers.get("x-middleware-next"), c.path).toBe("1");
      expect(res.headers.get("set-cookie"), c.path).toBeNull();
      n++;
    }
    expect(h.clientCalls).toBe(0);
    expect(n).toBeGreaterThan(20);
  });
});

describe("E5 PR-A: /data, /use-cases, /guides and /about skip the session middleware, and nothing that only looks like them does", () => {
  const COOKIE = { "sb-x-auth-token": "OLD" };
  beforeEach(() => { h.user = null; h.clientCalls = 0; h.refresh = null; process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co"; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock"; });

  it.each(E5_PUBLIC)("isPublicPath is true for %s", (path) => {
    expect(isPublicPath(path)).toBe(true);
  });
  it.each(E5_PUBLIC)("the matcher does not run for %s, with a query, with and without a session cookie", (path) => {
    for (const url of [path, `${path}?utm_source=x&q=1`]) {
      expect(runs(config, url), url).toBe(false);
      expect(runs(config, url, {}, COOKIE), url).toBe(false);
    }
  });
  it.each(E5_PUBLIC)("called directly, the function returns a bare next for %s even when a token refresh is due", async (path) => {
    h.user = { id: "u1", email: "a@b.c", app_metadata: {}, user_metadata: {} };
    h.refresh = { name: "sb-x-auth-token", value: "NEW-ACCESS" };
    const res = await middleware(new NextRequest(`https://diger.test${path}?q=1`, { headers: { cookie: "sb-x-auth-token=OLD" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(h.clientCalls).toBe(0);
  });
  it.each([...E5_LOOKALIKES, "/api/data"])("isPublicPath is false for %s", (path) => {
    expect(isPublicPath(path)).toBe(false);
  });
  it.each([...E5_LOOKALIKES, "/api/data"])("the matcher still runs for %s (no bearer)", (path) => {
    expect(runs(config, path)).toBe(true);
  });
});

describe("C1-C5: what still runs keeps its checks (the real function, a mocked sign-in client)", () => {
  const req = (path: string, headers: Record<string, string> = {}, cookies: Record<string, string> = {}) => new NextRequest(`https://diger.test${path}`, { headers: { ...headers, ...(Object.keys(cookies).length ? { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") } : {}) } });
  const person = (o: Record<string, any> = {}) => ({ id: "u1", email: "a@b.c", app_metadata: {}, user_metadata: {}, email_confirmed_at: "2026-10-01T00:00:00Z", ...o });
  beforeEach(() => { h.user = null; h.clientCalls = 0; h.refresh = null; process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co"; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock"; });

  it("C1: signed out, /dashboard/* and /admin/* run the middleware and redirect to /login (positive control: the sign-in client IS built)", async () => {
    for (const p of ["/dashboard/requests", "/dashboard", "/admin", "/admin/agent"]) {
      expect(runs(config, p)).toBe(true);
      const res = await middleware(req(p));
      expect(res.status, p).toBe(307);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    }
    expect(h.clientCalls).toBe(4);
  });
  it("C2: an unverified e-mail on /dashboard gets the redirect to /verify; as JSON or on /admin, the 403 JSON", async () => {
    h.user = person({ email_confirmed_at: undefined });
    const page = await middleware(req("/dashboard/chat"));
    expect(new URL(page.headers.get("location")!).pathname).toBe("/verify");
    const json = await middleware(req("/dashboard/chat", { accept: "application/json" }));
    expect(json.status).toBe(403);
    const admin = await middleware(req("/admin/agent"));
    expect(admin.status).toBe(403);
  });
  it("C3: a signed-in non-admin on /admin is blocked (403 JSON / redirect to the chat); an admin passes", async () => {
    h.user = person();
    const j = await middleware(req("/admin/agent", { accept: "application/json" }));
    expect(j.status).toBe(403);
    const p = await middleware(req("/admin/agent"));
    expect(new URL(p.headers.get("location")!).pathname).toBe("/dashboard/chat");
    h.user = person({ app_metadata: { role: "admin" } });
    expect((await middleware(req("/admin/agent"))).headers.get("x-middleware-next")).toBe("1");
  });
  it("C4: a cookie-session api call (no bearer) still runs the middleware, which refreshes the token and hands the new cookie to the route on the SAME request and to the browser", async () => {
    h.user = person();
    h.refresh = { name: "sb-x-auth-token", value: "NEW-ACCESS" };
    expect(runs(config, "/api/missions/m1", {}, { "sb-x-auth-token": "OLD" })).toBe(true);
    const r = req("/api/missions/m1", {}, { "sb-x-auth-token": "OLD" });
    const res = await middleware(r);
    expect(r.cookies.get("sb-x-auth-token")?.value).toBe("NEW-ACCESS");
    expect(res.cookies.get("sb-x-auth-token")?.value).toBe("NEW-ACCESS");
    expect(h.clientCalls).toBe(1);
  });
  it("C5: guest chat still gets guest_session_id (?guest=true on /dashboard/chat); a guest cookie keeps passing; any other dashboard page still redirects a guest", async () => {
    const res = await middleware(req("/dashboard/chat?guest=true"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.cookies.get("guest_session_id")?.value).toMatch(/^gst_[0-9a-f-]{36}$/);
    const again = await middleware(req("/dashboard/chat", {}, { guest_session_id: "gst_x" }));
    expect(again.headers.get("x-middleware-next")).toBe("1");
    const other = await middleware(req("/dashboard/requests?guest=true"));
    expect(new URL(other.headers.get("location")!).pathname).toBe("/login");
  });
  it("signed-in on /login or /register still redirects away", async () => {
    h.user = person();
    for (const p of ["/login", "/register"]) { expect(runs(config, p)).toBe(true); expect(new URL((await middleware(req(p))).headers.get("location")!).pathname).toBe("/dashboard/chat"); }
  });
});

describe("C6: the routes that the matcher now skips for a bearer call keep their OWN checks (the middleware never gated /api)", () => {
  it("the function gates only /dashboard and /admin paths: no api path is ever redirected or 403'd by it", () => {
    const src = readFileSync("src/middleware.ts", "utf8");
    expect(src).toMatch(/const isDashboard = pathname\.startsWith\("\/dashboard"\)/);
    expect(src).toMatch(/const isAdmin = pathname\.startsWith\("\/admin"\)/);
    expect(src).toMatch(/if \(\(isDashboard \|\| isAdmin\) && user\)/);
  });
  it("cron and worker routes verify their secret inside the route", () => {
    for (const f of ["drive", "chat-reminder", "signup-bonus", "treg-pool", "watchdog"]) expect(readFileSync(`src/app/api/cron/${f}/route.ts`, "utf8"), f).toContain("verifyCronSecret(");
    expect(readFileSync("src/app/api/worker/chunk/route.ts", "utf8")).toContain("verifyCronSecret(");
    expect(readFileSync("src/lib/retention/handler.ts", "utf8")).toMatch(/verifyCronSecret|CRON_SECRET|authorization/i);
  });
});
