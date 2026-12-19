# DT-20261219-r6-partial-rest PR-1: the people-of-companies smaller offer (Tier A, MONEY, D-0658 item 1)

Plan: `architect/work/DT-20261219-r6-partial-rest/PLAN.md` (Phase A). HoCR Gate 1 r1 is GREEN (0 P0, 0 P1, 5 P2), and all 5 P2s are folded in below. Base origin/main 1bcfe84f.
0 USD: offline only, with fixed planning calls, a memory db and the fake money client. No provider, no model, no key.
PR-2 (brain and customer text, items 2b/3/4/5) belongs to the Senior Developer. This PR does not touch `agent/src/tools.ts`, `agent/src/run.ts`, `planner.ts`, `shownWords.ts` or the plan.ts text lines (:1268/:1276/:1278).

## What the customer sees

| card | before (main 1bcfe84f) | after (this PR) |
|---|---|---|
| companies only, over the balance | «جهّز هذه النسخة» for the largest company count that fits | unchanged |
| people of companies (child with an estimated price or other parent fields to try), over the balance | no smaller version: only top up or edit | «جهّز هذه النسخة» for the largest company count N that fits, with the same people per company |
| the same, over the job cap but a smaller N fits under the cap | the locked «edit» text | the offer for N (the rule companies already have) |
| Case B: not even 1 company fits | top up or locked text | the honest top-up message: no offer, 0 hold, 0 charge |
| a plan that fits | ready | unchanged |

The offer line still prints the company count of the root (e.g. «١٢ شركة»). The smaller card that follows shows the people rows before approval, and approval is consent (D-0536). People per company stay what the customer confirmed (D-0467).

## What changes in the code

| file | change |
|---|---|
| `src/lib/agentMission/plan.ts` | The per-stage checks of `fixedCountBasket` moved into a private `basketStageBlocked(stage, childFlagsAllowed)`. `fixedCountBasket` calls it with `false`, so its result is the same for every input (A-T6). The new `reducibleCountBasket` (offer-only) uses the same plan-level line and the same root checks. The ONE difference: the child of the root may be `estimated` or carry `engine.parent_binding.fallbacks`. The fixed-ratio checks are kept (`per_parent_rows` a positive whole number, child rows = root rows × per_parent). |
| `src/lib/agentMission/overLimit.ts` | `affordableVersionOf` cuts the count from `reducibleCountBasket` (:173 and :192). The same `applyPlanEdits({count})`, `repriceStoredPlan` self-check, `sameStageScope` and binary search. |
| `src/lib/agentMission/customerActions.ts` | The approval of the smaller version (:671, non-sample branch) checks the count on `reducibleCountBasket`, so it accepts exactly what the offer cut. `:326` (the `hold_cap_preview` root) stays on `fixedCountBasket` on purpose (HoCR G1 P2-2). |

Not changed: `price.ts`, `fundedFit.ts`, `planEdit.ts`, settlement, SQL, the card component, the daily cap, the stage cap, the planning half and the rev 10 prices.

### Why the full card cannot change (HoCR G1 P2-1, P2-4)
- `fixedCountBasket` feeds `supportsReduction` (plan.ts:1335). That passes `capPoints` into the FULL card price and adds `overCapPlan` with `hold_cap_preview` (:1380). It also feeds `sampleBasketOf` and the `hold_cap_preview` root. It is unchanged.
- The plan-level line (plan.ts:1443: 1 or 2 stages, no served-but-missing step, not compiled, no replies switch) is KEPT in both predicates. It keeps compiled and per-post plans off the count path. A-T2 adds a `stageUnitsOf` check: the cut card still settles per stage.
- Fallbacks are attached AFTER pricing (`agent/src/tools.ts:427`, `deriveEngineSpecsChecked` → `st.engine = spec`, then `finalizeAcceptedPlan`). So at plan.ts:1335 only `estimated` can reach `fixedCountBasket` from the planner. A stored plan with fallbacks reaches it only through the stored-plan paths. A-T6 covers both kinds.

## The price (D-0658 add.1: the same price math)
The smaller version is priced by the same code as today's company-count offer: `applyPlanEdits(plan,{count:N})` and then `repriceStoredPlan`. No new price input and no new rule. The per-row price is an output of that math. The fixed model estimate (one planning and one execution per stage, `price.ts:119,182`) is spread over fewer rows, so the price per row is a little higher at a smaller N. For example, in the tests a 30-company card cut to 12 holds 633 points instead of 1335. Settlement is unchanged: delivered rows only.

## Case B (nothing fits, D-0523)
3 companies × 2 managers, with a person price of 0.01 USD per row, and a wallet of 150 points. Then hold(3)=737, hold(2)=547, and hold(1) > 150.
- (a) Default cap 25,000: `top_up`, no offer, 0 hold, 0 charge.
- (b) Job cap 600 (above hold(2), below hold(3)): `affordableVersionOf(plan,600)` now finds count 2, so the cap no longer locks the card. The wallet still cannot pay, so the view is `top_up`. On main this was the locked «edit» text. Both numbers are asserted in the test (HoCR G1 P2-3).

## Known limits
- An estimated-child people plan over the 25,000 job cap still gets NO card: `fixedCountBasket` refuses it at plan.ts:1335, so the price has no `capPoints` and no `overCapPlan` at :1380 (HoCR G1 P2-5). Fixing this would change the full card price, so it is left out of this money PR.
- The `hold_cap_preview` edge (HoCR G1 P2-2): `customerActions.ts:326` stays on `fixedCountBasket`. A stored `hold_cap_preview` plan whose child has fallbacks, and that fits after the cap rose, now gets a smaller offer (a count below the full one, reserve not above the full reserve) instead of main's edit/locked view. This is money-safe: the offer is cut and approved by the same code, and the customer approves it. It is pinned in A-T7.
- A root that is estimated or carries fallbacks still gets no offer (A-T5).
- Live proof of Case B or of the people offer needs paid samples: STOP S2, offline only (D-0658 add.2).

## Tests
New file: `tests/dt-20261219-r6-people-offer.test.ts`, with 15 tests:
- A-T1/A-T2: the offer for a fallback child or an estimated child equals `applyPlanEdits` + `repriceStoredPlan` (30→12 at 633, 200→97 at 3947), plus a `stageUnitsOf` check.
- A-T3: approval, a wrong count gets 409, save with no hold, then exactly one hold of the offer.
- A-T4: Case B (a) and (b).
- A-T5: root flags give no offer.
- A-T7: a plan that fits is ready, and the P2-2 pin.
- A-T6: byte-identical full cards.

A-T6 deep-equals the whole `PlanCheck` (ok, issues, plan, and `overCapPlan` with `hold_cap_preview`) and `fixedCountBasket` for 19 cases against `tests/fixtures/dt-20261219-r6-people-offer.golden.json`. It also checks directly that `fixedCountBasket` is null for a stored fallback child and for an estimated child. And it checks that an estimated child under a 600-point hold cap keeps main's full card (hold 955; the M-A4 mutant moves it to 562).

How the golden was made: on a clean worktree of origin/main 1bcfe84f, copy the test file in and run `R6_GOLDEN_WRITE=1 npx vitest run tests/dt-20261219-r6-people-offer.test.ts -t "A-T6"`. The other tests fail there by design, because main has no `reducibleCountBasket`. On main the whole file gives 10 failed and 5 passed: the 5 that pass are A-T6 ×3 and the A-T4 fixture/(a).

Mutants (each red, then green again after restore):

| mutant | red tests |
|---|---|
| M-A1 overLimit back on `fixedCountBasket` | 7 (A-T1/A-T2, A-T3, A-T4b, A-T7 pin) |
| M-A2 root may carry the child flags | 2 (A-T5) |
| M-A3 approval (:671) back on `fixedCountBasket` | 1 (A-T3) |
| M-A4 `fixedCountBasket` lifts the child flags | 10 (A-T6 ×3 and the tests that depend on the full card) |
