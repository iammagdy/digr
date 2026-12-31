# DT-20261230-edit-count-price: a count edit costs what a new card at that count costs

## The change

For some tools the price per row depends on how many rows are asked for (a fee, a block size, a minimum, a fixed sent size, or a page price). A card saved one cost per row, and a count edit reused it at the new count.

- One rule, read from the tool's bill (`costFollowsRows` in `src/lib/modelPlanner/pricing.ts`): no tool ids, no new mark in the price files.
- A stage of such a tool now stores what its cost is made of (`quote_floor`), and a count edit recomputes it. The writer and the reader use the same test (`keepsQuoteBasis`).
- A re-synced price keeps the declared floor mark (`src/lib/treg/priceSync.ts`).
- No fresh price, menu or price revision changes.

This affects 82 tools that stored no basis before.

## Customer effect

| Case | Before | After |
|---|---|---|
| Count edit up, new card | Dearer than a new card, or wrongly refused | Same as a new card |
| Count edit down, new card | Cheaper than a new card | Same as a new card |
| Smaller offer to fit the balance | Could be priced below a new card | Same as a new card, or no offer when nothing fits |
| Card saved before the release, count changed, on an affected tool | Wrong price | Refused with the line below |
| Card saved before the release, no count change | Edits normally | Edits normally |
| New card, service pages, menu | No change | No change |

The refusal line (the card stays valid at its own count):

> حدّثنا حساب السعر بعد تجهيز هذه الخطة، فلا يمكن تغيير العدد فيها. يمكنك اعتمادها كما هي، أو الضغط على «اكتب الطلب من جديد» وإرساله بالعدد الذي تريده.

On fee, block and sealed-row tools a trial sample below one page is no longer offered; the customer sees top-up.

## Release

The agent goes live first (it writes the basis), the website minutes later (it reads it). In between, an edit behaves as before.

### Release checks (CTO)

The affected tools are those where `costFollowsRows` is true and the id is not already in `QUOTE_FLOOR_IDS` (82 tools). Two counts, both must be 0:

1. **Open cards:** missions in `plan_ready` with a stage on an affected tool.
2. **Paid samples:** missions in `completed` whose plan has a sample `price_pin`, whose stage is on an affected tool without `quote_floor`, and whose rest was not continued. An old sample like this cannot be continued after the release: nothing more is held or charged, and the sample stays delivered.

Run both counts four times: right before the merge, after the agent deploy, after the web deploy, and once more the next day.

- Not 0 before the merge: no merge until CTO decides that customer's case.
- Not 0 after a deploy: the web and the agent roll back together, or CTO settles that one customer.

## Rollback

Roll back the web first, or the web and the agent together. **Never the agent alone:** with the new web and the old agent, a new card on an affected tool cannot change its count (it can still be approved, or the request written again). No charge differs from the shown card in either case.

There is no database or data change. An older reader ignores the stored basis on tools without a declared floor mark.
