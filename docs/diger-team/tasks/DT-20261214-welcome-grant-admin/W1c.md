# DT-20261214-welcome-grant-admin — W1c: the page and the menu entry

Task: DT-20261214-welcome-grant-admin (W1) · Decision: D-0631 · Plan: `PLAN-W1.md` · Gate 1: `CR-G1-W1.md`

Stacked on **W1b** (PR #875). This is the last PR of W1.

## What
The route `/admin/welcome-grants` and the entry of the tab in the admin menu, under «العملاء والطلبات» → «منح الترحيب». The screen itself comes from W1b, the API from W1a.

## Files (6)
- `src/app/admin/welcome-grants/page.tsx` — the page (a client component that renders the screen).
- `src/components/admin/icons.tsx` — the new page id and its gift icon.
- `src/components/admin/nav.ts` — the menu group and the page description.
- `tests/admin-navigation.test.tsx` — the new route in the navigation test (page count 22 → 23).
- `tests/dt-20261214-welcome-grants-view.test.tsx` — one more test: the page file is a client component and renders on both widths.
- `docs/diger-team/tasks/DT-20261214-welcome-grant-admin/W1c.md` — the doc (CTO decision F6; the 6th file is the named exception to the 5-file rule).

## Tests
`npx vitest run tests/dt-20261214-welcome-grants-view.test.tsx tests/admin-navigation.test.tsx tests/money7e-isolation.test.ts` — 3 files, all passed (view 12).

**DRAFT. Not merged. No SQL applied.**
