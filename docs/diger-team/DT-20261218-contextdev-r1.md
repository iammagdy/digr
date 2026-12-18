# DT-20261218-contextdev-r1 — Fast search fallback on 404/410 endpointGone

Non-money PR (price, reservation, spend-gate bound, and catalog/pricing files unchanged).

## Goal

When a search provider (`contextdev` or `firecrawl`) returns HTTP 404/410 without a `WEBSITE_NOT_FOUND` body marker, `httpCall.ts` classifies the failure as `server_error` (`retryable: true`) and returns `endpointGone: true` on the `OperationResult`. In chain mode, `chainRunner.ts` marks the provider down immediately after the first gone search call instead of retrying 3 times; in the agent web gateway (`agent/src/webGateway.ts`), it does not mark a circuit down and instead returns a message telling the model to use the other source.

## Files (10, including this doc)

- `src/lib/server/multiProvider/adapterTypes.ts`: Add `endpointGone?: true` to `OperationResult`.
- `src/lib/server/multiProvider/httpCall.ts`: Classify 404/410 without `WEBSITE_NOT_FOUND` as `server_error` (`retryable: true`); preserve `not_found` when `WEBSITE_NOT_FOUND` is present, and return `endpointGone: true` when `endpointGone` is passed.
- `src/lib/server/multiProvider/adapters/contextdev.ts`: Pass `endpointGone: true` as an argument to `runRecordedCall` for `contextdev.search` (`discover.web_search`; scrape/map/people unchanged).
- `src/lib/server/multiProvider/adapters/firecrawl.ts`: Pass `endpointGone: true` as an argument to `runRecordedCall` for `firecrawl.search` (`discover.web_search`; scrape/map unchanged).
- `src/lib/server/multiProvider/chainRunner.ts`: Mark provider circuit down immediately on `endpointGone` after the first gone search call.
- `agent/src/webGateway.ts`: Do not mark a provider circuit down on `endpointGone`; return a message telling the model to use the other source.
- `tests/dt-20261216-contextdev-search-path.test.ts`: Tests for search 404/410 classification (`server_error` vs `not_found` with `WEBSITE_NOT_FOUND`) and `endpointGone` counter-cases.
- `tests/multi-provider-chain.test.ts`: Chain runner test verifying immediate fallback after the first `endpointGone` search call.
- `tests/agent-web-gateway.test.ts`: Agent web gateway test verifying the message telling the model to use the other source on `endpointGone`.
- `docs/diger-team/DT-20261218-contextdev-r1.md`: This task summary.

## Verification

- Technical Planner `STEPS.md` + `R1.patch` (Code Reviewer Gate 1 r1 GREEN 0 P0).
- D-0274 push gate: `npx tsc --noEmit`, `npm run agent:typecheck`, `npx vitest related --run` on the 9 patched files, and `tests/design-guards.test.ts`.

## Rollback

Standard `git revert` of the merge commit on `main`. No migration, no stored data, and no secrets are involved.
