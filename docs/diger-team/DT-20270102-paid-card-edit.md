# DT-20270102-paid-card-edit, PR 1: the worker

**Problem.** The row count of a paid company card can be changed before approval. The schedule saved for the card still describes the old count, so after approval the worker does not search. The customer was told the source gave nothing, which was not true.

**Change.**

- The card and its saved schedule do not match, and nothing was received: the mission ends as failed, with the "our fault" message. The hold is returned whole and nothing is charged or searched.
- Rows were already received, and the saved schedule cannot be read after a restart: the rows are delivered and charged as before, with the partial-delivery notice. A customer who received rows is never told the request failed.
- A card that matches its schedule runs exactly as before: same price, hold, schedule and sends.
- The fingerprint of a card now has one home, `src/lib/agentMission/fundedScope.ts`.

**Not in this PR.** An edited card still does not search. PR 2 (the site) makes the edit keep a matching schedule.

**Files.** `src/lib/agentMission/fundedScope.ts` (new), `agent/src/runMission.ts`, `tests/treg-company-admission.test.ts` (5 new cases).

**Rollback.** Revert the commit. No data, price or migration is involved.
