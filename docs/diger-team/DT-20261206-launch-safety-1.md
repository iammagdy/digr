# DT-20261206-launch-safety-1

- **Decisions:** D-0485 (hide methodology PDF purchase), D-0488 (single persistence seam in `writeAnswer` for closed-methodology enforcement, HoCR Gate 1 r2 P0 A3).
- **Part A:** `METHODOLOGY_PURCHASE_OPEN = false` hides the methodology PDF purchase CTA/offer across UI, API (`POST /api/jobs/[id]/methodology` returns 403 while `GET` for prior buyers remains intact), platform guide, chat prompts/guard, and `writeAnswer` in `src/lib/agentMission/chatTurn.ts` (all `writeAnswer` and `messages` write sites audited).
- **Part B:** Removed `firecrawl.extract` from `src/lib/multiProvider/catalog.ts`, `scripts/capabilities/build-registry.ts`, and `data/capabilities/registry.json`.
- **Verification:** `npx tsc --noEmit`, `npm run agent:typecheck`, `vitest related`, and 2 mutants (`seam removed`, `open-card path skipped`) on HoCR's open-card replay test.
