# OPS-TREG-price-rev13 A1 (Tier A, provider price update, D-0781 / D-0719 / D-0649)

This is the A1 phase of revision 13 only: the Findymail finder credit. The Q1-Q4 phases of the REV13 plan (their own Megz cards) stay later phases of the same branch and PR.
TREG moved the Findymail finder credit from 0.0198 to **0.049 USD** (+147.5%) between 2026-12-22 13:00 and 19:00 (public TREG metadata, read 2026-12-23, a free GET).
No paid call was made (DIGER-TRUTH 8.4). Plan: `DT-20261222-PRICE-REV13/PLAN.md` section 12; HoCR Gate 1 r1 GREEN (0 P0, 1 P1 folded, 7 P2, folded or on the backlog below).
Prod, read-only (CTO run): 0 calls in 30 days on the drift ids; 52 Findymail calls ever, none since the change. A pre-emptive correction, not a loss repair.

Change: `data/treg/price_sync.json` revision 12 → 13, **851 entries** (846 + 5 new; `domain` and `reverse-email` edited in place), 7 Findymail entries; `src/lib/treg/priceRev.ts` `CATALOG_PRICE_REV` 13 with the matching `PRICE_SYNC_SHA256`;
ONE data row of `DECLARED_PRICE_CORRECTIONS` in `src/lib/treg/catalog.ts` (`findymail.search.employees`); `data/capabilities/registry.json` regenerated (3 rows). NOT edited: `billRows.ts`, `priceSyncFile.ts`, `gateway.ts`, `bounds.ts`, `pricing.ts`, any migration.

## The edit

| id | was | now | header = ceil(1.2 × usd) | customer points a call (usd × 5500) |
|---|---|---|---|---|
| `findymail.search.business-profile`, `.company`, `.domain`, `.name`, `.reverse-email`, `findymail.technologies` | 0.0198 | **0.049** | 0.0588 | 269.5 (was 108.9) |
| `findymail.search.phone` (10 credits) | 0.198 | **0.49** | 0.588 | 2695 (was 1089) |
| `findymail.search.employees` (pinned, `catalog.ts`, per person, count 1 to 3) | 0.0198 | **0.049** | no cap: `bill` absent, header = 20 × the estimate (0.98) | 269.5 a person |

Each of the 7 entries: `was` = the baseline byte for byte, unit `call`, `bill: { request_cap_x: 1.2 }` only (no rows: none takes a row-count input), `since` 2026-12-22, `sinceRev` 13. The rise (+147.5%) is inside `SYNC_BOUNDS` (+200%, enforced by the sync tool `priceSync.ts`, not by the validator; the new test asserts it itself).
Today's `domain` and `reverse-email` entries were revision-10 cap-only entries (usd 0.0198, header 0.02376): that header is below TREG's new hold of 0.049, so every such call was refused for free (402) until this change. A1 fixes that availability gap (0.0588 ≥ 0.049).

## The markup stays 10×

Correction of an earlier claim (HoCR G1 P2-2): the customer price is usd × 5500 points, so 0.049 → 269.5 points = 0.49 USD-equivalent over a 0.049 cost. The margin stays about **10×**. It does NOT fall to about 4×: that would only be true if the price stayed at 0.0198.
Per successful call 10.89 → 26.95 EGP (108.9 → 269.5 points); phone 108.9 → 269.5 EGP (1089 → 2695 points); employees 26.95 EGP a person.

## Derived effects (found while re-pinning; each is a real effect of the price, not a test artefact)

- **`treg.people.phone.find` 0.25 → 0.49** (1375 → 2695 points a call, 137.5 → 269.5 EGP). It is a routed id priced at its worst sibling, and `findymail.search.phone` is a sibling. No entry of its own; 0 calls. `treg.people.email.find` (0.3) and `treg.people.identity.resolve` (0.25) do not move: a worse sibling sets them. This is named on the Megz rider.
- **People-estimate table: 13 → 12 sources.** `findymail.search.domain` per person (effective) goes 0.00916 → 0.02266 USD, above the 0.02 ceiling of the table, so it leaves it (`dt-0119-01-estimate-card`).
- **Header and money (`dt-0119-11-header-money`).** At 0.049 the D-0138 cap (20 × the call's estimate) no longer bites below 0.98 of money left. With planning money 0.20, count 3 and one timeout, planning is now exhausted; a 200-point mission (0.145454 USD) can no longer run count 3 (it is refused `over_budget` before any request, spent 0). Only Findymail amounts were re-pinned; the meanings stay (a header equal to the estimate is refused at count 3; the header is the money left, never the estimate). Scaled twins were ADDED next to the old cases, the old non-Findymail inputs did not change.
- **Scale test (`dt-0119-11-scale`).** A 0.80 USD day answers 16 calls (0.80 / 0.049), it was 40 at 0.0198.
- **Services rows (`dt-20261204-no-minimum-2-catalog`).** Two rows move their page quote 358 → 422 points (28.6 → 35 a row): companies «technologies a company uses» and people «email or file to linked identities».
- **Registry.** 3 sold rows move (`findymail.search.company`, `.domain`, `.employees`), regenerated with `build-registry`.
- **Free-route page (`dt-20261204-free-route-price-page`).** The same one row (companies technologies) leaves the outside-band class and joins the estimate class: estimate rows 761 → 762, outside-band 200 → 199. Row-by-row against main 98d3d46a: that is the only row whose class moved.
- **Personal-data listing (`dt-20261204-personal-data-listing`).** The digest of the 1002 existing rows moves only because those 2 rows' page quotes moved (the control digest without prices is unchanged).
- **Attempts (`dt-0119-11-attempts`).** The fake provider bill 0.0198 → 0.049; the old 0.4-money case (header 0.099) is kept as a scaled twin (budget 1.0 → header 0.245) and the 0.4 case gets its own new expectation (header 0.1, held 0). No old non-Findymail input changed.
- **Request-cap worker (`dt-20261219-request-cap-worker-estimate`).** Capped entries 735 → 740 (+5 first caps: business-profile, company, name, technologies, phone) and checked requests 1847 → 1852; the mismatch list stays empty (worker cap == gateway cap).
- **CI check `scripts/capabilities/check-price-sync.ts` (a guard, loosened narrowly, FLAGGED FOR GATE 2).** It refused ANY sync that moves a routed estimate, so it refused this one (found only when `dt-20261203-treg-ce-v2-withdraw` W6 went red; neither the plan nor G1 named it). It now carries one declared move, `treg.people.phone.find` 0.25 → 0.49, accepted only when the before and after usd match exactly, both basis `routed_worst_sibling`, same unit. Every other routed move still throws. Not on the NEVER-TOUCH list; Gate 2 may reject it, in which case the alternative is to drop the phone entry (and phone stays at its old price, which is a loss).

## Stamp-only re-pins (revision 12 → 13, no number moved)

The five money fixtures (`dt09-money-unchanged` + its fixture, `golden-quote-parity`, `flags-off-byte-identical`, `stage3-flags-off`) and the x-replies pins move only `pricedUnder 12 → 13`. Proof, the revert test: with `price_sync.json`, `catalog.ts` and the registry set back to main and ONLY the stamp (file revision, `CATALOG_PRICE_REV`, sha) at 13, the digests written equal the pinned ones; for the fixtures with plain numbers, the old numbers pass with only the stamp changed. OWNER APPROVAL as rev 12 (D-0719 + D-0781); no assertion loosened, deleted or skipped.

## Tests

- NEW `tests/ops-treg-price-rev13.test.ts` (60 tests): A1-T1 sold ids, A1-T2 phone, A1-T3 cap and header (employees: no cap, asserted so nobody believes it is capped), A1-T4 validator and `SYNC_BOUNDS` (asserted by the test itself) and shape, A1-T5 re-quote (including an employees-stage card, which re-quotes through the `catalog.ts` correction's `sinceRev`, a different path from the sync `sinceRev`, and `treg.people.phone.find`), A1-T6 routed, A1-T7 registry (pinned sha256 of main's registry with the 3 rows put back), A1-T8 counter-cases (pinned digests of the 844 other entries and the 19 other corrections; no other price moves), A1-T9 the CI check script (passes on the real data, refuses phone at 0.45, passes with no phone entry).
- The test does not call `git`: every "main's" comparison is a pinned digest, so a shallow CI clone can run it.
- Mutants A1-M1..M7 (and three extra: employees left at 0.0198, employees `sinceRev` dropped, and M10 the check script's allow-list loosened to accept any routed move, caught by A1-T9) were each red against the named tests, then reverted: M1 one id left at 0.0198; M2 phone left at 0.198 / 0.49 set on another id; M3 cap missing or 1.0; M4 `sinceRev` dropped; M5 employees written to the sync file (the validator refuses: pinned); M6 registry not regenerated; M7 an entry switched to unit `result` without rows (the validator refuses); M8 employees price left at 0.0198; M9 employees `sinceRev` dropped.

## Residuals and backlog

- R1: prices come from TREG's public metadata, not a paid proof (8.4). The Findymail pricing page answered 403 to our client: the credit-plan reading is an inference (unverified).
- R2 (P2-4, watch item): Akta "always fits" is unproven.
- R3 (P2-5): `findymail.search.domain` bills per verified email, our unit is per call. A call is bounded only by the registry's `max_rows_per_call: 5` (`data/capabilities/registry.json`), so up to 5 × 0.049 = 0.245 of TREG cost against 269.5 points (0.49 USD-equivalent): no loss at 5, but nothing but that limit bounds it. Suggest the CTO read the largest `cost_usd` of the 52 historical domain calls. Backlog: a per-email declared unit.
- R4 (P2-6): the employees cap gap. No `bill` on a declared correction; worst case 3 persons × 0.049 against 3 × 269.5 points. BACKLOG: unpin employees (move it to the sync file with `bill.rows` on `count`) or let a correction carry `bill` (Tier A code).
- R5 (P2-7): `findymail.search.reverse-email` with `with_profile=true` costs TREG 2 credits (0.098). Our header is 0.0588, so TREG refuses that call for free (402): an availability limit on that option only, never a loss. Record for the OPS reader; fix is a rows or hold change (A2).
- R6: A2 hardening (cap on the hold-above-estimate ids, `akta.companies.reviews` block, `exa.web.search.deep` cap) and the icypeas NOT_FOUND settlement question stay on the backlog.

## Rollback

Roll FORWARD with a revision-14 data PR restoring the old numbers (same template, plus the one `catalog.ts` row). A plain revert would put the file back to revision 12 while unapproved cards already stamped 13 would no longer re-quote.

## Out of scope

`billRows.ts` / `priceSyncFile.ts` changes; a per-email unit; an employees cap; the Q1-Q4 phases (they wait for Megz's cards).
