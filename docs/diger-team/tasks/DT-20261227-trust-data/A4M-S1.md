# DT-20261227-trust-data / A4M S1

Task: O-TRUST-A4M S1. Plan PLAN-A4M sha 83758c0a, section 3, replaced by A4M-FROZEN errata E3. Copy A4M-COPY sha 79d85144, body D1-A. Branch `team/DT-20261227-trust-data-a4m-s1` from main `eed22575` (the merge of PR 967). `[skip deploy]` is on the commit.

## What changed

- `holdLineOf` returns the D1-A normal line when the hold is above the price and the price is not a counted split. It returns the D1-A funding line when `execution_funding_applied` is set under that same condition. Otherwise it returns null.
- The plan card's visible price line shows that sentence. Today's sentence stays when the hold line is absent.
- `priceExplainOf` is not edited. The numbered hold sentence stays in the fold.
- The view carries `holdLineAr` only on a plan whose hold is above the price. A finished card does not carry it.
- The approving line and the dock line are unchanged.

## What the customer sees

1. Hold above the price: «الحجز المؤقت يشمل هامش أمان فوق أقصى السعر، وهو ليس خصمًا: يُخصم منه مقابل ما يُسلَّم فقط، ولا يتجاوز الخصم أقصى السعر، ويعود الباقي إلى رصيدك.»
2. The same plan with execution funding: «الحجز المؤقت يشمل تغطية جمع العدد المخطط، ويُحرَّر ما لا يُستخدم منه، ويعود الباقي إلى رصيدك.»
3. The fold still shows the numbered sentence, including 230, 200 and 30 on the R1 plan.

## Flags-off

A4M S1 CHANGED: only the `planView` digest of all five worlds. Each holds more than its price (172/149, 462/402, 483/420, 2678/2329, 2678/2329). Every other section is byte-identical.

## Gate

Fail-first on the parent, before the body: 5 failed, 3 passed. S1-2 was tightened after that red run so an empty line cannot pass.

Push gate, finished 2026-12-28T07:45:17Z: tsc 0, agent typecheck 0, named vitest 9 files, 150 passed. `vitest related` was skipped under D-0193: a static import graph of the changed modules reaches 616 test files, over the 200 cap. `next build` was not in this order's named gate.

## Known limits

- The chat order's older S1-1 and S1-3 wording (move the numbered sentence out of the fold) is the text E3 replaces. This slice follows E3 and D1-A.
- No price, hold, or settlement code is in this diff. `planner.ts` is not in this diff.
