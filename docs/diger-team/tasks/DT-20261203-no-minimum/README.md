# DT-20261203-no-minimum

## Goal
- **D-0404:** a new mission has no minimum charge. The customer pays only for what is delivered, and pays nothing when nothing is delivered.
- **D-0430:** a provider-free mission is sold at F = 5.5 points per delivered row. Provider-free means no source of any stage costs the provider anything.
- Plans stored before this change keep their stored terms.

## What changed
- **S1 + S2 (pricing, Tier A):**
  - The mission price has no minimum.
  - The provider-free unit is sealed in the price as a generation marker (`freeSourceUnitPoints`) and carried through re-pricing and approval.
  - Add-ons are priced by their stored generation, and the edit charge is capped at the delivered units.
  - A free delivery is published only on our own proven release.
- **S3 (card, chat and budget lines):** the customer text has no minimum.
- **S4 (calculator, pricing page, Terms §3, Refunds §3, wallet and /services):** these texts and numbers have no minimum. /services shows «أصغر طلب بحد أقصى N نقطة».
- **FIX 1 (HoCR pre-check r1):**
  - A stage is provider-free only with a sealed proof that every tool its recipe may run is free (`free_option_ids`).
  - The execution gateway of a free plan admits only the proven tools (`outside_free_plan`). It gets no direct web gateway.
- **P0 commit (HoCR r2, D-0433):**
  - Eligibility is checked per retained option: every query variant on its own measured page, the free primary's own variants included.
  - Paid or unknown evidence is sealed as `paid_option_seen`, and a free stage needs `free_alternatives` equal to its number of alternatives.
  - A free plan's gateway admits only calls whose pre-call catalog estimate is exactly 0. It stops all calls after any reported charge or any job spend (`free_plan_charged`).
  - Async polls are admitted only if the catalog documents them free.

## Money controls (pinned in tests)
- One free row: max 6, hold 7, charge 6, return 1. Zero delivered: charge 0, return 7.
- A legacy stored 200-minimum plan: max 200, hold 209, charge 200.
- A free primary with a paid variant or paid fallback gets the ordinary no-minimum price: 35.75 per row, max 72 for 2 rows.
- The same recipe with only zero-cost options: 5.5 per row, max 11, hold 13.
- A free call that unexpectedly reports a charge: no further provider call, and the customer charge stays at or below the quote.
- No SQL. stageWeights, missionSettlement and finalize are untouched, so the #761 weighted settlement is unchanged. The #762 listing pins are unchanged.
- Tests: `tests/dt-20261203-no-minimum-money.test.ts`, `tests/dt-20261203-no-minimum-fix1.test.ts`.

## Review rounds (D-0257)
1. Pre-check r1 was RED: a paid fallback of a different tool was sold at 5.5. Fixed by FIX 1/1.
2. Pre-check r2 was RED: a paid query variant on the same tool was sold at 5.5. Fixed with the P0 slot (D-0433).
3. The P0-only check was RED on one item: the first call of a free plan still sends a positive route ceiling. D-0434 classified it as non-P0. The house cost is bounded to at most one call per free mission, the customer cap holds, and the second call is refused.

## Next PR
- (a) A free plan should send a zero route ceiling on the wire: decouple the internal reserve from the transport ceiling (HoCR `DT-20261203-no-minimum-precheck-p0-money.md`).
- (b) walletEstimate: the 83-point "too low" hint should use a real purchasable lower bound.
- (c) openPlanFacts: read the literal stored public line when present.
- (d) From #762: «جيت هب» in a service name, and the gap between the page and the card price (the known ~72-point review cost).
