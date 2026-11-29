# UL2a-2g: Delivered File Row Limit, Prefix-Safe Text Filter Widening, and Open-Result Routing

- **Order**: `DT-20261128-ul2a2c-shape-polish / UL2a-2g`
- **Plan**: `plan-2g-v1-frozen.md` (`sha256: bd196f0cd3f2150e521893ac458fe286fd9e1787f2fc8608390d3d46a4690504`) + CTO ruling `D-0303` (`design-check-2g-v1.md`) + Gate 1 GREEN (`DT-20261128-ul2a2g-G1r1.md`)
- **Base commit**: `3f2f034c2126aa720c8a0ff3929dac6351d74dbd` (`origin/main`, PR `#733`)

## 1. Summary of Changes

1. **Row limit on delivered files (`src/lib/fileSpec.ts`)**:
   - Added `FILE_SPEC_LIMITS.maxLimit = 20_000` and strict schema field `limit?: number` (`int().min(1).max(20_000)`).
   - `validateFileSpec` preserves `limit`; `encodeFileSpec`/`decodeFileSpec` round-trips it cleanly via existing `.strict()` schema.
   - `applySpecToRows` enforces `filter -> sort -> limit` order (`out = out.slice(0, spec.limit)` before any `groupBy` sheet splitting in the Excel/CSV/payload builders).
   - Added `firstResultsAr(n)` and `limit` phrasing in `describeFileSpecAr` using `نتائج` / `نتيجة` (never `صف` or `سجل`, per `DIGER-TRUTH §6`).

2. **Shaping turn limit handling, honest shortage note, and string-limit coercion (`src/lib/shapeTurn.ts`)**:
   - `validateShapedOutput` and `parseShapeModelAnswer` treat `limit !== undefined` as a valid shaping change (standalone `limit` specs succeed).
   - Added `normalizeModelSpec` inside `parseShapeModelAnswer` (`S7`): ASCII or Arabic-Indic digit strings (`"10"`, `"١٠"`) for `limit` are coerced to integers before `FileSpecSchema` validation; any other non-numeric string (`"عشرة"`, `"أول ١٠"`, `"-5"`, `"1.5"`) drops ONLY `limit` so the remaining valid spec fields (e.g. `sortBy`) still apply, while standalone unparseable limits fall back to `SHAPE_NOT_UNDERSTOOD_AR`. `FileSpecSchema` and `validateFileSpec` themselves remain strict and refuse string limits directly.
   - `shapeFileReply` computes available filtered/sorted rows before `limit`: when `limit > available`, it omits the misleading `"أول N بعد الترتيب/التصفية"` suffix from the main description and appends an honest Arabic note (`ملاحظة: طلبت ...، لكن الملف فيه ... فقط، فجهزت لك الملف كله.`). When `limit <= available` or `rows` is absent, no shortage note is emitted.
   - Added `limit` and text-`contains` rules plus `"limit"` in Form 1 of `shapeSystemPrompt`.

3. **Prefix-safe `equals` -> `contains` widening on model-written text filters (`src/lib/shapeTurn.ts`, `src/functions/shared/chatHandler.ts`)**:
   - Added `applyWidenedTextFilters` and `widenExactTextFilters` in `shapeTurn.ts`, called in `chatHandler.ts` step `7f` ONLY when `tableForShape && shapeModelRun` (code-parsed explicit `«يساوي»` filters are never widened).
   - **Widening rule (`S1`)**: A model-written `equals` filter widens to `contains` only when:
     - the filter value is a non-empty text string (`valueForm(f.value) === "text"`),
     - the column's structural profile is repeating short text (`entry.form === "text"`, `entry.p90Len <= LONG_TEXT_P90_CHARS`, `entry.distinct < entry.nonEmpty`),
     - **every** cell value containing the target text also **starts with** it under normalized comparison (`NFKC`, collapsed whitespace, trimmed, lowercased), AND
     - `contains` matches strictly more rows than `equals` (`inside > exact`).
   - **Trade-off (`S1` / `S9` / `D-0309 N2`)**: If the shaping model interprets an explicit-exact request on a repeating prefix-safe text column (e.g. `"تساوي القاهرة بالضبط"` when `"القاهرة، مصر"` also exists) as `op: "equals"`, widening converts it to `contains` and discloses this explicitly in the customer reply (`وشملت التصفية كل القيم التي تبدأ بـ«القاهرة» في «المدينة».`). Quoted Arabic values are kept verbatim without `toArabicDigits`, and values containing Latin letters (e.g. `Cairo`, `A1`) render unquoted as `وشملت التصفية كل القيم التي تبدأ بما طلبته في «العمود».` so Latin tokens or `A١` never leak to customer text. Non-prefix values (e.g. `"غير مقبول"` vs `"مقبول"`, or `"ضواحي القاهرة"` vs `"القاهرة"`), unique identifiers, numbers, links, and long-text columns (`p90Len > LONG_TEXT_P90_CHARS`) remain exact (`equals`), as does the deterministic code reader (`«فلتر الملف على المدينة يساوي القاهرة»`).

4. **FIX1 prompt, parser, and safety fixes (`src/lib/shapeTurn.ts`, `D-0310`)**:
   - **F1 (lift `named`/`closest` from `spec`)**: In `parseShapeModelAnswer`, before `FileSpecSchema.safeParse`, if `data.spec` contains `named` and/or `closest`, each is lifted to top level when missing at top level and deleted from `spec`; if top level already carries `named`/`closest`, top level wins and the duplicate inside `spec` is removed. `.strict()` remains intact for all other unknown keys inside `spec`, and lifted missing columns (`column: null`, `use: "column"`) still enter `validateShapedOutput`'s missing-column path.
   - **F2 (Form 1 prompt example)**: `shapeSystemPrompt` shows `{"kind":"shape","spec":{...},"named":[...]}` and states explicitly that `"named"` and `"closest"` go next to `"spec"`, never inside it.
   - **F3 (Form 2 echoed-digit guard)**: `parseShapeModelAnswer` normalizes ASCII (`0-9`) and Arabic-Indic (`٠-٩`) digit runs via `extractDigitRuns` so Form 2 `answerAr` may repeat numbers present in `customerText` while still refusing any unasked number and preserving all `checkCustomerText` guards.
   - **F4 (first/top `N` without named column)**: Added rule to `shapeSystemPrompt` instructing Form 1 with a sensible listed `sortBy` plus `limit` instead of Form 2 when the customer asks for first/top `N` without naming a column.
   - **F5 (`D-0309 N1` + `N2`)**: Fixed `widenedFiltersSentenceAr` per `N2` above and added a prefix-matching repeating long-text test pinning the `p90Len > LONG_TEXT_P90_CHARS` guard (`N1`).

5. **Open-result turn routing (`src/lib/agentMission/conversationModel.ts`)**:
   - Added `A1`, `A2`, and `A3` (`+ S2` exception clause: `، إلا إذا طلبت الرسالة جمع بيانات جديدة، فهي data_request.`) to `openResultPromptLines`.
   - Removed the unreachable `(fileEdit ? "shape" : undefined)` and `?? "shape"` fallback from `fileTurn` computation in `decideTurn` (`grep -n 'fileEdit ?' src/lib/agentMission/conversationModel.ts` returns no matches). Verified 2160-case decision grid parity against `origin/main` (`DIFF_LINES=0`).

## 2. Known Limitations and Deferred Items

- **Sort-card answer drops `limit` (Deferred `5a` / `S6`)**: When a shaping turn asks an interactive column-clarification card (e.g. missing/ambiguous sort column) on a message that also included a row limit, the card only resolves the sort column and drops `limit` (deferred `5a` / `P5`).
- **Deterministic code reader limitation on combined sort + limit (`S6` / Finding `1b`)**: The legacy deterministic code reader in `fileSpec.ts` (`deterministicShapeSpec`) was kept untouched per scope rules; combined phrases like `«رتب حسب النص أول ١٠»` can still misparse `النص أول ١٠` as a column name in deterministic mode until the code reader is retired in a follow-up PR (`1b`).
- **Deferred items (`plan §8`)**: `5a` (carry `limit` across clarification cards), `5b` (`«آخر N»` bottom-N slicing when sort direction is implied), `5c` / `P6` (`named` `use:"file"` enforcement — explicitly omitted per CTO approval), and `1b` (retirement of `deterministicShapeSpec`).

## 3. Verification Evidence

- **TDD Fail-first (pre-src edits on `3f2f034c`)**:
  - `tests/ul2a2d-wide-file.test.ts`: `28 passed (28)`
  - `tests/ul2a2g-limit-routing.test.ts`: `12 failed | 16 passed (28)` (failing on `T1`×4, `T2`, `T3`, `T4+S7`, `T8+S1`, `T5`, `T6`, `T9+S1`, `T10+S2`).
- **2160-case routing grid parity (`zz-2g-grid.test.ts`)**: `2160` before == `2160` after (`DIFF_LINES=0`).
- **Mutation verification (`28/28` KILLED in detached `/tmp/ul2a2g-mutant-wt`)**: `Z1`–`Z17` (including all 4 download builders `Z11-xlsx`, `Z11-csv`, `Z11-genXlsx`, `Z11-genPayload`, all 5 prompt lines `Z17-A1/A2/A3/limit/contains`), plus `S1-startsWith`, `S1-disclosure`, `S7-coerce`, and `S7-dropBadLimit`.
- **FIX1 (`D-0310`) TDD Fail-first on `d6453f80`**: `tests/ul2a2g-limit-routing.test.ts` `4 failed | 29 passed (33)` (`F1`, `F2 & F4`, `F3`, `F5 N2`).
- **FIX1 Mutation verification (all killed in detached worktree)**: `F1-liftNamed`, `F1-topWins`, `F2-form1Example`, `F3-rejectEchoed`, `F3-allowUnasked`, `F4-noColPrompt`, `F5-N2-latin`, `F5-N1-longText`.
- **Rollback**: Revert this PR cleanly; no database migration, feature flag, or persisted schema change is introduced.
