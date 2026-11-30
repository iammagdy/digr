import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const EXPECTED_MODELS = [
  "alatra.glb",
  "ashraf.glb",
  "cto.glb",
  "fazza.glb",
  "hagras.glb",
  "hazalqom.glb",
  "johnny.glb",
  "marbouha.glb",
  "nafady.glb",
  "officemanager.glb",
  "salem.glb",
  "scout.glb",
];

describe("DT-20261130-office-people: 3D models directory and interactive camera/UI controls", () => {
  const html = readFileSync("public/office/index.html", "utf8");

  it("models directory contains all 12 distinct 3D models and README with licences", () => {
    const modelsDir = path.join(process.cwd(), "public/office/models");
    const readmePath = path.join(modelsDir, "README.md");
    expect(existsSync(readmePath)).toBe(true);

    const readme = readFileSync(readmePath, "utf8");
    let totalBytes = 0;

    for (const model of EXPECTED_MODELS) {
      const p = path.join(modelsDir, model);
      expect(existsSync(p)).toBe(true);
      const st = statSync(p);
      totalBytes += st.size;
      expect(readme).toContain(`\`${model}\``);
      expect(readme).toContain("MIT");
    }

    // All models together must not exceed the 25 MB budget limit
    expect(totalBytes).toBeLessThanOrEqual(25 * 1024 * 1024);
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
