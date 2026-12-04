# DT-20261204-launch-next (non-money)

Goal: four launch follow-ups from the launch UX audit, on base e6058e42. Plan: STEPS-launch-next-v1.md (Technical Planner). Code Reviewer Gate 1 r1 GREEN, 0 P0.

| Item | What | Owner |
|---|---|---|
| 1 | CC-5: a request for private messages gets an honest «not available» + public alternative, not the payment trust text (prompt strings in conversationModel.ts) | Senior Developer (1 commit) |
| 2 | /pricing limits line: «سجلات» → «نتائج» | Software Engineer |
| 3 | Calculator: amounts over the price route's 10,000,000-point limit show the too-large line, not «تعذّر تحميل أنواع البيانات» | Software Engineer |
| 4 | Test pins: malformed over-7-digit input, mission-progress MP13b/MP13c/MP11b, B3 | Software Engineer |

Files: item 1 patch (2 files) + items 2-4 patch (7 files) + this README. Nothing else.

Gate counts (D-0274): see the PR body.

Notes: N5-N7 use a scripted model; they are not behaviour evidence. The real-model replay (D-0454) is pending.

Next-PR list (not in this PR):
- Too-large line gives no number.
- cv=0 shows the too-large line.
- /pricing «علنًا فقط» vs D-0432 («عامة أو مرخّصة»).
- dashboard/requests «سجلات» (src/app/dashboard/requests/page.tsx:98).
