# DT-20261214-vercel-cpu C — the middleware does not run for paths that never needed it

**OWNER APPROVAL REQUIRED** (`src/middleware.ts`, matcher only). Plan: `/srv/diger-team/shared/handoff/DT-20261214-vercel-cpu/PLAN-CPU.md`. Non-money.
- `src/middleware.ts`: only `config.matcher` changes; the function body is untouched. The matcher now skips (no invocation at all) the public pages, the public status endpoints, and `/api/*` calls that carry `Authorization: Bearer …`. Every skipped path was already a bare `NextResponse.next()` in the function.
- `src/lib/publicPaths.ts`: `/office`, `/office/` and `/models/` are public static paths, so the function and the matcher agree.
- Kept: sign-in redirects for `/dashboard/*` and `/admin/*`, the verify-email 403/redirect, the admin role check, `guest_session_id`, and the session cookie refresh for every page and cookie-session API route.
- Tests: `tests/dt-20261214-vercel-cpu-middleware.test.ts` (matcher table before/after, C1-C6 through the real function), `tests/vercel-cpu-polling.test.ts` (updated for the new skips).
- Empty bearer: `Authorization: "Bearer "` still runs the middleware. Node trims the trailing space of a header value, so the function sees `Bearer` (no `startsWith("Bearer ")`) and the matcher's anchored `^Bearer .+$` does not match either; the C7 row "empty bearer" relies on that trim.
- `robots\.txt` / `sitemap\.xml` have escaped dots in the matcher (a look-alike such as `/robotsXtxt` still runs it, like `isPublicPath`).
- Measure: Vercel Observability → Middleware, invocations and Active CPU, 12 h before and after.
