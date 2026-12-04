# DT-20261204-no-minimum-2

## Goal
This PR does the «Next PR» list of #763 (DT-20261203-no-minimum) and closes one live gap. In live case A, a listed YouTube search card showed and charged 5 points a row (max 10), while /services showed 5.5.

## Decisions
- **D-0434:** a provider-free plan sends a zero route ceiling on the wire.
- **D-0437:** no customer charge goes up in this PR.
  - Listed capabilities keep their reviewed listed tariff (`!listedRate` stays in price.ts).
  - /services shows the unit the card charges (page = card).
  - F = 5.5 points a row applies only to NON-listed provider-free missions.

## What each part changed
- **P1 (B1, Tier A), `agent/src/gateway.ts`:** a plan sold as provider-free (`zeroSpendOnly`) sends every admitted documented-free call like the free poll: no job hold, no budget reserve, `X-Treg-Route-Max-Cost: 0`. Paid and listed plans are unchanged.
- **P2, `openPlanFacts.ts`:** the plan facts use the stored public line `price.minimum_line_ar` when it is present; otherwise they rebuild it as before.
- **P3, page = card:** a /services row of one listed capability shows that capability's 1-row card unit, from `listedCardUnitOf` (server only). Every other row is unchanged.

| /services row | Page before → after | Card unit | Charge change |
|---|---|---:|---|
| YouTube keyword video search | 5.5 → 5 | 5 | none |
| YouTube channel videos | 5.5 → 5 | 5 | none |
| YouTube video comments | 5.5 → 0.275 | 0.275 | none |
| TikTok video comments | 2.75 → 0.275 | 0.275 | none |
| Facebook post comments | 8.25 → 1.034 | 1.034 | none |
| Facebook user posts | 7.425 → 3.4485 | 3.4485 | none |

- **P3, wallet «smallest request»:**
  - `src/lib/server/walletSmallestHold.ts` computes the smallest 1-row hold on the server, with the card's price function. Today that is **1** point (one listed comment). The provider-free 1-row hold is 7.
  - `/api/wallet/history` returns only the number `smallestHoldPoints`. The wallet shows «below minimum», «small balance» or the example chips.
  - No provider metadata, listed rate or catalog file is in any browser bundle (new guard W5, plus both existing browser guards).
- **P3, rename and catalog rule:**
  - «تحويل اسم مستخدم جيت هب إلى ملف شخصي» → «تحويل اسم مستخدم مطوّر إلى ملف شخصي».
  - A catalog test: no service name contains another platform's name.

## Money controls (pinned in tests)
- **Free plan on the wire:**
  - wire ceiling 0, job hold 0, daily reservation 0 (it was 0.009454 on the first call);
  - a reported charge is recorded before any retry, and the next call is refused `free_plan_charged`.
- **Paid plans:** ceiling, hold and reserve are unchanged (0.009454 in the test).
- **Listed prices:**
  - live case A stays 5 / max 10 / hold 10;
  - 1,000 listed YouTube comments with a free primary stay 0.275 / max 275;
  - a listed stage without sealed funding stays at its tariff.
- **Unchanged otherwise:**
  - non-listed provider-free 5.5 / 11 / 13;
  - one free row 6 / 7;
  - legacy 200-minimum plan 200 / 209.
- **Untouched:** SQL, stageWeights, missionSettlement, finalize and the planner.
- **Tests:**
  - `tests/dt-20261204-no-minimum-2-money.test.ts` (with a real-client header spy);
  - `tests/dt-20261204-no-minimum-2-plan-facts.test.ts`;
  - `tests/dt-20261204-no-minimum-2-catalog.test.ts`.
- **Mutants killed:**
  - zero ceiling off;
  - zero ceiling for non-free plans;
  - F re-enabled on listed rows;
  - listedRate imported in the wallet client.

## P5 digest note
The pinned /services digest in `tests/dt-20261204-personal-data-listing.test.ts` (P5) changed from `3f32bf3d…` to `c344f546…`. The only causes are the 6 listed rows' units (the approved D-0437 tariff) and the one approved rename. Every other row is byte-identical.

## Review rounds (D-0257)
1. Gate 1 r1 was RED (P0): the wallet client would import internal provider metadata. Fixed: the server computes the number and the API returns only that number.
2. Gate 1 r2 was GREEN.
3. The HoCR pre-push check is pending.

## Next PR
