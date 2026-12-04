# DT-20261204-launch-ui-fixes-A

Non-money UI PR (D-0449). Rows 2, 3, 4, 5, 6, 7, 8, 9, 12 of the launch UI fixes list. No pricing, wallet, ledger or SQL change.

## What changed
- **Row 4 (password toggle):** the field wrapper states `dir="rtl"`, and the input padding swaps with its direction (`ps-[80px] pe-4` when filled, `ps-4 pe-[80px]` when empty), so the 80px reserve is always on the toggle's side. Amended after Head of Code Review Gate 1 r1 P0 (the toggle covered the first characters).
- **Rows 2, 3, 5, 6, 7, 8, 9, 12:** dashboard chat guest notice and thread, login and register pages, services platform page, capability card, catalog view, inner footer.
- **Tests:** `dt-20261204-ui-fixes-auth-chat` (incl. A4e + 5 mutants for row 4), `dt-20261204-ui-fixes-public`, one pin updated in `fx-cat-ph3-services-redesign`.

## Source of the change
Patch `STEPS-B-PR-A-v2.patch` (Technical Planner), applied unmodified on `origin/main` 3d3b8866.

## Not verified
No browser render (pixels, caret, revealed text, tap targets); row 2 on a real guest session. QA checks these at 1440 and 390 (see STEPS-B-PR-A-v2.md §4).

Rollback: revert the PR.
