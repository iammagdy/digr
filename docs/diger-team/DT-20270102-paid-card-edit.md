# DT-20270102-paid-card-edit

## PR 1: the worker

**Problem.** The row count of a paid company card can be changed before approval. The schedule saved for the card still describes the old count, so after approval the worker does not search. The customer was told the source gave nothing, which was not true.

**Change.**

- The card and its saved schedule do not match, and nothing was received: the mission ends as failed, with the "our fault" message. The hold is returned whole and nothing is charged or searched.
- Rows were already received, and the saved schedule cannot be read after a restart: the rows are delivered and charged as before, with the partial-delivery notice. A customer who received rows is never told the request failed.
- A card that matches its schedule runs exactly as before: same price, hold, schedule and sends.
- The fingerprint of a card now has one home, `src/lib/agentMission/fundedScope.ts`.

**Not in this PR.** An edited card still does not search. PR 2 (the site) makes the edit keep a matching schedule.

**Files.** `src/lib/agentMission/fundedScope.ts` (new), `agent/src/runMission.ts`, `tests/treg-company-admission.test.ts` (5 new cases).

**Rollback.** Revert the commit. No data, price or migration is involved.

## PR 2: the site

**Problem.** Editing the row count of a paid company card changed the card but not its saved schedule, so the edited card could not be searched.

**Change.**

- A count edit now works out the schedule for the new count by the planner's own rule (page size and pages), prices the card from it, and saves the schedule with the card. The search then runs at the price the edited card showed, and only delivered rows are charged.
- A count that the schedule cannot carry is refused at the edit, and the card stays as it was.
- A card that does not match its saved schedule is refused at edit, price preview, smaller version and approval, before anything is held.
- When the saved schedule cannot be read for a moment, the customer is asked to try again.
- The server saves a new schedule only for its own change of a card that already matched one, and never when the search filters differ from the planned ones.
- A paid company card offers no trial sample. The smaller version stays.
- A paid company card edited before this change went live does not match its schedule, so it has to be requested again.
- An unedited card keeps the same price, hold, schedule and sends. A card with no paid stage reads and writes no schedule.

**Not in this PR.** The admin approval paths are not changed.

**Files.** `src/lib/agentMission/fundedScope.ts`, `planEdit.ts`, `customerActions.ts`, `overLimit.ts`, `tests/treg-company-admission.test.ts` (21 -> 22 new cases; the last one checks that the stage filters are part of the card digest), and this note.

**Rollback.** Revert the commit. Edits made after that behave as before. No data, price or migration is involved.
