# DT-20261209-card-honesty

- **Task:** `DT-20261209-card-honesty` — ensure the pre-approval card reports every dropped delivering step and only lists gap conditions the customer actually asked for.
- **Changes:** Added `agent/src/llmPlanner/cardHonesty.ts` (`droppedStepsOf`, `stepConditionsOf`, `askedNotCarried`, `STEP_UNREAD_REASON_AR`) and wired it into `agent/src/llmPlanner/planner.ts` at the `disclosed` and gap-note sites, without touching pricing, settlement, or `misfit()`.
- **Gate:** Code Reviewer Gate 1 r1 GREEN (0 P0); clean apply onto `main` (`22caf683`) with 0 conflicts.
- **Tests:** `tests/dt-20261209-card-honesty.test.ts` (14 tests) plus the 67-suite planner/card/design-guard gate.
