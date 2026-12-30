# OPS-E5-A: public paths for the buying-intent pages (DT-20261220-sec-seo-audit, PR-A, D-0761)

`/data`, `/use-cases`, `/guides` and `/about` are public pages, so the middleware does not call the sign-in service for them.
Approved exact change: D-0761. Plan: `DT-20261222-E5-pages/BUILD-PLAN.md`, section A (sha 5c48cef2).

## Change

- `src/lib/publicPaths.ts`: exact `/data`, `/use-cases`, `/guides`, `/about`; prefixes `/data/`, `/use-cases/`, `/guides/`.
- `src/middleware.ts`: third matcher only, `data(?:/|$)|use-cases(?:/|$)|guides(?:/|$)|about$|` added before `pricing$`. Nothing else.
- `tests/dt-20261214-vercel-cpu-middleware.test.ts`: the new paths, their look-alikes, and direct calls with a token refresh due.

## Rules that follow from it

- `/about` is one page. `/about/team` and `/about/` still run the middleware.
- `/data/*`, `/use-cases/*` and `/guides/*` are public as a whole. No private page may be placed under them.
- This adds no page, link or sitemap entry. The paths answer 404 until the page PRs (E and F).
- Only the server middleware is skipped. The root layout still mounts the sign-in provider in the browser.

## Rollback

Revert the PR. It changes no data, price or stored state. After PR-E or PR-F, those pages would run the session middleware again.
