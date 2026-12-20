# O-NOPLAN-PR1 — Honest Silent End & Partial-Source Closed Question

- **Task:** `O-FIBER-NOPLAN` PR-1 (non-money: silent end → honest end, partial-source closed question)
- **Branch:** `team/O-NOPLAN-PR1`
- **Spec:** `/srv/diger-team/architect/work/O-FIBER-NOPLAN/STEPS-PR1.md`

## Changes
- **P4 (Honest silent end):**
  - `agent/src/nudge.ts`: `NO_CALLS_NUDGE` for 0-call silent planning ends.
  - `agent/src/runMission.ts`: one additional run when a silent end had 0 planning calls, tool-refusal counter (`toolRefusalLines` + admin `adm_flag` counts), and `NO_PLAN_SILENT_AR` summary on `no_plan_silent`.
  - `src/lib/agentMission/refusal.ts`: `no_plan_silent` classification and `NO_PLAN_SILENT_AR`.
  - `src/components/admin/MissionInspector.tsx`: `no_plan_silent` admin label.
- **P3 (Partial-source closed question):**
  - `data/treg/endpoint_metadata_overlay.json`: `fiber-ai.people.github.to_linkedin.trigger` note (`"linkedin only. Email is not returned by this route."`) + `output_links`.
  - `src/lib/treg/catalog.ts`: copies validated `output_links` onto `CatalogEndpoint`.
  - `src/lib/agentMission/childSources.ts`: `nextCapabilitiesFor` helper.
  - `src/lib/modelPlanner/tools.ts`: exposes `nextSteps` and `nextStepsNote` in `toolDescribeEndpoint`.
  - `agent/src/partialOffer.ts`: `buildOfferPartialTool` (`offer_partial` closed question with Designer copy and display-only X/Y estimates).
- **Pins & Tests:**
  - `tests/dt-20261220-fiber-both-price.test.ts`: restored from `origin/main` with `STEPS-PR1:141` (`Email is not returned` assertion on loaded catalog input).
  - `tests/r6-email-reverse-price.test.ts`: updated pinned catalog hash (`3b211f9f7dc1957150bb66a8744287de39098436a62dd995b212ff5576aff325`) with comment; `main` hash `cef5cb675608c1b462104189e46e7516c65e2290826284e4c48f224143b774ad` restored if fiber row reverted.
  - `tests/o-fiber-noplan-pr1.test.ts` & `tests/refusals-parents-language-names.test.ts`.
- **Out-of-scope cleanup (fix push 1/1):** Restored `data/treg/treg_catalog_index.json` and `data/treg/treg_catalog_sellable.json` to `origin/main` byte-for-byte.
