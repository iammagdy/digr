# DT-20261207-place-filter-bind (D-0512 / D-0513)

## Cause
On the model-first path, `compileStageConstraints` (`src/lib/agentMission/stageConstraints.ts`) compiled an understood `country` into a `place` filter bound by key name to the item's own URL (`link`, `c_url`) with `level: "full"`. An `x.com` URL carries no place, so every row failed `filter_place` at ingest (`0` delivered, `0` charged).

## Fix
- `src/lib/agentMission/stageConstraints.ts`: on the model-first path, `item.kind === "place"` always compiles with `level: "none"` (no place filter, honest `GAP_NONE_COUNTRY` note, rows delivered).
- `src/lib/agentMission/editEnforcement.ts`: `reenforceEditedPlan` removes any stored `place` filter on edit and keeps the `place` constraint at `level: "none"`, recomputing `GAP_NONE_COUNTRY`.
- `tests/dt-20261207-place-filter-bind.test.ts` + sanitized `tests/fixtures/dt-20261207-place-filter-bind/live-plan.json`: T1–T8 regression and boundary tests.

## Known loss (accepted, D-0512)
Model-first place filtering is not enforced until after launch (`level: "none"` even when a model-first stage's items carry an item `country` field). The `by_source` / company path (`website` TLD evidence), funded route, language/period/replies/reposts, ingest/`filterVerdict`, and all money paths are unchanged.
