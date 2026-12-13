# DT-20261213-sheet-next PR-2: phone «الجدول» tab draws cards; missionId reaches the grid key

Plan: PLAN-v1-FROZEN.md (sha256 436647503d2d5ef3d924fb97c498ba5275d9b9eb092419b2f9053fbd54de2a0d), base main b45320f3. Non-money, client only.

## What changed
- `LiveSheetPanel.tsx`: new pure `liveSheetModeOf(panelW, viewportW)`: the narrower of panel and viewport decides ("phone" below 560, null when the panel is not measurable). `LiveSheetView` uses it, re-measures on `window` resize (listener registered before the ResizeObserver guard), and passes `missionId` to the grid and from `LiveSheetPanel`.
- `LiveSheetHost.tsx`: `missionId` prop on `LiveSheetSplitPanel` passed to the view; wrapper gets `min-w-0` (a no-op in real Chrome per CR G1 P2, kept because harmless).
- `chat/page.tsx`: one line, `missionId={activeLiveEntry?.missionId}`.
- Test: `tests/stage2-live-sheet-ui.test.tsx` (new PR-2 describes appended; its old setMode pin now pins `liveSheetModeOf`).
- 1280/1440 desktop is unchanged (viewport min does not bite there).

## Step-0 (read-only, https://diger.tech, 390 px)
Account: QA test account. Mission: finished places mission (10 of 10, Riyadh software companies), chat split view. The 390 px viewport was an iframe 390x844 of the same-origin chat page (real Chrome layout, not a physical phone). Production build before this PR.

| Reading | Chat tab (sheet hidden) | «الجدول» tab opened |
|---|---|---|
| live-sheet elements (querySelectorAll) | 1 | 1 |
| data-mode | desktop (default, hidden) | phone |
| e.clientWidth | 0 (display none, offsetParent null) | 390 |
| e.parentElement.clientWidth | 0 | 390 |
| documentElement.clientWidth / innerWidth | 390 / 390 | 390 / 390 |
| tables / role=grid / grid test ids visible | none | 0 |
| cards drawn | 0 | 51 elements, cards with names first |
| documentElement.scrollWidth | n/a | 390 (no horizontal scroll) |

Reading: mode is "phone", a grid is not visible, so no other component draws the grid in this run. The earlier QA live shot of the grid at 390 was not reproduced here. PR-2 hardens the decision (viewport min + resize) so no layout can force the grid on a phone viewport.

## Must-pass
- `liveSheetModeOf`: (390,390) phone; (700,390) phone; (720,1440) and (640,1280) desktop; (559,1440) phone; (560,1440) desktop; (0,390) and (-1,390) null; (800,0) desktop; (500,0) phone.
- SSR renders `data-mode="desktop"` without `document`.
- Source pins: resize add/remove, `liveSheetModeOf(el.clientWidth`, `missionId={missionId}` x2 in Panel, Host `min-w-0` and `missionId`.

## Gate and mutants
See the PR description (counts, exit codes, M1..M6 results).
