# DT-20261213-sheet-polish: PR-3 (Bounded catch-up poll)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-sheet-polish/PLAN-v2.md` (sha256 `e834b8f95b21a2934bdf1b93f1dd83f58997f281a82e857371a0dfeb6fde4469`)

## Changes
1. **Added `src/lib/agentMission/stage2/catchUp.ts`:**
   - `startCatchUp`: after `refresh()` is triggered (e.g. when `rowsHint > known`), retries every `2_000 ms` up to `8` times (`16 s` max), stopping immediately when `delivered` changes, the mission is no longer live, or the caller cancels.
   - **P2 folded (`resetDelay`):** when a catch-up burst exhausts all 8 tries without news while the mission is still live, invokes `resetDelay?.()` so the poller resets its backed-off delay back to the normal interval instead of staying at the `30 s` cap.
2. **Updated `src/hooks/useLiveSheet.ts`:**
   - Wired `startCatchUp` inside `refresh` (cancelling any prior catch-up burst so hints never stack timers, and passing `resetDelay: () => poller.current?.setWindow({})`), and cancelled `catchUp.current` in the effect cleanup.
3. **Added `tests/dt-20261213-live-catchup.test.ts`:**
   - 6 tests covering 8x `2000 ms` retries + `resetDelay` on exhaustion, stopping on news without reset, stopping when `live()` becomes false, cancel before run, bounded counter over 100 runs, and `useLiveSheet.ts` wiring.

## Note on live timing
This PR fixes only the client-side poll-race / backoff lag; `agent/src/stage2/liveWriter.ts` still throttles snapshots at `5 s` without a trailing write, so QA should verify live timing with timestamped `/live` responses after merge.

## Verification
- Fail-first on `origin/main` (before `catchUp.ts`): `tests/dt-20261213-live-catchup.test.ts` failed (`Cannot find module '../src/lib/agentMission/stage2/catchUp'`).
- Mutants `M1`, `M2`, `M3`, `M4`: all 4 turned RED (`exit=1`) and reverted.
- Named suites (`dt-20261213-live-catchup`, `stage2-live-poller`, `stage2-live-poll`): `3/3` files passed, `24/24` tests passed.
- Push gate (D-0274): `npx tsc --noEmit` exit `0`, `npm run agent:typecheck` exit `0`, `npx vitest related --run` on the 3 code/test files passed (`0` failures).
