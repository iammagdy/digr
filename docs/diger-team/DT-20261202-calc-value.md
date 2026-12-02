# DT-20261202-calc-value — Instant Public Calculator

## What & Why
Replaces the old request-box / agent-mission / polling flow on `/calculator` with an instant, zero-LLM calculator backed by the same `priceMissionByCode` charge formula (`src/lib/calculator/math.ts`, `src/lib/calculator/rates.ts`, `src/lib/calculator/copy.ts`, `data/calculator/examples.json`).

- **Direction A («معايا كام؟»):** EGP input or preset chips (`TOPUP_PRESET_POINTS`) → points + per-example-shape counts (`hold(n) <= P`) + minimum-request count (with P0-2 guard).
- **Direction B («عايز كام؟»):** Pick an example shape + count → instant `maxChargePoints` / EGP + smallest covering package + over-cap / ceiling state.
- **Server-computed pricing, zero cost exposure:** `GET /api/calculator/value` (precomputed presets + metadata) and `GET /api/calculator/price` (debounced 150 ms for free input and Direction B). Neither route exposes `markup`, `costPerRowUsd`, or `unitPoints`. Both export `force-dynamic`, return `public, max-age=60, s-maxage=60` on 200 (no `stale-while-revalidate`), and `Cache-Control: no-store` on 400/429/503.
- **Removed:** `src/components/calculator/MissionEstimator.tsx` (which held the only `AbortSignal.any` in `src/`) and `src/app/api/calculator/estimate/route.ts`. Replaced with a single chat link (`/register` for guests, `/dashboard/chat` for signed-in users via `useOptionalUser()`).

## Rollback
Revert this PR (`git revert <merge-sha>`). No database migrations or shared pricing-engine edits were made.

## Follow-ups (Out of Scope Here)
- `src/lib/missionPoller.ts:34` silent swallow on the chat card.
- Fixed per-item prices for news/companies/people/places and yield factor in the charge path.
- Catalog cost drift check for `data/calculator/examples.json`.
- Remove unused `calculatorCardOf` / `/api/calculator/cap` if no longer needed.

## Removed / Replaced Assertions in Existing Tests (Plan §6 & CR N3)
1. `tests/calculator-estimator.test.tsx`: Rewrote the 4 cases for `<Calculator />` (`calculator-root`, `calc-budget-input`, `/api/calculator/value`, `/api/calculator/price`, no `/api/chat` or polling, kept `لا يُخصم أي رصيد أثناء المحادثة أو إعداد الخطة` and added `بتدفع بس للي يوصلك`).
2. `tests/audit-phase2-flow-clarity.test.tsx` & `tests/ui-pass-1.test.tsx`: Removed `card.priceFacts.map` and `/api/calculator/estimate` reads that belonged to the deleted card/route; pointed page/component assertions at `<Calculator />` (`calculator-root`).
3. `tests/public-pages-people-and-latin.test.tsx`: Pointed page/component checks at `<Calculator />` instead of `<MissionEstimator />`.
4. `tests/security-hygiene.test.tsx`: Updated `fetch("/api/calculator/estimate"` → `fetch("/api/calculator/value"` and `estimate-request` → `calc-budget-input`; kept `PROVIDER_NAME_PATTERN` checks.
5. `tests/mission-duration.test.tsx`: Removed `MissionEstimator` / `estimate/route.ts` reads (expected-time belonged to the card); asserted `Calculator.tsx` does not compute mission duration.
6. `tests/wallet-and-public-fixes.test.tsx`: Replaced `MissionEstimator.tsx` noun-card read with `Calculator.tsx` no-`سجل` check.
7. `tests/fx-m2-calculator-card.test.tsx`, `tests/live-cap-surfaces.test.ts`, `tests/phase1-live-driver.test.ts`, `tests/mission-estimate.test.ts`: Removed only the cases that imported/called `POST /api/calculator/estimate`; kept all pure `calculatorCardOf`, `estimateMission`, `capGet`, and `SegmentPage` cases.
8. `tests/public-calculator-phase-d.test.ts`: Replaced `ج.م` / `العمل المسلَّم فعليًا` with `جنيه` / `بتدفع بس للي يوصلك` / `لا يُخصم أي رصيد أثناء المحادثة أو إعداد الخطة` across `page.tsx` + `Calculator.tsx`; kept ban on `تقريبًا|تقريبي|حوالي|≈|approximate` except the single column header `تقريبًا لطلب زي ده`.
9. `tests/server-wording.test.ts`: Moved `الخادم` ban to `page.tsx` + `Calculator.tsx` + `honestDisplay.ts`; removed the deleted `نفس معادلة التسعير المعتمدة في النظام عند إصدار عرض السعر` sentence check.
