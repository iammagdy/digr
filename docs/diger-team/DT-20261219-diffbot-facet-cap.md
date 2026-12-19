# DT-20261219-diffbot-facet-cap: a declared per-request cap so a dearer TREG rate is refused for free (revision 9)

- Tier A money. Base: origin/main 60065d16. Plan: Gate 1 r2 GREEN (Head of Code Review), CTO design check approved.
- Cost: 0 USD. No prod, no paid call, no live key. TREG's public metadata only (free GETs of the 2 catalog pages, 2026-12-19).
- Changed: `src/lib/treg/billRows.ts`, `src/lib/treg/requestCap.ts` (new), `agent/src/gateway.ts`, `src/lib/modelPlanner/exploration.ts`, `src/functions/shared/tregClient.ts`, `src/lib/modelPlanner/stageCall.ts`, `data/treg/price_sync.json` (revision 9), `src/lib/treg/priceRev.ts`, the revision pins, and the tests below.

## 1. The bug, with numbers

TREG's public metadata (fetched 2026-12-19, same as 2026-12-18) for both diffbot search ids says:

- "Export 1 entity record" = 25 credits = **0.0299 USD** per record (`usd_default`). That is our price.
- "Export 1 facet query record" = 100 credits = **0.1196 USD** per record (`usd`, and `fallback.value` 100).
- "A query holding the word `facet` is priced as a facet query". The hold is the rate × `size`.

Our rev-7 bill seals `size` (default 10, max 100, send). The estimate is 0.0299 × rows. The gateway header today:

- The cap is `callMoneyCapUsd` = 20 × estimate (`src/lib/server/callBudget.ts:48`).
- These ids declare no `max_call_usd`, so `declaredRequestCapUsd` (`src/lib/modelPlanner/pricing.ts:137`) is null.
- TREG accepts any header ≥ its hold, then bills its real rate.

| size | our estimate | normal hold | facet hold | header today (up to) | facet accepted when money left ≥ (HoCR G2, measured with the key-pool attempts split) | under-charge per call |
|---|---|---|---|---|---|---|
| 10 | 0.299 | 0.299 | 1.196 | 5.98 | ~5 USD (headers 1.25–1.495) | up to 0.897 (4×) |
| 50 | 1.495 | 1.495 | 5.98 | 29.90 | ~50 USD | up to 4.485 |
| 100 | 2.99 | 2.99 | 11.96 | 59.80 | ~50 USD | up to 8.97 |

So rev-8 doc lines 24, 30 and 115 are wrong: it is not always a free 402. When the job has enough money left, TREG accepts the call and bills up to 4× what we charge.

Other money paths send the same 20× header with no declared cap. They are the same bug:

- `src/lib/modelPlanner/exploration.ts:337` and `:404` (planner exploration)
- `src/functions/shared/tregClient.ts:395` (stage calls, `headerFromBudget`, set by `src/lib/modelPlanner/stageCall.ts:63`)
- `src/lib/server/adminLookup.ts:389` (admin lookups)

Gate 1 corrected two parts of this list:
- The stage path is not just "the same bug": its estimate is the step's 10-row value while it sends up to 100 rows (§2.1).
- Admin lookups cannot reach either diffbot search id (reverse-lookup ids only), and exploration's per-request money (0.05, constants.ts:37) is already below the smallest facet hold (0.1196). The exploration cap stays, so one rule applies everywhere. adminLookup is not changed (see Known limits).

The funded delivery path is already safe: `poolUsd = min(pool, estimate)`, so the header is the estimate and a facet call gets a free 402.

## 2. Decision: a declared per-request cap (`bill.request_cap_x`), not a declared rate rule

**Chosen: HoCR option 1, made generic.** A price-sync bill may declare `request_cap_x`: one request carries at most `request_cap_x` × the call's own estimate (rows × usd + fee, whole blocks; whatever `callEstimateUsd` gives). It is never below the estimate or TREG's published hold (the existing `minBound`). Diffbot search declares `1.2`.

How each case comes out:

- **Normal query:** hold = estimate ≤ header ≤ 1.2 × estimate. TREG accepts and bills ≤ the estimate. Price and quote are unchanged.
- **Facet query:** hold = 4 × estimate > 1.2 × estimate ≥ header. TREG refuses with a free 402 (0 billed). Our reservation settles at 0.

Why this and not a rate rule:

1. **No word list, no names.** The code reads one number from data. The cap catches *any* TREG rule that bills above 1.2 × our estimate, whatever triggers it: the word `facet`, a company literally named "Facet…", a missing query (`fallback`), or a future surcharge. A declared rate rule would have to copy TREG's text-matching exactly. Any miss (case, word boundaries, a name) under-charges again. That is a substring language in data, and a new attack surface.
2. **Scales with rows by itself.** It is a ratio of the call's own estimate, so size 10/50/100 (and blocks, fees) need no extra data. The existing flat `max_call_usd` (D-0551) cannot express a cap that grows with `size`.
3. **Prices do not move.** `usd` and `bill.rows` are unchanged. `unitCost`, `callEstimateUsd`, `declaredRowUsd` and `/services` do not read the new key. Non-facet quotes stay byte-identical.
4. **Why 1.2:** the same headroom factor as D-0551 (`declaredRequestCapUsd`) for rounding. It must be ≥ 1 (the normal hold equals the estimate) and < 4 (facet / normal). 1.2 leaves 3.33× margin below the facet hold.

**What we give up:** a customer who really wants a facet query from these 2 ids cannot get one. It fails as an ordinary failed source (free 402). Today such a call is under-charged, so refusing it is the correct money behaviour. Selling facet queries at their own price would be a separate product decision.

### 2.1 The stage path prices and caps the rows it sends (HoCR G1 P1-1)

The stage path (`stageCall.oneCall` → `tregClient` with `headerFromBudget`) uses `step.facts.callEstimateUsd`. That is the estimate at 10 rows (`callEstimateUsd(callCost)` default, validate.ts:215/228/290, pricing.ts:172). But the stage sends `size` = pageRows, from 1 to 100 (stageCall.ts:51, interpreter.ts:58, missionEngine.ts:165). A cap of 1.2 × the 10-row estimate (0.3588) is too small for a 13–50 row page and too big for a 1–3 row page.

**Rule:** for an id whose bill declares `request_cap_x`, the stage path seals the rows like the gateway does, then takes BOTH the estimate and the cap from the rows sent: `estimate = usd × rows sent (whole blocks) + fee`, `cap = billRequestCapUsd(estimate)`. Every other id keeps `step.facts.callEstimateUsd` and no cap, so nothing else moves on that path.

**Worker rule:** the worker never reads the 10 MB catalog snapshot (types.ts:108, recipes.ts:84). So stageCall.ts does not call `loadTregCatalog()`. A new small module, `src/lib/treg/requestCap.ts`, reads only `data/treg/price_sync.json` (34 KB, already bundled through catalog.ts). A test proves its estimate equals the gateway's `estimateCallUsd` on the sealed params for every capped entry (C8; probe: 0 mismatches over sizes 1..100 × 2 ids).

Stage matrix, diffbot search, `maxTregAttempts` = 4, real `callMoney` on 60065d16 (`live/amend1-probe.log`):

| pageRows | money left | header main | header | estimate | normal hold | facet hold | main normal / facet | normal / facet |
|---|---|---|---|---|---|---|---|---|
| 1 | 5 / 50 / 500 | 1.25 / 1.495 / 1.495 | 0.03588 | 0.0299 | 0.0299 | 0.1196 | ACCEPTED / **ACCEPTED** | ACCEPTED / free402 |
| 3 | 5 / 50 / 500 | 1.25 / 1.495 / 1.495 | 0.10764 | 0.0897 | 0.0897 | 0.3588 | ACCEPTED / **ACCEPTED** | ACCEPTED / free402 |
| 10 | 5 / 50 / 500 | 1.25 / 1.495 / 1.495 | 0.3588 | 0.299 | 0.299 | 1.196 | ACCEPTED / **ACCEPTED** | ACCEPTED / free402 |
| 13 | 5 / 50 / 500 | 1.25 / 1.495 / 1.495 | 0.46644 | 0.3887 | 0.3887 | 1.5548 | ACCEPTED / free402 | ACCEPTED / free402 |
| 25 | 5 / 50 / 500 | 1.25 / 1.495 / 1.495 | 0.897 | 0.7475 | 0.7475 | 2.99 | ACCEPTED / free402 | ACCEPTED / free402 |
| 50 | 5 | 1.25 | 1.794 | 1.495 | 1.495 | 5.98 | free402 / free402 | **ACCEPTED** / free402 |
| 50 | 50 / 500 | 1.495 | 1.794 | 1.495 | 1.495 | 5.98 | ACCEPTED / free402 | ACCEPTED / free402 |
| 100 | 5 / 50 / 500 | 1.25 / 1.495 / 1.495 | 3.588 | 2.99 | 2.99 | 11.96 | free402 / free402 | **ACCEPTED** / free402 |
| 50, 100 | 1 | 1 | none | 1.495 / 2.99 | | | free402 / free402 | **budget_stop** (0 calls) |

Totals over 9 sizes (1, 2, 3, 10, 12, 13, 25, 50, 100) × 4 money levels (1, 5, 50, 500):
- **Normal:** 30 of 30 accepted on main stay accepted, including HoCR's 8 (pageRows 13/25 × 5/50/500 and 50 × 50/500).
- **Facet:** 17 accepted on main become a free 402, including HoCR's 6 (pageRows 1–3). 0 facet calls are accepted under.
- **Two deliberate changes, both money-correct:**
  - 4 normal pages that main sent with a header below their own normal hold (a free 402) are now accepted and billed exactly the estimate: pageRows 50 at 5 USD left, and 100 at 5/50/500. The price per row is unchanged.
  - 2 pages whose money left (1 USD) is below their own normal hold are now a budget stop before any request (0 calls). On main they were sent and refused for free by TREG.
- **The P1-1 mutant** (cap from `facts.callEstimateUsd`) refuses 6 of 6 normal pages at pageRows 13/25/50 × 50/500 (S3 kills it).

**Must-pass wording:** "estimate ≥ TREG hold, **or refused** before reserve with 0 calls". The facet call is refused **by TREG with a free 402 (0 billed, settled 0)**, as HoCR proposed. It is not refused by us before the request: that would need us to read the query text, which the order forbids. The test proves 0 USD billed and 0 USD spent on every ledger.

## 3. The field: `bill.request_cap_x`

- Where: a price-sync entry's `now.bill`, next to `rows`, `block` and `call_fee_usd` (`src/lib/treg/billRows.ts` `CatalogBill`).
- Value: a number from 1 to 3 (`MAX_REQUEST_CAP_X`) with at most two decimals (compared with a 1e-9 tolerance, so 1.1 and 1.15 are valid).
- It needs sealed rows: `rows.send: true` and not `rows.count: "items"`. Otherwise the validator refuses the file (`invalid bill request cap for <id>`).
- Meaning: ONE request carries at most `request_cap_x` × the call's own estimate (the rows sent, whole blocks, plus the call fee), rounded up to the micro-dollar (`billRequestCapUsd`). The header is never below the estimate or TREG's published hold (the existing `minBound`, `callMoney` `holdUsd`).
- Readers: the gateway (the smaller of `declaredRequestCapUsd` and `billRequestCapUsd`; never on the funded path), exploration (both `callMoney` calls), and the stage path (`stageCall.oneCall` → `cappedCallOf`, which reads only `price_sync.json` and passes `callEstimateUsd` and `requestCapUsd` to the client). No pricing reader reads it: `unitCost`, `callEstimateUsd`, `declaredRowUsd`, quotes and `/services` are unchanged.
- Data: `diffbot.companies.search` and `diffbot.people.search` declare `1.2` (`since` 2026-12-19, `sinceRev` 9). Unapproved cards priced under revision 8 or older on those 2 ids are re-quoted (same price, new stamp) with 0 money calls; approved cards keep their price.

## 4. Evidence

| check | result |
|---|---|
| facet query, gateway, 2 ids × size 10/50/100 × money 5/50/500 × planning/execution (M1) | free 402 every time, header ≤ 1.2 × 0.0299 × size, 0 billed, every ledger back at its start |
| normal query, gateway, size 10/50/100 at money 500 (M2/M3) | header 0.3588 / 1.794 / 3.588 (≥ the estimate), billed 0.299 / 1.495 / 2.99 |
| estimate, row price, unit cost, quotes of 10/50/100/1000 rows (M3) | equal to origin/main's numbers (hard-coded) |
| exploration and stage call, facet (M4) | free 402; stage headers 0.10764 (3 rows) and 0.897 (25 rows) |
| stage matrix S1 (normal, pageRows 1/3/13/25/50/100) | accepted at 0.03588 / 0.10764 / 0.46644 / 0.897 / 1.794 / 3.588, billed 0.0299 × rows |
| stage matrix S2 (facet, pageRows 1/2/3/10/50/100 × 5/50/500) | free 402, 0 spent, 0 held |
| S3 (pageRows 25) | the client gets estimate 0.7475 (not 0.299) and cap 0.897 |
| S4/C7 other ids on the stage path | options deep-equal to main's; `cappedCallOf` is null for every other catalog id |
| S5 (pageRows 50, money 1) | budget stop, 0 requests, 0 spent |
| C1/C4 other ids | same cost, estimate, declared cap; no bill cap; `priceChangedSince` moves only the 2 ids (7 → 9); enrich entries byte-identical |
| C3 `/services` | 0 pagePrice rows change |
| C6/C6b breaker | a `route_max_cost` 402 leaves the diffbot ids closed, no alert (also 3 in a row); a credit 402 trips as on main with 1 `credit_exhaustion` alert |
| C8 worker estimate = gateway estimate (CI file `tests/dt-20261219-request-cap-worker-estimate.test.ts`) | equal for every capped entry, rows 1..max and absent |
| C9 adminLookup | no lookup candidate declares a cap |

Tests: `tests/dt-20261219-diffbot-facet-cap.test.ts`, `tests/dt-20261219-request-cap-worker-estimate.test.ts`. The fake TREG lives in the tests only. The probe numbers come from `scripts/amend1-probe.mts` (run on 60065d16, no network, 0 USD).

## 5. Known limits (no code in this PR)

- **adminLookup (Gate 1 P2-3):** it passes a unit price (`entry.usd`) as the call estimate (adminLookup.ts:389). A `request_cap_x` on a record-priced lookup id would cap at 1.2 × ONE record and refuse every call, so admin lookups do not apply the cap. No lookup candidate can reach a capped id today, and test C9 fails the day one does.
- **The normal hold is not live-verified (Gate 1 P2-4):** "a normal query is held at 25 credits × size" is TREG's documented `table_default`. It was not observed live. If TREG held every query at the dearer `usd` (0.1196 per record), every diffbot search would become a free 402. Money stays safe, but the capability is lost. The CTO's 0.001-USD header probe after deploy (§6) and the first live diffbot stage call will show it.
- **Circuit breaker:** from this PR, a `route_max_cost` 402 for any id no longer opens the provider-wide 402 circuit and no longer logs a top-up alert. A real credit-exhausted 402 still does.
- **(A) The S5 budget stop skips the cheaper alternate (Gate 1 r2 P2):** when the money left is below the call's own estimate (pageRows 50/100 at 1 USD), the stage call is now a budget stop before any request. On main the same call was sent, refused by TREG with a free 402 (0 USD), and the stage could still try a cheaper alternate source. With the budget stop that alternate is not tried. No money is at risk either way (both are 0 USD); only that fallback is lost.
- **(B) Price-cap 402s no longer count toward the breaker (Gate 1 r2 P2):** because a `route_max_cost` 402 is not a source failure, repeated facet queries never open the circuit. Only the existing 4-attempt step cap (`tregClient.ts`, per job, step and page) limits the repeats. Each repeat is free (0 USD); the cost is latency only.

## 6. Not confirmed / follow-up

- CTO decision (c9579bad): no live-key call in this task. The proof that a 402 below the hold is free is in the code and the rev-7 live precedent: `classifyTregCharge` reads a `route_max_cost` 402 as a known 0 (tregCharge.ts:53); the gateway books 0; tregClient settles the budget at 0; live precedent in docs/diger-team/DT-20261218-treg-price-holds.md.
- The CTO runs the 0.001-USD header probe himself after deploy. Neither QA nor the implementer makes a keyed call.
- Follow-up (report only, not in this PR): the nightly drift check could flag any live entry whose `usd` > `usd_default` (a dearer published rate) when our bill declares no `request_cap_x`. That would catch the next such id from metadata, not from a word.
