# DT-20261213-dup-place — one business listed twice on a list of places

Decisions: D-0586, D-0587, D-0589 (Gate 1 closed, build conditions C1-C3). Plan: PLAN-v2 §2 (PR-A). Builder: Lead Architect (Tier A).

## The problem
A maps search can list ONE business twice: two listings, two listing ids, one call-centre number, one name inside the other
(for example «ماما نورة» and «مطعم ماما نورة»). Both rows reached the file and both were charged.

## PR-A (this PR): accepted once, at ingest
- `agent/src/items/placeIdentity.ts` (new)
  - **Selector:** a delivered top-level stage that the existing place classifier (`isPlaceListStage`) calls a list of places, read on the plan's own stored data, with a phone column. Every other stage is untouched.
  - **Identity:** the full international phone (`+` and every digit; a local or unreadable number is no identity) plus the words of the name.
  - **Duplicate:** the same phone, and the words of one name are all in the other.
  - **Guard (C1, fixed after Gate 2 r1):** reads only the compiled LLM step of THIS stage (`plan.compiled.llm.steps[key]`). Its evidence is the words of the step's topic, its own search phrases and the business it names (source, when it is not a link). The source binding is not required: a chain named only in the topic keeps its branches.
    - The pair is merged ONLY when the evidence is present and no word of the shared (smaller) name is in it.
    - Any shared word: the step names the business (or may), so both rows stay.

    No compiled step, or a step with no readable topic, phrase or named business: nothing is merged (doubt = keep). There is no word, chain or category list.
- `agent/src/items/ingest.ts`
  - The index starts from the stage's ACCEPTED rows, and a row joins it only when it is finally accepted. So a rejected listing never hides a later valid one.
  - A twin of an accepted place is not stored (no row, no unit, no charge) and is counted as a duplicate.
  - A waiting twin is not sent to review again.
- `agent/src/items/itemStore.ts` (C2)
  - A new durable `alias` op records the fresh listing ids of such twins.
  - A page that brought fresh twins counts as PROGRESS for the barren-page counter, on replay and live alike. A run of alias-only pages therefore never ends the read as «no new items».
  - The same id read again is a plain repeated id, so the page is a true barren page.
  - Every other stop (terminal page, closed cursor, page budget, two barren pages) is unchanged. An older worker ignores the op.

Not changed: price, finalizer, SQL, migrations, the planner and its prompts.

## Tests
`tests/dt-20261213-dup-place-ingest.test.ts`:
- **T1-T8d:** acceptance cases. T6 covers same suffix, two countries. T7 covers same address, two names. T8 is the named-chain guard.
- **No-evidence:** with no compiled step for the stage, or a step with no readable evidence (null topic and source, empty or blank phrases, a link source), both rows are kept.
- **Topic-only (Gate 2 r1 P0):** a chain named only in the topic, with `source: null`, keeps both branches at acceptance and at delivery (2 rows, 2 units, the 2-unit charge). Source-only is covered too. The live «10 restaurants» pair still merges to 1.
- **C1 (a)(b)(c):** checked at acceptance and at delivery (engine, then `runExecution` with the money fake). Each case checks the workbook rows, the done sheet, the units and the charge, each on its own.
- **T9/T10:** top-up and short source.
- **C2 (a), also with a store reopen; (b) repeated ids; (c) closed cursor:** use the real ItemStore and the real engine with a memory gateway.
- **T11:** byte-for-byte goldens, recorded on the merge-base, for an event list, posts, companies and a reviews child.
- **T12:** classifier cases.

PR-B (later, stacked on the approved PR-A): delivery-time safety net and units/charge (C3).
