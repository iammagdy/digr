# DT-20270102-replaced-source-price: a replacing source brings its own evidence

## Problem

When the planner's first source gives a sample with no matching row, the second source takes its place. The stored match evidence (rows judged, rows matching) still counted the dropped source's rows, so it described a source the plan does not use. The card price and the off-topic line read that evidence.

## Behaviour

- The second source replaces the first: the stored evidence is the second source's own, over every page of it that was judged.
- The second source has no judged row of its own (judging failed on all its pages): the evidence stays as it was. It is never emptied.
- The first source had at least one matching row, there is no second source, or the step reads an account timeline: no change.
- A step read per parent item follows the same rules.
- The off-topic line and the price of the "take what exists" option follow the stored evidence.
- The "found only a few" scarcity rule reads the stored evidence, so a request that was asked only because of the dropped rows can now get the card.
- The calls sent and every paging decision are unchanged: they still read the totals.

Cards stored before this change keep their old counts until they are planned again.

## Code and tests

- `agent/src/llmPlanner/planner.ts`: the totals are remembered just before the second source is judged and taken off when it replaces the first.
- `tests/dt-20270102-replaced-source-price.test.ts`
