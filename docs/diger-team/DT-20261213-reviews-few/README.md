# DT-20261213-reviews-few: "few reviews" fix, stack of PR-1 (#842) and PR-2 (#843)

Specs (outside the repo): PLAN-v2, BUILD-CONDITIONS (B1/B2 win over PLAN-v2), COPY (signed card lines), HoCR Gate reports. Decision D-0585.

## The problem
A customer asked for reviews of a named place on a maps source. Three things went wrong:
1. The place-finding step was judged against the customer's *reviews* request, so a place card scored 0 and the reviews step never ran.
2. "Written only" had no real meaning: star-only ratings were delivered and charged.
3. On "take what exists", the first turn's conditions were lost and the count came from the legacy path.

## What changes for the customer
- Asking for **written reviews only**: star-only ratings are left out (`no_text`), are not delivered and are not charged. The card says so (`WRITTEN_ONLY_NOTE_AR`, signed).
- Asking for plain "latest N reviews": star-only ratings count as reviews, and the card says so (`RATINGS_INCLUDED_NOTE_AR`, signed).
- Asking for reviews **about** a subject: judged on the review body only, never on the place name.
- When fewer exist than asked, the question quotes the **observed** count. «Take what exists» delivers exactly that, with the same filter, and the price never exceeds it.
- The place lookup is never topic-judged; its relevance is the pick. No clear pick asks the customer for the link.

## PR-1 (#842, base main)
- `agent/src/items/ingest.ts`, `writtenBody.ts`: a stage with `text_required` leaves rows with no written body out as `no_text` before any topic check or planned-id skip. The invisible-character class is written with `\u` escapes (design guard).
- `plan.ts`: `text_required` (set by code only). `relevance.ts`: `criterion.items_of`.

## PR-2 (#843, stacked on PR-1)
- `agent/src/llmPlanner/itemConditions.ts` (new): the model only labels spans of the customer's words (`item_conditions`); code checks that the quotes are real, cover the words, and that nothing is left over. Anything unproven takes the old path.
- `planner.ts`: typed items path for lookup children (`items_mode`, `items_of`, `items_about`, `text_only`); lookup pick before the re-search; typed block replaces the topic judge for typed steps; observed count used for the finding.
- **B2, body proof:** the mapped text path must be unique in the RAW field map and a model check (`body_check`) must quote a real value as written by the review author. Owner replies never count.
- **B1, take-found:** the proved conditions, observed count and accepted ids travel in the question's snapshot and are restored with no model call.

## Rules for review
- **R8 follows B1 (D-0585 over the plan line):** a written-only step whose body is not proven is **unserved**, never counted by the legacy path. About-only with no restore leaves the typed path (legacy).
- **Bound-source match:** a snapshot is restored only when step key, platform AND the found-thing text (`itemsOf`, exact equality) all match. Two found things with the same platform and similar text never swap (tests: other thing, other platform, other step key; the matching one among several is restored).
- **Deviation 1, R5-open-zero (B2, conservative):** a written-only ask with only star-only rows and a next page cannot prove a written body, so the part is not charged and no question is asked. The customer still gets an honest "not completed" result.
- **Deviation 2, R5-fail-first:** after a first probe error the planner refuses the endpoint and never tries a second input set, so "first set fails, second answers" cannot be scripted. The test pins one probe, no stage, no question.

## Evidence
- Replay matrix `tests/dt-20261213-reviews-few-matrix.test.ts` (28 tests), plus replay, conditions, golden and ingest suites. 13 behaviour-changing matrix cases are red on the PR-1 planner, green on head. The goldens show the null path is unchanged.
- Mutants killed: clamp, eligible count, restore reuse, judge-loop stop, `itemsOf`, platform and step-key equality, proof forced true, uniqueness dropped, author check dropped.
- Gate on head 216ba931: root tsc 0, agent typecheck 0, 15 named files / 215 tests passed incl. `tests/design-guards.test.ts`.
- **Real model, B1 two turns, 5 runs in a row: 5/5.** Real planner model, the mission's own raw provider pages read in place (0 provider calls, 0 customer spend, nothing copied). Ask 50 written reviews of a page holding 33 written and 67 star-only: turn 1 is a question with found 33 and the written-only filter in the snapshot; turn 2 «take what exists» restores the filter, plans 33 rows with `text_required`, no legacy fallback. Model cost about 0.27 USD per two-turn run, 1.38 USD total.

## Not in scope
Reading more pages to count; a source given by link or id; the `no_text` zero-delivery clause in finalize.ts.
