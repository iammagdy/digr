# Calculator follow-up (DT-20261204-calc-followup)

Task: `DT-20261204-calc-followup` (D-0446, non-money, no SQL).
Branch: `team/DT-20261204-calc-followup` from `origin/main` 40e792df.
Plan: STEPS-calc-followup-v2 (Technical Planner). Gate 1: Code Reviewer, GREEN, 0 P0. Implementer: Developer (FAWAALY-2).

## What changes
- New reader `src/lib/calculator/amountInput.ts` for the budget box: decimals accepted, Arabic-Indic digits and «٫» read, «,» and «٬» are thousands marks, negative or malformed text gives the existing hint and no estimate, over 7 whole digits gives the hint and no estimate (the box shows what was typed).
- `Calculator.tsx`: budget box `inputMode="decimal"` (count box stays numeric), uses the new reader, stale-estimate guard.
- Tests: new `dt-20261204-calc-amount.test.ts`; `dt-20261202-calc-value-ui` and `dt-20261203-calc-ui` updated.
- No diff in `topupAmount.ts`, `egpToPoints`, rates, API, copy or math.

## Known behaviour notes (Code Reviewer)
- Leading zeros: an entry of 8 or more characters with leading zeros now reads as the number («00000001» was 0, now 1). No real customer path hits it.
- «0.04» shows ٠ plus the min-top-up line and sends a price request with 0 points.
- A keypad «,» is always a thousands mark. Egyptian Arabic keypads emit «٫», which is handled.
- Float edge: `egpToPoints(1.15)` = 11 (instead of 12) is now reachable from the page because decimals are allowed. It stays untouched: it is a money util, Megz-only (D-0444).
- The too-large hint wording is unchanged; new text goes to the launch-ui-fixes PR.
