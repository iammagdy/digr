import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanMutants, loadMutant } from "./helpers/mutants";
import { DROP_EXACT, DROP_PREFIX, guardListener, sanitizeIncomingHeaders } from "../heroku/requestHeaders.mjs";
import { clientKey } from "../src/lib/server/publicRateLimit";

/**
 * DT-20261216-heroku-web-trial, C4 / cases 1, 5, 6. Off Vercel nothing in front of Next cleans the request headers the app trusts. heroku/web.mjs wraps the request listener with
 * heroku/requestHeaders.mjs. Fake secret, fake fetch, no network, no money, no production file touched.
 */
afterAll(cleanMutants);
const ROOT = path.join(__dirname, "..");
const HEROKU_HOST = "diger-web-c600a5e614bf.herokuapp.com";
const SECRET = "fake-cron-secret-for-this-test-only";

/** The headers the Heroku router delivers: it sets Host and APPENDS the connecting address to x-forwarded-for. */
const routerHeaders = (client: string, extra: Record<string, string> = {}): Record<string, string> => ({
  host: HEROKU_HOST, "x-forwarded-proto": "https", "x-forwarded-port": "443", "x-forwarded-for": client, ...extra,
});

describe("case 5: a forged x-forwarded-host never receives the internal call or the secret (nudge path)", () => {
  const state = { calls: [] as Array<{ url: string; headers: Record<string, string> }> };
  beforeEach(() => { state.calls = []; });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const JOB = { id: "job_1", user_id: "user_1", status: "running", step: 1, attempt_count: 1, created_at: new Date().toISOString(), lease_until: null, next_attempt_at: null, updated_at: new Date().toISOString() };

  async function nudge(rawHeaders: Record<string, string>, sanitize: (h: Record<string, string>) => void) {
    vi.resetModules();
    vi.doMock("../src/lib/supabase/server", () => ({
      createServerSideClient: vi.fn(async () => ({
        auth: { getUser: vi.fn(async () => ({ data: { user: { id: "user_1" } }, error: null })) },
        from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: JOB, error: null })) })) })) })),
      })),
      createAdminClient: vi.fn(() => ({ rpc: vi.fn(async () => ({ data: { success: true }, error: null })), from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })), update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })) })) })),
    }));
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("NODE_ENV", "production"); // DT-20261220-S1: what the Heroku standalone server runs with
    vi.stubEnv("APP_URL", "https://diger.tech");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL", "");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any) => {
      state.calls.push({ url: String(input?.url ?? input), headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()) });
      return new Response(JSON.stringify({ success: true, claimed: true }), { status: 200 });
    });
    const headers = { ...rawHeaders, authorization: "Bearer tok" };
    sanitize(headers); // what the wrapper does to req.headers before Next builds the request
    const { POST } = await import("../src/app/api/jobs/[id]/nudge/route");
    const res = await POST(new NextRequest(`https://${HEROKU_HOST}/api/jobs/job_1/nudge`, { method: "POST", headers }), { params: Promise.resolve({ id: "job_1" }) });
    return res.status;
  }
  const forged = routerHeaders("203.0.113.9", { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" });
  const hostsOf = () => state.calls.map((c) => new URL(c.url).host);
  const leaks = () => state.calls.filter((c) => JSON.stringify(c.headers).includes(SECRET)); // DT-20261220-S1: the raw secret goes nowhere

  it("S1 (no wrapper): the internal call goes only to the fixed https://diger.tech and carries no raw secret", async () => {
    expect(await nudge(forged, () => undefined)).toBe(200);
    expect(hostsOf()).toEqual(["diger.tech"]);
    expect(leaks()).toEqual([]);
  });
  it("MUST PASS (wrapper): the internal call goes to the fixed https://diger.tech, HMAC only", async () => {
    expect(await nudge(forged, (h) => { expect(sanitizeIncomingHeaders(h).ok).toBe(true); })).toBe(200);
    expect(hostsOf()).toEqual(["diger.tech"]);
    expect(state.calls[0].url).toBe("https://diger.tech/api/worker/chunk");
    expect(leaks()).toEqual([]);
    expect(state.calls[0].headers["x-cron-secret"]).toBeUndefined();
    expect(state.calls[0].headers["x-worker-signature"]).toMatch(/^[0-9a-f]{64}$/); // the call is not broken: the worker accepts the HMAC
  });
  it("COUNTER: no x-forwarded-host at all keeps working", async () => {
    expect(await nudge(routerHeaders("203.0.113.9"), (h) => { sanitizeIncomingHeaders(h); })).toBe(200);
    expect(hostsOf()).toEqual(["diger.tech"]);
  });
  it("S1 defence in depth: even a wrapper that keeps a client-sent x-forwarded-host no longer sends the call to the forged host", async () => {
    const { module } = await loadMutant("heroku/requestHeaders.mjs", [{ from: 'headers["x-forwarded-host"] = host;', to: 'headers["x-forwarded-host"] = headers["x-forwarded-host"] || host;' }]);
    await nudge(forged, (h) => { (module as any).sanitizeIncomingHeaders(h); });
    expect(hostsOf()).toEqual(["diger.tech"]);
    expect(leaks()).toEqual([]);
  });
});

describe("case 6: forwarded address and platform headers", () => {
  it("several hops: only the LAST (the one the router wrote) survives, and it is what the rate limiter keys on", () => {
    const h = routerHeaders("1.1.1.1, 2.2.2.2, 198.51.100.7");
    expect(sanitizeIncomingHeaders(h).ok).toBe(true);
    expect(h["x-forwarded-for"]).toBe("198.51.100.7");
    expect(clientKey(new Headers(h))).toBe("198.51.100.7");
  });
  it("a forged first hop cannot pick another visitor's rate-limit bucket (fail-first: without the wrapper the key is the forged hop)", () => {
    const raw = routerHeaders("10.9.9.9, 198.51.100.7");
    expect(clientKey(new Headers(raw))).toBe("10.9.9.9");
    const cleaned = { ...raw }; sanitizeIncomingHeaders(cleaned);
    expect(clientKey(new Headers(cleaned))).toBe("198.51.100.7");
  });
  it("a value that is not an address is dropped (no junk reaches the audit log or a bucket name)", () => {
    for (const bad of ["not-an-ip", "1.1.1.1; drop table", "<script>", "999.1.1.1"]) {
      const h = routerHeaders(bad); sanitizeIncomingHeaders(h);
      expect(h["x-forwarded-for"], bad).toBeUndefined();
    }
  });
  it("client-sent x-real-ip, x-vercel-*, x-middleware-*, x-invoke-*, x-now-*, forwarded and Next's internal headers are dropped; ordinary headers stay", () => {
    const h = routerHeaders("198.51.100.7", {
      "x-real-ip": "10.0.0.1", "x-vercel-ip-country": "SA", "x-vercel-id": "x", "x-vercel-deployment-url": "evil", "x-vercel-protection-bypass": "x",
      "x-middleware-rewrite": "/admin", "x-middleware-subrequest": "middleware", "x-middleware-set-cookie": "a=b", "x-invoke-path": "/x", "x-now-route-matches": "1",
      forwarded: "for=10.0.0.1;host=evil.example", "x-matched-path": "/admin", "x-nextjs-data": "1", "x-forwarded-server": "evil", "x-original-url": "/x", "x-rewrite-url": "/x",
      "x-guest-mode": "true", cookie: "a=b", authorization: "Bearer t", "user-agent": "ua",
    });
    sanitizeIncomingHeaders(h);
    for (const name of ["x-real-ip", "x-vercel-ip-country", "x-vercel-id", "x-vercel-deployment-url", "x-vercel-protection-bypass", "x-middleware-rewrite", "x-middleware-subrequest", "x-middleware-set-cookie", "x-invoke-path", "x-now-route-matches", "forwarded", "x-matched-path", "x-nextjs-data", "x-forwarded-server", "x-original-url", "x-rewrite-url"]) {
      expect(h[name], name).toBeUndefined();
    }
    expect(h["x-guest-mode"]).toBe("true"); // a client claim by design (route.ts: the server re-checks it)
    expect(h.cookie).toBe("a=b"); expect(h.authorization).toBe("Bearer t"); expect(h["user-agent"]).toBe("ua");
  });
  it("x-forwarded-proto and -port are normalised, never passed through as free text", () => {
    const h = routerHeaders("198.51.100.7", { "x-forwarded-proto": "javascript, https", "x-forwarded-port": "80; evil" });
    sanitizeIncomingHeaders(h);
    expect(h["x-forwarded-proto"]).toBe("https");
    expect(h["x-forwarded-port"]).toBe("443"); // W1 (D-0644): the app always sees https on 443
    const g = routerHeaders("198.51.100.7", { "x-forwarded-proto": "gopher" }); sanitizeIncomingHeaders(g);
    expect(g["x-forwarded-proto"]).toBe("https");
  });
  it("a missing or malformed Host is answered 400 and never reaches Next; a herokuapp host gets x-robots-tag noindex", () => {
    for (const host of [undefined, "", "evil.example/path", "a b", "ev\til.example", "https://x"]) {
      const h: Record<string, string> = routerHeaders("198.51.100.7"); if (host === undefined) delete (h as any).host; else h.host = host;
      expect(sanitizeIncomingHeaders(h).ok, String(host)).toBe(false);
    }
    const seen: string[] = [];
    const res: any = { statusCode: 0, headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; }, end(b: string) { seen.push(b); } };
    guardListener(() => { throw new Error("must not reach Next"); })({ headers: { host: "bad host" } }, res);
    expect(res.statusCode).toBe(400);
    const res2: any = { setHeader(k: string, v: string) { (this.h ??= {})[k] = v; } };
    let reached = false;
    guardListener(() => { reached = true; })({ headers: routerHeaders("198.51.100.7") }, res2);
    expect(reached).toBe(true);
    expect(res2.h["x-robots-tag"]).toBe("noindex, nofollow");
    const res3: any = { setHeader(k: string, v: string) { (this.h ??= {})[k] = v; } };
    const res4: any = { setHeader(k: string, v: string) { (this.h ??= {})[k] = v; }, end() { /* 400 */ } };
    guardListener(() => undefined)({ headers: routerHeaders("198.51.100.7", { host: "diger.tech" }) }, res3);
    expect(res3.h).toBeUndefined(); // an allowed, non-herokuapp host: no noindex
    guardListener(() => undefined)({ headers: routerHeaders("198.51.100.7", { host: "www.example.com" }) }, res4);
    expect(res4.statusCode).toBe(400); // not in the allow-list (W1 P1-2)
  });
  it("the drop list is exactly what the code review found (a rename in Next or in the app must be reviewed here)", () => {
    expect([...DROP_EXACT].sort()).toEqual(["forwarded", "next-resume", "x-action-forwarded", "x-forwarded-server", "x-invocation-id", "x-matched-path", "x-next-resume-state-length", "x-nextjs-data", "x-nextjs-rewritten-path", "x-original-url", "x-real-ip", "x-rewrite-url"]);
    expect(DROP_PREFIX).toEqual(["x-vercel-", "x-middleware-", "x-invoke-", "x-now-"]);
  });
  it("MUTANT: the wrapper keeps the FIRST hop -> the bucket test fails", async () => {
    const { module } = await loadMutant("heroku/requestHeaders.mjs", [{ from: "return parts.length ? parts[parts.length - 1] : \"\";", to: "return parts.length ? parts[0] : \"\";" }]);
    const h = routerHeaders("10.9.9.9, 198.51.100.7"); (module as any).sanitizeIncomingHeaders(h);
    expect(h["x-forwarded-for"]).toBe("10.9.9.9");
  });
  it("MUTANT: x-vercel-* is not dropped -> caught", async () => {
    const { module } = await loadMutant("heroku/requestHeaders.mjs", [{ from: '["x-vercel-", "x-middleware-", "x-invoke-", "x-now-"]', to: '["x-middleware-", "x-invoke-", "x-now-"]' }]);
    const h = routerHeaders("198.51.100.7", { "x-vercel-ip-country": "SA" }); (module as any).sanitizeIncomingHeaders(h);
    expect(h["x-vercel-ip-country"]).toBe("SA");
  });
  it("MUTANT: x-real-ip is kept -> caught", async () => {
    const { module } = await loadMutant("heroku/requestHeaders.mjs", [{ from: '"x-real-ip", "forwarded",', to: '"forwarded",' }]);
    const h = routerHeaders("198.51.100.7", { "x-real-ip": "10.0.0.1" }); (module as any).sanitizeIncomingHeaders(h);
    expect(h["x-real-ip"]).toBe("10.0.0.1");
  });
});

describe("case 1: nothing changes for the worker or for Vercel", () => {
  const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
  it("the worker Procfile line is byte-identical to origin/main e5600fe4, and the web line is the only addition", () => {
    const lines = read("Procfile").split("\n");
    expect(lines[0]).toBe("worker: node --max-old-space-size=192 --max-semi-space-size=4 --import tsx agent/src/main.ts");
    expect(lines.slice(1)).toEqual(["web: node --max-old-space-size=384 heroku/web.mjs", ""]);
  });
  it("heroku-postbuild runs the three original worker commands, verbatim, unless HEROKU_APP_KIND is exactly web", () => {
    const pkg = JSON.parse(read("package.json")).scripts;
    expect(pkg["heroku-postbuild"]).toBe('if [ "$HEROKU_APP_KIND" = "web" ]; then node heroku/build-web.mjs; else npm ci --prefix agent --no-audit --no-fund && tsc -p agent/tsconfig.json && node agent/write-build-info.mjs; fi');
    expect(pkg.build).toBe("next build && tsx scripts/check-client-bundle-secrets.ts"); // the Vercel build command, unchanged
    expect(pkg.start).toBe("next start");
  });
  it("vercel.json sets no build command (Vercel runs `npm run build`) and nothing there names the new files", () => {
    const v = read("vercel.json");
    expect(v).not.toMatch(/buildCommand|heroku|HEROKU_APP_KIND|RESPONSE_START_LIMIT_MS/);
  });
});
