# DT-20261219-np12-count-words — PR-A: the count read (Lead Architect)

- **Base:** origin/main 31dc43d1. Branch `team/DT-20261219-np12-count-words-pra`.
- **Plan:** PLAN v2 (sha 857f81d7), part A. HoCR Gate 1 r2 GREEN (P0 0 / P1 1 / P2 2). P1-1 and both P2s are folded in.
- **Cost:** offline, fakes only, 0 USD. No provider, model or network call.

## Scope (3 code/test files + this doc)

| File | Change |
|---|---|
| `src/lib/agentMission/numberWords.ts` | `wholeWordNumber`: the WHOLE text is one cardinal number in words, else null. Strict composition so two numbers are never added into one. FIX-2 rules 1–3, the joined «عشرة» at the tens place, and HoCR r2 FIX-3 (4 conditions, listed below). |
| `src/lib/agentMission/countEvidence.ts` | `confirmFromAnswer` word fallback. It reads a number written in words in each slot, and the generic people label («شخص») counts as the asked person. `wordPair` takes exactly one reading. `splitsOneNumber` (P2-1) refuses a cut inside one number; a comma cut is kept. |
| `tests/np12-count-words-replay.test.ts` | New file, 105 tests. The msn_8004 replay, must-pass cases, the D-0468 counter-cases, FIX-2, P2-1/P2-3, FIX-3 and r2 P2 guards. |

**Not in this PR:**
- PR-B: `notices.ts`, `runMission.ts`, `treg-company-old-path.test.ts` and the M5 notice test. PR-B belongs to the Senior Developer.
- NP-11: `plan.ts`.
- PR-2: `tools.ts`, `run.ts`, `planner.ts`, `shownWords.ts`.
- No new word list and no provider names.

## FIX-3 (HoCR G1 r2 P1-1)

1. A bare «عشر» may follow a unit only while no ten has been used. So «عشرين وخمسة عشر» → null, not 35.
2. A bare hundred must be the «مية» word, and must follow a unit that opened the number or follows the thousands (`lowBefore > PLACE.hundred`). So «مية وخمسة مية» and «خمسة ميتين» → null, while «تلات الاف وخمسة مية» stays 3500.
3. A bare thousand is allowed only as the first thousand. So «الف وتلات الاف» → null.
4. The plural «آلاف» never opens a number. So «آلاف» → null.

These counter-cases keep their readings: 25, 325, 105, 110, 210, 115, 1015, 3500, 15000, 15×1, 5×10 (comma cut), and «خمس شركات واحد من كل شركة» 5×1.

## Gates (D-0274)

- **Fail-first on v2** (without FIX-3): 10 of 105 tests fail. They are exactly the 10 FIX-3 tests.
- **Fail-first on base** 31dc43d1 (source files at base, this test file): 55 of 105 tests fail.
- **Mutants:** 20 mutants run on the replay test, each restored byte for byte afterwards.
  - Killed (19): MU1, MU2, MU3, MU-C, MU-D, MU-F, MU-G, MU-H (FIX-3c), MU-I, MU-J, MU-K, MU-L, MU-N, MU-P, MU-Q, MU-R (FIX-3a), MU-S and MU-T (FIX-3b), MU-U (FIX-3d).
  - Survives (1): MU-A. It is an equivalent mutant once P2-1 is in. PLAN v2 has the proof, and HoCR confirmed it at G1 r2 with an enumeration of 1,508,597 replies.
- **Type checks:** root `tsc --noEmit` 0 errors, `agent` typecheck 0 errors, both under heavy.lock.
- **vitest related:** above 200 files, so it is skipped locally under D-0193. The 19 named suites ran instead (see the handoff GATES file). The full suite is proven by CI.
- **`git diff --check`:** clean.
