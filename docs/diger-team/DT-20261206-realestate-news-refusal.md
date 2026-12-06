# DT-20261206-realestate-news-refusal (non-money)

Base: main `889131d1`. A live request for 20 news items about the real-estate sector was refused «مصادرنا لا تخدم هذا الطلب» with 0 charge while 32 sources were available.

## Cause
The planner filed the news step on the catalog's `companies` platform (company news is filed there). The hand-over to the company path read the platform key alone, so the news step was handed over, read as a company list, and every news stage was refused by the plan check. The honest end then fell through to the «our sources do not serve this» class.

## Fix (LLM-first: the registry's own capability→operation rules, no word list, no provider or service name)
- `registry.ts`: `companies.news` joins the news-search rule (`web.search`). New `B2B_OPERATIONS` (the four operations only the company and people path plans) and `isOtherOperationCapability` (an operation the registry knows and that is not one of those). A capability with no operation is not «other»: finders, lookups and company details are handed over as before.
- `llmPlanner/run.ts`: `isB2BStep` decides the hand-over by what the step does; `handsOverToB2B` uses it.
- `runMission.ts` (legacy need): a companies-platform step the registry maps to another operation is not a company step; `hasWebStep` also reads the registry's `web.*` operation; the no-card verdict is told when discovery validated sources for every stage, through the new pure helper `sourcesAvailableOf` (in `refusal.ts`, unit-tested).
- `cardAudit.ts`: a «company card» is a deliver stage on a B2B platform whose capability is not another operation (no audit-model call for a news card).
- `refusal.ts`: `NoCardEndInput.sourcesAvailable`; repeated formal plan refusals with validated sources now end as class `internal` (honest, admin-flagged), never `UNSUPPORTED_AR`.
- `data/capabilities/registry.json`: regenerated with `npx tsx scripts/capabilities/build-registry.ts` (capabilities 488→491, `web.search` 63→66; three `companies.news*` rows). Not hand-edited.

## Tests
`tests/news-on-company-platform.test.ts` and `tests/news-on-company-platform-run.test.ts` (new). Must-pass: the real-estate news request plans one news stage of 20 items and is not handed over (planner level and a whole planning run that reaches `plan_ready` with no SDK run and 0 money calls); the tourism case (news on a web platform) still plans; the legacy need reads company news as a web need served only by sources that take a query; no audit-model call for a news card; repeated formal refusals with sources end `internal`. Counters: a company list, companies + people, people finders and capabilities with no operation are still handed over; companies + news in one request stays the company path; data refusals and other refusal classes keep their class.

## Notes
- The `hasWebStep` edit reads the registry's web operation, so a news or organic search filed on a google or bing platform now gives a web need in the legacy path (it was `unknown`); pinned by a test (Code Reviewer N1).
- `companies.news.feed` has no operation, so a step filed there is still handed over and still ends, now as class `internal` (honest) instead of «not served» (N2).
- QA live must check which news endpoint the planner picks: the planner path offers all three `companies.news` endpoints, and only the one that takes a query is eligible for discovery; the guard on the planner path is the model's read of required inputs and `judge_sample` (N3).
- Not checked here: real-model behaviour, a live run, delivery of the news card.
