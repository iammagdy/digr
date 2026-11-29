# DT-20261129-oldpath-company-refusal

Track B (D-0336 + D-0337 + D-0341 + D-0342) — Old-path companies-only planning refusal & conflict-question fix.

## Root Cause
When the planner understood `«عايز ٢٥ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف»` with no people step (`!ctx.understoodPeople`), the old planning path still treated `«موظف»` via word matching (`perParentQuantities(askedTextOf(mission))`) as an implied per-company people ask. This caused `catalog_search` ranking demotion, `treg_call` sample caps and `over_budget` `next_sources` targeting people sources, repeated formal `propose_plan` rejections, repeated 4xx calls, and a `cannot_serve` / 56-turn refusal instead of a companies-only plan card.

When the planner is off (`!ctx.plannerUnderstanding`), the live request is still refused because both S1 (`planningDecidedNoPeople`) and S3 (`bestEffort`) require the planner's understanding.

## Binding Changes Implemented
1. **`src/lib/agentMission/plan.ts` (S1.4–S1.5)**
   - Added optional `plannerDecidedNoPeople?: boolean` on `PlanLookup`.
   - Filtered `q.implied === true` entries out of `perParentAsks` when `lookup.plannerDecidedNoPeople === true`, while preserving explicit per-parent asks (`q.implied !== true`).
2. **`agent/src/tools.ts` (S1, S2, S3, S6, A1, A2, D-0341 Conflict Question Guard)**
   - Added `planningDecidedNoPeople(ctx)` (`Boolean(ctx.plannerUnderstanding) && !ctx.understoodPeople && !ctx.forceCompaniesOnly && !ctx.isRecoveryRetry`), `askedPerParent`, `hasExplicitPeopleAsk`, `droppedImpliedPeopleAsk`, `bestCandidateIsCompaniesSearch` (using catalog `operationOfCapability(...) === "companies.discover"` so jobs sources never trigger companies-only recovery/question), `BEST_EFFORT_NOTE_AR`, `PEOPLE_DROPPED_NOTE_AR`, and `CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR`.
   - Replaced all 4 `perParentQuantities(askedTextOf(mission))` call sites in `tools.ts` with `askedPerParent(ctx, askedTextOf(mission))` (`catalog_search` site 1, `treg_call` sites 2/3, and `over_budget` / `stage_reserved` site 4).
   - Passed `plannerDecidedNoPeople: true` in `makeLookup`.
   - Appended `PEOPLE_DROPPED_NOTE_AR` once (deduplicated) in `finalizeAcceptedPlan` when `droppedImpliedPeopleAsk(ctx, askedTextOf(mission))` holds and the finalized plan has no child stage (no conflict case: S1 builds companies card + `PEOPLE_DROPPED_NOTE_AR`).
   - **D-0341 / D-0343 Conflict Guard (`propose_plan`)**: When signals conflict (`planningDecidedNoPeople(ctx)` is true AND the model's proposal contains a people stage, gated by `!hasExplicitPeopleAsk(...)`, `state.planRejections?.last !== "data"`, and `bestCandidateIsCompaniesSearch(...)`), `tools.ts` neither strips the people stage silently nor prices it silently. Instead it calls `recordQuestionOnce` with `CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR` and `PLAIN_PEOPLE_FALLBACK_OPTIONS_AR`, yielding `needs_input` (`0` quote/hold before answer). If an interrupted run persisted `peopleRecoveryAsked: true` before `plan_public.question_options` / `needs_input` finished saving and the mission resumes with no customer answer (`!mission.answer_text`), `tools.ts` idempotently re-publishes the question options/event without incrementing `questionsAsked` and stops (`needs_input`), never falling through to pricing. Answering to retry with people runs the normal people path at main pricing; answering companies-only triggers `ctx.forceCompaniesOnly` -> companies-only card (`200`).
   - **A1 explicit people guard**: Explicit per-company people numbers (`hasExplicitPeopleAsk`) keep main behavior in S1, pre-price guard, and S3 (`bestEffort`); `isRecoveryRetry` (`«نحاول تاني»`) preserves `planningDecidedNoPeople(ctx) === false`.
   - **S2 failed call-shape dedup**: `RunState.failedShapes` records `(endpointId, sortedParams)` after client 4xx failures (`400..499` excluding `408` and `429`), blocking identical repeats in planning (`refused: "repeat_failed_shape"`) while allowing different parameters and allowing transient `408`/`429`/`5xx` retries.
   - **S3 (`bestEffort`) + A2 capability check + S6 logging**: Enabled `bestEffort: true` on `rejectOrRecover` and `recoverCompanyPeoplePlan`, gated strictly by `planningDecidedNoPeople(ctx) && !hasExplicitPeopleAsk(...) && brokeDown && state.planRejections?.last !== "data" && bestCandidateIsCompaniesSearch(...)`. Appends `BEST_EFFORT_NOTE_AR` once when triggered. `rejectOrRecover` logs counts/categories only (`state.planRejections?.lastCategories`), never raw issue text.
3. **`agent/prompts/system.md` (S1.6)**
   - Clarified that an employee-size range on companies is a filter condition, never a separate people step unless decision makers/managers are asked, and restored sentence 2 instructing `assumptions_ar` to state any condition the source cannot verify as «مش متأكدين منه».
4. **`evals/live-intelligence/cases.ts` (OP1, OP2a–d, OP3)**
   - Added offline eval regression fixtures `OP1` (live size-word request), `OP2a/b/c` (managers with size words + count, decision makers by title, managers without number/size), `OP2d` (size words AND managers with no number), and `OP3` (plain companies). Live/paid eval runs were not executed per Track B constraints.

## Verification Summary
- **PR r1 TDD Fail-First (`3ada58e1`)**: `tests/dt-20261129-oldpath-company-refusal.test.ts` — `7 failed | 5 passed (12)`.
- **FIX 1/1 Conflict Pins Fail-First (`f7ff82d7`)**: `tests/dt-20261129-oldpath-company-refusal.test.ts` — `4 failed | 12 passed (16)`.
- **P0 Interruption Pin Fail-First (`1fe7d679`)**: `tests/dt-20261129-oldpath-company-refusal.test.ts` — `1 failed | 17 passed (18)` (`P0 FIX (D-0343)` reproduced fall-through to `plan_ready` on second worker resume).
- **T5 / M4 (`last !== "data"`) & `M4b`**: Verified directly via real `DATA_REJECTION` (`exclude_terms`) + `hasOwnLimit: true`, and via pre-price guard pin `M4b`.
- **Suite Pass**: `tests/dt-20261129-oldpath-company-refusal.test.ts` (`19/19`) + all 22 named suites + `tests/intelligence-final-acceptance.test.ts`.

## Mutant Kill Table (20/20 Killed)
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
| `Conflict_strip` | Replace `recordQuestionOnce` conflict guard with silent strip | `FIX 1/1 Pin 1` | KILLED (RED) |
| `A1b` | Remove `!hasExplicitPeopleAsk` from pre-price conflict guard | `Gate 2 pins (A1b)` | KILLED (RED) |
| `A2b` | Remove `bestCandidateIsCompaniesSearch` from pre-price conflict guard | `Gate 2 pins (A2b)` | KILLED (RED) |
| `M4b` | Remove `state.planRejections?.last !== "data"` from pre-price conflict guard | `Gate 2 pins (M4b)` | KILLED (RED) |
| `P0_fallthrough` | Revert `if (asked || noCustomerAnswer)` back to `if (asked)` | `P0 FIX (D-0343)` | KILLED (RED) |
| `N3_conflict_terminal` | Remove `state.terminal = true` in conflict block | `Gate 2 r2 N3 pins` | KILLED (RED) |
| `N3_dropped_child_stage` | Remove child-stage condition on `PEOPLE_DROPPED_NOTE_AR` | `Gate 2 r2 N3 pins` | KILLED (RED) |

## Rollback
Revert the PR commits on this branch (no database migrations, feature flags, or external state changes required).
