# DT-20261206-unified-llm-cap (D-0485 item 1, D-0494)

**Goal:** One daily LLM spend cap across chat, worker planning, and research approvals (`llm_usage`), with fail-closed strict reads for worker planning and approvals.

## What changed
- **Strict daily cap read (`src/functions/shared/rateLimits.ts`, `src/lib/server/providerLimits.ts`):** Added `resolveProviderLimitsStrict` (throws on settings read error, falls back to env/50 only when missing, never touches the 30s cache) and `llmDailyCapState(..., { strict: true })`. Chat (`checkGlobalDailySpendCap`) remains byte-identical.
- **S2 transport request body builders (`agent/src/review.ts`, `src/lib/agentMission/chatModel.ts`):** Exported `reviewRequestBodies`, `jsonRequestBodies`, and `chatRequestBodies` for exact pre-send bound calculation.
- **Worker LLM daily meter (`agent/src/llmDailyMeter.ts`):** Records every worker phase (`mission_planning`, `mission_execution`) in `llm_usage` stamped with call end time; serializes planning admission (`admitChain`) counting `DB + confirmedLog(seq > seq0) + pending(incl. failed) + inFlight` (full SDK envelope `$5.60` for Sonnet planning); writes durable `llm_cap_refusal.json` marker before terminal writes; fences planning store (`plan_ready`, `needs_input`, `queued` -> `unserved` with `PLANNING_CAP_AR`).
- **Worker & approval wiring (`agent/src/runMission.ts`, `agent/src/main.ts`, `src/lib/agentMission/llmCapGate.ts`, `src/lib/agentMission/approval.ts`, `src/lib/agentMission/adminActions.ts`, `src/app/api/missions/[id]/route.ts`):** Wired meter factory in `main.ts`, marker check (fail-closed on read error) + early exits + recovery branch in `runMission.ts`, and strict approval gates before `approveMission` / free-rerun grant / wallet check.
- **Tests (`tests/llm-daily-cap-unified.test.ts`, `tests/llm-daily-meter.test.ts`, `tests/llm-daily-cap-mission.test.ts`, `tests/llm-daily-cap-approval.test.ts`, `tests/s2-request-body-builders.test.ts`):** Cases C1–C21 and mutants M1–M36 (36/36 killed).

## Scope & SQL
- **Tier A:** Money-adjacent spend cap (Megz approval required before merge, D-0444).
- **SQL:** NO (no migrations, no schema changes).
