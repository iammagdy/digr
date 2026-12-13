# DT-20261213-sheet-next: PR-5 (CR G2 P2 pins, tests only)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-sheet-next/PLAN-v1-FROZEN.md` (sha256 `436647503d2d5ef3d924fb97c498ba5275d9b9eb092419b2f9053fbd54de2a0d`)

## What Changed (Tests Only, No `src/` Edits)
1. **`tests/dt-20261213-sheet-next-pins.test.tsx`:**
   - `P-LEAD-HOOK` (#831 P2): `useLiveRows` preserves `leadCol` on `active` and `sheets[0]`, and omits it when absent.
   - `P-LEAD-CARD` (#831 P2): SSR `LiveSheetCards` uses `leadCol` for `live-card-title` and falls back to the first short cell when absent.
   - `P-CITY-SHORT` (#831 P2): `cardLinesOf` selects a `short` city cell over an earlier `latin` cell and returns `null` when only `latin` is available.
   - `P-CATCHUP-WIRING` (#832 P2): Source-level pins on `src/hooks/useLiveSheet.ts` verifying `refresh` cancels any prior burst (`catchUp.current?.()` before `catchUp.current = startCatchUp(`) and passes `refresh`, `delivered`, `live`, and `resetDelay`. (String pins are a deliberate trade-off since the hook needs a mocked scheduler to test behaviourally, matching `dt-20261213-live-catchup.test.ts`.)
2. **`tests/dt-20261213-sheet-next-srline.test.tsx`:**
   - `#833 P2`: SSR `AgentMissionCardBody` renders `نجمع نتائج طلبك` when `totalRows === 0` and `collectLineAr === null`, `نجمع ٥ صفوف` when `totalRows === 5`, and `agent-started-line-phone` when live progress + `collectLineAr` are active.

## Tests & Fail-First
- **Fail-first:** Not applicable (tests-only PR, green on `main`); proof is the 8-mutant table below.
- **Named suites:** `npx vitest run tests/dt-20261213-sheet-next-pins.test.tsx tests/dt-20261213-sheet-next-srline.test.tsx tests/dt-20261213-sheet-cards.test.tsx tests/dt-20261213-live-catchup.test.ts tests/stage2-single-counter.test.tsx` -> `5/5` files passed, `37/37` tests passed.

## Mutants Table
| Mutant | Target | Result |
|---|---|---|
| M1 (`P-LEAD-HOOK`) | Drop `leadCol` in `useLiveRows.ts` mapping | RED (exit=1) |
| M2 (`P-LEAD-CARD`) | Drop `active!.leadCol` in `LiveSheetCards.tsx` | RED (exit=1) |
| M3 (`P-CITY-SHORT`) | Allow `latin` for city in `liveSheetView.ts` | RED (exit=1) |
| M4 (`P-CATCHUP cancel`) | Remove `catchUp.current?.()` in `useLiveSheet.ts` `refresh` | RED (exit=1) |
| M5 (`P-CATCHUP delivered`) | Hardcode `delivered: () => 0` in `useLiveSheet.ts` | RED (exit=1) |
| M6 (`P-CATCHUP live`) | Hardcode `live: () => true` in `useLiveSheet.ts` | RED (exit=1) |
| M7 (`P-CATCHUP resetDelay`) | Remove `resetDelay` in `useLiveSheet.ts` | RED (exit=1) |
| M8 (`sr-only` fallback) | Revert `AgentMissionCard.tsx` fallback to `نجمع ${v.totalRowsAr}` | RED (exit=1) |

## NEVER-TOUCH Check
`git diff --name-only origin/main` lists only:
- `tests/dt-20261213-sheet-next-pins.test.tsx`
- `tests/dt-20261213-sheet-next-srline.test.tsx`
- `docs/diger-team/DT-20261213-sheet-next/PR-5.md`
No files under `src/` or `agent/src/`, and none of `approval.ts`, `price.ts`, `holdLimit.ts`, `text.ts`, `eventText.ts`, `package.json`, migrations, or money tests were touched.

## Rollback & Out of Scope
- **Rollback:** Revert the PR.
- **Out of scope:** Behavioural scheduler test for `useLiveSheet`, grid changes, any `src/` edit.
