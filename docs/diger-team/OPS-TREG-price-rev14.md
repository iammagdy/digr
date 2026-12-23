# OPS-TREG-price-rev14 (PART 2, Tier A, provider price update, D-0785 / D-0787 / D-0788)

Revision 14 of the TREG price sync, **stacked on PR #949 (revision 13, Findymail A1)**: #949 is a prerequisite and must be merged first (or this branch is rebased onto `main` once it is). It is the code of PART 2 of `DT-20261222-PRICE-REV13/PLAN.md` (section 14). No paid call was made (DIGER-TRUTH 8.4), no production access.
Plan HoCR Gate 1 r1: GREEN (0 P0, 1 P1, 6 P2), all folded below. Owner rulings: D-0787 (Q17 revision 14 stacked on #949; Q21 the stamp-only re-pin of the four money fixtures is accepted narrowly).

Change: `data/treg/price_sync.json` revision 13 → 14, **855 entries** (851 + 4 new; the DFS entry is edited in place); `src/lib/treg/priceRev.ts` `CATALOG_PRICE_REV` 14 with the matching `PRICE_SYNC_SHA256`; `data/capabilities/registry.json` regenerated (2 rows).
NOT edited: `billRows.ts`, `priceSyncFile.ts`, `gateway.ts`, `bounds.ts` (`MAX_SINGLE_OPERATION_USD` stays 1), `pricing.ts`, `missionPricing.ts`, `catalog.ts`, `scripts/capabilities/check-price-sync.ts` (it passes as it is), any migration. SerpAPI: **zero change** (Q1).

## The edit

| id | was | now | header = ceil(1.2 × usd) | customer points a call (usd × 5500) | `sinceRev` |
|---|---|---|---|---|---|
| `akta.companies.enrich` (Q2) | 0.875, no cap | 0.875, **cap 1.2 only** (since 2026-12-23) | 1.05 with 5 USD left, 1.0 with 1 USD left | 4812.5 (unchanged) | none (cap-only: no card is re-quoted) |
| `dataforseo.google.serp.organic` (Q3) | 0.002 | **0.004**, cap 1.2 | 0.0048 | 22 (was 11) | 14 |
| `leadsforge.people.search`, `leadsforge.people.search.count`, `leadsforge.companies.lookalike.preview` | 0 (free) | **0.0245** a call, cap 1.2 | 0.0294 | 134.75 (was 0) | 14 |

Every entry: unit `call`, `bill: { request_cap_x: 1.2 }` only, `since` 2026-12-23. The 10× markup stays (usd × 5500 points: 0.0245 → 134.75 points = 0.245 USD-equivalent). An unapproved card priced under revision 13 on one of the four `sinceRev` 14 ids is re-quoted at approval; an approved card keeps its price.

## Derived effects (each is a real effect of the price, not a test artefact)

- **Services page row «شركات مشابهة لشركة أو نطاق نموذجي» (`be4e581`, lookalike preview): `bound` n 6 / r 5.5 → `estimate` n 422 / r 35** in a production-like world (W4b in `dt-20261203-treg-ce-v2-withdraw`; the 3 leadsforge entries removed from a temp copy of the sync file is the "before" world). W4 itself compares the older test world (17 withdrawn CompanyEnrich ids restored: estimate 422 / 350.4 → 422 / 35) and now excludes that one row by its exact slug with assertions on both sides, plus the other rows byte-identical. This one row is customer-visible (the displayed per-item rate), named for the CTO.
- **Free-route page (`dt-20261204-free-route-price-page`).** routes 2467 → 2473, free 44 → 43, outside-band 199 → 200, kinds `{bound: 43, estimate: 962, …}`. The old pins pass on the pre-revision-14 world (a temp copy with the old catalog, 35/35), so the move is only the 3 leadsforge entries.
- **Listing digests** (`dt-20261204-no-minimum-2-catalog`, `dt-20261204-personal-data-listing`) move only because those rows' page quotes moved.
- **`fx-cat-pricing` floor 186 → 183** (explicit lowering by the 3 re-based ids; one comment line). `dt-20261203-no-minimum-fix1` now uses `quickenrich.people.search` as its free person-search example (leadsforge is no longer free).
- **Request-cap worker (`dt-20261219-request-cap-worker-estimate`):** capped entries 740 → 744 (+Akta, +3 leadsforge; DFS already had a cap), checked requests 1852 → 1862; the mismatch list stays empty.
- **Registry:** 2 rows move (DFS `usd` 0.002 → 0.004, `usd_per_row` 0.0004 → 0.0008; `leadsforge.people.search` `usd` 0 → 0.0245, `usd_per_row` null → 0.001225). The 12 serpapi rows are the #949 head's byte for byte.
- `check-price-sync.ts data/treg` passes (no routed estimate moves; `treg.companies.similar` stays 0.049).

## Stamp-only re-pins of the four money fixtures (Q21, D-0787: accepted narrowly)

`dt09-money-unchanged` (+ `dt09-money-before.json`), `golden-quote-parity` (+ `golden-quote-parity-baseline.json`), `flags-off-byte-identical` (+ `flags-off-digests.json`), `stage3-flags-off` (+ `stage3-flags-off.json`).
Field-diff proof (`git diff`): the fixtures change in exactly two kinds of line, `"pricedUnder": 13` → `14` (6 + 19 + 3 + 5 sets in the money fixtures and snapshot) and the 8 stamp-bearing digest lines (5 mission digests in `flags-off-digests.json`, 3 plan digests in `stage3-flags-off.json`). No quote number, points, rows or price moved.
Control run: in a separate worktree at the #949 head with ONLY the revision (14) and the sha changed (all entries unchanged, the 5 PART 2 entries absent), the five suites (`dt09-money-unchanged`, `golden-quote-parity`, `flags-off-byte-identical`, `stage3-flags-off`, `mixed-items-child-item.counter`) pass 31/31 against these re-pinned fixtures, so the digests are the stamp alone. Any non-stamp change in these four would have stopped the work: none appeared. OWNER APPROVAL: D-0787.
Other stamp-only re-pins (`pricedUnder` or the revision stamp 13 → 14): the x-replies suites, `dt-20261219-r6-people-offer.golden.json`, `trial-compiled-x-500.golden.json`, the `mixed-items-child-item.counter` snapshot, and the revision/stamp comments of the older price suites, each marked `OPS-TREG-price-rev14`.

## Tests

- NEW `tests/ops-treg-price-rev14.test.ts` (34 tests): R14-T1 shape (the 5 entries exact), T2 byte guard (pinned digest of the 843 other entries, no `git`), T3 Akta (**our-side admission** only), T4 DFS, T5 leadsforge (not free, type still "free", header 0.0294 at pool 1 or 5 and 1 to 4 attempts, free siblings stay free), T6 SerpAPI untouched (**literals**: 57 ids each `{unit call, usd 0.015, no bill}` in the loaded catalog AND the baseline, 0 serpapi sync entries, 0 serpapi corrections, the 12 registry rows by digest, the 13 routed ids unchanged), T7 registry.
- Mutants, each red against the named tests and then reverted: M1 a serpapi sync entry (T1, T2, T6); **M1b a serpapi price moved through `catalog.ts` corrections (T6)**; M2 Akta 1.225; M3 Akta cap missing or 1.0; M4 Akta given a `sinceRev`; M5 DFS left at 0.002 or `sinceRev` dropped; M6 a leadsforge id left at 0 (the validator refuses at load) or missing; M7 a cap removed; M8 revision left at 13 (refused at load); M9 registry not regenerated; M10 a stray entry changed.
- The stamp, count and digest pins of the older suites moved by exactly the amounts above, each with a `CHANGED` comment. No existing assertion was loosened beyond them.

## Residuals and backlog

- **R1 (HoCR P1-1): Akta.** Our side admits a standard Akta call (header 1.05 at 5 USD left, 1.0 at 1 USD left; a standard 0.825 call fits). This does NOT show that TREG accepts it: TREG may size the Akta hold at 1.225, above the 1.05 header, and refuse EVERY Akta call for free (402: no loss, but no availability). The Q2 price and cap are not changed here. The CTO decides about a one-line Megz notice; QA verifies at 0 USD whether a hold above the header appears.
- **R2 (HoCR P2-6): DFS availability.** `dataforseo.google.serp.organic` at depth above 10 (priced per started 10 results) or with advanced operators (×5) is refused for free at header 0.0048. Availability only, never a loss.
- **R3 (HoCR P2-2, BACKLOG): leadsforge `cost.type` stays "free"** (the sync rewrites only unit, usd, hold and bill: `priceSyncFile.ts`). T5 asserts `isDocumentedFreeEndpoint` is false because usd is 0.0245. Next to the stale registry `billedOnFailure: false` for the leadsforge row (the cost-drift report will flag `empty_billed`); a data or `priceSyncFile.ts` change is a later Tier A order.
- **R4:** unverified: TREG's holds for 0.0245 and 0.004 at call time; the leadsforge monthly free allowance; Akta account tier and what an omitted `sections` returns (enterprise sections above 1.05 are refused free). Prices come from the provider report, not a paid proof.
- Plan 13.1 claim "we charge the same 134.75 for an empty reply" is **unverified**; the protection is the job budget, the header reserved against approved money (`gateway.ts`) and the 10× markup.

## Rollback

Roll FORWARD with revision 15: Akta without the cap, DFS 0.002, leadsforge back to usd 0 only if the provider returns to free. A plain revert would put the file back to revision 13 while unapproved cards stamped 14 would no longer re-quote.

## Out of scope

Q4; any `billRows.ts` / `priceSyncFile.ts` / `catalog.ts` change; the SerpAPI price; a TREG call; the Megz notice text (CTO).
