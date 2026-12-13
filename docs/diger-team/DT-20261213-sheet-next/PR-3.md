# DT-20261213-sheet-next PR-3: unserved/failed banner says why

## What changed
- `src/lib/agentMission/customerView.ts`: `endLineOf` takes an optional `stopReasonAr`. For `unserved`/`failed` with no `summary_ar`, no plan stages and a planner stop mark (`stopStepOf(events) !== null`), the banner appends one of the four fixed `STOPPED_PLAN_STEP_TITLES_AR` after a colon. Otherwise the generic sentence is unchanged. No reason is ever invented.
- `AgentMissionCard.tsx` and `text.ts` untouched.

## Tests
`tests/dt-20261213-sheet-next-endline.test.ts` (13 tests): exact sentence for stops 1-4 on unserved and failed; COUNTER-1 summary wins; COUNTER-2 no mark; COUNTER-3 plan stages present; COUNTER-4 mark older than the last answer; COUNTER-5 done/partial unchanged. Every line passes `checkCustomerText`.
Fail-first on main source: 9 of 13 failed.

## Mutants (each turns at least one test red)
| Mutant | Failed tests |
|---|---|
| M1 drop `!hasPlanStages` | 2 |
| M2 drop phase check | 1 |
| M3 reason before summary | 1 |
| M4 index `stoppedAt` not `-1` | 8 |
| M5 failed reuses unserved template | 4 |

## NEVER-TOUCH check
No change to approval, price, holdLimit, text/eventText, package.json, migrations or money tests.

## Rollback
Revert the PR (pure customer text, no data).

## Out of scope
Money lines, retry flow, step titles, `summary_ar` generation. Real-LLM 5/5 flow gate (D-0202) runs before merge.
