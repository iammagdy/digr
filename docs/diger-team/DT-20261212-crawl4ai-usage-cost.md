# DT-20261212-crawl4ai-usage-cost (D-0540)

## Goal
Make job-only `tregCall` rows self-reporting by recording where the booked amount came from (`cost_basis`) in `mission_calls.params` (last key, excluded from `__params_sig`) and emitting one `treg_job_charge` JSON log line, without changing any booked, reserved, or customer-facing amount.

## `cost_basis` Values
- `usage`: terminal response carried `usage.cost` (credits × `$0.001`), used for both `done` and billed `failed`/`cancelled` jobs.
- `headers`: `usage.cost` was absent and all submit/poll cost headers were known; booked amount is the headers' sum.
- `reserved_unknown`: `usage.cost` was absent and at least one poll cost header was unknown, or the job timed out, threw on transport, or failed without usage; booked amount stays the full reservation.
- Absent (no `cost_basis` key, no `treg_job_charge` log): refused submits (e.g. `402`) and all non-job calls (`crawl4ai.web.search`, async non-job-only calls, ordinary listing calls).

## Money-Neutral Proof (T5, measured against `fb011d0c`)
- `T1` (`usage` 3.25 cr, submit header 6500 µ): `charge_usd = 0.00325`, `reserved_usd = 0.05`, `budget = 0.00325`, `committed = [0.00325]`, `callRows = [0.00325]` (identical to `fb011d0c`).
- `T2` (`headers` 1000 µ + 2000 µ): `charge_usd = 0.003`, `reserved_usd = 0.05`, `budget = 0.003`, `committed = [0.003]`, `callRows = [0.003]` (identical to `fb011d0c`).
- `T3` (`reserved_unknown`), `T4c` (failed without usage), `M6t` (timeout), `THR` (transport throw): `charge_usd = null`, `reserved_usd = 0.05`, `budget = 0.05`, `committed = [0.05]`, `callRows = [0.05]` (identical to `fb011d0c`).
- `T4` (failed with `usage` 0.25 cr): `charge_usd = 0.00025`, `reserved_usd = 0.05`, `budget = 0.00025`, `committed = [0.00025]`, `callRows = [0.00025]` (identical to `fb011d0c`).
- `T7` (non-job sync, async non-job-only, ordinary listing): `params_digest` deep-equal to `fb011d0c`, no `cost_basis` key, no `treg_job_charge` log, same amounts (`0.00015` booked, `0.05` reserved).
