# DT-20261209-grid-twins: Steady Live Grid Headers

## Customer-Facing Change
- While results are still streaming into the live grid, headers and row 1 now stay steady instead of showing a duplicate identifier column on row 1 and dropping it once row 2 arrives.
- The final delivered file (`buildMissionFiles`) and the completed (`done`) snapshot are unchanged: a 1-row delivery still keeps the column, and multi-row deliveries drop duplicate non-URL identifier columns.
- Reference sheets (for example, company + decision-maker deliveries) keep their identifier-matching columns, and URL-bearing twin columns remain intact.

## Files Changed
- `agent/src/workbook.ts`: added `keyTwinMinDistinct(rowCount, running)` and threaded `running` through `layoutOf`, `fileLayoutsOf`, and `deliveredSheetsOf` (default `false` so final files are unchanged).
- `agent/src/stage2/liveSnapshot.ts`: passed `running: input.status !== "done"` to `deliveredSheetsOf`.
- `tests/dt-20261209-grid-twins.test.ts`: 14 tests covering steady live grid headers/row 1, URL and non-URL identifiers, reference-sheet exemption, unchanged 1-row/5-row files, and counter-cases.
