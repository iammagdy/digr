# DT-20261214-douyin-collects-withdraw — withdraw one TikHub Douyin endpoint (data only, D-0427 mechanism)

## What
`data/treg/price_sync.json` adds ONE entry with `withdrawn: true` (no rate change): `tikhub.x.douyin-web-fetch-user-collects-videos`. It goes through the existing loader path: `priceSyncFile.ts` → `catalog.withdrawnIds` → `isSellable` false. So the planner, the candidate lists and /services no longer offer it. No code changes except the `PRICE_SYNC_SHA256` pin in `src/lib/treg/priceRev.ts` (data pin, updated with the file).

## Why
The Provider Analyst report (2026-12-14, not verified beyond the catalog) says TREG changed this endpoint from GET + query to POST + JSON body and added a REQUIRED `cookie` field: the Douyin login cookie of the list's owner. A customer cannot give a Douyin session, so every call would fail. Our snapshot still lists it as GET with collects_id / max_cursor / counts, so the planner could pick it.

## Effect
- 1 of the 284 TikHub Douyin endpoints leaves the sellable set (283 remain, data byte-identical, same prices).
- No /services row changes (the endpoint backs no listed row), no price or revision change (`CATALOG_PRICE_REV` stays 5, file revision stays 5).
- A card or saved plan that still names it ends as `plan_changed` before any quote, hold or reserve, 0 points (existing guard `catalogPriceGuard.ts`, D-0428 context; at run time `usesWithdrawnTool` in `agent/src/runMission.ts` releases an approved hold whole).

## Not touched
- `data/treg/treg_catalog_sellable.json` (frozen snapshot, sha pinned in `treg_catalog_index.json`): moving the id into its `excluded.own_account` list would mean regenerating the snapshot and index; not the D-0427 path.
- Every other endpoint, all money code.

## Restore later
Only with a new contract that has a cookie input a customer can provide (none today). Until then the entry stays.

## Test
`tests/dt-20261214-douyin-collects-withdraw.test.ts` (D0–D4). Two existing pins moved with the file: `tests/endpoint-holds.test.ts` test 6 (file hash) and W0 of `tests/dt-20261203-treg-ce-v2-withdraw.test.ts` (now looks at CompanyEnrich ids only).
