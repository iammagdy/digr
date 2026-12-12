# DT-20261212-catalog-cost-drift · PR-1 (report only)

D-0555. Base `b4eefe2b`. No price, route, quote, approval or settlement changes. The held-endpoint quote view, the CI fingerprint pin and the price corrections are not in this PR.

## What it adds

| Item | Where | What it does |
| --- | --- | --- |
| F4 | `scripts/capabilities/sync-prices.ts` `report()` | A $0 (or invalid) price prints `—` in the points column instead of ending the run with "cost per record must be positive". |
| F2 | `src/lib/treg/costDrift.ts`, `buildPriceSync(...).drift` | Compares the stored cost basis with TREG's live answer for every live, sellable direct endpoint, **before** the declared/pinned escape. Three lists: `drift`, `proven_unchanged`, `incomplete`. The existing rows and the price file are unchanged. |
| F5 | this runbook | The daily dry run of `sync-prices` (no `--apply`). |
| F7 | `src/lib/treg/actualsReport.ts`, `scripts/capabilities/actuals-report.ts` | Actual settled charge vs the gateway's estimate, per endpoint, from a read-only export. |

### F2 triggers (any one → `drift`)

1. `billing_class_changed`: per row (unit in `PER_RECORD_UNITS` or type `per_result`) ↔ per call.
2. `cost_rise`: above 1.25×. A per-row basis is compared per row; a per-call basis per call and per row at the largest page.
3. `limits_changed` (per-call basis only): the size input's name, default, minimum, maximum or enum, the gateway's omitted-size rows, or the reserve's row parameter/maximum. At the same call price, maximum 1 → 100 makes a row 100× cheaper.
4. `empty_billed`: a failed or empty call went from free to billed.
5. `reported_charge_changed`: a reported charge appeared or changed.
6. `settle_count_changed`.

Not drift: a renamed unit in the same class at the same price, reworded notes, a bound change on a per-row basis. A field that one side does not state makes the row `incomplete` (never `proven_unchanged`). The snapshot does not store the reserve, settle or reported-charge fields, so most rows are `incomplete` today; that is the honest answer.

## F5 · Daily dry run

The repository schedules nothing. The operator's routine runs, once a day, from the repository root:

```sh
npx tsx scripts/capabilities/sync-prices.ts --scope all --date "$(date -u +%F)" --out /tmp/diger-price-sync-$(date -u +%F).md
```

- Never with `--apply`. The routine sends the report to CTO; nothing merges on its own.
- Read the `Cost basis drift` section first. A `drift` row means the stored basis no longer describes how the call is billed: open a cost review before quoting on it. A `(declared price)` mark means the id already has a declared correction and drifted again.
- An outage or a mass of unverified answers is reported in the header; the drift lists then cover only the endpoints that answered.

## F7 · Actuals report

1. CTO (or the operator) exports, read-only, the settled calls of the period as JSON: `endpoint_id`, `status`, `cost_usd`, `estimate_usd` from `mission_calls`, and `is_estimate` from the joined `provider_costs` row. No customer fields are needed.
2. Run:

   ```sh
   npx tsx scripts/capabilities/actuals-report.ts --in /tmp/actuals.json --label "2026-12-05..2026-12-12" --out /tmp/actuals.md
   ```

3. Counted: settled charges (`is_estimate` false) of answered calls (`ok` or `empty`) with a positive charge and estimate. Skipped rows are counted by reason. A review is proposed when the p90 of actual/estimate is above 2× on 3+ calls, or one call is above 5×.
