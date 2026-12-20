# DT-20261220-np17-people-relevance — PR #914 follow-up (wiring fix + M14 test)

Fixes the #914 gap found by HoCR G2 (mutant M14) and uncovered by driving the real `agent/src/tools.ts` `propose_plan` path:

- **Root cause:** `agent/src/tools.ts:373` passes `requestText: askedTextOf(mission)` (`${mission.request_text} ${mission.answer_text ?? ""}`), so `lookup.requestText` already contained `answer_text` (`«موافق»`) even when `answerIsCountReply: true`.
- **Fix (authorized narrow change):**
  - `agent/src/tools.ts`: add `requestOnlyText: mission.request_text` when `answerIsCountReplyNow` is true, leaving `requestText` unchanged for quantity, wording/language, and contact readers.
  - `src/lib/agentMission/plan.ts`: add `requestOnlyText?: string` to `PlanLookup` and set `sectorText = lookup.answerIsCountReply === true ? (lookup.requestOnlyText ?? lookup.requestText ?? "") : requestWords`.
- **Test (`tests/np17b-count-reply-wiring.test.ts`):** drives `buildTools` -> `propose_plan` -> `makeBuildContext` -> `makeLookup` -> `validateAndPricePlan` with fakes only (confirmed count reply `«موافق»`, no state file, older-answer state file, and counter-case `«خليهم 30»` preserving quantity `30`). Kills both M14 (`tools.ts:375` dropped) and `plan.ts:1037` (`requestOnlyText` dropped).
