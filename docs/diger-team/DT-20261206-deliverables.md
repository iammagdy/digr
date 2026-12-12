# DT-20261206-deliverables

- **Decisions:** D-0485 #4–6, D-0496, D-0497 (Tier A route charge fix IS included in this PR, superseding the earlier `STEPS.md:11` note).
- **Marks as filters & saved-row fence:** `src/lib/agentMission/rawMarks.ts`, `src/lib/agentMission/filters.ts`, `agent/src/items/fence.ts`, `agent/src/items/itemStore.ts`, `agent/src/items/ingest.ts`, `src/lib/agentMission/gapLines.ts` (explicit `langCode` tracking, saved-row fence for excluded marks, historical swap eligibility preserved, non-mark twin-column deduplication, honest plan-card gap copy).
- **One-page methodology & evidence:** `agent/src/methodology.ts` (`methodsUsedAr` emits `web.read` only when extracted text items exist; `company.enrich` copy from Designer).
- **Tier A methodology route (`src/app/api/jobs/[id]/methodology/route.ts`):** Charges only after a stored, readable, signed PDF; ambiguous RPC outcomes return `503` with `purchaseUnconfirmed: true` and `METHODOLOGY_PURCHASE_UNCONFIRMED_AR` (Designer copy).
