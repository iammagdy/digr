# DT-20270102-main-source-first

**Problem.** A source that takes a page number but names no next page was read on only after every web search. When the web searches spent money on rows that were not accepted, the next cheap page of the main source was refused, and the customer was told the source had no more results.

**Change.**
- In a job with one stage, before the first web search, the sources already read are read on, one page at a time, while a page costs no more than one web search credit, still adds an accepted row, and the stage has read fewer than 25 pages.
- Pages beyond 25 wait for the last round, after the web searches.
- A stop because of money is recorded as the budget stop, never as the source running out.

**After a restart.** Positions and the page count come from the job's log. No page is bought twice.

**Trade-off.**
- Worst case against today: where the web would have filled the count, the main source is read on first, up to the stage's 25th page. That is at most 24 more calls, each at most one web credit, for the same rows (fake cases: 25 calls instead of 2 for 40 rows, 35 instead of 11 for 300 rows).

**Left as it was.** Price, hold, charge per delivered row, points and every spend limit. Jobs with more than one stage (their reads keep today's order), named sources, funded schedules, contact steps and free-route cards.

**Files.** `agent/src/engine/run.ts`, `tests/dt-20270102-main-source-first.test.ts` (new), `tests/dt-20270101-engine-offset.test.ts` (one expectation: a call-budget refusal is the budget stop).

**Rollback.** Revert the commit. No price or migration is involved.
