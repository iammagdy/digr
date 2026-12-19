# DT-20261219-np12-count-words — PR-B (the honest count-stop e-mail) — Senior Developer

- **Task:** DT-20261219-np12-count-words (NP-12), PR-B = the honest count-stop e-mail (non-money).
- **Owner:** Senior Developer (D-0199 — customer text builder). **Base:** `origin/main` `31dc43d1`. **Branch:** `team/DT-20261219-np12-count-stop-notice`.
- **Steps:** `/srv/diger-team/architect/work/DT-20261219-np12-count-words/PLAN.md` (sha 857f81d7) §3, steps B1–B5. Reference diff `v2/partB.diff`.
- **Copy:** `commander/tasks/DT-20261219-np12-count-words/COPY-DESIGNER.md` **verbatim** (UI/UX Designer approved).
- **Gate 1 r2 (HoCR):** GREEN on this plan.
- **No money:** no price, points, hold, pin, catalog or SQL change. `validCount`, the cap (`COUNT_QUESTIONS_MAX`), `countPublicationIssue` and the `COUNT_TERMINAL_*` texts are untouched. 0 USD, 0 provider/model calls, no production.
- **No PR-A file:** `numberWords.ts` and `countEvidence.ts` (PR-A, Lead Architect) are NOT touched. **No PR-2 / NP-11 file:** `plan.ts`, `tools.ts`, `run.ts`, `planner.ts` are NOT touched.

## What changed (B1–B5)

| Step | File | Change |
|---|---|---|
| B1 | `src/lib/agentMission/notices.ts` | `MissionNoticeFacts.cause` accepts a third value, `"count_unconfirmed"`: the request stopped because our count question got no clear answer. |
| B2 | `src/lib/agentMission/notices.ts` | A new notice branch BEFORE the plain `unserved` branch: the count stop says «الأعداد لم تتأكد» (suffix, preheader, heading, lead, title) — never «خارج مصادرنا», no provider name, 0 charged, no search started, and how to re-send. Copy verbatim from `COPY-DESIGNER.md`; the named mission uses «${t}», the unnamed one does not render empty guillemets. |
| B3 | `agent/src/runMission.ts` | ONE line: the terminal branch of `stopForCount` now tells the notice the cause (`cause: "count_unconfirmed"`) plus one comment. The other 9 identical `tell(...)` lines in the file are byte for byte unchanged. |
| B4a | `tests/np12-count-stop-notice.test.ts` (new) | The M5 case of the plan: the count-stop notice (title, body, subject, preheader, heading, lead) has no «خارج مصادرنا» / «غير متاح بمصادرنا» and names «الأعداد»; the plain `unserved` notice keeps its old wording. |
| B4b | `tests/treg-company-old-path.test.ts` | The G6/M14 runner pin (HoCR G1 P2-3, MU-E): the world's `notify` is captured, and the ONE notice of that end is `{kind "unserved", jobId null, facts {…0…, cause "count_unconfirmed"}}`. |

## What the customer reads now

| | before | after |
|---|---|---|
| count stop (our count question got no clear answer) | «طلبك غير متاح بمصادرنا الحالية» / «خارج مصادرنا حاليًا» | «توقف طلبك قبل تأكيد الأعداد» · «الأعداد لم تتأكد» · «لم يُخصم شيء، توقف الطلب لأن الأعداد المطلوبة لم تتأكد.» |
| any other unserved notice | «خارج مصادرنا حاليًا» | unchanged (byte for byte) |
| `ourFault` / `empty` notices | as before | unchanged (byte for byte) |

## Gates (local, offline, 0 USD)

All runs under `flock /srv/diger-team/shared/heavy.lock`, offline, 0 USD, no provider or paid model call.

- `npx tsc --noEmit -p .` → exit 0
- `npm run agent:typecheck` → exit 0
- `git diff --check` → clean
- B5 named suites: `tests/np12-count-stop-notice.test.ts`, `tests/treg-company-old-path.test.ts`, `tests/agent-notices.test.ts`, `tests/agent-notices-and-requests.test.ts`, `tests/notice-wording.test.ts`, `tests/dt-0119-13-notices.test.ts`, `tests/size-one-answers.test.ts`, `tests/treg-company-admission.test.ts`, `tests/design-guards.test.ts`, `tests/design-guards-allow-monotonic.test.ts` → **10 files, 389 passed, 0 failed** (log `/tmp/opencode/np12b-b5.log`)
- `vitest related` on the two changed source files (`notices.ts`, `runMission.ts`) → **217 files passed (217)**, **3817 tests passed (3817)**, 0 failed, exit 0 (log `/tmp/opencode/np12b-related.log`)
- design-guards: 0 unexpected, allow-list file unchanged
- Mutants: **MU4** (the B2 condition never true) → `tests/np12-count-stop-notice.test.ts` red (1 failed); **MU-E** (the B3 cause dropped) → the G6/M14 runner test red (1 failed)
- Fail-first on base (the two source files reverted to `31dc43d1`): the two new tests red — `tests/np12-count-stop-notice.test.ts` (M5) and the G6/M14 runner pin — 2 failed / 97 passed

**Needs Megz:** review and merge decision (the PR stays draft until CTO orders the push).
