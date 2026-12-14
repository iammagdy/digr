# DT-20261214-welcome-grant-admin — W1b: the screen of «منح الترحيب»

Task: DT-20261214-welcome-grant-admin (W1) · Decision: D-0631 · Plan: `PLAN-W1.md` · Gate 1: `CR-G1-W1.md`

## What
The read-only screen of the welcome-grant tab: the six cards, the status chips, the date range, the search, the table (a card list on a phone) and the drawer. The action buttons of W2/W3/W4 are **empty slots** (`data-slot`): no logic, no stub.

## Files
- `src/components/admin/WelcomeGrantsView.tsx` — the screen (client component).
- `tests/dt-20261214-welcome-grants-view.test.tsx` — the view tests.
- `docs/diger-team/tasks/DT-20261214-welcome-grant-admin/W1b.md` — this file.

## Gate 1 fixes folded in
- The banner «إعداد بداية المنحة ناقص» when `signup_bonus_from` is unset (F1).
- The cap turns amber at **50%** of the server cap, red at the cap (F3, D-0609).

## Tests
`npx vitest run tests/dt-20261214-welcome-grants-view.test.tsx` — 11 passed (10 from the plan + 1 from the Gate 1 amendment; W1c adds one more).

**DRAFT. Not merged. No SQL applied.**
