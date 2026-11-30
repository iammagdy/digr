# UL2a-2h: Code Reader Boundary, Pending Card Spec, File Facts (`ask`), Reply Quality, and Exact-Match Flag

- **Order**: `DT-20261128-ul2a2c-shape-polish / UL2a-2h`
- **Plan**: `plan-2h-v1-frozen.md` (`sha256: e9f04dd6b8138e043deedacc2b4cb1f04482e44dcd207800ba7dbc865ad6d6c5`) + CTO `D-0315` (`design-check-2h-v1.md`) + Gate 1 r1 GREEN (`DT-20261128-ul2a2h-G1r1.md`, rulings `D-0316`)
- **Base commit**: `cc23fa120ea893ab27b448299424601218ab5a32` (`origin/main`, PR `#734`)

## 1. Root Causes & Design Summary

1. **Item 1a — Whole-name code reader boundary (`src/lib/fileSpec.ts`)**:
   - `deterministicShapeSpec` (`sortSpec`, `filterSpec`, `columnsSpec`) previously captured trailing words like `"النص أول ١٠"` or `"الإعجابات الأكثر"` as part of the column name, producing a wrong `"not found"` card instead of routing to the shaping model.
   - Added `hasDigitChar` and `isWholeColumnWord`: a captured name is accepted by code only if it resolves directly via `resolveGroupColumn`, or has no digits and no proper word prefix that resolves to a real column. Glued phrases (`"رتب حسب النص أول ١٠"`) return `null` so the shaping model reads them; clean missing columns (`"رتب حسب المشاهدات"`) stay deterministic with 0 model calls.
   - **Trade-off (`S7`)**: A glued sentence now requires the shaping model; if the shaping model is unavailable/down (`fail`/`cant`), the customer sees the generic `SHAPE_MODEL_FAILED_AR` (`"لم أستطع فهم الشكل..."`) instead of the old column card.

2. **Item 1b — Pending card spec completion (`src/lib/fileSpec.ts`, `src/lib/shapeTurn.ts`, `src/functions/shared/chatHandler.ts`)**:
   - When the shaping model's spec has an unknown column with `limit`, filters, sort direction, or split and raises one of the four column cards, `validateShapedOutput` attaches `pending: PendingShapeSpec` (`questionId`, `spec`, `replace`), which `chatHandler` stores on the card's message row as `plan.shapePending`.
   - `resolveShapeAnswer` reads `pending` ONLY from the latest assistant message (`shapePendingFromPlan`), completes only the card's matching step via `completePendingSpec`, and re-validates via `validateFileSpec` — keeping `limit`, filters, sort direction, and split intact.

3. **Item 2 — Delivered file facts via `file_turn: "ask"` (`src/lib/agentMission/conversationModel.ts`, `src/lib/shapeTurn.ts`, `src/functions/shared/chatHandler.ts`)**:
   - Added `"ask"` to `FileTurn` / `FILE_TURNS` and `openResultPromptLines` (`S4`: included ONLY when `ctx.open` is `null`; with an open plan, the decision prompt is byte-identical to `main`, and `decideTurn` ignores `ask` while `ctx.open` is set).
   - When `fileTurn === "ask"`, `decideTurn` returns `model_(null, false, null)` immediately (no reply guard or regeneration call). `chatHandler` answers deterministically via `fileFactsAnswerAr` using code-counted rows and visible columns (no model numbers, no price line, 0 charge).
   - **Semantics (`S5` & `S9`)**:
     - `fileFactsAnswerAr` counts the **delivered** file's rows (first sheet's row count when a multi-sheet agent workbook is present, plus `SHEET_SENTENCE_AR`).
     - Columns are counted by distinct `titleAr` among visible columns; any title rejected by `checkCustomerText` (e.g. Latin or legacy `"سجل"`/`"صف"`) is still counted but omitted from quoted examples.
     - (`S5`) If an earlier assistant row in `messagesContext` carries `plan.fileShape` (a custom shaped file was already built), `fileFactsAnswerAr` leads with `"الملف الأصلي فيه …"` instead of `"ملفك فيه …"` so the customer knows the count describes the original delivered file.

4. **Item 3 — Shaping reply quality (`src/lib/shapeTurn.ts`)**:
   - **3a Retry on named column**: When `runShapeModel` receives a Form 2 (`"kind": "answer"`) response even though `customerNamedColumnKeys` detects a real column in the customer's text (`textMentionsTitle` with `S10` multi-word phrase + `S1` joined prefix stripping `و/ب/ل/ف/ك` + `ال`), it performs ONE retry with a short system note naming the column(s) and sums token usage (`retried: true`). Does not retry on `cant` or code-level parse failures.
   - **3b Drop unrequested `columns`**: `dropUnrequestedColumns` strips `spec.columns` from model-built specs when none of the selected columns was named by the customer (or when all visible columns were listed), preventing `"أول ٣"` from unexpectedly hiding columns; `pruneEmptySpecFields` also strips empty arrays (`[]`).
   - **3c Form 2 number-neighbour guard (`S6`)**: `numberNextToForeignWord` checks each repeated number's before/after neighbours against `customerText` words (including after stripping one leading joined letter `و/ب/ل/ف/ك` + `foldColumnName`) and product noun phrases (`firstResultsAr`/`resultsCountAr`), blocking unasked units/prices like `"٥٠ نقطة"` or `"السعر ٥٠ يا فندم"`.
   - Added 4 prompt rules in `shapeSystemPrompt` (dialect verb/question reuse, named column never asked, no unrequested `columns`, `"exact": true` next to `"spec"`).

5. **Item 4 — Explicit exact-match flag & code-like column protection (`src/lib/shapeTurn.ts`, `src/functions/shared/chatHandler.ts`)**:
   - `parseShapeModelAnswer` reads top-level `exact` and lifts `spec.exact` (top-level wins); `applyWidenedTextFilters` skips widening when `exact === true` or when `isCodeLikeColumn(rows, col.key)` detects that more than half of non-empty cells are single tokens containing a digit (`A1`/`A10`).

6. **Item 5 — Small fixes (`S8` / `G2r2 N1` & `N3`)**:
   - In `parseShapeModelAnswer`, when both top-level and `spec.named` carry arrays, `named` merges both (`[...top, ...nested]`) so a nested missing column is never hidden by `named: []`; `closest` keeps top-level wins.

## 2. Not Proven Offline / Live Verification Scope (`§5`)

- Offline tests use faked models and faked DB rows. Real-model compliance for `file_turn: "ask"` (`L-A1`, `L-A2`, `L-A3`, `L-A4`), `L-G1` / `L-G2`, `L-P`, `L-E`, and dialect adherence (`L1a` / `L-D`) is evaluated in CTO's live replay.

## 3. Deferred Notes

- **Value-choice card (`shape_choice_required`)**: Still resolves to the chosen filter instruction only (`shapePending` supports only the 4 column cards).
- **Legacy continuation from original message (`5b`)**: Deferred (unchanged).
- **`named` omission enforcement (`5c` / `P6`)**: Conditional on production `shape_named_omitted` >= 5%.
- **Limit checked against customer text words (`G2r1 N4`)**: Deferred (reply explicitly discloses the limit).

## 4. Verification Evidence

- **TDD Fail-first on `cc23fa12`**:
  - `tests/ul2a2h-file-questions.test.ts`: `26 failed | 9 passed (35)` (passing counters: `T1b` ×7, `T2b`, `T10`).
  - `tests/ul2a2h-file-questions.test.ts` + `tests/ul2a2g-limit-routing.test.ts`: `2 failed (2)` files, `27 failed | 41 passed (68)` tests.
- **Mutation verification (`31/31` KILLED in detached `/tmp/ul2a2h-mutant-wt`)**: `Z1`–`Z27` (incl. `Z22b`) + `M1`, `M12`, `M15`, `M22` all killed.
- **Rollback**: Revert this PR cleanly; no database migration, feature flag, or persisted schema change is introduced (`plan.shapePending` is ignored by existing readers).
