# DT-20261213-grid-1280 PR-2 — Isolate Nav Arrows from RTL Bidi Mirroring

Decision: `D-0591` (`O-G1280-ARROW`), follow-up to `#844` (`main` `203a98d2`).

## Why
In production RTL (`<section dir="rtl">`), Unicode `Bidi_Mirrored` glyphs `‹` (`U+2039`) and `›` (`U+203A`) mirror visually, causing the left «أعمدة أكثر» button to render `›` (pointing inward) and the right «الأعمدة السابقة» button to render `‹` (pointing inward).

## What Changed (3 files)
- `src/components/mission/LiveSheetParts.tsx`: replaced `‹` / `›` text glyphs in `LiveSheetColsNav` with `NavChevron` (`<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">` chevron paths: `M10 3.5L5.5 8L10 12.5` for left/more, `M6 3.5L10.5 8L6 12.5` for right/back). Accessible `aria-label` / `title` (`أعمدة أكثر` / `الأعمدة السابقة`), `32×32` size, contrast, order (`flex-row-reverse`), and behavior are unchanged.
- `tests/dt-20261213-grid-1280.test.tsx`: pinned that `LiveSheetColsNav` renders the `aria-hidden="true"` left/right SVG chevrons and no `‹`/`›` characters.
- `docs/diger-team/DT-20261213-grid-1280/PR-2.md`: this note.

## Verification
- Extended `/srv/diger-team/commander/tasks/DT-20261213-grid-1280/real-chrome/check.mjs` with a PNG pixel tip-direction check (`arrowDirection`) inside the RTL page:
  - On `main` (`203a98d2`): `4 FAILED` (`MAIN_RC=1`, left button rendered `"right"`, right button rendered `"left"`).
  - On this branch: `ALL PASS` (`exit 0`, shots in `/var/lib/openbot/OpenBot/Shared/diger-qa/g1280-arrow/`).
