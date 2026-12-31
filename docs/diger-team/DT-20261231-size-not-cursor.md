# DT-20261231-size-not-cursor

An optional page size was used as the next-page key and then dropped, so a source was not asked for the rows one call needs.

## What changes for the customer

A call asks for the rows that stage still needs, and it does not ask for a bigger page when the next page is really reachable and the tool is billed per row with no fee per call.
A call that already starts on page 2 or later keeps that source's own page size, because a different size would start at other rows.
A card approved before this change is also sized when it runs, except where its next-page key is the size.
A size already saved on the card is left as saved.
If a sized first page is refused, the same call is asked at once without the size, and after that the stage behaves as it does today.
A sized call holds no more than the same call without the size, and after a repeat without the size succeeds the rest of that stage asks without the size.
An answer that repeats the position just sent ends the stream, and a page-numbered tool stops after a refused size.

The card, the hold, and the stored plan do not change.

## Known limits

Two leftovers have no code: a failure that happens only because a size was sent, and a refusal that is billed.

A tool that pages can keep buying while few rows fit, bounded by the mission budget, the same rule as today.

## Rollback

Revert the seven edited files and delete `agent/src/engine/pageFit.ts`, `data/treg/page_bounds.json`, `src/lib/treg/fitPage.ts`, `tests/dt-20261231-size-not-cursor.test.ts`, and this note. No catalog, hold, price, or cap data changes, so nothing stored has to be repaired.
