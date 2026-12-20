# DT-20261220-fiber-both-price: never under-charge Fiber github→linkedin `outputType`

## Problem
`fiber-ai.people.github.to_linkedin.trigger` is priced at one per-record rate: 0.10 USD (5 TREG credits). It is the `linkedin` price, which is also TREG's default.
The input `outputType` (`linkedin | email | both`) switches TREG to a different per-person price: `both` = 8 credits (0.16 USD), `email` = 3 credits.
The price-sync file has no per-parameter pricing, and the snapshot had no enum on the input. So a call with `outputType: "both"` was held and charged at 0.10 USD while TREG billed 0.16 USD: an under-charge on every person.

## Fix: refuse the values the price does not cover (the order's second option)
Pricing by the value actually sent needs per-parameter prices, which the price-sync shape does not support. So the endpoint is narrowed to the value its price covers.
- `data/treg/endpoint_metadata_overlay.json`: new reviewed field `input_overrides.outputType.enum = ["linkedin"]` plus a note.
- `src/lib/treg/inputEnums.ts` (new): reads and validates `input_overrides` (a malformed overlay throws at load), and provides `declaredEnumViolation(endpointId, params)`.
- `src/lib/treg/catalog.ts` `applyEndpointMetadataOverlay`: sets the input's enum and note, so the planner and the agent see `linkedin` only. The planner's `clean()` already drops values outside an enum. It throws if the input is missing from the snapshot.
- `agent/src/gateway.ts` step 4: any other value is refused as `missing_params` before any reserve or call.
- `src/functions/shared/tregClient.ts` `executeTregCall`: any other value is refused before any request is sent (`endpoint_blocked` / `undeclared_input_value`, 400, cost 0). This covers every path: website, worker and funded.
- An absent value passes, because TREG then uses its default, `linkedin`, which is the priced value.

## Price revision: not bumped (deviation from the #916 pattern)
No price changes. `price_sync.json`, `CATALOG_PRICE_REV` (11) and `PRICE_SYNC_SHA256` stay the same, and no amounts or digest pins move. A rev bump would mark a price change that did not happen, and would churn every price pin.
SpyFu is not in this PR.

## Proof
- `tests/dt-20261220-fiber-both-price.test.ts`: 9 tests.
  - The data and the catalog show the enum. A malformed overlay throws.
  - Must-pass and counter-cases of `declaredEnumViolation`, including another endpoint and `__proto__`.
  - Gateway: `both` and `email` are refused with no call. `linkedin` and an absent value are sent.
  - TREG client: `both` sends no request and costs 0. `linkedin` sends one request.
- Fail-first: with the gateway and client changes reverted, the 2 refusal tests fail; the rest pass.
- Gates (under heavy.lock, --maxWorkers=2):
  - root tsc and agent typecheck: 0 errors;
  - the 73 test files that use the gateway, client or catalog view: 1933 passed, 3 skipped;
  - overlay, catalog and price-pin suites: 37 files, 548 passed.

## Rollback
Revert the PR. No data or migration is involved.
