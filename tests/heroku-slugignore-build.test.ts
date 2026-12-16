import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * HEROKU REMOVES .slugignore PATHS BEFORE THE BUILD (12 Nov 2026). The builds of dd6c9ec and a577d16 failed with
 * `Error: Cannot find module '/tmp/build_…/scripts/write-build-info.mjs'`: the root .slugignore lists `scripts/`, Heroku deletes those paths
 * right after checkout and BEFORE `heroku-postbuild` runs, so `node scripts/write-build-info.mjs` exited 1 and the push was rejected
 * (the worker stayed on 092a010). The script now lives directly in agent/ (agent/write-build-info.mjs).
 *
 * These tests simulate that pruning: every file the build runs, and every file the worker loads at runtime (the Procfile entry, its whole
 * static import graph, the system prompt), must survive .slugignore.
 *
 * The matcher is deliberately the STRICTER reading. Heroku documents .slugignore as "roughly the same as .gitignore", and under gitignore
 * rules a pattern with no leading or middle slash (`scripts/`) matches a directory of that name at ANY depth: `agent/scripts/` included.
 * A leading slash (`/scripts/`) anchors it to the root. A path that survives this matcher survives either reading.
 */
const ROOT = path.join(__dirname, "..");
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join("/");

type Rule = { name: string; anchored: boolean; source: string };
/** The .slugignore rules. Any syntax this simple matcher does not understand fails the test (so it never silently passes). */
function slugignoreRules(): Rule[] {
  return readFileSync(path.join(ROOT, ".slugignore"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      if (/[*?[\]!]/.test(l)) throw new Error(`.slugignore rule "${l}" uses glob syntax: extend heroku-slugignore-build.test.ts before adding it`);
      const name = l.replace(/^\/+/, "").replace(/\/+$/, "");
      // a slash left in the middle anchors the rule to the root, as a leading slash does (gitignore)
      return { name, anchored: l.startsWith("/") || name.includes("/"), source: l };
    });
}
export function removedBySlugignore(file: string, rules: Rule[] = slugignoreRules()): string | null {
  const f = file.replace(/^\.\//, "");
  const segments = f.split("/");
  const hit = rules.find((r) => {
    if (r.anchored) return f === r.name || f.startsWith(`${r.name}/`);
    return segments.includes(r.name); // unanchored: the name at any depth
  });
  return hit ? hit.source : null;
}

/** Relative paths the heroku-postbuild script runs or points at (`node X`, `tsc -p X`, `--prefix X`). */
function postbuildPaths(cmd: string): string[] {
  const out: string[] = [];
  for (const m of cmd.matchAll(/\bnode\s+([^\s&|;]+)/g)) out.push(m[1]);
  for (const m of cmd.matchAll(/\btsc\s+-p\s+([^\s&|;]+)/g)) out.push(m[1]);
  for (const m of cmd.matchAll(/--prefix\s+([^\s&|;]+)/g)) out.push(`${m[1]}/package.json`);
  return out;
}

const IMPORT = /(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
function resolveTs(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null; // a package or node: builtin
  const stem = base.replace(/\.(js|mjs|cjs)$/, "");
  for (const c of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) if (existsSync(c) && statSync(c).isFile()) return c;
  throw new Error(`${rel(fromFile)} imports "${spec}", which does not resolve`);
}
/** Every source file the worker loads, from the Procfile entry (static and literal dynamic imports, type-only imports included: tsc -p agent checks them during the build). */
function workerImportGraph(entry: string): string[] {
  const seen = new Set<string>();
  const stack = [path.join(ROOT, entry)];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(IMPORT)) {
      const r = resolveTs(f, m[1] ?? m[2]);
      if (r && !seen.has(r)) stack.push(r);
    }
  }
  return [...seen].map(rel).sort();
}

describe(".slugignore never removes what the Heroku build or worker needs", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const procfile = readFileSync(path.join(ROOT, "Procfile"), "utf8");
  const workerLine = procfile.split("\n").find((l) => l.startsWith("worker:")) ?? "";
  const entry = (workerLine.match(/(\S+\.ts)\s*$/) ?? [])[1];

  it("the simulated pruning reproduces the 12 Nov failure (the old path is removed, the new one kept)", () => {
    // the 12 Nov rule set, injected (the real .slugignore no longer lists /scripts/: the website build needs it, see DT-20261216-heroku-web-trial)
    const nov12: Rule[] = [{ name: "scripts", anchored: true, source: "/scripts/" }, { name: "tests", anchored: true, source: "/tests/" }];
    expect(removedBySlugignore("scripts/write-build-info.mjs", nov12)).toBe("/scripts/");
    expect(removedBySlugignore("agent/write-build-info.mjs", nov12)).toBeNull();
    expect(removedBySlugignore("agent/write-build-info.mjs")).toBeNull();
    // the matcher's stricter reading: an UNANCHORED rule reaches nested directories of the same name
    const unanchored: Rule[] = [{ name: "scripts", anchored: false, source: "scripts/" }, { name: "supabase", anchored: false, source: "supabase/" }];
    expect(removedBySlugignore("agent/scripts/write-build-info.mjs", unanchored)).toBe("scripts/");
    expect(removedBySlugignore("src/lib/supabase/server.ts", unanchored)).toBe("supabase/");
    expect(removedBySlugignore("src/lib/supabase/server.ts")).toBeNull();
    expect(postbuildPaths("npm ci --prefix agent && tsc -p agent/tsconfig.json && node scripts/write-build-info.mjs")).toContain("scripts/write-build-info.mjs");
  });

  it("every .slugignore rule is anchored to the root (no rule can reach a nested directory such as src/lib/supabase/)", () => {
    const rules = slugignoreRules();
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.filter((r) => !r.anchored).map((r) => r.source)).toEqual([]);
  });

  it("every path heroku-postbuild runs exists in the repository and survives .slugignore", () => {
    const paths = postbuildPaths(pkg.scripts["heroku-postbuild"]);
    // the worker branch (agent/...) and, since DT-20261216-heroku-web-trial, the website branch (HEROKU_APP_KIND=web: heroku/build-web.mjs)
    expect(paths).toEqual(["heroku/build-web.mjs", "agent/write-build-info.mjs", "agent/tsconfig.json", "agent/package.json"]);
    for (const p of paths) {
      expect(existsSync(path.join(ROOT, p)), `${p} exists`).toBe(true);
      expect(removedBySlugignore(p), `${p} is removed by .slugignore before the build`).toBeNull();
    }
  });

  it("the worker's Procfile entry, its whole import graph and its system prompt survive .slugignore", () => {
    expect(entry).toBe("agent/src/main.ts");
    const graph = workerImportGraph(entry!);
    expect(graph.length).toBeGreaterThan(50);
    expect(graph).toContain("agent/src/buildVersion.ts");
    const removed = graph.filter((f) => removedBySlugignore(f));
    expect(removed).toEqual([]);
    expect(removedBySlugignore("agent/prompts/system.md")).toBeNull();
    expect(existsSync(path.join(ROOT, "agent/prompts/system.md"))).toBe(true);
  });

  it("DT-20261216-heroku-web-trial: everything the WEBSITE build reads survives .slugignore (public/, scripts/ for the secrets check, supabase/ for the email templates, tests/ for the type check, heroku/, src/)", () => {
    const web = readFileSync(path.join(ROOT, "heroku/build-web.mjs"), "utf8");
    // what the build reads, named one by one (each was found by a failing pruned build or by reading the code)
    for (const p of [
      "public/", "scripts/check-client-bundle-secrets.ts", "supabase/functions/send-email/templates.ts", "tests/helpers/memoryDb.ts", "evals/customer-journey/runner.ts",
      "heroku/build-web.mjs", "heroku/web.mjs", "heroku/requestHeaders.mjs", "next.config.mjs", "tsconfig.json", "src/app/api/admin/email-check/route.ts", "package-lock.json",
    ]) {
      expect(existsSync(path.join(ROOT, p)) || existsSync(path.join(ROOT, p.replace(/\.ts$/, ".tsx"))), `${p} exists`).toBe(true);
      expect(removedBySlugignore(p), `${p} is removed by .slugignore before the build`).toBeNull();
    }
    expect(web).toContain('["run", "build"]'); // the website build is `npm run build` ...
    expect(pkg.scripts.build).toContain("scripts/check-client-bundle-secrets.ts"); // ... which runs the secrets check from scripts/
    // the pruned paths are exactly these (anything added here must be proved unneeded by a pruned build)
    expect(slugignoreRules().map((r) => r.source)).toEqual(["/docs/"]);
  });

  it("the build-info script is on no path a .slugignore rule names", () => {
    expect(existsSync(path.join(ROOT, "scripts/write-build-info.mjs"))).toBe(false);
    expect(existsSync(path.join(ROOT, "agent/write-build-info.mjs"))).toBe(true);
  });
});
