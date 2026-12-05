# DT-20261205-size-one-pr (Tier A, one size PR: D-0452, D-0468)

Plan r2 in the team handoff (PLAN, CASES, STEPS, MUTANTS, REPLAY, COPY). Gate 1 r2 RED (4 P0) → CTO decision D-0468 (no plan r3; it overrides r2 where they differ). Product: D-0464, D-0465, D-0467.

**Rule:** the number of companies (and of people per company) reaches a company send, a card or a hold only when it is PROVEN or CONFIRMED.
- Proven means evidence: exactly one number in all the customer's words, directly before the catalog's company noun, the model agreeing (value and quote), and the noun mentioned once.
- Confirmed means the customer answered our one code-built count question.
- Anything else gets that question, with every number offered.

**Code:**
- `src/lib/agentMission/countEvidence.ts` (pure): scanning, the decisions, the COPY.md question and replies, the publication equality check, and the trusted identity (company-list capability ids; the catalog noun from `item_noun_ar`, with the placeholder noun aside).
- `agent/src/llmPlanner/planner.ts`: `companyCountGate` runs after the route check, before the hand-over, the funded route and every probe. There is a defensive check before `probeStep`, and `workerCountAsk`.
- `agent/src/llmPlanner/run.ts`: the stored count question.
  - `settleCountAnswer` reads the reply before any send. `COUNT_QUESTIONS_MAX` = 2; past it, the honest end with 0 points.
  - The count Q/A is never fed back as the customer's words.
- `agent/src/gateway.ts`: `count_unproven`. While planning with a null proof, every company-list send is refused before any record, reservation or request.
- `agent/src/runMission.ts`: the proof lives for the run and keys every planning gateway. The publication check runs before every `plan_ready`: recovery choice, planner, legacy/size-fallback, and code-built. A refused send or an unproven plan becomes the count question.
- `src/lib/agentMission/plan.ts`: the one company-list root is priced from the proof, and the people under it from the confirmed number per company. No proof → `countUnconfirmed`.
  - D-0468 r4b: only the model's own proposal (`companyShortAllowed`, set by `propose_plan`) may plan fewer companies than the proof, with a source-shortage reason; the people are the planned companies × the confirmed number. Code-built and recovery plans stay strictly equal. The publication check accepts the short card only through the plan's `quantity` (this root, asked = the proof, a non-empty reason) or the planner's compiled mark (r4a).
- `src/lib/agentMission/stage3/b2bPlan.ts` / `b2bPlanning.ts`: `counts` (the proven pair) is the only count the code-built plan prices.

**Tests:**
- New suites: size-one-count-evidence, size-one-gate, size-one-gateway, size-one-answers, size-one-plan, size-one-code-built.
- treg-company-old-path: a D-0468 describe. Its worlds start from a seeded confirmation (`tests/helpers/countSeed.ts`).

**Merge gate:** CI green, Gate 2 GREEN, then the real-model replay (REPLAY.md, D-0465: 18 rows, cap $6), run by CTO on the test key.
