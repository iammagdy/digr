# DT-20261209-source-candidates

- **Task:** `DT-20261209-source-candidates` — ensure every sourced non-search step sees its own tools in `candidatesFor` / `tregCandidatesFor`.
- **Rule:** Keep the rank cut, then swap its lowest-ranked non-own tools for the step's next own tools until the cut holds `min(own, max - 2)` own tools. The 2 best other tools stay (preferring search-kind tools when `alsoSearch` is true), and the result is returned in rank order.
- **Scope & Exclusions:** Applies only when `hasSource || alsoSearch` and `!isSearchKind(capability)` in `agent/src/llmPlanner/catalogView.ts`. No-source lists, search-kind sourced lists, and `web.crawl` (F4) are unchanged. No pricing, hold, or settlement logic is touched.
- **Tests:** `tests/dt-20261209-source-candidates.test.ts` (M1–M4, K1–K4) and updated `tests/dt-20261209-crawl-routing.test.ts` fail-first expectation (`>= 6` own crawl tools, no `crawl4ai.web.crawl`).
