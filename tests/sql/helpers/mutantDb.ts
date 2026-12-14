import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { scratchPgTarget } from "../localPg";
import { closeSide, connectTo, Invariant, type Scenario } from "./trialScenarios";

/**
 * DT-20261213-trial-points PR-B1 SQL mutant harness (PLAN v2.1 §5). One template database with every migration
 * (plus the docs missions tables); per mutant a `mut_<n>` copy, the mutated migration applied and COMMITTED, two
 * sessions checked to be on that copy, then the scenario. A mutant counts only when the scenario fails with its exact
 * invariant field; any other failure is a harness failure.
 */
const ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const STUBS = path.join(ROOT, "tests/sql/supabase-stubs.sql");
const MISSIONS = path.join(ROOT, "docs/proposals/agent-worker/01_agent_tables.sql");

function psql(database: string, args: string[]): string {
  const t = scratchPgTarget();
  if (!t) throw new Error("no scratch PostgreSQL target (DIGR_TEST_PG)");
  return execFileSync("psql", ["-h", t.host, "-p", t.port, "-U", "postgres", "-X", "-q", "-At", "-d", database, ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Replace exactly one occurrence; zero or several matches is a harness error, never a silent no-op. */
export function mutateOnce(source: string, from: string, to: string): string {
  const n = source.split(from).length - 1;
  if (n !== 1) throw new Error(`mutateOnce: expected exactly 1 match, found ${n}: ${JSON.stringify(from.slice(0, 80))}`);
  return source.replace(from, () => to);
}

/** Template: stubs, every migration in order (Supabase-only ones may fail, as in localPg), the missions tables, grants. */
export function buildTemplate(name: string): void {
  psql("postgres", ["-c", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`]);
  psql("postgres", ["-c", `CREATE DATABASE ${name}`]);
  psql(name, ["-v", "ON_ERROR_STOP=1", "-f", STUBS]);
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    try { psql(name, ["-v", "ON_ERROR_STOP=1", "-f", path.join(MIGRATIONS, file)]); } catch { /* Supabase-only objects */ }
  }
  psql(name, ["-v", "ON_ERROR_STOP=1", "-f", MISSIONS]);
  psql(name, ["-c", "GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role"]);
  const fns = psql(name, ["-c", "SELECT count(*) FROM pg_proc WHERE proname IN ('trial_admit_atomic','trial_call_reserve_atomic','trial_publish_plan_atomic')"]);
  if (fns !== "3") throw new Error(`template ${name}: trial functions missing (${fns})`);
}

export function dropDatabase(name: string): void {
  psql("postgres", ["-c", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`]);
}

export interface Mutant {
  id: string;
  file: string;               // repo-relative migration file to mutate and re-apply
  from: string;
  to: string;
  scenario: Scenario;
  field: string;              // the invariant the scenario must break
  /** PLAN-W-v2 P1-2: repo-relative migrations applied UNMUTATED right after the mutated file, in the same committed
   * transaction, to put back the live definitions the older file overwrote. */
  reapply?: string[];
  /** PLAN-W-v2 P1-2: a regprocedure whose md5(prosrc) must differ after the mutated file (+ reapply); equal = harness error. */
  mutatedFn?: string;
}

export type Outcome = { outcome: "green" } | { outcome: "red"; field: string; message: string } | { outcome: "error"; message: string };

export interface RunOptions {
  template: string;
  /** Test hook for the harness self-test: connect session B to another database. */
  sessionBDatabase?: string;
}

/** Copy the template, apply the mutated file (one committed transaction), run the scenario on two checked sessions. */
export async function runMutant(m: Mutant, opts: RunOptions): Promise<Outcome> {
  const db = `mut_${m.id.toLowerCase().replace(/[^a-z0-9]/g, "_")}_${process.pid}`;
  dropDatabase(db);
  psql("postgres", ["-c", `CREATE DATABASE ${db} TEMPLATE ${opts.template}`]);
  const dir = mkdtempSync(path.join(tmpdir(), "trial-mut-"));
  const extra: { end: () => Promise<void> }[] = [];
  try {
    const mutated = mutateOnce(readFileSync(path.join(ROOT, m.file), "utf8"), m.from, m.to);
    const file = path.join(dir, "mutated.sql");
    writeFileSync(file, mutated);
    const reapply = (m.reapply ?? []).map((f) => {
      const full = path.join(ROOT, f);
      if (!existsSync(full)) throw new Error(`harness: reapply file missing: ${f}`);
      return full;
    });
    const fnMd5 = () => psql(db, ["-c", `SELECT md5(prosrc) FROM pg_proc WHERE oid = '${m.mutatedFn}'::regprocedure`]);
    const before = m.mutatedFn ? fnMd5() : "";
    psql(db, ["-v", "ON_ERROR_STOP=1", "-1", "-f", file, ...reapply.flatMap((f) => ["-f", f])]);
    if (m.mutatedFn && fnMd5() === before) throw new Error(`harness: mutant did not change ${m.mutatedFn}`);
    const a = await connectTo(db);
    const b = await connectTo(opts.sessionBDatabase ?? db);
    extra.push(a, b);
    const [da, db2] = [(await a.query("SELECT current_database() d")).rows[0].d, (await b.query("SELECT current_database() d")).rows[0].d];
    if (da !== db || db2 !== db) throw new Error(`harness: sessions not on ${db} (A=${da}, B=${db2})`);
    const [pa, pb] = [(await a.query("SELECT pg_backend_pid() p")).rows[0].p, (await b.query("SELECT pg_backend_pid() p")).rows[0].p];
    if (pa === pb) throw new Error("harness: the two sessions share a backend");
    const open = async () => { const c = await connectTo(db); extra.push(c); return c; };
    try {
      await m.scenario({ database: db, a, b, open });
      return { outcome: "green" };
    } catch (e) {
      if (e instanceof Invariant) return { outcome: "red", field: e.field, message: e.message };
      return { outcome: "error", message: e instanceof Error ? e.message : String(e) };
    }
  } finally {
    await Promise.all(extra.map((c) => c.end().catch(() => undefined)));
    await closeSide();
    rmSync(dir, { recursive: true, force: true });
    dropDatabase(db);
  }
}

/** Killed = red with exactly the expected field. Anything else throws (the harness fails, it never passes quietly). */
export async function expectKilled(m: Mutant, opts: RunOptions): Promise<Outcome & { outcome: "red" }> {
  const r = await runMutant(m, opts);
  if (r.outcome !== "red") throw new Error(`mutant ${m.id} not killed: ${JSON.stringify(r)}`);
  if (r.field !== m.field) throw new Error(`mutant ${m.id} red on the wrong invariant: ${r.field} (expected ${m.field}): ${r.message}`);
  return r;
}
