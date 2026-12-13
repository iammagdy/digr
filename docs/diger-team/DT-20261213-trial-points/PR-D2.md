# DT-20261213-trial-points · PR-D2: Login returns to `?c=` chat

Plan: `/srv/diger-team/commander/tasks/DT-20261213-trial-points/PLAN-D-reminder.md` (§9, `sha256: 5fa102021da0d1ac06debf02a97acbf88fef67e2c0bbc37880038ecd77e3c66f`).

## Why
Signed-out recipients opening `/dashboard/chat?c=<id>` are redirected by middleware to `/login?c=<id>`, and `/login` previously ignored `?c=` and always sent verified users to `/dashboard/chat`.

## What Changed (3 files)
- `src/app/login/page.tsx`: added `afterLogin()` validating `c` against `/^[A-Za-z0-9_-]{1,64}$/` and returning `/dashboard/chat?c=${c}` (or `/dashboard/chat` otherwise); wired into both post-login `router.replace(...)` calls while leaving the `/verify` branch unchanged. No open redirect possible.
- `tests/dt-20261213-login-return-chat.test.ts`: source pin + validation checks (`cnv_1`, 64 chars, empty, `a/b`, `https://x`, `//x`, 65 chars).
- `docs/diger-team/DT-20261213-trial-points/PR-D2.md`: this note.
