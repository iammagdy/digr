# DT-20261201-office-labels — labels glued to people/desks, live rotation modes

Task: non-money (YELLOW). Owner order: CTO, with D-0375 replacing case D and the
"≥ OVERLAY_GAP between all overlays" line of the original order. Owner complaint
(Megz): while rotating the camera on diger.tech/office the name plates and status
pills detached from their people/desks (PR #744 throttled overlay layout).

## What changed

`public/office/index.html` only (plus tests and this doc).

1. **Per-frame overlay layout.** `layoutIfNeeded()` no longer throttles by time
   or by camera thresholds (0.002 rad / 0.02 units). It lays out in the same
   frame whenever the exact camera orbit values (`cur`) change or any person's
   anchor (`activePos`) changes; idle frames still skip. Resize, feed change,
   tab return and selection still set `layoutDirty`.
2. **Leash-bounded placement.** `relaxOverlays()` now places overlays
   least-movable first (plates, then room tags, walking names, pills, speech)
   and searches a candidate position inside each overlay's leash
   (`OVERLAY_LEASH`) for at least `OVERLAY_GAP` clear air. When spacing and
   leashes conflict, anchoring wins: the label stays inside its leash and the
   leftover pairs are counted in `window.__labelCollisions` instead of being
   moved farther away.
3. **Short viewport mode (D-0375).** New `@media (max-height: 500px)` rule:
   status pills (`.person-label`) hidden, desk plates compact (8px font,
   `1px 4px` padding). Room tags, walking names and speech bubbles unchanged.
   It is a CSS media query, so rotation/resize switches the mode live with no
   reload. Desktop and portrait keep the current pills and plate styling.
4. **Taps reach the person.** `.toast` (the transient informational pill) had
   `pointer-events` on, so in the 844x390 layout it could sit over a desk and
   swallow the tap: clicking Technical Planner / Developer did nothing. The
   toast is now `pointer-events: none`.

Anchors, desk positions, feed code and 3D models are untouched.

## Measured (headless Chrome, 844x390 / 390x844 / 1440x900)

Measured with a temporary static server that served the page with read-only
debug hooks (no production change), sampling overlay centre vs live projected
anchor on every rendered frame during a simulated 5 s drag-rotate.

| Viewport | frames | max plate drift | max pill drift | collisions during drag | at rest | pills shown |
|---|---|---|---|---|---|---|
| 1440x900 | 152 | 0.05 px | 66.95 px (leash 70) | 7 | 0 | 12/12 |
| 390x844 | 152 | 56.05 px (leash 56) | 70.10 px (leash 70) | 24 | 3 | 12/12 |
| 844x390 | 156 | 55.67 px (leash 56) | hidden | 7 | 0 | 0/12 |

- Drifts above 12 px are the relax pass pushing labels inside their leash
  while desks project onto each other; anchors themselves are never moved.
- Landscape desk-plate pairs: 5 overlapping at the raw anchors → **0 after the
  relax pass** (`window.__labelCollisions` 5 → 0). Portrait: 12 → 3 remaining
  pill/plate pairs after relax, inside leashes (anchoring wins per D-0375).
- Clicks at 844x390 with the toast forced visible: **12/12** open the correct
  person's card.
- Hidden tab: 0 renders while hidden, render loop resumes and relayouts on the
  first visible frame.

Note: idle call counts are pinned by the unit harness, not by the headless
page, because headless Chrome throttles rAF to a few frames/second when idle.

## Tests

`tests/office-page.test.ts` (42 passed) pins:
- layout in the same frame as a 0.001 rad camera move (RED if removed);
- no layout while camera and people are idle (RED if removed);
- same-frame layout when a person's anchor moves;
- hidden tab: no frames, resume + layout on return;
- `@media (max-height: 500px)` hides pills and compacts plates;
- leash respected and remaining collisions reported instead of moving labels;
- toast `pointer-events: none` (tap-blocking regression pin).

## Gate (D-0274)

Root tsc, agent typecheck and `vitest related` counts are recorded in the PR
report on the same head that is pushed.
