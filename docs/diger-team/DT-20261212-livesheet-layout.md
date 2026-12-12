# DT-20261212-livesheet-layout — Live Sheet Split View Layout

## What Changed for the Customer
- **Desktop (`>= 1024px`):** As soon as a mission has a live or final sheet, the chat page switches to an RTL split view: the chat column sits on the right (`360px`–`420px`) with its own scroll and composer, while the sheet fills the rest of the screen on the left from under the top bar to the bottom.
- **Sticky Panel Header:** Always shows the live status dot, title (`ما جمعناه حتى الآن` / `النتائج النهائية`), counter (`٩ من ٣٠`), `تنزيل إكسل` when ready, `أخفِ الجدول` (with an `اعرض الجدول` pill to reopen), and a full-screen toggle (`ملء الشاشة` / `تصغير الشاشة`).
- **Mobile & Tablet (`< 1024px`):** Adds a top switch (`المحادثة | الجدول (٩ من ٣٠)`), a sticky bar above the composer (`الجدول: ٩ من ٣٠ — افتح`), and a full-screen `الجدول` tab showing `>= 8` rows cleanly without the composer overlapping.
- **Counter-case:** Conversations with no sheet keep the exact centered `~680px` chat layout with no split view and no mobile switch.
- **Scope:** Layout and placement only; no changes to `LiveSheetGrid` column headers, mission card pricing/steps, or backend APIs.

## Local Build & Playwright Verification (`(a)`–`(g)`)
| Case | Viewport | Observed Result | Screenshot |
|---|---|---|---|
| (a) Desktop split | `1440×900` | 15 visible data rows (`>= 10`), all 5 column headers unclipped, composer does not overlap panel | [case-a-1440x900.png](./DT-20261212-livesheet-layout/screenshots/case-a-1440x900.png) |
| (b) Laptop split | `1280×720` | 15 visible data rows (`>= 8`), no horizontal overflow | [case-b-1280x720.png](./DT-20261212-livesheet-layout/screenshots/case-b-1280x720.png) |
| (c) Mobile chat & sheet tabs | `390×844` | Switch `المحادثة \| الجدول (١٢ من ٣٠)` works, sticky bar `الجدول: ١٢ من ٣٠ — افتح` above composer, 12 rows (`>= 8`) in sheet tab | [case-c-mobile-chat.png](./DT-20261212-livesheet-layout/screenshots/case-c-mobile-chat.png) · [case-c-mobile-sheet.png](./DT-20261212-livesheet-layout/screenshots/case-c-mobile-sheet.png) |
| (d) Hide & reopen | `1440×900` | `أخفِ الجدول` restores centered chat and shows `اعرض الجدول`; clicking reopens split panel | [case-d-hidden.png](./DT-20261212-livesheet-layout/screenshots/case-d-hidden.png) |
| (e) Composer usable | `1440×900` | Typed into `#chat-composer-input` while split panel open | [case-e-composer-1440x900.png](./DT-20261212-livesheet-layout/screenshots/case-e-composer-1440x900.png) |
| (f) Counter-case (no sheet) | `1440×900` | Centered chat layout, no split panel, no mobile switch | [case-f-counter-no-sheet.png](./DT-20261212-livesheet-layout/screenshots/case-f-counter-no-sheet.png) |
| (g) Finished mission | `1440×900` | Opens with `النتائج النهائية` (`٢٩ من ٣٠`, 29 unique rows) and `تنزيل إكسل` in panel header | [case-g-finished.png](./DT-20261212-livesheet-layout/screenshots/case-g-finished.png) |

## Fix push 2 (O-825-FIX2)
- `LiveSheetHost.tsx` added to the stage2 wiring list in `tests/stage2-isolation.test.ts`.
- Host buttons now have a 44px hit area (`min-h-11` / `min-w-11`); no allow-list entries added.
- Mobile pill text is `الجدول: ٢٩ من ٣٠ — افتح` (colon instead of a middle dot next to Arabic digits).
- Screenshots `case-a-1440x900`, `case-c-mobile-chat`, `case-c-mobile-sheet` re-shot from a local dev build.
