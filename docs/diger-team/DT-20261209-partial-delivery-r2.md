# DT-20261209-partial-delivery-r2

## Cause
After partial or full delivery, the mission result card showed what was delivered and how many points were charged, but did not repeat the parts the plan had left out (`unserved_steps`) and why. Customers who approved a partial plan had to look back at the pre-approval card or could not tell at a glance why a requested part was missing from the delivered files.

## Fix
1. Added `unservedResultLineAr` in `src/lib/agentMission/plan.ts` (format: `لم نتمكّن من جلب: «${what_ar}» — السبب: ${reason_ar}.`, MSA wording per CTO D-0523) and emitted `unserved_result_ar` on `customerPlanView` when `plan.unserved_steps` is non-empty (absent otherwise, keeping plans without unserved steps byte-identical).
2. Mapped `plan.unserved_result_ar` through `dedupeNearIdentical` and `guardViewText` onto `CustomerMissionView.unservedResultAr` in `src/lib/agentMission/customerView.ts` without touching `resultLinesAr` or any money/settlement calculation.
3. Rendered the `data-testid="agent-unserved-result"` note block on finished (`done` / `partial`) cards in `src/components/mission/AgentMissionCard.tsx`, guarded by `(v.unservedResultAr?.length ?? 0) > 0`.
4. Added unit and card-rendering tests in `tests/dt-20261209-result-unserved.test.ts` and `tests/llm-first-planner.test.ts`, including pins for running-phase omission, deduplication of identical parts, and `guardViewText` stripping Latin text.

## Scope & Known Limits
- Applies to missions planned after this change ships (stored `plan_public.unserved_result_ar`); older missions without `unserved_result_ar` render no block and do not crash.
- Drawn on `done` and `partial` result cards only; `unserved` missions already show the reason as the end sentence, and completion emails / orders page / methodology files are untouched.
