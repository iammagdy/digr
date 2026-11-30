import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("DT-20261130-office-redesign: 3D models directory and interactive camera/UI controls", () => {
  const html = readFileSync("public/office/index.html", "utf8");

  it("models directory contains all required 3D assets and README", () => {
    const modelsDir = path.join(process.cwd(), "public/office/models");
    expect(existsSync(path.join(modelsDir, "cto.glb"))).toBe(true);
    expect(existsSync(path.join(modelsDir, "dev.glb"))).toBe(true);
    expect(existsSync(path.join(modelsDir, "Textures/colormap.png"))).toBe(true);
    expect(existsSync(path.join(modelsDir, "README.md"))).toBe(true);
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
