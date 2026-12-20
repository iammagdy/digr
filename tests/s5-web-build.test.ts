import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const REPO_ROOT = path.resolve(__dirname, "..");
const SERVER_TS_PATH = path.join(REPO_ROOT, "src/lib/supabase/server.ts");
const CHECKER_PATH = path.join(REPO_ROOT, "scripts/check-client-bundle-secrets.ts");
const TSX_LOADER_URL = pathToFileURL(path.join(REPO_ROOT, "node_modules/tsx/dist/loader.mjs")).href;

describe("Item 3: server-only module boundary", () => {
  it("has a runtime side-effect import of server-only in the TypeScript AST of src/lib/supabase/server.ts", () => {
    const sourceText = readFileSync(SERVER_TS_PATH, "utf8");
    const sf = ts.createSourceFile(SERVER_TS_PATH, sourceText, ts.ScriptTarget.Latest, true);
    const hasSideEffectImport = sf.statements.some(
      (stmt) =>
        ts.isImportDeclaration(stmt) &&
        stmt.importClause === undefined &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        stmt.moduleSpecifier.text === "server-only"
    );
    expect(hasSideEffectImport).toBe(true);
  });

  it("imports src/lib/supabase/server.ts cleanly in Vitest without constructing clients", async () => {
    const mod = await import("../src/lib/supabase/server");
    expect(typeof mod.createAdminClient).toBe("function");
    expect(typeof mod.createServerSideClient).toBe("function");
  });
});

describe("Item 3: client bundle secret scanner", () => {
  const cases: Array<{
    name: string;
    setup: (dir: string) => void;
    expectedStatus: number;
    forbiddenInOutput?: string;
  }> = [
    {
      name: "absent .next/static exits 1",
      setup: () => {},
      expectedStatus: 1,
    },
    {
      name: "non-directory .next/static exits 1",
      setup: (dir) => {
        mkdirSync(path.join(dir, ".next"), { recursive: true });
        writeFileSync(path.join(dir, ".next/static"), "not-a-dir", "utf8");
      },
      expectedStatus: 1,
    },
    {
      name: "empty .next/static exits 1",
      setup: (dir) => {
        mkdirSync(path.join(dir, ".next/static"), { recursive: true });
      },
      expectedStatus: 1,
    },
    {
      name: "harmless nested JS file exits 0",
      setup: (dir) => {
        mkdirSync(path.join(dir, ".next/static/chunks"), { recursive: true });
        writeFileSync(path.join(dir, ".next/static/chunks/app.js"), "console.log('ok');", "utf8");
      },
      expectedStatus: 0,
    },
    {
      name: "literal process.env.CRON_SECRET in nested JSON exits 1 without echoing match",
      setup: (dir) => {
        mkdirSync(path.join(dir, ".next/static/chunks"), { recursive: true });
        writeFileSync(
          path.join(dir, ".next/static/chunks/data.json"),
          JSON.stringify({ x: "process.env.CRON_SECRET" }),
          "utf8"
        );
      },
      expectedStatus: 1,
      forbiddenInOutput: "process.env.CRON_SECRET",
    },
  ];

  it.each(cases)("$name", ({ setup, expectedStatus, forbiddenInOutput }) => {
    const dir = mkdtempSync(path.join(tmpdir(), "s5-bundle-check-"));
    try {
      setup(dir);
      const res = spawnSync(process.execPath, ["--import", TSX_LOADER_URL, CHECKER_PATH], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
        encoding: "utf8",
      });
      expect(res.status).toBe(expectedStatus);
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      if (forbiddenInOutput) {
        expect(combined).not.toContain(forbiddenInOutput);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
