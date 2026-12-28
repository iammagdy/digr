# DT-20261227-trust-data A6b

What changed: the chat classifier prompt no longer sends a private-message ask to `other`, and no longer tells the model that unpublished messages are always unavailable or that it must offer a public alternative. The brief-mode line no longer says private personal data is never collected. The plan card and the chain card drop one limit sentence. No new Arabic sentence.

Why: Megz D-0184/D-0185, via PLAN-A6 section 6 and A6-FROZEN. Phones, email, and contact data stay `data_request`. The charge-timing sentence, the scam example, the doubt line, and `NO_ROUTE_AR` stay.

D-0202: the 5/5 real replay of this prompt is a CTO cost-card item. No bot makes a paid call for it.

Push gate on this branch: 9 files, 83 tests, 0 failures; root tsc 0; agent typecheck 0. `vitest related` was not run: the three product files sit under the chat stack (1381 test files), which is the order's over-200 case. The run was the five named tests, `tests/fx01-privacy-refusal.test.ts`, and `tests/design-guards*.test.ts`.
