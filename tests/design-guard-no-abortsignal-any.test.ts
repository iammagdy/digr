import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("Design guard: no AbortSignal.any in src/ (old Safari compatibility)", () => {
  it("forbids AbortSignal.any anywhere in src/**/*.{ts,tsx}", () => {
    const root = path.resolve(__dirname, "../src");
    const files = collectSourceFiles(root);
    expect(files.length).toBeGreaterThan(0);

    const hits: string[] = [];
    const forbidden = /AbortSignal\s*\.\s*any\b/;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      if (forbidden.test(content)) {
        hits.push(path.relative(path.resolve(__dirname, ".."), file));
      }
    }
    expect(hits).toEqual([]);
  });
});
