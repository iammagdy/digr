import { existsSync, readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("DT-20261130-office-redesign: 3D models directory and interactive camera/UI controls", () => {
  const html = readFileSync("public/office/index.html", "utf8");

  it("models directory contains all required 3D assets and README", () => {
    const modelsDir = path.join(process.cwd(), "public/office/models");
    const expectedModels = [
      "cto.glb.gz",
      "johnny.glb.gz",
      "nafady.glb.gz",
      "hagras.glb.gz",
      "salem.glb.gz",
      "alatra.glb.gz",
      "fazza.glb.gz",
      "ashraf.glb.gz",
      "marbouha.glb.gz",
      "hazalqom.glb.gz",
      "officemanager.glb.gz",
      "scout.glb.gz",
    ];

    for (const m of expectedModels) {
      expect(existsSync(path.join(modelsDir, m))).toBe(true);
    }
    expect(existsSync(path.join(modelsDir, "README.md"))).toBe(true);

    const totalBytes = expectedModels.reduce((acc, m) => {
      return acc + statSync(path.join(modelsDir, m)).size;
    }, 0);
    expect(totalBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    for (const model of expectedModels) {
      const decompressed = gunzipSync(readFileSync(path.join(modelsDir, model)));
      expect(decompressed.subarray(0, 4).toString("ascii")).toBe("glTF");
    }
  });

  it("supports #hatch_target=tv mode and hides camera presets in TV mode", () => {
    expect(html).toContain("hatch_target");
    expect(html).toContain("location.hash");
    expect(html).toContain('data-hatch-target="tv"');
  });

  it("contains UI camera presets (Overview, Dev Hall, CTO, Break Room) and detail card overlay", () => {
    expect(html).toContain("Overview");
    expect(html).toContain("Dev Hall");
    expect(html).toContain("Break Room");
    expect(html).toContain("CTO");
    expect(html).toContain("Detail card");
    expect(html).toContain('id="bubble"');
  });
});
