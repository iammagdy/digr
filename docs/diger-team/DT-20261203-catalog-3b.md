# DT-20261203-catalog-3b

## Why
Decision D-0426 (Batch 3b of `DT-20261203-catalog-all`, money-adjacent display only): surface plannable page parsers with `dataCategory` on `/services` so customers see them with their price line without touching pricing logic.

## What changed
- Applied `batch3b-v2.patch` (`data/capabilities/web-sources.json`, `src/lib/agentMission/sources.ts`, `src/lib/liveServicesCatalog.ts`, `src/lib/servicesCatalogView.ts`, `tests/fx-cat-ph3-services-redesign.test.tsx`, `tests/dt-20261203-batch3b-services-listing.test.ts`).
- Re-ran `npx tsx scripts/capabilities/build-registry.ts`: `data/capabilities/registry.json` differs from `main` (`3df12451`) by 1 line (`"directSources": "5242aae4719cdcd1"` -> `"56bae30994923d4a"`).

## Tests
- D-0274 push gate: root `tsc --noEmit`, `npm run agent:typecheck`, and `vitest related --run` on all 8 changed files.
