# OPS-TREG-price-rev20 (Tier A, price update, DT-20270101-PRICE-REV20)

Revision 20 of the TREG price sync. TREG lowered the published price of its 26 PredictLeads tools; we quote and charge from today's price.

Built on main `125cb3b7`. This file holds no result of a production check: CTO runs those.

## Public price read

Two reads on two days (TREG public pages only, no key, no tool call) gave the same prices. Read them again on the day of the merge.

| Tools | Billed per | Was | Now |
|---|---|---|---|
| 24 PredictLeads ids | call or record | 0.04 USD | 0.02 USD |
| `predictleads.technologies.list` | record | 0.12 USD | 0.06 USD |
| `predictleads.technologies.detail` | call | 0.12 USD | 0.06 USD |

`technologies.detail`: the raw catalog snapshot says 0.04, but revision 7 already priced it at 0.12. Against what we charge today the new 0.06 is a drop, not a rise.

## Change

- `data/treg/price_sync.json` revision 19 → 20, **956 → 971 entries**: 11 replaced, 15 new, all `sinceRev: 20`, sha `9a9efb129ab1779aa343f0467971f32586cf3676d4c1df8f70f24af2661436b5`.
- `src/lib/treg/priceRev.ts`: `CATALOG_PRICE_REV` 20 and the sha.
- `data/capabilities/registry.json`: regenerated, 4 rows move.
- `scripts/capabilities/check-price-sync.ts`: two routed moves added to the declared list.
- `docs/diger-team/OPS-TREG-price-rev19.md`: the card table now shows real card points.

No pricing, money, approval, settlement or gateway code is edited. No migration, flag or package.

## Customer effect

No number goes up. Real one-step card, built by `assemblePlan`, main before and after. Each cell: points charged at most (points held). Columns: rows asked / rows per page of the sample.

| Tools | 1 / 1 | 10 / 10 | 100 / 10 | 100 / 100 |
|---|---|---|---|---|
| 15 tools billed per call, 0.04 → 0.02 (1) | 358 (412) > 215 (247) | 358 (412) > 215 (247) | 2932 (3372) > 1502 (1727) | 358 (412) > 215 (247) |
| 9 tools billed per record, 0.04 → 0.02 (2) | 2932 (3372) > 1502 (1727) | 2932 (3372) > 1502 (1727) | 28672 (32973) > 14372 (16528) | 28672 (32973) > 14372 (16528) |
| `technologies.detail` (call) | 930 (1069) > 501 (576) | 930 (1069) > 501 (576) | 8652 (9950) > 4362 (5016) | 930 (1069) > 501 (576) |
| `technologies.list` (record) | 8652 (9950) > 4362 (5016) | 8652 (9950) > 4362 (5016) | 85872 (98753) > 42972 (49418) | 85872 (98753) > 42972 (49418) |
| `treg.companies.jobs.search` (routed) | 358 (412) > 251 (288) | 358 (412) > 251 (288) | 2932 (3372) > 1859 (2138) | 358 (412) > 251 (288) |
| `treg.companies.news` (routed) | 358 (412) > 215 (247) | 358 (412) > 215 (247) | 2932 (3372) > 1502 (1727) | 358 (412) > 215 (247) |

Ten items are ten calls for the seven tools that return ONE item per call (`companies.enrich`, `jobs.detail`, `news.detail`, `products.detail`, `sec_filings.detail`, `technologies.detection_detail`, `technologies.detail`), so the 10 / 10 column is too low for them: ten items cost 2932 → 1502 points charged at most (3372 → 1727 held), and with `technologies.detail` 8652 → 4362 (9950 → 5016).

(1) `companies.connections`, `.enrich`, `.financing_events`, `.github_repositories`, `.job_openings`, `.news_events`, `.products`, `.sec_filings`, `.technology_detections`, `.website_evolution`, `jobs.detail`, `news.detail`, `products.detail`, `sec_filings.detail`, `technologies.detection_detail`.

(2) `companies.discover`, `companies.similar`, `financing.discover`, `jobs.discover`, `news.discover`, `portfolio_companies`, `products.discover`, `startup_platform_posts`, `technologies.users`.

- A routed price is the price of its dearest sold source: job search 0.04 → 0.025, company news 0.04 → 0.02.
- `treg.companies.similar` stays at 0.049: its dearest sold source is not a PredictLeads tool.

`/services` page: 23 rows move, all down. One row («التقنيات التي تستخدمها شركة», technologies a company uses) now shows 214 points and 14.2 per item instead of 358 and 28.6, and is an ordinary estimate: its sources are now within 15% of each other.

## Saved cards

As in revision 19.

- Made under revision 19 or older, not approved, naming any of the 26 ids or the 2 routed ids: priced again at approval, at the lower price.
- Approved: keeps its approved total and is charged for delivered rows only.

## Planner list order (not a price)

- Source ranking: 5 groups change order, 1 first place changes. In company tech stack, `predictleads.companies.technology_detections` moves ahead of `tomba.companies.tech_stack` (it is now the cheaper one).
- Planner candidate lists: no change.

## Test pins

- Old pins stay: each one is checked with revision 20 undone in memory (`tests/helpers/rev20.ts`). New values are pinned literally in `tests/dt-20270101-treg-price-rev20.test.ts`.
- Counts and stamps move with the data: 956 → 971 entries, revision 19 → 20, the data file sha.
- Unchanged-endpoint count in the undercharge sweep: 3012 → 2984, because the 28 moved ids are counted apart.
- Stamp-only digests: a copy of main with only the stamp changed (same price entries) writes the same `mission` digests (5 worlds) and `plan` digests (3 worlds), and passes the re-stamped fixtures.

| Digest | Old | New |
|---|---|---|
| mission `x_posts_300` | `39095652950d96de` | `3ee281624ff38e59` |
| mission `g4_live_world` | `2e20fdb1b916cadd` | `c17c2d0641a84917` |
| mission `g4_full_world` | `c7004bedbad939b8` | `232028c848fe1b9c` |
| mission `g1_electromechanical` | `4b397a37caf09b84` | `4476c55c63b94867` |
| mission `g2_petroleum` | `baadcbe9788794c7` | `7c5246d9430b0b91` |
| plan `g1`, `live_7539_words` | `6fca6853992b0e3f` | `4ebd31f016740bd7` |
| plan `g2` | `07f87d0279aafb1f` | `0fddcc207851e012` |

## Release conditions

1. Gate GREEN, QA PASS and CI green on the same head.
2. Public prices read again on the day of the merge. Any difference stops the merge.
3. Owner price card with the table above.
4. Nobody runs `sync-prices --apply` (D-0983).

Order of release: agent first, web build started at the moment of the merge.

## Rollback

- A wrong price or fault in the data: **a new revision forward, never a plain revert** of the data file (D-1011). It carries `sinceRev: 21` on every id it changes, so cards made under 20 are priced again.
- Web and agent always move together.

## Not checked

Production. A real provider bill at the new price. `next build`. The full test suite (CI runs it).
