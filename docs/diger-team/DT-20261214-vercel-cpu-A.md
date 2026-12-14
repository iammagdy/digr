# DT-20261214-vercel-cpu A (R3) — the database driver calls the app only when work is due

Plan: `/srv/diger-team/shared/handoff/DT-20261214-vercel-cpu/PLAN-CPU.md` (this file and `A-R2.md` supersede its PR-A part). Orders O-CPU-A-R2 and O-CPU-A-R3 (D-0632). Non-money.
- `docs/ops/DT-20261214-drive-tick-v2.sql`: the new `public.drive_jobs_tick()`. It reads the same Vault secrets, checks in SQL whether a job, a stall notice, an open job group or a chain line is due, and only then calls `/api/cron/drive`.
- **Heartbeat (R2):** an idle tick updates only `driver_heartbeat.last_tick_at`. `updated_at` is written by the route only. If `updated_at` is older than 15 minutes (or missing) the idle tick makes one proof call, so «تقدر تقفل الصفحة» cannot stay true while the route is broken (about 96 calls a day when idle; the false promise lasts at most about 18 minutes). No DDL.
- **ACL (R2):** the apply checks the cron job's role (`cron.job.username`) before changing anything, re-grants EXECUTE to it if `REVOKE FROM PUBLIC` removed its right, and stops if it still cannot run the function. Today's ACL and owner are recorded in the comment of `drive_jobs_tick_legacy()`; the rollback restores exactly that ACL.
- **One transaction and a trigger guard (R3):** the apply is `BEGIN` … `COMMIT`. It stops before any change if `driver_heartbeat` has an enabled UPDATE trigger or rule, because such a trigger could set `updated_at` and hide a broken route (the snapshot lists them).
- The SQL writes only `driver_heartbeat.last_tick_at`. It touches no money table. The cron job `diger-drive-jobs` is not changed.
- Tests: `tests/dt-20261214-vercel-cpu-drive-tick.test.ts` pins every SQL constant against the TypeScript constants and the route's work list, the single write statement, the 15-minute proof and the cron-role guard.
- **The SQL is applied by the CTO, not by this PR**: snapshot and md5 first, then apply, then verify, using the files in the handoff folder. Merging this PR changes nothing in production.
- Measure: Vercel Observability, `/api/cron/drive` invocations and Active CPU, 12 h before and after.
