# DT-20261227-trust-data / A2a

Task: O-TRUST-A2a. Frozen plan A2-FROZEN sha f31779f9. Plan PLAN-A2 v2 sha 9229b4f4, errata E1-E2 override the plan text. Copy sha 825eb104. Branch `team/DT-20261227-trust-data-a2a` from `29173fb7` (PR 959 head). `[skip deploy]` is on every commit.

Stopped after the source change. Two of the restored cases stay red. The case expectations were not edited.

## What changed

- F5 (`contract.ts` `isPresent`, `ingest.ts`): a column marked `required` that is blank (`null`, `undefined`, `NaN`, or a string empty after trim) excludes the row as `missing_core`. The number 0 and the boolean false stay filled. A contact column, a status column, a type column, or a computed column is never this check.
- The same check runs twice. Once on the mapped item, after the place-of-person check and before the other filters. Once on the row after an unreadable relative date is blanked, and before the row is held, asked, or kept (E1). Both use `rejected_by_filter`. No new tally key.
- GB-041 (`plan.ts` `parent_field`, `ingest.ts`): a child cell that is filled, whose parent cell is filled, and whose text does not match after `normalizeText`, is `unknown_parent`. That path counts `rejected_unknown_parent` and stores the row. A blank child cell is `missing_core`, not this rule. A parent that was never saved stays on the old path, which counts the same counter and stores nothing.
- Text stages (`contract.ts` `isTextStageOf`): `item_kind: "text"` dedupes even when the title noun is not a post. The title noun stays the fallback. `workbook.ts` and the plan title checks are unchanged.
- `missing_core` is a structural reason, an allowed raw removal, and one of our row rules. Customer text, pasted: `missing_core` is «الحقل الذي طلبته فارغ». `unknown_parent` is «ينتمي لعنصر غيره». The pin is 26. `rawForbiddenReasons()` stays 17.
- The 29 removed B2 cases are restored in the same test file. The three G2-958 checks are tightened there: every review batch, exactly one counted result and one notice that carries the delivered count, and no result files when nothing is delivered.

No price, hold, settlement, or yield code is in this diff. `authorKeyOf` and `canonicalUrlKey` are unchanged. The 957 card block and the A3 body-judge block are unchanged apart from the check that sits in front of `bodyCtx`.

## GB-041 r95

`r95` is the off-topic child (`kind` «قائمة طعام»). Venue and city still match the parent, and the cells are filled, so F5 and the parent binding leave it. A child stage does not run topic review. D-0884: that is by design, not a gap. Mixed delivers `r42`, `r17` and `r95`. Zero delivers `r95` only and settles 1. `r61` and `r28` stay `unknown_parent`. `r36` stays `missing_core`.

## What the customer sees

1. A row with an empty cell the plan marked required is not delivered and not charged. The shortfall names «الحقل الذي طلبته فارغ» and does not say the source gave nothing more.
2. A child row whose place or city names a different parent is not delivered. The line says «ينتمي لعنصر غيره».
3. Two copies of the same text on a text stage, from the same named author, are one item. Two authors stay two. A missing author stays two.

No live plan sets `required` or `parent_field` until A2d. These sentences do not change a live file until then.

## Known limits

- Not a live fix until A2d. The 29 cases prove the engine rule. No producer writes the new flags yet.
- P2-1: a row already saved is not run through pass 1 again. The carry at `ingest.ts` (the pending and unchecked list) only brings back rows that were waiting on a review.
- P2-3: the planning yield does not count `missing_core` or the parent binding. After A2d that overestimates the yield. That under-prices. It is not a customer over-charge. Owner: A2d.
- P2-4: parent place cells are written in Arabic and child cells are not. A parent «الإسكندرية» against a child "Alexandria" excludes a correct child. Under-delivery only.
- GB-041 r95: raw child by design (D-0884).
- GB-015 same source has no author (`origin_ref` is not an author). Raw text dedupe does not merge it. The case stays at 2 units (D-0865). The wider duplicate-URL class is A5.
- F10 data cells are A3, not this change.
- `rejected_by_filter` goes up once per `missing_core` in the ingest tally. `rejected_unknown_parent` goes up once on the binding path and once on the old missing-parent path. The snapshot `excludedByReason` is the stored count of the committed row, not a second increment of the tally.

## Gates

Fail-first on `29173fb7`, helper metadata and restored tests only, source unchanged. Log `/tmp/a2a-failfirst.log`. Exit 1.

| File | Failed | Passed | Total |
|---|---|---|---|
| `tests/dt-20261227-trust-b2.test.ts` | 28 | 37 | 65 |
| `tests/trust-a2-row-rules.test.ts` | 10 | 6 | 16 |
| Combined | 38 | 43 | 81 |

The 37 that passed on the base are the original 36 plus GB-015 same source. The 6 that passed in the new file are F5-2, F5-3, F5-6, F5-7, the unbound column, and the non-text title.

After the source change. Log `/tmp/a2a-green.log`. Exit 1. Duration 21.49s. `NODE_OPTIONS=--max-old-space-size=4096`, `--maxWorkers=1`, under the heavy lock.

| File | Failed | Passed | Total |
|---|---|---|---|
| `tests/dt-20261227-trust-b2.test.ts` | 2 | 63 | 65 |
| `tests/trust-a2-row-rules.test.ts` | 0 | 16 | 16 |
| `tests/raw-delivery-contract.test.ts` | 0 | 3 | 3 |

The two failures were `GB-041 mixed` and `GB-041 zero`, both because `r95` is delivered. No assertion was loosened. No case was skipped. D-0884 then made that delivery the ordinary expectation: a raw child is not a topic review.

The plan lists no mutant for A2a. The E4 `fields.length > 0` mutant is A2b and was not applied.

## Push gate after D-0884

`vitest related` was not run. Test files that mention the slice modules number 341, over the 200-file local cap (D-0193). In its place: root `tsc --noEmit`, `agent:typecheck`, and the named suites. Heap 4096, one worker, under the heavy lock. Each exit 0. `next build` was not re-run: this step changes the test and this document only.

| Check | Result |
|---|---|
| root `tsc --noEmit` | exit 0 (23:29:43–23:32:38 UTC) |
| `agent:typecheck` | exit 0 (23:32:38–23:33:01 UTC) |
| named vitest, 7 files | 204 passed, 0 failed, 0 expected fails, exit 0, 27.04s |

GB-041 mixed delivers r42, r17 and r95. GB-041 zero delivers r95 only and settles 1 (`billable_units` 1, `charged_credits` 1). No `it.fails` remains. Log `/tmp/a2a-d0884-named.log`.
