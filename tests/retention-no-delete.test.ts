import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETENTION_RPCS } from "../src/lib/retention/constants";

/**
 * DT-retention-90-job (CTO D-0257 scope lock, D-0461): NO code path of this PR can remove a Storage object or change a row outside the counts-only audit.
 * RN1 reads the PR's files; RN3 runs the real route with an admin client whose every property except `rpc` is recorded by an EXTERNAL spy (the route catches
 * throws, so a throw alone would prove nothing). RN2 (catalog) and RN4 (whole-database snapshot) are in tests/sql/retention-90.local-pg.test.ts.
 */
const ROOT = process.cwd();
const TS_FILES = [
  ...readdirSync(path.join(ROOT, "src/lib/retention")).filter((f) => f.endsWith(".ts")).map((f) => `src/lib/retention/${f}`),
  ...readdirSync(path.join(ROOT, "src/app/api/cron/retention")).filter((f) => f.endsWith(".ts")).map((f) => `src/app/api/cron/retention/${f}`),
];
const SQL_FILES = ["supabase/migrations/20261205010000_retention_90_dry_run.sql", "docs/proposals/retention-90/02_retention_cron.sql"];
const NON_RPC_LITERALS = ["retention_rpc_forbidden", "retention_failed", "retention_guard_cutoff", "retention_guard_limit", "retention_guard_counts"];

describe("RN1 static: the PR's code holds no file, table or purge door", () => {
  it("the scanned TypeScript set is the runner, its door, its handler and the route (a new file there is scanned too)", () => {
    expect(TS_FILES.sort()).toEqual(expect.arrayContaining(["src/app/api/cron/retention/route.ts", "src/lib/retention/constants.ts", "src/lib/retention/db.ts", "src/lib/retention/handler.ts", "src/lib/retention/run.ts"]));
  });
  for (const file of TS_FILES) {
    it(`${file}: no storage, table, remove/delete/update/insert/upsert door, no purge, every retention_ literal is an allowed function or a fixed code`, () => {
      const src = readFileSync(path.join(ROOT, file), "utf8");
      for (const bad of [/\.storage\b/, /\.remove\(/, /\.delete\(/, /\.update\(/, /\.upsert\(/, /\.insert\(/, /\.from\(\s*["'`]/, /\.auth\b/, /retention_purge|purged_at\s*[:=]/, /\bfetch\(/]) {
        expect(src, `${file} ${bad}`).not.toMatch(bad);
      }
      const literals = [...src.matchAll(/["'`](retention_[a-z_]+)["'`]/g)].map((m) => m[1]);
      for (const l of literals) expect([...RETENTION_RPCS, ...NON_RPC_LITERALS], `${file}: ${l}`).toContain(l);
    });
  }
  for (const file of SQL_FILES) {
    it(`${file}: no DELETE/TRUNCATE/MERGE, no write outside public.retention_runs, no Storage write, no purged_at`, () => {
      const s = readFileSync(path.join(ROOT, file), "utf8").replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
      expect(s).not.toMatch(/\b(DELETE|TRUNCATE|MERGE)\b/i);
      expect(s).not.toMatch(/purged_at/i);
      expect(s).not.toMatch(/\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+storage\./i);
      const targets = [...s.matchAll(/\b(?:INSERT\s+INTO|UPDATE)\s+([a-z_."]+)/gi)].map((m) => m[1].toLowerCase());
      expect(targets.every((t) => t === "public.retention_runs"), targets.join(",")).toBe(true);
    });
  }
});

// RN3: the real route with a recording admin client
const forbidden: string[] = [];
const rpcNames: string[] = [];
let answer: (name: string) => Promise<{ data: unknown; error: unknown }> = async () => ({ data: null, error: null });
vi.mock("../src/lib/supabase/server", () => ({
  createAdminClient: () => new Proxy({}, {
    get(_t, prop) {
      if (prop === "rpc") {
        return (name: string) => { rpcNames.push(name); return { abortSignal: () => answer(name) }; };
      }
      forbidden.push(String(prop));
      throw new Error(`forbidden:${String(prop)}`);
    },
  }),
}));

describe("RN3 dynamic: the real route under every mode, query and answer touches nothing but the four functions", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("a real call was attempted"); }));
    vi.stubEnv("CRON_SECRET", "cron-secret-fixture");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    for (const k of ["info", "error", "warn", "log"] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
    forbidden.length = 0; rpcNames.length = 0;
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  const answers: Record<string, (name: string) => Promise<{ data: unknown; error: unknown }>> = {
    success: async (n) => ({ data: n === "retention_run_start" ? 1 : n === "retention_run_finish" ? null : [{ next_created: null, next_id: null, scanned: 2, eligible: 1, objects: 4, blocked: { too_recent: 1 } }], error: null }),
    errors: async () => ({ data: null, error: { code: "XX000", message: "agent-missions/msn_ret00001/x", hint: null } }),
    missing: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function", hint: null } }),
    throws: async () => { throw new Error("network"); },
  };
  for (const mode of [undefined, "live", "LIVE", "dry_run", "yes"]) {
    for (const query of ["", "?mode=live&purge=1&remove=1"]) {
      for (const [kind, fn] of Object.entries(answers)) {
        it(`RETENTION_MODE=${mode ?? "(unset)"} query="${query}" answers=${kind}`, async () => {
          if (mode !== undefined) vi.stubEnv("RETENTION_MODE", mode);
          answer = fn;
          const { GET } = await import("../src/app/api/cron/retention/route");
          const res = await GET(new NextRequest(`https://app.example/api/cron/retention${query}`, { headers: { authorization: "Bearer cron-secret-fixture" } }));
          expect([200, 500]).toContain(res.status);
          expect(forbidden).toEqual([]);
          expect(rpcNames.length).toBeGreaterThan(0);
          for (const n of rpcNames) expect(RETENTION_RPCS as readonly string[]).toContain(n);
        });
      }
    }
  }
});
