# DT-20261212-catalog-cost-drift: PR-2 (D-0555)

Scope is exactly D-0555. PR-1 (#814) is the report; this PR is the price change. No held-endpoint machinery and no F6 CI pin (both PARKED).
Money code: no deploy before Megz approves (D-0444), after Head of Code Review Gate 2 and QA.

## What changes

- **Revision 5** (one bump): `CATALOG_PRICE_REV`, `price_sync.json` revision + `PRICE_SYNC_SHA256`, `declared_price_corrections.json` revision.
- **Three declared corrections** (`quoteFloor: true`):
  - `aiark.people.search`: call -> result at the same $0.0026335 (parity at an explicit `size: 1`; an omitted size is the default 10 rows, so 10x).
  - `tomba.companies.search.reveal`: $0.000178 a row -> $0.0089 a page of up to 48 rows (real page, D-0549). An empty page is not billed.
  - `anyapi.web.crawl`: $0.0045 a call -> $0.00125 a page (measured average, D-0551), at least $0.0045 a call, billed on empty; per-request cap 1.2 x $0.0347 = $0.04164.
- **P0-2**: every quoting path prices a corrected id at max(saved sample, declared basis). The floor sits in `stagePriceInputs` (old loop, B2B, lifecycle re-quote/approval, edit, funding) and in the planner's `stageCostPerRawRowUsd` (model-first). The gateway holds at most the declared cap per anyapi request.
- Every other endpoint is byte-identical (pinned in the test).

## Card numbers (D-0554), points

| Card | Before (pts/row · max · hold) | After |
|---|---|---|
| aiark 50 rows | 20.259525 · 1013 · 1165 | 20.259525 · 1013 · 1165 |
| tomba 3 rows | 25.106034 · 76 · 87 | 45.045 · 136 · 156 |
| tomba 50 rows | 2.7027 · 136 · 156 | 2.75573 · 138 · 159 |
| anyapi 3 pages | 34.558334 · 104 · 120 | 34.558334 · 104 · 120 |
| anyapi 10 pages | 10.3675 · 104 · 120 | 16.0875 · 161 · 186 |

## Re-quote

Revision-4 cards that use aiark, tomba or anyapi re-quote at approval (`plan_changed`), the old direct aiark card by design. `treg.people.search` (routed, aiark a sibling) is not re-quoted: its worst-sibling price is unchanged.

## Wider effect (by design, flagged for review)

- **Every companies card through tomba** prices its page at $0.0089 instead of the replayed $0.0005 / $0.000178 sample. Replay worlds g1/g2: hold 2,569 -> 2,622, full charge 2,234 -> 2,280; a 5-company companies-only card 86 -> 139; the R6 companies-only card 105 -> 317.
- **aiark on the old path** (source ranking prior): a person now costs $0.0026335, not $0.0026335 / 10 rows. An aiark people card on the old path rises (for example 50 companies x 1, unit 3.1671 -> 10.0471). Its model-first card at size 1 is unchanged (20.259525).
- Proof that nothing else moved: the PR's code with main's catalog data (no revision 5) passes all 24 re-pinned files unchanged (419/419). The revision stamp alone (5, no new correction) moves only the `pricedUnder` stamp digests.

## Tests

- New: `tests/dt-20261212-cost-drift-pr2.test.ts`.
- `tests/dt-0119-09-route-cap.test.ts`: aiark fixture `size: 1` + the 10x pin.
- `tests/dt-0119-11-prices.test.ts`: controls, revision, changed ids, aiark re-quote.
- Re-pinned for the tomba page price, each with a comment: `dt-0119-01-stage-units`, `dt-0119-01-estimate-card`, `dt-20261203-blended-settle`, `dt09-money-unchanged` (+ fixture), `flags-off-byte-identical` (+ fixture), `stage3-flags-off` (+ fixture), `dt-20261129-oldpath-company-refusal`, `treg-company-old-path`, `people-rows-replay`, `phase5-multi-provider-execution`.
- Stamp only (`pricedUnder` 5): `golden-quote-parity` fixture, `dt-0119-12-price-sync`.
- `dt-0119-11-scale`: aiark's old-path card now rises (was pinned equal).
- `tests/helpers/independentStageCharge.ts` restates the declared floor (the independent D-0429 charge).

## Re-pin list for line-by-line review (CTO triage rules)

Group A: tomba / anyapi (10+ pages) prices only (rule 2):

| File | Endpoint | Old -> new |
|---|---|---|
| `dt-0119-01-stage-units` | tomba (company stage) | stage base 74.415 -> 83.655; unit 148.918671 -> 151.998671; hold 2569 -> 2622; one-unit 2234 -> 2280; no-contact blended -> 15.803334, hold 273; settle rows [5,0] 373 -> 419, [5,4] -> 1163, [5,5] -> 1349, [3,0] -> 251, [2,0] -> 168 |
| `dt-0119-01-estimate-card` | tomba | 2248 -> 2294; 2585 -> 2638; 149.835704 -> 152.915704; 373 -> 419; 1123 -> 1169; =749 -> =765; =1,348 -> =1,377 |
| `dt-20261203-blended-settle` | tomba | base 74.415 -> 83.655 |
| `dt-20261129-oldpath-company-refusal` | tomba | companies-only 86 -> 139; hold 2569 -> 2622 |
| `treg-company-old-path` | tomba | reservePoints 105 -> 317 |
| `people-rows-replay` | tomba | charge = the one-unit settlement (the stage split is no longer cheaper, D-0429 lower-of) |
| `phase5-multi-provider-execution` | tomba route | ok calls -> 3 (route max $0.0089, fake charges $0.004) |
| `__snapshots__/mixed-items-child-item.counter.test.ts.snap` (from #813, merged after this branch started) | tomba | prompt line 0.000178 -> 0.000185 USD/row (7 lines); companies-only card unit 24.75 -> 40.15, max 75 -> 121, hold 86 -> 139; providerCost 0.0005 -> 0.0089; costPerFinalRow 0.0045 -> 0.0073; reviewBudget 0.0272727 -> 0.044; pricedUnder 4 -> 5 (2 cases each). Nothing else |
| `dt09-money-before.json` | tomba | reserved 2569 -> 2622; unit 148.918671 -> 151.998671; unitCost 0.0270761 -> 0.0276361; maxCharge 2234 -> 2280; providerCost 0.3801418 -> 0.3885418; reviewBudget 0.8123636 -> 0.8290909; pricedUnder 4 -> 5 |

These are tomba numbers derived from the D-0554 basis ($0.0089 a page), not the D-0554 card rows themselves; rule 2(b) cannot be checked against the table one to one.

Group B: aiark (rule 3 says break; flagged for CTO):

| File | Old -> new | Why it is the D-0555 correction, not a bug |
|---|---|---|
| `dt-0119-09-route-cap` | `{}` 0.0026335 -> 0.026335 (size 1 stays 0.0026335 / bound 0.002634) | per result; an omitted size is 10 rows; the gateway refuses an omitted size anyway (missing_params, no provider call) |
| `dt-0119-11-scale` | aiark old-path 50 x 1 unit 3.1671 -> 10.0471 | main's old path priced one aiark person at $0.0026335 / 10; P0-2 (max(sample, basis)) lifts it to $0.0026335 |

The aiark model-first card stays 20.259525 / 1013 / 1165 (D-0554).

Group C: flags-off and stamp fixtures (rule 4 says never re-pin; flagged for CTO):

| File | What moved |
|---|---|
| `flags-off-digests.json` | x_posts_300 / g4_live / g4_full: `mission` digest only (pricedUnder 5). g1 / g2: mission, planView, finalView, notices, events, ledger (tomba price). workbook and providerCalls unchanged |
| `stage3-flags-off.json` | plan digests (pricedUnder 5); status charge 349 -> 395 (tomba); rows and file unchanged |
| `golden-quote-parity-baseline.json` | pricedUnder 4 -> 5 (6 lines) |
| `dt-0119-12-price-sync` | revision 4 -> 5 |

Proof the flag guard is intact: the PR's code on main's data passes all 24 files unchanged (419/419, byte-identical). D-0555's price data is not behind a flag, so a flags-off run sees the new tomba price and the revision 5 stamp.

## Fix 1 (D-0561, Gate 2 r1 P0s)

- P0-1: a declared per-request ceiling is applied by `callMoney` to ONE request after the planning share of the original money (`perRequestCapUsd`); the gateway no longer pre-clamps the pool. Pins: `tests/dt-20261212-cost-drift-pr2-fix1.test.ts` (P0-1 a–e).
- P0-2: a stage priced with a count-specific declared floor carries `quote_floor` (planner and B2B writers); a count edit recomputes the floor at the new count and keeps only a higher OBSERVED cost (`stageQuoteFloorCostUsd`). An edit to N = a fresh card at N. Pins: same file (P0-2 a–d, plus approval re-price).
- P0-3: an endpoint whose correction declares `reported_charge.path` is read there when the answer carries no cost header at all, before the status rule (`src/lib/treg/reportedCharge.ts`); a malformed header keeps the header path, unchanged. Header wins over body; bad values are no report. Pins: same file (P0-3 a–d).

### Fix 1 re-pins (CTO rulings)

| File | Class | Old -> new |
|---|---|---|
| `dt-20261209-x-replies-edit-price` (4 pins) | stamp only | pricedUnder 4 -> 5; the other 16 fields of each pin byte-identical, all prices included |
| `dt-20261209-x-replies-p1` (3 pins) | stamp only | pricedUnder 4 -> 5; the other 16 fields of each pin byte-identical, all prices included |
| `people-step-implied` (3 rows) | tomba D-0554 floor (one page at 5 rows): +49 max, hold re-rounded | hold/max 357/311 -> 414/360, 834/725 -> 890/774, 2352/2045 -> 2408/2094; per company 2 and items 15 unchanged; holds are the code's own computation |
