# OPS-TREG-price-rev16 (Tier A, icypeas block, limadata minimum call, influencersclub limit path, D-0807/D-0810)

Revision 16 of the TREG price sync. It fixes the way 7 ids are estimated against what TREG's own public metadata says it bills (read 2026-12-24). Plan: `DT-20261224-PRICE-REV16/PLAN.md` (sha 67073931…). HoCR Gate 1 on the plan: GREEN, P0 0 (round 1, binding P1 rulings P1-1 to P1-5 are folded in below). It is on `main` 83bc32ee. No paid call was made (DIGER-TRUTH 8.4), no production access, no SQL write.

Change:
- `data/treg/price_sync.json` revision 15 → 16, **855 entries (count unchanged; 4 entries rewritten in place)**, sha `c8134222b331195f2d26f94920c26aca67778f39ef725e989fca03db3277b711`.
- `data/treg/declared_price_corrections.json`: 3 limadata entries appended (17 → 20), file `revision` stays 6.
- `src/lib/treg/priceRev.ts`: `CATALOG_PRICE_REV` 16 and the matching `PRICE_SYNC_SHA256`.
- `data/capabilities/registry.json`: exactly 2 lines (the two icypeas rows, `usd_per_row` 0.00038 → 0.0038; `build-registry.ts` regenerates it identically).

NOT edited: `gateway.ts`, `webGateway.ts`, `bounds.ts` (`MAX_SINGLE_OPERATION_USD` stays 1), `pricing.ts`, `missionPricing.ts`, `price.ts`, `finalPrice.ts`, settlement/ledger, `finalize.ts`, `stage4/**`, `catalog.ts`, `priceSyncFile.ts`, `billRows.ts`, the cost-drift reader, any migration. The DRIFT-NOISE branch is not touched.

## The seven ids

| id(s) | what TREG declares | what is written | pinned numbers (USD per call; points = usd x 5500, an assumption) |
|---|---|---|---|
| `icypeas.companies.search`, `icypeas.people.search` | 0.02 credit a row, billed per started block of 50 rows | `bill {rows {path pagination.size, default 100, max 200}, block 50}`, `quote_floor true`, usd 0.00038 unchanged | 1, 49, 50 rows: 0.019; 51, 100, absent: 0.038; 200, 201: 0.076 |
| `limadata.companies.search`, `limadata.people.search`, `limadata.people.employees.search` | 0.1 credit a record, whole-credit blocks of ten, one-credit minimum per request | 3 declared corrections: `basis.min_call_usd 0.02`, `quoteFloor true`, `sinceRev 16` | 1 to 10 rows or absent: 0.02; 11: 0.022; 100: 0.2 |
| `influencersclub.creators.search`, `.similar` | 0.01 credit a creator, page set by `paging.limit` | usd 0.03, `bill rows {path paging.limit, default 15, max 33}`, `quote_floor true` | 1: 0.03; 15 or absent: 0.45; 33 and above (clamped): 0.99 |

All 7 carry `since 2026-12-24` and `sinceRev 16`. `PINNED_PRICE_IDS` 20 → 23, `QUOTE_FLOOR_IDS` 49 → 54: all 7 ids are floored, 5 are new floors (the 2 icypeas and the 3 limadata); the 2 influencersclub entries already carried `quote_floor` on main (R16-T10, and the set is pinned exactly in `dt-20261212-cost-drift-pr2`).

`/services` one-item card `n` (max points) and per-item rate `r`: icypeas n 208 r 12.3; limadata n 215 r 13.0; influencersclub n 286 r 214.5 (R16-T13, production cap 25,000).

## Decisions (as built; recommended option of the plan, D-0809)

- **D1 limadata as a minimum call** (`min_call_usd 0.02`), not a block of ten. Block of ten would raise 3 new `block_changed` rows every night (TREG publishes `per 1`).
- **D2 `quote_floor` yes** on icypeas and limadata (influencersclub already had it), so a stage edited to a small N after a bigger sample is not under-quoted.
- **D3 influencersclub `max 33` with a clamp** (33 x 0.03 = 0.99 USD, under the 1 USD gate). A TREG-valid request for 34 to 200 creators is served as 33; the customer pays for delivered rows. A missing limit is not written (TREG refuses it for free, unverified); our estimate is the 15-row default.
- **D4 `sinceRev 16` on all 7**: an unapproved card priced under revision 15 or older is re-quoted at approval (0 money calls); an approved card keeps its price. The influencersclub quote does not move but its funded call price does, so those two re-quote too.

## HoCR notes (Gate 1 P2, folded)

- **P2-1 (replaces PLAN R2):** a limadata page that is not a multiple of 10 is under TREG's whole-credit bill by at most **0.018 USD per call** (21 rows: our 0.042 vs TREG 0.06). The PLAN wording "11 to 19 rows" was wrong; this is the right statement. Loss side only, capped per call; the same exposure class as the minimum.
- **P2-3:** approved funded cards on the 7 ids are **refused fail-closed at merge** (the re-quote is on the unapproved card; an approved card keeps its stale funding and the gateway refuses it).
- **P2-4:** influencersclub with no limit sends nothing (estimate 0.45 only); limadata keeps its nightly `settle_count_changed` drift row (out of scope, Technical Planner's detector work).
- **P2-5 (BACKLOG, not fixed here):** the `/services` card and the registry display for icypeas use a 10-row page (`routePageRows` ignores `bill.rows.default`), so they show 0.0038 a row against a real default-page quote of 0.00038. Display only; changing `routePageRows` would move other displays.

## Binding HoCR P1 re-pins (G1-r1)

- P1-1 `dt-20261219-treg-undercharge-sweep`: the R10 filter takes `sinceRev 16`, so the 2 influencersclub ids stay in the money matrix (113 ids, 288 cells); `r16Changed` (2 icypeas ids) and `r16New` (2 influencersclub ids) are pinned exactly after the "kept byte for byte" loops; `estBelow` `[]`; counts `[87, 57, 92, 3119]`; floors 45 → 47.
- P1-2 `dt-20261216-treg-repricing` COUNTER 3: the corrections digest keeps its old value `744dc0ee…` by also excluding `sinceRev 16` (the first 17 corrections are byte-identical; the 3 new ones are pinned in R16-T1/T4).
- P1-3 `model-planner-core`: `callEstimateUsd(cost, 10)` 0.019 (icypeas stays the subject) and a new `callEstimateUsd(cost, 100)` 0.038.
- P1-4 `dt-20261212-cost-drift-pr2`: floors `toHaveLength(47)` plus the 2 icypeas ids; `QUOTE_FLOOR_IDS.size` 54, set equality; second pass pins the 3 limadata ids `applied` and idempotence.
- P1-5 `dt-20261218-treg-rev8-holds`: the sinceRev-8 set is `[PHONE]`; icypeas block 50, per-row pins 0.0019 (rpp 10) and 0.00038 (50/50, 100/100), size 5 → 0.019, absent 0.038; stale revisions pinned.
- Stamp and digest re-pins of the other price suites: `ops-treg-price-rev12` (800 entries, `8ce080ed…`), `rev13` and `rev14` (817, `7a42e1dd…`), `rev15` (829, `7a31ea0c…`), `ops-treg-cloro-reprice`, `dt-0119-11-prices`, `price-holds`; stamp 15 → 16 elsewhere.

## Stamp-only re-pins of the money fixtures (narrow, as approved)

- Fixtures: `dt09-money-before.json` (5), `golden-quote-parity-baseline.json` (6), `dt-20261219-r6-people-offer.golden.json` (19), `trial-compiled-x-500.golden.json` (1): **31 lines, every one `pricedUnder` 15 → 16**. Field-diff proof (deep diff of HEAD against the working JSON): every differing path is `pricedUnder`, OTHER = 0.
- Digest fixtures: `flags-off-digests.json` (only the 5 `mission` digests) and `stage3-flags-off.json` (only the 3 `plan` digests) were re-written and are `cmp`-identical to the run on a separate worktree at `main` with ONLY the revision (16) and the sha changed, so the digests are the stamp alone.
- Inline pins in `dt-20261209-x-replies-edit-price` (4), `x-replies-p1` (3), `x-reply-flag` (1): the removed and added lines are identical after putting `pricedUnder` 16 back to 15 (machine check: IDENTICAL for all three).
- Page-price digests (a real effect, 1 row each): `dt-20261204-no-minimum-2-catalog` `DIGEST_WITH_PAGE_PRICE` `a6b5f3a5…` → `00b9dedc…` and `dt-20261204-personal-data-listing` `228efe3b…` → `26ffc533…`. Exactly ONE row moves in each: s4/people «البحث عن موظفين في شركات محددة» (`limadata.people.employees.search`), estimate `n` 86 → 215, `r` 14.3 → 13 (test cap 600). The other 1007 (resp. 1001) rows are byte-identical and the CONTROL digests (no page price) are unchanged. The control run on `main` + stamps still gives the old digests.

## Non-stamp changes flagged for Gate 2 (semantic pins, nothing deleted or loosened)

1. `dt-0119-11-prices` T7 second pass: pins the 3 limadata ids `applied` and idempotence (beyond the 5 rulings; the same pin as P1-4 in a second file).
2. `dt-20261212-cost-drift-pr2` `:228` loop: the 5 `REV16_FLOOR_IDS` are skipped and the 2 influencersclub ids are named in `swept` because they left the `rev === 10` set (the second half goes beyond "exactly 5").
3. `dt-20261219-treg-undercharge-sweep`: `r16Changed` / `r16New`, the `[...all].filter(!R10_IDS)` pin is now exactly the 2 icypeas ids (the test title is updated), the outside-list also skips `R16_IDS`.
4. `tests/helpers/tregHoldModel.ts`: `pageField` also reads `sent.paging` (only `dt-20261219-treg-undercharge-sweep` imports it). Without it the test model held a 20-row page (0.6) for influencersclub even with `paging.limit` sent, giving false `estBelow` cells. Test helper only; no product code.
5. `r6-requote-scope`: `sync10` 109 → 107 (the 2 influencersclub ids moved to `sinceRev 16`), new `directSince(16)` pin (4 sync entries + 3 limadata corrections), the final `every` check adds 16.
6. `r6-email-reverse-price`: the hash pin `3b211f9f…` is unchanged. The 3 limadata rows are hashed without `min_call_usd` (`REV16_LIMADATA`) and the 2 icypeas ids stay in `REV7_SYNC` (hashed without `bill`, as before); proven by a row-by-row dump of 3269 rows on both trees (only the 2 icypeas rows differed before the fix, none after).

7. `mixed-items-child-item.counter` snapshot (found by the full run, not in the 32-file list): the planner's capability list for a one-call 5-row page now prices icypeas at 0.003800 USD/row (0.019 for 5 rows, TREG's block of 50) instead of 0.000380, so icypeas moves from rank 3 to rank 4, below dropleads (0.001800), in 7 listing blocks across the 5 updated snapshots; plus the 2 `pricedUnder` 15 → 16 stamps. The updated snapshot differs from the old one in exactly these lines (16 changed lines = 7 + 7 rank lines + 2 stamps). A real effect of the price, a semantic pin; the stamp-only control run on `main` passes the old snapshot.

## Tests

- NEW `tests/ops-treg-price-rev16.test.ts` (136 tests, R16-T1 to T16): data and pins; both icypeas entries exact; icypeas estimate and header at every page size; limadata corrections and estimates; influencersclub entries and real request shape; header never below TREG's hold and never above 1 USD; unit price per delivered row; floors; digests of the 3274 other endpoints (cost+inputs `924ab6d9…`, routeReplay `af499ea4…`, the 851 other price_sync entries `413ab9e5…`, the 17 older corrections `fc4275b2…`, registry minus the 2 icypeas lines `16486d84…`); card re-quote; `/services`; drift reasons; registry parity; customer charge covers TREG's bill.
- It is red on un-patched main data (57 failed / 79 passed) and green on the branch.
- Mutants (`MUTANTS.txt`, 26 mutants, each red against named R16 tests, then reverted): icypeas block dropped, 25, 100; icypeas path or max changed; `quote_floor` dropped (icypeas, influencersclub, limadata); `sinceRev` dropped (one id in each of the 3 groups); limadata `min_call_usd` dropped or 0.2, correction removed; influencersclub path left `page_size`, max 50 or 200, default 30, `send true`; an unrelated entry edited (price and cap); sha not bumped (red); `CATALOG_PRICE_REV` not bumped (the suite cannot even load: the catalog refuses a revision that disagrees with the file).

## Unverified

- TREG's real debit after 2026-12-23 (no paid proof call, no icypeas call since the basis date in the CTO's read-only SQL). The block and minimum rules are TREG's declaration.
- That TREG refuses an influencersclub request without a limit for free.
- Customer points (usd x 5500) and the cards' markup. The 10x markup of earlier verdicts is an unverified assumption and is not used anywhere here.
- The `agent-relevance-and-pricing` test "SDK own total is a list-price ESTIMATE" fails on `main` too in this sandbox (not caused by this change).

## Rollback

Roll FORWARD, never `git revert` after the PR is live: put the 4 price_sync entries back to main's bytes with `sinceRev 17`, delete the 3 corrections, new sha, `CATALOG_PRICE_REV = 17`. A revert would lower the revision under cards already stamped 16 and re-quote nothing. Before merge: close the PR.

## Out of scope

Price-downs (spyfu x2, seranking volume; backlog with findymail-rev15 on 12-30); the drift detector noise (Technical Planner); the registry/`/services` display of icypeas (P2-5); any gateway, spend-gate or settlement change; a TREG call.
