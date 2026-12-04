# DT-20261204-free-route-followup (D-0458)

Follow-up to PR `#773` (`DT-20261204-free-route-price`) on branch `team/DT-20261204-free-route-followup`.

## Part A — Lead Architect (money & approval)
- Paid-only stages (`paid_sources.paid_only === true`) no longer require `paid_consent` and are never treated as pending by `pendingPaidStages` (`src/lib/agentMission/plan.ts`).
- `agent/src/llmPlanner/planner.ts` stopped writing `paid_consent` on paid-only stages; `customerActions.ts` refuses `previewPaidSourcesForCustomer` on paid-only stages.
- Stored plans from before D-0458 approve without a tap; added `tests/dt-20261204-free-route-followup-money.test.ts` and `tests/fixtures/free-route-followup/paid-only-plans.json`.

## Part B — Senior Developer (planner note by stored cause)
- Split the paid-only plan note in `src/lib/agentMission/paidSourcesCopy.ts` and `src/lib/agentMission/plan.ts` into `FREE_ROUTE_COST_UNPROVEN_AR` (`cost_unproven`) and `FREE_ROUTE_EMPTY_AR` (`free_empty`).
- Added display-only `paid_reason?: "cost_unproven" | "free_empty"` to `PricedStage` (`src/lib/agentMission/plan.ts`), never read by price, approval, edits, or settlement.
- Recorded empty documented-free probes in `probeStep` (`trace.emptyFreeIds`) -> `BuiltStep.freeEmpty` -> `paidReasonOf(b, catalog)` in `agent/src/llmPlanner/planner.ts`, emitting one note per stored cause (cost first), and none when no free source was involved.
- Added planner tests S6–S10 in `tests/dt-20261204-free-route-price-planner.test.ts` and updated `tests/dt-20261204-free-route-price-money.test.ts` (`bare`).

## Part C — Skipped by CTO decision
- Skipped after D-0458 (paid-only stages never write `"pending"`).
