# DT-20261204-mission-progress-2 (non-money, D-0457 one fix PR)

Plan: STEPS-DT-20261204-mission-progress-2.md (Technical Planner). Gate 1 r1 GREEN, 0 P0 (Code Reviewer). Base main 5da51050.

- Item 1 (Senior Developer, commit 4e5a5fff): live discovery progress lines during planning (agent/src/discoveryProgress.ts, hook in runMission.ts).
- Item 2: the running step shows its sample count; holding line from 10 s.
- Item 3: queued + idle worker shows «طلبك في الانتظار وسيبدأ تلقائيًا. لم يُخصم منك شيء.» in one slot (no repeated live/holding line).
- Item 4 (option B): early memory recycle at 15 s when memory blocks admission, a mission waits and this worker is idle; one internal admin note after a memory hold. The admit limit is unchanged.
- Designer risks 1 and 2 are covered by tests (mission-progress-2-visible, -card).

Merge gate (CTO): 5/5 live missions on diger.tech by QA, no silent stretch over 15 s.
