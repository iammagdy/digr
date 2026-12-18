# DT-20261218-treg-drift-nightly: nightly TREG hold drift check

**Decision:** D-0649, Phase 2. **Tier:** A (`costDrift` feeds the `sync-prices` report).

**What it does:** every night it checks, at 0 USD, that TREG still holds and bills each catalog endpoint the way our stored basis says. The check is **report only**: it never writes a price, an entry, a route, a quote or a hold.

## What changed

### `src/lib/treg/costDrift.ts`

`CostBasis.hold` is a new `HoldBasis` field. It holds how one call is held and billed:

| Field | Stored side (our `cost.bill`) | Live side (TREG `/catalog/endpoints/<id>`) |
|---|---|---|
| `block` | `bill.block ?? 1` | `per` (read as a block only where TREG reserves rows) |
| `callFeeUsd` | `bill.call_fee_usd ?? 0` | `call_fee`, in USD |
| `reserveDefault` | `bill.rows.default` | `reserve.rows.default.value` |
| `reserveMax` | `bill.rows.max` | the smaller of `reserve.rows.max` and `platform_max` |
| `reserveParam` | `bill.rows.path` | `reserve.rows.param` or `table[].times`, without `body.`/`query.`/`queryParams.` |
| `reserveSent` | `send: true` or `count: "items"` | — |
| `worstCaseUsd` | — | `worst_case`, in USD |
| `unitUsd` | — | `usd_default ?? usd` (`usd_min` for a priced list) |
| `estimateUsd` | our estimate of the default request (`callEstimateUsd(unitCost)` at `billRowsOf(endpoint, {})`, else the omitted-size rows), or `hold_usd` when that is higher | — |

**Currency to USD:** one currency unit is `usd × (per ?? 1) / value` USD, because `usd` is the price of one unit.

**When fields are compared:**
- Stored fields exist only when the endpoint declares a bill. Without a bill, they are `undefined` and nothing is compared for them.
- The new fields never add to `unobserved`. Every existing verdict, reason and test is unchanged.

**New reasons** (all report only):

| Reason | Fires when |
|---|---|
| `block_changed` | The endpoint has a bill and TREG reserves rows, and TREG's block differs from ours. |
| `fee_changed` | The endpoint has a bill, and TREG's call fee in USD differs from `bill.call_fee_usd ?? 0`. |
| `reserve_default_above_sent` | **U2.** On the same rows field, the entry does **not** send its rows, and TREG's default is above our `bill.rows.default`. |
| `reserve_max_below_ours` | TREG's row maximum (or platform maximum) is below our `bill.rows.max`. |
| `reserve_param_changed` | TREG reads the rows from a field other than our `bill.rows.path`. |
| `hold_above_estimate` | TREG's hold for the request the gateway sends by default is above our estimate. It is checked on any endpoint, with or without a bill, and only when the unit price is the same. |

**How `hold_above_estimate` works:**
- **The hold:** units × unit price, rounded up to whole blocks, plus the fee, and at least `worst_case`. The units are the rows we send on TREG's field, else TREG's default, else 1.
- **Same price only:** a new price is the price-sync row's job, and `cost_rise` covers a rise above its factor.
- **Residual:** it is skipped when any earlier reason has already fired, because that reason explains the higher hold.

### `scripts/capabilities/sync-prices.ts`

- New `--json <path>` option. It writes the same run as data: date, healthy, states, drift / proven_unchanged / incomplete counts, the endpoints not read live, and the drift and incomplete rows.
- `--apply` and the markdown report are unchanged.

## Nightly team script (not in the repo)

**Path:** `/srv/diger-team/shared/nightly/treg-drift.sh`. It runs on the CTO's schedule.

**Steps:**
1. Make a fresh, shallow clone of `main` from the public GitHub URL, with every credential helper disabled. The clone is read only, with `node_modules` linked read only.
2. Run `timeout 30m npx tsx scripts/capabilities/sync-prices.ts --date <UTC day> --scope all --out <md> --json <json>`.
   - It runs in an **empty environment** (`env -i`), so no key or secret can reach it.
   - It never uses `--apply`.
3. Write `/srv/diger-team/shared/reports/treg-drift/YYYY-MM-DD.md` and `YYYY-MM-DD.json`.
   - Line 1 of the `.md` is `drift N, incomplete N, runtime Ns`.
   - Line 2 counts the drift rows that are new or changed since the newest earlier report. The section of the same name lists them, so a reader can skip the drift that was already there.

**`incomplete` on line 1** counts what the run could **not** check: the endpoints not read live, plus 1 when the metadata health check failed. A row whose basis leaves a field unstated is a normal verdict. It is shown on line 3 as "Basis incomplete" and does not change the exit code.

**Exit codes:**

| Code | Meaning |
|---|---|
| 0 | No drift. |
| 3 | Drift. This wins over an incomplete run. |
| 4 | Timeout, failed run, `main` without `--json`, or the run is incomplete. |
| 2 | Setup error: the clone failed or `node_modules` is missing. |

**Overrides for a pre-merge run:**
- `TREG_DRIFT_REPO_URL` and `TREG_DRIFT_REF`: a local repository path and branch name.
- `TREG_DRIFT_OUT_DIR`: the report folder.
- `TREG_DRIFT_TIMEOUT`: the time limit.

## Proof

- `tests/dt-20261218-treg-drift-nightly.test.ts` has:
  - one fixture per new reason, and each fires alone;
  - a no-drift fixture;
  - U2: a send-less default that rises must flag, and the same rise on a sending entry must not;
  - counter-cases: the price file and price rows are the same as for the matching answer; a small price change is never `hold_above_estimate`; an earlier reason suppresses it; an answer that states no hold field adds nothing; the JSON counts.
- The existing drift suites run unmodified.
- On the live catalog (rev 7), the 48 rev-7 ids report no new reason. The handoff NOTE has the first real run's counts and runtime (U10).
