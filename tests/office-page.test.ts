import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config.mjs";
import robots from "../src/app/robots";
import sitemap from "../src/app/sitemap";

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

describe("DT-20261130-office-people: routing, rewrites, and headers config", () => {
  it("keeps /office rewrite unchanged and adds /models/:path* rewrite to /office/models/:path*", async () => {
    const rewrites = await nextConfig.rewrites!();
    expect(rewrites).toContainEqual({ source: "/office", destination: "/office/index.html" });
    expect(rewrites).toContainEqual({ source: "/models/:path*", destination: "/office/models/:path*" });
  });

  it("resolves relative ./models URLs from https://diger.tech/office to /models/... and maps to existing public/office/models/ files", async () => {
    const assets = [
      { rel: "./models/cto.glb", expectedPathname: "/models/cto.glb", subPath: "cto.glb" },
      { rel: "./models/officemanager.glb", expectedPathname: "/models/officemanager.glb", subPath: "officemanager.glb" },
      { rel: "./models/johnny.glb", expectedPathname: "/models/johnny.glb", subPath: "johnny.glb" },
      { rel: "./models/nafady.glb", expectedPathname: "/models/nafady.glb", subPath: "nafady.glb" },
      { rel: "./models/hagras.glb", expectedPathname: "/models/hagras.glb", subPath: "hagras.glb" },
      { rel: "./models/salem.glb", expectedPathname: "/models/salem.glb", subPath: "salem.glb" },
      { rel: "./models/alatra.glb", expectedPathname: "/models/alatra.glb", subPath: "alatra.glb" },
      { rel: "./models/fazza.glb", expectedPathname: "/models/fazza.glb", subPath: "fazza.glb" },
      { rel: "./models/ashraf.glb", expectedPathname: "/models/ashraf.glb", subPath: "ashraf.glb" },
      { rel: "./models/marbouha.glb", expectedPathname: "/models/marbouha.glb", subPath: "marbouha.glb" },
      { rel: "./models/hazalqom.glb", expectedPathname: "/models/hazalqom.glb", subPath: "hazalqom.glb" },
      { rel: "./models/scout.glb", expectedPathname: "/models/scout.glb", subPath: "scout.glb" },
    ];

    for (const { rel, expectedPathname, subPath } of assets) {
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

describe("DT-20261130-office-people: office page contract & 3D people verification", () => {
  const html = readFileSync("public/office/index.html", "utf8");
  const PEOPLE = parsePeopleFromHtml(html);

  it("content validation verifies 3D engine, shadows, sub-step frame loop, and natural walk speed", () => {
    expect(html).toContain("THREE.WebGLRenderer");
    expect(html).toContain("THREE.PCFShadowMap");
    expect(html).toContain("SUB_DT = 1 / 60");
    expect(html).toContain("glbPickClip");
    expect(html).toContain("glbSetClip");
    expect(html).toContain("next.timeScale = spd / 1.402");
    expect(html).toContain("rawDt > 0.25");
    expect(html).toContain("o.receiveShadow = false");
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

  it("model paths in PEOPLE are all valid and distinct files under ./models/", () => {
    expect(PEOPLE).toHaveLength(12);
    const models = PEOPLE.map((p: any) => p.model);
    expect(new Set(models).size).toBe(12);
    for (const m of models) {
      expect(m).toMatch(/^\.\/models\/[a-z0-9_-]+\.glb$/);
      const subPath = m.replace("./models/", "");
      expect(existsSync(path.join(process.cwd(), "public/office/models", subPath))).toBe(true);
    }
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

  it("has exactly 12 PEOPLE entries (10 feed keys + 2 with key null), each with a unique model path", () => {
    expect(PEOPLE).toHaveLength(12);

    const feedKeys = PEOPLE.filter((p: any) => p.key !== null).map((p: any) => p.key);
    expect(feedKeys).toHaveLength(10);
    for (const key of EXPECTED_FEED_KEYS) {
      expect(feedKeys).toContain(key);
    }

    const nullKeys = PEOPLE.filter((p: any) => p.key === null);
    expect(nullKeys).toHaveLength(2);
    expect(nullKeys.map((p: any) => p.name).sort()).toEqual(["Office Manager", "Provider Analyst"].sort());

    const ctoEntry = PEOPLE.find((p: any) => p.name === "CTO");
    expect(ctoEntry.model).toBe("./models/cto.glb");

    const models = PEOPLE.map((p: any) => p.model);
    expect(new Set(models).size).toBe(12);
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
