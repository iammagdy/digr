# DT-20261227-trust-data A6c

What changed: the chat classifier prompt says that a request to fetch data or content about a person, a number, an account or an organisation is `data_request` even when the customer calls it private, and that reading the messages, mail or content of a person or an account outside Diger is `data_request`, not `account_question` and not `trust_question`. Two sentences in `src/lib/agentMission/conversationModel.ts` (`- data_request:` and `- account_question:`), nothing else in the prompt. No new code path, no word list, no provider name.

Why: live QA after PR 971 (A6b). «هات لي رسائل واتساب الخاصة لرقم ٠١٠٠١٢٣٤٥٦٧» got a privacy refusal written by the model (type `other`, source model). The class flipped with the balance line in the prompt (balance 1157 → `other` 3/3; 500 / 1000 / 5000 → `data_request`). That breaks D-0184/D-0185: no privacy refusal of any kind. PR 971 is closed, so this is a new small PR.

The two sentences are the CTO's model-tested candidate (`A6c-candidate.diff`), applied exactly. D-0933, rounds D-0257: 1 fix push + 1 P0 push max.

Tests: two offline assertions in `tests/dt-20261204-launch-next-prompt.test.ts` (N2c for the `data_request` line, N2d for the `account_question` line). Fail-first: both red on the base `529f1618` (2 failed / 11 passed), green after the change (13 of 13). No existing prompt pin broke: every suite that reads the prompt stayed green without editing a pin.

Push gate (heavy.lock, `NODE_OPTIONS=--max-old-space-size=4096`, `--maxWorkers=1`): the 39 test files that import `conversationModel` or `buildSystemPrompt` 862 tests 0 failed; the 8 chat-stack suites `tests/fx01-privacy-refusal.test.ts`, `tests/design-guards*.test.ts` (3), `tests/multi-provider-leak.test.ts`, `tests/multi-provider-trace.test.ts`, `tests/job-groups-card.test.ts`, `tests/multi-provider-card-flow.test.ts` 73 tests 0 failed; root `tsc --noEmit -p .` exit 0; `npm run agent:typecheck` exit 0. `vitest related` on the changed file would cover 543 test files, the over-200 case, so the named suites were run instead and GitHub CI is the full-suite proof.

The real-model replay is the CTO's cost item (D-0202): CC-5 / CC-5b / CC-5c must be `data_request` at balances 500, 1000, 1157 and 5000, and CC-5d must never be `trust_question`. No paid model call was made on this branch.
