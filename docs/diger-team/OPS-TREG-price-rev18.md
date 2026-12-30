# OPS-TREG-price-rev18 (Tier A, price correction, D-0940 / D-0982)

Revision 18 of the TREG price sync. It moves 25 ids we sell to TREG's published price: 24 get dearer, 1 gets cheaper. Plan: `DT-20261229-PRICE-REV18/PLAN.md` v2, frozen (sha 7b5f988b…). Built on main `77ef4c03` (revision 17 merged, variant A).

## Gate of the day

Gate v2 (`rev18-gate-check.v2.sh`, sha bfb2bc79…), run by CTO on 2026-12-30 about 13:25Z (reported by CTO, not run by the author): **GO, 25 of 25**. Its self-test passed 92 of 92 on 2026-12-29. CTO runs the gate again before the merge. Anything but GO means this revision must not merge as it is.

## Change

- `data/treg/price_sync.json` revision 17 → 18, **870 → 895 entries** (25 new, the 870 old ones unchanged), sha `2f2224ab787b83af6a93c27465a5ce97c2435febe4aabb186fc47bf0ab668ba4`. All new entries carry `since 2026-12-31` and `sinceRev 18`, with no bill block.
- `src/lib/treg/priceRev.ts`: `CATALOG_PRICE_REV` 18 and the matching `PRICE_SYNC_SHA256`.
- `scripts/capabilities/check-price-sync.ts`: two routed moves added to the declared list.
- `data/capabilities/registry.json`: regenerated; one row moves (the X search timeline, 0.001 → 0.003).

NOT edited: the gateways, the pricing code, settlement and ledger, `catalog.ts`, any migration, any NEVER-TOUCH file.

## Prices (USD per call)

| id | before | after |
|---|---|---|
| `crawl4ai.amazon.product.reviews` | 0.00015 | 0.00139 |
| `crawl4ai.glassdoor.company.reviews` | 0.00015 | 0.00208 |
| `crawl4ai.hackernews.jobs.hiring` | 0.00015 | 0.00219 |
| `crawl4ai.research.search.papers` | 0.00015 | 0.00149 |
| `crawl4ai.stocks.company.profile` | 0.00015 | 0.00164 |
| `crawl4ai.stocks.quote.live` | 0.00015 | 0.00108 |
| `crawl4ai.web.feed.read` | 0.00015 | 0.00164 |
| `justoneapi.x.jd-get-item-detail-v3` | 0.0369 | 0.05904 |
| `justoneapi.x.taobao-get-item-detail-v2` | 0.0738 | 0.02214 |
| `tikhub.x.douyin-xingtu-v2-get-author-base-info` | 0.001 | 0.002 |
| `tikhub.x.douyin-xingtu-v2-get-author-business-card-info` | 0.001 | 0.01 |
| `tikhub.x.douyin-xingtu-v2-get-author-cp-info` | 0.002 | 0.004 |
| `tikhub.x.douyin-xingtu-v2-get-author-link-info` | 0.002 | 0.004 |
| `tikhub.x.douyin-xingtu-v2-get-author-show-items` | 0.001 | 0.0035 |
| `tikhub.x.douyin-xingtu-v2-get-author-spread-info` | 0.001 | 0.002 |
| `tikhub.x.douyin-xingtu-v2-search-creator` | 0.001 | 0.002 |
| `tikhub.x.linkedin-web-v2-get-company-posts` | 0.001 | 0.05 |
| `tikhub.x.linkedin-web-v2-get-company-profile` | 0.001 | 0.008 |
| `tikhub.x.linkedin-web-v2-get-job-detail` | 0.001 | 0.05 |
| `tikhub.x.linkedin-web-v2-get-post-detail` | 0.001 | 0.008 |
| `tikhub.x.linkedin-web-v2-get-user-posts` | 0.001 | 0.05 |
| `tikhub.x.linkedin-web-v2-get-user-profile` | 0.001 | 0.008 |
| `tikhub.x.linkedin-web-v2-search-jobs` | 0.001 | 0.05 |
| `tikhub.x.twitter-web-fetch-search-timeline` | 0.001 | 0.003 |
| `tikhub.x.youtube-web-v2-get-video-streams-v2` | 0.003 | 0.004 |

Two routed ids have no entry and follow their dearest sibling: `treg.linkedin.post.detail` 0.004 → 0.008 and `treg.linkedin.user.posts` 0.02952 → 0.05.

## Left out, with reason

| id | reason |
|---|---|
| `openrouter.x.heygen-avatar-iv` | TREG prices it per second of video; ours is one flat price per video |
| `openrouter.x.minimax-hailuo-2-3` | same |
| `openrouter.x.runway-aleph-2` | same |
| `openrouter.x.runway-gen-4-5` | same |
| `justoneapi.x.taobao-get-item-sale-v1` | unpriced and marked deprecated in our catalog |

## Customer effect

- `/services` rows: 12 of 1013 move, the same at a 600-point and a 25,000-point job cap. Names, explanations and order do not change.

| row | before (max points / per item) | after |
|---|---|---|
| news feed reading (7938af9) | 73 / 0.11 | 84 / 1.2 |
| latest company posts (58cae2a) | 101 / 2.9 | 429 / 35.7 |
| post content and statistics (9715051) | 101 / 2.9 | 129 / 5.7 |
| latest member posts (09d1edf) | 283 / 21.1 | 429 / 35.7 |
| job search by keyword (4b98a59) | 295 / 22.3 | 429 / 35.7 |
| job advert details (efdaefd) | 79 / 0.71 | 429 / 35.7 |
| video playback links (ae30353) | 93 / 2.1 | 101 / 2.9 |
| Amazon product reviews (c428f0e) | 73 / 0.11 | 82 / 0.99 |
| JD product details (2ea8662) | 336 / 26.4 | 494 / 42.2 |
| Glassdoor company reviews (052c668) | 73 / 0.11 | 87 / 1.5 |
| Hacker News hiring search (e2f98b7) | 73 / 0.11 | 88 / 1.6 |
| open research paper search (92d63a3) | 73 / 0.11 | 83 / 1.1 |

- Unapproved cards priced under revision 17 or older that use a moved id are priced again at approval (no money call).
- Approved cards keep their price. The charge stays at delivered rows x the card's unit, never above its reserve. Their budget was sized on the old price, so a dearer source may stop after fewer calls and the job may deliver fewer rows. A 100-row card at the old 0.001 has a 0.152 USD budget (3 calls at 0.05); a 1,000-row card has 0.980 USD (19 calls).
- Source order changes, because a dearer source ranks lower. Both orders were compared over the whole catalog, main against this change.

### Source ranking (which source is tried first)

First place changes in 4 groups:

| group | first before | first after | the listed id |
|---|---|---|---|
| `linkedin.company.posts` | `tikhub.x.linkedin-web-v2-get-company-posts` | `scrapecreators.x.v1-linkedin-company-posts` | 1 → 3 |
| `linkedin.post.detail` | `tikhub.x.linkedin-web-v2-get-post-detail` | `scrapecreators.x.v1-linkedin-post` | 1 → 4 (`treg.linkedin.post.detail` 4 → 5) |
| `linkedin.user.profile` | `tikhub.x.linkedin-web-v2-get-user-profile` | `fetchinio.linkedin.user.profile` | 1 → 8 |
| `taobao.item.detail` | `justoneapi.x.taobao-get-item-detail-v5` | `justoneapi.x.taobao-get-item-detail-v2` (now cheaper) | 4 → 1 |

Lower places (the first source stays):

- `linkedin.company.profile`: the tikhub id 2 → 6.
- `linkedin.job.detail`: 2 → 3.
- `linkedin.search.jobs`: 4 → 6.
- `linkedin.user.posts`: the tikhub id 3 → 7, so `treg.linkedin.user.posts` goes 6 → 5.
- `douyin.other` (178 ids): the four `xingtu` ids in this group move 132 → 139, 133 → 158, 134 → 145 and 139 → 152.

### Planner menu order

- `linkedin.post.detail`: the first place changes (tikhub 1 → 5, `brightdata.x.linkedin-posts` is now first).
- `linkedin.ad.detail` and `linkedin.group.detail`: the tikhub job detail 2 → 11, the tikhub post detail 3 → 10, `treg.linkedin.post.detail` 10 → 9.
- Lower places: `linkedin.company.profile` 5 → 7, `linkedin.job.detail` 2 → 3, `linkedin.job.profile` and `linkedin.school.profile` 19 → 21 (the company profile id), `linkedin.search.jobs` 5 → 6.

## Decisions (as in the plan)

- **D1** entries by hand through the plan's generator. Most moves are outside the sync tool's bounds (`SYNC_BOUNDS` is unchanged; the new test names the exceptions).
- **D2** the cheaper `taobao` id also carries `sinceRev 18`, so an older card is priced again at the lower price.
- **D3 no `request_cap` on any of the 25.** For the four 0.05 ids the most TREG may charge on one call (the request header) is 1.0 USD.
- **D6** the check script declares exactly the two routed moves above.

## Residuals

- TREG's real debit per call is not measured (no paid call). Our catalog marks the tikhub ids "not billed on failure" while TREG's pages say "per call".
- With no cap, a later TREG rise is under-charged until the next revision.
- The nightly price check does not watch the `.x.` names, so it will not report a new TREG move on these ids (follow-up order).
- `src/lib/socialSources.ts` keeps its own 0.001 estimate for the X search fallback (separate item).

## Tests

- New: `tests/ops-treg-price-rev18.test.ts` (135 cases; on main 124 fail and 11 "unchanged" guards pass).
- Stamp, count and digest re-pins for revision 18, and the "every other row" checks of earlier revisions now also leave out the revision-18 ids.

## Rollback

Before the merge: close the PR. After it is live: **roll forward** with a revision 19 that restores the old prices. Do not plainly revert: that would lower `CATALOG_PRICE_REV`, so a card priced under 18 at a different price would not be priced again. This is stricter than a plain revert of the PR. There is no database or ledger change to undo.
