# DT-20261205-thinking-line-fix (D-0462)

Fixes the live failure on PR `#776` where the thinking-line watch never re-armed after non-source closing tools, leaving 33–41 s with no new visible headline while planning.

## Changes
- `agent/src/discoveryProgress.ts`:
  - Replaced `arm()`/`disarm()` and `THINKING_FIRST_AFTER_MS`/`THINKING_SECOND_AFTER_MS` with `THINKING_GAP_MS = 12_000`, `THINKING_MAX_LINES = 3`, and `createThinkingWatch` keyed on visible headline changes (`noteVisible()`, `sourceStarted()`, `sourceEnded()`, `dispose()`).
  - Updated the 3-step Arabic ladder (`THINKING_LINES_AR`), including S3: «نرتّب تفاصيل طلبك لنجهّز ردّنا عليك».
  - Added `changesHeadline(event)` (`event.kind === "progress" && event.counts?.[LIVE_LINE_KEY] === 1`) and `observeVisibleLines(store, onLine)` proxy.
  - Updated `withSourceProgress` to wrap only source-role tools, bracket calls with `sourceStarted()`/`sourceEnded()`, and call `noteVisible()` after its own marked line.
- `agent/src/runMission.ts`:
  - Wired `observeVisibleLines(store, () => activeWatch?.noteVisible())` into `ctx.store`, keeping raw `store` for `createThinkingWatch` and everywhere else.
  - Started the clock with `watch.noteVisible()` in `runOnce` and cleared `activeWatch = null` before `watch.dispose()` in `finally`.
- `tests/mission-progress-3-thinking.test.ts`:
  - Replaced with 32 tests covering real-timeline replays (B and A across 6 closing-turn kinds), 300 seeded variants, ladder/N1 behavior, `changesHeadline` agreement with `customerMissionView`, and `runPlanning` integration.
