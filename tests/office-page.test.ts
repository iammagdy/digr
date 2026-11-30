import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config.mjs";
import robots from "../src/app/robots";
import sitemap from "../src/app/sitemap";

const EXPECTED_SOURCE_SHA256 = "94180c1fe88a6e46db09d7e7a10473766fdff8763656b8735d23df761066c0cb";
const EXPECTED_FEED_KEYS = [
  "elkebir",
  "johnny",
  "nafady",
  "hagras",
  "salem",
  "alatra",
  "fazza",
  "ashraf",
  "marbouha",
  "hazalqom",
  "officemgr",
  "scout",
];
const EXPECTED_FEED_URL = "https://pfinlfaqwnytesedchik.supabase.co/storage/v1/object/public/office-status/status.json";

function parsePeopleFromHtml(html: string): any[] {
  const pStart = html.indexOf("var PEOPLE = [");
  const pEnd = html.indexOf("];", pStart) + 2;
  const pCode = html.slice(pStart, pEnd);
  const ctx = vm.createContext({ Math });
  return vm.runInContext(pCode + "; PEOPLE;", ctx);
}

describe("DT-20261130-office-redesign: routing, rewrites, and headers config", () => {
  it("keeps /office rewrite unchanged and adds /models/:path* rewrite to /office/models/:path*", async () => {
    const rewrites = await nextConfig.rewrites!();
    expect(rewrites).toContainEqual({ source: "/office", destination: "/office/index.html" });
    expect(rewrites).toContainEqual({ source: "/models/:path*", destination: "/office/models/:path*" });
  });

  it("resolves relative ./models URLs from https://diger.tech/office to /models/... and maps to existing public/office/models/ files", async () => {
    const models = [
      "cto.glb",
      "officemanager.glb",
      "johnny.glb",
      "nafady.glb",
      "hagras.glb",
      "salem.glb",
      "alatra.glb",
      "fazza.glb",
      "ashraf.glb",
      "marbouha.glb",
      "hazalqom.glb",
      "scout.glb",
    ];

    for (const subPath of models) {
      const rel = `./models/${subPath}`;
      const expectedPathname = `/models/${subPath}`;
      const resolved = new URL(rel, "https://diger.tech/office");
      expect(resolved.pathname).toBe(expectedPathname);
      expect(resolved.pathname.startsWith("/models/")).toBe(true);

      const filePath = path.join(process.cwd(), "public/office/models", subPath);
      expect(existsSync(filePath)).toBe(true);
    }
  });

  it("sets noindex and glb Content-Type headers for both /office/models and /models routes", async () => {
    const headers = await nextConfig.headers!();
    expect(headers).toContainEqual({
      source: "/office",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    });
    expect(headers).toContainEqual({
      source: "/office/:path*",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    });
    expect(headers).toContainEqual({
      source: "/models/:path*",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    });
    expect(headers).toContainEqual({
      source: "/office/models/:path*.glb",
      headers: [{ key: "Content-Type", value: "model/gltf-binary" }],
    });
    expect(headers).toContainEqual({
      source: "/models/:path*.glb",
      headers: [{ key: "Content-Type", value: "model/gltf-binary" }],
    });

    const urls = sitemap().map((e) => e.url);
    expect(urls.some((u) => u.includes("/office"))).toBe(false);
    const r = robots();
    const rule = Array.isArray(r.rules) ? r.rules[0] : r.rules;
    const disallow = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
    expect(disallow.some((d) => String(d).includes("/office"))).toBe(false);
  });
});

describe("DT-20261130-office-redesign: office page contract & 3D redesign verification", () => {
  const html = readFileSync("public/office/index.html", "utf8");
  const PEOPLE = parsePeopleFromHtml(html);

  it("file sha256 equals the tested source artifact byte-for-byte", () => {
    const hash = createHash("sha256").update(html, "utf8").digest("hex");
    expect(hash).toBe(EXPECTED_SOURCE_SHA256);
  });

  it("the 12 feed keys are in PEOPLE", () => {
    for (const key of EXPECTED_FEED_KEYS) {
      expect(html).toContain(`key: "${key}"`);
    }
  });

  it("FEED_URL is the same status.json and polled every 30s (POLL_MS = 30000)", () => {
    expect(html).toContain(`FEED_URL = "${EXPECTED_FEED_URL}"`);
    expect(html).toContain("POLL_MS = 30000");
  });

  it("model paths in PEOPLE are distinct 3D models for all 12 people", () => {
    expect(html).toContain('model: "./models/cto.glb"');
    expect(html).toContain('model: "./models/officemanager.glb"');
    expect(html).toContain('model: "./models/johnny.glb"');
    expect(html).toContain('model: "./models/nafady.glb"');
    expect(html).toContain('model: "./models/hagras.glb"');
    expect(html).toContain('model: "./models/salem.glb"');
    expect(html).toContain('model: "./models/alatra.glb"');
    expect(html).toContain('model: "./models/fazza.glb"');
    expect(html).toContain('model: "./models/ashraf.glb"');
    expect(html).toContain('model: "./models/marbouha.glb"');
    expect(html).toContain('model: "./models/hazalqom.glb"');
    expect(html).toContain('model: "./models/scout.glb"');
  });

  it("the old Arabic lead name appears only inside translation map as ['الكبير', 'CTO'] and every label for key elkebir is 'CTO'", () => {
    const arabicMatches = html.match(/الكبير/g);
    expect(arabicMatches).toHaveLength(1);
    expect(html).toContain('["الكبير", "CTO"]');

    const elkebirEntry = PEOPLE.find((p: any) => p.key === "elkebir");
    expect(elkebirEntry).toBeDefined();
    expect(elkebirEntry.name).toBe("CTO");

    expect(html).not.toMatch(/name:\s*["'](?:الكبير|Elkebir)["']/);
    expect(html).not.toContain("name: \"الكبير\"");
    expect(html).not.toContain("Elkebir");
    expect(PEOPLE.every((p: any) => p.name !== "الكبير")).toBe(true);
  });

  it("has exactly 12 PEOPLE entries (12 feed keys, 0 with key null), each with a unique .glb model", () => {
    expect(PEOPLE).toHaveLength(12);

    const feedKeys = PEOPLE.filter((p: any) => p.key !== null).map((p: any) => p.key);
    expect(feedKeys).toHaveLength(12);
    for (const key of EXPECTED_FEED_KEYS) {
      expect(feedKeys).toContain(key);
    }

    const nullKeys = PEOPLE.filter((p: any) => p.key === null);
    expect(nullKeys).toHaveLength(0);

    const ctoModels = PEOPLE.filter((p: any) => p.model === "./models/cto.glb");
    expect(ctoModels).toHaveLength(1);
    expect(ctoModels[0].name).toBe("CTO");

    const uniqueModels = new Set(PEOPLE.map((p: any) => p.model));
    expect(uniqueModels.size).toBe(12);
    for (const p of PEOPLE) {
      expect(p.model).toMatch(/^\.\/models\/[a-z0-9_-]+\.glb$/);
      const filePath = path.join(process.cwd(), "public/office", p.model.replace(/^\.\//, ""));
      expect(existsSync(filePath)).toBe(true);
    }
  });

  it("resolves state and percent from live feed for all 12 people including officemgr and scout", () => {
    const pStart = html.indexOf("function personState(p)");
    const pEnd = html.indexOf("function isSleeping(p)");
    const stateFnCode = html.slice(pStart, pEnd);

    const pctStart = html.indexOf("function personPercent(p)");
    const pctEnd = html.indexOf("function statusLine(p)");
    const pctFnCode = html.slice(pctStart, pctEnd);

    const ctx = vm.createContext({
      lastData: { bots: {} },
      live: {
        officemgr: { state: "working", percent: 85 },
        scout: { state: "idle", percent: 100 },
      },
      sim: {},
      Math,
    });
    vm.runInContext(stateFnCode + "\n" + pctFnCode, ctx);

    const officemgr = PEOPLE.find((p: any) => p.key === "officemgr");
    const scout = PEOPLE.find((p: any) => p.key === "scout");

    expect(officemgr).toBeDefined();
    expect(scout).toBeDefined();

    const officemgrState = vm.runInContext(`personState(${JSON.stringify(officemgr)})`, ctx);
    const officemgrPct = vm.runInContext(`personPercent(${JSON.stringify(officemgr)})`, ctx);
    expect(officemgrState).toBe("working");
    expect(officemgrPct).toBe(85);

    const scoutState = vm.runInContext(`personState(${JSON.stringify(scout)})`, ctx);
    const scoutPct = vm.runInContext(`personPercent(${JSON.stringify(scout)})`, ctx);
    expect(scoutState).toBe("idle");
    expect(scoutPct).toBe(100);
  });

  it("node --check passes on the last <script> block", () => {
    const scriptMatches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
    expect(scriptMatches.length).toBeGreaterThan(0);
    const lastScript = scriptMatches[scriptMatches.length - 1][1];
    expect(lastScript.trim().length).toBeGreaterThan(0);
    expect(() => {
      execFileSync("node", ["--check"], { input: lastScript, stdio: ["pipe", "pipe", "pipe"] });
    }).not.toThrow();
  });
});
