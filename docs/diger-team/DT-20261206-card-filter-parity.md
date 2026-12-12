# DT-20261206-card-filter-parity (D-0500, D-0501, D-0502)

**Goal:** Guarantee parity between what the plan card promises and what execution filters, delivers, and bills (fixing `msn_9f1b1e1772e24a36ee1e`: card promised «بدون الردود» while 2 replies were delivered and billed).

## What changed
- **Enforcement & filter parity (Branch A + LA fixes 1 & 4):**
  - `src/lib/agentMission/enforcement.ts`, `src/lib/agentMission/filters.ts`, `agent/src/items/ingest.ts`, `src/lib/agentMission/stageConstraints.ts`, `src/lib/agentMission/editEnforcement.ts`, `src/lib/agentMission/planEdit.ts`, `src/lib/agentMission/customerActions.ts`: shared raw-mode enforcement table (`RAW_ROOT_ENFORCED_KINDS`, `RAW_CHILD_ENFORCED_KINDS`), `runnableRecipesOf` enumerating primary, `engine.sources`, `engine.alternatives`, both `paid_sources` sides, and stored rows; `boundLevel` requiring exact mapped fields across every runnable recipe; fail-closed `filterVerdict` for `full` filters; and edit-time re-derivation + reseal.
- **Planner structured constraints & recipe keys (Branch B, SD-1..SD-3):**
  - `agent/src/llmPlanner/prompts.ts`, `agent/src/llmPlanner/planner.ts`: added `exclude` (`replies`/`reposts`) and closed `language` (`ar`/`en`/`other`) to `UNDERSTAND_SCHEMA` and `UnderstoodStep`; recorded `mapped_keys` on `stage.engine` and every alternative in `alternativesOf` (including `paid_sources` sides); wired `runnableRecipesOf` + `compileStageConstraints` + `applyGapNotes` in `assemblePlan`; and populated `compiled.constraints`, `compiled.conditions`, and `compiled.llm.steps`.
- **Code-owned neutral card & per-stage scoped lines (HoCR fixes 2 & 3):**
  - `src/lib/agentMission/cardParity.ts`, `src/lib/agentMission/gapLines.ts`, `src/lib/agentMission/toolInput.ts`, `src/lib/agentMission/plan.ts`, `agent/src/runMission.ts`: `neutralModelFirstCard` uses `HEADLINE_NEUTRAL_NO_TOPIC` and `STAGE_TITLE_NEUTRAL` without model topic prose; `requestPartsAr` omits model topic prose; `sealCardParity` strips `model_assumptions_ar` on every audit outcome; `gapsOfConstraints` + `assumptionLinesOf` + `cardParityIssues` validate by `(stageKey, kind, canonical value)` and render `ENFORCED_SCOPED` / `GAP_SCOPED_PARTIAL` / `GAP_SCOPED_NONE` when stages differ.
- **Tests & fixture:**
  - `tests/fixtures/dt-20261206-card-filter-parity/plan.json`, `tests/dt-20261206-card-filter-parity-e2e.test.ts`, plus Branch A/LA/A2 suites and `tests/llm-first-planner.test.ts` + `tests/news-on-company-platform-run.test.ts`.

## Scope & SQL
- **Tier A:** `src/lib/agentMission/editEnforcement.ts`, `src/lib/agentMission/planEdit.ts`, `src/lib/agentMission/customerActions.ts`, `src/lib/agentMission/filters.ts`, `src/lib/agentMission/enforcement.ts`, `src/lib/agentMission/cardParity.ts` (LA fixes 1+4 + HoCR fixes 2+3; approval, pricing, holds, and ledger untouched).
- **SQL:** NO (no migrations, no schema changes).
