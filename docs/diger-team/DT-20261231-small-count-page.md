# DT-20261231-small-count-page, PR 1

**Problem.** A customer asks for a few rows (1 to 10). The tool reads a full page at a time, and that first page costs more than the run may spend. The call is refused and the customer gets nothing. Nothing is charged.

**Change.** When the first call of a card is above the money the run may spend, the run asks for a smaller page that fits. Every other card runs exactly as before.

- The size is written on the run's own copy. The stored card, its price and its hold do not change.
- A page of at least ten rows is preferred, so rows that were delivered before, or do not match, do not leave the customer with nothing.
- When companies are followed by people, both steps get a share.

**Left as it was.**

- A card that starts on a later page: a smaller page there would skip or repeat rows.
- A saved card whose next-page key is the size itself.
- Replies, catalog paging and funded recipes: another rule sets their page.

**Files.** `agent/src/engine/pageFit.ts`, `agent/src/runMission.ts` (one line), `src/lib/treg/fitPage.ts`, `tests/dt-20261231-small-count-page.test.ts` (24 cases).

**Rollback.** Revert the commit. No data, price or migration is involved.
