# DT-20261219-batch3-p2-cleanup: nightly drift check, P2 clean-up (D-0650, non-money)

Base: origin/main 8a45224b. 0 USD: no provider call, no production, no catalog or bill data, no gateway code. **Report only.**
Closes the Gate 2 P2 items of #896-#899 that sit outside the money files. The money-file P2s are a separate task (DT-20261219-treg-undercharge-sweep).

## What changes

| Item | Where | Change |
|---|---|---|
| drift G2 P2-3 | `src/lib/treg/costDrift.ts` (`liveHoldOf`) | A live answer with no `call_fee` states no fee: `callFeeUsd` is `undefined` (nothing compared), not 0. A stated 0 is still compared as 0. No more false `fee_changed` when our bill declares a fee. |
| rev-8 G2 P2-4 | `scripts/capabilities/sync-prices.ts` (`withoutWithdrawn`) | A `withdrawn` id of the previous price file is removed from the drift lists, counts, JSON and report (the 3 scroll rows). Live ids with real drift stay. |
| new flag (#899 doc, section 6) | `costDrift.ts` (`dearerRateWithoutCap`), `sync-prices.ts` | New report section and JSON key `dearer_no_cap`: live `usd` above `usd_default` while our bill declares no `request_cap_x`. Metadata only. Not drift. |
| drift G2 P2-1, P2-2, P2-4 | `/srv/diger-team/shared/nightly/treg-drift.sh` (team script, outside the repo; the CTO installs it) | Exit codes only 0, 3, 4, 2 (every other status becomes 4). The dependency tree must match the cloned lockfile (exit 2 otherwise). One alert line on stdout is read from line 2 of the report. |
| #896 G2 P2-1 | `DT-20261218-treg-price-holds.md` | One line: the website model-planner path (`stageCall` / `executeTregCall`) is out of scope of that task. |

## What does not change

No price, bill, hold, cap, catalog file, `price_sync.json`, `priceRev.ts`, `gateway.ts`, `tregClient.ts`, `stageCall.ts`, `exploration.ts`, `billRows.ts`, `tregCharge.ts` or money test. `priceSync.ts` is not edited: the price rows and the price file are the same.

## Proof

`tests/dt-20261219-batch3-p2-cleanup.test.ts`: every must-pass case has its counter-case (absent / stated 0 / changed fee; withdrawn / live with drift; dearer with / without `request_cap_x` / equal). A whole `main` run checks the JSON and the report, and that the price file is byte-for-byte the input.
