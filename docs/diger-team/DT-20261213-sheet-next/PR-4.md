# DT-20261213-sheet-next PR-4: a list of places reads «الاسم» in a customer-sensible order

Plan: PLAN-PR4-v2-FROZEN.md (sha256 549c24421de21f3570fee827a0b3670649ad92d2557f29b7e36a9c1e81e276af). Non-money, planner "brain" file.

## What changed
- NEW `agent/src/llmPlanner/placeColumns.ts`: `isPlaceListStage` and `placeStageColumnsOf` (pure; keys never change; inputs never mutated).
- `agent/src/llmPlanner/planner.ts` (+4/-1): the built columns go through `placeStageColumnsOf` once. `prompts.ts` / `FIELD_MAP_SCHEMA` are NOT in the diff.
- NEW `tests/dt-20261213-sheet-next-place-columns.test.ts` (15 tests).

## Root cause and gate
`isPlaceSource` means "a maps-family source", not "this stage lists places"; it is also true for reviews, posts, photo_metadata, contributor_reviews, popular_times, a tiktok location search and bing maps. A stage is renamed only when ALL hold, else today's titles and order stay byte for byte:
- (a) `isPlaceSource` (pre-filter only);
- (b) a column with key `text` exists;
- (c) the rows are places: the catalog's trusted place fields (`endpoint_place_fields.json`) have an `address` field, OR a column's class is `phone` (real `classOfField`);
- (d) the `text` samples are short names: at least one non-empty sample, average length <= 40.

**Gate (d) is a name-shape check, NOT a reviews shield** (many reviews are short). The safety against reviews/posts/photos rests on gate (c): no reviews/posts/photo/popular-times/contributor-reviews endpoint has a trusted address, and none has a phone-class column.

When the gate passes: `text` is titled «الاسم» (unless a twin column already has that title); order = name, phone, rating, review_count, address, the rest in the model's order, link, country. xlsx, csv and the live sheet read the same plan columns, so all three follow. New missions only.

## Honest limits
1. Place-search endpoints without trusted data (`treg.google.serp.maps`, `litescrape.google.serp.maps`, `dataforseo.x.serp-google-maps-live-advanced`, `serpapi.x.google-maps`) are renamed only with a phone-class column.
2. `serper.google.serp.places` (capability `google.serp.local`) is not caught by the predicate: keeps «النص».
3. A name the model maps to `title` is not renamed.
4. `totalScore` has no class and `reviews` is class "view": those stay in the model's order.
5. **bing maps and the tiktok location search** keep «النص» only when there is no phone-class column; WITH a phone-class column they are renamed, which is correct.
6. `classOfField` phone detection uses the substring `tel` (pre-existing, not changed here); no maps-family endpoint exposes such a field today.
7. In a places-to-reviews request the reviews sheet's parent-context column now reads «الاسم (…)» instead of «النص (…)»: correct for a place name.

## Tests, fail-first, mutants
- Fail-first: on main the file cannot import `placeColumns`; with the module but planner on main: E1 and W1 fail.
- Folded Code Reviewer P2s: G1b (trusted address, no phone, is renamed); W1 now counts the 22 `properties` of `FIELD_MAP_SCHEMA`; the two docs notes above.
- Mutants (each red): drop trusted-address branch (G1b) 1; drop `isPlaceSource` 1; gate (c) always true 6; gate (d) removed 1; threshold 40->200 1; twin guard dropped 1; rank reversed 3; link before classed 3; class always null 2; key changed on rename 5.

## NEVER-TOUCH check
No change to approval, price, holdLimit, text/eventText, package.json, migrations, money tests, or `prompts.ts`.

## Rollback
Revert the PR: `planner.ts` returns to the single `columns` line; plans written meanwhile keep stored titles (harmless).

## Out of scope
money/handleCol/leadCol, stored missions, client header-word rules, the 1280 8-column overflow, mapping `title` to name, PR-1/2/3/5. Real-LLM 5/5 gate (D-0202) runs before merge.
