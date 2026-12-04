# DT-20261204-mission-progress (S5 + S2)

- **Decision:** D-0448 (plan: `STEPS-A-mission-progress-v1.md`, CR Gate 1 r1: `DT-STEPS-A-mission-progress-G1r1.md`).
- **S5 («بنجهز السعر»):** `agent/src/llmPlanner/planner.ts` marks the single price-start progress event (`بنجهز العدد والسعر من العينة الحقيقية.`) with `{ planning_price: 1 }`, `agent/src/llmPlanner/run.ts` forwards `counts` when present, and `src/lib/agentMission/customerView.ts` activates step 4 only when the latest `progress` event carries `planning_price === 1` and no `answer` event followed it (B1).
- **S2 (read failure logging):** `src/lib/missionPoller.ts` exports `readFailureCode` and `createReadWatch` (logs `1st`, `3rd`, and every `10th` failure with code and streak only); `src/components/mission/AgentMissionCard.tsx` calls them inside `read()` without changing the poll loop, delays, or abort timer.
- **Tests:** `tests/dt-20261204-mission-progress.test.ts` (MP1–MP13 + B3 source-contract check).
