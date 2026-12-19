# DT-20261218-treg-price-holds: catalog price data rev 7, declared bills (Tier A, MONEY, D-0649)

Plan: `architect/work/DT-20261218-treg-price-holds/PLAN.md` (Gate 1 r1 GREEN, P0 0, P1 2, P2 9). Base origin/main 313fa3c0. This PR is plan §11 P1 + P2. Phase 2 (the nightly drift check, plan §10) is a separate PR after this one is merged.
0 USD: public TREG catalog metadata only. No provider calls, no production.
Scope: the website model-planner path (`stageCall` / `executeTregCall`) is out of scope of this task. It is not read or changed here; this task covers the agent gateway path and the catalog data only.

## What changes

49 tools got a free TREG `402 route_max_cost`. TREG holds the rows it reserves in whole blocks, plus a call fee, and when a request asks no rows it reserves its own default. Our estimate priced fewer rows than that, so the hold was above our header.

Now one generic catalog field, `cost.bill`, says how TREG bills ONE call. It is set only from a price-sync entry (`now.bill`), and no code names a tool or provider:

```
bill: { rows?: { path, default, max, send?: true, count?: "items" }, block?, call_fee_usd? }
```

- `rows.path` is where TREG reads the rows. It can be nested, up to 4 segments. `__proto__`, `constructor` and `prototype` are refused.
- `send: true` means the gateway writes `default` when the request asks none.
- `count: "items"` means the rows are the length of a list.
- `block` means rows are billed in whole blocks.
- `call_fee_usd` is a fixed fee once per call.

THE SEAL: the gateway sends exactly the rows it priced.
- It writes the default only when the field is absent and `send` is true.
- It clamps a value above `max` to `max`. It never raises a value.
- It never writes over a parent that is not a plain object. Then the estimate prices `max`.
- A counted list longer than `max` is refused with `missing_params` before anything is reserved, because TREG bills the whole list.
- The seal runs only in the non-contract `!funded` branch. No billed id is a funded addition (test U4).

| file | change |
|---|---|
| `src/lib/treg/billRows.ts` (new) | `billPathSegments`, `billRowsOf`, `billItemsOverMax`, `sealBillRows`, `billProblem` (the validator), `MAX_BILL_ROWS`, `PER_RECORD_UNITS`, `PER_CALL_UNITS` |
| `src/lib/modelPlanner/pricing.ts` | `CallCost.blockRows / callFeeUsd / sealedRows`, set only from a declared bill. `callEstimateUsd` rounds rows up to whole blocks and adds the fee. `declaredRowUsd` (Gate 1 P1-2): a small card pays the whole sealed first call |
| `agent/src/gateway.ts` | The estimate reads `billRowsOf`. Step 4: refuse an over-max list, then seal (non-contract `!funded` only), then build the trace. The call log keeps the sealed request. `tregCallBoundOf` bounds the sealed request |
| `src/lib/treg/priceSyncFile.ts` | `now.bill` and `sinceRev`. Validator: `billProblem`, and the unit may change only per-call → per-record with `bill.rows` declared. `sinceRev` is a whole number from 1 to the file revision |
| `src/lib/treg/priceSync.ts` | The builder carries `now.bill` and `sinceRev` with a new price or a withdrawal |
| `src/lib/treg/catalog.ts` | `CatalogCost.bill`. `SYNCED_PRICE_SINCE`. The crawl correction: 0.38 credit a crawl, minimum 0.0019 USD a call |
| `src/lib/agentMission/catalogPriceGuard.ts` | Gate 1 P1-1: `priceChangedSince` also counts sync entries with `sinceRev`, merged with `Math.max` |
| `src/lib/treg/priceRev.ts` | `CATALOG_PRICE_REV = 7`, new `PRICE_SYNC_SHA256` |
| `data/treg/price_sync.json` | Revision 7: 47 entries with `sinceRev: 7` and `now.bill` (113 entries in total) |

### Gate 1 items folded in

- **P1-1:** the 47 sync ids plus `crawl4ai.web.crawl` change at revision 7. An UNAPPROVED card priced under rev ≤ 6 that reads one of them is re-quoted at approval. An approved job keeps its price. No routed parent moves, so the change causes 0 routed re-quotes.
- **P1-2:** one call is priced as TREG bills it (`pricing.ts` `declaredRowUsd`): `callEstimateUsd(max(rowsPerCall, sealedRows)) / min(rowsPerCall, planned)`.
- **P2 items:**
  - non-object parent (priced at max and never written over)
  - proto segments refused
  - `send` may only be `true`
  - trace after the seal
  - the full Step 10 pin list

### Unconfirmed items kept from the plan

- **U2 Lusha:** `pagination.size` is not one of our inputs. The entry has no `send`, and step 4 drops `pagination`. The estimate uses TREG's default of 25.
- **U1 serpstat:** a nested `params.size` has not been checked live.
- **U3 tavily:** priced at the dearer published row.
- **U5 openmart:** block 10.

## Effects a reviewer should know

1. **/services smallest request rises (from P1-2).** The smallest request now pays the whole sealed first call.
   - At the production cap (`JOB_MAX_POINTS_CAP` 25,000), 19 rows change `pagePrice`, all of them estimates. Examples:
     - predictleads ×8: 358 → 2932 points (tech list 930 → 8652)
     - moz: 120/244 → 549
     - openmart: 136 → 711
     - serpstat top_pages: 108 → 186
   - In the test config (cap 600), 13 rows change, and each one is a rev-7 id.
2. **Exploration.** `openmart.businesses.search` costs 0.0894 USD minimum per call (block 10), so the default 0.05 exploration cap cannot sample it any more. This is correct: TREG would refuse it.
3. **Pins re-pinned:** each change has a `DT-20261218-treg-price-holds (revision 7, D-0649)` comment.
   - `stage3-flags-off.json`: only the 3 `plan` digests changed. A stamp-only state passed against the new pins.
   - `dt09-money-before.json` and `trial-compiled-x-500.golden.json`: `pricedUnder` 6 → 7 only.
   - The crawl, tavily ranking, free-route page, no-minimum and personal-data digests: the values move only for rev-7 ids.

## Proof (real code, `scripts/analyze-real.mts`, base = 313fa3c0)

| Check | Result |
|---|---|
| Free 402 in the matrix (48 tools × request rows × 9 money cases = 2106 cells) | 319 before → **0** after |
| Estimate below TREG's hold | **0** |
| Below cost (our estimate < published bill, rows 1..max) | 29 before → **0** after |
| Full catalog (3281 endpoints, params {} / 5 / 25) | **48** changed, all in the list (47 + crawl). 0 outside the list, 0 listed but unchanged |
| `callMoney`, caps | not changed (no diff in `callBudget.ts`) |

The matrix has 24 cells that go `ok → skip`. All of them are at exactly 0.05 USD of money: 6 weibo tools with no rows asked (the 0.00005 call fee) and 2 openmart tools at 5 rows (block 10). The call is skipped before anything is reserved; it is never a 402.

## Tests

- New `tests/dt-20261218-treg-price-holds.test.ts` (41 tests):
  - T1: bill rows and the seal
  - T2: estimates
  - T3: P1-2
  - T4: P1-1 re-quote
  - T5: validator
  - T6: gateway rig (seal, clamp, list refusal, lusha, funded)
- Mutants on the new money lines: 22 of 25 were killed. The 3 survivors are equivalent:
  - The seal on a funded call: no billed id can be funded (test U4).
  - `tregCallBoundOf` on the unsealed request: `billRowsOf` reads the same rows either way.
  - The `Math.max(uc.usd, …)` floor in `declaredRowUsd`: the call estimate over rows is never below the unit price.

## Phase 2 (NOT in this PR)

The nightly 0-cost drift check (plan §10): `costDrift.ts` gets new reasons (block, fee, reserve default, max, param, hold above estimate). It runs from a read-only clone without `--apply`. It is a separate small PR after this one is merged.
