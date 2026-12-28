# DT-20261227-trust-data A6b

What changed: the chat classifier prompt no longer sends a private-message ask to `other`, and no longer tells the model that unpublished messages are always unavailable or that it must offer a public alternative. The brief-mode line no longer says private personal data is never collected. The plan card and the chain card drop one limit sentence. No new Arabic sentence.

Why: Megz D-0184/D-0185, via PLAN-A6 section 6 and A6-FROZEN. Phones, email, and contact data stay `data_request`. The charge-timing sentence, the scam example, the doubt line, and `NO_ROUTE_AR` stay.

D-0202: the 5/5 real replay of this prompt is a CTO cost-card item. No bot makes a paid call for it.

Push gate on this branch: 9 files, 83 tests, 0 failures; root tsc 0; agent typecheck 0. `vitest related` was not run: the three product files sit under the chat stack (1381 test files), which is the order's over-200 case. The run was the five named tests, `tests/fx01-privacy-refusal.test.ts`, and `tests/design-guards*.test.ts`.

Fix push 1/1 (D-0929, D-0257): the CTO real-model replay on 3fb0a296 scored 131/140, and the only regression was CC-3 «اكتبلي قصيدة» (1/5 against 5/5 on main). Cause: the A6b edit of the `other` line in `src/lib/agentMission/conversationModel.ts` deleted «وreply هنا إلزامي» together with the privacy clauses, so the model may answer a creative ask with an empty reply and the customer gets the clarify line instead of a reply. Fix: the `other` line says again that the reply is required: «وreply إلزامي مع other: ردّ قصير صادق بكلماتك على ما كتبه العميل.» (one sentence, after «(مثل توليد صور أو فيديو).»). No privacy wording came back, and one prompt-test assertion pins the new sentence.
