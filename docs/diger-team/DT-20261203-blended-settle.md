# DT-20261203-blended-settle — settle a mixed card by each stage's share (D-0429, Tier A)

## Why
Every approved agent card was charged **one blended unit × billable rows**. When the dearer stage of a mixed card delivered less, the customer paid that stage's cost share on the cheaper stage's rows. HoCR's fixture is 10 rows at $0.00894 + 10 rows at $0.049 (unit 166.485, hold 3,830). With 10 + 0 rows delivered, the charge was 1,665; the live stage alone is 564. On a retry, the worker also never checked for withdrawn tools, so an approved job whose card used one settled its saved rows at the blended unit.

## What changed
- **W, weights sealed at approval**
  - `src/lib/agentMission/price.ts` `stageWeightsOf`: one weight per delivered stage, `w_k = round(1e9 × (costPerRow_k / yield_k + S / D))`.
    - `S` = cost of the non-delivered stages + the model estimate. `D` = delivered rows.
    - Built from `stagePriceInputs`, the inputs every price path uses, so depth, contact steps and names are included.
  - `src/lib/agentMission/stageWeights.ts` `planStageWeights` returns null when:
    - the card has one delivered stage;
    - it has an estimated people group (that group keeps its own two-unit path);
    - its price is from before the one rule.
  - `lifecycle.ts` `approveMission` adds `stageWeights` to the quote item. The quote hash covers it. Every other key is unchanged.
- **D, the per-stage split in the delivery manifest**
  - `agent/src/missionSettlement.ts` adds `stage_billable` = rows in the file − rows not billed, per stage.
    - It is added **only when the weights lower the charge**. A full delivery keeps main's manifest byte for byte.
    - The split must add up to the billed rows, or the delivery is refused with `binding_mismatch`.
  - **Deploy-safe:** a manifest stored without `stage_billable` is prepared again without it, so a delivery in flight never mismatches.
- **S, SQL:** `supabase/migrations/20261204010000_settle_job_by_weights_atomic.sql`.
  - **New `settle_job_by_weights_atomic`.** It is `settle_job_by_stage_atomic` with one change: the weights come from the accepted quote and the caller sends only the counts.
    - Charge = `LEAST(ceil(unit × D × Σn·w / Σrows·w), ceil(billed × unit), hold, cap)`. This is exact integer division in millionths, with no float.
  - **`CREATE OR REPLACE finalize_agent_delivery_atomic`.** It is the 20261122010000 body with one branch:
    - Quote weights + a valid split + a lower charge → the new function.
    - Anything else → `settle_job_atomic` as before. Missing or bad weights, or a missing split, are never refused.
    - A stated split that is not exact (unknown stage, not whole, above the file, wrong sum) → `invalid_stage_counts` before any write.
  - Idempotent and forward-only: no table, column or row changes.
- **G, the worker guard:** `agent/src/runMission.ts` `runExecution`.
  - Condition: the job's delivery has not started and its card uses an endpoint in the catalog's `withdrawnIds`.
  - Effect: nothing is called and nothing saved is delivered.
    - An empty delivery releases the whole hold, with 0 charged.
    - The customer gets the existing re-plan line.
  - A delivery already bound stays sealed.
  - The check is generic (`catalogPriceGuard.ts` `planUsesWithdrawnEndpoint`, already on main). No id is listed in src.

## Numbers (fixture; TS fake and PostgreSQL agree)
| delivered | main | now |
|---|---:|---:|
| 10 + 0 | 1,665 | **564** |
| 10 + 5 | 2,498 | **1,947** |
| 10 + 10 | 3,330 | 3,330 (main's path, byte-identical) |
| 5 + 10 | 2,498 | 2,498 (main's path) |
| 0 + 10 | 1,665 | 1,665 (main's path) |

## Deploy order
1. The owner applies the migration, after HoCR GREEN and QA PASS.
2. Then the TS deploys.

TS without the SQL: the old finalize ignores the weights and the split, so the charge is the blended one (safe). SQL without the TS: no quote has weights, so main's path runs.

**Rollback:**
1. Re-run the 20261122010000 `finalize_agent_delivery_atomic` as `CREATE OR REPLACE`.
2. `DROP FUNCTION public.settle_job_by_weights_atomic(text, jsonb, numeric, text)`.

No ledger row is touched.

## Overlap
G reuses `planUsesWithdrawnEndpoint` from `catalogPriceGuard.ts`, which came to main with DT-20261203-treg-ce-v2. That PR refuses such cards at approval; G covers jobs already approved. With the 17 withdrawn ids now on main, G is live for approved jobs that still use one of them. Q3 of the study lists those jobs.

## Past missions (Q2)
`scripts/ops/blended-settle-q2-recompute.ts` is read-only and **run by the CTO only**.
- It reads each mission's plan, its job and its delivered workbook.
- It recomputes the per-stage charge with the functions above.
- It prints `mission_id,charged,fair,over_points` only.
- Rows not billed are put on the cheapest contact stage first, so `fair` is an upper bound (marked `<=`/`>=`).

## Why the study's Q1 found nothing
Q1 spread the rows that were not billed over every stage (`counts × billable / physical`). On the most common flow, companies + people with few billable people, the not-billed rows are all people, so Q1's fair charge came out equal to the one-unit charge. Example: g1, 5 + 10 rows with 5 billable; Q1 gives fair 745 = charged, while the correct fair charge is 349.
`/srv/diger-team/architect/work/DT-20261203-blended-settle-Q1b.sql` (Q1b) fixes this:
- it takes the not-billed rows from the person-level contact stages first (contact steps without `level`), the cheapest weight first;
- its weight includes the depth cost and the names step.
On a throwaway PostgreSQL:
- Q1b flags g1 and g2 (745 → 349) and HoCR's 10 + 0 card (1,665 → 564);
- it does not flag a full delivery or a short cheap stage;
- Q1 flags only HoCR's card.

## Tests
- `tests/dt-20261203-blended-settle.test.ts`: W, D, S on the money fake; G; M1–M11; C1–C4; the operator script's arithmetic.
- `tests/sql/dt-20261203-blended-settle.local-pg.test.ts`: the real migration on the PostgreSQL replica. It covers M1–M7, M9, C1, C2, C4, the settle function's own refusals, idempotence, grants and rollback.
- Each of the 6 mutants turns its named test red (see the handoff's MUST-PASS.log).
