# DT-20261207-office-smooth — Smooth 3D Office on TV & Laptop

Non-money (YELLOW). Smooths `diger.tech/office` on TV and laptop without changing models, feed polling, texts, camera presets, room layout, or people.

## What Changed (`public/office/index.html`)
- **Quality tiers + governor:** Adaptive quality tiers (`low`, `medium`, `high`) with a frame-time governor that steps down after sustained slow windows and locks when `#office_quality=high` (or `low`/`medium`) is set. TV, weak, or software-GPU devices start on the `low` tier (`#office_quality=high` overrides).
- **Frame cap & catch-up cap:** Frame pacing cap, catch-up cap (max 3), generation guard, split try blocks (sim/animation errors still render), and shadow map updates every N frames.
- **Cached overlay sizes:** Removed `backdrop-filter` blur; cached viewport and overlay element sizes so `layoutOverlays` runs without per-frame layout reads.
- **Context-loss recovery & watchdog:** Handles WebGL context loss/restore (pauses, shows the `Restoring the 3D view…` notice, recovers or reloads as last resort) and a rAF watchdog that restarts stalled loops.
- **TV remote / keyboard control:** Spatial arrow navigation across all 12 people, OK/Enter/Space to open cards, Back/Esc variants (`Escape`, `Backspace`, `BrowserBack`, `GoBack`, `XF86Back`, keyCodes 8/10009/461), `Home`/`+`/`-`/`PageUp`/`PageDown`, and normalized wheel/pinch zoom.
- **Layout L1–L7:** Status column, phone header grid, hint/presets rules, card placement guards, overlay clamping, toast dismissal, and off-screen tag hiding.

## Override / Rollback
- Hash override without deploy: append `#office_quality=high` to restore the original high-tier look (governor locked).
- Full rollback: revert this PR (no data, schema, or feed changes).

## Tests (`tests/office-page.test.ts`)
- 116 tests total (52 existing + 64 new) covering tiers/governor, frame loop, cached overlay sizes, layout L1–L7, context loss/watchdog, keyboard/TV remote (including `Backspace` / `keyCode 8`), and wheel normalization.
- Mutation suite: 44/44 mutants killed (per Gate 1).

## References
- Implementation: `public/office/index.html`
- Tests: `tests/office-page.test.ts` and `tests/office-board.test.ts`
