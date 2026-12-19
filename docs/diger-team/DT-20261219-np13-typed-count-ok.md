# DT-20261219-np13-typed-count-ok: Typed plain «yes» to one-option count question (D-0661)

## Root cause
In live R1, our one-option count question («يناسبك ٥ شركات، ٢ شخص من كل شركة؟ ...» with chip «٥ شركات، ٢ شخص من كل شركة») was answered with a typed «موافق». `settleCountAnswer` (`agent/src/llmPlanner/run.ts:115`) only called `confirmFromAnswer` (`src/lib/agentMission/countEvidence.ts:242`), which matches the exact chip text or typed numbers (including NP-12 number words), so a plain typed yes returned `{ kind: "none" }`, re-asked toward `COUNT_QUESTIONS_MAX = 2`, and ended with `count_unconfirmed` (0 points).

## Change
- `src/lib/agentMission/countEvidence.ts`: added `isWholeReplyPlainYes(answer, yes)` (checks one word at a time with `m.index === 0`, max 3 yes words + blanks/`. , ! ،`, no `?` or two-word phrase), `questionWasShown(entry, shownOptions)`, and `confirmFromAgreement(entry, answer, yes)` (returns stored `entry.values[0]` only for a 1-option, 1-value question). Zero Arabic words added to this module.
- `agent/src/llmPlanner/run.ts`: `settleCountAnswer(store, mission, plainYes?)` runs `confirmFromAgreement` only when `confirmFromAnswer` returned `none`, `sameRequest` holds, `questionWasShown` is true, and `plainYes` was passed.
- `agent/src/runMission.ts`: exported `CAPABILITY_SCOPE_YES` (regex unchanged, allow-list key unchanged) and passed it to `settleCountAnswer(store, mission, CAPABILITY_SCOPE_YES)`.
- `tests/np13-typed-count-agreement-replay.test.ts`: 85 replay, counter-case, STALE/shown-guard, reader, and wiring tests.

## Shown-question guard (`questionWasShown`)
Because `customerActions.ts` / `adminActions.ts` clear `mission.question_ar` to `null` when an answer is saved, `questionWasShown` compares `last.count.options_ar` against `mission.plan_public.question_options` (written with the question by `stopForCount` and preserved across the answer). A stale yes after a failed send of a new question (HoCR G1 P2-1 STALE probe) is not treated as an agreement.

## Gates & evidence (offline, 0 USD)
- Fail-first on base (`099049d3`): `34 failed | 51 passed (85)` (`tests/np13-typed-count-agreement-replay.test.ts`).
- After patch: `85 passed (85)`.
- Neighbours + design guards (10 files): `10 passed (10)`, `291 passed (291)` (allow-list unchanged).
- Mutants (Technical Planner `mutants.py`): `23/23` killed.
- Typechecks under `heavy.lock`: root `tsc --noEmit` exit `0`, agent `tsc --noEmit` exit `0`.
- `vitest related` on the 3 prod files: `434 passed | 2 skipped (436)` files, `7395 passed | 4 skipped | 21 todo (7420)` tests, exit `0`.

## Known limits
- Only the 12 existing yes words in `CAPABILITY_SCOPE_YES` are recognized; «يناسبني», «طيب», «اه», «اوكي» are not covered (kept on the existing ask-again path).
- D-0202 real-model proof (5/5 runs with `NP11_REPLY=typed`) is pending its own CTO cost card.
