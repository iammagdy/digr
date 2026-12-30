# DT-20261230-catalog-input-schema

129 tools stored a JSON schema wrapper (`type`, `required`, `properties`, and on some a `note`) as their input fields. The snapshot now stores the real fields from each tool's page. Prices do not move. Nothing here changes approval, a saved card, the gateway, or a price file.

## What the customer sees

- The planner sends the real fields, so a call asks for the thing the page asks for.
- An empty search word is refused on the 16 search tools below. A search with no word was a paid page nobody asked for.
- An optional login cookie is not asked, not sent, and not stored. The 12 tools below work without it, or stay blocked for the reason they already had.
- 38 tools that need a customer's login cookie, a password, or the account of that cookie are not offered.
- The price of every tool stays where it was.

## The 16 search tools that now require a word

The page marks `keyword` optional. This change makes it required. A later catalog refresh must not put that flag back to optional. The test locks the flag.

- tikhub.x.douyin-search-fetch-challenge-search-v1
- tikhub.x.douyin-search-fetch-challenge-search-v2
- tikhub.x.douyin-search-fetch-challenge-suggest
- tikhub.x.douyin-search-fetch-discuss-search
- tikhub.x.douyin-search-fetch-experience-search
- tikhub.x.douyin-search-fetch-general-search-v1
- tikhub.x.douyin-search-fetch-general-search-v2
- tikhub.x.douyin-search-fetch-image-search
- tikhub.x.douyin-search-fetch-multi-search
- tikhub.x.douyin-search-fetch-music-search
- tikhub.x.douyin-search-fetch-school-search
- tikhub.x.douyin-search-fetch-search-suggest
- tikhub.x.douyin-search-fetch-user-search
- tikhub.x.douyin-search-fetch-user-search-v2
- tikhub.x.douyin-search-fetch-video-search-v1
- tikhub.x.douyin-search-fetch-video-search-v2

Billboard lists stay as they are: there the word only filters a list that already has a meaning. The two home feeds and the WeChat video detail stay as the page has them.

## The 12 optional cookies left out

The page still shows an optional cookie. The snapshot does not. This is a documented difference, so a refresh must not put the field back. Ten of them run with no cookie. The first two stay blocked by the existing catalog class, and they are not in the hold file.

- tikhub.x.douyin-douplus-fetch-talent-categories
- tikhub.x.douyin-douplus-fetch-talents-by-category
- tikhub.x.douyin-web-fetch-home-feed
- tikhub.x.douyin-douplus-search-live-room
- tikhub.x.douyin-douplus-search-user-v2
- tikhub.x.douyin-douplus-search-video
- tikhub.x.douyin-douplus-fetch-user-posts
- tikhub.x.douyin-douplus-fetch-video-detail
- tikhub.x.douyin-web-fetch-challenge-posts
- tikhub.x.douyin-web-fetch-user-like-videos
- tikhub.x.tiktok-web-fetch-home-feed
- tikhub.x.tiktok-app-v3-fetch-home-feed

## The 38 tools that are not offered, and why

Each one asks for the customer's login cookie or a password, or answers only for the account of that cookie. Held on 2026-12-30, task O-CATALOG-INPUT-SCHEMA. Their inputs are still the real fields, so the wrapper guard has no exception.

- tikhub.x.bilibili-web-fetch-vip-video-playurl
- tikhub.x.douyin-creator-v2-fetch-author-diagnosis
- tikhub.x.douyin-creator-v2-fetch-item-analysis-involved-vertical
- tikhub.x.douyin-creator-v2-fetch-item-analysis-item-performance
- tikhub.x.douyin-creator-v2-fetch-item-analysis-overview
- tikhub.x.douyin-creator-v2-fetch-item-audience-others
- tikhub.x.douyin-creator-v2-fetch-item-audience-portrait
- tikhub.x.douyin-creator-v2-fetch-item-danmaku-analysis
- tikhub.x.douyin-creator-v2-fetch-item-list
- tikhub.x.douyin-creator-v2-fetch-item-list-download
- tikhub.x.douyin-creator-v2-fetch-item-overview-data
- tikhub.x.douyin-creator-v2-fetch-item-play-source
- tikhub.x.douyin-creator-v2-fetch-item-search-keyword
- tikhub.x.douyin-creator-v2-fetch-item-watch-trend
- tikhub.x.douyin-creator-v2-fetch-live-room-history-list
- tikhub.x.douyin-douplus-calculate-cost
- tikhub.x.douyin-douplus-fetch-analyse-detail
- tikhub.x.douyin-douplus-fetch-analyse-graph
- tikhub.x.douyin-douplus-fetch-analyse-overview
- tikhub.x.douyin-douplus-fetch-promoted-accounts
- tikhub.x.douyin-douplus-fetch-sec-token
- tikhub.x.douyin-web-fetch-user-collection-videos
- tikhub.x.douyin-web-fetch-user-collects
- tikhub.x.tiktok-app-v3-encrypt-decrypt-login-request
- tikhub.x.tiktok-creator-get-account-health-status
- tikhub.x.tiktok-creator-get-account-insights-overview
- tikhub.x.tiktok-creator-get-account-violation-list
- tikhub.x.tiktok-creator-get-creator-account-info
- tikhub.x.tiktok-creator-get-live-analytics-summary
- tikhub.x.tiktok-creator-get-product-analytics-list
- tikhub.x.tiktok-creator-get-product-related-videos
- tikhub.x.tiktok-creator-get-showcase-product-list
- tikhub.x.tiktok-creator-get-video-analytics-summary
- tikhub.x.tiktok-creator-get-video-associated-product-list
- tikhub.x.tiktok-creator-get-video-audience-stats
- tikhub.x.tiktok-creator-get-video-detailed-stats
- tikhub.x.tiktok-creator-get-video-list-analytics
- tikhub.x.tiktok-creator-get-video-to-product-stats

The third tool already blocked by the catalog class, tikhub.x.douyin-douplus-fetch-promotable-item-list, has no optional cookie and is not in this hold list.

## Release condition

Before the merge, and again right after the deploy, the CTO repeats the stored-plan query over stages, recipes, alternates, and contact steps. A failed or partial query is not a clearance. A count that is not zero means no merge until the held-card guard (DT-20261230-held-card-guard) is live. That guard is a separate task. This change does not do it.

## Rollback

Revert the merge.
