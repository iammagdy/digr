# DT-20261203-catalog-1b

## Why
Decision D-0407 (Megz 2026-12-03, Batch 1b of `DT-20261203-catalog-all`, non-money): hard-block endpoints marked `own` or `write` in the reviewed catalog classification (`scripts/catalog/classification.json`) so the planner never selects them. Based on `origin/main` (`f982a4be`, after PR #753 squash-merged).

## What changed
- `scripts/treg/build-data-policy.mjs`: added `CLASS_BLOCKED` (`["own", "write"]`), `classificationLookup`, and rule `B5_catalog_class`.
- `src/lib/liveServicesCatalog.ts`: exported `findClassificationRow` (no behaviour change).
- `data/treg/data_policy.json`, `docs/proposals/agent-loop/DATA_POLICY_LISTS.md`, `data/capabilities/registry.json`: regenerated (`policy` digest `bab6eada9a1fcb9e` -> `246c27c60fad9dd2`).
- `tests/data-policy.test.ts`, `tests/treg-catalog-additions.test.ts`: updated pinned counts and `B5_catalog_class` filter.
- `tests/dt-20261203-class-block.test.ts`: added T1-T7 pins and counters.

## Counts
- Pre-1b (on `c0f3b733`): `{"public":2993,"b2b_contact":231,"sensitive":50,"blocked":278}`
- Post-1b: `{"public":2959,"b2b_contact":231,"sensitive":50,"blocked":312}` (`B5_catalog_class = 34`)
- `/services` listed count: unchanged (`1002` on batch-1 base)
- Pin updates (`1b-pins.patch`, CTO option a): `tests/fx-cat-pricing.test.ts` (208 -> 198 free sellable endpoints after 10 free own/write endpoints blocked) and `tests/fixtures/foundation-flags-off.json` (`80c4cb952b311738` -> `a42d6b725ab241c8` due to `catalog_search` hidden 0 -> 4 in digest; candidates unchanged).
