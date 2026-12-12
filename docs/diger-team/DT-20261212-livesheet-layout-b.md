# DT-20261212-livesheet-layout-b (O-825B)

Follow-up polish for PR #825 on `/dashboard/chat`:

1. **Desktop reopen pill colon (`LiveSheetHost.tsx`):** Replaced ` · ` with `: ` in `LiveSheetReopenBar` so the counter reads «اعرض الجدول: ٢٩ من ٣٠» instead of reading like `٢٩٠ من ٣٠`.
2. **Column widths without keyword lists (`LiveSheetGrid.tsx`):** Replaced `COMPACT_GEO_RE` with value-based sizing for `"short"` columns (`maxLen` across header and visible rows: `base = clamp(ceil(maxLen * 7.5) + 24, 96, COL_WIDTH.short)`, `grow = maxLen <= 14 ? 1 : 2`), keeping `headerMinWidth` so headers like «الموقع الإلكتروني» and «عدد الموظفين» are unclipped at `1440×900` and `1280×720`.
3. **Refresh effect deps (`src/app/dashboard/chat/page.tsx`):** Narrowed the `useEffect` dependency from the whole `liveSheetState` object to `liveSheetState.refresh`.
4. **Row 1 under sticky header (`LiveSheetGrid.tsx`):** Added `rowsFitBox` so when every real row + header fits the scroll container, `toBottom` and the initial layout effect keep `scrollTop = 0`, leaving row 1 fully visible below the sticky header while preserving follow-the-bottom and sticky headers on longer lists.

## Verification

- `npx tsc --noEmit`: exit `0`
- `npm run agent:typecheck`: exit `0`
- `npx vitest related --run src/app/dashboard/chat/page.tsx src/components/mission/LiveSheetGrid.tsx src/components/mission/LiveSheetHost.tsx tests/dt-20261212-livesheet-layout.test.tsx`: `52/52` files passed, `956/956` tests passed
- `npx vitest run tests/design-guards.test.ts`: `1/1` file passed, `7/7` tests passed
- `npx next build`: exit `0` (`136/136` static pages)
- Playwright screenshots (`/var/lib/openbot/OpenBot/Shared/diger-qa/lsl825b2/`):
  - `1440x900-running.png`, `1440x900-finished.png`, `1440x900-finished-3rows.png`, `1440x900-hidden.png`
  - `1280x720-finished.png`
  - `390x844-running-chat.png`, `390x844-running-sheet.png`, `390x844-finished-sheet.png`
