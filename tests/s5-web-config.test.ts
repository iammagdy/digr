import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..");

const EXPECTED_ENV_NAMES = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_SUPPORT_EMAIL",
  "CRON_SECRET",
  "APP_URL",
  "WEB_ALLOWED_HOSTS",
  "DIGER_SPEND_GATE",
  "LLM_DAILY_SPEND_CAP_USD",
] as const;

function gitHashStdin(content: string): string {
  return execFileSync("git", ["hash-object", "--stdin"], {
    cwd: REPO_ROOT,
    input: content,
    encoding: "utf8",
  }).trim();
}

function stripYamlComments(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let inSingle = false;
      let inDouble = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle) inDouble = !inDouble;
        else if (ch === "#" && !inSingle && !inDouble) return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}

function parseDependabotUpdates(raw: string): {
  version: number | null;
  updates: Array<{ ecosystem: string; directory: string; interval: string; limit: number | null }>;
} {
  const clean = stripYamlComments(raw);
  const versionMatch = clean.match(/^\s*version:\s*(\d+)\s*$/m);
  const version = versionMatch ? Number(versionMatch[1]) : null;
  const updates: Array<{ ecosystem: string; directory: string; interval: string; limit: number | null }> = [];
  const blocks = clean.split(/^\s*-\s+package-ecosystem:\s*/m).slice(1);
  for (const block of blocks) {
    const firstLine = block.split("\n")[0]?.trim().replace(/^["']|["']$/g, "") ?? "";
    const dirMatch = block.match(/^\s*directory:\s*["']?([^"'\s]+)["']?/m);
    const intervalMatch = block.match(/^\s*interval:\s*["']?([^"'\s]+)["']?/m);
    const limitMatch = block.match(/^\s*open-pull-requests-limit:\s*(\d+)\s*$/m);
    updates.push({
      ecosystem: firstLine,
      directory: dirMatch?.[1] ?? "",
      interval: intervalMatch?.[1] ?? "",
      limit: limitMatch ? Number(limitMatch[1]) : null,
    });
  }
  return { version, updates };
}

describe("Item 5: .env.example names-only contract", () => {
  const expectedContent = EXPECTED_ENV_NAMES.map((n) => `${n}=\n`).join("");
  const expectedHash = gitHashStdin(expectedContent);

  it("working-tree .env.example matches the exact 11-name empty-assignment SHA-1", () => {
    const actualHash = execFileSync("git", ["hash-object", ".env.example"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
    expect(actualHash).toBe(expectedHash);
  });

  it("rejects extra obsolete names, nonempty placeholders, duplicates, omitted private names, or public prefix", () => {
    const extraObsolete = expectedContent + "APPWRITE_API_KEY=\n";
    const nonemptyPlaceholder = expectedContent.replace("CRON_SECRET=\n", "CRON_SECRET=changeme\n");
    const duplicate = expectedContent + "CRON_SECRET=\n";
    const omittedPrivate = expectedContent.replace("SUPABASE_SERVICE_ROLE_KEY=\n", "");
    const publicPrefix = expectedContent.replace("CRON_SECRET=\n", "NEXT_PUBLIC_CRON_SECRET=\n");

    for (const bad of [extraObsolete, nonemptyPlaceholder, duplicate, omittedPrivate, publicPrefix]) {
      expect(gitHashStdin(bad)).not.toBe(expectedHash);
    }
  });
});

describe("Item 6: non-blocking dependency audit and Dependabot config", () => {
  it(".github/workflows/deps-audit.yml exists and satisfies non-blocking audit requirements", () => {
    const auditPath = path.join(REPO_ROOT, ".github/workflows/deps-audit.yml");
    expect(existsSync(auditPath)).toBe(true);

    const raw = readFileSync(auditPath, "utf8");
    const clean = stripYamlComments(raw);

    expect(clean).toMatch(/^\s*pull_request\s*:/m);
    expect(clean).toMatch(/^\s*schedule\s*:/m);
    expect(clean).toMatch(/^\s*-\s*cron\s*:/m);
    expect(clean).toMatch(/permissions\s*:\s*\n\s*contents\s*:\s*read/m);
    expect(clean).toMatch(/^\s*timeout-minutes\s*:\s*10\s*$/m);
    expect(clean).toMatch(/^\s*fail-fast\s*:\s*false\s*$/m);
    expect(clean).toMatch(/directory\s*:\s*\[\s*["']\.["']\s*,\s*["']agent["']\s*\]/);
    expect(clean).toMatch(/working-directory\s*:\s*\$\{\{\s*matrix\.directory\s*\}\}/);
    expect(clean).toContain("npm audit --package-lock-only --ignore-scripts --include=dev --json");
    expect(clean).toContain("GITHUB_STEP_SUMMARY");
    for (const key of ["info", "low", "moderate", "high", "critical", "total"]) {
      expect(clean).toContain(key);
    }
    expect(clean).not.toContain("npm audit fix");
    expect(clean).not.toContain("continue-on-error");
    expect(clean).toContain("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
    expect(clean).toMatch(/persist-credentials\s*:\s*false/);
    expect(clean).toContain("actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1");
    expect(clean).toMatch(/node-version\s*:\s*22\b/);
  });

  it(".github/workflows/tests.yml remains untouched (no audit job, no continue-on-error)", () => {
    const testsPath = path.join(REPO_ROOT, ".github/workflows/tests.yml");
    const clean = stripYamlComments(readFileSync(testsPath, "utf8"));
    expect(clean).not.toMatch(/^\s*audit\s*:/m);
    expect(clean).not.toContain("continue-on-error");
    expect(clean).toContain("vitest:");
    expect(clean).toContain("typecheck:");
  });

  it(".github/dependabot.yml exists with version 2, exact 3 triples, and open-pull-requests-limit: 2 on each", () => {
    const dependabotPath = path.join(REPO_ROOT, ".github/dependabot.yml");
    expect(existsSync(dependabotPath)).toBe(true);

    const parsed = parseDependabotUpdates(readFileSync(dependabotPath, "utf8"));
    expect(parsed.version).toBe(2);
    expect(parsed.updates).toHaveLength(3);

    const actualTriples = parsed.updates
      .map((u) => `${u.ecosystem}|${u.directory}|${u.interval}`)
      .sort();
    expect(actualTriples).toEqual([
      "github-actions|/|monthly",
      "npm|/agent|weekly",
      "npm|/|weekly",
    ]);

    for (const entry of parsed.updates) {
      expect(entry.limit).toBe(2);
    }
  });
});
