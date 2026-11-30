import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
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

  it("file sha256 equals the tested source artifact", () => {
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

  it("the old lead name is nowhere in the page as a person name", () => {
    expect(html).not.toMatch(/name:\s*["'](?:الكبير|Elkebir)["']/);
    expect(html).not.toContain("name: \"الكبير\"");
    expect(html).not.toContain("name: 'الكبير'");
    expect(html).not.toContain("Elkebir");
    expect(html).toContain('name: "CTO"');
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
