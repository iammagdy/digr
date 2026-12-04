# Cleanup small (DT-20261204-cleanup-small)

Task: `DT-20261204-cleanup-small` (D-0446, non-money, no SQL).
Branch: `team/DT-20261204-cleanup-small` from `origin/main` 40e792df.
Implementer: Developer (FAWAALY-2). Plan: Technical Planner. Gate 1: Code Reviewer, GREEN, 0 P0.

## Part I: office feed
- `scripts/office-feed-updater.mjs`: old bot name kept as an alias (BOT_ALIASES) so old status lines and old docs still map to the same bot. The displayed name is unchanged.
- `tests/office-feed-updater.test.ts`: two "Legacy name" tests.
- `docs/diger-team/DT-20261203-rename-softeng.md`: wrong doc line corrected.

## Part II: catalog
- `tests/dt-20261204-parser-plan-engine.test.ts` (new): pins plan -> runEngine for parser plans.
- `tests/dt-20261203-class-block.test.ts`: path via `import.meta.url`.
- `scripts/build-services-catalog.ts` and `docs/services-catalog-classes.md`: stale "private never reaches the page" comments fixed (doc lines edited by hand; the generator was NOT run).

Out of scope: UserSheet.tsx admin note, the old service name item (done in #764), any money/points/pricing/ledger code.
