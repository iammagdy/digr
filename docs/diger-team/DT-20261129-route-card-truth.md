# DT-20261129-route-card-truth: مسارات الشركات وحقيقة أرقام الكارت

- **الطلب (`Order`)**: `DT-20261129-route-card-truth` (`ORDER D-0351 CTO`)
- **الخطة المعتمدة**: `plan-v2.md` (`sha256: 430912f44974bdd3122916e65dc101d218b74a35612244a2b6bf4fa70caa5cfe`) + ملحق `D-0350` + قرارات `D-0351` (`S-1`..`S-8`)
- **القاعدة (`Base`)**: `origin/main` (`3ada58e1bf1ddf40b1a3d06ee8b68da6758f3be8`)
- **الفرع**: `team/DT-20261129-route-card-truth`

---

## ١. السبب الجذري (Root Cause)

1. **اختيار مسار غير مناسب لطلبات الشركات البسيطة**: طلبات شركات ذات خطوة واحدة (مثل «عايز ٢٥ شركة برمجيات في مصر») كانت تقع على مسار الخرائط (`google.serp.maps`) بدل مسار الشركات الذي يحمل مدخلات التصفية المعلنة (الصناعة، الدولة، الحجم)، دون آلية اشتقاق من الكتالوج تعرض مسارًا أفضل.
2. **ادعاءات غير مدعومة على كارت الخطة**: كارت الخطة كان يعرض سطور افتراضات من النموذج تدّعي تطبيق شروط رقمية (مثل استبعاد الشركات خارج نطاق ٥١–٢٠٠ موظف) رغم أن المصدر الفعلي تجاهل الفلتر ولم ترصد العيّنة أرقامًا داخل النطاق.
3. **حالة الأعطال (`Audit Outage`) و S1**: غياب وسم الأسطر التي كتبها النموذج (`model_assumptions_ar`) وإغلاق S1 على تعارض «الشركات فقط مقابل المسؤولين» دون السماح بمرور كارت خادع أو خفض صامت.

---

## ٢. ملخص التغييرات المنفذة

1. **مراجعة المسار المشتقة من الكتالوج (`agent/src/llmPlanner/routeCheck.ts`, `agent/src/llmPlanner/planner.ts`) — `D-0348 R1` + `D-0351 S-2`**:
   - اشتقاق `routeOffersFor` كليًا من بيانات الكتالوج (`capabilities`, top `FACT_INPUTS` `filter_inputs`, `item_fields`, `summary`) دون أي أسماء منصات أو مزودين أو قدرات ثابتة في الكود (`A4d`).
   - تطبيق قاعدة **`D-0351 S-2` (تغطية أكبر بصرامة)**: لا يُعرض مسار بديل إلا إذا غطّى شروطًا مصرحًا بها **أكثر بصرامة** من المسار الحالي (`r.covered >= 1 && r.covered > currentCovered`) مع مطابقة كل كلمات مدخل الفلتر العلوي (`topNames`) بدل تجزئة الأسماء المركبة عشوائيًا. هذا يمنع تحول طلبات الأماكن («مطاعم في المعادي») والوظائف ومنشورات السوشيال إلى مسارات أخرى.
   - إضافة عدادات `RJ1` و`RS1` في `scripts/capabilities/replay-route-card.ts` مع الإبقاء على البوابات الهيكلية (`routeStepOf`: خطوة واحدة مسلّمة، بلا مصدر مسمى، بلا طلب مسؤولين، ليست `accepts_available`، مع وجود `deps.accept`).

2. **تدقيق الكارت الرقمي (`agent/src/cardAudit.ts`, `agent/src/runMission.ts`) — `D-0350` + `D-0351 S-4/S-5/S-6/S-7`**:
   - التحقق الحتمي (`backingOf`) لكل شرط رقمي يذكره النموذج (باقتباس حقيقي من كلام العميل وأرقام من الاقتباس نفسه): مدخل مرسل (`sent` بعد استبعاد مفاتيح الترقيم `paramsWithoutPagination` سواء من ميتاداتا الكتالوج أو القائمة الافتراضية `D-0351 S-5`) ولا تناقضه العينة، أو تصفية بالكود (`code`) مثبته على عينة العمود.
   - عند غياب الدعم، تُزال فقط الأسطر الموسومة في `model_assumptions_ar` (`applyAudit` يتحقق من `model.has(l)`، `D-0351 S-6` + `N4/N5/N8`) ويُستبدل العنوان لو ادّعى الشرط، ويُضاف سطر صريح مكرر-آمن لكل شرط: `شرط «{quote}»: مش متأكدين منه ولا نقدر نضمنه.`.
   - عند تعطل نموذج التدقيق مرتين (`withoutModelClaims`)، تُحذف الأسطر الموسومة في `model_assumptions_ar` فقط وتبقى سطور الكود (مثل `BEST_EFFORT_NOTE_AR` و`PEOPLE_DROPPED_NOTE_AR`)، ويُضاف سطر العطل `OUTAGE_LINE_AR`: `شروط الأرقام في طلبك: مش متأكدين منها ولا نقدر نضمنها.` مع تسجيل الحدث `card_audit_unverified`.

3. **دمج `S1` وحارس التعارض + وسم `recoverFromSaved` (`agent/src/tools.ts`, `src/lib/agentMission/plan.ts`) — `D-0350` + `D-0351 S-1/S-4`**:
   - نقل حزم `S1` وحارس التعارض من `5b652983` بدون استخدام `evidence/s1.patch`: تصدير `planningDecidedNoPeople` و`askedPerParent` في `tools.ts`، وتمرير `plannerDecidedNoPeople` إلى `PlanLookup` في `plan.ts`.
   - تثبيت حالة `D-0351 S-1` («معاهم صناع القرار»): عند اقتراح مرحلة مسؤولين مع `planningDecidedNoPeople` يُطرح السؤال المغلق (`CONFLICT_COMPANIES_VS_PEOPLE_QUESTION_AR`) بصفر نقاط، ولا يصدر كارت شركات فقط صامت أبدًا.
   - وسم أسطر النموذج في `propose_plan` وفي `recoverFromSaved` (`assumptionsHint`, `D-0351 S-4`) وفي المخطط الممول (`planner.ts`) داخل `model_assumptions_ar` فقط، دون وسم سطور الكود.

4. **سقالة التقييم والحزم (`evals/live-intelligence/{synthetic.ts,run.eval.ts,cases.ts}`) — `D-0351 S-3/S-8`**:
   - دعم تصفية عدد الموظفين أو تجاهلها (`LIVE_EVAL_SYNTHETIC_FILTERS=ignore`) في `synthetic.ts` مع تحذير مرئي `console.warn` عند مفتاح حجم غير معروف (`D-0351 S-8`).
   - ربط `plannerModel` و`auditModel` في `run.eval.ts` لحالتي `OP1` و`OP3` (`D-0351 S-3`) ونسخ `OLDPATH_REGRESSION_CASES` في `cases.ts`.

---

## ٣. نتائج التحقق (Verification & Mutants)

- **TDD Fail-First (على القاعدة `3ada58e1` قبل توصيل الخطافات)**:
  - أمر التشغيل على الحزم الخمس: `Test Files 4 failed | 1 passed (5)` — `Tests 30 failed | 38 passed (68)`.
- **الحزم الخمس للـ PR (بعد آخر تعديل تحت `flock /srv/diger-team/shared/heavy.lock`)**:
  - `tests/dt-20261129-route-card-truth.test.ts` + `tests/dt-20261129-route-card-truth-e2e.test.ts` + `tests/dt-20261129-route-card-s1.test.ts` + `tests/replay-route-card.test.ts` + `tests/dt-20261129-oldpath-company-refusal.test.ts`: **Test Files `5 passed (5)` | Tests `74 passed (74)` | `0 failed`**.
- **بوابة الدفع D-0274 (تحت `flock /srv/diger-team/shared/heavy.lock`)**:
  - `npx tsc --noEmit -p .`: **EXIT 0 (`0 errors`)**
  - `npm run agent:typecheck`: **EXIT 0 (`0 errors`)**
  - الحزم المسماة في `plan-v2.md §6.3` + `tests/dt-20261129-oldpath-company-refusal.test.ts` (بديل `vitest related` التي تتجاوز ٢٠٠ ملف حسب `D-0193 (2)`): **88 ملفًا — `87 passed | 1 skipped (88)` | `1771 passed | 1 skipped (1772)` | `0 failed`** (الملف المتخطى بدون مفتاح حي: `tests/b2b-understanding-real-model.test.ts`).
- **اختبارات الطفرات (`48 / 48 KILLED`) في نسخة معزولة**:
  - `44/44` في التشغيل الشامل (`task-1321`) + `4/4` بعد ضبط هدف المنصة وتغطية `M34`, `M35`, `M26`, `M27` (`task-1372`):
    - مسار المراجعة: `M1`, `M2`, `M3`, `M4`, `M5`, `M6`, `M7`, `M8`, `M30`, `M34`, `M35`, `M37`, `M38`, `S2 strictly-more`.
    - تدقيق الكارت والخطافات: `M9`, `M10`, `M11`, `M12`, `M13`, `M14`, `M15`, `M17b`, `M18`, `M19`, `M20`, `M21`, `M22`, `M23`, `M24`, `M25`, `M33`, `M40`, `M41`, `M42`, `M43`, `M44`, `M45`, `N4`, `N5`, `N8`.
    - S1 وحارس التعارض والسقالة: `M26`, `M27`, `M28`, `M29`, `S1 without conflict guard`, `M31`, `M46`, `M32`.

---

## ٤. القيود والمؤجلات وخطة التراجع

- **لم يُنفَّذ محليًا (عمدًا حسب التعليمات)**: أي مكالمات حية أو مدفوعة لـ `replay-route-card` أو `live-intelligence` (بانتظار مراجعة البوابة).
- **المؤجل (من `plan-v2.md §10`)**:
  - **D-2 (تدقيق الشروط الفئوية / غير الرقمية)**: التدقيق الحالي يغطي الشروط الرقمية والنطاقات فقط (`RangeCondition`); تدقيق الشروط الفئوية مثل الصناعة والدولة مؤجل لمهمة منفصلة.
  - **D-1**: تصفية النطاقات داخل محرك التنفيذ نفسه (`StageFilter` kind = `range`).
  - **D-3 / D-4**: التوجيه التلقائي لطلبات متعددة الخطوات أو تدقيق كروت غير الشركات.
- **التراجع (`Rollback`)**: عكس هذا الـ PR بأمان تام؛ لا توجد أي هجرات قاعدة بيانات (`migrations`) أو تعديل على جداول الأسعار أو المحفظة.

---

## ٥. إصلاح الدفعة 1/1 (`ORDER D-0352`, بعد `54ccfa13`)

1. **إصلاحات `B1` و`B2`**:
   - **`B1` (`agent/src/cardAudit.ts`)**: استبدال `/[\s،,]+/` بالصيغة `/[\s\u060C,]+/` داخل `numbersOfQuote` لتمرير فحص `design-guards` (`arabic_regex`).
   - **`B2` (`agent/src/runMission.ts`)**: حذف `model_assumptions_ar` عند `audited.outcome === "skipped"` بعد استدعاء `withCardAudit` في كلا المسارين حتى تبقى حزم الأعلام المعطّلة مطابقة للقاعدة بايتًا لبايت.

2. **تثبيت وقتل طفرات المراجع الخمس (`5/5 KILLED`, اختبارات فقط)**:
   - **`S5c`** → `B15` (`tests/dt-20261129-route-card-truth.test.ts`): تمرير `catalog` داخل `applyAudit` إلى `backingOf` عبر `wiza.companies.search` ومفتاح الترقيم `page_token`.
   - **`S6a`** → `B16` (`tests/dt-20261129-route-card-truth.test.ts`): عدم حذف أي افتراض مكتوب بالكود داخل `assumptions_ar` مهما شملته `claim_lines`.
   - **`S4c`** → `B16` (`tests/dt-20261129-route-card-truth.test.ts`): وسم أول `modelAssumptionsN` فقط في `assemblePlan` وبقاء السطور المضافة بالكود عند التعطل.
   - **`L1`** → `B12b` (`tests/dt-20261129-route-card-truth.test.ts`): تثبيت النص المعتمد حرفيًا (`"شروط الأرقام في طلبك: مش متأكدين منها ولا نقدر نضمنها."`).
   - **`H2`** → `H2` (`tests/dt-20261129-route-card-truth-e2e.test.ts`): إضافة تكلفة التدقيق (`audited.costUsd`) إلى `planning_llm_usd` في مسار المخطط الذكي (`runPlanning`).

3. **متطلب البث الحي لبوابة الدمج (`§8` — بدون تشغيل مدفوع محليًا)**:
   - حالتا **`RJ1`** (طلب الوظائف: «عايز ١٠ وظائف مطورين في القاهرة») و**`RS1`** (طلب منشورات السوشيال: «عايز آخر ١٠ منشورات عن الطاقة الشمسية») في `scripts/capabilities/replay-route-card.ts` **إلزاميتان (`REQUIRED`)** ضمن مجموعة التحقق بالنموذج الحي لبوابة الدمج، ولا تدخلان قائمة الإسقاط (`drop list`).
   - معيار النجاح لكلتيهما: البقاء على المسار الحالي (`choice=current` أو `offers=0`) مع حظر الانتقال لمنصة الشركات (`forbidPlatforms: ["companies"]`).
   - ملاحظة فحص `S-2`: حسب مراجعة المراجع، طلبات الوظائف/السوشيال قد تعرض عليها مسارات أخرى في بعض صياغات الشروط وتعتمد على قرار النموذج بالبقاء على `current`؛ لذا يثبت `RJ1`/`RS1` السلوك الفعلي للنموذج عند تشغيل بوابة الدمج.

4. **بوابة الدفع `D-0274` على التعديل النهائي**:
   - `npx tsc --noEmit -p .`: **0 errors**
   - `npm run agent:typecheck`: **0 errors**
   - `npx vitest related --run agent/src/cardAudit.ts agent/src/runMission.ts tests/dt-20261129-route-card-truth.test.ts tests/dt-20261129-route-card-truth-e2e.test.ts`: **169 ملفًا (`169 passed`), 2755 اختبارًا (`2755 passed`), 0 فشل**.
   - الحزم الثماني الصريحة (`design-guards`, `stage3-planning-wiring`, `stage3-flags-off`, `flags-off-byte-identical`, والحزم الأربع للمهمة): **8 ملفات (`8 passed`), 76 اختبارًا (`76 passed`), 0 فشل**.

---

## ٦. دفعة الاستثناء 1/1 (`ORDER 738-EX1`, `D-0356` + `D-0358`)

1. **`FX1` قاعدة التعادل في `routeOffersFor` (`agent/src/llmPlanner/routeCheck.ts`)**:
   - تعديل الشرط من `r.covered > currentCovered` إلى `r.covered >= currentCovered` (مع الإبقاء على `r.covered >= 1` وبوابة `isKind` وترتيب `covered` ثم `kindShare` ثم `inputCount`). عند مطابقة الخريطة `type`/`location`/`country` وتساويها مع `companies.search` (`2 == 2`) يُعرض مسار الشركات، مع تثبيت عكس الحالات (`A4e`: مطاعم بلا نوع شركات ← `0` عروض، وظائف ومنشورات بلا عروض شركات عامة).

2. **`FX2` حارس الحدود الرقمية والنص المعتمد من المصمم (`agent/src/cardAudit.ts`)**:
   - تعريف `writesAllLimits` باستخدام نفس قارئ الأرقام في `numbersOfQuote` (الأرقام والأرقام الهندية وكلمات الأرقام العربية) للتحقق من كتابة **جميع** الحدود غير الصفرية للشرط غير المدعوم (`min` و/أو `max`).
   - داخل `applyAudit`: إذا كتب العنوان (`summary_ar`) أو أي سطر موسوم في `model_assumptions_ar` أو عنوان مرحلة تسليم (`stages[i].deliver && title_ar`) كل الحدود غير الصفرية لشرط غير مدعوم:
     - تُضاف الفهارس الموسومة تلقائيًا لمجموعة الحذف حتى مع فراغ `claim_lines`.
     - يُستبدل عنوان مرحلة التسليم (`title_ar` المكشوف للعميل في `src/lib/agentMission/customerView.ts:200` و`src/components/mission/AgentMissionCard.tsx:571`) بالنص المعتمد من المصمم (`FALLBACK_STAGE_TITLE_AR`: «شركات وبياناتها المتاحة»).
     - عند حذف العنوان الرئيسي وبقاء كل الحدود في `neutralSummaryAr(plan)`، يُستبدل بالنص المعتمد (`FALLBACK_HEADLINE_AR`: «قائمة بالشركات المطلوبة وبياناتها المتاحة.»).
     - لا تُمس سطور الكود (غير الموجودة في `model_assumptions_ar`)، ولا سطور العدد، ولا الشروط المدعومة.

3. **`FX3` حصر `said` في رسائل العميل وعدم إسقاط الاقتباس غير المطابق (`agent/src/cardAudit.ts`)**:
   - فحص مسار المحادثة أثبت أن `mission.request_text` يحمل إعادة صياغة نموذج المحادثة/الملخص (`src/lib/agentMission/chatTurn.ts:455,461,808,1073,1184` عبر `createCustomerMission` في `src/lib/agentMission/customerActions.ts:74`) بينما تُحفظ كلمات العميل الفعلية في `messages.plan.customerWords` (`chatTurn.ts:476,485,1101,1110`).
   - تعديل `saidOfMission` ليعيد `stored?.current` و`mission.answer_text` فقط ولا يقرأ `mission.request_text` أبدًا (فارغ `[]` عند غياب الرسائل المحفوظة).
   - داخل `checkAudit` و`applyAudit`: عدم تجاهل الشرط الرقمي ذي الحدود الصالحة عند عدم مطابقة اقتباسه في `said` (أو فراغ `said`)، بل إلحاقه كشرط غير مطابق (`matched: false`) يُدقَّق في `backingOf` وإذا كان غير مدعوم تُحذف ادعاءاته ويُضاف `OUTAGE_LINE_AR` مرة واحدة دون تسريب صياغة النموذج.

4. **تحقق `EX1` بعد آخر تعديل (`D-0274`, تحت `flock /srv/diger-team/shared/heavy.lock`)**:
   - `npx tsc --noEmit -p .`: **0 errors**
   - `npm run agent:typecheck`: **0 errors**
   - `npx vitest related --run agent/src/llmPlanner/routeCheck.ts agent/src/cardAudit.ts tests/dt-20261129-route-card-truth.test.ts tests/dt-20261129-route-card-truth-e2e.test.ts tests/dt-20261129-route-card-s1.test.ts`: **Test Files `195 passed | 1 skipped (196)` | Tests `3127 passed | 1 skipped (3128)` | `0 failed`** (الملف المتخطى بدون مفتاح حي: `tests/b2b-understanding-real-model.test.ts`)
   - الحزم الثماني الصريحة: **Test Files `8 passed (8)` | Tests `79 passed (79)` | `0 failed`**
   - طفرات `EX1` الست في نسخة معزولة: **`6 / 6 KILLED`** (`M-FX1`, `M-FX2a`, `M-FX2b`, `M-FX2c`, `M-FX3a`, `M-FX3b`).

---

## ٧. دفعة P0 1/1: إعادة ختم `capability_selection` بعد تدقيق الكارت (`ORDER 738-P0`, `D-0359`)

1. **الخلل المكتشف**: استبدال `stages[].title_ar` في `applyAudit` (عند `FX2`) كان يقع بعد ختم `capability_selection.params_digest` في `runPlanning` (`agent/src/runMission.ts:1345`) دون إعادة الختم، مما يسبب رفض `verifyApprovedScope` عند التنفيذ (`runMission.ts:1479`) بالخطأ `approved_parameters_changed` عند تفعيل `capability_discovery_v1`.
2. **الإصلاح (`agent/src/runMission.ts`)**: استيراد `resealCapabilitySelection` من `capabilities` وإعادة الختم فورًا بعد `plan = audited.plan;` وسطر إزالة وسم `skipped` وقبل حفظ أو عرض الخطة (`if (plan.capability_selection) plan = resealCapabilitySelection(plan);`).
3. **التثبيت والطفر والـ D-0274**:
   - **Pin (`E8` في `tests/dt-20261129-route-card-truth-e2e.test.ts`)**: خطة بسجل `capability_selection` وعنوان مرحلة تسليم يكتب جميع حدود الشرط غير المدعوم ← `runPlanning` يطبق `applyAudit` (`FALLBACK_STAGE_TITLE_AR`: «شركات وبياناتها المتاحة») ويعيد الختم، ويمر `verifyApprovedScope` بنجاح (`{ ok: true, checked: true }`)، مع الحالات العكسية: (a) بلا سجل، (b) عنوان نظيف مع التفعيل، (c) الأعلام المعطّلة متطابقة بايتًا لبايت.
   - **قتل الطفرة**: حذف سطر `resealCapabilitySelection(plan)` في نسخة معزولة أفشل `E8` بالخطأ المتوقع `approved_parameters_changed` (**`1 / 1 KILLED`**).
   - **بوابة الدفع (`flock /srv/diger-team/shared/heavy.lock`)**:
     - `npx tsc --noEmit -p .`: **0 errors**
     - `npm run agent:typecheck`: **0 errors**
     - `npx vitest related --run agent/src/runMission.ts tests/dt-20261129-route-card-truth-e2e.test.ts`: **Test Files `168 passed (168)` | Tests `2720 passed (2720)` | `0 failed`**
     - الحزم الثماني الصريحة (`EX1`): **Test Files `8 passed (8)` | Tests `80 passed (80)` | `0 failed`**.
