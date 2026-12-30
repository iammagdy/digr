# OPS-TREG-price-rev17 (Tier A, price lowering, variant A, D-0838 / D-0842 / D-0975)

Revision 17 of the TREG price sync. It lowers the prices TREG lowered: firecrawl, Context.dev resale (`branddev.*`) and FindyMail. Plan: `DT-20261230-PRICE-REV17/PLAN.md` v2, frozen (sha 0bf87f72…). Built on main `2ae3b0f3`.

## Gate of the day

Gate v2 (`rev17-gate-check.v2.sh`, sha d84b8c94…), run by CTO on 2026-12-30 about 01:09Z (reported by CTO, not run by the author): **EXIT: A** (other=ok, findymail=ok). The FindyMail window closes at 13:00Z; the gate runs again after that and just before the merge. If it is not A then, this revision must not merge as it is.

## Change

- `data/treg/price_sync.json` revision 16 → 17, **855 → 870 entries** (15 new, the rest rewritten in place), sha `e58d1751e508dc62c45969e60ca9db765e9ce03ff0c06fd4aa9cb93f9ecfd4e9`.
- `src/lib/treg/priceRev.ts`: `CATALOG_PRICE_REV` 17 and the matching `PRICE_SYNC_SHA256`.
- `src/lib/treg/catalog.ts`: the one inline row `findymail.search.employees` (pinned id), 0.049 → 0.0198, `sinceRev 17`.
- `scripts/capabilities/check-price-sync.ts`: the derived-move allow-list is `treg.web.map` 0.005 → 0.002 only; the rev13 `treg.people.phone.find` entry is removed (it no longer moves).
- `data/capabilities/registry.json`: regenerated; 12 rows move.

NOT edited: the gateways, `bounds.ts`, the pricing code, settlement and ledger, `priceSync.ts`, any migration, any NEVER-TOUCH file, the direct-key constants.

## TREG basis

| group | TREG credit or price | ids | our price per call or page (USD) |
|---|---|---|---|
| firecrawl | credit 0.005 → 0.001 | 5 (`crawl`, `batch-scrape`, `search`, `scrape`, `map`) | follows the new credit; crawl and batch-scrape keep the 10-page hold (0.01) |
| `branddev.*` (Context.dev resale) | credit 0.002534 → 0.002 | 17 | 0.02534 → 0.02, `web.map` 0.002534 → 0.002, `web.crawl` per page 0.02534 → 0.02 |
| FindyMail | back to the pre-revision-13 rate | 7 + employees | 0.049 → 0.0198, phone 0.49 → 0.198 |
| routed `treg.web.map` | worst sibling moved | 1 | 0.005 → 0.002 |
| routed `treg.people.phone.find` | worst sibling moved | 1 | 0.49 → 0.25 |

All lowered ids carry `since 2026-12-30` and `sinceRev 17`.

## Customer effect

- `/services` rows: 10 move at a 600-point job cap, 8 at 25,000. All go down. Names, explanations and order do not change.

| row | before (max points / per item) | after |
|---|---|---|
| web crawl (40602a3, cap 600 only) | 429 / 35.7 | 215 / 14.3 |
| web list of pages (24af058) | 429 / 35.7 | 140 / 6.8 |
| company technologies (d704c92) | 422 / 35 | 358 / 28.6 |
| linked identities (595c730, cap 600 only) | 422 / 35 | 358 / 28.6 |
| 7caebd2, fa8bacb, 0ccc1d0, b354fe4 | 253 / 18.1 | 215 / 14.3 |
| fonts (c87d6d1) | 163 / 9.1 | 143 / 7.2 |
| screenshot (2fa0e02) | 90 / 1.8 | 86 / 1.4 |

- Unapproved cards priced under revision 16 or older that use a lowered id are priced again at approval (no money call). Approved cards keep their price.
- Web-map source ranking: `firecrawl.web.map` and `treg.web.map` move into the first three, behind `anyapi.web.map` (first place does not change).

## Decisions (as in the plan)

- **D1 fall bound.** firecrawl (-80%) and FindyMail (-59.6%) fall by more than the sync tool's 50% bound. This is a hand revision; `SYNC_BOUNDS` is unchanged and the new test names these ids as exceptions.
- **D2** the 13 `branddev.brand.*` ids are included.
- **D3 residual:** at 0.0198 with cap 1.2 the reverse-email header is 0.02376, so a `with_profile=true` call (0.0396) is refused for free (402). This is the behaviour before revision 13. Accepting it would under-charge.
- **D4** the employees price moves by its inline row in `catalog.ts`.

## Residual: no re-quote for `treg.people.phone.find`

The id returns to 0.25, which equals the baseline price, so the since-set has no entry for it. A card stored at the dearer 0.49 (revisions 13 to 16) keeps its shown price. It is not under-charged; it is not offered the lower price unless another id in it moved.

## Separate item for Megz

The direct-key costs of Context.dev and Firecrawl (`CONTEXTDEV_USD_PER_CREDIT`, `FIRECRAWL_USD_PER_CREDIT`, `web-sources.json`) are what our own plans cost. A TREG price drop does not change them. Not touched here.

## Tests

- New: `tests/ops-treg-price-rev17.test.ts` (133 cases; red on main: 120 fail, 13 "unchanged" guards pass).
- Stamp, digest and count re-pins (price rev 16 → 17, entries 855 → 870, "every other row" digests that now leave out the revision-17 ids).
- Price-state re-pins (the FindyMail amounts go back to their pre-revision-13 values): `dt-0119-01-estimate-card` (12 → 13 sources), `dt-0119-11-attempts`, `-prices`, `-scale`, `-header-money`, `ops-treg-price-rev13`. The revision-13 header-money meanings stay on a test-local 0.049 catalog.
- Listed-price re-pins: `phase2-provider-readiness` (0.02534 → 0.02), `dt-20261216-treg-repricing` (routed move is now `treg.web.map`; web-map ranking), `r6-requote-scope` (revision-17 set), the two `/services` digests (D-0943).
- `mixed-items-child-item` snapshot: two stamps and four FindyMail price lines in the planner text.
- Control proof: a checkout of main with only the stamps moved to 17 writes `flags-off-digests.json` and `stage3-flags-off.json` byte-identical to this branch.

## Unverified

- TREG's real debit per call settles on usage; the published basis is the only cost evidence.
- Variant B was not built or run here.
- `with_profile` availability for reverse-email.
- `tests/sql/trial-sample-compiled.local-pg.test.ts` and the full suite run in CI only.

## Rollback

Before the merge: close the PR. After it is live: **roll forward** with revision 18 (restore the old prices with `sinceRev 18`). Do not plainly revert: that would lower `CATALOG_PRICE_REV`, so a card priced under 17 at the lower price would not be priced again and could be approved below the restored price. This is stricter than the plan's section 14 ("revert the PR"). There is no database or ledger change to undo.
