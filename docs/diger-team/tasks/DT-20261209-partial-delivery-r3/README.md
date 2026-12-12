# DT-20261209-partial-delivery-r3

- **Task:** `DT-20261209-partial-delivery-r3` (D-0523) — repeat missing-part lines (`unserved_result_ar`) on the orders page and completion e-mail.
- **Changes:** Added shared `unservedResult` / `lineGuard` helpers and `UnservedResultNote` component, wired them into `customerView.ts`, `notices.ts`, `missionNotify.ts`, and `dashboard/requests/page.tsx`.
- **Invariants:** When there are no missing parts, the orders page and completion e-mail outputs remain byte-identical; no money, pricing, or settlement logic is touched.
- **Gate:** Code Reviewer Gate 1 r1 GREEN (0 P0); `patch/02-p5-reason-trim.DEFERRED.patch` is not applied.
- **Tests:** `tests/dt-20261209-unserved-orders-email.test.ts` plus `tests/design-guards.test.ts`.
