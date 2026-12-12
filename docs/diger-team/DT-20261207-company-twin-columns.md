# DT-20261207-company-twin-columns

- **Decision**: D-0485 #6, D-0508
- **Goal**: Drop plan data columns whose values equal the row's own `id` on every row (`sameValues`), while keeping `المعرّف` and preserving reference sheets, contact columns, parent-context columns, and any column containing web links (`http://` / `https://`).
- **Changes**:
  - `agent/src/workbook.ts` (`layoutOf`): compare non-contact, non-link own columns against `[rows.map((r) => r.id)]` (skipped for `referencedKeys` stages).
  - `tests/dt-20261207-company-twin-columns.test.ts`: 35 synthetic tests covering v1 twin removal, exemptions/counters, billing/Stage 4 keys, and the URL-link guard amendment.
- **Verification**:
  - `npx tsc --noEmit`: 0 errors
  - `npm run agent:typecheck`: 0 errors
  - `npx vitest related agent/src/workbook.ts tests/dt-20261207-company-twin-columns.test.ts --run`: 260 files passed, 4379 tests passed, 8 skipped, 0 failed
