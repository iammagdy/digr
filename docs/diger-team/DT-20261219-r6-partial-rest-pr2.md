# DT-20261219-r6-partial-rest — PR-2 (المرحلة B: العقل والنص) — Senior Developer

- **Task:** DT-20261219-r6-partial-rest (D-0658), items 2b, 3, 4, 5 = steps B1–B7 of PLAN §PR-2.
- **Owner:** Senior Developer (D-0199 — brain files). **Base:** `origin/main` `31dc43d1` (PR-1 merged). **Branch:** `team/DT-20261219-r6-partial-rest-pr2`.
- **Plan:** `/srv/diger-team/architect/work/DT-20261219-r6-partial-rest/PLAN.md` (sha 1c3de704…), section «PR-2 — Phase B».
- **Gate 1 r1 (Code Reviewer):** RED with two P0 + one P1 — applied per CTO ruling D-0658 add.3, no plan round.
- **Gate 1 r2 (Code Reviewer):** GREEN on `f762846c` (0 P0, 0 P1 new, 4 P2) → `/srv/diger-team/bughunter2/work/DT-20261219-r6-partial-rest-G1-r2.md`. Its P2-1 (the stage-branch B6a has no test) is closed here by `tests/r6-partial-rest-b6-stage.test.ts`.
- **No money:** no price, hold, offer, settlement, SQL, gateway or never-touch file is touched. 0 USD, 0 provider calls, no production, no keys.
- **PR-1 (Lead Architect, money)** is a separate branch and is NOT touched here: `overLimit.ts`, `customerActions.ts` and the basket hunk of `plan.ts` are untouched. The only `plan.ts` hunks here are the text hunks (`:1268`, `:1276`, `:1278`) plus one import line.

## What changed (B1–B7)

| Step | File | Change |
|---|---|---|
| B1 | `agent/src/tools.ts` | The finish handler reads ONLY `ctx.disclosedUnavailable` (the checked words); the raw `plannerUnderstanding.unavailable` never reaches the customer and never raises the unavailable-parts refusal. `ToolContext.plannerUnderstanding` is narrowed to `GiveUpUnderstandingInput` (no `unavailable`). |
| B2 | `agent/src/llmPlanner/run.ts` | `replaces` (the number the customer replaced) is carried only when the confirmed count IS one of the offered values; a number the customer typed that was never offered is no longer explained. |
| B3 | — (pin only) | A stored ask of kind `combined` can never carry `replaces` (the parser drops it) → `number_unexplained`. Defence in depth, pinned by a test. |
| B4 (item 4d) | — (test only) | An unreadable balance → `detail=funded_wallet_or_cap`, the fixed Arabic sentence, 0 sends, 0 hold. The test helper got a test-only `balanceUnreadable` option; no source change. |
| B5 | `src/lib/agentMission/shownWords.ts`, `agent/src/llmPlanner/planner.ts`, `src/lib/agentMission/plan.ts` | `UNAVAILABLE_WHAT_FALLBACK_AR` and `UNAVAILABLE_WHY_FALLBACK_AR` live once in `shownWords.ts`; the planner imports and re-exports them (the old import path keeps working); the card builder compares the constant, never the words. |
| B6 | `src/lib/agentMission/plan.ts` | An empty or blank reason of a confirmed part is told with the fixed words («لا يتوفر لدينا مصدر يعطيه الآن») instead of an empty line, on BOTH paths: an independent unavailable part (`:1279`) and the missing per-parent ask (`:1269`, B6a). A reason the model wrote stays word for word. The price of the card does not move. |
| B7 | `agent/src/llmPlanner/planner.ts` | The reason the source cannot serve the part is written the way the customer reads it: the trailing full stop is added once, and a sentence that already ends with «؟», «!» or «?» gets no extra full stop. A «٪», a bracket or a quote is part of the reason and stays. |

## The Code Reviewer's fixes (CTO ruling D-0658 add.3)

- **P0-1 (B7):** no Arabic literal in a regex. `TRAILING_STOP_MARKS = /[.,\u060C\u061B;:\s]+$/u` and `TERMINAL_MARKS = ["\u061F", "?", "!"]` sit ABOVE the doc comment, outside the source-pin slice of `tests/llm-first-planner.test.ts`; the body uses `.some((m) => body.endsWith(m))` and never `.test(` / `.match(` / `includes(`. `tests/design-guards.test.ts` (arabic_regex) stays green.
- **P0-2 (B1):** the existing literal in `tests/r6-oldpath-handover.test.ts` ends with `as ToolContext["plannerUnderstanding"]` — an assertion, nothing loosened; the `:240` case stays green.
- **P1 (B4 pin):** the B4 behaviour pin (model count 12 against a stored confirmation of 10) is **dropped**: the count gate forces `step.count.total = confirmed.companies` before the funded route, so the guard cannot be reached that way (mutant-equivalent, the same reason the Code Reviewer gave). The guard stays in the code as defence in depth, and this behaviour is pinned by the B2 counter test instead.

## One finding to read before the merge

The plan asked for a behaviour test of the **second** «no step delivered» refusal (`planner.ts:2691`). That branch is not reachable today: `bindLookups` drops only a step marked `lookup`, and a step is marked `lookup` only when it is NOT a delivering step (`isLookupStep` requires `!step.deliver`), so a delivering step is never dropped and `delivered.length` can only be 0 when no delivering step was built at all (the first refusal, `planner.ts:2663`). The behaviour test is therefore written on the reachable refusal (the refusal text is exactly `noServedReasonAr(...)`, no plan, nothing held) plus a pin that proves the second branch is defence in depth (`isLookupStep` is false for a delivering step, and `bindLookups` keeps a delivering step). This is the same kind of unreachable pin the CTO already ruled on for B4.

## Gates (local, offline, 0 USD)

All runs under `flock /srv/diger-team/shared/heavy.lock`, offline, 0 USD, no provider or paid model call.

- `npx tsc --noEmit -p .` → exit 0
- `npm run agent:typecheck` → exit 0
- `git diff --check` → clean
- Named suites (PLAN §PR-2): `tests/llm-first-planner.test.ts`, `tests/treg-company-admission.test.ts`, `tests/r6-oldpath-handover.test.ts`, `tests/r6-oldpath-unavailable.test.ts`, `tests/dt-20261212-r6-followup.test.ts`, `tests/r6-confirmed-unavailable.test.ts`, `tests/r6-funded-fit.test.ts` + `tests/design-guards.test.ts` → 8 files, 347 passed, 0 failed
- Fail-first (the four suites that carry a new behaviour test, without the source changes): **10 failed | 306 passed (316)**
- `vitest related` on the 5 changed source files plus the new `tests/r6-partial-rest-b6-stage.test.ts` (930 related test files) → **925 files passed | 5 skipped (930)**, **15202 tests passed | 47 expected fail | 67 skipped (15316)**, exit 0 (log `/tmp/opencode/g3-vitest-related.log`)
- B6a mutant check: reverting `plan.ts:1269` to `confirmed.reason_ar` (no `trim() || FALLBACK`) → `tests/r6-partial-rest-b6-stage.test.ts` 3 failed / 1 passed (the three empty/blank cases), so the new test kills the mutant
- The full `vitest run` is not run locally (D-0274): GitHub CI runs it on this head.

**Needs Megz:** review and merge decision (PR stays draft until CTO orders the push).
