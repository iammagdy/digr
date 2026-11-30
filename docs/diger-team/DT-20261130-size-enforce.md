# DT-20261130-size-enforce — فرض حجم الشركة في المسار القديم + ربط الـindustry في الـfunded fallback

- **القرار:** D-0371 (CTO بتفويض Megz)، أحكام R1–R7 و A1–A6 و B1–B5 و G1–G3 و N1–N4.
- **الخطة:** PLAN-v2.frozen.md sha256 `ba56771145cc2027bb828ded3e0e07ffacb3baf76dc69a227f9f22e1831454d6` + CTO-RULINGS-G1R2.md (مفيش PLAN v3؛ الفروق مكتوبة هنا).
- **الفرع:** `team/DT-20261130-size-enforce` من `origin/main` 4c4f7eae.

## المشكلة
1. العميل يطلب «من ٥١ لـ٢٠٠ موظف» والمسار القديم يبعت الحجم أحيانًا بس، وغالبًا بشكل (shape) غلط الـprovider بيتجاهله. الكارت كان بيعتبر أي params فيها 51 و200 «اتبعت».
2. MP1 run 2: الـD-0344 fallback كان بيرفض quote الـconditions call لو مش جوه الـindustry anchor.

## اللي اتعمل
### 1) علامة الحجم في الداتا (`size_input`)
- في `data/treg/endpoint_metadata_overlay.json`. الكود بيقرا العلامة دي بس (مفيش regex على أسماء inputs، مفيش أسماء providers).
- **متعلَّم (marked):**

| Endpoint | form | المسار | المصدر |
|---|---|---|---|
| aiark.companies.search | range_objects | `account.employeeSize.range [{start,end}]` + `type = "RANGE"` | docs.ai-ark.com |
| icypeas.companies.search | min_max (number) | `query.headcount[">="]` / `query.headcount["<="]` | api-doc.icypeas.com |
| predictleads.companies.discover | buckets (array) | `sizes` | predictleads.com/discovery |
| quickenrich.companies.search | buckets (array) | `number_of_employees.include` (labels حرفيًا: "< 5", "5 - 19", "20 - 99" …) | app.quickenrich.io lookup |
| enrichlayer.companies.search | min_max (string) | `employee_count_min` / `employee_count_max` | catalog |
| harvestapi.linkedin.company.search | buckets (csv) | `companySize` | catalog note |

- **مش متعلَّم (allowed + الجملة الأمينة):**
  - **tomba.companies.search.reveal** (G2): الـdocs بتاعته بتقول إن `query` mode بيلغي الـ`filters` كلها، فـ`filters.size` لوحده مش إثبات. لاحقًا: metadata field لتعارض الـmodes.
  - **leadmagic.x.companies-search-v3** (G2): الـcatalog نفسه موثّق `company_domain` كـ«single-company lookup»، يعني mode بيتخطى الفلاتر.
  - **moltsets.companies.search** (G2): فيه `query` string جنب الفلاتر وأسبقيته مش موثقة.
  - companyenrich, contactout, dropleads, lusha, oceanio, wiza, pdl, diffbot, hunter: free text / DSL / مش موثق.
  - **51–200 مش ممكن بالظبط:** tomba (bucket بتاعه 51-250) و quickenrich (20-99, 100-249). أي range يطابق buckets الـprovider (مثلًا quickenrich 20–249) بيتفرض.
- **buckets (A4):** ranges مقفولة صحيحة؛ "K" = ×1000؛ "<N", ">N", "N+", "N"؛ الاتحاد لازم يساوي الـrange بالظبط من غير فجوة؛ bucket مفتوح ("10001+") عمره ما يكمّل range محدود؛ label مش range ("Not Available") عمره ما يتختار. علامة مش سليمة بتتشال وقت التحميل (`size_input_invalid`).

### 2) مصدر الأرقام (A2)
- الأرقام بتتقري **بس** من الـquote المتحدد مكانه في كلام العميل لشرط `company_size` الواحد اللي الـconditions call قاله، وفيه رقمين مختلفين بالظبط.
- الـplaceholder بتاع D-0327 (من غير quote) عمره ما يشغّل حاجة. شرط ناحية واحدة، أو quote فيه ٣ أرقام (زي «١٠ شركات من ٥١ لـ٢٠٠»)، أو quoteين مختلفين → مفيش فرض.
- التخزين: الـhand-over بيحفظ `said` للشرط ده (P12، Senior Developer).

### 3) الرفض مرة واحدة (A3)
- رفض حجم واحد بس في الـrun كله (`state.sizeRejected`)، ورسالته بتسمّي كل recipe ناقصة (primary و `engine.sources[i]` و `engine.alternatives[i]`).
- الخطة الصالحة بتتحفظ كـ`sizeFallbackPlan`. لو الـrun خلص من غير خطة ولا سؤال (سكوت، finish، memory، restart) الـfallback بيتاخد **فورًا**، من غير nudge، و**قبل** فحوصات الـrequeue والـrecovery (N3): run اتقتل بعد الرفض الواحد بياخد الـfallback.
- الكتابة زي الـaccept العادي: `{ plan }` وبعدين `plan_ready` بسعر الخطة نفسها؛ مفيش hold ولا خصم قبل الموافقة.

### 4) صدق الكارت (A1 + G1)
- **strict mode (F4):** بيشتغل كل ما يكون فيه شرط `company_size` محفوظ في الشروط (quote متحدد **أو** الـplaceholder بتاع D-0327 من غير quote — متثبت في A1-4)، مش بس لما العميل يطلب حجم بالأرقام. أي شرط رقمي بيتحسب «اتبعت» **بس** لو الـwire المتعلَّم بالظبط موجود في كل recipe ممكن يجيب صفوف (primary + sources + alternatives). أرقام في الـparams أو في الـmap code أو sample جوه الـrange مابتثبتش حاجة.
- **fail-closed (G1):** لو الحجم مش مثبت → الـheadline المحايد (`FALLBACK_HEADLINE_AR`)، عنوان مرحلة الشركات المحايد (`FALLBACK_STAGE_TITLE_AR`)، شيل كل سطر assumption كتبه الموديل، والجملة الأمينة «شرط «…»: مش متأكدين منه ولا نقدر نضمنه.» — من غير ما نعتمد على أرقام سطور الـaudit أو مطابقة الأرقام، في الـaudit الفاضي والـskipped والـoutage.
- الحجم المثبت بيسيب الكارت زي النهارده.
- نتيجة مقصودة: شرط رقمي تاني (سنة تأسيس) في طلب فيه حجم بياخد الجملة الأمينة كمان (أصدق، مش ادعاء).
- مفيش نص جديد للعميل.

### 5) أداة الحملة (C7/C8)
- الـsynthetic provider: مصدر متعلَّم بيحترم الـwire بالظبط بس؛ مسار غلط → صفوف عريضة، والـheuristic القديم مابيتقراش. (عقد اتغير: Y1 في route-card-truth بقى على مصدر مش متعلَّم، و aiark بالـshape الغلط بيدي صفوف عريضة.)
- `run.eval.ts` بيبعت كلام العميل (`readMissionWords`).

### 6) ربط الـindustry (R7، P12–P13، Senior Developer)
- **تغيير عقد D-0344 pin (5):** قبل: conditions said «عايز» (متحدد، برّه الـanchors) → `{untied:"industries"}`. بعد: نفس المدخل → `sent.industries = ["Software Development"]` و `sentLabels.industries = "عايز"`.

## المخاطر الباقية
- الموديل ممكن يسمّي quote سنة تأسيس `company_size`. الحماية: أسماء الـcatalog في الـprompt، والقوتس الناقصة مابتفرضش، والكارت بيقول الحقيقة. مفيش word list (ممنوع).
- quote فيه العدد كمان («١٠ شركات من ٥١ لـ٢٠٠») → مفيش فرض → جملة أمينة. الحملة بتقيس النسبة (N4).
- R7: الكارت مابيقولش الـindustry اللي اتبعت بالاسم (نقطة 4 صحيحة جزئيًا) → PR الجاي.
- لاحقًا: مقارنة column الشرط في الـaudit بعمود الحجم قبل ما نحسب الإثبات.

## فروق التنفيذ عن الخطة (مكتوبة هنا بدل PLAN v3)
- الدوال البحتة في `src/lib/agentMission/sizeWire.ts` (والـplan.ts بيعمل re-export) عشان الـcatalog loader يتحقق من العلامات من غير ما يستورد plan.ts.
- predictleads: `encoding: "array"` (نوع الـcatalog `array[string]`) بدل csv.
- الشرط الصناعي في `applyAudit` اتشال: G1 fail-closed بيضيف الجملة الأمينة بنفسه.
- S1 على aiark (leadmagic مش متعلَّم بعد G2). S13 مغطّى بـpins بتوع D-0327 الموجودة (الـrecovery card عمرها ما بتعلّم الحجم «اتطبق»). S9 مغطّى بـD-0327 + فحص إن مفيش funded endpoint متعلَّم. S14: رسالة فيها كل recipe في S0، وتغيير اسم المرحلة في S5.
- عالم الاختبار `oldPath`: `pinConditions` بيثبّت ملف الشروط المزروع (بيمثّل حفظ P12؛ حفظه الحقيقي متثبت في T6).

## FIX-1 (Gate 2 r1، Head of Code Review، 2 P0)
- **F1 — الـsample بيكذّب الـwire:** الحجم بيتحسب مثبت = الـwire المتعلَّم بالظبط على كل recipe **و** مفيش تناقض في الصفحة المقاسة (`raw/<map_file_id>.json` بتاعة الـprimary وكل alternative). نفس الإثبات في الـaudit الفاضي والـskipped والـoutage، ومابيعتمدش على اللي الموديل كتبه.
  - مكان خانة عدد الموظفين بييجي **بس** من علامة الـcatalog: `size_input.headcount = { list_path, path }` (من `list_path` و `item_fields` في الـcatalog). مفيش أسماء أعمدة ولا providers ولا word lists في الكود.
  - متعلَّم بخانة: aiark (`content` / `employee_count`)، icypeas (`leads` / `numberOfEmployees`)، quickenrich (`data` / `employee_count`).
  - **علامة من غير خانة → مفيش فحص sample** (الـwire لوحده بيقرر): enrichlayer و predictleads و harvestapi (الـcatalog مابيوثّقش خانة عدد الموظفين بتاعتهم).
  - التناقض: رقم برّه الـrange، أو bucket مالوش تداخل أو تداخله جزئي، أو bucket مفتوح (">10000"). خانة فاضية أو صفر أو نص → مفيش تناقض.
  - fixture الاختبار بتاع aiark بقى بشكل الـcatalog الحقيقي (`content[].employee_count`).
- **P0-FIX (Gate 2 r2):** الفحص بقى بيقرا كمان **كل call الـstage بتستشهد بيه في `measured_by`** (مش بس صفحة الـmap)، بشرط إن سجل الـcall يقول: نجح، من endpoint من recipes الـstage (الـprimary أو alternative)، وبعت الـwire المظبوط لنفس الـrange. صفحة استكشاف قديمة من غير الـwire (900 موظف مثلًا) مابتتحسبش تناقض. نفس الحكم في الـaudit الفاضي والـskipped والـoutage. طفرة: قصر الفحص على صفحة الـmap → اختبار «second measured page» و P0-FIX (4) حمر.
- **F2 — رقم جوه رقم أطول:** `spansOf` في `planner.ts` (الحفظ والـties) و `sizeAskOf` (القراءة) بيرفضوا أي match بيقطع سلسلة أرقام من أي ناحية (ASCII و ٠-٩ و ۰-۹ بعد الـfold). «٥١» جوه «١٥١» → مش متحدد → hand-over `number_unexplained`، صفر sends، و `sizeAskOf` = null. نفس الحكم على quote بيقص الحد الأعلى («٢٠٠» من «٢٠٠٠»). الـstop flag والـtie والسعر والـledger زي ما هم.
- **F3 — رينج عكس الطلب:** «أقل من ٥٠ أو أكتر من ٢٠٠ موظف» كـquote واحد كان بيدي 50–200. دلوقتي الـrange بيتفرض بس لو قيم الـconditions call لنفس الشرط (`said_values`، بالـspelling المراجَع، بتتحفظ مع الـquote في الـhand-over) بتعمل range واحد متصل مقفول أطرافه = رقمين الـquote (نفس grammar الـbuckets، و«A to B» بتاع الـvocabulary = «A-B»). قيم منفصلة أو مفتوحة أو مش مطابقة أو مش موجودة → null → جملة أمينة. مفيش word lists ولا regex لكلمات الاتجاه.
- ثلاث طفرات: شيل فحص التناقض → F1-1 و G2 money counter (wire contradicts sample) حمر؛ شيل فحص الحدود → F2-1 و F2-2 و G2 quote boundary و G2 money counter (partial digit) حمر؛ شيل فحص الاتفاق (F3) → F3-2 و F3-3 و F3-4 والـfunded F3 حمر.

## الاختبارات والطفرات
- `tests/size-enforce.test.ts` (S0, C7, C8)، `tests/dt-20261129-route-card-truth.test.ts -t "D-0371"` (A1, G1)، `tests/treg-company-old-path.test.ts -t "D-0371"` (S1–S15).
- 17 طفرة متعمدة، كلها حمرا (النتايج في فولدر شغل Lead Architect، برّه الريبو).

## أرقام الحملة
- هتتكتب بعد الحملة: Size ×5، MP1 ×5 funded، places/jobs/posts ×1، المصروف، وفي كل run هل `sizeAskOf` رجّع range (N4).
