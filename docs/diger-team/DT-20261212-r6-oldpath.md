# DT-20261212-r6-oldpath

## Cause
1. On the old (non-LLM) planning path, a part of the request that the customer was told is unavailable was dropped silently: the finished plan did not carry the "we cannot fetch this part" lines, and in some cases the whole request was refused instead of serving the possible part.
2. The provider's reverse-email lookup is billed on a miss as well as on a hit, and the provider's credit moved from 0.24 USD to 0.30 USD. The catalog still priced the old way, so an estimate and its hold could be lower than the real cost.

## Fix
1. **Unavailable part on the old path (Tasks 1 and 2, Gate 1 r2 P0-1).** A confirmed unavailable part is recorded before validation and pricing. The finished plan carries its lines outside the priced basket, and money stays the price of the possible part only.
2. **Companies-only recovery (D-0537).** `agent/src/companyPeopleRecovery.ts` accepts a valid over-limit preview exactly as the general recovery does. Direct approval of that preview stays locked (no quote, no hold), and the smaller offer and an edit within the limit work. The selected source and its conditions note are kept, including the allowed retry without the note.
3. **Handover and bounded refusal (Task 3, Senior Developer).** The planner is told which parts are unavailable, and a whole-request refusal happens only when nothing can be served.
4. **Price corrections (Task 4 and amendment 1).** Catalog price revision 4 corrects the reverse-email lookup to a per-call price that includes billed misses, and the 12 rows of the same provider to the 0.30 USD credit. The corrections are data in `data/treg/declared_price_corrections.json`, applied by `src/lib/treg/catalog.ts` with the same `was`/`now` check as the older inline entries (a snapshot with a surprise throws).
5. **Scoped re-quote (Gate 1 r2 P0-2).** A card priced under an older revision is re-quoted at approval only when it depends on an endpoint whose price changed in revision 4 (`src/lib/agentMission/catalogPriceGuard.ts`).

## Guard updates (re-pins)
Flags-off digests were re-pinned ONLY where the intended price change explains the difference. The stored plan price carries `pricedUnder` 4 instead of 3. With that one stamp set back to 3, every old pin matches.

| Suite | World | Section | Cause |
|---|---|---|---|
| flags-off-byte-identical | x_posts_300 | mission | `pricedUnder` 3 → 4 |
| flags-off-byte-identical | g4_live_world | mission | `pricedUnder` 3 → 4 |
| flags-off-byte-identical | g4_full_world | mission | `pricedUnder` 3 → 4 |
| flags-off-byte-identical | g1_electromechanical | mission | `pricedUnder` 3 → 4 |
| flags-off-byte-identical | g2_petroleum | mission | `pricedUnder` 3 → 4 |
| stage3-flags-off | g1 | plan | `pricedUnder` 3 → 4 |
| stage3-flags-off | g2 | plan | `pricedUnder` 3 → 4 |
| stage3-flags-off | live_7539_words | plan | `pricedUnder` 3 → 4 |

Workbook, rows, plan views, notices, events, provider calls and ledger are byte-identical in every world. The design-guards allow-list is unchanged: the provider ids moved to data instead of growing the list.

## Scope & Known Limits
- New prices apply to plans priced after the change. A stored plan priced under revision 3 is re-quoted at approval only when it uses a changed endpoint.
- The customer still pays only for delivered rows. A billed miss is covered by the estimate and the hold, not added to the customer's charge.
