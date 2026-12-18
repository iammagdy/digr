# DT-20261218-contextdev-r1 — Fast search fallback on 404/410 endpointGone

Non-money PR (price, reservation, spend-gate bound, and catalog/pricing files unchanged).

## Goal

When a search provider (`contextdev` or `firecrawl`) returns HTTP 404/410 without a `WEBSITE_NOT_FOUND` body marker, classify the failure as `server_error` (`retryable: true`) with `endpointGone: true` so the chain runner and agent web gateway immediately fall back to the next search source after the first gone call instead of retrying 3 times.

## Files (10, including this doc)

- `src/lib/server/multiProvider/adapterTypes.ts`: Add `endpointGone?: boolean` to `ProviderCallResult`.
- `src/lib/server/multiProvider/httpCall.ts`: Classify 404/410 without `WEBSITE_NOT_FOUND` as `server_error` (`retryable: true`); preserve `not_found` when `WEBSITE_NOT_FOUND` is present.
- `src/lib/server/multiProvider/adapters/contextdev.ts`: Set `endpointGone: true` on `discover.web_search` 404/410 `server_error` (scrape/map/people unchanged).
- `src/lib/server/multiProvider/adapters/firecrawl.ts`: Set `endpointGone: true` on `discover.web_search` 404/410 `server_error` (scrape/map unchanged).
- `src/lib/server/multiProvider/chainRunner.ts`: Mark provider circuit down immediately on `endpointGone`.
- `agent/src/webGateway.ts`: Mark provider circuit down immediately on `endpointGone`.
- `tests/dt-20261216-contextdev-search-path.test.ts`: Tests for search 404/410 classification (`server_error` vs `not_found` with `WEBSITE_NOT_FOUND`) and `endpointGone` counter-cases.
- `tests/multi-provider-chain.test.ts`: Chain runner test verifying immediate fallback after the first `endpointGone` search call.
- `tests/agent-web-gateway.test.ts`: Agent web gateway test verifying immediate fallback on `endpointGone`.
- `docs/diger-team/DT-20261218-contextdev-r1.md`: This task summary.

## Verification

- Technical Planner `STEPS.md` + `R1.patch` (Code Reviewer Gate 1 r1 GREEN 0 P0).
- D-0274 push gate: `npx tsc --noEmit`, `npm run agent:typecheck`, `npx vitest related --run` on the 9 patched files, and `tests/design-guards.test.ts`.

## Rollback

Standard `git revert` of the merge commit on `main`. No migration, no stored data, and no secrets are involved.
