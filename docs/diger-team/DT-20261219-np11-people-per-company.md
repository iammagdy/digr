# DT-20261219-np11-people-per-company — NP-11 (two people per company gets a plan) — Senior Developer

- **Task:** DT-20261219-np11-people-per-company (NP-11), non-money brain fix.
- **Owner:** Senior Developer (D-0199 — brain files). **Branch:** `team/DT-20261219-np11-people-per-company`, cut from `31dc43d1` (PR #903) and rebased onto `origin/main` `ed09fe2f` (PR-A #905 merged; `plan.ts` byte-identical between the two, so the gate below still holds).
- **Steps:** `/srv/diger-team/architect2/work/DT-20261219-np11-people-per-company/STEPS.md` (v2, sha `b18f08b5`) — Edits 1+2 of `np11-plan.patch` (sha256 `c5af39df…`).
- **Gate 1 r2 (Code Reviewer):** GREEN — `/srv/diger-team/bughunter2/work/DT-20261219-np11-G1r2.md`.
- **No money:** no price, points, hold, pin, catalog, ledger or SQL change. 0 USD, 0 provider/model calls, no production.
- **Files touched (3):** `src/lib/agentMission/plan.ts` (Edits 1+2), `tests/np11-people-per-company-replay.test.ts` (new, 21 tests), this doc. No other file.
- **No overlap with PR-2 (#904):** NP-11 touches `plan.ts` at ~**834-862** and ~**1211-1229**; PR-2 (#904) touches `plan.ts` at ~**1265-1280** (one import + the stage/no-reason hunk). No shared hunk, no shared line (both apply orders checked on `31dc43d1`). **No PR-A / PR-B file** (`numberWords.ts`, `countEvidence.ts`, `notices.ts`, `runMission.ts`, `tools.ts`, `run.ts`, `planner.ts`) is touched.

## What changed (Edits 1+2, `plan.ts` only, +16 / -3)

| Edit | What | Why |
|---|---|---|
| 1 (~834-862) | The customer's answer is read **once**: when `lookup.answerText` is already inside `lookup.requestText` (the worker's `askedTextOf` builds `requestText` from request + answer), the per-parent asks are read from `askedWords` = `requestText`, not from `requestText + " " + answerText`. The fallback joins as before when the answer is NOT inside `requestText`. | Reading the same words twice counted **two** asks per parent («٢ شخص من كل شركة» = two asks), and no single child stage can serve two asks — so a valid plan was refused. |
| 2 (~1211-1229) | A **delivered** people stage serves **one** people ask, never one its title already served: `peopleStageCount` (delivered people stages, found by the catalog capability or the stage role — never by a title word), `unservedByTitle` still runs on **all** asks first, then `peopleStagesLeft` (capacity minus the people asks the titles already served) serves the remaining people asks. | P1-1 (Gate 1): one stage must not serve a people ask by its title **and** a second, different people ask. |

`isPeopleStage` (`people.ts`) and `isPeopleNoun` (`childSources.ts`) are already imported in `plan.ts`: **no new import**.

## What the customer gets now

- «صناع القرار مع الإيميل المهني في ٥ شركات» + answer «٥ شركات، ٢ شخص من كل شركة» → **a plan** (5 companies × 2 people = 10), never «تعذّر استكمال» (M1/M2/M3).
- «٢ مدير + ٣ موظفين من كل شركة» when one people stage is titled «مدير من كل شركة» → still **refused** for «موظفين لكل» (K1, the P1-1 rule) — same as base.
- company-only plan with a people ask → still refused (C1/C2). Non-people asks (comments) → unchanged (C3/C4/C5).

## Gates (local, offline, 0 USD)

All runs under `flock /srv/diger-team/shared/heavy.lock`, offline, 0 USD, no provider or paid model call.

- `npx tsc --noEmit -p .` → exit 0
- `npm run agent:typecheck` → exit 0
- `git diff --check` → clean
- replay file with the patch → **21 passed / 0 failed**
- **fail-first on base** (test file only, `plan.ts` at `31dc43d1`): **10 failed / 11 passed (21)** — the 10 red are M1, M2, M3, H1, C4, C5, K2, K3, K6, K7
- **v1-patch-only** (v1 `patch-plan.diff`, no P1 fix): **1 failed / 20 passed (21)** — only K1 red
- 24 named suites + design-guards (25 files) → **25 passed, 517 tests passed, 0 failed**, exit 0 (log `/tmp/opencode/np11-named.log`)
- design-guards: 0 unexpected, allow-list file unchanged
- Mutants (STEPS §Mutants): 12 run on the final tree — 10 red (N1-N4, N7-N12), 2 provably equivalent (N5, N6)
- Not run: GitHub CI (full suite), and the D-0202 real-model 5/5 proof (costs model money; NOT part of this order)

**Needs Megz:** review and merge decision (the PR stays draft until CTO orders the push).
