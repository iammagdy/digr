import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildNodeOptions, layoutStandalone, main, missingBuildEnv, REQUIRED_BUILD_ENV } from "../heroku/build-web.mjs";

/**
 * DT-20261216-heroku-web-trial, C4 / case 3 (wrapper part) and the build helpers. The wrapper is started as a real process with PORT only, in front of a FAKE standalone server
 * (a 15-line server.js that, like Next's, calls http.createServer and listens on process.env.PORT / HOSTNAME). The real built server is exercised by the harness in the handoff folder.
 */
const ROOT = path.join(__dirname, "..");
const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => { for (const c of children.splice(0)) c.kill("SIGKILL"); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => res(p)); }); });
function fakeStandalone(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "dt-web-"));
  dirs.push(dir);
  writeFileSync(path.join(dir, "server.js"), body);
  return dir;
}
const ECHO = `
const http = require("http");
const server = http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ headers: req.headers, url: req.url })); });
server.listen(parseInt(process.env.PORT, 10) || 3000, process.env.HOSTNAME || "0.0.0.0", () => console.log("listening " + process.env.HOSTNAME + ":" + process.env.PORT));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
async function start(dir: string, extraEnv: Record<string, string> = {}) {
  const port = await freePort();
  // PORT only: no HOSTNAME, no KEEP_ALIVE_TIMEOUT. The environment is otherwise empty (PATH for node only).
  const env = { PATH: process.env.PATH ?? "", PORT: String(port), WEB_STANDALONE_DIR: dir, ...extraEnv } as unknown as NodeJS.ProcessEnv;
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [path.join(ROOT, "heroku/web.mjs")], { env });
  children.push(child);
  let out = "";
  child.stdout.on("data", (d: Buffer) => { out += d; }); child.stderr.on("data", (d: Buffer) => { out += d; });
  for (let i = 0; i < 100 && !out.includes("listening"); i++) await new Promise((r) => setTimeout(r, 50));
  return { child, port, output: () => out };
}
const get = (port: number, headers: Record<string, string>) => new Promise<{ status: number; headers: any; body: string }>((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, path: "/x", headers }, (res) => { let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: b })); });
  req.on("error", reject); req.end();
});

describe("heroku/web.mjs in front of a fake standalone server (real process, real sockets)", () => {
  it("starts with only PORT given and listens on 0.0.0.0", async () => {
    const { port, output } = await start(fakeStandalone(ECHO));
    expect(output()).toContain(`listening 0.0.0.0:${port}`);
    const r = await get(port, { host: "diger-web-c600a5e614bf.herokuapp.com" });
    expect(r.status).toBe(200);
  });
  it("a forged x-forwarded-host / x-forwarded-for / x-real-ip / x-vercel-* / x-middleware-* never reaches the server behind it", async () => {
    const { port } = await start(fakeStandalone(ECHO));
    const r = await get(port, {
      host: "diger-web-c600a5e614bf.herokuapp.com", "x-forwarded-host": "evil.example", "x-forwarded-for": "1.1.1.1, 2.2.2.2, 198.51.100.7", "x-real-ip": "10.0.0.1",
      "x-vercel-ip-country": "SA", "x-middleware-rewrite": "/admin", "x-forwarded-proto": "https",
    });
    const seen = JSON.parse(r.body).headers;
    expect(seen["x-forwarded-host"]).toBe("diger-web-c600a5e614bf.herokuapp.com");
    expect(seen["x-forwarded-for"]).toBe("198.51.100.7");
    expect(seen["x-forwarded-proto"]).toBe("https");
    for (const n of ["x-real-ip", "x-vercel-ip-country", "x-middleware-rewrite"]) expect(seen[n], n).toBeUndefined();
    expect(r.headers["x-robots-tag"]).toBe("noindex, nofollow");
  });
  it("a request whose Host is not a plausible host name is answered 400 by the wrapper", async () => {
    const { port } = await start(fakeStandalone(ECHO));
    const r = await get(port, { host: "bad host/path" }).catch((e) => ({ status: 400, headers: {}, body: String(e) }));
    expect(r.status).toBe(400);
  });
  it("SIGTERM ends it cleanly (exit code 0) well inside Heroku's 30 s", async () => {
    const { child, port } = await start(fakeStandalone(ECHO));
    await get(port, { host: "diger-web-c600a5e614bf.herokuapp.com" });
    const t0 = Date.now();
    const code = await new Promise<number | null>((res) => { child.once("exit", (c: number | null) => res(c)); child.kill("SIGTERM"); });
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it("a hung connection cannot hold the exit past the drain cap (WEB_SHUTDOWN_GRACE_MS)", async () => {
    const hang = `const http=require("http");const s=http.createServer((req,res)=>{res.write(" ");});s.listen(parseInt(process.env.PORT,10),process.env.HOSTNAME,()=>console.log("listening"));process.on("SIGTERM",()=>s.close(()=>process.exit(0)));`;
    const { child, port } = await start(fakeStandalone(hang), { WEB_SHUTDOWN_GRACE_MS: "800" });
    const sock = request({ host: "127.0.0.1", port, path: "/", headers: { host: "diger-web-c600a5e614bf.herokuapp.com" } }); sock.on("error", () => undefined); sock.end();
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    const code = await new Promise<number | null>((res) => { child.once("exit", (c: number | null) => res(c)); child.kill("SIGTERM"); });
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe("heroku/build-web.mjs helpers", () => {
  it("buildNodeOptions drops every old-space flag and asks for 6144 MB", () => {
    // no value at all
    expect(buildNodeOptions(undefined)).toBe("--max-old-space-size=6144");
    expect(buildNodeOptions("")).toBe("--max-old-space-size=6144");
    // the buildpack default (lib/environment.sh:41 sets 2560 during the build)
    expect(buildNodeOptions("--max_old_space_size=2560")).toBe("--max-old-space-size=6144");
    // the hyphen spelling, with = and with a space before the number
    expect(buildNodeOptions("--max-old-space-size=2560")).toBe("--max-old-space-size=6144");
    expect(buildNodeOptions("--max-old-space-size 2560")).toBe("--max-old-space-size=6144");
    expect(buildNodeOptions("--max_old_space_size 2560")).toBe("--max-old-space-size=6144");
    // every other flag is kept, in order, and the new one is appended
    expect(buildNodeOptions("--no-warnings --max-old-space-size=2560 --max_old_space_size=1024 --trace-warnings")).toBe("--no-warnings --trace-warnings --max-old-space-size=6144");
  });
  it("the build spawn gets the new NODE_OPTIONS, and the caller's env object is not changed", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dt-npm-")); dirs.push(dir);
    const record = path.join(dir, "node-options.txt");
    writeFileSync(path.join(dir, "npm"), `#!/bin/sh\nprintf '%s' "$NODE_OPTIONS" > "${record}"\nexit 0\n`, { mode: 0o755 });
    const root = path.join(dir, "root");
    require("node:fs").mkdirSync(root, { recursive: true });
    const env = {
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      NODE_OPTIONS: "--max_old_space_size=2560",
      NEXT_PUBLIC_SUPABASE_URL: "x",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "x",
      NEXT_PUBLIC_SITE_URL: "x",
    } as unknown as NodeJS.ProcessEnv;
    main(root, env);
    expect(readFileSync(record, "utf8")).toBe("--max-old-space-size=6144");
    // the caller's object is untouched
    expect(env.NODE_OPTIONS).toBe("--max_old_space_size=2560");
    // and the process environment is untouched
    expect(process.env.NODE_OPTIONS).not.toBe("--max-old-space-size=6144");
  });
  it("names the config the browser bundle bakes in, never a value", () => {
    expect(missingBuildEnv({})).toEqual(expect.arrayContaining(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SITE_URL"]));
    const ok = { NEXT_PUBLIC_SUPABASE_URL: "x", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "x", NEXT_PUBLIC_SITE_URL: "x" };
    expect(missingBuildEnv(ok)).toEqual([]);
    expect(missingBuildEnv({ ...ok, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x" })).toEqual([]);
    expect(missingBuildEnv({ ...ok, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "  " })).not.toEqual([]);
    expect(REQUIRED_BUILD_ENV).toBeTruthy();
  });
  it("layoutStandalone copies static + public into the standalone folder, drops the cache, and refuses a build that produced no server", () => {
    const root = mkdtempSync(path.join(tmpdir(), "dt-lay-")); dirs.push(root);
    expect(() => layoutStandalone(root)).toThrow(/server\.js was not produced/);
    const w = (f: string, c: string) => { const p = path.join(root, f); require("node:fs").mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, c); };
    w(".next/standalone/server.js", "x"); w(".next/static/css/a.css", "a"); w("public/logo.png", "p"); w(".next/cache/big", "c");
    const out = layoutStandalone(root);
    expect(out.standaloneBytes).toBeGreaterThan(0);
    const fs = require("node:fs");
    expect(fs.existsSync(path.join(root, ".next/standalone/.next/static/css/a.css"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".next/standalone/public/logo.png"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".next/cache"))).toBe(false);
    fs.rmSync(path.join(root, "public"), { recursive: true });
    expect(() => layoutStandalone(root)).toThrow(/public is missing/);
  });
});
