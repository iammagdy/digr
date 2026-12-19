# DT-20261218-treg-rev8-holds: catalog price data rev 8, TREG holds above our estimate (Tier A, MONEY)

Order: CTO O-CODE r1. Base origin/main 8245169c (rev 7 live). 0 USD: public TREG catalog metadata only (read 2026-12-18), no provider call, no production.
Same generic `cost.bill` mechanism as revision 7 (`docs/diger-team/DT-20261218-treg-price-holds.md`). **No code changes. No new code path. No name in code.**

## 1. Plan: the 5 `hold_above_estimate` rows of the Phase 2 run

TREG holds unit price × the rows the request reserves. When the request asks no rows, TREG reserves its own default. Our estimate prices 10 rows (`GATEWAY_DEFAULT_PAGE_ROWS`) when no bill is declared.

| id | published bill (TREG metadata) | TREG hold, no rows asked | our estimate on main | rev 8 `now.bill` |
|---|---|---|---|---|
| `companyenrich.companies.search.scroll` | 1 credit/record, rows `body.pageSize` default 20 (legacy), max 100 | 20 × 0.0098 = 0.196 | 0.098 | **none**: `status: retired`, superseded by `companyenrich.companies.search`, `platform_eligible: false`. Ours is withdrawn since 2026-12-03 (`isSellable` false), so it is never called. No 402 and no under-pricing is possible |
| `companyenrich.companies.similar.scroll` | 5 credits/record, `body.pageSize` default 20, max 100 | 20 × 0.049 = 0.98 | 0.49 | **none**: retired, superseded by `.companies.similar`, withdrawn here |
| `companyenrich.people.search.scroll` | 2 credits/record, `body.pageSize` default 20, max 100 | 20 × 0.0196 = 0.392 | 0.196 | **none**: retired, superseded by `.people.search`, withdrawn here |
| `icypeas.companies.search` | 0.02 credit/result = 0.00038 USD, rows `body.pagination.size` default 100 (docs), max 200 | 100 × 0.00038 = 0.038 | 0.0038 (a **free 402**) | `rows: { path: "pagination.size", default: 100, max: 200 }`, **no `send`**: price TREG's default |
| `icypeas.people.search` | same | 0.038 | 0.0038 (a **free 402**) | same |

Why icypeas does not use `send` (a smaller sealed default): we do not page icypeas. Its adapter is not `automated_paging_ready`, so one call is all the rows a stage gets. Writing size 10 would cut the result to 10 rows. So the estimate prices what TREG holds: the asked size, else 100, clamped at 200. Nothing is written when the field is absent. A size above 200 is clamped to 200 by the rev-7 seal, which clamps without `send` too, so TREG's 400 for an over-max size is gone.

## 2. Classification (public metadata only)

| id | drift reason | finding | in rev 8 |
|---|---|---|---|
| `diffbot.companies.search`, `diffbot.people.search` | cost_rise (0.0299 → 0.1196) | 0.1196 is the 100-credit **facet fallback**: "Use the facet rate when the query is missing", or a query that holds the word `facet`. Our `query` input is required, so a normal call is 25 credits = 0.0299 = ours. Rows are already sealed in rev 7 (`size`, default 10, max 100, send) | **yes, see DT-20261219-diffbot-facet-cap**: a normal query is 25 credits = ours, but a facet query (100 credits) was accepted and under-charged when the job had money left |
| `diffbot.companies.enrich`, `diffbot.people.enrich` | billing_class_changed | Stored unit page/call, live unit record, 25 credits × `size`. Rev 7 seals `size` = 1 (max 1), so one call = one record = 25 credits = 0.0299 = ours. Only the label differs | no: no 402, no under-pricing |
| `leadsforge.people.email.find.bulk`, `leadsforge.people.identity.resolve.bulk` | cost_rise (0.0245 → 12.25) | 12.25 is the whole 500-person fallback. Rev 7 already prices the people list (`count: items`, max 500) | no: already right |
| `leadsforge.linkedin.company.followers.search` | cost_rise (→ 1225) | Fallback headline (50,000 followers). `limit` is a required input, and our estimate reads it | no: not under-priced |
| `leadsforge.people.phone.find.bulk` | (same table, found while checking its siblings) | 10 credits × `body.people` = 0.245 per person, max 500. This id was **not** in rev 7. We priced a fixed 10 rows = 2.45, so a list of 11+ people got a **free 402** | **yes**: `rows: { path: "people", default: null, max: 500, count: "items" }`, the same bill as its two siblings |

Residual, not in rev 8 (corrected 2026-12-19, Gate 2 P1-1): a diffbot search query that TREG prices as a facet query (the word `facet`) is held at 100 credits = 4× our estimate. It is a free 402 only when the money left is too small. With about 5 USD left at size 10 (about 50 USD at size 50/100), our header (up to 20× the estimate) covers the hold, and TREG accepts and bills up to 4× what we charge. **Money was at risk**, bounded per call by the header and per job by the job ceiling. Fixed in DT-20261219-diffbot-facet-cap (revision 9: a declared per-request cap of 1.2× the estimate, so TREG refuses that call for free).

## 3. What changes

| file | change |
|---|---|
| `data/treg/price_sync.json` | revision 7 → 8. 3 entries with `since: 2026-12-18`, `sinceRev: 8` and `now.bill`. `was` and `now` have the same unit and price as the baseline. 116 entries in total |
| `src/lib/treg/priceRev.ts` | `CATALOG_PRICE_REV = 8`. `PRICE_SYNC_SHA256 = 159d323b…bc6d3fa` |
| `data/capabilities/registry.json` | regenerated (`build-registry.ts`), **byte-identical**: no `send`, so no row price moves |
| `tests/dt-20261218-treg-rev8-holds.test.ts` | new, 28 tests |
| 20 test/pin files | re-pinned, each with a `DT-20261218-treg-rev8-holds (revision 8)` reason (section 6) |

`callBudget` and the caps are unchanged. No other id moves.

## 4. Effect: the 402 matrix (real code, base vs branch)

The 3 ids × request shapes (absent, 1, 5, 10, 25, 50, 100, 150, 200, over max, list 1–501), each × job money 20 / 200 / 2000 × 4 attempts, priced against TREG's published hold:

| | base 8245169c | rev 8 |
|---|---|---|
| cells | 341 | 341 |
| free 402 (header below hold) | 109 | **0** |
| 400 over max | 24 | **0** (the seal clamps to max) |
| refused `missing_params` before any reserve | 0 | 11 (phone list of 501) |
| estimate < TREG hold | n/a | **0** |
| below cost | n/a | **0** |

- Estimates: icypeas absent 0.0038 → 0.038; size 1–9 now match the hold (e.g. 5 rows 0.0038 → 0.0019); size 200 → 0.076.
- Phone bulk: n × 0.245, and 122.5 when the list is missing.
- Full catalog: 3281 endpoints, exactly 3 changed (the 3 ids), 0 changed outside the list, 0 listed but unchanged.

## 5. Customer impact: `/services` pagePrice

| cap | rows | pagePrice changed |
|---|---|---|
| 25,000 (production `JOB_MAX_POINTS_CAP`) | 1010 | **0** |
| 600 (test) | 1010 | **0** |

None of the 3 ids backs a `/services` row, and the row price (`declaredRowUsd`) of all 3 is unchanged: no `send`, block or fee, so `hasBill` is false. A planner card that uses one of them is re-quoted at approval: the same price, a new `pricedUnder` 8 stamp.

## 6. Re-pins (each moves only for the revision bump or the 3 ids)

| file | change | why |
|---|---|---|
| dt-0119-11-prices, dt-0119-12-price-effect, dt-20261203-treg-ce-v2-stale-card, dt-20261214-douyin-collects-withdraw, r6-email-reverse-price (revision pin), dt-20261212-cost-drift-pr2 (×3), dt-20261216-treg-repricing (×2), endpoint-holds | `7` → `8` | revision stamp |
| dt-0119-12-price-sync | revision 8; billed entries `sinceRev 7 or 8` (50) | the 3 entries add only a bill |
| dt-20261216-treg-repricing, dt-20261218-treg-price-holds T5 | 113 → 116 entries | + 3 rev-8 entries |
| dt-20261218-treg-price-holds T4 | `SYNCED_PRICE_SINCE` filtered to `sinceRev 7` | rev 8 has its own test |
| dt-20261218-treg-price-holds T5 | the "future sinceRev" mutant 8 → 9 | 8 is now a real revision |
| r6-requote-scope | the revision set includes 8 | 3 synced ids at 8 |
| r6-email-reverse-price row hash | **hash unchanged**. The helper also strips the `bill` of sinceRev-8 rows | rows compared as before |
| dt-20261209-x-replies-edit-price (4 pins), x-replies-p1 (3), x-reply-flag (1), golden-quote-parity-baseline (6), mixed-items snapshot (2), dt09-money-before (5), trial-compiled-x-500 golden (1) | `pricedUnder` 7 → 8 only | revision stamp, no rev-8 id in any pin |
| flags-off-digests (5 `mission`), stage3-flags-off (3 `plan`) | digests | regenerated with the WRITE flag. **Byte-identical** to a control run on the base code with only the revision stamp set to 8 (no rev-8 entries) |

## 7. Tests (must-pass)

`tests/dt-20261218-treg-rev8-holds.test.ts` (28):

- **R1 data:**
  - revision 8 and 116 entries
  - the 3 bills are exact; unit and price equal the baseline
  - the row price is unchanged
  - the 3 companyenrich scroll ids stay withdrawn and not sellable
- **R2:** estimate ≥ TREG hold at rows 1, default (absent or empty), 100, max and over max for all 3 ids. Exact numbers: 0.038, 0.0019, 2.695.
- **R3 gateway:**
  - icypeas is sent without a pagination field, estimated at 0.038
  - 501 people → `missing_params` with 0 calls; 2 people are sent as is
- **R4 cards:**
  - exactly the 3 ids take effect at 8
  - an unapproved card under rev 1, 6 or 7 on each id → `plan_changed` with 0 money calls (ledger topup only)
  - a rev-8 card approves at its shown hold
  - the re-quote keeps unit, max charge and reserve (approved work keeps its price)
  - counter: rev-7 ids and untouched ids are not re-quoted

Mutants, each with a valid sha, all killed:

| mutant | killed by |
|---|---|
| icypeas default 100 → 10 | 5 tests |
| phone bill and `sinceRev` dropped | 7 tests |
| `icypeas.people.search` at `sinceRev` 7 | 3 tests |

## 8. Not confirmed

- The icypeas default 100 is TREG's `source: docs` and `confidence: documented` (checked 2026-08-20). It was not observed live (that would be a paid call).
- The diffbot `facet` edge (section 2) was **not** free: it under-charged up to 4× when the job had money left. Fixed by revision 9 (DT-20261219-diffbot-facet-cap).
- Follow-up for the drift check: it should skip withdrawn ids. The 3 companyenrich rows are noise.
