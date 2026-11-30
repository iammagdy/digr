import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config.mjs";
import robots from "../src/app/robots";
import sitemap from "../src/app/sitemap";

const EXPECTED_SOURCE_SHA256 = "d338f382f95f6d4592d62631ccb812603ad68ec9dce6ff20ad8381977223d7bd";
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
];
const EXPECTED_FEED_URL = "https://pfinlfaqwnytesedchik.supabase.co/storage/v1/object/public/office-status/status.json";

function parsePeopleFromHtml(html: string): any[] {
  const pStart = html.indexOf("var PEOPLE = [");
  const pEnd = html.indexOf("];", pStart) + 2;
  const pCode = html.slice(pStart, pEnd);
  const ctx = vm.createContext({ Math });
  return vm.runInContext(pCode + "; PEOPLE;", ctx);
}

describe("DT-20261130-office-redesign: hidden noindex office routing and host config", () => {
  it("keeps next.config.mjs /office rewrite + noindex headers, glb mime type, and excludes /office from sitemap/robots", async () => {
    const rewrites = await nextConfig.rewrites!();
    expect(rewrites).toContainEqual({ source: "/office", destination: "/office/index.html" });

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
      source: "/office/models/:path*.glb",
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

  it("the 10 feed keys are in PEOPLE", () => {
    for (const key of EXPECTED_FEED_KEYS) {
      expect(html).toContain(`key: "${key}"`);
    }
  });

  it("FEED_URL is the same status.json and polled every 30s (POLL_MS = 30000)", () => {
    expect(html).toContain(`FEED_URL = "${EXPECTED_FEED_URL}"`);
    expect(html).toContain("POLL_MS = 30000");
  });

  it("model paths are ./models/cto.glb and ./models/dev.glb", () => {
    expect(html).toContain('model: "./models/cto.glb"');
    expect(html).toContain('model: "./models/dev.glb"');
  });

  it("the old lead name appears only inside translation map and maps to CTO, and every visible label for elkebir is CTO", () => {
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

  it("has exactly 12 PEOPLE entries (10 feed keys + 2 with key null), 1 using ./models/cto.glb and 11 using ./models/dev.glb", () => {
    expect(PEOPLE).toHaveLength(12);

    const feedKeys = PEOPLE.filter((p: any) => p.key !== null).map((p: any) => p.key);
    expect(feedKeys).toHaveLength(10);
    for (const key of EXPECTED_FEED_KEYS) {
      expect(feedKeys).toContain(key);
    }

    const nullKeys = PEOPLE.filter((p: any) => p.key === null);
    expect(nullKeys).toHaveLength(2);
    expect(nullKeys.map((p: any) => p.name).sort()).toEqual(["Office Manager", "Provider Analyst"].sort());

    const ctoModels = PEOPLE.filter((p: any) => p.model === "./models/cto.glb");
    expect(ctoModels).toHaveLength(1);
    expect(ctoModels[0].name).toBe("CTO");

    const devModels = PEOPLE.filter((p: any) => p.model === "./models/dev.glb");
    expect(devModels).toHaveLength(11);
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
