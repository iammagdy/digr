# DT-20261209-crawl-routing

## Cause
A clear request for several pages of one website («اسحبلي محتوى ٣ صفحات من موقع https://books.toscrape.com في ملف») never reached a site-crawl tool. Live (QA, 2026-12-09) it ran a web search or a one-link fetch. A real-model trace of the whole planning on main (fake providers, no paid call) reproduced both: the understanding chose `web.crawl` in most runs, but the step carries the link as its source, and `tregCandidatesFor` (agent/src/llmPlanner/catalogView.ts) then adds the whole platform as «related» tools (web.crawl has no fallback group) and ranks everything together by reliability. All 8 site-crawl tools fell out of the 8 offered, so the tool choice could only pick web searches and fetches.

## Fix
1. F4 (the live cause), `catalogView.ts` `tregCandidatesFor`: a sourced step whose capability is a site-pages capability keeps its own tools first; every other capability is ranked exactly as before (proved on all 984 platform/capability pairs, with and without a source: only `web|web.crawl` changes).
2. F1, `catalogView.ts` `sitePagesCapabilitiesOf` / `sitePagesHint`: from the catalog's STRUCTURE only (a usable job-only tool with `async_config.size` and a required input whose catalog example is an http(s) link), one line appended to the understand prompt (planner.ts:827, plus its import): the capability that reads several pages of one site from a link, vs a one-link fetch and a web search. No word list, no provider or capability name in code; empty when the catalog has no such tool (prompt byte-identical to main).
3. F2, `describeForModel`: a job-only tool is shown as `runs_as_one_call` with a note and its page-count input; no `is_async`. Other tools unchanged.
4. F3 (data only): the noun of `crawl4ai.web.crawl` is «صفحة» (`item_noun_labels.json`, overlay).
5. Tests: `tests/dt-20261209-crawl-routing.test.ts` (17): M1 hint from structure + 3 fail-first catalog cuts, M2 prompt byte-identical when empty, M3 describe pins + counters, M5 candidates, M6 sourced crawl list + all-pairs parity, F3 noun, D-0530 3-page card 27.408334 / 95 / 83.

## Scope & Known Limits
- No pricing file touched. A web.crawl card is priced by the existing rule (D-0530) on the tool the plan samples.
- The tool choice is the model's: in the full-flow trace it put `anyapi.web.crawl` first (5/5) and `crawl4ai.web.crawl` second or third. The catalog gives no item fields for the job-only crawl's pages, so the model sees less about it.
- Wider finding, not changed here: for 490 of 984 capabilities, a step WITH a source is offered none of its own capability's tools (same ranking cause). Needs its own decision.
- Real-model evidence: understand replay 30/30 on bd1ca2f3 (P1–P3 → web.crawl with the asked count; one link, a list of links → web.extract; topic search → web.search); main baseline 14/15 web.crawl on understand; full-flow trace main 0/6 crawl tools, head 5/5.
