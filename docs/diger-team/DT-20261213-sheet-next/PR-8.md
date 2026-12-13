# DT-20261213-sheet-next: PR-8 («الاسم» column width at 1280)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-sheet-next/PLAN-v3.md` (sha256 `4a2fb53800893ea8774952f56153ec9e6ede7a46ffcaae8d037707b80b5ea964`)

## What Changed
1. **`src/lib/agentMission/stage2/liveSheetFit.ts`:**
   - Added `LEAD_CHAR_PX = 8.5`, `LEAD_MAX_WIDTH = 212`, and `LEAD_FLOOR_PX = 144`.
   - Updated `colFloorWidth(kind, h, base, phone = false, lead = false)` so a lead column keeps `Math.min(base, Math.max(LEAD_FLOOR_PX, headerFloorWidth(h)))`.
2. **`src/components/mission/LiveSheetGrid.tsx`:**
   - Added `lead?: boolean` to `Col` and computed `anyPhone = phones.flags.some(Boolean)` and `lead = anyPhone && i === 0 && kind === "short" && !phone`.
   - Updated `colBaseWidth` to use `LEAD_CHAR_PX` (`8.5`) and `LEAD_MAX_WIDTH` (`212`) when `lead` is true, and passed `col.lead` into `colFloorWidth`.
3. **`tests/dt-20261213-sheet-fit.test.tsx` (CTO-approved pin amendment):**
   - Amended `769` -> `825` and `<= 805` -> `<= 840` in tests 1 and 6 to accommodate the `144px` lead floor (`825px` on 04c, `839px` on spaced-phone).
4. **`tests/dt-20261213-sheet-next3-lead-width.test.tsx`:**
   - Added 9 tests covering 1280/1440 flex resolution, phone-less and long-first («النص») counters, column-0-only and first-phone counters, `colFloorWidth` lead cases, header-word independence, and Grid wiring.

## Tests & Fail-First
- **Fail-first on `origin/main` (`f01a6146`):** `npx vitest run tests/dt-20261213-sheet-next3-lead-width.test.tsx` -> `5 failed | 4 passed (9)` (tests 1, 2, 3, 7, 9 failed; counters 4, 5, 6, 8 passed).
- **Named suites:** `npx vitest run tests/dt-20261212-livesheet-layout.test.tsx tests/dt-20261213-sheet-fit.test.tsx tests/dt-20261213-sheet-next-fit.test.tsx tests/stage2-live-sheet-ui.test.tsx tests/dt-20261213-sheet-cards.test.tsx tests/dt-20261213-sheet-next-pins.test.tsx tests/dt-20261213-sheet-next3-lead-width.test.tsx` -> `7/7` files passed, `55/55` tests passed.

## Mutants Table
| Mutant | Change | Result |
|---|---|---|
| M1 | Remove `anyPhone` gate (`lead = i === 0 && kind === "short" && !phone`) | RED (exit=1) |
| M2 | Allow lead on any column (`lead = anyPhone && kind === "short" && !phone`) | RED (exit=1) |
| M3 | `LEAD_FLOOR_PX = 88` | RED (exit=1) |
| M4 | `LEAD_MAX_WIDTH = 150` | RED (exit=1) |
| M5 | `LEAD_CHAR_PX = 7.5` | RED (exit=1) |
| M6 | Allow non-short kinds as lead (`lead = anyPhone && i === 0 && !phone`) | RED (exit=1) |
| M7 | Ignore `lead` in `colFloorWidth` | RED (exit=1) |

## Real Chrome Measurement (11-column live-A shape)
Measured in headless Chromium with `.next/static/css/app/*.css` at `1280x800` (`panel 900px` and `split 640px`) and `1440x900` (`panel 1000px` and `split 720px`):
- `docOverflow`: `false` at all 4 sizes (`gridInnerScrollW: 1209`).
- Phone column (`+966 11 202 7000`): `144px` (`truncated: false`).
- Name column (`الاسم`): `144px` at all 4 sizes; `«مطعم النخيل 10»` (`91px`), `«لابراسيري كافيه»` (`85px`), `«مطعم ماما نورة»` (`86px`) all `truncated: false`.

## Honest Limits
- `8.5px` per Arabic character is an estimate; `LEAD_FLOOR_PX` is the tuning knob (every `+10px` adds `+10px` of inner scroll on 8-column sheets).
- On 8-column places sheets at 1280, scroll inside the grid grows by ~`+55px`; the page never overflows.
- Latin first columns (`kind === "latin"`) and sheets without a phone column are not lead columns (kept byte-for-byte).
- Not folded: CR-G2 #834 P2-3 (sticky phone latch `>= 2` values).

## NEVER-TOUCH Check
`git diff --name-only origin/main` lists only:
- `src/components/mission/LiveSheetGrid.tsx`
- `src/lib/agentMission/stage2/liveSheetFit.ts`
- `tests/dt-20261213-sheet-fit.test.tsx`
- `tests/dt-20261213-sheet-next3-lead-width.test.tsx`
- `docs/diger-team/DT-20261213-sheet-next/PR-8.md`
None of `approval.ts`, `price.ts`, `holdLimit.ts`, `text.ts`, `eventText.ts`, `package.json`, migrations, money tests, `liveSheetView.ts`, `LiveSheetCards.tsx`, or any `agent/` file were touched.

## Rollback & Out of Scope
- **Rollback:** Revert the PR (pure client display, no data/migrations).
- **Out of scope:** 390 cards (PR-7), column order/labels (PR-4 #838), phone latch P2-3, 8-column overflow redesign.
