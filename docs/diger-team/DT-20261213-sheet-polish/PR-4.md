# DT-20261213-sheet-polish PR-4: Card Text (B1, B2, B3, Circles, Wording, Unserved)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-sheet-polish/PLAN-v2.md` (§ PR-4) + CTO folds (`P1-1`, `P1-2`, `P2`).

## Changes
- `src/lib/agentMission/zeroMatch.ts`: reworded `ZERO_MATCH_REPLAN_AR` to state plainly that no matching results were found.
- `src/lib/agentMission/customerView.ts`: added `STOPPED_PLAN_STEP_TITLES_AR`; when `!planned` on `unserved`/`failed`/`cancelled`, replaces the stopped step's title ONLY when `stopStepOf(events)` is non-null (`P1-1`, keeping cancelled/unmarked cards neutral) and splices trailing unexecuted `waiting` steps (`steps.splice(stopAt)`).
- `src/components/mission/AgentMissionCard.tsx`:
  - **B2**: gated `خطتك جاهزة · هتستلم إيه`, `agent-caveats`, and `agent-details` on `!zeroMatch` (P2 accepted as-is: zero-match card hides the sample fold too).
  - **B1**: added `promisedAr` so unknown/zero totals omit `من ٠` and `المطلوب` and use `"نجمع نتائج طلبك"` in the sr-only line.
  - **U-a**: opened `<details data-testid="agent-panel">` when `v.live || v.phase === "unserved" || v.phase === "failed"`.
  - **P2 (U-b)**: kept `onRetry` gated on a non-empty `answer.requestText` so retry never wipes typed input.
- `tests/dt-20261212-plan-card-parts.test.ts` & `tests/dt-20261212-bushehr-pr3-card.test.tsx`: updated `A-T1..A-T3`, `A-T6` (`P1-2`), failure-card state expectations, and added `B1`, `B3`, `P1-1`, `U`, and `P3-2`/`P3-3` checks.
