# DT-20261227-trust-data / A4b

Task: O-TRUST-A4b. Plan PLAN-A4 v2. Frozen spec A4-FROZEN sha ea7d3328. Copy A4-COPY sha 2ebcb06e. Branch `team/DT-20261227-trust-data-a4b` from main `62d07e7776ec57a477ef7e990c24037e3cae9be5` (the merge of PR 960). `[skip deploy]` is on the commit.

## What changed

- A delivery that is short of the card (`delivered > 0`, `planned > 0`, `delivered < planned`) now says the ask, the plan, what arrived, and the stored charge.
- The charge is read from `charged_units`. It is not computed. A finite number, including 0, fills `A4_RESULT_FOUR_AR`. Genuine 0 is ٠. A null or non-finite charge fills `A4_RESULT_THREE_AR`. That line has no charge word and no extra count.
- A delivery that fills the card keeps today's denominator line. `deliveryDenominatorOf` is not edited.
- `deliveredChargedLineAr` is not called on the short branch, and the function is not deleted. The old wording test still calls it.
- `summaryMatchesCardNumbers` allows the ask and the plan only when the stored summary repeats the printed card line. Any other number that disagrees with the delivery stays hidden.

The bodies are pasted from A4-COPY. No other Arabic was written.

## What the customer sees

1. Short of the card, with a stored charge: «طلبك {المطلوب}، وخُطّط لِـ {الخطة}، وتم تسليم {المسلَّم}، والمحسوب {المحسوب}.»
2. Short of the card, charge unknown: «طلبك {المطلوب}، وخُطّط لِـ {الخطة}، وتم تسليم {المسلَّم}.»
3. The card filled: the same «تم تسليم … من …» line as before.

## Known limits

- The line shows a stored charge that differs from the delivery. It does not say why. That explanation stays with `deliveredChargedLineAr`, which this slice does not call on the short branch. Owner: A4M.
- No price, hold, or settlement code is in this diff.

## Fail-first

On the merge commit, before this change. Log `/tmp/a4b-failfirst.log`. Exit 1. 3 failed, 2 passed, of 5.

The three reds were the four-number line, the genuine zero, and the unknown charge. Each still printed the old sentence. The filled card and `deliveryDenominatorOf(73, 129, 136) = 129` already matched, so those two passed.

## Push gate

`vitest related` on the changed files expanded past 200 files (the run was stopped at 675 files). D-0274 / D-0193: the local proof is the named suites, not that run. No related count is quoted.

The branch was fast-forwarded onto main `50aada22` (PRs 961, 962, 963) before the commit. The quoted run is that tree.

Named suites, one flock, heap 4096, `--maxWorkers=1`. Log `/tmp/a4b-named3.log`. Exit 0. 16 files, 199 passed, 0 failed.

Root `tsc --noEmit`, heap 4096. Log `/tmp/a4b-tsc4.log`. Exit 0.

`npm run agent:typecheck`, heap 4096. Log `/tmp/a4b-atsc4.log`. Exit 0.

`summaryMatchesCardNumbers` still rejects a stored summary that claims a higher delivery (`سلّمت ٣٠٠` when 250 arrived). Allowing the ask does not show that sentence.

Old short-line expectations were updated in the files listed in the commit. Filled cards and the workbook sheet keep the denominator line. Only `g4_live_world.finalView` and `g4_full_world.finalView` moved in the flags-off digests.

## A4b-2

PR 965 is parked. This branch starts at main `516733e5` and carries the A4b card line. It supersedes #965.

A stored summary may name the ask and the plan only when it repeats the printed card line (`normalizeDigits` of the summary contains `normalizeDigits` of that line). Otherwise the summary is hidden, as on main. No new regex and no new word list. The protected money assertions are unchanged. P1-1 (failed and unserved have no role check) is not in this change.

## A4b-2 fix, the fourth slot

CTO amendment to A4-FROZEN, the one allowed change to that slot. PR 967, same branch.

- A short card always prints `A4_RESULT_THREE_AR`. The card never prints a bare «المحسوب».
- When `charged_units` is lower than what arrived, in any phase, the card prints `deliveredChargedLineAr` (the contact-data reason). On a short card that sentence is the next line. On a full card it replaces the denominator line, as on main.
- When `charged_units` equals what arrived, the three-part line stands alone. The footer already states the points.
- A stored summary may name the ask and the plan only when `normalizeDigits` of the whole summary, trimmed, equals `normalizeDigits` of the printed card line. A summary that only contains that line is hidden.
- No new regex and no new word list. The money test file is not edited again. `workbook.ts` is not in this change.
