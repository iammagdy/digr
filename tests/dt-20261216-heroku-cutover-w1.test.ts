import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { request } from "node:http";
import { connect, createServer as createTcp } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { cleanMutants, loadMutant } from "./helpers/mutants";
import { DEFAULT_ALLOWED_HOSTS, guardListener, parseAllowedHosts, sanitizeIncomingHeaders } from "../heroku/requestHeaders.mjs";
import { TEMPORARY_FAILURE_NO_CHARGE_AR } from "../src/lib/customerError";
import { withResponseStartKeepAlive, KEEP_ALIVE_FIRST_BYTE_CEILING_MS } from "../src/lib/server/chatKeepAlive";
import { publicOrigin, safeNextPath } from "../src/lib/server/authCallbackTarget";

/**
 * DT-20261216-heroku-cutover W1 (D-0644): the six fixes before diger.tech moves to Heroku.
 * P1-1 upgrade requests, P1-2 host allow-list, P2-5 http to https, P2-1/P2-2 chat early answer, P2-6 auth callback.
 * Fake model, fake clock, fake sockets on loopback only, no network, no money.
 */
const state = vi.hoisted(() => ({ exchange: null as any }));
vi.mock("../src/lib/supabase/server", () => ({ createServerSideClient: vi.fn(async () => ({ auth: { exchangeCodeForSession: state.exchange } })) }));
afterAll(cleanMutants);
const ROOT = path.join(__dirname, "..");
const HEROKU = "diger-web-c600a5e614bf.herokuapp.com";
const dirs: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
afterEach(() => { for (const c of children.splice(0)) c.kill("SIGKILL"); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const s = createTcp(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => resolve(p)); }); s.on("error", reject); });
}
/** A stand-in for Next's server.js: records every request that reaches it (headers + url) and every `upgrade` listener it tries to attach. */
const FAKE_NEXT = `
const http = require("http"); const fs = require("fs");
const server = http.createServer((req, res) => { fs.appendFileSync(process.env.HITS, JSON.stringify({ url: req.url, headers: req.headers }) + "\\n"); res.setHeader("content-type", "application/json"); res.end("ok"); });
server.on("upgrade", (req, socket) => { fs.appendFileSync(process.env.HITS, "NEXT_UPGRADE_RAN\\n"); socket.end("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\n\\r\\n"); });
server.listen(parseInt(process.env.PORT, 10), process.env.HOSTNAME, () => console.log("listening"));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
async function start(extraEnv: Record<string, string> = {}, webFile = path.join(ROOT, "heroku/web.mjs")) {
  const dir = mkdtempSync(path.join(tmpdir(), "dt-w1-")); dirs.push(dir);
  writeFileSync(path.join(dir, "server.js"), FAKE_NEXT);
  const hits = path.join(dir, "hits.log"); writeFileSync(hits, "");
  const port = await freePort();
  const env = { PATH: process.env.PATH ?? "", PORT: String(port), WEB_STANDALONE_DIR: dir, HITS: hits, ...extraEnv } as unknown as NodeJS.ProcessEnv;
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [webFile], { env });
  children.push(child);
  let out = ""; child.stdout.on("data", (d: Buffer) => { out += d; }); child.stderr.on("data", (d: Buffer) => { out += d; });
  const exited = new Promise<number | null>((r) => child.once("exit", (c: number | null) => r(c)));
  for (let i = 0; i < 100 && !out.includes("listening") && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  const hitLines = () => readFileSync(hits, "utf8").split("\n").filter(Boolean);
  return { child, port, output: () => out, exited, hitLines };
}
const get = (port: number, headers: Record<string, string>, p = "/x") => new Promise<{ status: number; headers: any; body: string }>((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, path: p, headers }, (res) => { let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: b })); });
  req.on("error", reject); req.end();
});
/** A raw socket: sends the bytes, returns everything received and whether the server closed the connection. */
function raw(port: number, bytes: string): Promise<{ received: string; closed: boolean }> {
  return new Promise((resolve) => {
    const s = connect(port, "127.0.0.1"); let received = ""; let closed = false;
    s.on("data", (d) => { received += d.toString(); }); s.on("close", () => { closed = true; resolve({ received, closed }); }); s.on("error", () => undefined);
    s.write(bytes);
    setTimeout(() => { if (!closed) { s.destroy(); resolve({ received, closed: false }); } }, 1500);
  });
}
const ROUTER = { "x-forwarded-proto": "https", "x-forwarded-for": "198.51.100.7" };

describe("P1-1: upgrade requests are closed by the wrapper and never reach Next", () => {
  it("a raw upgrade request: connection closed, 0 bytes back, Next's upgrade handler and request listener never run", async () => {
    const { port, hitLines } = await start();
    const r = await raw(port, `GET /x HTTP/1.1\r\nHost: ${HEROKU}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    expect(r.closed).toBe(true);
    expect(r.received).toBe("");
    expect(hitLines()).toEqual([]);
  });
  it("counter-case: an ordinary request on the same server is served", async () => {
    const { port, hitLines } = await start();
    const r = await get(port, { host: HEROKU, ...ROUTER });
    expect(r.status).toBe(200);
    expect(hitLines()).toHaveLength(1);
  });
  it("an upgrade with a forged x-middleware-rewrite and an absolute URL is closed the same way", async () => {
    const { port, hitLines } = await start();
    const r = await raw(port, `GET http://127.0.0.1:1/x HTTP/1.1\r\nHost: ${HEROKU}\r\nConnection: Upgrade\r\nUpgrade: h2c\r\nx-middleware-rewrite: /admin\r\n\r\n`);
    expect(r.received).toBe("");
    expect(hitLines()).toEqual([]);
  });
  it("MUTANT: the old wrapper (no upgrade handling): Next's own upgrade listener attaches -> its 101 reaches the client and its handler runs (caught)", async () => {
    const src = readFileSync(path.join(ROOT, "heroku/web.mjs"), "utf8");
    const edit = 'return event === "upgrade" ? this : original.call(this, event, ...rest);';
    expect(src.split(edit)).toHaveLength(2);
    const dir = mkdtempSync(path.join(tmpdir(), "dt-w1m-")); dirs.push(dir);
    const file = path.join(dir, "web.mutant.mjs");
    const own = 'http.Server.prototype.on.call(server, "upgrade", (_req, socket) => { socket.destroy(); });';
    expect(src.split(own)).toHaveLength(2);
    writeFileSync(file, src.replace(edit, "return original.call(this, event, ...rest);").replace(own, "").replace('"./requestHeaders.mjs"', JSON.stringify(path.join(ROOT, "heroku/requestHeaders.mjs"))));
    const { port, hitLines } = await start({}, file);
    const r = await raw(port, `GET /x HTTP/1.1\r\nHost: ${HEROKU}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    expect(r.received).toContain("101 Switching Protocols"); // the real wrapper answers nothing (first test)
    expect(hitLines()).toContain("NEXT_UPGRADE_RAN");
  });
});

describe("P1-2: only known hosts are served (WEB_ALLOWED_HOSTS or the built-in default)", () => {
  it("the default list is diger.tech, www.diger.tech and the trial address; exact match, case-insensitive, port ignored", () => {
    expect([...parseAllowedHosts(undefined)].sort()).toEqual([...DEFAULT_ALLOWED_HOSTS].sort());
    expect(DEFAULT_ALLOWED_HOSTS).toEqual(["diger.tech", "www.diger.tech", HEROKU]);
    for (const host of ["diger.tech", "DIGER.TECH", "Diger.Tech:443", "www.diger.tech:8080", HEROKU]) expect(sanitizeIncomingHeaders({ host, ...ROUTER }).ok, host).toBe(true);
  });
  it("everything else is refused: other names, suffix/prefix tricks, loopback, an IP, userinfo, a trailing dot, an empty host", () => {
    for (const host of ["evil.example", "diger.tech.evil.example", "evildiger.tech", "sub.diger.tech", "xwww.diger.tech", "diger.tech.", "localhost", "localhost:3000", "127.0.0.1", "127.0.0.1:8080", "0.0.0.0", "[::1]", "169.254.169.254", "diger.tech@evil.example", "diger.tech/x", "", "evil.herokuapp.com"]) {
      expect(sanitizeIncomingHeaders({ host, ...ROUTER }).ok, JSON.stringify(host)).toBe(false);
    }
    expect(sanitizeIncomingHeaders({ ...ROUTER }).ok).toBe(false);
  });
  it("the config: comma separated bare names, trimmed and lower-cased; it REPLACES the default", () => {
    const set = parseAllowedHosts(" Shop.Example.com , shop2.example.com ");
    expect([...set]).toEqual(["shop.example.com", "shop2.example.com"]);
    expect(sanitizeIncomingHeaders({ host: "diger.tech", ...ROUTER }, set).ok).toBe(false);
    expect(sanitizeIncomingHeaders({ host: "SHOP.example.com:443", ...ROUTER }, set).ok).toBe(true);
  });
  it("an invalid value is an error (the process refuses to start): empty, scheme, port, path, wildcard, empty entry, spaces, non-string junk", () => {
    for (const bad of ["", "   ", "https://diger.tech", "diger.tech:443", "diger.tech/x", "*.diger.tech", "diger.tech,,www.diger.tech", "diger.tech,", "a b", "-x.example", "x_y.example", "diger..tech"]) {
      expect(() => parseAllowedHosts(bad), JSON.stringify(bad)).toThrow(/WEB_ALLOWED_HOSTS/);
    }
  });
  it("real process: a foreign Host gets 400 and Next sees nothing; an allowed Host is served; loopback is NOT special", async () => {
    const { port, hitLines } = await start();
    expect((await get(port, { host: "evil.example", ...ROUTER })).status).toBe(400);
    expect((await get(port, { host: `127.0.0.1:${port}`, ...ROUTER })).status).toBe(400);
    expect((await get(port, { host: "localhost", ...ROUTER })).status).toBe(400);
    expect(hitLines()).toEqual([]);
    expect((await get(port, { host: "diger.tech", ...ROUTER })).status).toBe(200);
    expect(hitLines()).toHaveLength(1);
  });
  it("real process: an absolute-form request URL with a foreign host in the line but an allowed Host header never forwards the foreign host", async () => {
    const { port, hitLines } = await start();
    await raw(port, `GET http://evil.example/x HTTP/1.1\r\nHost: diger.tech\r\nx-forwarded-proto: https\r\n\r\n`);
    for (const l of hitLines()) { const h = JSON.parse(l).headers; expect(h["x-forwarded-host"]).toBe("diger.tech"); }
  });
  it("real process: WEB_ALLOWED_HOSTS replaces the list; an invalid value exits 1 before anything listens", async () => {
    const a = await start({ WEB_ALLOWED_HOSTS: "shop.example.com" });
    expect((await get(a.port, { host: "diger.tech", ...ROUTER })).status).toBe(400);
    expect((await get(a.port, { host: "shop.example.com", ...ROUTER })).status).toBe(200);
    const b = await start({ WEB_ALLOWED_HOSTS: "https://diger.tech" });
    expect(await b.exited).toBe(1);
    expect(b.output()).toContain("WEB_ALLOWED_HOSTS is invalid");
    expect(b.output()).not.toContain("listening");
    const c = await start({ WEB_ALLOWED_HOSTS: "" });
    expect(await c.exited).toBe(1);
  });
  it("MUTANT: the allow-list check removed -> a foreign Host is served (caught)", async () => {
    const { module } = await loadMutant<any>("heroku/requestHeaders.mjs", [{ from: "if (!allowedHosts.has(bareHost)) return { ok: false };", to: "" }]);
    expect(module.sanitizeIncomingHeaders({ host: "evil.example", ...ROUTER }).ok).toBe(true); // the real code answers false (test above)
  });
  it("MUTANT: the port is compared too -> diger.tech:443 refused (caught)", async () => {
    const { module } = await loadMutant<any>("heroku/requestHeaders.mjs", [{ from: 'const bareHost = host.replace(/:[0-9]{1,5}$/, "").toLowerCase();', to: 'const bareHost = host.toLowerCase();' }]);
    expect(module.sanitizeIncomingHeaders({ host: "diger.tech:443", ...ROUTER }).ok).toBe(false);
  });
});

describe("P2-5: plain http from outside is redirected to https on the same host; the app always sees https", () => {
  const run = (headers: Record<string, string>, url = "/path?q=1") => {
    let reached: any = null; const res: any = { h: {} as Record<string, string>, statusCode: 0, body: undefined as any, setHeader(k: string, v: string) { this.h[k] = v; }, end(b?: string) { this.body = b; } };
    guardListener((req: any) => { reached = { ...req.headers }; })({ url, headers: { ...headers } }, res);
    return { res, reached };
  };
  it("http: 308 to https://<same host><path+query>, nothing reaches Next", () => {
    const { res, reached } = run({ host: "diger.tech", "x-forwarded-proto": "http", "x-forwarded-for": "198.51.100.7" });
    expect(res.statusCode).toBe(308);
    expect(res.h.location).toBe("https://diger.tech/path?q=1");
    expect(reached).toBeNull();
  });
  it("the port of the Host and a //path do not leak into the target; the host stays the allowed one", () => {
    expect(run({ host: "WWW.diger.tech:80", "x-forwarded-proto": "http" }, "//evil.example/x").res.h.location).toBe("https://www.diger.tech//evil.example/x");
    expect(run({ host: HEROKU, "x-forwarded-proto": "http" }, "/").res.h.location).toBe(`https://${HEROKU}/`);
  });
  it("only an origin-form path is redirected: absolute-form and * are 400", () => {
    expect(run({ host: "diger.tech", "x-forwarded-proto": "http" }, "http://evil.example/x").res.statusCode).toBe(400);
    expect(run({ host: "diger.tech", "x-forwarded-proto": "http" }, "*").res.statusCode).toBe(400);
  });
  it("last hop wins: 'https, http' is http (redirect), 'http, https' is https (served)", () => {
    expect(run({ host: "diger.tech", "x-forwarded-proto": "https, http" }).res.statusCode).toBe(308);
    const ok = run({ host: "diger.tech", "x-forwarded-proto": "http, https" });
    expect(ok.reached).not.toBeNull(); expect(ok.res.statusCode).toBe(0);
  });
  it("https, missing or junk proto: served, and Next sees x-forwarded-proto https / port 443", () => {
    for (const proto of ["https", undefined, "gopher", "javascript"]) {
      const h: Record<string, string> = { host: "diger.tech" }; if (proto) h["x-forwarded-proto"] = proto;
      const { reached } = run(h);
      expect(reached, String(proto)).not.toBeNull();
      expect(reached["x-forwarded-proto"]).toBe("https"); expect(reached["x-forwarded-port"]).toBe("443");
    }
  });
  it("a refused host is 400 BEFORE any redirect (an attacker cannot use the redirect to bounce to a chosen host)", () => {
    const { res } = run({ host: "evil.example", "x-forwarded-proto": "http" });
    expect(res.statusCode).toBe(400); expect(res.h.location).toBeUndefined();
  });
  it("real process over a socket: http gets 308 and Next sees 0 requests; https is served with proto https", async () => {
    const { port, hitLines } = await start();
    const r = await get(port, { host: "diger.tech", "x-forwarded-proto": "http" }, "/login?next=/a");
    expect(r.status).toBe(308); expect(r.headers.location).toBe("https://diger.tech/login?next=/a");
    expect(hitLines()).toEqual([]);
    const ok = await get(port, { host: "diger.tech", "x-forwarded-proto": "https" });
    expect(ok.status).toBe(200);
    expect(JSON.parse(hitLines()[0]).headers["x-forwarded-proto"]).toBe("https");
  });
  it("noindex: the herokuapp host gets x-robots-tag, diger.tech and www.diger.tech get NONE", async () => {
    const { port } = await start();
    expect((await get(port, { host: HEROKU, ...ROUTER })).headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect((await get(port, { host: "diger.tech", ...ROUTER })).headers["x-robots-tag"]).toBeUndefined();
    expect((await get(port, { host: "www.diger.tech", ...ROUTER })).headers["x-robots-tag"]).toBeUndefined();
  });
  it("MUTANT: proto left as the client sent it -> http reaches Next (caught)", async () => {
    const { module } = await loadMutant<any>("heroku/requestHeaders.mjs", [{ from: 'headers["x-forwarded-proto"] = "https";', to: "" }]);
    const h: Record<string, string> = { host: "diger.tech", "x-forwarded-proto": "gopher" }; module.sanitizeIncomingHeaders(h);
    expect(h["x-forwarded-proto"]).toBe("gopher");
  });
  it("MUTANT: no redirect for http -> served as is (caught)", async () => {
    const { module } = await loadMutant<any>("heroku/requestHeaders.mjs", [{ from: 'const insecure = lastHop(headers["x-forwarded-proto"]).toLowerCase() === "http";', to: "const insecure = false;" }]);
    expect(module.sanitizeIncomingHeaders({ host: "diger.tech", "x-forwarded-proto": "http" }).insecure).toBe(false);
  });
});

describe("P2-1 / P2-2: the early chat answer starts after sign-in and always carries the cookie decided before the first byte", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); vi.spyOn(console, "info").mockImplementation(() => undefined); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const ok = () => new Response(JSON.stringify({ success: true }), { status: 200 });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("slow sign-in (14 s) + limit 20 s: the early answer is capped at the 28 s ceiling (not 34 s) and carries the cookie decided at 14 s", async () => {
    let calls = 0;
    const p = withResponseStartKeepAlive(async (ka) => { await wait(14_000); ka.cookie({ set: "gst_new" }); calls += 1; await wait(60_000); return ok(); }, { limitMs: 20_000 });
    let res: Response | undefined; void p.then((r) => { res = r; });
    await vi.advanceTimersByTimeAsync(27_900); expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(res!.status).toBe(200);
    expect(res!.headers.get("set-cookie")).toMatch(/guest_session_id=gst_new/);
    expect(calls).toBe(1);
  });
  it("fast sign-in (1 s) + limit 20 s: the early answer comes at 21 s, with the cookie (the clock starts after sign-in)", async () => {
    const p = withResponseStartKeepAlive(async (ka) => { await wait(1_000); ka.cookie({ set: "gst_a" }); await wait(60_000); return ok(); }, { limitMs: 20_000 });
    let res: Response | undefined; void p.then((r) => { res = r; });
    await vi.advanceTimersByTimeAsync(20_900); expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(res!.headers.get("set-cookie")).toMatch(/gst_a/);
  });
  it("sign-in not done at the ceiling: a plain 503 with the temporary sentence, no stream, and cookie() answers false so the route stops", async () => {
    let stopped: boolean | null = null; let workAfter = 0;
    const p = withResponseStartKeepAlive(async (ka) => { await wait(40_000); stopped = !ka.cookie({ set: "gst_late" }); if (stopped) return new Response(null, { status: 503 }); workAfter += 1; return ok(); }, { limitMs: 20_000 });
    let res: Response | undefined; void p.then((r) => { res = r; });
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_FIRST_BYTE_CEILING_MS + 100);
    expect(res!.status).toBe(503);
    expect(res!.headers.get("set-cookie")).toBeNull();
    expect(await res!.json()).toEqual({ success: false, error: TEMPORARY_FAILURE_NO_CHARGE_AR, reason: "internal_error" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stopped).toBe(true); expect(workAfter).toBe(0);
  });
  it("an answer before the limit (sign-in decided, work done in 3 s) is returned unchanged, no timer left", async () => {
    const mine = ok();
    const p = withResponseStartKeepAlive(async (ka) => { ka.cookie({ set: "gst_a" }); await wait(3_000); return mine; }, { limitMs: 20_000 });
    await vi.advanceTimersByTimeAsync(3_100);
    expect(await p).toBe(mine); expect(vi.getTimerCount()).toBe(0);
  });
  it("an early refusal that never reaches the cookie decision (e.g. 401) keeps its status and leaves no timer", async () => {
    const refused = new Response("{}", { status: 401 });
    expect(await withResponseStartKeepAlive(async () => refused, { limitMs: 20_000 })).toBe(refused);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("P2-2: the cookie is frozen at the first byte: a later cookie() cannot change what was promised", async () => {
    let ka2: any;
    const p = withResponseStartKeepAlive(async (ka) => { ka2 = ka; ka.cookie({ set: "gst_first" }); await wait(50_000); return ok(); }, { limitMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_100);
    ka2.cookie({ set: "gst_second" });
    expect((await p).headers.get("set-cookie")).toMatch(/gst_first/);
  });
  for (const how of ["rejects", "body fails", "hold cap"] as const) {
    it(`P2-2: late failure (${how}): HTTP 200 with the cookie, the ordinary Arabic failure JSON, and a retry with that cookie is the same guest`, async () => {
      const p = withResponseStartKeepAlive(async (ka) => {
        ka.cookie({ set: "gst_g1" });
        if (how === "hold cap") return new Promise<Response>(() => undefined);
        await wait(30_000);
        if (how === "rejects") throw new Error("model down");
        return { status: 200, text: async () => { throw new Error("body"); } } as unknown as Response;
      }, { limitMs: 5_000, holdCapMs: 40_000 });
      await vi.advanceTimersByTimeAsync(5_100);
      const res = await p; const textP = res.text();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toMatch(/guest_session_id=gst_g1/);
      expect(JSON.parse(await textP)).toEqual({ success: false, error: TEMPORARY_FAILURE_NO_CHARGE_AR, reason: "internal_error" });
    });
  }
  it("MUTANT: the clock starts at the request (old behaviour) -> a slow sign-in gets an early answer WITHOUT the cookie (caught)", async () => {
    const { module } = await loadMutant<any>("src/lib/server/chatKeepAlive.ts", [{ from: "work = run({", to: "startClock(); work = run({" }]);
    const p = module.withResponseStartKeepAlive(async (ka: any) => { await wait(14_000); ka.cookie({ set: "gst_new" }); await wait(60_000); return ok(); }, { limitMs: 10_000 });
    let res: Response | undefined; void p.then((r: Response) => { res = r; });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(res!.headers.get("set-cookie")).toBeNull(); // the real helper has no answer yet at 10.1 s (test above)
  });
  it("MUTANT: no ceiling -> a sign-in over 30 s is never answered before Heroku's H12 (caught)", async () => {
    const { module } = await loadMutant<any>("src/lib/server/chatKeepAlive.ts", [{ from: "}, ceilingMs);", to: "}, 10_000_000);" }]);
    const p = module.withResponseStartKeepAlive(async (ka: any) => { await wait(40_000); ka.cookie(null); return ok(); }, { limitMs: 20_000 });
    let res: Response | undefined; void p.then((r: Response) => { res = r; });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(res).toBeUndefined();
  });
});

describe("P2-6: /auth/callback builds its target from the configured site address and follows only same-site paths", () => {
  const O = "https://diger.tech";
  afterEach(() => { vi.unstubAllEnvs(); });
  it("accepted: one leading slash, with query and hash", () => {
    for (const n of ["/dashboard", "/dashboard/chat?x=1&y=2", "/a#b", "/%E2%9C%93", "/"]) expect(safeNextPath(n, O), n).toBe(n);
  });
  it("default when absent", () => { expect(safeNextPath(null, O)).toBe("/dashboard/chat"); expect(safeNextPath("", O)).toBe("/dashboard/chat"); });
  it("refused (default page): @host, //host, /\\host, absolute URLs, schemes, encoded forms of those, control chars, backslashes", () => {
    for (const n of ["@evil.example", ".evil.example", "evil.example", "//evil.example", "/\\evil.example", "https://evil.example", "http://diger.tech@evil.example", "javascript:alert(1)",
      "/%2Fevil.example", "/%5Cevil.example", "%2F%2Fevil.example", "/%2f/evil.example", "/\t/evil.example", "/\n/evil.example", "/a\\b", "/%0d%0aLocation:x", "/%", "/%E0%A4%A"]) {
      expect(safeNextPath(n, O), JSON.stringify(n)).toBe("/dashboard/chat");
    }
  });
  it("the origin: NEXT_PUBLIC_SITE_URL (origin only) when set, else the request's own origin (previews, localhost)", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://diger.tech/some/path/");
    expect(publicOrigin("https://0.0.0.0:3000/auth/callback?code=x")).toBe("https://diger.tech");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect(publicOrigin("https://preview.example/auth/callback")).toBe("https://preview.example");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "not a url");
    expect(publicOrigin("https://preview.example/auth/callback")).toBe("https://preview.example");
  });
  describe("the route", () => {
    it("a valid code on the Heroku dyno (request.url = https://0.0.0.0:3000): redirects to the site address, never 0.0.0.0", async () => {
      vi.resetModules(); vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://diger.tech");
      state.exchange = vi.fn(async () => ({ error: null }));
      const { GET } = await import("../src/app/auth/callback/route");
      const res = await GET(new Request("https://0.0.0.0:3000/auth/callback?code=abc&next=/dashboard/wallet"));
      expect(res.headers.get("location")).toBe("https://diger.tech/dashboard/wallet");
      expect(state.exchange).toHaveBeenCalledWith("abc");
    });
    it("next=@evil.example and next=//evil.example after a valid code: the default page on our own site", async () => {
      vi.resetModules(); vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://diger.tech");
      state.exchange = vi.fn(async () => ({ error: null }));
      const { GET } = await import("../src/app/auth/callback/route");
      for (const n of ["@evil.example", "//evil.example", "/\\evil.example", "/%2Fevil.example"]) {
        const res = await GET(new Request(`https://0.0.0.0:3000/auth/callback?code=abc&next=${encodeURIComponent(n)}`));
        expect(res.headers.get("location"), n).toBe("https://diger.tech/dashboard/chat");
      }
    });
    it("a failed code and a missing code go to /verify?error=auth-code-error on the site address", async () => {
      vi.resetModules(); vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://diger.tech");
      state.exchange = vi.fn(async () => ({ error: { message: "bad" } }));
      const { GET } = await import("../src/app/auth/callback/route");
      expect((await GET(new Request("https://0.0.0.0:3000/auth/callback?code=bad"))).headers.get("location")).toBe("https://diger.tech/verify?error=auth-code-error");
      expect((await GET(new Request("https://0.0.0.0:3000/auth/callback"))).headers.get("location")).toBe("https://diger.tech/verify?error=auth-code-error");
    });
  });
  it("MUTANT: the old code (request origin, unchecked next) -> 0.0.0.0 and an off-site redirect (caught)", () => {
    const old = (url: string, next: string) => `${new URL(url).origin}${next}`;
    expect(old("https://0.0.0.0:3000/auth/callback", "@evil.example")).toBe("https://0.0.0.0:3000@evil.example");
    expect(`${publicOrigin("https://0.0.0.0:3000/auth/callback")}${safeNextPath("@evil.example", O)}`).not.toContain("evil.example");
  });
});
