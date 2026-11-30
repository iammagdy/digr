# Task Record: DT-20261128-treg-company-tools (Plan v1.2) — PR-1

## 1. Overview and Decisions
- **Task ID:** `DT-20261128-treg-company-tools`
- **Decisions:** D-0263, D-0264, D-0265, D-0267
- **Plan Version:** v1.2 (Section "PR-1 — G1a + G1b, shared dormant catalog admission")
- **Base Commit:** `370f2d5ec66a67dde131d930ff01534b24014b64`
- **Implementer (PR-1):** Developer (FAWAALY-2)

## 2. Pinned Bytes and Checksums
- `data/treg/treg_catalog_sellable.json`:
  - SHA-256: `5d8a125d5a563d892cfabceef2a21a0429191bba8017e2707d1bf626035315cc`
  - Count: 3,276 endpoints (excluded: own_account 652, write 29, paused 12)
- `data/treg/treg_write_actions.json`:
  - SHA-256: `0570489d74ee86b4abc14e7e66764546cbb0eae924c63d2518823ed179754909`
  - Count: 276 write actions
- `data/treg/data_policy.json`:
  - Counts: `{ public: 2993, b2b_contact: 231, sensitive: 50, blocked: 278 }`
  - Total classified: 3,552
- `data/treg/treg_catalog_index.json`:
  - Pinned index matching source snapshot

## 3. Denominator Distinction: Bundled Snapshot vs Effective Runtime
- **Bundled Snapshot:**
  - Pinned baseline catalog input (`treg_catalog_sellable.json`), exactly 3,276 endpoints.
  - Used for static checksum assertions, weekly rebuild comparisons, and baseline pricing sync tests.
- **Effective Runtime:**
  - Evaluated in-memory catalog composed of the verified bundled snapshot plus valid entries from `sellable_additions.json`.
  - In PR-1 and PR-2, `sellable_additions.json` ships dormant and empty (`{"version":1,"entries":[]}`), so effective runtime count equals bundled snapshot count (3,276).
  - A custom `dir` fixture cannot mint transport authority and loads only its local base without merging runtime additions.

## 4. PR Sequence and Dormant State
- **PR-1 (Developer / FAWAALY-2):** G1a + G1b shared dormant catalog admission (exactly 6 files):
  1. `data/treg/sellable_additions.json` (NEW, `{"version":1,"entries":[]}`)
  2. `src/lib/treg/blockList.ts` (validateCatalogAdditions pure validator, cycle-free policy check)
  3. `src/lib/treg/dataPolicy.ts` (consults validated additions, classifies explicit public)
  4. `src/lib/treg/catalog.ts` (in-memory merge for verified bundled snapshot, contract normalization)
  5. `tests/treg-catalog-additions.test.ts` (NEW unit test suite covering validation, boundaries, and empty manifest)
  6. `docs/diger-team/tasks/DT-20261128-treg-company-tools/plan.md` (NEW task record)
- **PR-2 (Lead Architect / ARCHITECT):** G2 + G3 funded worker and engine routing (12 files, manifest remains empty).
- **PR-3 (Lead Architect, D-0283/D-0284):** activation of the 4 approved entries (10 files, §7).

### PR-3 live test (R2b, D-0283) — after merge, sequential, no live code and no global caps
- Per-run proven bound **W = TREG planning 0.20 + web planning 0.20 + funded delivery cap (ceil(rows/10) × 0.009) + any allowed continuation**, in USD.
- **S** = all TREG and web spend of the test account since the window opened. CTO reconciles S before every run, read-only, from three sources: `mission_calls` cost IDs, the private phase journals and receipts, and `provider_costs`. Unresolved holds count at their reserved amount. If anything cannot be proven, the test stops.
- A run starts only if **S < 0.40 and S + W ≤ 0.50**. Before a funded quote is approved, CTO rechecks that **S + the remaining delivery cap ≤ 0.50**.
- Each run must be terminal with no open claim before the next run starts. L0 and L2 are CTO zero-ceiling helper calls (max-cost 0). QA cancels any quote that is not the funded company route.
- Measure per run: the count shown before approval, the route, provider requests with wire limit/offset, USD per call, returned vs delivered rows, the row-match yield per filter, delivered rows matching every filter (must be 100%), points vs ceil(delivered × unit), charge records (0 for zero delivery), the hold release, the terminal phase, `checkCustomerText` on every customer line, and any freezes.
- Any failed criterion: stop, then CTO orders the one-file rollback (empty manifest).

## 5. Rollback Plan
- Reverting additions: Emptying `data/treg/sellable_additions.json` returns effective runtime to base 3,276 endpoints immediately with zero code changes.
- PR rollback: Revert PRs in reverse dependency order (PR-3 -> PR-2 -> PR-1).
- Invariants: No changes to ledger, points, pricing, SQL migrations, database tables, or production feature flags.

## 6. PR-2 funded execution and planning

- Plan v1.2 G2.1–G2.7 and G3.1–G3.6, including D-0267 G2.5a. The approved PR-1 head is `275b84098f636b13e95115d03aedc3acb2012488`. PR-1 merged at `87652099`. The branch incorporates main through `3c543ed1`.
- A tagged paid request needs a funded preflight and a strict persisted reservation before dispatch. The transport permit is single-use. Unprovable journal exposure leaves zero paid capacity for funded, legacy, and web routes in that phase. A proven-empty journal preserves ordinary routing.
- Company search estimates use validated free helpers. Funded delivery uses the trusted adapter contract and canonical domain identity. Fixtures cover delivered-only settlement and full release when nothing is delivered.
- The manifest remains empty. The company phone endpoint is disabled. Activation requires a separate CTO GO.

## 7. PR-3 activation (plan v3 + CTO addendum v2, D-0281–D-0284)

| # | File | Change |
|---|---|---|
| 1 | `tests/treg-company-admission.test.ts` | Blocks A–L and the candidate-order pins (a–d) on the active manifest. |
| 2 | `data/treg/sellable_additions.json` | The four company rows. Search binds six filters as `text` (the live column type), and each filter has a `filterFields` proof field. Phone stays out (D-0263). |
| 3 | `agent/src/llmPlanner/planner.ts` | `text` is checked like `string`. A filter with no proof field is refused (`funded_filters_invalid`) before any paid send. |
| 4 | `agent/src/gateway.ts` | `filterFields` on the result descriptor. A fail-closed row match in `projectFundedResult`: a row is delivered only if it matches an approved value on every bound filter (trim, collapse whitespace, case-fold; the identity field by canonical domain). Provider spend is still committed. |
| 5 | `tests/treg-catalog-additions-planning.test.ts` | The legacy funded fixture gains its proof mapping and the returned field. All original assertions are kept. |
| 6 | `agent/src/llmPlanner/catalogView.ts` | D-0284: when `includeFunded` is set, manifest delivery rows come first in `tregCandidatesFor`. Without this, the new rows (no observed history) never reached the top 8 of the 40 bundled company-search tools, and activation was inert. Ordinary candidate lists are unchanged. |
| 7 | this record | §4 live procedure (R2b) and this section. |
| 8 | `tests/treg-catalog-additions.test.ts` | D-0286: the checked-in state now pins the four active rows (4 entries, 1 provider, loaded catalog 3276 + 4). The snapshot and write-action SHA-256 and the base counts are unchanged. |
| 9 | `tests/treg-catalog-data.test.ts` | D-0286: loaded catalog count 3276 + 4. |
| 10 | `tests/dt-0119-09-route-cap.test.ts` | D-0286: the whole-catalog ordinary route-cap property skips the reviewed funded rows, because they never take the ordinary route. A guard asserts that the skipped ids are exactly the four manifest ids. |

- Known fail-closed limits (CTO R1/R4): country aliases, city substrings, and range labels that differ from the canonical bands are excluded, never guessed. A page whose rows all fail the match ends paging. Live L1/L3 report the yield.
- Rollback: `{"version":1,"entries":[]}` in the manifest. Without a funded contract, the planner, gateway and candidate changes are unreachable.

## 8. PR-4: the real planner selects the funded route (plan v2 + D-0294/D-0295)

PR-3 was reverted after live L1 (D-0291): the production planner handed the request to the old path before any funded send. PR-4 re-applies the reviewed PR-3 content and adds:

- **A, paging owned by the manifest (data):** the search row lists `offset` first and neither paging input is required. The planner already sets its own page schedule.
- **B, frozen verified filter values (data):** `filterContract` holds the industries (441), size bands (8), revenue bands (6) and countries (250) from the CTO's $0 values answer (`tests/fixtures/company-tools/values-l0.json`, sha256 `11291630…e982`), with the column facts from `columns-l0.json` (sha256 `cabda747…8191`). It is pinned byte-equal by the admission test. The model sees the values in the tool-choice prompt. The wire and the saved scope carry the verified spelling, and a non-canonical value fails closed before any send. There is no runtime values call. Vocabulary drift is listed for the next PR.
- **C, served rows:** the manifest `serves` names the understood capabilities each delivery row answers, checked against the catalog index. The funded tool choice is offered only those rows, and the first valid delivery option is taken. The D-0284 funded-first sort is removed (superseded).
- **D, reasons:** every hand-over with active rows logs `llm_planner_funded_skip … reason=` and writes one internal event (`adm_flag:0`, never shown to the customer). The reasons are `no_probe`, `not_single_delivered_step`, `people_asked`, `no_serving_row`, `no_valid_option` and `model_cannot`.
- **Parity:** with the empty manifest, prompts and candidates are byte-identical to main. With the active manifest, the understanding prompt differs only by the companies index counts of the funded delivery rows.
- **Merge proof:** `scripts/capabilities/replay-funded-planning.ts` runs the production planning entry point with the production model, prompts and adapter against a fake provider (0 provider calls). An independent oracle checks the raw option, the sample request and the saved scope; each model send is admitted against $0.30 per run and $3.00 total before dispatch. R1–R5 must pass 5/5 and R10–R11 2/2.
- **D-0298:** `people_asked` is reported before the shape check, because a people request can also carry a people child step (found by the first real-model R10). The replay oracle expects `people_asked` for R10–R11, and an earlier campaign's spend counts against the same $3.00 approval (`REPLAY_PRIOR_USD`). All of R1–R11 are re-run on the final head.
- **Paid-path registry (D-0296):** the replay harness is listed under `scripts.live` (excluded from the campaign).
- **Next PR:** the managers question on the old path (`companyPeopleRecovery.ts:741`), and drift coverage for the frozen vocabulary and the funded rows.
- **D-0299:** one general rule (`filters_rule`, beside `filters_contract`, funded search row only): only the values the customer named, every matching value when several or a broad group are named, never neighbouring or related values; widening is offered, not applied.
- **D-0300:** the replay oracle accepts the customer's own term for R1–R5 industries («شركة برمجيات»): `Software Development` required, `IT System Custom Software Development` allowed, nothing else. This is test oracle data only; every other key stays exact.

### 8.1 Fallback shipped (D-0300 rule 5)

The final real-model campaign (head `f9b7e57e`) failed R4: R1–R3 passed, R4 widened industries to the triple with `IT Services and IT Consulting`. Model spend over four campaigns was $1.0043 of $3.00.
So this PR ships **with the manifest empty** (`{"version":1,"entries":[]}`, byte-equal to main). The funded route is unreachable, and prompts, candidates and the registry are byte-identical to main.
- The reviewed company rows move to `tests/fixtures/company-tools/manifest-pr4.json` (test data). The admission test and the replay harness activate them in-process only.
- Tests that pinned the active checked-in state are back to main's version (registry, catalog counts, drift baseline, route-cap property, discovery snapshot, stage4).

**Failures for the next PR (activation):**
1. Industry widening by the model, about 1 in 4 to 1 in 6 R1-type runs, even with the D-0299 rule: it adds `IT Services and IT Consulting` and/or `IT System Custom Software Development` for «شركة برمجيات». Campaign evidence: campaign 2 R1 (triple), campaign 3 R1 (pair), campaign 4 R4 (triple).
2. Not yet covered by a real-model campaign: R5–R11 on the final code. R6–R9 and R10 passed on earlier heads; R11 has never run.
3. Carried over: the managers question on the old path, and drift coverage for the frozen vocabulary and the funded rows.

### 8.2 Fix 1 (Gate 2 r1 P0, PR #733)

The replay CLI refuses before it captures the transport or writes anything: a non-zero exit (3) when `CI` is truthy, `NODE_ENV=production`, or `VERCEL`, `VERCEL_ENV` or `DYNO` is set. A live campaign needs both `REPLAY_LIVE=1` and `REPLAY_ANTHROPIC_API_KEY`; `ANTHROPIC_API_KEY` is never read.
- Pinned: CI, production, VERCEL, DYNO, no opt-in, and opt-in with only the deployed key each give a non-zero exit, no transport, 0 model attempts and no output. The local opt-in with the replay key is admitted, and the deployed key is never sent.
- The offline entry points are unchanged. Next PR: a non-zero exit when a required run fails.

## 9. PR-5: activation (D-0304, D-0305, D-0306, D-0307, D-0308)

Plan v2 (sha256 `ac2bf351…6893`) plus the D-0308 addenda, which win where they differ. Customer copy: DESIGNER copy v2 (approved), in `refusal.ts` `PR5_COPY` by copy id; ids the set does not cover yet are marked `PLACEHOLDER`.
- **A, activation:** the manifest is the reviewed fixture byte for byte; the registry is regenerated; the six activation pins are back.
- **R1 (D2), one value per filter:** the funded tool choice alone carries `filter_ties` (`key`, `value`, `said`, `label_ar`; the ordinary schema and system are unchanged). The first paid send carries exactly one value per enumerated filter: a value whose quote code locates in the customer's own text and that overlaps no other SENT filter's quoted words (no identical-quote exception). A quote anchored in the planner's own understanding of the step (title, topic, country, search terms) is preferred. Every other value is held: the card names the one sent (the customer's words) and the held ones (`label_ar` through the customer-text check, else the generic copy). The offer is persisted with a digest of the exact held set; only the exact option text releases exactly those values.
- **R2 (B6), the closed question:** a companies request whose old path ends with no card gets a persisted closed question instead of «تعذّر»: one option per usable saved company call (max 2, look-alike buttons with ordinal suffixes), each with a detail line in the question body listing EVERY requested condition with this call's own status («اتطبق» only when its wire params carry the condition's catalog name, else «مش متأكدين منه»); the generic people offer when the parser implied people; «عدّل الطلب». The requested conditions are the filters the funded tool choice mapped (kept on hand-over). Option texts are rendered by the real customer view and normalized as the answer endpoint does before they are stored; only an equal normalized answer selects a call, and the card is built from that call with its conditions in the recipe (`recovery_conditions`) and its note mandatory. No usable call: the honest sentence of the end with the closed alternatives.
- **R3 (B2), people:** proven company-only intent (no people ask, no people step, no explicit per-company people number in the customer's words) refuses the TREG people tools and the direct people search before reserve; an implied people ask is the generic card offer, never a step; recovery reads the people from the understanding only. Standalone people and asked child people steps are unchanged.
- **R4 (B3), repeats:** the TREG client types a validation failure (a real 422, or a real 400 with a per-field report); the planning gateway refuses only an identical repeat of a typed one, before reserve. A 400 from an HTTP 200 error string, an untyped 400, 402, 404, 429 and 5xx are never remembered.
- **C, hand-over:** pre-send fit failures (`filter_unverified`, `filter_invalid`, `count_unavailable`, `filter_untied`) and a sample that failed at the provider or served nothing (`sample_unavailable`, `no_step_served`) hand over; our own refusals (unprovable exposure, no capacity) stay refusals. A free helper of a new schedule is a new request in the phase journal (the customer's widening pick).
- **E:** the replay runs every run and exits 4 when a required run failed or never ran; R12–R14 are required. The drift sync checks the reviewed rows against public metadata and a saved values answer against the frozen vocabulary.
- **Not touched:** `shapeTurn.ts`, `conversationModel.ts`, the understanding schema, settlement, pricing, holds, the ledger, SQL.
- **Known limit (reported to CTO):** the card has no one-tap control for the held values; they are named on the card and offered as the exact option of the short-result question.

### 9.1 Fix 1 (Gate 2 r1, D-0313)
- **P0-1 (D-0314 option A):** the asked conditions come from a structured call of their own over the serving row's reviewed filters, made BEFORE the tool choice and never seeing its answer, plus the understanding's own country and industry/topic. Fail closed with 0 paid sends: an unreadable answer, a condition whose words are not located in the customer's text, or any condition not bound to the paid send (its filter carries an asked value; a widening pick counts as asked) hands over with every condition and its values kept. The understanding schema is unchanged; the call's cost is ours (no customer charge, no hold change).
- **P0-2:** an industry value is admitted only when its quote sits inside the planner's own industry/topic words for the step (title, topic, search terms); no anchor → hand-over with the industry kept.
- **P0-3:** the closed question's status compares the asked value with that call's own comparator (same letters and digits, or the same numbers in order); absent, ambiguous (two inputs, an exclusion, several values with a wrong one) or mismatched → «مش متأكدين منه»; the selected recipe carries the same status.
- **Also:** the closed question only after a company transport really ran (a refusal before any send keeps the honest end); a hand-over never reaches the fallback while the phase exposure is unprovable; the real direct-web tool pin (fake key and transport, over_budget, 0 sends).

### 9.2 The P0 push (Gate 2 r2, D-0317)
- **P0-A:** for a number-range filter (every reviewed value a plain number range, today company_size), the conditions answer also gives min/max. Code proves, without words, that the chosen values mean the customer's numbers: every given min/max is a number of the condition's own quote (shared digit normalizer), at least one is given when the quote has digits, every chosen value lies inside [min−1, max+1], and the tool choice carries exactly those values. Any failure → hand-over (`condition_range_unproven`), the condition kept, 0 paid sends. A digit-free quote keeps the model mapping.
- **P0-B:** the closed question's status reads the operator: only a reviewed positive comparator (include/equals, or a bare value) with the asked value shows «اتطبق»; exclusion-only, an unknown operator or mixed operators show «مش متأكدين منه» in the option and the saved recipe. Pinned through option → card → approval → execution → settlement.

### 10. PR-6 — activation retry (D-0320; plan v2 fde3b5c4 + addendum A1, D-0321/D-0323/D-0324/D-0325)
- **Both bounds (items 1–3):** the range proof counts the DISTINCT numbers in the condition's located quote (shared digit normalizer): none → the model mapping stands; one → it bounds one side; two → BOTH min and max, exactly those two, low below high; three or more → unproven. No partial proof passes, even when the chosen value fits.
- **Every number accounted for (D-0323 + ADDENDUM A1, D-0325):** coverage counts OCCURRENCES, not values. Every number occurrence in the customer's words (the same list the quotes are located in, multi-turn answers included) is consumed by exactly one role: the understanding's count (`steps[0].count.total`) consumes ONE occurrence of its number; a PROVEN range condition one occurrence of each of its bounds; a bound non-range filter as many occurrences as the number appears in the values actually SENT for it. Any occurrence left → `number_unexplained` hand-over before ANY provider send, every range condition kept UNVERIFIED (the size added that way when none was asked). A count written twice, a year or any stray number fails closed (R-f). On a hand-over before the tool's values are known (no usable option, unreadable conditions) the same count adds the size as unverified instead of dropping it.
- **Unverified (item 4):** a key with a failed range proof or unlocated words is stored as `{values: [], unverified: true}`; the reader drops any stored value of an unverified condition and the status is never «اتطبق» for it (option, saved choice, resume card, approval, settlement).
- **Carried:** a failed or empty paid sample hands over with exactly that one funded send (the old path cannot reach a funded row: four independent layers), nothing charged; a storage failure while reading the calls at the hand-over is the honest end; the no-option hand-over keeps the conditions already read.
- **Residuals (ruled):** R-a one-number direction is the model's (measured; a wrong-direction delivery = run FAIL + P0); R-e no written count + the bound copied into the count + a clipped quote (two errors at once; the card shows the count).

#### 10.1 Fix 1 — structural removal (Gate 2 r1, D-0327)
- **Removed:** the number-range proof (min/max in the conditions answer and its prompt note, the quote proof, proven bounds, occurrence coverage). Two more ways around it were found at Gate 2 (split records; an early unrelated hand-over persisting the clipped size).
- **Rule 1:** a paid company search never carries a number-range filter (a filter whose reviewed catalog values are all plain number ranges, read from the catalog metadata). A condition on such a filter, digit-free words included («شركات صغيرة»), or the tool choice adding one, hands over to the old path with 0 provider requests.
- **Rule 2:** any number in the customer's words other than ONE occurrence of the structured count stops the funded route (0 provider requests). A stop, not a proof: no bounds, no merging.
- **Rule 3:** every hand-over of the funded route (whatever its branch) keeps a number-range condition as `{values: [], unverified: true}`, and adds the size that way when the customer wrote a number beyond the count; the fallback option, saved recipe, resume card, approval and settlement show «مش متأكدين منه» for it and never apply it.
- **Kept:** the conditions step with locate + bind for the non-numeric conditions (country, industry, city, domains), the operator-reading status (D-0317 P0-B), the failed/empty-sample, guarded-read and no-option hand-overs, and the unverified guards in the reader and the status.
- **Consequence (ruled):** a size request is never served by the paid route in this PR; word sizes may come back later as a separate design.

### 11. PR-7 — default-deny (D-0329/D-0330; plan v2 6e2b0e00, D-0332; GO D-0335)
- **Marker (data):** the reviewed manifest marks `"kind": "categorical"` on exactly `industries` and `headquarters_countries` of the search delivery row. Every other filter (size, revenue, city, domains) is unmarked and DENIED. No name list in code: a filter is sendable in a funded search ONLY when the catalog marks it categorical; unmarked, any other kind or an unknown key = deny.
- **One function, five points:** `sendableFilter` (gateway.ts) is applied to (1) the asked conditions (`filter_denied`), (2) the tool choice's filters (`choice_denied`), (3) the final wire after a widening pick (`wire_denied`), (4) the hand-over sanitizer every hand-over passes (a denied condition is stored `{values: [], unverified: true}` → «مش متأكدين منه»), and (5) the funded DISPATCH in `tregCall`: on the manifest loaded NOW, every object-valued param of every funded send (planning sample, helpers, execution of a saved schedule) must be the delivery row's filter key, a plain object, and carry only sendable keys; otherwise the call is refused before any recording, reservation or transport (log line `treg_funded_refused reason=filter_not_sendable`, value-free). A manifest edit that unmarks a filter or drops/renames the filter key stops a queued or resumed job at its next send: delivered rows are settled, the rest of the hold is released.
- **Removed:** the number-range classifier (`rangeValuesOf`, `rangeKeysOf`, `reviewedRangeFilters`, skip `range_condition`). **Kept:** Rule 2 (any number beyond one count occurrence → old path), P0-B operator status, 6a–6c, P4a–c.
- **Consequence (ruled):** the funded route serves country + industry only; size, revenue, city and domain-filter requests are served by the old path.
- **Fix 1 (Gate 2 r1, D-0340):** point 5 checks the shape of a filter param (the delivery row's filter key, or any input the called endpoint declares as an object) before any scalar is skipped: a string, number, boolean, null or array there is refused even when the trusted schedule carries the same value. Paging inputs and the enrich domain stay untouched.

### 12. Rebase on #738 (D-0357)
- **How:** origin/main 382351f9 (#736 + #738) MERGED into this branch (merge commit, no history rewrite, no force push). The merge-base was cc23fa12; the branch still differs from main in the same 27 files.
- **Conflicts (4 hunks, both sides kept, no new logic):** #735's company-only intent and #738's "planner decided no people" both filter the per-parent people asks.
  - agent/src/tools.ts lookup: both flags passed (`companyOnlyIntent`, `plannerDecidedNoPeople`).
  - agent/src/tools.ts `textAsksPeople` and the over-budget `wantsPeople`: `ctx.companyOnlyIntent !== true && askedPerParent(ctx, …)`, i.e. #735's guard on #738's reader.
  - src/lib/agentMission/plan.ts: `impliedPeopleOffer` is still read on the unfiltered asks (#735 exactly); `perParentAsks` applies #735's filter, then #738's filter.
- **Clashes found by the push gate (5 #738 pins) and the rules that settle them (PLAN-735-merge db6133e3, Gate 1 GREEN, GO D-0365):**
  - **R1 (H2):** no product change. #735's catalog-marker filter gate stays. H2's fixture no longer carries a size the request never states (route-card-truth-e2e.test.ts `FILTERS` and the fake conditions answer).
  - **R2 (M2b, Pin 1, N3):** runMission.ts `companyOnlyIntent` never applies on the customer's own retry answer (`!isRecoveryRetry`). Pin R2-c: pass 1 refuses the people source (0 sends, 0 reserve rows); pass 2 sends it.
  - **R3 (A2b + the Gate 1 P0):** one catalog test, operation `companies.discover` (the same as tools.ts `bestCandidateIsCompaniesSearch`), at three points:
    - (a) the closed-question gate (`searchedCompanies`);
    - (b) EACH option (`buildRecoveryChoice`);
    - (c) the selected or default call before a priced card (`buildCompaniesOnlyPlan`).
    - A jobs, enrichment or count call is never offered, priced or held as companies.
    - (a) and (b) run only after the planner ran. (c) is NOT behind `plannerRan`: on any path it only removes a non-search call as a card's base.
    - Pins: R3-P0 mixed, R3-P0 resume (reviewer shape), R3-c enrichment, R3-c count-only ×3, R3-c counter.
  - **Mutants, each a real red run:**
    - R2 removed → 4 red;
    - R3(a) removed → 5 red;
    - R3(a) "any operation" → 1 red;
    - R3(b) removed → 2 red;
    - R3(c) removed → 1 red (the 865-point jobs card);
    - R1 fixture reverted → 1 red.
- **Auto-merged unchanged:** #738's route check before the funded route (planner.ts), card audit + capability_selection reseal (runMission.ts), and #735's money logic. Every line #738 added is still present, except the three composed conflict lines.

### 13. PR #735 Fix Push 1/1 (`ORDER 735-FIX`, `D-0367`)

- **الخلل المكتشف (`MP1` 0/5 توصيل رغم سلامة التخطيط والمال):** `agent/src/llmPlanner/planner.ts:3466` كان يمرر `textCols.length > 0 ? textCols : ["text"]` إلى `researchRelevanceOf(...)`. مراحل الشركات الممولة لا تملك عمود نص (`co_name`/`org_domain` فقط ← `textCols = []`)، فكانت تحمل بوابة `relevance.text_columns: ["text"]` الوهمية؛ وعند التنفيذ تستبعد `ingest` كل الصفوف بالسبب `chk_ex_no_text` («استبعاد: بلا نص») وتنتهي المهمة `unserved` بصفر توصيل وصفر خصم.
- **الإصلاح (`agent/src/llmPlanner/planner.ts:3466`):** تمرير `textCols` مباشرة (`researchRelevanceOf(askTopic, textCols, criterionObj)`) دون أي افتراض `["text"]`. عند غياب الأعمدة النصية ترجع `researchRelevanceOf` القيمة `null` (`textColumns.length === 0`) فتُبنى المرحلة بلا بوابة نص وتبقى الفلاتر المهيكلة كما هي؛ وعند وجود أعمدة نصية (مثل المنشورات) يبقى كائن `relevance` مطابقًا بايتًا لبايت.
- **التثبيت والطفر والـ `D-0274` (`tests/treg-company-admission.test.ts`, `D-0367`):**
  1. إعادة التشغيل الصامتة `$0` لإجابات `MP1-1` المسجلة (`MP1_SCRIPTED` من `735-mp1`): تمر `approve` و`runExecution` وتسلم `25 > 0` صفًا، `chk_ex_no_text = 0`، وتتم التسوية (`charged = delivered × unit ≤ hold`، صف `release` واحد وصف `charge` واحد).
  2. تثبيت وحدوي (`assemblePlan`): مرحلة بموضوع وبلا عمود نص تنتج `relevance = undefined` ولا تكتب `["text"]`.
  3. حالة عكسية (منشورات بعمود `text`): مطابقة بايتًا لبايت مع `researchRelevanceOf` واستبعاد الصف خارج الموضوع عبر `ingestRows`.
  4. **الطفرة (`1 / 1 KILLED`):** استعادة الافتراض `["text"]` في نسخة معزولة أفشلت اختبار `MP1_SCRIPTED` (`unserved` بدل `completed`) والاختبار الوحدوي (`2 failed`).
  5. **بوابة الدفع (`flock /srv/diger-team/shared/heavy.lock`):**
     - `npx tsc --noEmit -p .`: **0 errors**
     - `npm run agent:typecheck`: **0 errors**
     - `npx vitest related --run agent/src/llmPlanner/planner.ts tests/treg-company-admission.test.ts`: **Test Files `196 passed | 1 skipped (197)` | Tests `3272 passed | 1 skipped (3273)` | `0 failed`** (`tests/b2b-understanding-real-model.test.ts` بدون مفتاح حي)
     - حزم البوابة الـ12 + `tests/flags-off-byte-identical.test.ts`: **Test Files `13 passed (13)` | Tests `492 passed (492)` | `0 failed`**.

### 14. PR #735 P0 Push 1/1 (`ORDER 735-P0`, `D-0369`)

- **الخلل المكتشف (`Gate 2 r2 money RED`, `google.serp.maps`):** تعميم تمرير `textCols` دون حصر سمح لمرحلة خرائط عادية بلا عمود نص (`columns: ["link", "x_name", "x_category"]`) بالعبور دون `relevance` وتوصيل صف غير مطابق (صيدلية في طلب كافيهات) وخصم `215` نقطة.
- **الإصلاح (`agent/src/llmPlanner/planner.ts`):** حصر إلغاء افتراض `["text"]` فقط عبر `isFundedCategoricalCheckedStage(b)` (مرحلة مبنية برمجيًا `mapCode === ""`, `contract.role === "delivery"`, `contract.dispatch === "funded"`, وكل مفاتيح الفلتر المربوطة `sendableFilter` ولها مقابل في `result.filterFields` يفحصه `agent/src/gateway.ts:191-206` صفًا بصف)، مع عودة كل مرحلة أخرى (بما فيها `maps`) إلى افتراض `["text"]` المطابق لـ `main 382351f9`.
- **التثبيت والطفر (`tests/treg-company-admission.test.ts`):**
  1. اختبار `Gate 2 R2 Maps`: طلب كافيهات على الخرائط يسلم `0` صفوف خارج الموضوع ويخصم `0` نقطة.
  2. تضييق تثبيت `MP1_SCRIPTED`: توصيل `25`، حجز `253`، خصم `220`، صف `release` واحد وصف `charge` واحد.
  3. اختبار `D-0369 P0 (3)` المختلط: استبعاد صفوف الدولة الخاطئة والصناعة المجاورة والدولة الناقصة وتوصيل `2` فقط وخصم الصحيح.
  4. تثبيت عدم تغير `relevance` للمراحل النصية، والحالة العكسية لعودة المراحل غير الممولة بلا عمود نص إلى `text_columns: ["text"]`.
  5. **قتل الطفرتين (`2 / 2 KILLED`):** (أ) إزالة حارس النطاق الممول في `planner.ts` أفشل `Gate 2 R2 Maps` (`215 !== 0`)؛ (ب) إزالة فحص `!rowMatches(row)` في `agent/src/gateway.ts:206` أفشل `D-0369 P0 (3)` (`5 !== 2`).
- **بوابة الدفع (`flock /srv/diger-team/shared/heavy.lock`):**
  - `npx tsc --noEmit -p .`: **0 errors** | `npm run agent:typecheck`: **0 errors**
  - حزم البوابة الـ12 + `flags-off-byte-identical` + `design-guards`: **Test Files `14 passed (14)` | Tests `502 passed (502)` | `0 failed`**
  - `npx vitest related --run agent/src/llmPlanner/planner.ts tests/treg-company-admission.test.ts`: **Test Files `196 passed | 1 skipped (197)` | Tests `3275 passed | 1 skipped (3276)` | `0 failed`** (`b2b-understanding-real-model` بدون مفتاح حي).
