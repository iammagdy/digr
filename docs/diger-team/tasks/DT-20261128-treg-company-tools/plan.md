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
