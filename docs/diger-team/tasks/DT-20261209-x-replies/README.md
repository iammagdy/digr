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
- **Tests:** `tests/dt-20261209-x-replies-edit-price.test.ts` (M1 edit price = main at 5 and 20, M2 full enforcement, M3 no flag, M4 title-bound flag, M5 stored plan). Fail-first: on 9b8e84e3 6 of 11 fail (M1 included); with a blanket `x_` strip M4 fails.

## Fix 2 (Gate 2 r2 P0, Tier A)

- **Cause:** a runnable fallback that maps main's titled reply field but neither the text nor the prefixed flag cannot be served by the opt-in binding, so compilation dropped the reply filter (main kept a full one): replies could reach the customer and the price after an edit fell (count 20: 112/128 on main → 94/108).
- **Fix:** on a requested replies condition, `compileStageConstraints` always computes main's compilation (opt-in off). When main's reply level is stronger, main's whole result stands (filter, constraint and gap together; the opt-in changes only the reply binding). When the new binding is equally strong or stronger, fix 1's pricing-only `yield_filter` stays. No reply condition: unchanged.
- **Files:** `src/lib/agentMission/stageConstraints.ts` only.
- **Tests:** `tests/dt-20261209-x-replies-edit-price.test.ts` (+8): the planner replay with the fallback (filter, constraint, condition, edit price = main 82/94 and 112/128), the compile case, Code Reviewer's N1 (three fallback reply fields without text keep main's partial check), and counters (equal or stronger new binding). Fail-first: on 12752aa5 5 of 19 fail; removing the guard line fails the same 5.
