# DT-20261213-sheet-polish · PR-2: بطاقات الهاتف والدفعة الأولى

- **الفرع**: `team/DT-20261213-sheet-polish-pr2` (من `origin/main` `4016473b`)
- **الأمر**: `O-SP-PR2` (`D-0578`) · **الخطة**: `PLAN-v2.md` (`sha256 e834b8f9…4469`) · **مراجعة G1**: `CR-G1.md` (`GREEN` + `P1-1`, `P1-2`, `P2`)

## ما تغيّر
1. **`src/lib/agentMission/stage2/liveSheetView.ts`**:
   - إضافة `CardLines` و`linkHostOf` و`cardLinesOf` و`shownAfterPoll` (بدون تعديل `rowPartsOf` أو `liveSnippetsOf` أو `@handle`).
   - **P1-1**: السماح لعمود `"latin"` (مثل الأسماء الإنجليزية بالكامل) أن يكون عنوان البطاقة، مع إبقاء المدينة `"short"` فقط.
   - **P1-2**: حصر قاعدة الاسم أولًا (عند غياب `leadCol`) في الأوراق التي يبدأ عمودها الأول `kinds[0]` بـ `"short" | "latin"` بدل قراءة عناوين الأعمدة؛ وبذلك تبقى أوراق المنشورات والتعليقات (التي تبدأ بـ `"long"`) محتفظةً بنص المنشور أو التعليق عنوانًا للبطاقة دون دفعه أسفل اسم المستخدم.
2. **`src/hooks/useLiveRows.ts`**:
   - استدعاء `shownAfterPoll(before, s.total, animate, primed.current)` لعرض الدفعة الأولى كاملةً فور وصولها بدل التدرج صفًا بصف.
   - تمرير `leadCol` اختياريًا في `LiveRowsSheet`.
3. **`src/components/mission/LiveSheetCards.tsx`**:
   - عرض الاسم أولًا (`live-card-title`)، ثم العنوان (`live-card-address`)، ثم سطر التفاصيل (`رقم N · المدينة · المضيف · الإحصائيات`) مع نص رابط فقط بدون `<a>` متداخلة، والإبقاء على `line-clamp-2` عندما يكون العنوان هو النص الوحيد (بدون سطر عنوان منفصل).
4. **`tests/dt-20261213-sheet-cards.test.tsx`**:
   - اختبارات الخطة 1–4، و`1b (P1-1)` للأسماء الإنجليزية، و`1c (P1-2)` لأوراق المنشورات والتعليقات، و`3b (P2)` لاختبار الـ hook runner على `useLiveRows`.

## التحقق والنتائج
- **Fail-first على `origin/main` (`4016473b`)**: فشلت الحالات السبع في `tests/dt-20261213-sheet-cards.test.tsx` (`7 failed`).
- **الطفرات (`M1..M5`)**: قُتلت جميعها وأُعيد الكود لحالته النظيفة.
- **بوابة D-0274**: `tsc 0`، `agent:typecheck 0`، `vitest related`: `Tests 986 passed / 0 failed, files 56`؛ وبانحدار `B-S4` (`dt-20261212-live-snippets.test.ts` + `stage2-live-sheet-ui.test.tsx` + `stage2-live-grid.test.tsx` + `dt-20261212-livesheet-layout.test.tsx` + `design-guards.test.ts`): `56 passed (56)` في 6 ملفات.
