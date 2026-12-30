# OPS-TREG-retired-41 (Tier A, withdraw tools their source has shut down)

TREG marks 41 tools `retired`. We withdraw all 41, so a customer is never offered a tool its source has shut down, and the price sync cannot bring one back by itself. Plan: `DT-20261229-RETIRED-41`, frozen.

## Change

- `data/treg/price_sync.json`, **895 → 935 entries**: 40 new withdrawal-only entries (`was`, `withdrawn`, `since`; no price), and the one existing entry of `dataforseo.x.business-data-social-media-pinterest-live` gains `withdrawn`. No price changes. The revision stays **18**.
- `src/lib/treg/priceRev.ts`: only `PRICE_SYNC_SHA256`.
- `src/lib/treg/priceSync.ts`: a withdrawn tool whose page still says `retired` stays withdrawn (`still_retired`), whatever price the page shows.
- Ship day: each of the 41 public pages was read on 2026-12-30 at 15:48Z and said `retired`. The pages are read again just before the merge; a page that no longer says `retired` stops the merge.

## Customer effect

| state of a plan or job that names one of the 41 | what happens |
|---|---|
| priced, not approved (also as a fallback, finder or verifier) | `plan_changed` at approval: nothing reserved or charged |
| approved, not yet run | released whole, 0 points, asked to plan again |
| interrupted run, delivery not sealed | released whole, 0 points |
| delivery already sealed | settles as sealed, once |
| finished job | unchanged |

Add-ons and re-reads: a saved recipe that names a withdrawn tool has that call refused and tries its next tool; only filled values are charged, and none filled releases the hold. No recipe of this kind is produced today.

## `/services`

1013 → 1011 services, core 39 unchanged.

- Removed: JD "current price" (`46c0bbc`) and Taobao "shop products by seller id" (`44426e4`).
- Cheaper: JD keyword search (`164a571`), 283 points then 21.1 a row → 230 then 15.8.

## Needs left with no usable tool

Copilot answers; similar pages; Beike (community list, resale detail, resale list); Dewu search; JD current price; Doubao answers; the withdrawn video-generation models (Wan, Seedance, Kling, Sora); one Xingtu list (excellent case categories); Instagram explore-section posts; the Pinterest URL-list report.

## The 41 ids

They are the entries of `data/treg/price_sync.json` with `"withdrawn"` and `since` 2026-12-30, plus the pinterest entry above (its `since` is older and unchanged).

## Bringing a tool back

- The price sync writes a `restored` row only when the page no longer says `retired`. The guard knows that exact word only, so a reviewed pull request must read the page status of **every** `restored` row before it merges.
- A page that cannot be read leaves the tool withdrawn (`unverified`).

## Rollback

Revert the merge commit: the 41 are offered again, at the same prices as before, and the guard goes with it. They are shut down at the source, so calls to them are expected to fail. Do this only if the withdrawal itself broke something else. No database change and no migration.

## Not changed

The gateways, pricing code, settlement and ledger, `catalog.ts`, `endpoint_holds.json`, migrations. Routed estimates are the same as before (a routed parent still takes its dearest sibling, sold or not).
DT-20261229-RETIRED-41: those 9 missions' planning digests are back at 800a18b32e1cce56: the 3 held TikTok ids are now withdrawn, so catalog_search no longer counts them as hidden (3 -> 0); the listed tools, every other mission and every selector digest are unchanged
