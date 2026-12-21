# OPS-TREG-price-rev12 (Tier A, provider price update, D-0719 / D-0722 / D-0723)

TREG's public docs moved prices on 2026-12-21 (ProvAn run_20261221_1300 `treg_diff_summary.json`, public docs only).
Numbers were NOT re-bought: no paid call was made (DIGER-TRUTH 8.4). Plan: sha256 `15d4537f…`; HoCR Gate 1 r1 GREEN (0 P0, 0 P1, 9 P2, all folded in here).

Change: `data/treg/price_sync.json` revision 11 → 12, 846 entries (count unchanged), 17 distinct ids changed, and
`src/lib/treg/priceRev.ts` `CATALOG_PRICE_REV` 11 → 12 with the matching `PRICE_SYNC_SHA256`
(`a048a74f…72f5`). NOT edited: `billRows.ts`, `priceSyncFile.ts`, `gateway.ts`, `pricing.ts`, any migration.

## What the 43 "cost" diffs really were

| Class | Count | Verdict |
|---|---|---|
| Sellable direct id, USD per call up | 13 | repriced (below) |
| `anyapi.tiktok.video_transcript_full`, `dataforseo.x.dataforseo-labs-google-keywords-for-app-live` | 2 | price kept, `hold_usd` added |
| `spyfu.google.domain.competitors`, `.ppc_competitors` | 2 | `bill.rows.max` 1000 → 550 only |
| Routed `treg.*` ids (reels, post.comments, tiktok.search.videos, facebook.user.profile, x.search.posts) | 5 | no entry possible, no customer change |
| Note-text only (`anyapi.facebook.page_contact`, `anyapi.google.search_100`, `treg.companies.search`, `treg.companies.similar`, `treg.people.search`) and `apify.linkedin.search.jobs` | 6 | nothing changed |
| DataForSEO trio | 3 | no unit/price change (one hold) |
| `openrouter.*` video models and `treg.web.crawl` | 19 | out: D-0718 owns openrouter; not sellable |

17 distinct changed ids: 15 were cap-only (rev 10, no `sinceRev`) and 2 were SpyFu rev-10 entries.

## The invariants (HoCR P2-1, P2-2, P2-3)

For every changed id, after this PR:
- **I1** (price rises only): catalog `usd` ≥ TREG's new price for the tier we sell. Hold-only ids are not price rises; they are protected by I2 and I3.
- **I2**: customer charge per call (10 × usd = usd × 5500 points) ≥ min(TREG's worst reachable charge, gateway header). "Worst" is capped by the header because a dearer source is refused for free by the header, so it is never billed. Example `anyapi.twitter.community`: TREG worst 0.0032, header 0.001 (floor), customer charge 0.0012 ≥ min(0.0032, 0.001).
- **I3**: gateway header ceiling `max(ceil(1.2 × usd), hold_usd)` (with the 0.001 floor of `tregCallBoundUsd`) ≥ TREG's minimum accepted ceiling, and ≤ 10 × usd (invariant: TREG min ceiling ≤ header ≤ 10 × usd).

## The 13 rises (entry: `now.usd` new, `since 2026-12-21`, `sinceRev 12`, `was` and `request_cap_x 1.2` unchanged)

The header column is the gateway ceiling `max(1.2 × usd, 0.001 floor)`. The four cheapest ids (reddit trending_posts, tiktok ad_transparency_search, twitter.community, twitter.community_tweets) sit on the 0.001 floor, not on 1.2 × usd; the floor is above TREG's minimum for each.

| Id | Old usd | New usd | Change | Points old → new | Header new |
|---|---|---|---|---|---|
| `anyapi.instagram.hashtag_top_posts` | 0.0015 | 0.00187 | +24.7% | 8.25 → 10.29 | 0.002244 |
| `anyapi.instagram.search.reels` | 0.0015 | 0.00186 | +24.0% | 8.25 → 10.23 | 0.002232 |
| `anyapi.instagram.search_locations` | 0.0011 | 0.0024 | +118.2% | 6.05 → 13.20 | 0.00288 |
| `anyapi.instagram.stories_thin` | 0.0015 | 0.00183 | +22.0% | 8.25 → 10.06 | 0.002196 |
| `anyapi.linkedin.article` | 0.00569 | 0.00616 | +8.3% | 31.29 → 33.88 | 0.007392 |
| `anyapi.linkedin.email.work.find` | 0.011 | 0.012 | +9.1% | 60.50 → 66.00 | 0.0144 |
| `anyapi.linkedin.search.jobs.full` | 0.0286 | 0.0312 | +9.1% | 157.30 → 171.60 | 0.03744 |
| `anyapi.reddit.trending_posts` | 0.0002 | 0.0003 | +50% | 1.10 → 1.65 | 0.001 (floor) |
| `anyapi.tiktok.ad_transparency_search` | 0.0005 | 0.0008 | +60% | 2.75 → 4.40 | 0.001 (floor) |
| `anyapi.tiktok_shop.creator` | 0.0055 | 0.006 | +9.1% | 30.25 → 33.00 | 0.0072 |
| `anyapi.twitter.community` | 0.0001 | 0.00012 | +20% | 0.55 → 0.66 | 0.001 (floor) |
| `anyapi.twitter.community_tweets` | 0.00045 | 0.00049 | +8.9% | 2.48 → 2.69 | 0.001 (floor) |
| `anyapi.youtube.channel_contact` | 0.0718 | 0.11 | +53.2% | 394.90 → 605.00 | 0.132 |

- `search_locations`: one source left (rate_card_api); 0.0024 is its exact rate. Biggest relative rise.
- `channel_contact`: TREG's `usd_default`/`usd_min` is 0.11 per email found. The 0.452 fresh-read fallback uses inputs (`fresh`, `source`, `preferLatencyUnderMs`) that are not in our catalog, so we cannot send it. A channel with no email is free.
- `linkedin.email.work.find` 0.011 → 0.012 is the only rise that moves a pinned company-world quote (see "Money fixtures" below).

## The 2 hold-only ids (D-0722 ruling 1)

| Id | usd (kept) | `hold_usd` | Why |
|---|---|---|---|
| `anyapi.tiktok.video_transcript_full` | 0.0176 | 0.095 | AnyAPI refuses any ceiling below 0.095; real charge about 0.0015 + 0.006 per audio minute, max 0.0995 with hosted link. Customer pays 0.176 ≥ 0.0995. |
| `dataforseo.x.dataforseo-labs-google-keywords-for-app-live` | 0.0132 | 0.132 | TREG now charges 0.012 + 0.00012 per keyword; default limit 100 = 0.024, limit 1000 = 0.132. The hold covers the 1000-keyword worst case. |

**Zero margin warning (D-0701):** at limit 1000 and markup 10 the customer charge (0.132) equals TREG's worst charge (0.132). Never a loss, no margin. CTO re-reads the live markup before merge.

**Gateway path only (HoCR P2-7).** The stage path (`stageCall.ts` → `requestCap.ts` `cappedCallOf` → `tregClient.ts callMoney`) ignores `hold_usd`: its header stays 0.02112 (transcript) and 0.01584 (keywords-for-app), so those calls are refused for free there, never under-charged. "Fixes the broken id" is true on the gateway path only. This residual (R7) is pinned by a test. With `maxShare 0.5` a 0.095 hold can give `hold_above_money` on a small budget: an availability effect, not a money one.

## DataForSEO trio: no unit or price change

| Our id | Customer pays today | TREG new model | Worst reachable real cost | Verdict |
|---|---|---|---|---|
| `dataforseo.x.backlinks-bulk-pages-summary-live` | 0.2407 | 0.024 + 0.000036 per target; 1000 targets = 0.06 | 0.06 (header 0.0289 refuses > ~135 targets for free, as today) | keep per_call |
| `dataforseo.x.business-data-trustpilot-reviews-task-post` | 0.015 | 0.00075 per 20 reviews, depth max 200, priority 2 doubles | 0.015 at depth 200 priority 2; cap 0.0018 refuses depth > 48 (free) | keep per_call |
| `dataforseo.x.dataforseo-labs-google-keywords-for-app-live` | 0.132 | 0.012 + 0.00012 per keyword | 0.132 | keep price, add hold |

Not converted to per-result: `billProblem` rejects `call_fee_usd > 10 × usd` (these fees are 100× to 667× the unit price), which needs a `billRows.ts` change (Tier A, out of scope); trustpilot `task-post` only posts a task, so rows delivered ≈ 1 would under-charge; the unit `keyword` is not in `PER_RECORD_UNITS`.

## Routed ids: explained, not skipped

Routed parents are `kind: routed`; `applyPriceSync` throws "ineligible endpoint" for them, and `unitCost` prices them at `max(own, siblings)` (`routed_worst_sibling`). TREG's headline drops therefore move nothing for the customer. T8 pins all five before and after:

| Routed id | Worst-sibling usd | TREG move |
|---|---|---|
| `treg.instagram.search.reels` | 0.01476 | up (direct sibling `anyapi.instagram.search.reels` repriced) |
| `treg.instagram.post.comments` | 0.01476 | −51% |
| `treg.tiktok.search.videos` | 0.01476 | −50% |
| `treg.facebook.user.profile` | 0.015 | −10% |
| `treg.x.search.posts` | 0.01476 | −13.3% |

## `apify.linkedin.search.jobs`: note only

TREG's price and call fee (0.001) are unchanged; only the note changed (actor-start fee is per title × location combination). Our single `call_fee_usd 0.001` under-counts multi-combination calls (R2): the customer 10× charge still covers up to 10 combinations. No entry change; pinned by T7.

## SpyFu: data fix only (HoCR P2-8)

`spyfu.google.domain.competitors` and `.ppc_competitors`: `bill.rows.max` 1000 → 550, `sinceRev` 10 → 12, `since 2026-12-21`. Source of "max 550": ProvAn run_20261220_1500 (reserve max 550; price 0.0002 unchanged), not run_1300. The 0.0005 price belongs to SpyFu `ranked_keywords`/`overview`, not competitors, and is NOT touched. Requests for 551–1000 rows are now clamped to 550 by us. Whether TREG clamps or refuses above 550 is unverified (R5). Estimate and header only go down.

## Cards

`sinceRev: 12` makes an unapproved card priced under revision ≤ 11 that reads a changed id re-quote (`planNeedsRequote`, zero money calls). Approved work keeps its price. T4 proves it per id (rev-11 card re-quotes, rev-12 card does not).

## Money fixtures re-pinned (D-0722 ruling 2: dt09 re-pin APPROVED under D-0572/D-0719)

Values only; no assertion loosened, deleted or skipped. I bisected two states with the tests' own write switches (`DT09_WRITE_MONEY_BEFORE=1`, `WRITE_FLAGS_OFF_DIGESTS=1`, `WRITE_STAGE3_FLAGS_OFF=1`): S = main's price file with only revision 12 (stamp only), F = this PR. Evidence: `bisect-evidence.txt`.

- Real number moves come from one id: `anyapi.linkedin.email.work.find` 0.011 → 0.012 (+1.7% on company-mission quotes: unit 152.618 → 155.237 points, reserve 2633 → 2678, maxCharge 2290 → 2329).
- `tests/fixtures/dt09-money-before.json`: 14 values per world move in `flags_off_g1/g2`, `stage3_g1/g2`, `stage3_live_7539`; every other world moves the stamp only. The "before" `mission.charged` stays main's value (745); `dt09-money-unchanged` still compares `moved(before, now)` to the independent stage charge (d0429).
- `flags-off-digests.json` (g1/g2) and `stage3-flags-off.json` (plans g1/g2/live_7539): same cause; other worlds stamp only.
- `golden-quote-parity-baseline.json`: stamp 12, plus the B2B email step (per person 0.010704 → 0.011418, max 0.03178 → 0.03278, reserve 4616 → 4706, maxCharge 4014 → 4093, unit 133.78 → 136.40). The phone step and the recorded missions are unchanged.
- `standard-request-price.test.ts`: the max/reserve ceilings (2700 → 2800, 3100 → 3200) and the email `max_person_usd` formula (0.011 → 0.012). New values: max 2700, reserve 3105, unit 179.987; the floors are unchanged.
- `dt-20261204-no-minimum-2-catalog`: the `/services` price-row digest moves (`76ea76a4…` → `3d6d2b6c…`). Exactly three rows move, page price only; the control digest is unchanged (`services-rows-diff.txt`):

| Row | Old points | New points |
|---|---|---|
| linkedin keyword job search | 276 | 295 |
| reddit profile and account | 73 | 74 |
| tiktok-shop products and prices | 111 | 115 |

- Stamp-only re-pins (revision 11 → 12, no number moved): the other pin files and fixtures (see the diffstat in the PR). Waiver of the 5-files limit by CTO, as in rev 11 (30e6250c).
- `dt-20261219-treg-undercharge-sweep.test.ts`: partitions re-cut so no assertion is dropped. R10 stays the 113 rev-10 ids; `B2_ALL` (622 cap-only ids at rev 11, including the 15 touched here) keeps every loop; `B2` is the 607 still cap-only; the 13 moved ids leave the "unchanged" set (3168 → 3155).

## Tests

- NEW `tests/ops-treg-price-rev12.test.ts` (84 tests): T1 rises (I1–I3 per id), T2 entry shape and cap 1.2 pin (the cap-1.0 mutant dies here), T3 digest of the 829 untouched entries (`4b2a30e2…`), T4 cards, T5 holds and the R7 stage-path residual, T6 SpyFu 550, T7 counters (DFS trio, apify, note-only ids), T8 the five routed ids.
- Mutants M1–M10, each red against the named test, then reverted (`mutants.txt`): old price on `search_locations`; `sinceRev` dropped; transcript hold removed; cap 1.0; `channel_contact` price kept; SpyFu max back to 1000; apify price changed; revision left at 11; keywords-for-app hold removed; an untouched entry changed.

## Residuals

- R1: all prices come from TREG's public docs, not a paid proof (8.4). A real-charge proof for `search_locations` and `channel_contact` is a later CTO call.
- R2: apify multi-combination actor-start fee under-count (customer 10× covers up to 10 combinations).
- R3: backlinks and trustpilot stay per_call; calls above the cap are refused free, as today.
- R4: company-mission quotes rise about 1.7% through `email.work.find`.
- R5: SpyFu above 550 rows: TREG clamp or refusal unverified.
- R6: keywords-for-app has zero margin at limit 1000 at markup 10.
- R7: the stage path ignores `hold_usd`; transcript and keywords-for-app are refused for free there.

## Rollback

Roll FORWARD with a revision-13 data PR restoring the old numbers (same template). A plain revert would put the file back to revision 11 while unapproved cards already stamped 12 would no longer re-quote. Approved work is never repriced either way.

## Out of scope

SpyFu 0.0005 price; any `billRows.ts` / `priceSyncFile.ts` change (a per-result DFS model); openrouter ids (D-0718); `linkedin.company.posts`; RocketReach (internal research only, D-0689, no customer route); `treg.web.crawl` (not sellable).
