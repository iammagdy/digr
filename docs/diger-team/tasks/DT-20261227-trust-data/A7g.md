# DT-20261227-trust-data / A7g — item links keep their naming query unless the row proves path-only

Order: `O-A7g-CODE-20261229`. Plan: `A7g-plan.md` (`65aab761`, Gate 1 `A7g-G1-r1.md` GREEN, 0 P0). Base: `main` `58810af4ce26d1a7f0b1860c50805b7929065168`. Branch: `team/DT-20261227-trust-data-a7g`. Non-money (5 files, 0 USD).

## Customer problem

`pseudoCard` (`agent/src/llmPlanner/planner.ts`) previously set `keepLinkQuery` only when a sample link matched a 6-name parameter regex (`/[?&](v|id|story_fbid|fbid|p|q)=/`), and `cardMapCode` (`src/lib/agentMission/foundation/toolCards/mapCode.ts`) stripped everything else with `v.split('?')[0]`. Real item links named by other query parameters (`?cid=`, `?query_place_id=`, `?jk=`, `?jl=`, `?hl=`, `?canary=`) were cut to bare roots or shared route paths (`/maps/search/`, `/viewjob`), causing dead links and collapsing 10 distinct Google Maps places (11 rows) down to 2 accepted rows in `ingestRows`.

## Rule and changes

- **`src/lib/agentMission/foundation/toolCards/types.ts`**: widen `keepLinkQuery?: true | "id_path"`.
- **`src/lib/agentMission/foundation/toolCards/mapCode.ts`**: add per-row `CLEAN(v, it)` emitted when `!fb && card.mapping.keepLinkQuery === "id_path"`. It strips `?…` only when `v` has no `#`, `F.id` is mapped, the base is an `http(s)://host/.../<seg>` URL whose last path segment `[a-zA-Z0-9_-]+` exact-equals `String(at(it, F.id) ?? '')`, and that `id` contains at least one ASCII digit (`/[0-9]/`). Facebook (`FBLINK`), `keepLinkQuery === true`, `linkTemplate`, and existing verified `TOOL_CARDS` stay byte-identical.
- **`agent/src/llmPlanner/planner.ts`**: remove the 6-name parameter regex list in `pseudoCard` and set `keepLinkQuery: "id_path" as const` whenever `fields.link && !map.linkTemplate`.
- **`tests/dt-20261227-trust-data-a7g.test.ts`**: covers K2 (11 map rows / 10 places -> 10 saved, failing at 2 on `main`), `a1`–`a8`, K3 (`id` = last segment vs whole URL), counter-cases `b`–`g`, A7f continuation (`priorDeliverySnapshotOf` + `sampleProofOf`), fragment/alpha-only guards, verified `TOOL_CARDS` parity across stored `tests/fixtures/live/missions/` pages, and kills `MU1`–`MU5`.

## Limits

- `agent/src/llmPlanner/deriveCards.ts:94` still uses the old pattern on test accounts only and is left out of scope as a separate follow-up.
- A source with no `id` of its own (`fields.id = fields.link`) can still deliver the same page twice in one order when only unknown query parameters differ (accepted P2-1).
- Orders saved before this change keep their previously stored cut links.
- Alpha-only `id`s and variant links whose `id` is not in the last path segment keep their query string.
- In continuation testing, `sampleProofOf` does not apply `catalogueRootsOf` across mixed `cid` + `query_place_id` rows when a single `cid` row is present, whereas `priorDeliverySnapshotOf` does (`sampleProofOf` works cleanly on `query_place_id` rows).

## Verification (D-0274 + D-0968 + D-0845)

Run under `flock /srv/diger-team/shared/heavy.lock env NODE_OPTIONS=--max-old-space-size=4096` and `--maxWorkers=1`:
- `npx --no-install tsc --noEmit`: exit 0
- `npm run agent:typecheck`: exit 0
- `vitest related` count: 829 files (> 200, skipped locally per D-0274; GitHub CI runs the full suite)
- Named + A7f + D-0968 guard suites: 11/11 files, 224/224 tests passed (`tests/dt-20261227-trust-data-a7g.test.ts` 17/17, `tests/llm-first-planner.test.ts` 68/68, `tests/round10-facebook.test.ts` 9/9, `tests/round11-tiktok-x-invariance.test.ts` 4/4, `tests/flags-off-byte-identical.test.ts` 6/6, `tests/round33-discovery-derivation.test.ts` 60/60, `tests/dt-20261227-trust-data-a7f.test.ts` 25/25, `tests/design-guards.test.ts` 7/7, `tests/design-guards-allow-monotonic.test.ts` 2/2, `tests/dt-20261213-trial-guards.test.ts` 16/16, `tests/phaseT-tools-guards.test.ts` 10/10).
- Mutants `MU1`–`MU5` all killed by `tests/dt-20261227-trust-data-a7g.test.ts`.
- Not run: full Vitest suite (CI), live-site runs, real-model calls, or paid provider calls (0 USD).

## Rollback

Revert the single PR (`git revert -m 1 <merge-commit>`). No migration, switch, or stored data change.
