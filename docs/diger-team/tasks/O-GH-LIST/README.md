# O-GH-LIST: a customer's GitHub list → LinkedIn (Fiber job)

Plan: PLAN r2 (5c0e05cf) and STEPS r2 (a1605458), G1 r2 GREEN. This change stacks on PR-1 (#934).

## What changed
- **Routing (O-NOPLAN-ROUTE r2):** a root people step whose capability is a customer-list lookup now stays with the LLM planner. The rule reads catalog structure only (`agent/src/llmPlanner/run.ts` `isListLookupCapability`). On the loaded catalog that set is exactly `people.github.to_linkedin`.
- **Catalog data:** `data/treg/endpoint_metadata_overlay.json` now gives the Fiber trigger its `async_config`: job only, paged, `charge_at_submit`. The loader (`src/lib/treg/catalog.ts`) throws in three cases:
  - the config is invalid;
  - the snapshot already has a config;
  - the poll endpoint is missing.
- **Paging (F1.1):** a finished job is read page by page on the same run id: a cursor chain, at most 11 pages, and a 60 s page window. A 4xx on a later page delivers the earlier pages as partial and writes one `treg_job_partial` line.
- **Job journal (F1.2):** used only for `charge_at_submit` sources, so crawl4ai keeps today's behaviour. There are two create-only files per phase under `job-journal/<phase>/`:
  - `<sig>.intent.json`, written before the submit;
  - `<sig>.job.json`, written once the job id is known.

  A later call with the same params reads the recorded job again for $0, with a zero ceiling and no repeat-sample refusal. If it cannot do that, it is refused before anything is sent (`job_in_flight` or `job_expired`). The job is never submitted twice.
- **Breaker and engine:** a resumable job timeout is not counted as a source failure. The engine reads a resumable call again, up to 20 times, and ends the stage on a final answer.

## Known gaps (accepted in G1 r2)
- **Crash after the submit, before the job file is written (N4/T1).** If the worker dies between the submit and the `<sig>.job.json` write, only the intent stays behind. Every later call with the same params is then refused `job_in_flight`. Nothing more is sent or billed, but the paid job is never read, so the stage delivers nothing for it. The same thing happens when the job-file write fails twice: it is retried once, and then the alert `treg_job_journal_failed {file:"job"}` is logged and the call is final.
- **Intent write failure (N3).** The call sends nothing, the hold is released, and the stage ends `failed`. The run is not stopped (alert `treg_job_journal_failed {file:"intent"}`).
- **Job id missing.** When the trigger answers ok without a run id, its charge is unknown, so the whole reservation stays booked (today's rule for an unknown charge).
- **No live measurement.** PLAN §7 (the measured live call) is NOT approved. Every test here runs on fakes.
