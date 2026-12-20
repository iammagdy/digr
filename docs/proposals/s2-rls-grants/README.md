**DO NOT MERGE before the owner has applied 00_ → 01 → 02_ on production and the smoke passed.**

# DT-20261220-S2: RLS and grants hardening (owner-applied)

**OWNER APPROVAL REQUIRED:** `supabase/migrations/20261220130000_s2_rls_grants_hardening.sql` (new) and its copies in `docs/proposals/s2-rls-grants/*`.
Applying this to prod is done by **Megz only** (D-0669). **Merging this PR DOES change prod:** the Supabase GitHub integration applies every new `supabase/migrations/*.sql` to production on merge to main (team records: #871 auto-applied on merge, BOARD.md:645). `[skip deploy]` stops only Vercel; the Supabase integration does not read it.

Order (CTO D-0678):
1. Owner approval.
2. Megz runs on prod: `00_verify_before_apply.sql` (no STOP) → `01_s2_rls_grants_hardening.sql` → `02_verify_after_apply.sql` (13/13 PASS) → the smoke list below.
3. Only THEN merge this PR. The integration re-runs the same file on merge (a hand apply is not recorded in `schema_migrations`); that re-run is a proven no-op (re-apply tests R1–R2, and the snapshot is kept, not overwritten).
4. If prod is rolled back, this PR is **never merged** (close it or drop the migration file).

Plan: `architect/work/DT-20261220-S2-rls-grants/PLAN.md` (r2). HoCR Gate 1 r1 GREEN. This PR applies P1-1, P1-2, P1-3 and P2-1 to P2-6.

## Files
| File | What it is |
|---|---|
| `supabase/migrations/20261220130000_s2_rls_grants_hardening.sql` | The migration. One `BEGIN … COMMIT` with `SET LOCAL lock_timeout = '5s'`. It is idempotent: running it again changes nothing. |
| `01_s2_rls_grants_hardening.sql` | Byte-identical copy of the migration, for the owner to paste into the SQL editor. A test checks that the two stay the same. |
| `01_s2_rls_grants_hardening.rollback.sql` | Rollback. It restores every privilege that PUBLIC, anon and authenticated had, from the snapshot the apply took. It never turns RLS off. |
| `00_verify_before_apply.sql` | Read-only. **One SELECT, one result table** (`check_id, result, detail`). Each row is STOP, PASS, INFO or REVIEW. |
| `02_verify_after_apply.sql` | Read-only. **One SELECT, one result table**. Checks A1 to A13, and each row is PASS or FAIL. |

## What changes for each role
| Role | Before (prod) | After |
|---|---|---|
| **anon** | Table grants on all public tables, including TRUNCATE, REFERENCES and TRIGGER. RLS hides rows, but TRUNCATE ignores RLS. | Loses TRUNCATE, REFERENCES, TRIGGER and MAINTAIN everywhere. Gets **nothing** on credit_ledger, settings_private, conversations, messages or profiles (before, RLS already gave anon 0 rows; now it gets "permission denied"). settings_public SELECT stays, so logged-out pricing still works. |
| **authenticated** | The same broad grants, plus credit_ledger INSERT, settings_private SELECT, and profiles UPDATE(sender_name, sender_phone, updated_at). | credit_ledger: SELECT only (own rows, by policy). settings_private: nothing. conversations: SELECT + UPDATE(title). messages: SELECT. profiles: SELECT + UPDATE(avatar_path). All other tables keep their verbs minus TRUNCATE, REFERENCES, TRIGGER and MAINTAIN. |
| **PUBLIC** | Table grants that come from defaults. | None on any public table. |
| **service_role** | ALL (BYPASSRLS). | **Unchanged.** The test proves its grants, all function bodies and ACLs, and all policies are identical (K1 to K3). |
| **new tables later** | Default privileges give anon and authenticated TRUNCATE, REFERENCES and TRIGGER. | The default privileges of the role that runs the apply no longer give these. `ensure_rls` turns RLS on for every new table (prod's own copy is left untouched; it is installed only where it is missing). |

RLS: it is turned on for the 19 original tables, but **only when it is off** (`IF NOT relrowsecurity`). On prod RLS is already on for 75 of 75 tables, so no table gets an AccessExclusiveLock. No FORCE RLS anywhere.

## Run order for Megz (Supabase SQL editor, prod)
1. **`00_verify_before_apply.sql`.** Save the whole result table.
   - **Any `STOP` row: do not apply.** Report it to the CTO. The STOP checks are:
     - V1b: the running role does not own one of the tables (the apply would fail with "must be owner").
     - V3: a table has RLS off.
     - V4b: a grant comes from a grantor that is not the table owner (the owner's REVOKE would not remove it).
     - V6b: `profiles.avatar_path` UPDATE for authenticated is missing.
     - V8: there is no `ensure_rls` event trigger.
   - **Any `REVIEW` row (V9)** is a function that API roles can execute and that is SECURITY DEFINER or runs dynamic SQL. Apply only after a reviewer explains it.
2. **The migration** (`01_s2_rls_grants_hardening.sql`), run once. It applies fully or not at all.
   - If it fails with `canceling statement due to lock timeout`, nothing changed. Run it again a minute later.
3. **`02_verify_after_apply.sql`.** All 13 rows should say PASS. Then run `00_` again and keep its output next to the first one.
   - **On a FAIL:** A3, A4, A5, A6, A7 or A12 FAIL, or any smoke FAIL → run the rollback now, then report. Any other FAIL (A1, A2, A8, A9, A10, A11, A13) → **keep** the apply (the site is not affected) and report to the CTO.
4. **Smoke test within 15 minutes**, with a logged-in test account and logged out:
   - chat list loads; rename a conversation;
   - open a conversation (messages and the quote show); requests page;
   - upload an avatar, then remove it;
   - balance badge and top-up history;
   - mark a notification read;
   - logged-out pricing value;
   - send a chat message on a test account; one worker or cron tick with no `permission denied` in the logs; admin pages load.

## Merge-time notes (HoCR G2 r1 P2-1, P2-2)
- **P2-1:** the integration re-run on merge also uses `lock_timeout` 5s. On prod RLS is already on, so it takes only light locks and a timeout is very unlikely. If it does time out, the Supabase check on main goes red until someone re-runs it. Merge in a quiet minute; the merger (CTO) watches the "Supabase Preview" check on main right after the merge.
- **P2-2:** a rollback AFTER the merge leaves the version recorded on prod and the file in the repo, so any rebuild or preview branch re-applies S2. A rollback after merge therefore needs a follow-up revert migration.

## Rollback and its proof
- Run `01_s2_rls_grants_hardening.rollback.sql`. If the snapshot (`s2_rollback.grants_before`) is missing, it stops before changing anything.
- It restores table grants, column grants and default privileges exactly, including WITH GRANT OPTION. RLS stays on, and prod's `ensure_rls` stays.
- The grantor of a restored grant is the role that runs the rollback.
- After the rollback, `00_` V4, V5, V6 and V7 must match the saved "before" output.
- When S2 is final, drop the snapshot by hand: `DROP SCHEMA s2_rollback CASCADE;`.

**Proof** (`tests/sql/dt-20261220-s2-rls-grants.replica.test.ts`, real PostgreSQL 17):
- B1 and B2: table and column grants equal the pre-S2 state.
- B3: RLS is still on.
- B4: the prod trigger is kept.
- **B5: default privileges equal the pre-S2 state** (HoCR P2-2).
- After the rollback, the user flows F1 to F13 pass again.
- When one privilege exists from two grantors, the apply still works and WITH GRANT OPTION comes back (P2-1).

## Risks
- **R1: a user-client write we missed** would now get `permission denied` instead of passing through RLS.
  - Mitigation: a full grep of user-client calls (readers.md, re-checked by HoCR), the F1 to F13 tests, the smoke list, and the one-command rollback.
- **R2: dropping profiles UPDATE(sender_name, sender_phone, updated_at).** No caller exists in the repo. If one exists on prod, the smoke test or the logs show it, and the rollback restores the grant.
- **R3: tables created later by `supabase_admin`** get that role's default grants. 02_ A2 catches this; re-run A2 after later migrations that add tables.
- **R4: prod functions that are not in the repo.** The V9 REVIEW rule covers them.
- **Locks:** on prod the apply takes only light locks. The test proves no AccessExclusiveLock is taken on the prod-like state, and that a table with RLS off is the only one locked. `lock_timeout` 5s means a busy table makes the apply fail cleanly instead of queueing the live site behind it.

## Tests in this PR
- `tests/s2-rls-grants-migration.test.ts` checks the files' text and always runs:
  - the five narrowed tables and the two column grants;
  - no FORCE, no DISABLE RLS, no GRANT to anon;
  - the 19 tables are parsed from `20261012122004` and must match the guarded ENABLE block;
  - lock_timeout is set in the apply and in the rollback;
  - the docs copy is byte-identical;
  - the rollback guard comes first;
  - each verify file is one SELECT with no transaction wrapper.
- `tests/sql/dt-20261220-s2-rls-grants.replica.test.ts` checks behaviour on a **real PostgreSQL server**:
  - It builds each database from a Supabase-like stub, a stand-in for prod's `ensure_rls`, every repo migration and the two owner-applied proposals.
  - Fail-first: TRUNCATE, the ledger INSERT and the private-settings read are not refused before S2.
  - Then it checks the locks; the verify files (one result set each; 00_ has no STOP; 02_ has 8 FAIL before the apply and 13/13 PASS after); I1 to I11, C1 to C12 and F1 to F13; K1 to K3 and K6; re-apply; rollback (B1 to B5); grantor and grant option; and a rebuild from the repo alone.
  - It is skipped where no PostgreSQL server binary exists (`replicaAvailable()`, the same helper the money replica tests use).
- **P2-5:** the text test always runs in CI. The behavioural test runs only where a PostgreSQL server binary is installed. It ran green here on PG17. Whether it runs on the CI runner is for QA to confirm on the CI log of this head. (HoCR G2 r1 P2-3: by `tests/helpers/replicaDb.ts:17-29` it most likely ran on the runner's PG16, UNVERIFIED; HoCR's local probe ran it on PG17.11 with 0 skipped. QA greps the Vitest log for `s2-rls-grants.replica`.)
- **Fail-first against the r1 SQL:** 7 of 15 tests are red (the guarded ENABLE, lock_timeout, one result set per file, the lock probe, the 02_ result, and the two-grantor snapshot).

## Deviations from PLAN §5
- The plan named `tests/sql/*.local-pg.test.ts` (psql + `DIGER_TEST_PG`). This server has no psql, so the port uses the repo's `replicaDb` helper with real PG17 binaries. It runs the same checks.
- The text test is at `tests/s2-rls-grants-migration.test.ts`, because the repo has no `tests/security/` folder.
- K4 (row counts) and K5 (prod trigger body) are proven in the scratch harness (`proof.log`). The repo test covers K1 to K3 and K6.
