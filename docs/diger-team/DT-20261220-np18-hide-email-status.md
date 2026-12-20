# DT-20261220-np18-hide-email-status (NP-18 PR-1): hide e-mail verification status from the customer

Decision: D-0662 (non-brain PR-1; S6 prompt guards are Senior Developer's separate PR). Base: `origin/main` `9fc95f72`.

## What changed

- **Structure helper (`src/lib/agentMission/contactFinders.ts`)**: added `emailStatusKeysOf(steps, stage)` to identify e-mail status columns by structure only (`contact_steps`, `status_of`, and `statusKeyOf(emailKey)`), never touching phone status columns.
- **Customer workbook, CSV, and live sheet (`agent/src/workbook.ts`)**:
  - `layoutOf` excludes `emailStatusKeysOf(plan.contact_steps, stage)` from the customer's sheet, CSV, live snapshot, and shaped downloads while keeping stored row data and `withCompanyMailboxes` intact.
  - Added D1 derived column `«إيميل شخصي»` (`__extra_<column_key>`, keeping blank cells empty under `markMissingCells`) when `running` is false and a row's e-mail status cell carries a secondary personal address.
- **Plan card and editor (`src/lib/agentMission/plan.ts`, `src/lib/agentMission/planEdit.ts`, HoCR G1 P1-1)**:
  - `customerPlanView` and `planEditorView` hide e-mail status columns from both `columns` and `hidden_columns` (and `sample_rows`).
  - `applyPlanEdits` keeps `emailStatusKeysOf` keys in `stage.columns` and out of `hidden_columns` across column-toggle round trips so no e-mail status switch ever appears and admin CSV keeps all statuses.
- **Admin sidecar (`agent/src/workbook.ts`, `agent/src/runMission.ts`, HoCR G1 P1-1 / P2-2 / P2-3)**:
  - Added `buildContactStatusAdminCsv(plan, rowsIn, companyMailboxes?)` reading keys from `contact_steps` / `status_of` after `withCompanyMailboxes`.
  - `runMission.ts` writes `admin/contact_status.csv` in a `try/catch` before `buildMissionFiles`.
- **Fixed customer copy (`src/lib/contactExpectation.ts`, `src/app/services/page.tsx`, `src/lib/servicesCatalog.ts`)**: removed e-mail verification status claims from `CONTACT_EXPECTATION_AR`, `/services` core B2B subtitle, and service `bdb522a`.
- **Tests (`tests/np18-hide-email-status.test.ts`, `tests/round32-customer-csv.test.ts`, and 4 replay test updates)**: added M1–M5 (including full `buildMissionFiles -> readDeliveredWorkbook -> billedUnits` parity per HoCR G1 P1-2), C1–C9, T1–T2, H1, and editor round-trip coverage; updated e-mail status header assertions in the 4 replay suites.

## Boundary

- Untouched: `src/lib/legalText.ts`, `agent/src/finalize.ts`, legacy jobs path, `agent/src/llmPlanner/*`, `places.ts`, `ingest.ts`, `httpCall.ts`, `src/lib/agentMission/billableRows.ts`, `agent/src/workbookBilling.ts`, `src/lib/server/decisionMakerPricing.ts`, `agent/src/engine/*`, `emailVerification.ts`.
