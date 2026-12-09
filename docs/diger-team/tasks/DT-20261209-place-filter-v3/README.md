# DT-20261209-place-filter-v3

- **Task:** `DT-20261209-place-filter-v3` (`place filter v3: filter by the row's own place`).
- **Decision (D-0522):** Filter only by the row's own place; rows with unknown or other-place values are not delivered and not charged.
- **Amendment (D-0532):** Edit price, hold, and yield ignore the trusted place filter (matching `main`); funded company route keeps no `place_keys`.
- **Gates:** Code Reviewer Gate 1 r1 (8/8 must-pass, P0-1 fixed by amendment); Head of Code Review Gate 1 r1+r2 GREEN on `7b0e0444`.
- **Tests:** `tests/dt-20261209-place-filter-v3.test.ts` (31) + `tests/dt-20261209-place-filter-v3-edit-price.test.ts` (12).
- **Plan:** See [PLAN.md](./PLAN.md).
