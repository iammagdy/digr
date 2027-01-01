# OPS-TREG-price-rev19 (Tier A, price correction, DT-20261230-TREG-DRIFT)

Revision 19 of the TREG price sync. It declares TREG's own billing rule on 20 tools we sell, seals the row size on 21 more, and stops counting retired tools in three routed prices.

Frozen text: `PLAN.v2.md` (sha e2c33997), `CTO-RULINGS-v2.md`, `CTO-RULINGS-v3.md`, `G1-r2.md` (sha ae8d1874) sections 5 and 6. Built on main `27ec33b6` (PR 983, 986, 987, 988 and 989 are on it), then rebased on `3459cfc1` (PR 990). This file holds no result of a production check: CTO runs those.

## Ship-day read (release condition 3)

Read 2026-12-31, TREG public pages only, no key, no tool call: 45 ids compared on price, fee, block and maximum, 0 differences; 51 of 51 retired ids still retired. If the merge happens on a later day, read them again.

## Change

- `data/treg/price_sync.json` revision 18 → 19, **935 → 956 entries** (20 replaced, 21 new, 51 marked `retired`), sha `e493ea14433151da1fdb2e2b3dbd0b3ea32166b2065e5154a59d4a898ed6dc0d`.
- `data/treg/endpoint_metadata_overlay.json`: a declared `limit` input (1 to 100) on the two LeadMagic ad searches.
- `src/lib/treg/priceRev.ts`: `CATALOG_PRICE_REV` 19 and the sha.
- `src/lib/treg/billRows.ts`: row key `floor: false` (send the size, do not use it as the quote floor); a large call fee is accepted for counted lists.
- `src/lib/modelPlanner/pricing.ts` and `src/lib/agentMission/catalogPriceGuard.ts`: a tool TREG retired is no longer counted in a routed price.
- `src/lib/treg/priceSyncFile.ts`, `catalog.ts`: the `retired` mark, and a `sinceRev` check that now also covers withdrawal-only entries.
- `src/lib/agentMission/capabilities/providerDrift.ts`: reads a schema-wrapped input by its real field names (nightly drift and price sync only).
- `scripts/capabilities/sync-prices.ts`: a blocked tool no longer reports `hold_above_estimate` (report only).
- `scripts/capabilities/check-price-sync.ts`: three routed moves added to the declared list.

NOT edited: `price.ts`, `finalPrice.ts`, `holdLimit.ts`, `budget.ts`, `approval.ts`, `agent/src/gateway.ts`, settlement and ledger, any migration, any flag, any package.

## Customer effect

Real one-step customer card, built by `assemblePlan`, main before and after revision 19. Each cell: points charged at most (points held). Columns: rows asked / rows per page of the sample. (Corrected after release: the first version of this table showed raw provider estimates, not card points.)

| Tool | 1 / 1 | 10 / 10 | 100 / 10 | 100 / 100 |
|---|---|---|---|---|
| dataforseo.x.ai-optimization-ai-keyword-data-keywords-search-volume-live | 145 (167) > 144 (166) | 145 (167) > 151 (173) | 801 (921) > 858 (987) | 145 (167) > 215 (247) |
| dataforseo.x.backlinks-bulk-pages-summary-live | 244 (281) > 244 (280) | 244 (281) > 246 (283) | 1793 (2062) > 1814 (2086) | 244 (281) > 269 (310) |
| dataforseo.x.backlinks-bulk-referring-domains-live | 246 (283) > 244 (280) | 246 (283) > 246 (283) | 1814 (2086) > 1814 (2086) | 246 (283) > 269 (310) |
| dataforseo.x.backlinks-bulk-spam-score-live | 246 (283) > 244 (280) | 246 (283) > 246 (283) | 1814 (2086) > 1814 (2086) | 246 (283) > 269 (310) |
| dataforseo.x.backlinks-domain-intersection-live | 245 (282) > 244 (280) | 245 (282) > 246 (283) | 1801 (2071) > 1814 (2086) | 245 (282) > 269 (310) |
| dataforseo.x.backlinks-domain-pages-summary-live | 245 (281) > 244 (280) | 245 (281) > 246 (283) | 1798 (2068) > 1814 (2086) | 245 (281) > 269 (310) |
| dataforseo.x.backlinks-page-intersection-live | 245 (282) > 244 (280) | 245 (282) > 246 (283) | 1801 (2071) > 1814 (2086) | 245 (282) > 269 (310) |
| dataforseo.x.business-data-google-reviews-task-post | 99 (114) > 77 (89) | 99 (114) > 77 (89) | 340 (391) > 126 (144) | 99 (114) > 126 (144) |
| dataforseo.x.business-data-trustpilot-reviews-task-post | 83 (95) > 77 (89) | 83 (95) > 77 (89) | 179 (206) > 126 (144) | 83 (95) > 99 (114) |
| dataforseo.x.dataforseo-labs-amazon-bulk-search-volume-live | 160 (184) > 159 (182) | 160 (184) > 166 (191) | 956 (1099) > 1016 (1168) | 160 (184) > 244 (280) |
| dataforseo.x.dataforseo-labs-amazon-related-keywords-live | 162 (186) > 159 (182) | 162 (186) > 166 (191) | 973 (1119) > 1016 (1168) | 162 (186) > 244 (280) |
| dataforseo.x.dataforseo-labs-google-bulk-keyword-difficulty-live | 160 (184) > 159 (182) | 160 (184) > 166 (191) | 956 (1099) > 1016 (1168) | 160 (184) > 244 (280) |
| dataforseo.x.dataforseo-labs-google-bulk-traffic-estimation-live | 160 (184) > 159 (182) | 160 (184) > 166 (191) | 956 (1099) > 1016 (1168) | 160 (184) > 244 (280) |
| dataforseo.x.dataforseo-labs-google-historical-bulk-traffic-estimation-live | 956 (1099) > 939 (1079) | 956 (1099) > 1016 (1168) | 8909 (10246) > 9510 (10936) | 956 (1099) > 1788 (2056) |
| dataforseo.x.dataforseo-labs-google-historical-keyword-data-live | 159 (182) > 159 (182) | 159 (182) > 166 (191) | 939 (1079) > 1016 (1168) | 159 (182) > 244 (280) |
| dataforseo.x.dataforseo-labs-google-keyword-overview-live | 244 (281) > 159 (182) | 244 (281) > 166 (191) | 1797 (2066) > 1016 (1168) | 244 (281) > 244 (280) |
| dataforseo.x.dataforseo-labs-google-keywords-for-app-live | 166 (191) > 159 (182) | 166 (191) > 166 (191) | 1016 (1168) > 1016 (1168) | 166 (191) > 244 (280) |
| dataforseo.x.dataforseo-labs-google-search-intent-live | 161 (185) > 159 (182) | 161 (185) > 166 (191) | 964 (1109) > 1016 (1168) | 161 (185) > 244 (280) |
| dataforseo.x.keywords-data-clickstream-data-bulk-search-volume-live | 160 (184) > 159 (182) | 160 (184) > 166 (191) | 956 (1099) > 1016 (1168) | 160 (184) > 244 (280) |
| hunter.x.multi-domain-search-reveal | 247 (284) > 247 (284) | 247 (284) > 1824 (2097) | 1824 (2097) > 17589 (20228) | 247 (284) > 17589 (20228) |
| treg.linkedin.post.comments | 283 (325) > 101 (116) | 283 (325) > 101 (116) | 2183 (2510) > 358 (412) | 283 (325) > 101 (116) |
| treg.linkedin.post.reactions | 283 (325) > 101 (116) | 283 (325) > 101 (116) | 2183 (2510) > 358 (412) | 283 (325) > 101 (116) |
| treg.tiktok.search.users | 178 (204) > 85 (98) | 178 (204) > 85 (98) | 1127 (1296) > 206 (237) | 178 (204) > 85 (98) |

Seven `/services` rows move (none added or removed), under AI search, Google, LinkedIn, TikTok and Amazon:

| Row | Points shown | Per item |
|---|---|---|
| LinkedIn post comments, post reactions | 283 → 101 | 21.1 → 2.9 |
| TikTok user search by keyword | 178 → 81 | 10.5 → 0.86 |
| AI search volume | 145 → 144 | 7.3 → 7.1 |
| Google keyword extraction and keyword results (`a146132`, with the job cap at 600; with no cap the row does not move) | 244 → 166 | 17.3 → 8.6 |
| Amazon keyword volume | 160 → 159 | 8.8 → 8.6 |
| Related keywords | 162 → 159 | 9 → 8.6 |

- Quotes of the 21 sized tools are the same at 1, 10, 100 and 1000 rows.
- Three routed prices go down: LinkedIn post comments and reactions 0.02952 → 0.004, TikTok user search 0.01476 → 0.00188 (their dearest source is retired).
- Accepted: a routed waterfall that pays for a miss first can cost a little over the new declared price (post reactions 0.0055 against 0.004).

## The owner card must say (D-0838)

1. The price table above, and that large requests now cost more (Hunter, 10 handles: 247 → 1824 points).
2. **A sized tool called with no size now returns 10 rows, where TREG's default gave 100 (1000 for `get-rules` and `get-activity-subscriptions`).**
3. The loss note kept in the CTO's task file.
4. The three routed moves.

## Release conditions (merge only when all hold)

1. The three changes (and held-card-guard, D1) are on `main` and deployed; this branch is cut from that `main`, and revision, entry count, sha and every "old" digest are read from it.
2. Gate 1 round 2 GREEN before code; then Gate 2 GREEN, QA PASS and CI green on the same head.
3. Ship-day read (D4): price, fee, block and maximum of the 45 ids equal `evidence/pages/`, and the 51 are still retired. Otherwise stop and report.
4. Read-only production query right before the merge: approved and unfinished missions naming any of the **41 ids** (the 20 A and the 21 B; CTO ruling 3) is 0 (D2). Unapproved cards on A ids and the 3 parents need nothing: approval prices them again.
5. Owner merge card (D-0838) with the table of 4.1, the large-request rise and the no-size sentence.
6. Nobody runs `sync-prices --apply` (D-0983).
7. After both apps are live, and again after any rollback, one read-only production count: missions not finished, `pricedUnder` = 19, naming any of the 20 A ids, whose count was edited while the web ran the previous release. If the edit time cannot be read, count all of them made in that window. It must be 0; otherwise CTO decides before the customer approves.

Order of release: agent first, web build started at the moment of the merge (the merge starts the agent deploy by itself, so web first is not possible). CTO counts condition 7.

## Rollback

Order: agent first, then web, both always.

- Code or data fault: web and agent go back together to the previous release. The old code refuses the new `floor` key, so code and data never move apart, and never one app alone.
- Cards priced under revision 19 and not approved keep their price after such a rollback (the old code does not re-quote a newer card). Revision 20 (the roll-forward) carries `sinceRev: 20` on all 20 A ids and on every id it restores, so each card made or edited under 19 is priced again.
- Wrong price on an id: revision 20, never a plain revert of the data file (D-1011).

## Digests (old / revision 19 undone / new)

First 16 characters of each value.

**Data digests.** The test pins stay at the old value and pass with revision 19 undone in memory, so undone = old. New = the value the same test computes with the undo switched off (scratch copy, not committed). For the price file itself, undone is byte-identical to main.

| Digest | Old = undone | New |
|---|---|---|
| price_sync.json sha256 (the PRICE_SYNC_SHA256 pin) | `2a483679c2fa7b7c` | `e493ea14433151da` |
| no-minimum-2: non-listed rows, pin 1 | `0ff48c2aa07d1005` | `788db7b770c79c57` |
| no-minimum-2: non-listed rows, pin 2 | `c0346a95a2aedcfd` | `90b5b4d5b7f66405` |
| personal-data listing P5: existing rows | `94bcb02ab1c87917` | `563a6113d538d576` |
| rev12: other entries | `07825ea8fb74c316` | `d40b699e433093bd` |
| rev13 and rev14: other entries | `182a500b77930ee6` | `f6387a959d13dd81` |
| rev15: entries outside 22+4 | `c62b924178333559` | `ae3bf7477b893930` |
| rev16, rev17, rev18, retired41: whole file, later changes undone | `2f2224ab787b83af` | `7d3d594b357e9940` |
| retired41 W3 (its own serialization) | `2f2224ab787b83af` | `013bb02a7e4a562c` |
| rev16: 851 other entries | `802b2b19b954dc0c` | `08753edf13b6da8a` |
| rev16: endpoints cost and inputs | `bdb982a8f910fdc4` | `ee50d2ac27202ecf` |
| rev16: /services replay | `84a5fdc018a795c6` | `f63d0144ca6684a2` |
| rev17: price_sync entries | `2ce0757c5ec8dc76` | `d1ac78ffd4e4f6cb` |
| rev17: endpoint cost and inputs | `2f499ed1fb75fa27` | `e4c12a9e7e3149ef` |
| rev17: unit cost and /services, cap 25,000 | `db64455cfc8a9d23` | `9011604325a23162` |
| rev17: unit cost and /services, cap 600 | `fa22a1ba18541f79` | `b2776e689a2cbf8b` |
| rev18: 870 other entries | `befec3e6c14c0b0c` | `d5170a873cfb3a72` |
| rev18: cost and inputs outside the 25 | `c49d1c58360c5bba` | `8f6f5e7339826b1f` |
| rev18: estimates | `a1ead0b8299935f2` | `a8279672f6ffa10f` |
| rev18: /services cap 600, pin 1 | `651ffd0ea4ca8c15` | `7a23150be7460438` |
| rev18: /services cap 600, pin 2 | `80d003196169191d` | `446245f400b699a1` |
| rev18: /services cap 25,000, pin 1 | `ee7ba2a50fb459ad` | `38e70d6358d2ac6c` |
| rev18: /services cap 25,000, pin 2 | `0f75b8674385147c` | `230ff06c1202309c` |
| r6 email reverse price: non-Sixtyfour cost and inputs | `3b211f9f7dc19571` | `ca2ab3fc97f982b2` |

**Stamp-only digests** (they carry the revision number, so the pin moves). Proof: main's code and data plus only the stamp 19 passes all 11 files with the new values (113 of 113 tests), so nothing else moved them.

| Digest | Old | New |
|---|---|---|
| flags-off mission, case 1 | `0ebfc03bbaf05960` | `39095652950d96de` |
| flags-off mission g4_live_world | `3414a68d597288b2` | `2e20fdb1b916cadd` |
| flags-off mission g4_full_world | `ca3cc37918673822` | `c7004bedbad939b8` |
| flags-off mission g1 | `499a921d1e3cd6ca` | `4b397a37caf09b84` |
| flags-off mission g2 | `bc7346ebc5ce3630` | `baadcbe9788794c7` |
| stage3 flags-off plan (2 cases) | `5544c0c3b48a1efd` | `6fca6853992b0e3f` |
| stage3 flags-off plan (1 case) | `638eaa52b4212a6c` | `07f87d0279aafb1f` |

The other changed fixtures and inline pins (quote parity, people offer, trial sample, money-unchanged, mixed items, X replies) change only `pricedUnder` 18 to 19; the same control run covers them.

## Planner list order (seen on the ship day, not a price)

- Source ranking: 5 groups change order, no first place changes.
- Planner candidate lists: 7 groups change order, 1 first place changes. In `google.maps.posts` the Google reviews task moves ahead of the Google Ads advertisers task.
- Cause: the list sorts by reliability, then by `unitCost`, which for a per-row price is the price of one row. That rule is unchanged and already applies to every per-row entry. Here the reviews task now reads 0.000075 USD (one review), although a default call buys 10 reviews (0.00075 USD). Holds and card prices use the whole bill, not this number.

## Known limits

- Amazon related keywords (`dataforseo.x.dataforseo-labs-amazon-related-keywords-live`) delivers 10 of 30 rows asked until DT-20261231-size-not-cursor is live. The customer pays only for what arrives.

## Backlog (not part of this change)

- The engine should write min(planned, maximum) as the size for `floor: false` rows (P1-1 of round 1).
- A list longer than the maximum is estimated at the maximum but sent whole, `requestCap.ts` (exists today).
- `exploration.ts` estimates a counted list by its limit, not its length (read, not run).

## Not checked

Production (approved, not-run cards; margins per point). TREG's native routed response body. Hunter's real bill for a handle without an email. A failed call that TREG retries. `next build`. The full test suite (CI runs it).
