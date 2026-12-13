# DT-20261213-grid-1280 — Grid 1280 Horizontal Overflow Cue

Plan: `/srv/diger-team/commander/tasks/DT-20261213-grid-1280/PLAN-v1-FROZEN.md` (`sha256: e39c814eab191e192aa4810deebcc1db8b94dc4432150d52b4005493d0812728`).

## Why
At 1280 / 1366 / 1440 (`817` / `903` / `977` px panel widths), an 11-column places sheet needs `1163 px` at its column floors (`144` name, `130` phone, etc.). All columns are reachable via horizontal scroll inside the grid, but without a visual cue or footer buttons customers using a mouse (no horizontal wheel) have no indication that more columns exist to the left.

## What Changed (5 files)
- `src/lib/agentMission/stage2/liveSheetFit.ts`: added `EDGE_EPS_PX = 2`, `HiddenEdges`, `hiddenEdgesOf(scrollLeft, scrollWidth, clientWidth)` (RTL-aware via `Math.abs`), and `scrollStepOf(clientWidth)` (`max(120, round(w * 0.6))`).
- `src/components/mission/LiveSheetParts.tsx`: added `LIVE_COLS_MORE_AR` (`أعمدة أكثر`), `LIVE_COLS_BACK_AR` (`الأعمدة السابقة`), `GridEdges`, `NO_EDGES`, `LiveSheetEdgeFade` (`pointer-events-none`, `z-[5]`), and `LiveSheetColsNav` (`32×32` `h-8 w-8` buttons, high-contrast enabled/disabled states, `flex-row-reverse` so left→right order is `‹ ›`, no `.hit` class).
- `src/components/mission/LiveSheetGrid.tsx`: tracked `edges` with `syncEdges` (resets to `NO_EDGES` when `scrollRef.current` is null, CR P1), `ResizeObserver`, `onScroll`, and layout effect; rendered `<LiveSheetEdgeFade>` in the scroll container and `{!folded ? <LiveSheetColsNav ... /> : null}` in the footer (CR P1).
- `tests/dt-20261213-grid-1280.test.tsx`: 6 tests covering `hiddenEdgesOf`, `scrollStepOf`, `LiveSheetEdgeFade`, `LiveSheetColsNav`, unchanged layout widths, and source/P1/visual wiring pins.
- `docs/diger-team/DT-20261213-grid-1280/PR-1.md`: this note.

## Verification
- `tests/dt-20261213-grid-1280.test.tsx`: 6/6 passed.
- Real-Chrome `check.mjs` (`817`, `903`, `977`, `1500`) + 4-col (`817`) + inline fold + `32×32` / `‹ ›` order: all PASS. Screenshots in `/var/lib/openbot/OpenBot/Shared/diger-qa/g1280-build/`.
