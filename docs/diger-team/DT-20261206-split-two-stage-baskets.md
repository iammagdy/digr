# DT-20261206-split-two-stage-baskets (Tier A, D-0483 / D-0484)

Base: main `e0d12831`. Code commit `dff8b70b` (tree `897354e1`), written by Lead Architect.

## Why
A request with several items, where one item needs two stages (for example places then reviews), was priced as one basket that the settlement contract cannot charge exactly. A card for it must not be published, saved, edited or approved.

## What changes
- The blocked basket is: several items (two or more root trees that deliver) where at least one item has two or more stages; a malformed plan (empty or duplicate key, missing parent, cycle) is blocked at any size. The rule lives in the new `src/lib/agentMission/basketShape.ts` (`shapeOf`, `isSplitBasket`).
- No card, no hold: every writer that would publish a ready plan (the recovery card, the planner card and the agent path in `agent/src/runMission.ts`) ends the mission `unserved` with `plan: null`, 0 charge, and the Designer's approved line: «ما قدرناش نجهّز خطة للأجزاء مع بعض. لم يُخصم منك شيء. ابعت كل جزء في رسالة لوحده.» There is no question and no button.
- Fences: `approveForCustomer` (before stale-social, version, price, cap and wallet), `approveMissionOnce` (before the cap check, which also covers the admin actions) and `lifecycle.approveMission` (before any RPC) refuse a blocked basket as `plan_changed`. `editPlanForCustomer` and `smallerVersionForCustomer` refuse it with 409, row unchanged. `saveReadyPlan` throws as defense behind the callers' fences.
- Counters are byte-identical: a one-item card, two one-stage items, and a non-split card at all three worker writers keep the same plan and price.
- The pick path (a closed question to start with one item) is deferred and not in this PR.

## Files (6)
`agent/src/runMission.ts`, `src/lib/agentMission/approval.ts`, `src/lib/agentMission/basketShape.ts` (new), `src/lib/agentMission/customerActions.ts`, `src/lib/agentMission/lifecycle.ts`, `tests/dt-20261206-split-two-stage-baskets.test.ts` (new, 34 tests). Not touched: price.ts, plan.ts, planner.ts, run.ts, SQL, existing test expectations.

## Evidence (Lead Architect, on the code tree `897354e1`)
- Root tsc 0; agent tsc 0.
- vitest related on the 6 files: 583 / 583 files, 9,829 passed, 47 expected fail, 0 failed.
- Fail-first on the previous base: 8 failed / 26 passed.
- Mutants: 16 run, 15 killed, 1 equivalent (the private `saveReadyPlan` throw, behind two fences).
