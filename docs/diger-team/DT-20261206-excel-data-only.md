# DT-20261206-excel-data-only (D-0499, D-0503, D-0504)

**Goal:** Customer Excel workbooks hold data sheets only; methodology lives in a hash-bound JSON sidecar for the one-page PDF, with older summary-sheet deliveries supported as fallback.

## What changed
- **Workbook sheets helper (`src/lib/agentMission/workbookSheets.ts`):** Pure helpers (`hasSummarySheet`, `summarySheetOf`, `dataSheetsOf`) distinguishing data-only workbooks from older deliveries by the first sheet's reserved name (`SUMMARY_SHEET_AR`).
- **Workbook & methodology extraction (`agent/src/workbook.ts`, `src/lib/agentMission/methodology/readWorkbook.ts`):** `buildMissionFiles` extracts `methodologyOfWorkbook(wb)` before removing the summary sheet (unless `keepSummarySheet: true` in legacy-shape tests).
- **Stored methodology & loader (`src/lib/agentMission/methodology/stored.ts`):** Create-only `result/methodology-<sha256>.json` (version 1, max 256 KiB, hash-checked) and `loadMissionMethodology` (stored first, older workbook summary fallback, 503 on storage errors, 409 when absent).
- **Worker sidecar write & P0 resilience (`agent/src/runMission.ts`):** Bounded 3-attempt sidecar write; on failure, flags `methodology_not_stored` and continues normal workbook delivery and settlement.
- **Route, billing, CSV, card & customer copy (`src/app/api/jobs/[id]/methodology/route.ts`, `agent/src/workbookBilling.ts`, `agent/src/finalize.ts`, `src/lib/server/csvFromExcel.ts`, `src/lib/agentMission/deliveredTable.ts`, `src/lib/agentMission/customerActions.ts`, `src/lib/agentMission/customerView.ts`, `src/lib/agentMission/methodology/missions.ts`, `src/lib/customerMessage.ts`, `src/lib/methodologyOffer.ts`, `src/functions/shared/llmClient.ts`, `src/components/landing/data.ts`):** Updated readers to use `dataSheetsOf`, removed the methodology CSV button from the card, switched the PDF route to `loadMissionMethodology`, and applied Designer's approved Arabic copy.
- **Tests (`tests/dt-20261206-excel-data-only.test.ts`, `tests/dt-20261206-excel-data-only-route.test.ts`, and updated fixtures/suites):** Added data-only, sidecar equivalence, loader, route, P0 3-failure delivery resilience, 409 PDF refusal counter, and mutant tests.

## Scope & SQL
- **Tier A:** `src/app/api/jobs/[id]/methodology/route.ts`, `agent/src/workbookBilling.ts` (Lead Architect marked hunks from TP plan; charge order unchanged).
- **SQL:** NO (no migrations, no schema changes).
