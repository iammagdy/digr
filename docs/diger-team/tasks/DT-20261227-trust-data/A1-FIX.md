# DT-20261227-trust-data / A1-FIX

Task: O-TRUST-A1FIX. Plan: PLAN-A1FIX-v2 sha 3c09fca0, plus errata E1-E3 (frozen sha 111327bf). Branch `team/DT-20261227-trust-a1-fix` from `edadfb0e`. The draft PR number is in the CTO report for this branch. `[skip deploy]` is on the commits.

## The three fixes

- F1 (`places.ts`): a person written as «City, Country» is `other_place` when ICU names that country and the ask does not include it. «Zagazig, Sharqia» and an empty or «Remote» location stay `no_evidence`. E1 pins the accepted limit with «Macon, Georgia» under a US ask (Atlanta is already in the city table).
- F3 (`ingest.ts`): the live msn_8841 failure was an explicit no. A card sample, same id and the same written text the customer saw, keeps its yes and is never asked. Every other planning-accepted id is asked first; an explicit no excludes it (`review_no`); no answer keeps the yes. Card samples are reserved within one batch, so a non-card row cannot take their slot. A card in a later batch still gets `target_reached`, the same as base.
- F4 (`contract.ts`, `ingest.ts`): in raw mode the same text is one row only when both sides name the same author. The key is a fixed order, id then handle then display name (E2), stored as `_dedupe_author`. A missing author on either side is never merged. Two handles stay two rows even when the display name is the same.

## Why F3 and F4 are narrower than the audit

F3 does not drop every planning yes. The customer was shown the card sample, so that row is delivered. A planning id the card did not show, or showed with different text (GB-073, r61 out, r42 kept), can be refused. F4 does not merge text that has no author, or text by two accounts (D-B).

## Handed to A2

F2 (a child comment in a language the customer did not ask for) is out of this PR. It needs the card sentence `compilePlan.ts:399-403` changed together with it (Designer copy; `plan.ts:697-716` refuses a card sentence that promises a child language, so `childPromiseIssues` needs an exception), and a chosen outcome for Franco tagged `en` / `in` / `tl`. F6 stays out. The v1 design stays in PLAN-A1FIX.md §3.

## What the customer sees

1. A person whose location names another country as «City, Country» is not delivered and not charged.
2. A planning-accepted row that was not on the card as the customer saw it, and that the reviewer explicitly refuses, is not delivered and not charged. A row the customer saw on the card is delivered.
3. The same text written twice by the same named account is one raw row. Text with no author, or by two accounts, stays as today.

Counts only go down. No price, hold, quote or settlement formula moves.

## Gates

Fail-first on `edadfb0e`, before the source edits: 29 failed, 37 passed (66 tests) in `tests/trust-a1-row-truth.test.ts`, `tests/dt-20261220-np17-person-place.test.ts` and `tests/dt-20261213-reviews-few-ingest.test.ts`. The 29 are F1 rows 1-5 and 14, the person ingest, six `regionCodeOfName` rows (including Sharqia), F3 a/c/g/i, F4 a/e/f/m, six `authorKeyOf` rows (including the E2 handle row), the np17 expectation, and I2 part (b). Controls passed, including the E2 two-handle ingest row and I2 part (a). Must-Pass 1b on `tests/x-account-rumors-replay.test.ts` passed (the two posts are in `sample_rows`).

Push gate, same head, 0 failed: root `tsc --noEmit` exit 0; `npm run agent:typecheck` exit 0; named vitest 51 files, 1156 passed. The full suite is GitHub CI (D-0193, D-0845).
