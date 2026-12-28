# DT-20261227-trust-data / A2d

Task: O-TRUST-A2d. Frozen file A2d-FROZEN sha256 prefix 02a215dd. Plan PLAN-A2d v2 sha256 prefix dcd79f12. The work was written on `50aada22` (A2e is already in PR 963) and rebased onto `516733e5` (A5, PR 964) before the push. Branch `team/DT-20261227-trust-data-a2d`. `[skip deploy]` is on the commits.

P2-1: A2e landed first, so E1 ran on `50aada22`. After the rebase onto `516733e5`, root tsc, agent typecheck, and the ingest suites were run again (tsc 0, agent typecheck 0, 4 files, 127 tests, 0 failed).

## What changed

The model names the columns and whether the items are text. Code only checks that answer against the sample.

- `required`: `required_columns` on the field-map answer. Kept only when the model already wrote a non-empty `fields_wanted`, the column is a real data column, and the sample is full enough (at least 5 rows, at least 80% filled, and the same 80% when every flagged column is taken together).
- `parent_field`: `parent_columns` on a child step. Kept only when the parent column exists, the child column is not `id` or `link`, at most 3 entries, and at least 3 non-blank child values match a parent value (80%, compared with `normalizeText`).
- `item_kind: "text"`: `text_items: true` on the same answer, plus a filled standard `text` column on at least 5 rows at the same 80%. The title noun is not read.
- G5 (frozen P1-1): a required column stays only when its key is in `mappedKeys` of every other recipe (`second`, each alternate, each web fallback). A recipe with no `mappedKeys` drops the whole required set. Parent flags are not part of G5. The flag statement sits directly before the lookup block, after those recipes exist.
- The customer view drops `required` and `parent_field`. An unflagged column stays the same object. The editor lock uses `isTextStageOf`. The language default and the workbook display stay on the title check.

`fieldMapPrompt` lives in `agent/src/llmPlanner/planner.ts`, not in `prompts.ts`. The optional 4th argument is on that function. A 3-argument call is unchanged. The funded company call stays at 3 arguments. Schema text and the three new sentences are in `prompts.ts`. The new schema fields are optional, same as `extra`. The top-level `required` array is still only `fields`.

Between `placeStageColumnsOf` and `built.set`, the local `columns` value is used only to build the flagged array. `built.set` stores that flagged array.

## Restore (planner scout snapshot)

The restore builds a fresh step from this turn's understanding and copies the snapshot's column objects. `required` and `parent_field` survive when they were already on those stored columns. `text_items` is not on the snapshot step, so `item_kind` stays absent and the title check decides. That is the fresh-step case. The restore branch was not edited.

## Fail-first, then green

On `50aada22`, before the producers existed (`/tmp/a2d-failfirst.log`): 31 failed, 8 passed, 39 tests. The 8 that passed were the guards already true on this base: K6, K8, V2, I2, I4, E2, S2, G0.

On this head: `tests/trust-a2d-producers.test.ts` 39 passed, 0 failed.

The plan's joint example (A filled 10/10, B 9/10, both together 7/10) cannot happen: if A is filled on every row, both-together equals B. P8 uses A 9/10, B 8/10, both together 7/10. B is the lower share and is dropped. A stays.

I3's child value is not stored under a field named `post_url`. The existing link guess already treats that name as the link, and a link column cannot carry `parent_field`. The extra column key is still `post_url` (stored as `x_post_url`) and its path is `parent_ref`. The prompt line `Parent columns:` is present.

## Price

No price, hold, or settlement code is in this diff. `stagePriceInputs` does not read `columns`, `required`, `parent_field`, or `item_kind`.

Empty column-use grep on `src/lib/agentMission/price.ts`, `src/lib/modelPlanner/pricing.ts`, and `src/lib/missionPricing.ts`.

`agent/src/cardAudit.ts` gives the audit only `key` and `title_ar` (the column list near the company check). It does not read the new flags.

G0 built the same plan with the flags on and off. The price inputs and the priced totals matched.

## Known limits

1. Model accuracy is not measured. The tests use scripted answers.
2. Flags are only on llmPlanner stages that are not company or people. Compiler plans are unchanged.
3. A required column can drop rows, up to about the 20% the 80% guard allows. The customer is charged for delivered rows only. The shortfall is unmeasured on real data.
4. The old `propose_plan` path is out of this change (A2d-2).
5. Display and the language default stay on the title check (`plan.ts` language default, `workbook.ts` display).
6. A required column the customer later hides no longer excludes rows. E2 covers that.
7. GB-015 case S is unsolved here (no author on that row, D-0865).
8. Restore uses a fresh step, so `item_kind` is absent unless this turn sets it. Stored column flags on the snapshot columns remain.
- P2-2: sample presence is measured before ingest blanks an unreadable relative date. A column can be required and some rows then fall out as `missing_core`. Fewer rows, never an overcharge.
- P2-3: the parent proof matches any parent value, not the child's own parent. Ingest still checks `unknown_parent` per row.

## Gate

On `50aada22`, before the rebase (`/tmp/a2d-gate.log`): root `tsc --noEmit` exit 0, `npm run agent:typecheck` exit 0, named vitest (`--maxWorkers=1`, heap 4096) 8 files, 224 passed, 0 failed: producers 39, llm-first planner 68, place-columns 15, np18 prompt guards 3, design-guards 7, A2a row rules 16, B2 65, plan-edit 11.

After the rebase onto `516733e5` (`/tmp/a2d-rebase-gate.log`): root `tsc --noEmit` exit 0, `npm run agent:typecheck` exit 0, and the four suites that meet the A5 ingest change: 4 files, 127 passed, 0 failed (producers 39, A2a row rules 16, B2 65, design-guards 7). llm-first, place-columns, np18, and plan-edit do not read the A5 files and stayed green on `50aada22`. `vitest related` was not run (D-0274 named path).

## Rollback

Revert this PR. Without new flags, the A2a rules act only on columns that already have them. Plans already saved with flags keep working. Reverting A2d stops new flags. A2a stays.
