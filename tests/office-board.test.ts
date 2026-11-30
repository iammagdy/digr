import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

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

describe("DT-20261130-office-redesign: 3D office assets and board/interaction assertions", () => {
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

  it("models directory contains all required 3D assets and README", () => {
    const modelsDir = path.join(process.cwd(), "public/office/models");
    expect(existsSync(path.join(modelsDir, "cto.glb"))).toBe(true);
    expect(existsSync(path.join(modelsDir, "dev.glb"))).toBe(true);
    expect(existsSync(path.join(modelsDir, "Textures/colormap.png"))).toBe(true);
    expect(existsSync(path.join(modelsDir, "README.md"))).toBe(true);
  });

  it("the old lead name is retired and nowhere used as a person name in the page", () => {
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

  it("supports #hatch_target=tv mode and detail card interaction", () => {
    expect(html).toContain("hatch_target");
    expect(html).toContain("card");
    expect(html).toContain("Overview");
    expect(html).toContain("Dev Hall");
    expect(html).toContain("Break Room");
  });
});
