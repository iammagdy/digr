# DT-20261205-mixed-items-fix (D-0550 / D-0553)

## Cause
When a user requested companies plus a second item such as latest news about each company, the model wrote the news step as a child step under companies. `agent/src/understoodItems.ts` counted only root steps as items, so the count answer switched the companies-only path on, leaving the child item out of the items file and dropping it silently.

## Fix
- `src/lib/agentMission/capabilities/need.ts`: added `isOwnDataOf(child, parent)` (derived from `IMPLIED_PARENT` plus `people.discover` → `companies.discover`, no key/word/provider lists) and `childItems` support in `needOfUnderstoodItems`.
- `agent/src/understoodItems.ts`: added `itemStepsOf` and `childItemKeysOf` so child steps that are not their parent's own data count as items (including without a per-parent number), updating `carriesSeveralItems`, `carriesOtherItems`, and `objectivesOfUnderstanding`.
- `src/lib/agentMission/capabilities/discover.ts`: extracted `whyUnsupportedAr(reasons)` with identical Arabic strings.
- `agent/src/companyPeopleRecovery.ts`: added optional `parent?: string | null` to `UnderstoodItemRecord`.
- `agent/src/runMission.ts`: persisted `parent` in items file v3 when present, checked per-parent coverage in `itemsLeftOut`, added `childItemsNoSourceServes` to trim unserved child items into `unserved_steps` (`«لم تُضَف»`) + `applyShortNotes` (`«لا نقدر حاليًا على جمع: …»`) when discovery is ON (pricing/holding only planned stages), and asked the closed items question when discovery is OFF.
- `tests/`: `tests/helpers/childItemWorld.ts`, `tests/mixed-items-child-item.test.ts` (9 must-pass), `tests/mixed-items-child-item.counter.test.ts` + snapshot (9 counter-cases, 21 snapshots).
