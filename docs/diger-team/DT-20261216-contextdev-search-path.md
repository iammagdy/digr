# DT-20261216-contextdev-search-path — Context.dev web search: POST /v1/web/search → POST /v1/search

Non-money PR (price, reservation, spend-gate bound, and credit reading unchanged).

## Goal

Keep Diger's web search through Context.dev working after Context.dev moved web search from `POST /v1/web/search` to `POST /v1/search`. The new web index has no `country` filter, so when a country is set, `queryWithCountry` appends its English region name (via `Intl.DisplayNames`, platform ICU data) to the query unless the query already names the region as a whole word (Unicode-aware word boundaries for English and Arabic).

## Files (14)

- `src/lib/server/multiProvider/adapters/contextdev.ts`: Switch `discover.web_search` to `POST /v1/search` with `{ query, limit, index: { id: "web", excludeDomains? }, timeoutOpts }`, plus `queryWithCountry` with whole-word `namesRegion` matching (C1).
- `src/lib/server/multiProvider/fakeTransport.ts`: Update fake transport route for `/v1/search`.
- `src/lib/multiProvider/catalog.ts`, `data/capabilities/provider-metadata.json`, `scripts/capabilities/sync-providers.ts`: Update `contextdev.search` endpoint metadata to `/v1/search`.
- `docs/AGENT_WEB_SOURCES.md`, `docs/intelligence/DIGER_INTELLIGENCE_AUDIT.md`, `docs/intelligence/PHASE-5-3-AND-6.md`: Update documented Context.dev search endpoint path.
- `tests/dt-20261216-contextdev-search-path.test.ts`: New unit tests for `/v1/search` request/response mapping, `queryWithCountry` whole-word & 500-char cap cases (including C1), and counter-cases (`site.map`, `page.read`, people search unchanged).
- `tests/fixtures/provider-drift/contextdev-openapi.min.json`, `tests/multi-provider-adapters.test.ts`, `tests/provider-drift-phase6.test.ts`, `tests/spend-gate-r62-wiring.test.ts`: Update fixtures and endpoint assertions.
- `docs/diger-team/DT-20261216-contextdev-search-path.md`: This task summary.

## Rollback

Standard `git revert` of the merge commit on `main`. No migration, no stored data, and no secrets are involved.
