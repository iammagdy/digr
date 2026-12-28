# DT-20261227-trust-data / LEFTOVERS1

Task: O-LEFTOVERS-1 (D-0922). Steps STEPS-LEFTOVERS1 sha256 prefix 9de39de5, order `order-LEFTOVERS1-GO-SD.md` sha256 prefix 5def44e3. Branch `team/DT-20261227-trust-data-leftovers1`, started from origin/main `d5f55ec9` (PR 972 merged), not stacked on anything. `[skip deploy]` is on the commit. Rounds used: fix 1/1, P0 push 1/1 (D-0925 scope cut, item 1 parked).

## What changed

Four leftovers of the trust-data review. After the D-0925 scope cut ONE is code, ONE is a pin and TWO are doc lines; item 1 is PARKED and leaves this PR.

- **Item 1 (P2-c, HoCR G2-970-r2): the duplicate-extra guard never matched. PARKED (D-0925), NOT in this PR.** The guard in `agent/src/llmPlanner/planner.ts` compared the stored extra key (`x_<stem>`) with the bare stem, so two extras that clean to the same stem both survived and both became the same column key; on main the distinct pair `a→label` + `x_x_a→city` also lost the second key. A first attempt (head `2c23570b`) changed the guard to compare the stored form and made an extra claim its key only if its path survives the twin rules (a path a chosen standard field already reads, a counter yielding to the extra, or a path an earlier kept extra reads is not a claim). The fix push (head `76291f3a`) closed the CR P1-1 but CR round 2 (G2-973-r2) found a P0-1 in the same area: a requested column (city) is lost when the planner infers `text` from `title` later, which main does not do. The CTO cut the scope (D-0925): `agent/src/llmPlanner/planner.ts` and `tests/trust-a2d2-parent-binds.test.ts` are restored to the main bytes (`d5f55ec9`), X5, X6 and the three fix-push cases leave with item 1, and item 1 returns in a NEW design whose must-pass cases are CR's six independent probes (`G2-973-r2.md`) plus its full-plan case WITH and WITHOUT an explicit `text` field. No new logic is in this PR.
- **Item 2 (P2-a, HoCR G2-972): `filter_place` joins the allowed raw removals.** `src/lib/agentMission/rawDelivery.ts`: the raw root enforces the place filter (`RAW_ROOT_ENFORCED_KINDS` holds `place`) and has done so since before A2b, so a row of another place leaves the file with `filter_place` while the written contract called that reason forbidden. The CTO took option (a) at the design check: `filter_place` is now an allowed raw removal (12 allowed) and the forbidden list is 16. The raw root is NOT touched. No new reason code and no new Arabic: `filter_place` is already a stored reason with its note in `finalize.ts` (never-touch file, read only).
- **Item 3 (P2-b): the A2b push-gate count.** `docs/diger-team/tasks/DT-20261227-trust-data/A2b.md`: 391 → 386 tests, because the new A2b file holds 11 tests, not the 16 of STEPS-A2b-v3.
- **Item 4 (CR G2-971 P2-1): SKIPPED.** PR 971 (A6b, head `3fb0a296`) is NOT merged into main (checked 2026-12-28 against `d5f55ec9`: `git log origin/main --oneline | grep -c "pull request #971"` = 0, and `3fb0a296` is not an ancestor of `origin/main`). `docs/diger-team/DT-20261121-audit-fx01a.md` is therefore untouched. This is the complete answer for that item, not a failure.
- **Step 8 of the plan (the optional A2a note about the forbidden count) was DROPPED by the CTO order.** `docs/diger-team/tasks/DT-20261227-trust-data/A2a.md` keeps its old sentence and is not in this diff.

## Effect, stated plainly

- Item 1: PARKED, so this PR changes nothing in the planner. The model still answers the same field map and the planner behaves exactly as on main `d5f55ec9`.
- Item 2: the written contract now tells the truth about what the code already does. The allowed set has NO runtime reader (the grep shows the module and four test files only), so no row is delivered, held, billed or shown differently: no delivery change, no bill change, no card change.
- Item 3: a doc line.
- Item 4: skipped.

## Fail-first

| Item | What I ran | On the base source | After the fix |
|---|---|---|---|
| 1 (PARKED) | `tests/trust-a2d2-parent-binds.test.ts` (X5/X6 and the fix-push cases) | **X5 red** (two `x_venue_name` columns), X6 green, 60 other tests green (1 failed / 60 passed) | 61 of 61 green on the parked head, then the CR case red on `76291f3a` (1 failed / 63 passed) → the whole item was cut (D-0925) and its tests left this PR |
| 2 | `tests/raw-delivery-contract.test.ts` | **2 red** (the allowed-set equality and the reason-set row), the 26-reason inventory test green (2 failed / 1 passed) | 3 of 3 green |

## The parked work (item 1), for the record only

Not shipped. These lines describe what was tried on the two parked heads, so the next design starts from the facts, not from zero.

- **CR G2-973 P1-1 (closed on `76291f3a`, then cut):** extras `venue→label` (the title path) then `x_venue→city`: the first claimed the key `x_venue`, `withoutTwinPaths` later dropped it as a twin of the title, and the city path was already rejected, so the city column was lost (the base keeps it). The parked fix made an extra claim its key only if it would survive the twin rules: a path a chosen standard field already reads (a counter yields to the extra) or a path an earlier kept extra reads is not a claim. `withoutTwinPaths` and `extraKeyStem` were untouched.
- **CR G2-973 r2 P0-1 (why item 1 is parked):** with the fake planner of `tests/trust-a2d2-parent-binds.test.ts`, five rows with a `city` value and extras `venue→title, x_venue→city` with `required_columns:["x_venue"]`: main keeps `x_venue` (required, sample `القاهرة`), the parked heads lose the column and its sample value, because only explicit standard paths are known when the title claims `x_venue`, and the later inference of `text` from `title` drops the title extra as a duplicate. The fix criterion for the next design: retain candidate paths until explicit AND inferred standard fields are known, then select the first surviving path per key, keeping counter priority and the direct `checkFieldMap` behaviour.
- **Mutants** (each reverted right after, on the parked heads): MU1 (the old guard back, `x.key === key`) → X5 red; MU3 (the twin-rule path claim dropped) → the CR case red.

## Push gate (the shipped PR)

All under `flock /srv/diger-team/shared/heavy.lock` with `NODE_OPTIONS=--max-old-space-size=4096` and `--maxWorkers=1`:

- the 11 named files of §4: **11 files, 262 tests, 0 failed** (the same 11 files on the base `d5f55ec9`: 11 files, 262 tests, 0 failed; the count is back to the baseline because X5, X6 and the three fix-push cases left with item 1).
- root `tsc --noEmit -p .`: exit 0.
- `npm run agent:typecheck`: exit 0.
- no local full vitest (GitHub CI is the proof, D-0193 (2)).

## Honest limits

1. No real-model replay and no paid call. Item 1 is PARKED, so this PR changes no planner behaviour at all. Item 2 changes a written list with no runtime reader; items 3 and 4 are doc lines. The CTO and the planner agree no D-0202 run is needed.
2. Item 2 keeps the raw root as it is: a row of another place is removed from the raw file, not marked. That is the behaviour of the code since before A2b and the CTO's choice (a). If the raw root should MARK the place instead, the delivered count and the charge basis move, and that is money work for the Lead Architect under a new order.
3. Item 4 is not done: the audit document still describes the old privacy rule until PR 971 (A6b) is on main.
4. Item 1 is not done: the duplicate-extra guard still compares the bare stem on main, so two extras that clean to the same stem can still become the same column key, and the distinct pair `a→label` + `x_x_a→city` still loses the second key. A new design (Lead Architect or Technical Planner) must fix it without losing a requested column when `text` is inferred from `title`.
5. No price, price-input, hold, settlement, yield, ledger, `billableRows`, `missionPricing`, `finalize.ts` or SQL file is in this diff. `src/lib/agentMission/text.ts` is not touched.
6. The 26 stored reasons and their Arabic notes in `finalize.ts` are unchanged.
