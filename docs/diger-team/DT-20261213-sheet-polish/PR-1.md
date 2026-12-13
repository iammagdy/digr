# DT-20261213-sheet-polish: PR-1 (Grid fits 1280/1440 and never shrinks mid-run)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-sheet-polish/PLAN-v2.md` (sha256 `e834b8f95b21a2934bdf1b93f1dd83f58997f281a82e857371a0dfeb6fde4469`)

## Changes
1. **Added `src/lib/agentMission/stage2/liveSheetFit.ts`:**
   - `headerFloorWidth`, `KIND_FLOOR`, and `colFloorWidth`: allow shrinkable columns to flex down to their kind floor or header floor (`long` gives way first at `140px`), while keeping `number` and `emptycol` fixed.
   - `nextMaxLens`: monotonically remembers the longest cell length per column for a given sheet/mission key so columns never shrink mid-run when scrolling, and reset to narrow when `missionId`, `stageKey`, `headers`, or column count changes (P2 folded).
2. **Updated `src/components/mission/LiveSheetGrid.tsx`:**
   - Wired `colFloorWidth` into `colStyle` (`flex: ${col.grow} 1 ${col.w}px`, `minWidth: floor`) and `totalW` (sum of floors instead of natural widths, so the 04c 7-column sheet has `783px` inner min-width and fits `1280` and `1440` panels without horizontal scrolling).
   - Wired `nextMaxLens` keyed by `${missionId}\u0001${stageKey}\u0001${headers}` using `maxLensMemo` ref (accepted optional `missionId?: string` prop).
3. **Tests:**
   - Added `tests/dt-20261213-sheet-fit.test.tsx` (5 tests: `FIT-1280/1440` + `>10` cols counter, `HEADER-NEVER-CLIPPED` + counters, `LONG-TEXT-SHRINKS-FIRST` + counter, `STABLE-WIDTH` + `missionId`/key/col-count reset counters, `WIRING`).
   - Updated the 4 layout pins in `tests/dt-20261212-livesheet-layout.test.tsx`.

## Verification
- Fail-first on `origin/main` (only `liveSheetFit.ts` + new test): `1. FIT-1280/1440` and `5. WIRING` failed (`min-width:1088px` vs `783px`); `2`, `3`, `4` passed.
- Mutants `M1`, `M2`, `M3`, `M4`, `M6`: all 5 turned RED (`exit=1`) and reverted (`M5` equivalent per plan).
- Named suites (`dt-20261213-sheet-fit`, `dt-20261212-livesheet-layout`, `stage2-live-grid`, `stage2-live-sheet-ui`): `4/4` files passed, `39/39` tests passed.
- Push gate (D-0274): `npx tsc --noEmit` exit `0`, `npm run agent:typecheck` exit `0`, `npx vitest related --run` on the 4 code/test files passed (`0` failures).
