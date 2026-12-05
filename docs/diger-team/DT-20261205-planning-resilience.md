# DT-20261205-planning-resilience

Non-money; Part A gated by Head of Code Review. Base origin/main 4e255ece. Decisions D-0470 / D-0471.

| Part | What changes | Files |
|---|---|---|
| A | A funded scope that does not fit the request hands over to the ordinary catalog path instead of ending the request (five pre-send refusals; a broken row contract stays loud). No funded send, hold or ledger row happens before them. | agent/src/llmPlanner/planner.ts, tests/treg-company-admission.test.ts |
| B | The requeue text is true per phase: a planning requeue says it plans again; an execution requeue keeps "from where it reached". | agent/src/runMission.ts, tests/planning-resilience-requeue-text.test.ts, tests/restart-requeue.test.ts, tests/agent-memory-phase3.test.ts |
| C | After a requeue, a queued mission shows a new true sentence every 12 s instead of staying silent. | src/lib/agentMission/requeueWait.ts, customerView.ts, tests/planning-resilience-queued-ladder.test.ts |
| D | Card read bound, honest connection line after 15 s with no good read, 503 on a read error (READ_UNAVAILABLE_AR, Designer copy). | AgentMissionCard.tsx, missionPoller.ts, customerActions.ts, tests/planning-resilience-card-reads.test.ts |
| E | Memory report only; no code in this PR. | none |

Full plan: PLAN-DT-20261205-planning-resilience.md in the team handoff folder.
