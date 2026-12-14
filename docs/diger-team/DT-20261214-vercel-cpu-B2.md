# DT-20261214-vercel-cpu B2 — the mission card stops asking in a hidden tab and asks slower while waiting for the customer

Plan: `/srv/diger-team/shared/handoff/DT-20261214-vercel-cpu/PLAN-CPU.md`. Non-money. Needs B1 merged first.
- `src/lib/agentMission/pollDelay.ts`: `cardPollDelayMs` returns `null` for a hidden tab (no read). A card waiting for the CUSTOMER (plan, question) asks every **30 s** (`CARD_WAITING_CUSTOMER_MS`, was 8 s). A live card (waiting, planning, running) keeps 2.5 s. The 3-minute fast window after the customer's tap is unchanged.
- `src/components/mission/AgentMissionCard.tsx`: the loop is paused while hidden; becoming visible, `online` and `focus` call `wake()` (one read); the customer's tap calls `rearm()` so the next read is immediate-fast.
- Tests: `tests/round26-waiting-and-holding.test.tsx` (pure delays and source pins); two older source-pin tests follow the new effect text: `tests/planning-resilience-card-reads.test.ts` (D3) and `tests/treg-company-admission.test.ts` (G).
- No money path, price, ledger or hold is touched.
- Known limit (accepted in the plan): while the card waits for the customer, server-driven changes (plan/question phases, price, approval state, expiry, approval from another device) appear within 30 s, not 2.5 s. Taps, focus and visibility reads are unaffected.
