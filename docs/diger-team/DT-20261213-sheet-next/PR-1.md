# DT-20261213-sheet-next: PR-1 (Sticky phone flag, >=80% rule, Arabic digits, width cap)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-sheet-next/PLAN-v1-FROZEN.md` (sha256 `436647503d2d5ef3d924fb97c498ba5275d9b9eb092419b2f9053fbd54de2a0d`)

## What Changed
1. **`src/lib/agentMission/stage2/liveSheetFit.ts`:**
   - Added `PHONE_MIN_DIGITS = 7`, `PHONE_MAX_DIGITS = 16`, `PHONE_SHARE = 0.8`, `PHONE_MAX_WIDTH = 220`.
   - Added `asciiDigitsOf` (code-point arithmetic folding Arabic-Indic `U+0660–0669` and Persian `U+06F0–06F9` digits to ASCII; no Arabic regex).
   - Updated `isPhoneValue` to fold digits via `asciiDigitsOf` and enforce `7..16` digits.
   - Updated `isPhoneColumn` to require `>= 80%` (`PHONE_SHARE`) of non-empty values to be phones so one odd cell (e.g. `a / b`) does not flip the column.
   - Added `phoneNowOf`, `nextPhoneFlags` (sticky phone latch per `memoKeyOf` and column count), and `memoKeyOf(missionId, stageKey, headers)`.
2. **`src/components/mission/LiveSheetGrid.tsx`:**
   - Wired `memoKeyOf`, `phoneNowOf`, and `nextPhoneFlags(phoneMemo.current, ...)` so phone flags latch within a mission/stage/header key.
   - **FOLD (CR G1 P1):** Measured phone column widths from `isPhoneValue` cells only (`colPhoneMaxLen` + `phoneLensMemo`) and capped `colBaseWidth` for phone columns at `PHONE_MAX_WIDTH` (`220px`) so one odd 118-char non-phone cell never produces a 909px column.
3. **`tests/dt-20261213-sheet-next-fit.test.tsx`:**
   - Added 7 tests covering digit bounds (`7..16`), Arabic/Persian digit folding + counters, `>=80%` share + counters, kind gate (`latin`/`short` only), sticky latch + key/length resets, `memoKeyOf` sensitivity, SSR `4/5` phone rendering, 118-char odd cell non-expansion, `220px` cap, and Grid latch source pins.

## Tests & Fail-First
- **Fail-first on `origin/main` (`b45320f3`):** `npx vitest run tests/dt-20261213-sheet-next-fit.test.tsx` -> `6 failed | 1 passed (7)` (tests 2–7 failed as expected before S1/S2).
- **Named suites after S1/S2:** `npx vitest run tests/dt-20261213-sheet-next-fit.test.tsx tests/dt-20261213-sheet-fit.test.tsx tests/dt-20261209-grid-headers-2.test.ts` -> `3/3` files passed, `25/25` tests passed.

## Mutants Table
| Mutant | Change | Result |
|---|---|---|
| M1 | `PHONE_SHARE = 1.0` | RED (exit=1) |
| M2 | `PHONE_SHARE = 0.5` | RED (exit=1) |
| M3 | `PHONE_MIN_DIGITS = 2` | RED (exit=1) |
| M4 | `PHONE_MAX_DIGITS = 15` | RED (exit=1) |
| M5 | Remove `asciiDigitsOf` call | RED (exit=1) |
| M6 | Remove Persian `0x6f0` fold | RED (exit=1) |
| M7 | `phoneNowOf` ignores kind gate | RED (exit=1) |
| M8 | `nextPhoneFlags` drops latch | RED (exit=1) |
| M9 | `memoKeyOf` drops `stageKey` | RED (exit=1) |
| M10 | `memoKeyOf` drops `missionId` | RED (exit=1) |
| M11 | Grid drops `phones.flags[i]` latch | RED (exit=1) |
| M12 | Grid uses `stableMaxLen[i]` instead of `phoneLensMemo` | RED (exit=1) |

## NEVER-TOUCH Check
`git diff --name-only origin/main` lists only:
- `src/lib/agentMission/stage2/liveSheetFit.ts`
- `src/components/mission/LiveSheetGrid.tsx`
- `tests/dt-20261213-sheet-next-fit.test.tsx`
- `docs/diger-team/DT-20261213-sheet-next/PR-1.md`
None of `approval.ts`, `price.ts`, `holdLimit.ts`, `text.ts`, `eventText.ts`, `package.json`, migrations, or money tests were touched.

## Rollback & Out of Scope
- **Rollback:** Revert the PR (pure client, no data/migrations).
- **Out of scope:** Header-word rules, 8-column overflow at 1280, cards view.
