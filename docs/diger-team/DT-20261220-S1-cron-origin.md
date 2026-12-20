# DT-20261220-S1-cron-origin — S1 Internal Worker Origin & HMAC-Only Auth

OWNER APPROVAL REQUIRED: cronAuth.ts (§7) — D-0669, Megz's brief names this file.

## Summary
- **Fix:** `resolveInternalBaseUrl()` in `src/lib/server/cronAuth.ts` no longer reads `req` or any request header (`Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`). It reads only trusted platform/env settings (`VERCEL_ENV`, `VERCEL_URL`, `NODE_ENV`, `DYNO`, `APP_URL`, `NEXT_PUBLIC_SITE_URL`, `VERCEL_PROJECT_PRODUCTION_URL`) and validates against an exact production origin allowlist (`https://diger.tech`, `https://www.diger.tech`, `https://diger-web-49386ff23c95.herokuapp.com`).
- **HMAC-only internal dispatch:** `createInternalWorkerAuthHeaders(jobId)` sends only the job-bound HMAC trio (`x-worker-job-id`, `x-worker-timestamp`, `x-worker-signature`), never raw `CRON_SECRET`.
- **HoCR G1-r1 folds:**
  - **P1-1:** `src/app/api/worker/chunk/route.ts` resolves `getWorkerBaseUrl()` inside `scheduleNextChunkWithWaitUntil`'s `try/catch`, so a bad `APP_URL` cannot trigger `record_chunk_failure` + `release_job_atomic` after chunk rows are saved.
  - **P1-2:** Added forged-host tests for `cron/drive` (C2) and `worker/chunk` self-chain (C3).
  - **P2-1:** Pinned trailing-slash normalization (`APP_URL=https://diger.tech/ -> https://diger.tech`).
  - **P2-4 (Known limit):** A production-like env with `APP_URL` unset (e.g. a future staging dyno with `DYNO` set) dispatches to `https://diger.tech` with HMAC only (no raw secret, and a foreign job ID is not found in prod).

## Post-merge owner steps (Megz)
1. Confirm Vercel production `APP_URL`.
2. Rotate `CRON_SECRET` across Vercel, Heroku `diger-web`, and Supabase Vault `diger-cron-secret`.
