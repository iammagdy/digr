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

`tests/office-page.test.ts` (48 passed) pins:
- layout in the same frame as a 0.001 rad camera move (RED if removed);
- no layout while camera and people are idle (RED if removed);
- same-frame layout when a person's anchor moves;
- hidden tab: no frames, resume + layout on return;
- `@media (max-height: 500px)` hides pills and compacts plates;
- leash respected and remaining collisions reported instead of moving labels;
- toast `pointer-events: none` (tap-blocking regression pin);
- hysteresis: a displaced label keeps its slot once the blocker leaves;
- slew: a 24-frame drag never changes any offset by more than 8 px;
- full gap between a nearly-touching pair;
- snap resets on resize and on the short-viewport mode switch.

Mutant check (index.html mutated, then `npx vitest run tests/office-page.test.ts`):
leash check removed, gap = 0, tab-return relayout removed, hysteresis removed,
slew limit removed, resize reset removed, mode-switch reset removed — every one is RED
against this suite.

## Fix push 1 (P0-1, Code Reviewer Gate 2 r1)

The Gate 2 report measured that the old pass was a stateless greedy placer: when an
earlier label started or stopped blocking a slot, the loser flipped to another slot
and the label jumped 100+ px while its person moved 1-2 px. That is Megz's complaint.

What the fix adds to `relaxOverlays()`:

1. **Temporal stability (hysteresis).** Each overlay keeps the offset it had from its
   own anchor last frame and keeps it while it still collides with nothing; a new
   search only runs once that slot is blocked. When nothing collides the target is
   pure offset 0 (the label rides its person exactly).
2. **Slew limit.** A forced move slides at most `OVERLAY_SLEW` (3 px) per frame toward
   the new target instead of jumping. The leash still caps the offset.
3. **Snap resets.** Stored offsets are cleared on resize/orientation, on the ≤500 px
   mode switch, on a roster change and when the camera is refitted — no slew there.
4. **Header-aware fit at ≤500 px.** `fitView()` shrinks the usable vertical band by the
   top bar height (+10 px for the tallest head), so all 12 people sit fully below the
   header at 844x390; desktop and portrait framing are untouched (goal radius 33 both).

### Measured (headless Chrome, in-page sweep, 300 steps per direction)

Method: same as the Gate 2 probes — drive the orbit per frame with the render loop's
own camera math, run the real per-frame layout, then compare each overlay's offset
from its live projected anchor with the previous frame's. Speeds 45 / 120 / 300 px/s
(0.004 / 0.0104 / 0.026 rad per frame), both directions, 3 viewports.

| Viewport | samples | max frame-to-frame offset change | p95 | frames > 8 px |
|---|---|---|---|---|
| 390x844 | 52 026 | 3.00 px | 3.00 px | 0 |
| 844x390 | 30 831 | 3.00 px | 3.00 px | 0 |
| 1440x900 | 51 732 | 3.00 px | 0.00 px | 0 |

- Same sweep on `origin/main` (before #745): max 3377 / 4760 / 10555 px, 5489 / 7739 /
  156 frames over 8 px.
- Drift from the anchor over the whole sweep, per kind, every frame (leash in brackets):
  plates ≤ 56.0 px (56), pills ≤ 70.0 px (70), walking names ≤ 44 (44), room tags ≤ 18 (18),
  speech ≤ 140 (140) — **0 leash violations** at any viewport.
- 844x390 at rest: 0 desk-plate overlap pairs, `window.__labelCollisions` 0, 12/12
  body-centre clicks open the right card, all 12 heads ≥ 4.5 px below the header bar.
  While rotating fast (300 px/s) the pass cannot separate every pair: at most 7 leftover
  collisions (4 overlapping pairs) per frame — anchoring wins, no label leaves its leash.
- Counter-cases: portrait and desktop still show 12/12 pills, pills are 0 at 844x390,
  compact plates (8px / `1px 4px`) only at ≤500 px, hidden tab pauses the loop and
  relayouts on return, desktop camera goal radius stays 33.
- Live resize desktop → 844x390 → 390x844 → desktop, no reload: pills hide and come
  back, plates switch between 9px and 8px, 0 overlaps at rest each time.

## Gate (D-0274)

Root tsc, agent typecheck and `vitest related` counts are recorded in the PR
report on the same head that is pushed.
