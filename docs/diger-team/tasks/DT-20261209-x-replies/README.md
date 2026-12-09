# DT-20261209-x-replies

- **Task:** Support reading the model-first mapper's `x_`-prefixed reply flag for "without replies" filtering.
- **Cause:** Model-mapped flags carry the `x_` prefix, so the reply-flag match missed them and "without replies" stayed partial.
- **Fix:** Opt-in only on the model-first mapper (`src/lib/agentMission/filters.ts`, `src/lib/agentMission/enforcement.ts`), restricted to boolean-shaped flag keys.
- **Compatibility:** Legacy pricing and non-model-first paths remain byte-identical.
- **Tests:** `tests/dt-20261209-x-reply-flag.test.ts`.
- **Gates:** Head of Code Review Gate 1 r1 RED -> r2 GREEN.

## Fix 1 (Gate 2 r1 P0-1, Tier A)

- **Cause:** a fresh model-first "without replies" plan now binds `x_is_reply`; the edit's yield read (`planEdit.ts`) applied it, so the price after a count edit rose (count 5: 82/94 vs main 77/89; count 20: 112/128 vs main 94/108).
- **Fix:** `compileStageConstraints` also compiles the reply condition as main did (opt-in off). Only when the binding differs, the filter stores main's binding as `yield_filter` (main's filter, or `null` when main had none). The edit's yield read applies `yieldReadOf` at the `filterVerdict` call; delivery, level, card and gaps keep the new binding. No blanket strip of `x_` flags: a flag main already bound by its title keeps main's price.
- **Files:** `src/lib/agentMission/stageConstraints.ts`, `enforcement.ts` (`StageShape.prefixedReplyFlag: false` turns the opt-in off for that one rebuild), `filters.ts` (`yield_filter`, `yieldReadOf`), `planEdit.ts` (the `filterVerdict` line only; stacks on #801's place guard).
- **Tests:** `tests/dt-20261209-x-replies-edit-price.test.ts` (M1 edit price = main at 5 and 20, M2 full enforcement, M3 no flag, M4 title-bound flag, M5 stored plan). Fail-first: on 9b8e84e3 5 of 11 fail (M1 included); with a blanket `x_` strip M4 fails.
