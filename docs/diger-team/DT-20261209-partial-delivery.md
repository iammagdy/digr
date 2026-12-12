# DT-20261209-partial-delivery (D-0523 / D-0526)

## Cause
`agent/src/llmPlanner/prompts.ts` instructed the model to return `decision: "cannot"` whenever any part of a request lacked a catalog capability, refusing the entire request even when other parts were servable.

## Fix
- `agent/src/llmPlanner/prompts.ts`: Added required `unavailable_parts: [{ what_ar, why_ar }]` to `UNDERSTAND_SCHEMA` (+3 required properties, 0 optional; `UNDERSTAND_SCHEMA_NO_ASK` inherits it) and updated `UNDERSTAND_SYSTEM` so multi-part requests with an impossible part plan the servable parts and disclose the impossible ones in `unavailable_parts` (`decision: "cannot"` only when no part can be served).
- `agent/src/llmPlanner/planner.ts`: Added `unavailablePartsOf` (tolerant read, cap 4) and `unavailableDisclosure` (`customerSafe` with fixed Arabic fallbacks) fed into `assemblePlan` (`plan.unserved_steps`) only; `listed` quote and pricing paths remain untouched.
- `tests/llm-first-planner.test.ts` & `tests/planner-schema-guard.test.ts`: Added T1–T11, P2 prompt/fallback/dedupe pins, and `D0523_REQUIRED_ADDED = 3` guard bump.

## Scope & Limits
Non-money Tier B LLM layer only; `src/lib/agentMission/*`, `runMission.ts`, `spendGate*`, `missionSettlement.ts`, and pricing paths are untouched.
