# DT-20261213-sheet-next PR-7: the phone number on the mobile name-first cards (whole, tappable)

Plan: PLAN-v3.md (sha256 4a2fb53800893ea8774952f56153ec9e6ede7a46ffcaae8d037707b80b5ea964), section B; prototype by ARCHITECT-2. Base main f01a6146. Display-only, non-money, no customer Arabic text added.

## What changed
- `liveSheetView.ts`: `telHrefOf` (digits only, Arabic-Indic/Persian folded, one leading «+» kept), `phoneColsOf` (phone columns found BY VALUES over the shown rows, never by header words), `cardLinesOf(..., phoneCols)` returns `phone: {text, href}` only when the row holds a phone value (`isPhoneValue`); phone columns are excluded from the title and city fallback.
- `LiveSheetCards.tsx`: a card with a phone is `div[role=listitem]` holding the open-row `<button>` and a SIBLING `<a href="tel:...">` (dir=ltr, whitespace-nowrap, 32px target); a card without a phone is the old `<button role=listitem>` unchanged.
- `tests/dt-20261213-sheet-cards.test.tsx`: ONE assertion amended (CTO-approved): "no `<a `" became "no `<a ` inside any `<button>`" (the old safety, now per button).
- New `tests/dt-20261213-sheet-next3-card-phone.test.tsx` (must-pass and counter-cases of plan B.4, incl. listener-path pins of #837).
- `liveSheetFit.ts` is NOT edited (read only). Grid at 1280/1440 untouched.

## Mutants (new test + sheet-cards test; failed count)
PM1 city not excluding phone col: 1. PM2 title(0) not excluding: 1. PM2b title fallback: 1. PM3 no `isPhoneValue`: 1. PM4 no digit folding: 2. PM5 `+` dropped: 4. PM6 every column a phone column: 4. PM7 card never phone layout: 3. PM8 `phoneCols` not passed: 3. PM9 `line-clamp` on anchor (nowrap removed): 2. PM10 anchor inside the button: 2. PM11 listener after the early return (LiveSheetPanel, temporary): 1. All killed and reverted. Fail-first on main src: 8 failed of 19.

## Honest limits
- 7 digits or fewer is a number, not a phone. Only a phone in a short/latin column is shown. Only the first phone column with a value in that row is shown.
- The phone column is judged over the SHOWN rows; a card can flip button/div if a phone first appears in a later row (remount may replay the arrival animation). The card with a phone is one 32px line taller.
- Reviews/posts cards and sheets without a phone column are unchanged.

## NEVER-TOUCH check
`git diff --name-only origin/main` lists only: liveSheetView.ts, LiveSheetCards.tsx, tests/dt-20261213-sheet-cards.test.tsx, tests/dt-20261213-sheet-next3-card-phone.test.tsx, this file. None of approval.ts, price.ts, holdLimit.ts, text.ts/eventText.ts, package.json, migrations, money tests, liveSheetFit.ts.

## Gate
See the PR description (counts and exit codes).
