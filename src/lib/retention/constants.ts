/**
 * DT-retention-90-job (D-0460, D-0461): constants of the DRY-RUN retention runner. This build only COUNTS; there is no live mode.
 * The 90 days are the published promise (src/lib/legalText.ts «٩٠ يومًا»), never an env value.
 */
export const RETENTION_DAYS = 90;
export const RETENTION_MAX_PAGE = 200;
export const RETENTION_DEFAULT_PAGE = 50;
export const RETENTION_TIME_BUDGET_MS = 45_000;
export const RETENTION_CALL_TIMEOUT_MS = 8_000;
export const RETENTION_FINISH_RESERVE_MS = 2_000;

/** The only four database functions the runner may call: two read-only pages and the two writers of the counts-only audit. */
export const RETENTION_RPCS = ["retention_run_start", "retention_run_finish", "retention_dry_run_missions", "retention_dry_run_jobs"] as const;

/** The same allowlists as public.retention_codes_ok in the migration. */
export const RETENTION_ERROR_CODES = ["rpc_timeout", "db_timeout", "db_permission", "cutoff_guard", "bad_limit", "bad_counts", "rpc_error", "unexpected"] as const;
export const RETENTION_BLOCKER_CODES = [
  "not_found", "addon_row", "status_open", "delivery_attempt", "job_missing", "job_open", "no_delivery_evidence", "object_time_missing", "too_recent",
] as const;
