import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("DT-20261130-office-redesign: 3D models directory and interactive camera/UI controls", () => {
  const html = readFileSync("public/office/index.html", "utf8");

  it("models directory contains all required 3D assets and README", () => {
    const modelsDir = path.join(process.cwd(), "public/office/models");
    const expectedModels = [
      "cto.glb",
      "johnny.glb",
      "nafady.glb",
      "hagras.glb",
      "salem.glb",
      "alatra.glb",
      "fazza.glb",
      "ashraf.glb",
      "marbouha.glb",
      "hazalqom.glb",
      "officemanager.glb",
      "scout.glb",
    ];

    for (const m of expectedModels) {
      expect(existsSync(path.join(modelsDir, m))).toBe(true);
    }
    expect(existsSync(path.join(modelsDir, "README.md"))).toBe(true);

    const totalBytes = expectedModels.reduce((acc, m) => {
      return acc + statSync(path.join(modelsDir, m)).size;
    }, 0);
    expect(totalBytes).toBeLessThan(25 * 1024 * 1024);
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
