# DT-20261212-r6-followup (F-A1, F-A2, F-B1)

## Case A — Largest funded count offer (F-A1 + F-A2, D-0539)
- **Cause:** When the funded company route's reserve exceeded the customer's balance or job points cap, it ended the request (`funded_wallet_or_cap`) instead of offering the largest count that fits.
- **Fix:**
  - `src/lib/fundedFit.ts`: pure helper (`fundedPriceOf`, `fundedFits`, `largestFundedRows`) sharing the funded route's 4 money conditions.
  - `agent/src/llmPlanner/planner.ts`, `agent/src/llmPlanner/run.ts`, `src/lib/agentMission/countEvidence.ts`: offers the largest funded count as a code-built `CountAsk` with `replaces` (0 sends, 0 hold), refuses honestly when 0 rows fit (`FUNDED_NO_FIT_AR` / `FUNDED_BALANCE_UNREAD_AR`), and in `numbersBeyondCount` explains only the replaced count after confirmation (accepted edge: an invalid number typed after the offer is asked again then handed over by Rule 2, 0 money moved).

## Case B — Unmatched `confirmedUnavailable` on old-path card (F-B1)
- **Cause:** `validateAndPricePlan` in `src/lib/agentMission/plan.ts` only read `lookup.confirmedUnavailable` inside `if (missingAsks.length > 0)`, so an independent unavailable part (matching no missing per-parent ask) was never added to `unserved_steps` and never shown on the plan card.
- **Fix:** Emit every unmatched `confirmedUnavailable` part (excluding empty strings and the generic fallback label `جزء من طلبك`) as an `unserved_steps` entry with `unavailable: true`, no stage, and no price, so `unservedStepLineAr` renders «لم تُضَف إلى الخطة …» on the card.
- **Scope:** `src/lib/agentMission/plan.ts`, `tests/dt-20261212-r6-followup.test.ts`, and this doc.
