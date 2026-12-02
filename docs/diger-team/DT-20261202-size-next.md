# DT-20261202-size-next — the 6 NEXT-PR items of PR #740 (size enforcement, follow-up)

Spec: `PLAN-v2.frozen.md` (sha a9a268d5…) + CTO rulings after Gate 1 r2 (H1, H2, M1–M6). Base: origin/main 4b2024bb.
Phase A (this doc's code part): Lead Architect, P01–P11 + P07a. Phase B (prompt, P12–P14) and phase C (view/eval, P15–P19) follow on the same branch.

## 1. Root causes (main 4b2024bb)

- **Item 3 (money): SZ-1 planned 200 rows and held 209 points for «١٠ شركات».** The count was read from the mission text, which is the chat's rewrite («شركات برمجيات في مصر بحجم من ٥١ إلى ٢٠٠ موظف، عددها ١٠»), not the customer's words («عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف»). The reader binds «٢٠٠ موظف» (a counted noun) and never reads «عددها ١٠». The binding was `named:false`, so it fell back to the first delivered stage. A model title that names «الموظفين» even makes it `named:true` (the title collision). The price formula is right; only the volume was wrong.
- **Item 1: the model picked the unmarked source 4/5.** Nothing the model saw said which source can apply the size. Everything said «cheapest first», and two refusals push back to the cheapest. The one size send-back fired only for a MARKED recipe without its wire. An unmarked recipe (tomba) never triggered it.
- Tomba's own bucket is 51-250, so it can never carry 51–200 exactly. quickenrich's buckets (20-99/100-249) cannot either.
- The registry's `filters.country` is false for aiark and icypeas even though both take a location input (it misses nested inputs). So new reviewed metadata was needed: `condition_inputs`.

## 2. What changed (S1–S7)

| Ruling | Where | What |
|---|---|---|
| S1 prefer a source that can apply the size | `agent/src/tools.ts` `sizeTaggedHits`, `catalog_search` | With a size asked, every hit whose capability has a marker gets `size_filter` («applies 51–200 … send <wire>» or «cannot apply …»). The capable ones are lifted first, in price order, on the FULL ranked list before the shown slice (F-N1). |
| S1 exemption | `cheaperSameJobMessage` | A chosen size-capable source is not refused for a cheaper one that cannot apply the size. |
| S2 the other conditions too | `condition_inputs` (overlay) + `sizeCapableFor` | Capable = marker with the exact wire AND reviewed inputs for every other asked kind (location, industry, city). The kinds come from the stored condition keys, whatever their values (F-N7). |
| S3 one send-back | `propose_plan` size block | When the plan's sources cannot apply the size and capable ones exist (same capability, sellable, allowed, not in the plan; cheapest 3), ONE English send-back names them, with their wire and input paths. Same `state.sizeRejected` and the same fallback: a silent stop keeps the plan. Never `planning_failed`. |
| S6 card face | `agent/src/cardAudit.ts` `sizeFailClosed`, `PricedPlan.unconfirmed_ar`, `customerPlanView` | See §4. |
| S7 the size numbers are never the count | `src/lib/agentMission/plan.ts` (E1/E2), `agent/src/sizeEnforce.ts` (`maskedSizeTurns`, `sizeCountOf`), `agent/src/runMission.ts` | See §3. |
| H2 overrides | `size_input.overrides` (overlay) + `sizeCarried` | An overriding input of the same source, sent with a value outside `allowed`, voids the size proof. `allowed: []` means the input must be absent. |

## 3. The count (E1, E2, H1, M3) — money

- `PlanLookup.sizeCount = { numbers, maskedWords, defaultRows, refuse? }` is set whenever a `company_size` quote is stored AND the customer's typed turns were read (FIX-1 K1, Gate 2 r1 P0).
  - `numbers` = the digits of EVERY stored size quote + the bounds of that condition's structured values («51 to 200» → 51, 200).
  - Only a valid quote (exactly two different positive numbers, M3) masks. A quote that swallowed the count («١٠ شركات من ٥١ لـ٢٠٠ موظف») never masks and is never size proof.
  - With no valid quote: the typed turns are re-read as they are (H1: named only, newest first), and a named count equal to a structured size bound is refused (`refuse`), since it may be the size. None left → no bound → E2.
- **L1 (P0-FIX, Gate 2 r2).** In every E1 re-read (masked or unmasked), «named» is decided by the delivery endpoint's reviewed catalog item noun (`item_noun_ar`: singular, dual, dual_gen, plural, tamyiz), never by the model-written stage title. A title such as «شركات برمجيات بحجم الموظفين المطلوب» can no longer make «٢٠٠ موظف» a named count. An endpoint without `item_noun_ar` names nothing: no typed count is taken → E2.
- **X1 (EX1, D-0384).** The re-read binds ONLY against the company-size delivery stage: a root (no parent) that the size proof reads, whose endpoint carries a size marker or has a marked endpoint's catalog capability. Child stages (per-parent requests) and other roots are not in it and keep main's own binding; a people child's noun («موظف») can no longer turn the company's employee limit into a people order. No such stage → no typed count → E2.
  - `maskedWords` = the typed turns with every located span of those quotes blanked (spaces, same length). The span is found on the folded text by the shared digit-boundary locator and mapped back by prefix folding.
- **E1.** A bound count equal to a size number (named or not) is re-read from the masked typed turns. Only a binding NAMED for the delivery stage counts, newest turn first (H1). None → no bound. A quantity answer still wins. In the same trigger, a per-source ask or a hand-over count equal to a size number is ignored.
- **E2.** No bound count and a root stage's `expected_rows` equal to a size number → `DEFAULT_COUNT` 20 rows (the companies planner's own no-number default, `agent/src/llmPlanner/planner.ts:182`). No `quantity` object, no issue, no new rejection.
  - Why not a question: the old-path system prompt forbids a quantity question (`agent/prompts/system.md:15`), and `answerForQuantityQuestion` has no production writer.
- No price, formula, minimum or markup changed. The hold changes only through the volume.
- Pins: `tests/size-enforce.test.ts` Q-1…Q-15, Q-4b/Q-5b, H1 ×3, M3; `tests/treg-company-old-path.test.ts` M3-w (both titles, executed), M3-e2.

## 4. The face field contract (`unconfirmed_ar`)

- Set ONLY in strict size mode while the size is NOT proven, on all three fail-closed returns of `withCardAudit` (skipped, valid, unverified).
- Contents: the honest lines this audit added + the size line (`notSureLineAr(quote)`, or the outage line when there is no range and nothing else was added). Unique, code-computed, never read back from the notes.
- Each line is also in `notes_ar` (old readers keep working).
- Size proven → absent, even when another condition fails closed (F-7). No size identity → absent; the card is as on main.
- `customerPlanView` passes it only when non-empty.

## 5. `condition_inputs` (reviewed 2026-12-02, Provider Analyst O3 + Lead Architect)

| Endpoint | Kind | Path | Type | Evidence | Source |
|---|---|---|---|---|---|
| aiark.companies.search | location | `account.location.any.include` | string_list | explicit | https://docs.ai-ark.com/reference/company-search-1 |
| aiark.companies.search | industry | `account.industries.any.include.content` | string_list | explicit | https://docs.ai-ark.com/reference/company-search-1 |
| aiark.companies.search | city | `account.location.any.include` | string_list | explicit | https://docs.ai-ark.com/reference/company-search-1 |
| enrichlayer.companies.search | location | `country` | string | example | https://enrichlayer.com/docs/api/v2/search-api/company-search |
| enrichlayer.companies.search | industry | `industry` | string | example | https://enrichlayer.com/docs/api/v2/search-api/company-search |
| enrichlayer.companies.search | city | `city` | string | example | https://enrichlayer.com/docs/api/v2/search-api/company-search |
| harvestapi.linkedin.company.search | location | `location` | string | example | https://docs.harvestapi.io/linkedin-api-reference/company/search |
| harvestapi.linkedin.company.search | industry | `industryId` | string | example | https://docs.harvestapi.io/linkedin-api-reference/company/search |
| harvestapi.linkedin.company.search | city | `location` | string | example | https://docs.harvestapi.io/linkedin-api-reference/company/search |
| icypeas.companies.search | location | `query.location.include` | string_list | example | https://api-doc.icypeas.com/reference/find-companies |
| icypeas.companies.search | industry | `query.industry.include` | string_list | example | https://api-doc.icypeas.com/reference/find-companies |
| icypeas.companies.search | city | `query.location.include` | string_list | example | https://api-doc.icypeas.com/reference/find-companies |
| predictleads.companies.discover | location | `location` | string | explicit | https://docs.predictleads.com/ |
| predictleads.companies.discover | industry | `industry` | string | explicit | https://docs.predictleads.com/ |
| quickenrich.companies.search | location | `country_code.include` | string_list | explicit | https://app.quickenrich.io/docs#company-finder |
| quickenrich.companies.search | industry | `industry.include` | string_list | explicit | https://app.quickenrich.io/docs#company-finder |
| quickenrich.companies.search | city | `city.include` | string_list | explicit | https://app.quickenrich.io/docs#company-finder |

An undocumented kind has no entry (not capable for that kind). quickenrich has inputs but is never size-capable for 51–200 (no exact bucket union).

### Caveats (M5 labels)

- **aiark location = any office**, not the headquarters.
- **enrichlayer country = any office** (example-evidenced).
- **icypeas location and harvestapi industryId = inference** from the docs' examples (R8). The AND of the conditions is example-evidenced for both.
- **harvestapi `geoId` overrides `location`**; only `location` is declared.
- **enrichlayer `employee_count_category`** takes precedence over `employee_count_min/max`: `size_input.overrides` allows only `custom` (absent is allowed: the provider default).
- **enrichlayer `next_token`** restores an earlier search and ignores every filter: `allowed: []`, so a recipe that carries a seeded token never proves the size (H2). A token-free recipe stays proven: the engine keeps the recipe's params on every page and fills the cursor only after the first page (`agent/src/engine/run.ts:826`).

## 6. Residual risks

- R1: S2 depends on the PA evidence. A capable source whose industry vocabulary does not match the customer's industry still needs the model to send the right value. The card audit / D-0344 industry tie stays the guard.
- R2: the preference is a strong hint, not a forced choice. The model may keep tomba after the one send-back; then the face shows the honest line. The ≥4/5 target is an estimate, measured by the campaign.
- R3': a size mission without stored typed words (an older card, an admin mission) has no `sizeCount` and keeps main's behaviour. It logs `size_count_unread <missionId>` once.
- R4: a count the reader cannot parse from the typed words (e.g. a dual «شركتين» with a size) keeps main's behaviour.
- R5: `unconfirmed_ar` exists only on cards built after deploy. Older cards keep the line in the collapsed note.
- R6: tomba stays unmarked; its own 51-250 bucket can never carry 51–200.
- R7: E2 lowers a proposal volume equal to a size number to 20. A model that legitimately estimates exactly 51 or 200 for a no-count size ask is lowered to 20; the customer edits the count on the card (the safe side).
- R8: `condition_inputs` evidence for icypeas and harvestapi is example-only (CTO ruling: accepted).
- R9: S2 covers only location, industry and city. Other asked conditions (company type, founding year, revenue) have no reviewed input metadata. The card audit stays their guard.
- R11 (FIX-1): with only a malformed size quote (it swallowed the count), a GENUINE typed count equal to a size bound («٢٠٠ شركة من ٥١ لـ٢٠٠ موظف») is refused and falls to E2 (the proposal's volume, or 20 when it is a size number): the safe side, a lower hold; the customer edits the count on the card.
- R10 (H1): **closed by L1.** The re-read no longer depends on the model's stage title: a typed «١٠ شركات» is named by the catalog noun even when the title omits it (pin P0-FIX R5).

## 7. Campaign and live numbers

- Campaign (SZ-1..5 card price/hold next to #740's 209/200, the ≥4/5 capable-source rate, MP1 ×5): **TBD (campaign)**.
- Live L-size / L-MP1: **TBD (campaign)**.
