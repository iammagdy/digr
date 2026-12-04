import {
  RETENTION_BLOCKER_CODES, RETENTION_CALL_TIMEOUT_MS, RETENTION_DAYS, RETENTION_DEFAULT_PAGE, RETENTION_ERROR_CODES, RETENTION_FINISH_RESERVE_MS,
  RETENTION_MAX_PAGE, RETENTION_TIME_BUDGET_MS,
} from "./constants";
import type { RetentionDb, RetentionRpc } from "./db";

/**
 * DT-retention-90-job (D-0460, D-0461): the DRY-RUN retention runner. It COUNTS, page by page, what a later and separately approved live job
 * could delete, and writes the counts to the audit. It has no way to remove a file or change a row: it only holds a `RetentionDb`
 * (four allowlisted read/audit functions). Errors become allowlisted codes; no error text, id, path or cursor is ever logged, stored or returned.
 */
export type RetentionErrorCode = (typeof RETENTION_ERROR_CODES)[number];
export type RetentionBlockerCode = (typeof RETENTION_BLOCKER_CODES)[number];

export interface RetentionCounts {
  complete: boolean;
  pages: number;
  mission_roots_scanned: number;
  mission_roots_eligible: number;
  mission_objects: number;
  jobs_scanned: number;
  jobs_eligible: number;
  job_objects: number;
  error_count: number;
  blocked: Partial<Record<RetentionBlockerCode, number>>;
  errors: Partial<Record<RetentionErrorCode, number>>;
  live_requested: boolean;
}

/** `off` stops the runner; anything else, unset and `live` included, is the dry run (this build has no live mode). */
export function retentionModeOf(env: string | undefined): "off" | "dry_run" {
  return env?.trim().toLowerCase() === "off" ? "off" : "dry_run";
}

/** Recorded in the audit only: someone asked for live; the run is still a dry run. */
export function liveRequested(env: string | undefined): boolean {
  return env?.trim().toLowerCase() === "live";
}

export function pageOf(env: string | undefined): number {
  const n = Number(env);
  return env !== undefined && /^\s*\d+\s*$/.test(env) && Number.isSafeInteger(n) && n >= 1 && n <= RETENTION_MAX_PAGE ? n : RETENTION_DEFAULT_PAGE;
}

/** Reads ONLY `name`, `code` and `hint` (never a message, details or stack), each behind its own guard. */
export function errorCodeOf(e: unknown): RetentionErrorCode {
  if (e === null || typeof e !== "object") return "unexpected";
  const read = (key: "name" | "code" | "hint"): unknown => {
    try { return (e as Record<string, unknown>)[key]; } catch { return undefined; }
  };
  const name = read("name");
  if (name === "AbortError" || name === "TimeoutError") return "rpc_timeout";
  const code = read("code");
  if (code === "57014") return "db_timeout";
  if (code === "42501") return "db_permission";
  if (code === "23514") return "bad_counts";
  if (code === "P0001") {
    const hint = read("hint");
    if (hint === "retention_guard_cutoff") return "cutoff_guard";
    if (hint === "retention_guard_limit") return "bad_limit";
    if (hint === "retention_guard_counts") return "bad_counts";
  }
  return "rpc_error";
}

type CallResult = { ok: true; data: unknown } | { ok: false; code: RetentionErrorCode };

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

interface Page { scanned: number; eligible: number; objects: number; blocked: Partial<Record<RetentionBlockerCode, number>>; nextCreated: string | null; nextId: string | null }

/** One page row from the database, or null when its shape is not the expected one (counted as rpc_error). */
function pageOfData(data: unknown): Page | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (row === null || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (!isCount(r.scanned) || !isCount(r.eligible) || !isCount(r.objects)) return null;
  const nextId = r.next_id === null || r.next_id === undefined ? null : r.next_id;
  const nextCreated = r.next_created === null || r.next_created === undefined ? null : r.next_created;
  if ((nextId !== null && typeof nextId !== "string") || (nextCreated !== null && typeof nextCreated !== "string")) return null;
  const blocked: Partial<Record<RetentionBlockerCode, number>> = {};
  if (r.blocked !== null && typeof r.blocked === "object" && !Array.isArray(r.blocked)) {
    for (const code of RETENTION_BLOCKER_CODES) {
      const v = (r.blocked as Record<string, unknown>)[code];
      if (isCount(v)) blocked[code] = v;
    }
  }
  return { scanned: r.scanned, eligible: r.eligible, objects: r.objects, blocked, nextCreated, nextId };
}

export async function runRetentionDryRun(
  db: RetentionDb,
  opts: { page: number; liveRequested: boolean; nowMs: number; budgetMs?: number; now?: () => number },
): Promise<RetentionCounts> {
  const now = opts.now ?? Date.now;
  const started = now();
  const budget = opts.budgetMs ?? RETENTION_TIME_BUDGET_MS;
  const page = Math.min(RETENTION_MAX_PAGE, Math.max(1, Math.trunc(opts.page)));
  const cutoff = new Date(opts.nowMs - RETENTION_DAYS * 86_400_000).toISOString();
  const counts: RetentionCounts = {
    complete: false, pages: 0, mission_roots_scanned: 0, mission_roots_eligible: 0, mission_objects: 0,
    jobs_scanned: 0, jobs_eligible: 0, job_objects: 0, error_count: 0, blocked: {}, errors: {}, live_requested: opts.liveRequested,
  };
  const fail = (code: RetentionErrorCode) => {
    counts.errors[code] = (counts.errors[code] ?? 0) + 1;
    counts.error_count += 1;
  };

  /** Every call has its own deadline; a call that never answers is abandoned at the deadline. */
  const call = async (name: RetentionRpc, args: Record<string, unknown>): Promise<CallResult> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<CallResult>((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve({ ok: false, code: "rpc_timeout" }); }, RETENTION_CALL_TIMEOUT_MS);
    });
    const attempt = (async (): Promise<CallResult> => {
      try {
        const { data, error } = await db.rpc(name, args, controller.signal);
        if (error) return { ok: false, code: controller.signal.aborted ? "rpc_timeout" : errorCodeOf(error) };
        return { ok: true, data };
      } catch (e) {
        return { ok: false, code: controller.signal.aborted ? "rpc_timeout" : errorCodeOf(e) };
      }
    })();
    try { return await Promise.race([attempt, deadline]); } finally { clearTimeout(timer); }
  };
  const timeLeft = () => budget - (now() - started) >= RETENTION_CALL_TIMEOUT_MS + RETENTION_FINISH_RESERVE_MS;

  const start = await call("retention_run_start", { p_cutoff: cutoff, p_page_limit: page, p_live_requested: opts.liveRequested });
  const runId = start.ok ? (Array.isArray(start.data) ? start.data[0] : start.data) : null;
  if (!start.ok || (typeof runId !== "number" && typeof runId !== "string")) {
    fail(start.ok ? "rpc_error" : start.code);
    report(counts);
    return counts;
  }

  let whole = true;
  for (const kind of ["missions", "jobs"] as const) {
    let after: { created: string | null; id: string | null } = { created: null, id: null };
    for (;;) {
      if (!timeLeft()) { whole = false; break; }
      const r = await call(kind === "missions" ? "retention_dry_run_missions" : "retention_dry_run_jobs",
        { p_cutoff: cutoff, p_after_created: after.created, p_after_id: after.id, p_limit: page });
      const p = r.ok ? pageOfData(r.data) : null;
      if (!p) { fail(r.ok ? "rpc_error" : r.code); whole = false; break; }
      counts.pages += 1;
      if (kind === "missions") {
        counts.mission_roots_scanned += p.scanned; counts.mission_roots_eligible += p.eligible; counts.mission_objects += p.objects;
      } else {
        counts.jobs_scanned += p.scanned; counts.jobs_eligible += p.eligible; counts.job_objects += p.objects;
      }
      for (const [code, n] of Object.entries(p.blocked) as Array<[RetentionBlockerCode, number]>) counts.blocked[code] = (counts.blocked[code] ?? 0) + n;
      if (p.scanned < page || p.nextId === null) break;
      after = { created: p.nextCreated, id: p.nextId };
    }
    if (!whole) break;
  }
  counts.complete = whole;

  const finish = await call("retention_run_finish", { p_run: runId, p_counts: forAudit(counts) });
  if (!finish.ok) fail(finish.code);
  report(counts);
  return counts;
}

/** Built field by field from typed numbers; nothing from the server is spread in. */
function forAudit(c: RetentionCounts): Record<string, unknown> {
  return {
    complete: c.complete, pages: c.pages, mission_roots_scanned: c.mission_roots_scanned, mission_roots_eligible: c.mission_roots_eligible,
    mission_objects: c.mission_objects, jobs_scanned: c.jobs_scanned, jobs_eligible: c.jobs_eligible, job_objects: c.job_objects,
    error_count: c.error_count, blocked: { ...c.blocked }, errors: { ...c.errors },
  };
}

function report(c: RetentionCounts): void {
  console.info("[retention]", JSON.stringify({ ...forAudit(c), live_requested: c.live_requested }));
}
