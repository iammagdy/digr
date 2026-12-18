# DT-20261216-treg-repricing: TREG price revision 6 (D-0639, D-0648)

Tier A (money). Plan: Lead Architect, Head of Code Review Gate 1 r1 GREEN (P0 0), CTO order O-CODE-LA with its addendum. Data change only, no code path changes. 0 USD spent: the live prices come from the public TREG catalog pages (read 2026-12-16, re-read 2026-12-18, all 44 equal).

## What changes

| Part | Change |
|---|---|
| `data/treg/price_sync.json` | revision 5 → 6. 42 new rate entries (crawl4ai tools whose live TREG price rose, dated 2026-12-16; `web.extract.batch` 0.00375 → **0.0095** USD, the live price, CTO decision). Addendum 5: `now.hold_usd` for 3 tools (structured 0.05, batch 0.0925, openrouter judge 0.0111). The 22 entries of revision 5 are byte-identical. |
| `data/treg/declared_price_corrections.json` | revision 5 → 6. Two declared corrections with `sinceRev: 6`: `crawl4ai.zillow.property.detail` 0.00015 → 0.00229 and `crawl4ai.indeed.search.jobs` 0.00015 → 0.00165 (Gate 1 P1-1, see below). |
| `src/lib/treg/priceRev.ts` | `CATALOG_PRICE_REV` 6 and the new `PRICE_SYNC_SHA256`. |
| `src/lib/agentMission/stage3/b2bCards.ts` | the maps phone card's sort price 0.00015 → 0.00028 (sort only; plan step 4). |
| `data/capabilities/registry.json` | regenerated (`scripts/capabilities/build-registry.ts`), crawl4ai rows only. |

`hold_usd` is **inert data** in this PR: no code reads it yet (`applyPriceSync` copies only `usd`). The hold-header PR (next order) adds the reader. Each hold is above its own price and at most 1 USD (pinned).

## Gate 1 r1 P1-1: revision-5 cards on zillow and indeed (fixed)

Corrected section 2 numbers (Head of Code Review): without a fresh sample, a card priced under revision 5 charges below the live cost from about **127 results on zillow** (with the 1.3 overlap) and from about **800 results on indeed**. After the 40% rule the loss per mission reaches **0.62–6.17 USD (zillow)** and **0.36–1.58 USD (indeed)**.

Fix chosen (the smaller safe one, option b): the two ids are declared corrections with `sinceRev: 6`, taken from data, with no tool name in code. `planNeedsRequote` then refuses a revision ≤ 5 card that uses them (`plan_changed`, before any money call) and the customer gets a fresh quote. The other 42 synced ids do not re-quote revision 3-5 cards: those cards keep their shown price exactly (`repriceStoredPlan` reads the stored per-row cost), and no crossing was found for them.

Proof: `tests/dt-20261216-treg-repricing.test.ts`: a revision-5 zillow card and a revision-5 indeed card, 5,000 results, approved after the deploy: refused with 0 money calls, and the fresh quote is not below cost. The counter-case: a revision-5 card on a synced revision-6 tool and on an unchanged tool keeps its unit, charge and hold exactly and approves.

## Gate 1 r1 P1-2: expected ranking moves

`sourceRanking.rankEndpoints` (used by candidates.ts, planningBudget.ts, namedRoutes.ts, childSources.ts, peopleCheck.ts) changes order in exactly these 7 groups; each now puts a cheaper source ahead of the repriced crawl4ai tool. The planner's `candidatesFor` order is unchanged in every group. Pinned in the new test (any other move fails):

| Group | New first sources |
|---|---|
| google / google.serp.organic | litescrape first |
| instagram / instagram.user.profile | tikhub instagram v1 user info first |
| linkedin / linkedin.user.profile | tikhub linkedin v2 profile, then fetchinio above crawl4ai |
| tiktok / tiktok.user.profile | two tikhub profile routes first |
| web / web.extract | litescrape web.fetch first |
| web / web.map | anyapi, tavily before crawl4ai |
| web / web.search | search1api, perplexity fast, serper, diffbot before crawl4ai |

The planning prompt's per-stage source list moves the same way for google.serp.organic (snapshot in `mixed-items-child-item.counter`).

## Pins moved, and why

Every moved pin is one of: the revision stamps (6, new sha), a `pricedUnder` 5 → 6 stamp, one of the 44 repriced ids, or one of the 7 ranking groups. Digest pins were re-written with their own WRITE flag and compared field by field against a run where only the revision stamps were 6 (no price moved).

| File | What moved | Why |
|---|---|---|
| dt-0119-11-prices, dt-0119-12-price-sync, dt-20261203-treg-ce-v2-stale-card, dt-20261212-cost-drift-pr2 (:42-47, :161), dt-20261214-douyin-collects-withdraw, r6-email-reverse-price (:33) | revision 5 → 6 | revision stamps |
| dt-0119-12-price-sync (fixture rebuild) | the fixture sync still rebuilds exactly the pre-2026-12-16 entries; the hand-reviewed revision-6 rates are added to the "allowed to change" set | 44 ids |
| dt-0119-12-price-effect:40 (P2) | pricedUnder 5 → 6 | stamp |
| dt-0119-11-prices T8 | the corrected-id list adds the 2 sinceRev-6 ids | P1-1 corrections |
| r6-email-reverse-price:104 | revision-6 rows hashed at their snapshot row, like revision 5 (same hash kept) | 44 ids |
| r6-requote-scope:106 | the re-quote set may hold revision 6 = exactly the 2 declared ids | P1-1 |
| endpoint-holds test 6 | revision "6"; the revision-5 entries still hash to the same old value once the new entries are left out | revision + 44 ids |
| crawl4ai-jobs-plan:79 | web.search is synced since revision 6, so a pre-revision-3 card re-quotes it (existing rule); the "never" case now uses an untouched tool | 44 ids |
| crawl4ai-jobs:351 (D-0528 pin) | web.search estimate 0.00015 → 0.00089; header, reservation and charge unchanged | 44 ids |
| model-planner-standalone:144 (P2) | 4.95 → 5.17 points (instagram profile 0.0009 → 0.00094) | 44 ids |
| x-replies-edit-price, x-replies-p1, x-reply-flag, golden-quote-parity-baseline.json, dt09-money-before.json | pricedUnder 5 → 6 only | stamp |
| flags-off-byte-identical (P2: the "flags-off-byte-identical" file) | x_posts_300, g4_live, g4_full: stamp only; g1, g2: stamp + the HQ-phone list's second source (google.serp.maps 0.00015 → 0.00028), first source and money unchanged | stamp + 44 ids |
| foundation-flags-off (P2) | 3 of 20 missions (msn_ee599cdb, msn_3594a5ab, msn_adcfafab), planning digests only: a catalog hit shows youtube.search.videos at 0.00095 | 44 ids |
| stage3-flags-off, stage3-planning-wiring | plan digest: stamp + the same HQ-phone second source | stamp + 44 ids |
| mixed-items-child-item.counter snapshot | stamp; the prompt's google.serp.organic source list puts serper and litescrape above crawl4ai | ranking group 1 |
| dt-20261204-no-minimum-2-catalog | 26 /services page prices on crawl4ai-only platforms; control digest unchanged | 44 ids |
| dt-20261204-personal-data-listing:115 (CI r1, fix commit) | P5 digest 8209eb7e… → 86428dc4…: of the 1002 rows, the same 26 rows change `pagePrice` only (each maps to one repriced id: crunchbase.company.profile, etsy.search.products, shopify.store.products, steam.app.detail, walmart.seller.profile, zillow.property.detail, airbnb.listing.detail, booking.hotel.detail, glassdoor.search.jobs, hackernews.stories.front, hackernews.search.stories, indeed.search.jobs, producthunt.launches.today, producthunt.launches.today_detailed, producthunt.product.detail, remoteok.search.jobs, weworkremotely.search.jobs, github.repo.files, github.repo.issues, packages.package.info, stackoverflow.search.questions, medium.posts.list, substack.publication.posts, weather.forecast.daily, wikipedia.article.detail, wikipedia.search.articles, all `crawl4ai.`). The no-price control digest f57aaf3d… is EQUAL on aa08fe5e and on this branch. The catalog diff base → head is exactly the 44 ids, 0 added | 44 ids |
| dt-20261213-trial-sample-compiled:193/:216 (CI r1, fix commit) | golden trial-compiled-x-500.golden.json: one line, `pricedUnder` 5 → 6 (the X tools in that plan were not repriced; every price field is byte-identical). Diff in the r2 handoff | stamp |

CI r1 on 72ff8034 found the last two rows; they import the catalog but were outside the named suites (D-0193). The fix commit then ran every `tests/` file matching `pricedUnder|price_sync|8209eb7e|catalog digest` (counts in the r2 GATES).

## Must-pass and counter-cases (new test file)

- Every revision-6 id loads at its live price; batch 0.0095.
- Zillow, 100 results, no sample: 179 → **1,709** points. No revision-6 tool charges below its live cost at any tested size (1 to 5,000), yield (1, 0.5, 0.2) or 1.3 overlap.
- A fresh sample at the live cost prices the same before and after (TikTok videos, 100 results at 20 a page: 103). An old sample at 0.00015 never wins over the new stored price.
- Counter: every unit and call estimate outside the 44 ids is identical; structured stays 0.01 with its 0.20 cap; web.crawl stays 0.0005; documented-free set unchanged; the HQ phone step keeps litescrape at 0.00015 first; a false `was`, a pinned id in the file or a revision mismatch fails to load.

## After merge

QA: run the checker (`npx tsx scripts/capabilities/check-price-sync.ts data/treg`) and the new test on the merged head. No production step: the price file ships with the deploy.
