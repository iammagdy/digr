# DT-20261212-iran-split-p0 — توثيق PR-B (#816)

## ملخص المهمة (بنود A–G)
- **A**: تشغيل الطلبات المركبة (multi-item with follow-up stages) في كارت واحد وتسعير وتسوية كل بند بسعره بدون رسالة «ابعت كل جزء لوحده».
- **B**: تحسين كارت التخطيط (planning card) بحيث يتحرك لقدّام بس، ويعرض الجزء الحالي (part counter)، وما يلوّنش الخطوات المكتملة بالأحمر عند الفشل.
- **C**: زر «تواصل مع الدعم» يفتح نموذج التواصل (contact form) متعبّي تلقائيًا ببيانات العميل وتفاصيل الطلب وقابل للتعديل.
- **D**: إصلاح سوء قراءة تعديل الطلب (plan edit)، وتحديد عدد افتراضي معقول للتعليقات، وتوحيد وحدة العرض، وتحسين مطابقة العينات (sample relevance).
- **E**: فتح المحرر التفاعلي (interactive editor) من أي زر «عدّل الطلب» مع تحديث السعر لحظيًا وتوضيح التغيير على الكارت.
- **F**: إصلاح زر «اعتمد» على النسخة المصغّرة وتحديث نص الكارت ليعكس الأعداد الجديدة.
- **G**: إخفاء أزرار وسعر الكارت القديم عند حدوث خطأ أو وجود نسخة أحدث وإظهار رسالة الخطأ على الكارت نفسه.

## نطاق PR-B
- إضافة عدّاد الأجزاء (`plan_part` / `plan_parts`) في عنوان خطوة العينة (`customerView`) عشان التقدم يتحرك لقدّام فقط بدون تكرار مرحلة العينة.
- نقل جملة الانتظار الهادئة للسطر الثانوي (`liveDetailAr`) في `AgentMissionCard` بدل استبدال العنوان الرئيسي.
- الحفاظ على علامات الصح للخطوات المكتملة عند الوصول لخطوة التسعير (`planning_price`) بدون تلوينها بالأحمر في كارت النهاية.
- إضافة دالة `missionSupportMessageAr` (C1) في `supportContact` لتجهيز نص رسالة الدعم المعبّأ مسبقًا.

## الروابط والبوابات
- طلب السحب: [PR #816](https://github.com/iammagdy/digr/pull/816)
- خطة التنفيذ: `B-C-plan.md` (sha `fa4f259b91c6`)
- مراجعة الكود: `CR G1 GREEN`، و`CR G2 r1 GREEN` (`0 P0`)

## D24 — تعديلات `allChildrenPerParentOf` والحكم على العينات وإعادة تسعير خيار «سلّمني الموجود فقط»
- **D2 (`ALL_CHILDREN_HEADROOM` / `ALL_CHILDREN_FLOOR`)**: حساب `perParent` لخطوات `count.all` الفرعية من أكبر عدّاد للوالد في العينة (`Math.ceil(max * 1.5)` ضمن `[10, 500]`)، مع الرجوع إلى `ALL_CHILDREN_CAP` (500) عند غياب العدّاد.
- **D4 (`judgeSampleRows` / `judgedEvidenceOf` / `judgedYieldFieldsOf`)**:
  - إعادة المحاولة الشاملة في `judgeSampleRows`، وتتبع وحفظ `sampleExamined` / `sampleMatching` في اللقطة للطلبات غير الزمنية.
  - فحص المسار الثاني عند انخفاض المطابقة عن `0.5`، ونصوص العملاء الدقيقة (`OFF_SUBJECT_LINE_AR` و`NON_TIMELINE_JUDGE_FAILED_AR`).
  - توحيد حساب العائد المقاس في `judgedYieldFieldsOf` لكل من `assemblePlan` و`priceStageForOption` (تعديل D-0570: خيار «سلّمني الموجود فقط» يُسعَّر بنفس العائد المقاس للكارت بينما تبقى الخيارات التركيبية عند عائد 1).
- **الاختبارات**: `tests/dt-20261212-iran-d2-all-children.test.ts` و`tests/dt-20261212-iran-d4-sample-judge.test.ts` و`tests/dt-20261212-iran-d24-money.test.ts` (باتش `d24-money-tests.patch` + `d24-option-reprice-amendment.patch`).

## page cap — صفحة احتياطية واحدة لمسار الشركات المموّل (29 من 30)
- **السبب الجذري**: `maxPages = ceil(rows / pageSize)` كان يضبط `3` صفحات لـ `30` صفًا، فإذا رجعت صفحة قصيرة (`9+10+10`) يتوقف المحرك عند `29` صفًا بسبب `page_limit`.
- **التعديل (`agent/src/llmPlanner/planner.ts`)**: بعد حساب `measured_cost_per_row_usd` وتسعير الخطة وفحص الملاءمة (`funded`)، إضافة صفحة احتياطية واحدة (`maxPages += 1`, `maxTotalMicros = maxPages * maxPerCallMicros`) فقط عندما `pageSize !== null && !acceptedShort && maxPages + 1 <= enginePageCapFor(rows)` وبشرط أن تغطي ميزانية التنفيذ الحالية (`executionBudgetUsd(plan.price.reservePoints)`) التكلفة الإضافية، ثم ضبط `stage.max_pages = maxPages` بعدها.
- **الحياد المالي**: السعر والحجز (`unitPricePoints`، `reservePoints`، `maxChargePoints`) والتكلفة المقاسة لكل صف والعروض المصغرة (`largestFundedRows`) تبقى كما هي تمامًا بدون تغيير.
- **الاختبار**: `tests/dt-20261212-pagecap-slack.test.ts` (الحالات الثمانية من `PLAN-pagecap-LA.md` §4).

## Fix push 1 (Amendment 3) — Bushehr PR-2 (#827)
- **السبب (HoCR-827-G2.md P0-1)**: بعد استنفاد أسئلة التوسيع (`scoutAllowed = false`) في حالة النتيجة الصفرية الكاملة (`all-zero`)، لم يحذف `dropZeroParts` الخطوة لعدم وجود خطوة مستقلة قابلة للتسليم، فتم تسعير خطوة صفرية في حدود التسعير (`planner.ts:2684`).
- **التعديل (`661d2d32`)**: إضافة شرط `|| [...built.values()].some((b) => b.step.deliver && zeroOf(b))` عند حدود التسعير في `agent/src/llmPlanner/planner.ts` لإرجاع `cannot/no_step_served` بدون خطة أو سعر أو حجز، مع اختبار `FB-8` في `tests/dt-20261212-bushehr-pr2-fallback.test.ts`.
- **إصلاح CI (`O-827-CIFIX`)**: حذف اختبار `FB-6` المعتمد على `git diff origin/main` واستيراد `execFileSync` من `tests/dt-20261212-bushehr-pr2-fallback.test.ts` لأنه يفشل في بيئة CI لعدم توفر `origin/main` (وقد تحقّق HoCR يدويًا من عدم مساس الحلقات).

## Bushehr PR-3 — كارت المطابقة الصفرية + F5 الشحن + ملاحظة رفض التعديل في الدردشة
- **طلب السحب**: [PR #828](https://github.com/iammagdy/digr/pull/828) (فرع `team/DT-20261212-bushehr-pr3`).
- **ما تغيّر**:
  - `src/lib/agentMission/customerActions.ts`: إضافة علم `zeroMatch: true` فقط على مسار `!price` عندما يكون `storedPlanReplanReason(plan)` موجبًا، وقصر `mode: "top_up"` (F5) في مسار عدم وجود مرشح أصغر على حالة وجود نسخة صالحة ضمن سقف المهمة (`capPoints`)، وإلا يعود `mode: "edit"` مع `limitedBy: "cap"` حتى لو كان الرصيد أقل من السقف (ملاحظة P1 من `HoCR-828-G2.md`).
  - `src/components/mission/AgentMissionCard.tsx`: عرض كتلة `zeroMatch` (`ZERO_MATCH_REPLAN_AR` وزرّي إعادة إرسال الطلب وإلغاء المهمة) مع إخفاء السعر والحجز وزر الاعتماد، وإضافة كتلة `affordability?.mode === "top_up"` (F5) مع توسيط نص رابط «اشحن رصيدك» (`inline-flex items-center justify-center no-underline`).
  - `src/app/dashboard/chat/page.tsx`: عرض سطر الحالة (`role="status"`) قبل الكارت عند وجود `cardNoteOf(m.content)` سواءً لرفض التعديل (`agent-edit-refused`) أو لتطبيق التعديل (`agent-edit-done`).
- **حالات الاختبار الإلزامية (`P3-1..P3-9` + `HoCR-828-G2 P1`)**:
  - `tests/dt-20261212-bushehr-pr3-card.test.tsx`: `P3-1` (علم `zeroMatch: true` بدون قراءة `credit_ledger` أو مكالمات مالية)، `P3-2` (ظهور `ZERO_MATCH_REPLAN_AR` وإخفاء `٨٬١١٦` و`٩٬٣٣٣` و«تُحجز» وزر الاعتماد)، `P3-3` (مسار التحكم عند `sample_matching=1`)، `P3-4` (F5 `top_up/wallet`)، `P3-5` (تحكم السقف `edit/cap`)، `P3-6` (رصيد `0` أقل من الحد الأدنى يعيد `top_up`)، وحالتا `HoCR-828-G2 P1` (`cap 11 + wallet 10` يعيد `edit/cap` بدون رابط الشحن وبلا مكالمات مالية، وتحكم `cap 11 + wallet 10,000`).
  - `tests/dt-20261212-bushehr-pr3-chat-edit.test.tsx`: `P3-7` (رفض التعديل في المسار الفعلي يعيد HTTP `409` دون تعديل الصف أو استدعاءات مالية)، `P3-8` و`P3-9` (عرض سطر الرفض وسطر إتمام التعديل `role="status"` قبل الكارت مع التفاف النص وتجاهل الرسالة العادية).
- **بوابة D-0274**: `tsc 0`، `agent:typecheck 0`، `vitest related`: `Test Files 514 passed (514)`، `Tests 8538 passed | 47 expected fail (8585)` (`0 failed`)، واختبارات الحرس `design-guards.test.ts` (`7/7`) و`audit-phase4-mobile.test.tsx` (`17/17`).
