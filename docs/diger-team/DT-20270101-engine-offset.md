# DT-20270101-engine-offset

**Problem.** Some tools take a page number or an offset but never name the next page in their answer. The run read the first page and stopped, so a customer who asked for 100 rows could get only the first page, although the source had more.

**Change.** When such a tool gives a full page and names no next one, the run works out the next position itself and reads on.

- These extra pages are read in one last round, after everything the run did before. They can only add rows.
- An extra page is read only while the rows the customer is charged for cover it. Rows that are not charged, such as a person who is not a decision maker or a company that may be a copy, do not count.
- A short page, a repeated page, a "no more" answer or the tool's own highest position ends it.
- A size limit is never used as a position.

**After a restart.** A job that was stopped and resumed does not ask again for a company whose people search had already come back empty, and a second try that had started is finished.

**Left as it was.** Card, price, hold and charge rules. Replies, catalog paging and funded recipes. Tools that name their next page, with one exception: when a full page names none, one more page may be read.

**Files.** `agent/src/engine/nextPosition.ts` (new), `agent/src/engine/run.ts`, `agent/src/runMission.ts`, `agent/src/items/ingest.ts`, `agent/src/items/itemStore.ts`, `data/treg/adapter_contracts.json`, `tests/dt-20270101-engine-offset.test.ts` (new), `tests/dt-20261231-size-not-cursor.test.ts` (two expectations: two tools now read their second page).

**Rollback.** Revert the commit. No price or migration is involved.
