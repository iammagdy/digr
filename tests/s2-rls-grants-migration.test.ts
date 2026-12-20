import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * DT-20261220-S2: text guards on the RLS + grants migration and its owner files. These run everywhere (no database).
 * The behaviour itself is proven on a real PostgreSQL in tests/sql/dt-20261220-s2-rls-grants.replica.test.ts.
 */
const ROOT = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const MIGRATION = "supabase/migrations/20261220130000_s2_rls_grants_hardening.sql";
const DOCS = "docs/proposals/s2-rls-grants";
const apply = read(MIGRATION);
const rollback = read(`${DOCS}/01_s2_rls_grants_hardening.rollback.sql`);
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, "");
const code = stripComments(apply);

describe("DT-20261220-S2 migration text", () => {
  it("narrows the five sensitive tables and keeps only the user-client column grants", () => {
    for (const t of ["credit_ledger", "settings_private", "conversations", "messages", "profiles"]) {
      expect(code, t).toContain(`REVOKE ALL ON TABLE public.${t} FROM PUBLIC, anon, authenticated;`);
    }
    expect(code).toContain("GRANT UPDATE (title) ON TABLE public.conversations TO authenticated;");
    expect(code).toContain("GRANT UPDATE (avatar_path) ON TABLE public.profiles TO authenticated;");
  });

  it("never forces or disables RLS and never grants anything to anon", () => {
    expect(code).not.toMatch(/FORCE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(code).not.toMatch(/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(code).not.toMatch(/\bGRANT\s[^;']*\bTO\s[^;']*\banon\b/i);
  });

  it("enables RLS on all 19 original tables, each guarded by relrowsecurity (no lock on a table already on)", () => {
    const names = [...read("supabase/migrations/20261012122004_tables_and_indexes.sql").matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1]);
    expect(names).toHaveLength(19);
    const block = code.match(/FOREACH t IN ARRAY ARRAY\[([^\]]+)\][\s\S]*?END LOOP;/);
    expect(block, "guarded ENABLE block").not.toBeNull();
    const listed = block![1].split(",").map((s) => s.trim().replace(/'/g, ""));
    expect(listed.sort()).toEqual([...names].sort());
    expect(block![0]).toMatch(/IF NOT \(SELECT c\.relrowsecurity[\s\S]*ENABLE ROW LEVEL SECURITY/);
    expect(code).not.toMatch(/ALTER TABLE public\.\w+ ENABLE ROW LEVEL SECURITY/);
  });

  it("sets a 5s lock_timeout inside the transaction of both apply and rollback", () => {
    for (const [name, sql] of [["apply", apply], ["rollback", rollback]] as const) {
      expect(stripComments(sql), name).toMatch(/BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
    }
  });

  it("the owner copy in docs is byte-identical to the migration", () => {
    expect(read(`${DOCS}/01_s2_rls_grants_hardening.sql`)).toBe(apply);
  });

  it("rollback never disables RLS and stops first when the snapshot is missing", () => {
    const rb = stripComments(rollback);
    expect(rb).not.toMatch(/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    const guard = rb.indexOf("snapshot s2_rollback.grants_before missing");
    expect(guard).toBeGreaterThan(0);
    expect(rb.slice(0, guard)).not.toMatch(/\b(GRANT|REVOKE)\s/);
  });

  it("each verify file is one read-only SELECT (one result set, no transaction wrapper)", () => {
    for (const f of ["00_verify_before_apply.sql", "02_verify_after_apply.sql"]) {
      const sql = stripComments(read(`${DOCS}/${f}`)).trim();
      expect(sql, f).not.toMatch(/\b(BEGIN|ROLLBACK|COMMIT)\s*;/i);
      expect(sql.split(";").filter((s) => s.trim()).length, f).toBe(1);
      expect(sql, f).toMatch(/^(WITH|SELECT)\b/i);
      expect(sql, f).not.toMatch(/\bAS\s*(NOT\s+)?(MATERIALIZED\s*)?\(\s*(INSERT|UPDATE|DELETE|MERGE)\b/i); // no data-modifying CTE
    }
  });
});
