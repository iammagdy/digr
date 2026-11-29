# DT-20261129-oldpath-company-refusal

Track B (D-0336 + D-0337) — Old-path companies-only planning refusal fix.

## Root Cause
When the planner understood `«عايز ٢٥ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف»` with no people step (`!ctx.understoodPeople`), the old planning path still treated `«موظف»` via word matching (`perParentQuantities(askedTextOf(mission))`) as an implied per-company people ask. This caused `catalog_search` ranking demotion, `treg_call` sample caps and `over_budget` `next_sources` targeting people sources, repeated formal `propose_plan` rejections, repeated 4xx calls, and a `cannot_serve` / 56-turn refusal instead of a companies-only plan card.

## Binding Changes Implemented
1. **`src/lib/agentMission/plan.ts` (S1.4–S1.5)**
   - Added optional `plannerDecidedNoPeople?: boolean` on `PlanLookup`.
   - Filtered `q.implied === true` entries out of `perParentAsks` when `lookup.plannerDecidedNoPeople === true`, while preserving explicit per-parent asks (`q.implied !== true`).
2. **`agent/src/tools.ts` (S1, S2, S3, S6, A1, A2, Price Guard)**
   - Added `planningDecidedNoPeople(ctx)` (`Boolean(ctx.plannerUnderstanding) && !ctx.understoodPeople && !ctx.forceCompaniesOnly && !ctx.isRecoveryRetry`), `askedPerParent`, `hasExplicitPeopleAsk`, `droppedImpliedPeopleAsk`, and `bestCandidateIsCompaniesSearch` (using catalog `operationOfCapability(...) === "companies.discover"`).
   - Replaced all 4 `perParentQuantities(askedTextOf(mission))` call sites in `tools.ts` with `askedPerParent(ctx, askedTextOf(mission))` (`catalog_search` site 1, `treg_call` sites 2/3, and `over_budget` / `stage_reserved` site 4).
   - Passed `plannerDecidedNoPeople: true` in `makeLookup`.
   - Appended `PEOPLE_DROPPED_NOTE_AR` once (deduplicated) in `finalizeAcceptedPlan` when `droppedImpliedPeopleAsk(ctx, askedTextOf(mission))` holds and the finalized plan has no child stage.
   - **A1 explicit people guard**: Explicit per-company people numbers (`hasExplicitPeopleAsk`) are never dropped by S3 (`bestEffort`) or the pre-price guard; `isRecoveryRetry` (`«نحاول تاني»`) preserves `planningDecidedNoPeople(ctx) === false`.
   - **Pre-price guard (`propose_plan`)**: When `planningDecidedNoPeople(ctx) && !hasExplicitPeopleAsk(...) && bestCandidateIsCompaniesSearch(...)` and `stagesIn.some(stageHasPeople)`, reuses the `forceCompaniesOnly` guard (`recoverFromSaved` with `companiesOnlyGuard: true`) so a model-proposed people stage with discovery OFF is never priced or held (`0` held before approval).
   - **S2 failed call-shape dedup**: `RunState.failedShapes` records `(endpointId, sortedParams)` after client 4xx failures (`400..499` excluding `408` and `429`), blocking identical repeats in planning (`refused: "repeat_failed_shape"`) while allowing different parameters and allowing transient `408`/`429`/`5xx` retries.
   - **S3 (`bestEffort`) + A2 capability check + S6 logging**: Enabled `bestEffort: true` on `rejectOrRecover` and `recoverCompanyPeoplePlan`, gated strictly by `planningDecidedNoPeople(ctx) && !hasExplicitPeopleAsk(...) && brokeDown && state.planRejections?.last !== "data" && bestCandidateIsCompaniesSearch(...)`. Appends `BEST_EFFORT_NOTE_AR` once when triggered. `rejectOrRecover` logs counts/categories only (`state.planRejections?.lastCategories`), never raw issue text.
3. **`agent/prompts/system.md` (S1.6)**
   - Clarified that an employee-size range on companies is a companies filter condition, never a child people stage unless decision makers/managers are asked.
4. **`evals/live-intelligence/cases.ts` (OP1, OP2a/b/c, OP3)**
   - Added offline regression eval cases for `OP1` (live size-word request), `OP2a/b/c` (managers with size words, decision makers by title, managers without number/size), and `OP3` (plain companies). Note: `cases.ts` definitions are offline eval fixtures; live/paid eval runs were not executed per Track B constraints.

## Verification Summary
- **TDD Fail-First (`3ada58e1`)**: `tests/dt-20261129-oldpath-company-refusal.test.ts` — **7 failed | 5 passed (12)** (expected controls `A1 explicit`, `M2b`, `T3`, `A2`, `T5` passed prior to introducing S3).
- **T5 / M4 (`last !== "data"`)**: Tested directly via `exclude_terms` triggering `DATA_REJECTION` (`state.planRejections.last === "data"`) alongside a prior `over_budget` refusal (`hasOwnLimit: true`); kills `M4`.
- **Suite Pass**: `tests/dt-20261129-oldpath-company-refusal.test.ts` (13/13) and all 22 named suites passed.

## Mutant Kill Table
All 14 mutants verified in detached temporary worktree against `tests/dt-20261129-oldpath-company-refusal.test.ts`:

| Mutant | Mutation | Killing Test | Result |
| --- | --- | --- | --- |
| `M1` | Revert `askedPerParent` filter in `tools.ts` | `T6` | KILLED (RED) |
| `M2` | Remove `plannerDecidedNoPeople` implied filter in `plan.ts` | `M2 direct pin` | KILLED (RED) |
| `M2b` | Remove `!ctx.isRecoveryRetry` from `planningDecidedNoPeople` | `M2b` | KILLED (RED) |
| `M3` | Drop explicit `q.implied !== true` asks too in `plan.ts` | `M2 direct pin` | KILLED (RED) |
| `M4` | Remove `last !== "data"` guard from `bestEffort` | `T5` | KILLED (RED) |
| `M5` | Revert `wantsPeople` on `over_budget` (`tools.ts`) | `T6` | KILLED (RED) |
| `M6` | Remove `bestEffort` from `forceCompaniesOnly` in `recoverFromSaved` | `T2` | KILLED (RED) |
| `M7` | Remove `planningDecidedNoPeople(ctx)` guard from `bestEffort` | `M7 pin` | KILLED (RED) |
| `M8` | Remove `bestEffort: true` in `rejectOrRecover` | `T2 (M8 direct)` | KILLED (RED) |
| `M9` | Remove `bestEffort: true` in `recoverCompanyPeoplePlan` | `T2 (SDK stop)` | KILLED (RED) |
| `M10` | Disable `failedShapes` dedup check in `treg_call` | `T4a` | KILLED (RED) |
| `A1_explicit` | Disable `!hasExplicitPeopleAsk` guard in `bestEffort` | `A1 explicit` | KILLED (RED) |
| `A2_jobs` | Remove `bestCandidateIsCompaniesSearch` guard in `bestEffort` | `A2` | KILLED (RED) |
| `Price_guard` | Remove `companiesOnlyNoPeople` from pre-price guard | `Price guard` | KILLED (RED) |

## Rollback
Revert the single PR commit (`git revert <sha>`). No database migrations, environment variables, or external state changes are required.
