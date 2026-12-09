# DT-20261209-grid-headers-2 — Steady live grid columns

## What changed for the customer
- While results are still arriving in the live grid, the «ملاحظات التحقق» and «دقة التاريخ» columns are held back so headers do not appear, vanish, or shift mid-run.
- When the run finishes, both columns appear at the end, matching the downloaded Excel file.
- Whenever a sheet's header layout changes (such as when those columns join at completion), older cached rows from the earlier layout are cleared in `useLiveRows` so earlier rows never sit under shifted headers.

## Verification
- `npx tsc --noEmit` (0 errors)
- `npm run agent:typecheck` (0 errors)
- `npx vitest run tests/dt-20261209-grid-headers-2.test.ts tests/dt-20261209-grid-headers-2-hook.test.ts` (12/12 + 7/7 passed)
