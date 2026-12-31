# DT-20261230-required-cursor-dropped

The planner supplies a starting value for 36 tools. Four unavailable tools and one held tool remain unavailable. A value the customer gave, such as a Facebook page or an advertiser id, is sent exactly as given.

## What changes for the customer

The planner supplies a starting value for 36 tools. Four unavailable tools and one held tool remain unavailable. A Facebook page is used only when the customer gives it, as that exact address, in one call. The other ordinary inputs keep the customer's own value and are not advanced. A brand screenshot whose page was omitted no longer sends that page. A Bilibili user dynamic still continues from the offset the answer returns. A size the customer names on the default field is kept, and the price covers that size. Naming a different paging field keeps today's price. Tools that need a real continuation token are not offered as a first call. Prices, holds, and caps are unchanged.

## Release condition

The local commit stays unpushed until the held-card change is on main. After that, rebase, repeat the gate, and open one draft pull request. No merge in this change.

## Rollback

Revert all ten edited files, including tests/dt-20261230-held-card-guard.test.ts, data/capabilities/registry.json, and tests/helpers/catalogInputSchema.ts, and delete `src/lib/treg/pagingRole.ts`, `tests/dt-20261230-required-cursor.test.ts`, and this note. The generated registry changes by one line. No catalog, hold, price, or cap data changes, so nothing stored has to be repaired.
