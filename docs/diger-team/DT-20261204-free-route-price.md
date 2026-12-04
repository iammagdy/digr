# DT-20261204-free-route-price

**Money PR — merge only by Megz (D-0444).**

## Summary
- **Part A (Tier A, Lead Architect):** Cheaper-side default per split stage (D-0456), proven-free side with per-stage `paid_consent` (`pending` / `given`, D-0445), approval checks (`pendingPaidStages`, `storedFreeScopeHolds`), typed `over_cap` preview (`previewPaidSourcesForCustomer`), and shared `LIMIT_PARAM_NAMES`.
- **Part C (Developer):** Server-side `/services` page price (`servicePagePrice.ts`, `liveServicesCatalog.ts`, `servicesCatalogView.ts`), `PlanEditor` paid-sources switch, and C3 done-card short-delivery prompt.
- **Part A-fix (Lead Architect):** `paid_consent_pending` refusal with `PAID_SOURCES_REQUIRED_AR`, MP3 confirmation at 143/165/165, and client-safe `paidSourcesCopy.ts` (golden A1).
- **Part B + C3 (Senior Developer):**
  - `catalogView.ts` `candidatesFor`: puts usable, available documented-free exact-capability endpoints first (added when missing, keeping `max` by dropping the last paid one).
  - `planner.ts` `chooseTools`: moves documented-free options first for `!funded && !step.parent` and performs one restricted re-choice when a documented-free candidate was omitted.
  - `planner.ts` `assemblePlan`: appends `FREE_ROUTE_EMPTY_AR` to `notes_ar` when `pendingPaidStages(plan)` is non-empty.
  - C3 (`paidSourcesCopy.ts`, `AgentMissionCard.tsx`): final verbatim copy and remaining-count (`requested - delivered`) Arabic-Indic prefill with paid sources requested.

## References
- `/srv/diger-team/shared/handoff/DT-free-route-price/STEPS.md`
- `/srv/diger-team/shared/handoff/DT-free-route-price/COPY.md`
