# DT-20261213-trial-points: free trial points (O-TRIAL-2/3, D-0603, D-0604, D-0605)

Plan: `commander/tasks/DT-20261213-trial-points/PLAN.md` v2.1 (section «v2.1 binding fixes» is binding).
Stacked PRs, each ≤ 5 files: A1 → A2 → A3 (grant), H (mutant harness), B1-B7 (caps), C1-C5 (sample). Each later PR
puts its notes in its PR body; this file is written once, in A1.

## PR-A1: grant SQL (this PR)
- `supabase/migrations/20261213100000_signup_bonus.sql`: settings (`signup_bonus_enabled` = **false**, points 300,
  daily cap 10 (D-0609; missing setting = 10), start date = apply time), `signup_bonus_claims` (one row per real address, no foreign key, append-only),
  `signup_bonus_events` (append-only except `alerted_at`), `disposable_email_domains` (empty; ops seed it),
  `credit_ledger_kinds` CHECK + `signup_bonus`, `grant_signup_bonus_atomic`, trigger `on_email_confirmed_signup_bonus`,
  `signup_bonus_sweep`, `signup_bonus_backfill`, `signup_bonus_mark_alerted`. service_role only.
- `supabase/migrations/20261213100100_approve_topup_user_lock.sql`: `approve_topup_atomic` byte for byte from
  `20261017181352` plus one line: the per-user grant lock after the topup row lock and after the not-found check
  (v2.1 A2; CR-G2-A P1-1: a missing id still answers `topup_not_found`).
- Lock order (v2.1 L0): user `signup_<uid>` → address key → daily. The grant never locks a topup row.
- Sweep and backfill run in ONE transaction and hold every lock to commit, so they never wait: `signup_bonus_try_locks`
  try-locks the user and address-key locks; a busy user is counted in `skipped` and retried next run (CR-G2-A P1-2).
  Backfill holds two locks per granted user: run it in batches of about 500 (`signup_bonus_backfill(500, false)`,
  repeat until `candidates` is 0) and read `max_locks_per_transaction` first.
- Everything after the source check runs inside the grant's handler (P1-3): a malformed setting leaves a
  `grant_error` event (SQLSTATE in `detail`), alerted and retried by the sweep; the confirming auth update never fails.
- A suspended account (`auth.users.banned_until` in the future) is never granted: the grant answers `suspended`
  (no event, no claim) and sweep/backfill skip it; once reactivated the sweep grants it once (CTO addendum).
- D-0609 early warning: when today's counted grants (backfill excluded) reach half the cap, the grant writes ONE
  `daily_cap_warn` event per UTC day (detail `<grants>/<cap>`, under the daily lock); PR-A2 e-mails it with the alerts.
  The cap-hit e-mail is also sent at most once per UTC day (P2-5). Raise the cap by one setting before a campaign.
- Kill switch (D-0609): `signup_bonus_enabled` ships **false** and only Megz turns it on; no function writes it.
- Migrations are NOT applied by the author. CTO applies after merge. The grant stays off until the caps run in
  enforce mode (PR-B adds that check) and the pre-enable checklist in PLAN v2.1 is done.

## Test and mutants (local scratch Postgres 17, `DIGR_TEST_PG`)
`tests/sql/trial-grant.local-pg.test.ts`: 40 cases, GRANT-PROTECTION §7 + v2.1 A1/A2 races (two backends, B must be
blocked by A via `pg_blocking_pids`). Mutants run by editing one line of the migration in a scratch copy:

| Mutant | Turned red |
|---|---|
| null (no change) | green |
| G1 grant id random | replay / two-session / dots cases |
| G2 gmail dot rule dropped | gmail dots case |
| G2b address pre-check removed | dots case (the claim key still blocks: 23505 → grant_error, one grant) |
| G3 trigger without its wrapper | wrapper case (grant function missing: the confirm must still succeed; CR-G2-A-r2 showed it is not equivalent) |
| G4 points constant 3000 | confirm / setting 123 cases |
| G7 guest check reads metadata | guest case |
| A1 daily lock removed | cap 1 and cap 2 races (B not blocked, both granted) |
| A1 backfill counted toward the cap | backfill-cap case |
| A2 paid check removed | old paying / reverse race / backfill cases |
| A2 approve_topup lock line removed | both approve races |
| claim FK added (cascade) | deleted-account case |
| P1-1 user lock before the not-found check | `topup_not_found` case (not-null violation instead) |
| P1-2 sweep waits (plain lock, no try-lock) | sweep-skip case (sweep blocks while the locks are held) |
| P1-2 backfill waits | backfill-skip case |
| P1-2 address key not try-locked | sweep-skip case |
| P1-3 settings read outside the handler | malformed-setting case (22P02 escapes, no event) |
| P2-2 paid check: top-ups half removed | paid-halves case |
| P2-2 paid check: ledger half removed | paid-halves case |
| P2-3 address key lock removed | key-lock race (B not blocked / grant_error) |
| P2-3 `p_dry_run NULL` writes | dry-run NULL case |
| suspended check removed | suspended case |
| D-0609 warn dropped / on every grant / at the cap / once per user / once ever | warn cases (cap 10, cap 1, race, backfill) |
| D-0609 backfill also warns | none: equivalent (backfill skips step 3, so `v_used` is NULL and the threshold is never true) |
| D-0609 cap fallback 200, shipped cap 200, switch shipped ON | fallback-10 / migration-defaults cases |
| D-1 backfill real run without the switch check | backfill-while-off case (no event, no grant, `disabled:true`; still none after enable + sweep) |
| D-2 backfill call logs `disabled` (switch flipped OFF mid-run) | backfill-while-off grant case (0 events; still none after enable + sweep) |
| N1 NULL / missing switch read as ON (`IS FALSE`) | NULL-and-missing switch case |

The formal harness (template databases, exact invariant fields) is PR H.

## Rollout (CTO after merge; nothing here touches production)
The retry sweep and the admin alerts run from their own cron route `/api/cron/signup-bonus` (PR-A2; the watchdog is
unchanged). Owner step after merge: schedule it with pg_cron every 15 minutes, like `/api/cron/chat-reminder`.
1. Apply both migrations. 2. Seed `disposable_email_domains`. 3. After PR-B in enforce mode and the checklist,
Megz alone sets `signup_bonus_enabled = true` (D-0609; the CTO and bots never do). 4. `select signup_bonus_backfill(<n>, true)` (dry run, allowed before), then `false` only after Megz turned the switch on, logged. A real run while the switch is off answers `disabled:true` and writes nothing (CR-G2-A-r2 D-1).
