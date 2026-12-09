# DT-20261209-place-filter-v3 — PLAN (Technical Planner / ARCHITECT-2). Non-money. Base: main 2ab6da7c.

## 1. What is wrong today (evidence, main 2ab6da7c)
- `src/lib/agentMission/stageConstraints.ts` (compile loop, ~l.86 on main): on an ordinary model-first stage a place is ALWAYS level `none` (D-0512/D-0514). A customer who asks «مصر» gets no place filter; the card prints GAP_NONE_COUNTRY; every row is delivered whatever its place. This is honest, but it never enforces a place even when the source carries a real place field (a video's `region`, a listing's `address.city`, a job's `location`).
- Why `none` was chosen: `recipeLevel/boundLevel` (`enforcement.ts` ~l.50-98) decided «has a place field» by the KEY NAME of a mapped key (a key called `country` could be an author's profile place or a fallback's). HoCR G1r2 P0-1/P0-3: one recipe's key proved place for another recipe. So the rule must be per recipe and per owner.
- Enforcement itself already works and is NOT changed: `filters.ts` `filterVerdict` place case → `placeVerdict` (`places.ts`); `ingest` rejects a row whose verdict is `other_place` or `no_evidence` (`filter_place`); rejected rows are not delivered, not counted, not charged. Price per delivered row is untouched (assemblePlan uses yield_share 1; delivery is partial when fewer rows pass).

## 2. Rule (decides from catalog field metadata + LLM understanding; no keyword lists, no place-name lists, no provider names in code)
1. LLM understanding supplies the asked place (`step.country`, unchanged).
2. Catalog metadata supplies WHERE the row's own place is: `data/treg/endpoint_place_fields.json` — per endpoint id, the dot-path(s) of an ITEM-OWNED place field (`country_code | country | city | address | location`), built by `build_place_fields.py` from the catalog's own example item (path must exist in the example item, no author/user/owner/creator/seller/profile segment, no array hop). 52 endpoints. A file entry is data, code only reads it (`src/lib/treg/placeFields.ts`, validated: `owner:"item"`, no empty/numeric/array segment).
3. Binding by CODE per recipe (`agent/src/llmPlanner/placeBinding.ts`): when a place is asked and the recipe's endpoint is in the data, the mapping READS the trusted path under a fixed key (`country`, `city`, `address`, `location`), REPLACING whatever the model mapped under that key (a model may have mapped an author's place to `country`). The recipe records `place_keys` (primary engine, every alternative/more-input set, promoted second, restored scout snapshot; `[]` for a recipe with nothing trusted).
4. Filter (`trustedPlaceFilter` in `stageConstraints.ts`): ONE place filter bound to the keys that EVERY runnable recipe has in `place_keys` (primary + alternatives + stored rows). A recipe without them → no filter. A CITY asked needs a city/address key (a country-only key cannot prove a city) → else none. A place outside the `places.ts` table → none. Child stage → none. Level `full`.
5. Unknown / other place rows: DROPPED (existing ingest rule: `no_evidence` and `other_place` are rejected). Justification: the customer asked for a place; a row with no evidence of it is not what was asked, and dropping is not silent — the card says before approval that the place is enforced (chip «في: مصر» + condition) and the result card counts the rows kept; with `none` the card says GAP_NONE_COUNTRY (existing copy, no new copy).
6. Edit (`editEnforcement.ts`): a stored place filter survives an edit only when funded-bound (as before) OR every runnable recipe recorded `place_keys`; otherwise removed and level `none` (as before).
7. No place asked: nothing recorded, no column added, `compile` output byte-identical (test F8, P3, B4).

## 3. Answers to the order's must-pass cases (test ids in tests/dt-20261209-place-filter-v3.test.ts)
| case | behaviour | tests |
|---|---|---|
| matching country kept | kept | I1, P5 |
| non-matching dropped | `filter_place`, not delivered/charged | I1, P5 (8 of 12) |
| unknown place row | dropped (rule 5) | I1 |
| city asked, item has only country | no filter, GAP_NONE_COUNTRY, nothing silently dropped | F2, I2 |
| city asked, city key | filter on city/address keys only | F3, I3 |
| author/profile place vs content place | only the item's own trusted path is read; model's author path replaced; author-owned endpoints are not in the data | B2, P2, I5, D2, M10 |
| fallback's key never proves primary | common keys of ALL recipes | F4, F4b, F4c, M1, M3 |
| source with no place field | not enforced + honest gap line | B3, F5, P4, E2 |
| no place asked | byte-identical | B4, F8, P3, M5, M6 |
| edit | trusted filter kept; legacy removed | E1, E2, M8, M9 |
| price/charge per delivered row | no change in code or rule (no file under pricing touched); fewer delivered rows = fewer charged rows | P5 (accepted=8), flag §5 |

## 4. Limits (said honestly)
- X/Twitter post and comment endpoints: place is the AUTHOR's profile, not the content's → not in the data → a place asked there stays `none` + gap line (same as today).
- Places outside the `places.ts` table (~33 countries/cities) → none + gap.
- Missions planned BEFORE this ships have no `place_keys` → unchanged (none).
- An endpoint missing from the data is not enforced until added (data change + test D1 checks the id is in the catalog).
- Source-share line («we saw N of M rows match») for the sample is a follow-up, not in this plan.

## 5. Flags
- PRICE (Lead Architect): none of this plan touches pricing. But the OLD `validateAndPricePlan` (`src/lib/agentMission/plan.ts` ~l.1060-1110) reads place filters for a yield estimate; with place filters now present on model-first stages that path would see them. Model-first plans use `assemblePlan` yield_share 1, so it does not today. Lead Architect to confirm no model-first plan reaches that yield code.
- COPY: no new customer copy (existing GAP_NONE_COUNTRY + existing chip). Nothing for Designer.
