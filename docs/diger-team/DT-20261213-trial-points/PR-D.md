# DT-20261213-trial-points part D: the abandoned-chat reminder (non-money)

Plan: `/srv/diger-team/commander/tasks/DT-20261213-trial-points/PLAN-D-reminder.md` (sha256 5fa10202…3c66f), Gate 1 GREEN (`G1-D.md`).
**OFF until `CHAT_REMINDER_MODE` is set.** **Live behaviour not verified** (the tests use a fake database; the owner's `dry_run` stage is the live check).

Decision D-0600 (Megz, 2026-12-13). One friendly Egyptian-Arabic e-mail brings a customer back to a chat they left before any price.
This is a separate PR from the money part (A+B+C). It does not touch the wallet, the ledger, holds, pricing, caps, the trial grant or any SQL.

## The rule (stored state, never words)
A chat is "left before a price" when ALL of these hold (`abandonedBeforePrice` in `src/lib/server/chatReminder.ts`):
- its mission is `needs_input` (the platform asked ONE question and waits), has no `job_id` (nothing was ever held), is not an add-on row, and its `plan_public.stages` is empty (no price card);
- no mission of the same chat ever had stages, a job or a priced status (`plan_ready/approved/executing/completed`), and no message of the chat carries an old-style `quote`;
- nothing in the chat is newer than 24 h (the newest message and the mission's own `updated_at`);
- the mission is not older than 66 h (a waiting request expires at 72 h, `src/lib/requests/expiry.ts`; the link must open a live request).

## Who and how often
- One reminder per chat for ever: the claim is the in-app notice with the deterministic id `notif_remind_<conversationId>` (primary key). No new table, no migration.
- At most one reminder per customer per 24 h (read from the same notices), at most 10 per run, 100 candidates read per run.
- Only a real address confirmed by the sign-in service (`isEmailConfirmedByAuth`), never a guest, never an account that is banned (suspension or deletion grace: `banned_until` in the future, reason `user_not_eligible`), never when the customer switched «تذكير بطلب لم يكتمل» off in settings (default on).
- At most once: the claim is written before the e-mail; a failed e-mail is not retried (the in-app notice stays).
- Every unreadable answer (a failed read) sends nothing.
- Logs: the sweep returns counts and fixed reason codes only; no address, id or name is logged. The route logs one fixed string on failure.

## The e-mail
The existing `job-update` template (no Edge Function change, no redeploy). Words (Designer reviewed, `COPY-D.md`; all pass `checkCustomerText`):
- Preheader: «سؤال واحد بسيط ونكمّل من مكان ما وقفت.»
- Subject and heading: «طلبك لسه مستنيك»
- Lead: «سألناك سؤال بسيط عن طلبك وفضلنا مستنيين إجابتك عشان نجهّز لك الخطة.»
- Detail: «طلبك محفوظ زي ما سبته، ومفيش حاجة اتخصمت من رصيدك.»
- Button: «كمّل طلبك» to `https://diger.tech/dashboard/chat?c=<conversation>`
- Unsubscribe: the template footer links to settings; the settings page has the new switch. A one-click signed link is NOT in this PR (it needs middleware, an env secret and an Edge Function change: owner approval).

## Off by default: the owner turns it on (not part of the merge)
1. Set the environment variable `CHAT_REMINDER_MODE=dry_run` (counts only, nothing sent). Call the route once and read the counts. Then `live`. Exact words only, no trim and no lower-case: `live` and `dry_run` work; unset or anything else (`LIVE`, ` live `, `Live`) = off.
2. Schedule it about every 30 minutes with pg_cron, the same pattern as `docs/proposals/08_pg_cron_driver.sql` (Vault secrets `diger-cron-secret` and `diger-app-base-url`; `net.http_get` to `/api/cron/chat-reminder` with the Bearer secret; `cron.unschedule` first). SQL is Tier A: Lead Architect or the owner reads it before it is pasted. NOT APPLIED here.

## Rollback
Set `CHAT_REMINDER_MODE` to anything but `live`/`dry_run` (instant), or `cron.unschedule`, or revert the PR. Sent e-mails cannot be recalled; the in-app notice rows are harmless.

## Not covered
The old non-agent chat, a chat with no mission, a refused/failed/cancelled chat, and a chat where the question was already answered (the mission moved on).

## Tests
`tests/dt-20261213-chat-reminder.test.ts` (27 tests): the rule and its counter-cases, once per chat, no second run, race, price cases, a customer who came back, address and switch cases, daily cap, link, off/dry_run, failed reads, failed e-mail, caps, no counts of ids, copy check, route and footprint.
