# DT-20261213-sheet-next PR-6: the writer of `counts.planning_stop`

Plan: PLAN-v3.md (sha256 4a2fb53800893ea8774952f56153ec9e6ede7a46ffcaae8d037707b80b5ea964), Gate 1 GREEN (CR-G1.md O-SN-G1c). Non-money, planner "brain" files. Base main f01a6146.

## What changed
- NEW `agent/src/llmPlanner/planningStop.ts`: pure `planningStopOf({detail, priceMarked, probes})` and `planStopCounts`.
- `agent/src/llmPlanner/run.ts`: counts this run's own probes and the price progress line; returns `stopStep` only for a terminal `cannot`.
- `agent/src/runMission.ts`: the ONE terminal `result` event of the `cannot` branch carries `counts: {planning_stop: n}` when `stopStep` exists.
- NEW `tests/dt-20261213-sheet-next3-planning-stop.test.ts` (33 tests = the plan's 28 + 5 folded counter-cases).
- Not touched: `planner.ts`, `customerView.ts`, `prompts.ts`, any NEVER-TOUCH file. No customer string added.

## Rule
`understand_failed: <x>` (x not `refused`) -> 1. `no_step_served` -> 4 if the price line was written, else 3 if a probe ran, else 2. Everything else (`model_cannot`, `ask_refused`, `handed_over`, `funded_*`, `too_many_questions`, `count_unconfirmed`, `refused`, any unknown word) -> no mark: the card keeps today's generic line byte for byte.

## Folded from CR-G1 (P2)
1. M11 counter-case: unknown `no_*` codes (`no_something_new`, `no_step_served_later`, `no_`) -> null, pure table + through `runLlmPlanning` + through `runPlanning` (event has no `planning_stop`, sentence unchanged). M11 now red (4 tests).
2. Wording: step 3's title also covers "a sample was read, nothing matched, no widening route"; a funded-probe-only read counts `probes=0` -> step 2.
3. `understand_failed: no answer` (a transient model failure) marks step 1.
4. Real-cause read and live 5/5 stay with CTO/QA (A.7).

## Honest limits
- Unmarked: `model_cannot`, `ask_refused`, `refused`, `handed_over`, `funded_*`, `too_many_questions`, `count_unconfirmed`, crashes (`endPlanningUnserved`).
- Step 2 means "no probe in this run"; a future source read that bypasses `probe` needs the mapping revisited (mutant M5 is the tripwire).
- The end line (#836) shows only for summary-less ends; `cannot` always has a summary, so this PR fixes the steps panel, not the end line.

## Gate (D-0274)
- root `tsc --noEmit` rc=0; `npm run agent:typecheck` rc=0.
- `vitest related` (planningStop.ts, run.ts, runMission.ts, the new test): 216 files, 3792 passed, 1 skipped, 0 failed.
- Fail-first: the new file with the module absent fails to load (no tests run); with source applied 33/33.

## Mutants (new test file, failed-test counts)
| M | mutation | red |
|---|---|---|
| M1 | probes mapping swapped 3<->2 | 4 |
| M2 | priceMarked ignored | 3 |
| M3 | `understand_failed: refused` marked | 2 |
| M4 | every other word marked 2 | 13 |
| M5 | probe counter removed | 1 |
| M6 | stopStep for any non-question kind | 1 |
| M7 | runMission drops counts | 5 |
| M8 | any count marks the price | 1 |
| M9 | priceMarked never set | 1 |
| M11 | `startsWith("no_")` | 4 |

## Real-model run (D-0202), real planner via `runLlmPlanning`, provider pages = catalog examples (zero provider spend)
See the PR comment / CTO report for the 5-run table. Rule check: each mark equals the rule for that run's own detail code.

## Rollback
Revert the PR (the reader ignores a missing key).
