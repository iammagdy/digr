# DT-20261216-treg-hold-header: TREG hold vs X-Treg-Route-Max-Cost (Tier A, MONEY)

Plan: `architect/work/DT-20261216-treg-hold-header/PLAN.md` (Gate 1 r1 GREEN, P0 0). Stacked on DT-20261216-treg-repricing rev 6 (head 72ff8034). The rev-6 data already carries `now.hold_usd` for the 3 tools.
No new data file, no revision change, no production, no paid calls.

## What changes

TREG holds `max(estimate, worst_case)` for one call. It refuses for free (`402 route_max_cost`) when our header is below that hold. Our header is the money left, split over up to 4 attempts, and only half of that in planning. So a tool with a published hold above that split always got a free 402.

Now the hold is catalog data, and one request carries at least the hold, but only when the approved money covers it. When the money does not cover it, the source is skipped **before** anything is reserved or sent (`hold_above_money`), and the run moves to the next source.

| file | change |
|---|---|
| `src/lib/treg/catalog.ts` | `CatalogCost.hold_usd?` and `holdUsdOf(endpoint)` (micro-USD ceiling, 0 when none) |
| `src/lib/treg/priceSyncFile.ts` | `now.hold_usd?` type, `MAX_HOLD_USD = 1`, `holdFits`. The validator rejects a hold that is ≤ usd, > 1, or not exact to the nano-dollar. `applyPriceSync` copies `hold_usd` onto `cost` |
| `src/lib/treg/priceSync.ts` | The builder carries a prior hold with a new price. A price that reaches the hold is HELD with `hold_not_above_price` (Gate 1 P2-2) |
| `src/lib/server/callBudget.ts` | `callMoney(..., { holdUsd })`: one request needs `max(estimate, hold)`. The per-call cap is never below the hold. The planning half is unchanged: the hold must fit inside it. Without `holdUsd`, or with 0, the result is identical to before (T2, 2700 combinations) |
| `agent/src/gateway.ts` | Refusal `hold_above_money` with its text. `holdUsd = holdUsdOf(endpoint)`. `minBound = max(estimate bound, hold)`. `callMoney` gets the hold. In the `!money` path, `hold_above_money` applies only when the same money would admit the call without the hold; otherwise it stays `over_budget`. At the ladder end there is the P1-1 rule below |
| `agent/src/engine/run.ts` | `refusalStop("hold_above_money") = "failed"`, so the stage goes on to the next tool |
| `agent/src/tools.ts` | Planning: the refusal returns `next_sources`. The id counts as tried, and a second ask in the same pass is answered without the gateway (Gate 1 P2-3) |
| `agent/src/engine/contacts.ts` | No change. Every refusal except over_budget/daily_cap is already "failed", so the next helper runs |

### Gate 1 P1-1: relabel only when the hold is the cause

At the end of the ladder, every amount tried was ≥ the hold. A refusal of `over_budget` or `spend_gate` (room) becomes `hold_above_money` only when the same ledgers have room for **one request at the call's hold-free bound** (`tregCallBoundUsd(estimate)`):
- Job money: one synchronous `rehold` to the bound, put back in the same step. Nothing stays held.
- Owner grant, only when the gate refused: one reservation at the bound with key `<call key>:hold_probe`. When it is granted, it is released at 0 at once (`gateAfter(…, 0)`); nothing is sent. This is the only way to read the grant's room. It runs only for a hold source whose ladder ended on a gate room refusal.
- When there is no room, the refusal keeps its own code (`over_budget` → stop "budget", `spend_gate` → stop "refused"), as today. `daily_cap` is never relabelled.
- The T4 case: when the job money is below the call's estimate, the refusal stays `over_budget` (step 5 or the `!money` check). A stage limit below the estimate also stays `over_budget`.

### Differences from PLAN.md (each one is smaller or equal)

1. **No separate funded guard (PLAN Step 5.4).** A funded call has `pool = min(pool, estimate)`. With a hold above the estimate, `callMoney` returns null, and the `!money` check (the same money admits the estimate) gives `hold_above_money`. That is the same outcome, with one less branch. None of the 3 ids is a funded addition.
2. **The last 1-attempt rung is unchanged (PLAN Step 5.8).** When the hold binds, `money` being non-null means `pool ≥ per ≥ hold`, so `min(minBound, floor(pool)) = minBound ≥ hold`. The extra condition could never change a hold case. For a hold below the estimate it would have changed today's behaviour, so it was left out.
3. **Not done: P2-4 (optional).** After `hold_above_money`, the engine reads the same input once more with the same tool (one free refusal) and then goes to the next tool. P2-6 is accepted by the CTO as is.

## Tests

New `tests/dt-20261216-treg-hold-header.test.ts`:

| # | proves |
|---|---|
| T1 | Must-pass table: structured 0.05, batch 0.0925, judge 0.0111, plus a hold above the per-call cap. Execution and planning, 1 and 4 attempts, money from 0.01 to 1. Values are equal to PLAN §3 and the Gate 1 ladder.log |
| T2 | No hold equals the old `callMoney` copied verbatim: 2700 combinations, both absent and `holdUsd: 0` |
| T3 | With holds {0.0111, 0.05, 0.0925, 0.3} across the whole sweep: header ≥ hold, reservation ≤ money × share, reservation ≤ max(per-call cap, hold), and the hold never admits what the estimate does not |
| T4 | Gateway with the real rev-6 catalog. Skip before any call with nothing held. Budget below the estimate → over_budget. Stage limit below the estimate → over_budget; between estimate and hold → hold_above_money. Header 0.05×1 at money 0.05; 0.05×4 = 0.2 reserved on every ledger. Every rung ≥ hold. Grant room 0.03 → hold_above_money with the probe released; grant room 0.005 → spend_gate. No-hold source: no probe. daily_cap stays. Planning half: structured 0.075×1 at 0.15, batch skipped at 0.15, 0.0925×1 at 0.185 |
| T5 | Validator: 8 rejections and the accepts. apply sets `cost.hold_usd`. The builder carries the hold, keeps the file at the same price, and HOLDS a price ≥ the hold (P2-2) |
| T6 | A charge above the hold is booked in full (job, daily ledger), and `spend_gate.bound_violated` is noted |
| T7 | Engine: hold_above_money → the alternative delivers. Counter: over_budget → stop "budget", no alternative. Planning tools: next_sources, tried, second ask answered without the gateway (P2-3) |
| T8 | `unitCost` and the call estimate are identical with and without `hold_usd`, so customer points do not move |

`tests/dt-20261216-treg-repricing.test.ts`: the addendum-5 test now expects `cost.hold_usd` equal to the entry's hold (it was inert before this PR).

Pin moved: `tests/dt-0119-12-price-sync.test.ts` ("only the proven fixture rates change"): the loader now also puts `hold_usd` on the cost of exactly the 3 revision-6 ids with a hold (asserted by name); every other field and id is unchanged.
Pin moved: `tests/r6-email-reverse-price.test.ts` case 5 (catalog hash eb322f05…, 3269 rows): the hash is kept. It is computed without the new `hold_usd` field, and the test asserts that exactly the 3 ids carry one.

Mutants: 16 hand-made mutants of the new code (callMoney hold, cap, refusalStop, apply, builder, gateway relabel and probe, P2-3, validator): 16/16 killed (m3 after one added T1 case). List in MUTANTS in the handoff.
