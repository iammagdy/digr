# DT-20261214-vercel-cpu B1 — the mission poller can pause and be woken

Plan: `/srv/diger-team/shared/handoff/DT-20261214-vercel-cpu/PLAN-CPU.md`. Non-money.
- `src/lib/missionPoller.ts`: `startMissionPolling` takes an optional `paused()`; while it is true the loop parks (no timer, no read). The handle has `wake()` (one read now, only if parked) and `rearm()` (restart the timer with the current pace). Without `paused` nothing changes, so `useMissionPanel` is untouched.
- Tests: `tests/dt-20261214-vercel-cpu-poller.test.ts` (fake timers: a hidden tab makes 0 reads and 0 timers over 24 h, `wake` makes exactly one read).
- Nothing calls the new options yet; the card uses them in B2.
