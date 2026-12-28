# DT-20261227-trust-data / A6a

Task: O-TRUST-A6a. Spec: A6-FROZEN (PLAN-A6 §5 plus G1-A6-r1 amendments). Branch `team/DT-20261227-trust-data-a6a` from `e173f763`. Non-brain slice only. A6b files are not in this diff. `[skip deploy]` is on the commit.

## What changed

The code word-list that refused a privacy-shaped ask before any model is gone.

- `requestCoverage.ts`: the `private_data` family, its regex, the `refused` flag, and the fixed refusal sentence are deleted. The matrix is 14 families. No new family and no new word list.
- `chatHandler.ts`: the comment no longer names private data. The `not_supported` gate stays for news, prices, ads, maps, search, jobs, and forums.
- `guardRules.ts`: the privacy sentences are deleted. The allow-all stubs stay. Account and trust answers stay.
- `discover.ts`: the blocked-privacy return is deleted. Line 106 (catalog privacy metadata) is not edited.
- `need.ts`: a blocked privacy flag no longer empties the stage chain. The `"ok" | "blocked"` type stays.
- `chatTurn.ts`: a privacy flag no longer skips the model, a blocked discovery no longer ends as `refused_private`, and a non-privacy 422 is `unsupported`. The outcome union in `researchGroup.ts` is unchanged.
- `llmClient.ts`: the fake-path private/illegal word list (block B) is deleted. Injection block A stays.
- `docs/CAPABILITY_COVERAGE.md`: the `private_data` row is deleted. Price cells are unchanged.
- Allow list: `scripts/sync-design-guards-allow.ts --files src/lib/requestCoverage.ts` removed that one regex. `arabic_regex` 1197 → 1196. Other categories unchanged. Ceiling `arabic_regex` is 1196.

## P1-2

A privacy-type ask now makes one unapproved (queued) mission. Nothing is held and nothing is charged until the customer approves a priced card. The ledger stays unchanged. Coverage alone does not prove that handoff. One worker test scripts a catalog miss (`cannot_serve`) and checks there is no unrelated plan, no execution, no delivery, and zero charge. Real classification of CC-05..CC-07 stays for the approved canary. The catalog-miss question in `discover.ts` `alternativeAr` is unchanged.

## What this slice does not do

No new customer sentence. No money, price, hold, ledger, or billing file. No brain file (`agent/src/llmPlanner/*`). No A6b prompt or card file.
