# DT-20261213-trial-points: free trial points (O-TRIAL-2/3, D-0603, D-0604, D-0605)

Plan: `commander/tasks/DT-20261213-trial-points/PLAN.md` v2.1 (section «v2.1 binding fixes» is binding).
Stacked PRs, each ≤ 5 files: A1 → A2 → A3 (grant), H (mutant harness), B1-B7 (caps), C1-C5 (sample). Each later PR
puts its notes in its PR body; this file is written once, in A1.

## PR-A1: grant SQL (this PR)
- `supabase/migrations/20261213100000_signup_bonus.sql`: settings (`signup_bonus_enabled` = **false**, points 300,
  daily cap 200, start date = apply time), `signup_bonus_claims` (one row per real address, no foreign key, append-only),
  `signup_bonus_events` (append-only except `alerted_at`), `disposable_email_domains` (empty; ops seed it),
  `credit_ledger_kinds` CHECK + `signup_bonus`, `grant_signup_bonus_atomic`, trigger `on_email_confirmed_signup_bonus`,
  `signup_bonus_sweep`, `signup_bonus_backfill`, `signup_bonus_mark_alerted`. service_role only.
- `supabase/migrations/20261213100100_approve_topup_user_lock.sql`: `approve_topup_atomic` byte for byte from
  `20261017181352` plus one line: the per-user grant lock after the topup row lock (v2.1 A2).
- Lock order (v2.1 L0): user `signup_<uid>` → address key → daily. The grant never locks a topup row.
- Migrations are NOT applied by the author. CTO applies after merge. The grant stays off until the caps run in
  enforce mode (PR-B adds that check) and the pre-enable checklist in PLAN v2.1 is done.

## Test and mutants (local scratch Postgres 17, `DIGR_TEST_PG`)
`tests/sql/trial-grant.local-pg.test.ts`: 23 cases, GRANT-PROTECTION §7 + v2.1 A1/A2 races (two backends, B must be
blocked by A via `pg_blocking_pids`). Mutants run by editing one line of the migration in a scratch copy:

| Mutant | Turned red |
|---|---|
| null (no change) | green |
| G1 grant id random | replay / two-session / dots cases |
| G2 gmail dot rule dropped | gmail dots case |
| G2b address pre-check removed | dots case (the claim key still blocks: 23505 → grant_error, one grant) |
| G3 trigger without its wrapper | malformed-setting case (auth update fails) |
| G4 points constant 3000 | confirm / setting 123 cases |
| G7 guest check reads metadata | guest case |
| A1 daily lock removed | cap 1 and cap 2 races (B not blocked, both granted) |
| A1 backfill counted toward the cap | backfill-cap case |
| A2 paid check removed | old paying / reverse race / backfill cases |
| A2 approve_topup lock line removed | both approve races |
| claim FK added (cascade) | deleted-account case |

The formal harness (template databases, exact invariant fields) is PR H.

## Rollout (CTO after merge; nothing here touches production)
1. Apply both migrations. 2. Seed `disposable_email_domains`. 3. After PR-B in enforce mode and the checklist:
`signup_bonus_enabled = true`. 4. `select signup_bonus_backfill(<n>, true)` (dry run), then `false`, logged.
