# DT-20261220-estimate-list-size — the call estimate counts the list a per-record call sends

Tier A (money). Base: origin/main 5b37937b. CTO GO eb56d98d / c9bd7fc5 on PLAN r1 eaedfd0a (generic, raise only). No price change: `CATALOG_PRICE_REV` stays 11, no price_sync entry, no pin edit.

## The gap on main
- `estimateCallUsd` priced a per-record call at `pageRowsOf` rows. With no declared `bill.rows` and no page-size input that is `GATEWAY_DEFAULT_PAGE_ROWS` = 10, whatever list the call sends.
- Example: `fiber-ai.people.github.to_linkedin.trigger` (0.10 USD per record, required `people[]`) was reserved at 1.00 USD for 1 or 1000 people. A planning sample with 150 people went out against a 1.00 USD reservation and could cost 15 USD.

## The rule (agent/src/gateway.ts `pageRowsOf` → `requiredListItemsOf`)
- The declared bill (`bill.rows`) stays first and unchanged. Async job size (`jobSizeOf`) and the funded schedule are untouched.
- Counted list = the endpoint's ONE required input whose catalog type starts with `array`. Not counted: 0 or 2+ required arrays, optional arrays (filters, proxyUrls), non-per-record units (per call, flat).
- Count = an array's length, or a string's non-empty comma-separated parts (the same `itemCount` as bill rows, now exported from `src/lib/treg/billRows.ts`).
- **Raise only:** rows = max(today's rows, items). No estimate goes down anywhere (whole-catalog sweep test E3).
- Reserve, `tregCallBoundOf`, the planner sample funding and the contact-sample cap all read `estimateCallUsd`, so they get the real size with no other edit. Customer quotes (`priceMissionByCode`) are not touched.

## Worst case stays inside the call cap
- The gateway reserves the estimate before the request (`budget.reserve`). 1000 people = 100 USD and 150 people = 15 USD are refused `over_budget` in planning with 0 provider requests and 0 provider reserve (test E4).
- In execution with room, the reserve equals what TREG can charge for that list (150 × 0.10 = 15.00).

## Accepted side effect
- `findymail.search.employees`: `job_titles` is a search filter and `count` (max 3) caps the spend. It is now reserved at up to items × 0.0198 instead of 1 row. That is an over-reserve (safe side), the only counted id with a page-size input.

## Customer text when the only sample is too big (CTO must-pass, reported, not changed here)
- Today the refusal ends as `planning_over_budget` and the customer reads `INTERNAL_PLANNING_AR`: it says no charge was taken (honest on money), but it gives no quote, no "too big, here is what fits", and "try again shortly" meets the same refusal. Test E5 pins today's text; a fix belongs in a next PR.

## The 67 counted ids (USD estimate at 1 / 10 / 11 / 150 / 1000 items; list absent = the 1 column)
| Id | List | Unit | 1 | 10 | 11 | 150 | 1000 |
|---|---|---|---|---|---|---|---|
| apify.google.serp.maps | `searchStringsArray` | result | 0.09 | 0.09 | 0.099 | 1.35 | 9 |
| apify.lazada.search.products | `search_terms` | result | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| apify.linkedin.search.jobs | `jobTitles` | result | 0.011 | 0.011 | 0.012 | 0.151 | 1.001 |
| apify.meta-ads.library.search | `startUrls` | ad | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| apify.tiktok-shop.search.products | `search_terms` | result | 0.084 | 0.084 | 0.092 | 1.204 | 8.004 |
| apify.weibo.post.comments | `post_ids` | result | 0.05005 | 0.05005 | 0.05505 | 0.75005 | 5.00005 |
| apify.weibo.post.detail | `post_ids` | result | 0.05005 | 0.05005 | 0.05505 | 0.75005 | 5.00005 |
| apify.weibo.search.posts | `keywords` | result | 0.05005 | 0.05005 | 0.05505 | 0.75005 | 5.00005 |
| apify.weibo.user.posts | `users` | result | 0.05005 | 0.05005 | 0.05505 | 0.75005 | 5.00005 |
| apify.weibo.user.profile | `users` | result | 0.05005 | 0.05005 | 0.05505 | 0.75005 | 5.00005 |
| aviato.companies.enrich.bulk | `lookups` | record | 1.5 | 1.5 | 1.65 | 22.5 | 150 |
| aviato.people.enrich.bulk | `lookups` | record | 0.5 | 0.5 | 0.55 | 7.5 | 50 |
| blitzapi.people.waterfall-icp | `cascade` | record | 0.01 | 0.01 | 0.011 | 0.15 | 1 |
| brightdata.web.scrape.job.start | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.web.scrape.structured | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.amazon-best-sellers | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.amazon-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.app-store-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.companies-glassdoor-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.facebook-comments | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.facebook-posts-by-profile | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.google-play-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.instagram-comments | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.instagram-hashtag-info | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.reddit-comments | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.telegram-channels | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.tiktok-comments | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.tripadvisor-hotels | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.trustpilot-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.walmart-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.xiaohongshu-posts | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.yelp-reviews | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| brightdata.x.youtube-comments | `input` | record | 0.015 | 0.015 | 0.0165 | 0.225 | 1.5 |
| companyenrich.companies.enrich.bulk.start | `domains` | record | 0.098 | 0.098 | 0.1078 | 1.47 | 9.8 |
| companyenrich.people.email.bulk.start | `items` | record | 0.98 | 0.98 | 1.078 | 14.7 | 98 |
| contactout.companies.enrich | `domains` | result | 0.2 | 0.2 | 0.22 | 3 | 20 |
| diffbot.companies.bulk_enrich | `` | record | 0.299 | 0.299 | 0.299 | 0.299 | 0.299 |
| fiber-ai.people.github.to_linkedin.trigger | `people` | record | 1 | 1 | 1.1 | 15 | 100 |
| findymail.search.employees | `job_titles` | result | 0.0198 | 0.198 | 0.2178 | 2.97 | 19.8 |
| getleadsio.people.enrich.from_email | `items` | item | 0.00855 | 0.00855 | 0.009405 | 0.12825 | 0.855 |
| getleadsio.people.enrich.from_linkedin | `items` | item | 0.00855 | 0.00855 | 0.009405 | 0.12825 | 0.855 |
| getleadsio.people.enrich.from_person | `items` | item | 0.09 | 0.09 | 0.099 | 1.35 | 9 |
| icypeas.bulk.search | `data` | result | 0.19 | 0.19 | 0.209 | 2.85 | 19 |
| icypeas.people.identity.resolve.bulk | `data` | result | 1.9 | 1.9 | 2.09 | 28.5 | 190 |
| icypeas.profile.url.bulk | `data` | result | 0.19 | 0.19 | 0.209 | 2.85 | 19 |
| icypeas.scrape.bulk | `data` | result | 0.285 | 0.285 | 0.3135 | 4.275 | 28.5 |
| leadsforge.companies.lookalike.search | `domains` | row | 0.245 | 0.245 | 0.2695 | 3.675 | 24.5 |
| lusha.people.contacts.enrich | `ids` | result | 1.248 | 1.248 | 1.3728 | 18.72 | 124.8 |
| lusha.people.enrich | `contacts` | result | 2.496 | 2.496 | 2.7456 | 37.44 | 249.6 |
| lusha.x.buying-group | `companies` | result | 1.248 | 1.248 | 1.3728 | 18.72 | 124.8 |
| lusha.x.companies-enrich-by-id | `ids` | result | 1.248 | 1.248 | 1.3728 | 18.72 | 124.8 |
| lusha.x.companies-signals | `companyIds` | result | 1.248 | 1.248 | 1.3728 | 18.72 | 124.8 |
| lusha.x.contacts-signals | `contactIds` | result | 1.248 | 1.248 | 1.3728 | 18.72 | 124.8 |
| oceanio.companies.lookup_bulk | `domains` | record | 0.0405 | 0.0405 | 0.04455 | 0.6075 | 4.05 |
| oceanio.people.email.reveal | `personIds` | record | 0.81 | 0.81 | 0.891 | 12.15 | 81 |
| oceanio.people.phone.reveal | `personIds` | record | 8.1 | 8.1 | 8.91 | 121.5 | 810 |
| scrapegraphai.web.search | `allowedTypes` | result | 1.6 | 1.6 | 1.76 | 24 | 160 |
| scrapegraphai.web.search.extract | `allowedTypes` | result | 4 | 4 | 4.4 | 60 | 400 |
| x.x.get-media-analytics | `media_keys` | post | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| x.x.get-media-by-media-keys | `media_keys` | post | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| x.x.get-posts-analytics | `ids` | post | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| x.x.get-posts-by-ids | `ids` | post | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| x.x.get-spaces-by-creator-ids | `user_ids` | result | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| x.x.get-spaces-by-ids | `ids` | result | 0.05 | 0.05 | 0.055 | 0.75 | 5 |
| x.x.get-users-by-ids | `ids` | user | 0.1 | 0.1 | 0.11 | 1.5 | 10 |
| x.x.get-users-by-usernames | `usernames` | user | 0.1 | 0.1 | 0.11 | 1.5 | 10 |
| x.x.get-users-public-keys | `ids` | post | 0.05 | 0.05 | 0.055 | 0.75 | 5 |

Estimates on main for these ids are the "1" column at every list size (except findymail, see above). Test: `tests/dt-20261220-estimate-list-size.test.ts`.
