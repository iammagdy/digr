# DT-20261205-mixed-items (Tier A, EX-1, D-0477)

Base: main `e0d12831`. Two commits: `a64fdfb0` (several items in one request + AMEND-1) and `dc5e2048` (EX-1).

## Goal
A request that asks for several things at once (for example companies and news) must not silently end up with only the first one. Each understood item is planned, priced and delivered on its own terms, and a card that leaves an item out is never published without asking the customer.

## What the PR changes
- Several understood items in one request: items come only from the planning model's structured understanding (no word lists, no provider names). The customer's one count no longer binds only the first chain; each item keeps its own count and must be covered by its own stage.
- AMEND-1:
  - Per-item price: each item is priced as its own one-item card and the card is the sum of its items. A full delivery charges exactly that sum.
  - Item coverage with counts: an item counts as covered only by a delivered stage bound to it that plans its count (one stage never stands for two items).
  - Closed choice for a partial plan: an unserved part is offered as a closed question.
- EX-1: approval compares item prices by value, and one items guard runs before every card publication.

## Closed P0s
- P0-1 (lifecycle value compare): `lifecycle.ts` `sameValue` compares items by their fields whatever the key order, arrays in order, scalars exactly. A changed price, changed stage keys, a dropped or swapped item, or an added listed tariff is refused as `plan_changed` with nothing held. The previous JSON-text compare refused a legitimate card.
- P0-3 (items guard): `itemsGuardStops` runs at each publish site in a planning run with the following per-site order before `plan_ready` is written (and the kept plan is stored unsealed at the planner and agent sites and re-sealed by `answerItemsScope`):
  - recovery: `splitBasketEnds` → `sealCardParity` → `itemsGuardStops` → write
  - planner's own card: `splitBasketEnds` → `itemsGuardStops` → `sealCardParity` → write
  - agent path: `splitBasketEnds` → `itemsGuardStops` → AMEND-1 discovery block → `sealCardParity` → write
  - `answerItemsScope`: `countIssueOfPlan` → `sealCardParity` → write
  A card that leaves an item out is not published; the customer gets the items question and nothing is held. A short item (`planned < count`, not exempted by `requested_rows >= count`) is disclosed in `plan_public.notes_ar` with Arabic-Indic digits and the action hint. `AgentMissionCardBody` (`src/components/mission/AgentMissionCard.tsx`) renders `notes_ar` (`data-testid="agent-notes"`) unfolded on the card face below the action buttons (readable before approval at 390 px without tapping), while `agent-details` stays folded. The understood items (v2, with `count`) are kept in the mission's private state and on `RecoveryChoice.items`, failing closed on unreadable/malformed coverage.

## Known open gap: P0-2
The database settlement contract (SQL, not touched in this PR) charges the ceiling of a linear function of the delivered rows. With any weights, "a short item never above its own card" and "a full delivery exactly the card sum" cannot both hold on the reviewer's own numbers (581 needed, 579.83 possible). Until fixed, a short delivery may be charged up to about 1 point more per one-stage item (12 instead of 11 on that case); a full delivery is exact.
- Decision D-0478 (Megz): fix it with an itemized SQL settlement contract in the next PR.
- The price.ts hunk in this range belongs to AMEND-1; its owner is Megz (D-0444).
- No weights-only change fixes it; `stageWeights.ts` keeps its current rule.

## Evidence (Lead Architect, on the pushed tree `e2345e9a`)
- Root tsc 0; agent typecheck 0.
- vitest related: 13,625 passed / 0 failed (47 expected fail).
- Named suites: 92 / 92.
- Mutants: 10 / 10 killed.
- Fail-first: on the previous base, the new test file fails every P0-1 and P0-3 must-pass.

## Not in this PR (next-PR list)
- The P0-2 itemized settlement contract (D-0478).
- `tools.ts` item send-back is still discovery-only; the publish guard protects the customer meanwhile.
