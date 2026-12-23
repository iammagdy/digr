# OPS-TREG-price-rev15 (Tier A, DataForSEO per-result prices, D-0796)

Revision 15 of the TREG price sync: **22 DataForSEO ids move from a flat price per call to a price per delivered record** (`unit` `record`, `usd` per record, plus a fixed `call_fee_usd` and a sealed page). Option A' of `DT-20261223-DFS-PER-RESULT/PLAN.md` (Megz: default page 10 items). It is on `main` b489a400. No paid call was made (DIGER-TRUTH 8.4), no production access, no SQL write.
Plan HoCR Gate 1: GREEN (0 P0, 0 P1, 6 P2), all six folded below.

Change: `data/treg/price_sync.json` revision 14 → 15, **855 entries (count unchanged; 22 entries rewritten in place)**; `src/lib/treg/priceRev.ts` `CATALOG_PRICE_REV` 15 with the matching `PRICE_SYNC_SHA256`; `src/lib/treg/billRows.ts` one rule (below).
NOT edited: `gateway.ts`, `webGateway.ts`, `bounds.ts` (`MAX_SINGLE_OPERATION_USD` stays 1), `pricing.ts`, `missionPricing.ts`, `price.ts`, `finalPrice.ts`, settlement/ledger, `finalize.ts`, `stage4/**`, `catalog.ts`, `priceSyncFile.ts`, `check-price-sync.ts`, any migration, `data/capabilities/registry.json` (`build-registry.ts` gives no diff: none of the 22 ids is a registry row). No customer price moves outside the 22 ids (the other 833 entries are byte-identical to main: pinned by digest in R15-T6).

## The one code change: `billProblem` fee rule (`src/lib/treg/billRows.ts`)

A call fee above ten unit prices was refused (DFS per-result fees are 10x to 100x one record). It is now allowed only when ALL hold: the bill declares sent rows (`rows.send === true`), `fee <= usd x rows.max` (never more than the price of a full page), `fee <= MAX_CALL_FEE_USD = 0.15`. A bill without sent rows keeps the 10x rule, so `dt-20261218-treg-price-holds` T5 is unchanged. New suite `tests/dt-20261223-bill-fee-rule.test.ts` pins: the five real shapes ok, 0.15 ok, 0.16 refused, no rows refused, `send` absent refused, fee above the full page refused, non-exact fee refused.

## The edit (every entry: `was` the old flat call price, `now` unit `record`, `bill.rows {path "limit", default 10, max, send true}`, `call_fee_usd`, `request_cap_x 1.2`, `since` 2026-12-23, `sinceRev` 15)

| group | ids | old flat usd a call | new fee + usd a record | `rows.max` | header at max = ceil(1.2 x (fee + usd x max)) |
|---|---|---|---|---|---|
| G1 | 11 (ranked keywords, 2 app/amazon, 7 Labs clickstream ids, serp competitors) | 0.012 to 0.01548 | 0.012 + 0.00012 | 1000 | 0.1584 |
| G2 | business listings search | 0.01308 | 0.012 + 0.00036 | 1000 | 0.4464 |
| G3 | 6 llm-mentions + google app listings | 0.103 (app 0.11) | 0.1 + 0.001 | 700 | 0.96 |
| G4 | html-terms, by-technology | 0.024 / 0.0384 | 0.012 + 0.0012 | 600 | 0.9504 |
| G5 | whois overview | 0.1224 | 0.12 + 0.0012 | 500 | 0.864 |

Customer points = usd x 5500. One-item card `n` and per-item rate `r` (points) under A': G1 166 / 8.6, G2 184 / 10.1, G3 858 / 71.5, G4 244 / 15.6, G5 1016 / 85.8.
The gateway is not touched: header = ceil(1.2 x estimate), `sealBillRows` writes `limit` 10 when absent, an oversized `limit` is **clamped to `rows.max`** (never refused), TREG refuses for free (402) when its hold is above the header. At the largest page every header is at most 1 USD (R15-T3), and the header is at least TREG's hold at limits 1, 10, 50, 100 and max (R15-T4). A header above 1 USD can never be asked.

## Derived effects (real effects of the price)

- **Services page `/services`: exactly 4 rows move, `pagePrice` only** (row-by-row proof R15-T9; the control world is the same file with the 22 entries put back to main's cap-only flat form): `54e4a3c` (google, «استخراج كلمات مفتاحية ونتائج حسب الدولة») 159 / 8.7 → 166 / 8.6; `60e3fe3` (web, «…بالكلمة المفتاحية») 347 / 27.5 → 283 / 21.1; `82e3451` (amazon) 183 / 11.1 → 166 / 8.6; `5d19709` (app-store) 166 / 9.4 → 166 / 8.6. The other 1012 rows are byte-identical. The rows of the other 18 ids do not move (`overCap` of G3 and G5 is unchanged from main).
- **Listing digests** (`dt-20261204-no-minimum-2-catalog`, `dt-20261204-personal-data-listing`) move only because those 4 rows' page prices moved; their control digests are unchanged.
- **Cards:** an unapproved card priced under revision 14 or older on one of the 22 ids is re-quoted at approval (R15-T8); an approved card keeps its price.
- Drift report: the 22 ids show `reported_charge_changed` (residual R6).

## Clickstream (HoCR P2-3)

`include_clickstream_data` doubles the provider charge. For the 7 Labs clickstream ids the worst case is 2 x 1.2 x (0.012 + 0.00012 x 1000) = **0.3168 USD, inside the 1 USD bound** (pinned in R15-T3). Loss side: the customer pays per delivered item at the quoted rate, so with clickstream on the provider charge per item is double; our cost is covered when about **20% or more of the sealed page is delivered** (break-even share). Below that, the shortfall is at most the doubled fee plus the undelivered share, still under 0.32 USD a call.

## Empty or short reply (HoCR P2-4)

Settlement charges the delivered items only. An empty or short reply therefore costs us at most the call fee: **0.012 to 0.12 USD a call, never more than today's flat price of the same id** (fee <= old flat usd for all 22; pinned in R15-T3). Same exposure class as the flat price per call before this revision.

## Stamp-only re-pins of the money fixtures (same pattern as revisions 13 and 14, narrow)

`dt09-money-unchanged` (+ `dt09-money-before.json`), `golden-quote-parity` (+ `golden-quote-parity-baseline.json`), `flags-off-byte-identical` (+ `flags-off-digests.json`), `stage3-flags-off` (+ `stage3-flags-off.json`).
Field-diff proof (`FIELD-DIFF-PROOF.txt`, `git diff -U0`, classified line by line): the fixtures change in exactly two kinds of line, `"pricedUnder": 14` → `15` (33 lines: 5 + 6 + 1 + 19 + 2 in the money fixtures, goldens and snapshot) and the stamp-bearing digest lines (8: 5 mission digests in `flags-off-digests.json`, 3 plan digests in `stage3-flags-off.json`); OTHER = 0. No quote number, points, rows or price moved. `dt09-money-before.json` is a regex-only edit of the 5 `pricedUnder` lines (a writer re-run showed unrelated lines and was NOT used).
Control run: a separate worktree at `main` with ONLY the revision (15) and the sha changed, the five suites (`dt09-money-unchanged`, `golden-quote-parity`, `flags-off-byte-identical`, `stage3-flags-off`, `mixed-items-child-item.counter`) pass against these fixtures, so the digests are the stamp alone.
Other stamp-only re-pins (`pricedUnder` or revision 14 → 15): the x-replies suites, `dt-20261219-r6-people-offer.golden.json`, `trial-compiled-x-500.golden.json`, the `mixed-items-child-item.counter` snapshot, and the revision/stamp comments of the older price suites, each marked `OPS-TREG-price-rev15 (D-0796)`.

### Non-stamp changes in the frozen old suite `dt-20261219-treg-undercharge-sweep.test.ts` (flagged for the CTO)

That suite freezes the OLD flat holds of every entry. The 22 ids are now deliberately different, so it was narrowed (nothing deleted, nothing loosened for other ids): B2 filter and byte-for-byte loop skip `sinceRev` 15; T2 counts the 22 apart (`r15Moved` equals all 22); T3's loop skips the 22 (their frozen cells in `tests/fixtures/treg-undercharge-holds.json` are the old flat holds): `checked` 963 → 875, and the same 22 ids are proved by R15-T4 (header >= TREG hold at five limits); T8 `asCapOnly` also for `sinceRev` 15. Revisions 12/13/14 suites: pins [15,15], digests of the entries outside the 22 (804 / 821 entries), `R15_IDS` allowance. `dt-20261218-treg-price-holds` T5 `sinceRev` of the first future revision 15 → 16.

## Tests

- NEW `tests/ops-treg-price-rev15.test.ts` (143 tests): R15-T1 data and pins, T2 the 22 entries exact + baseline + loaded catalog, T3 header <= 1 USD at max + clickstream 0.3168 + empty-reply loss <= fee <= old flat, T4 header >= TREG hold at limits 1/10/50/100/max and the sealed default 10, T5 clamp to max (an oversized `limit` is clamped, header at max <= 1 USD), bad limits -> 10, 37 kept, T6 digest of the 833 other entries, T7 registry names none of the 22, T8 cards re-quoted, T9 the 4-row /services proof, T10 card numbers per group.
- NEW `tests/dt-20261223-bill-fee-rule.test.ts` (9 tests).
- Mutants: see `MUTANTS.txt` (each red against named tests, then reverted).
- Stamp/count/digest pins of older suites moved by exactly the amounts above, each with a `CHANGED` comment. No existing assertion was loosened beyond them.

## Residuals and backlog

- **R3 (HoCR P2-2, BACKLOG, no fix in this PR): 3 other DFS ids are still refused free at a big `limit`/`depth`** because their TREG hold exceeds our header: `x.dataforseo-labs-amazon-related-keywords` (1.59x at 100 items), `google.keywords.ideas` (1.67x to 6.67x), `x.business-data-google-reviews-task-post` (16.7x at 100). Availability only (402, no loss). A later Tier A order moves them to per-result like these 22.
- **R6:** `reported_charge_changed` drift on the 22 ids in the cost-drift report is expected (the price basis changed).
- **R8:** clickstream break-even share ~20% (above). **R9:** empty-reply loss at most the call fee (above).
- Unverified: TREG's real holds at call time (proved by the replay tests, not by a paid call); the providers' real per-result fees (from the provider price list in the plan, not a paid proof).

## Rollback

Roll FORWARD with revision 16: put the 22 entries back to main's cap-only flat form (`now {unit call, usd <was>, bill {request_cap_x 1.2}}`), `sinceRev` 16, and the new sha. The `billRows.ts` rule can stay (it only widens what a bill may declare, and only with sent rows). A plain revert would put the file back to revision 14 while unapproved cards stamped 15 would no longer re-quote.

## Out of scope

The 26 other per-result ids (stay per-call with a cap); the 3 ids of R3; any gateway / spend-gate / settlement change; a TREG call; Megz's card wording (PLAN section 15).
