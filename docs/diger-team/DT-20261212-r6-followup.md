# DT-20261212-r6-followup (F-B1, Case B)

- **Cause:** `validateAndPricePlan` in `src/lib/agentMission/plan.ts` only read `lookup.confirmedUnavailable` inside `if (missingAsks.length > 0)`, so an independent unavailable part (matching no missing per-parent ask) was never added to `unserved_steps` and never shown on the plan card.
- **Fix:** Emit every unmatched `confirmedUnavailable` part (excluding empty strings and the generic fallback label `جزء من طلبك`) as an `unserved_steps` entry with `unavailable: true`, no stage, and no price, so `unservedStepLineAr` renders «لم تُضَف إلى الخطة …» on the card.
- **Scope:** `src/lib/agentMission/plan.ts`, `tests/dt-20261212-r6-followup.test.ts`, and this doc.
