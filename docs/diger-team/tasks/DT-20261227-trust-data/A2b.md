# DT-20261227-trust-data / A2b

Task: O-TRUST-A2B. Steps STEPS-A2b-v3 sha256 prefix f638e6e4 WITH the CTO cuts of D-0919 (order-A2b-GO-SD sha256 prefix fcc20d09). Branch `team/DT-20261227-trust-data-a2b`, started from origin/main `7f05a788`, not stacked on PR 971. `[skip deploy]` is on the commit. Rounds used: fix 0/1, P0 0/1.

## What changed

A `by_source` place filter no longer passes a row at INGEST when the plan names a country field and the row left that cell empty (or filled it with something the place read cannot use). The row is `filter_place`: not delivered, not billed. Planning, price and hold are untouched on purpose, so they still count such rows as passing.

- `placeVerdict` takes a new `strictBySource` option. It is only read at the last line, the `by_source` fallback: with `strictBySource` and a NAMED country field, the fallback is `no_evidence` instead of `pass`.
- `FilterContext` carries `strictBySource`. It is set at exactly two places, both in `agent/src/items/ingest.ts`: the non-raw filter call and the raw root call. Planning, price, hold, the plan edit, the spec gate and the raw child call never set it. A SCOPE PIN test scans `src/` and `agent/src/` and names the three files.
- A card whose named source share is already full is no longer counted in the card reservation (`cardCounted`): it will be `target_reached` by the quota block, so it must not hold a slot against the other sources (P2-2, first half).
- New test file `tests/trust-a2-place-and-quota.test.ts` (11 tests): the F7 rows (price pin, planning gate and plan edit pins, direct verdict, ingest probe, ingest counters, scope pin), the HoCR P1-1 row, two P2-2 rows and two P2-3 rows.
- No Arabic text is added or changed. No price, hold, settlement, yield, ledger or planning file is in the diff.

## Effect, stated plainly

Delivery goes down, never up: a row that used to pass the place filter at ingest is now excluded and not charged. The customer is charged only for delivered rows, and the hold is unchanged. Which live stages lose rows is NOT measured (no prod access, synthetic rows only).

## Caller check

`filters.ts` builds `fields` from the plan's own place fields, else from the row's place-evidence keys. So a plan that names no place field and a row that carries no place key keeps today's pass (the «33 of 842» source), and a row that carries a `country` key is read as naming a country field.

## Card reservation

- P1-3 not fixed, deferred: needs a live measurement of card re-fetch. A planning-accepted card that has not arrived yet does NOT hold a slot in this slice, so plain rows of an earlier batch can take the whole target and the cards can land as `target_reached`. The CTO cut (D-0919) removed the cross-batch seed, so this slice does not trade delivery for fairness.
- P2-2, first half, fixed: a card whose named source share is already full holds no slot.
- P2-2, second half, not fixed: a non-card row can still fill a source's share before its card arrives. The review room still counts the full card, so a plain row may stay `pending` one round (kept, asked again later, never lost).
- P2-3: a stage whose rows carry no text in the spec's text columns excludes every row (`no_text`) before any card or review logic, so no edit was needed there. Pinned by a test.

## Known limit (Georgia)

The «US ask + City, Georgia» known limit stays as written in `src/lib/agentMission/places.ts` and `docs/diger-team/tasks/DT-20261227-trust-data/A1-FIX.md` (E1 pin). No new comment was added there (the CTO cut).

## Tests

Fail-first on the parent `7f05a788`: the new file was 4 red / 7 green (the DIRECT verdict row, the INGEST probe, the SCOPE PIN and the P2-2 «alpha full» row). After the three source edits: 11 of 11 green.

Mutants, each reverted after the run (the CTO cut dropped M5, M6 and M9 with the seed):

| # | Mutant | Goes red in |
|---|---|---|
| M1 | `fields.some((k) => placeKeyKind(k) === "country")` → `fields.length > 0` | `tests/mission-10-replay.test.ts` (UNCHANGED file, test 6) + the DIRECT and INGEST counters rows |
| M2 | drop `strictBySource: true` at the non-raw ingest call | the INGEST probe, `raw=false` |
| M3 | drop `strictBySource: true` at the raw root ingest call | the INGEST probe, `raw=true` |
| M4 | delete the first `blankRequired(raw)` check | the P1-1 row |
| M7 | `cardCounted` without the quota test | the P2-2 «alpha full, card after two beta rows» row |
| M8 | seed without the blank-text skip | not applicable: the seed itself is cut (D-0919), so there is no such code to mutate; the P2-3 row is green on the parent as well |

## Push gate

The named suites of STEPS §11 under `flock /srv/diger-team/shared/heavy.lock` with `NODE_OPTIONS=--max-old-space-size=4096` and `--maxWorkers=1`: 18 files, 386 tests, 0 failed (the new file holds 11 tests, not the 16 of STEPS-A2b-v3). Root `tsc` and `npm run agent:typecheck`: exit 0. No local full vitest (GitHub CI is the proof, D-0193 (2)).

## Honest limits

1. Which live stages lose rows is not measured. Only synthetic rows were used.
2. P1-3 is deferred, not fixed: the card fairness of HoCR G1-r2 P1-3 is still open.
3. The P2-2 second half and the review-room count of a full card are documented, not fixed.
4. The raw child place filtering call (`:418`) carries no flag, because `RAW_CHILD_ENFORCED_KINDS` has no place kind. If a future slice adds place to that list, the flag must be added there too.
5. The 110 price/planning files were not run locally (the gate is the 18 named suites); GitHub CI runs the full suite.
