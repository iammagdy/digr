# DT-retention-90-job — dry run only (D-0460, D-0461)

Branch `team/DT-retention-90-job`. Plan and steps: `/srv/diger-team/shared/handoff/DT-retention-90-job/` (PLAN r2, STEPS r3).
This PR **counts** what a later, separately approved job could delete after the 90-day promise (`src/lib/legalText.ts`). It deletes nothing.

## Part A — SQL (Lead Architect, Tier A)
- `supabase/migrations/20261205010000_retention_90_dry_run.sql`: the audit table `retention_runs` (counts and allowlisted codes only, no free text), the 90-day cutoff guard, and STABLE read functions for the family, anchor, blockers, objects and the dry-run pages. Granted to `service_role`: `retention_dry_run_missions`, `retention_dry_run_jobs`, `retention_run_start`, `retention_run_finish`.
- It adds **no column, index, trigger or policy** to `missions` or any other existing table (D-0461 P0-1). Its only writes go to `retention_runs`.
- Anchor = the latest clock of every resource of a mission family: the root and its add-ons, their jobs, receipts, events, calls, job events, artifacts and every matching Storage object's created/updated time. Blockers fail closed. Legacy jobs have their own anchor.
- `tests/safety-migration-one-open-addon.test.ts`: one exact-filename exception for this file, plus a shape test (D-0461 P0-2).
- Tests: `tests/sql/retention-90.local-pg.test.ts` (real PostgreSQL, synthetic rows).
- Rollback: `docs/proposals/retention-90/rollback.sql`.

## Part B — runner (Lead Architect, by CTO order)
- `src/lib/retention/{constants,db,run,handler}.ts` and `src/app/api/cron/retention/route.ts`. The runner only holds a four-function door. Each call has an 8 s deadline inside a 45 s budget. Errors become allowlisted codes. A missing function (the schema is not applied yet) counts as `rpc_error`.
- `RETENTION_MODE`: unset = dry run; `off` = nothing; `live` = still a dry run, recorded as `live_requested`. `RETENTION_PAGE`: 1–200, default 50.
- The daily call is `docs/proposals/retention-90/02_retention_cron.sql`, a pg_cron job at 02:30 UTC through the existing Vault secrets, the same pattern as the driver. `vercel.json` keeps its single watchdog cron, which two existing tests pin.
- Tests: `tests/retention-run.test.ts`, `tests/retention-no-delete.test.ts`.

## Deploy order (D-0461)
1. Gate 2 GREEN.
2. CTO applies the migration on production and runs a read-only readiness check: the 4 functions and `retention_runs` exist; the grants match R11.
3. CTO applies `02_retention_cron.sql`.
4. Merge, with `RETENTION_MODE` unset.
5. CTO and Head of Code Review review at least 7 daily audit rows.
6. Live delete is a later PR (PLAN §live) and needs Megz's own approval.

## Moved to the later live PR
`missions.purged_at`, the marks table, the «expired» line, the 410 downloads and the add-on refusal (D-0461).
