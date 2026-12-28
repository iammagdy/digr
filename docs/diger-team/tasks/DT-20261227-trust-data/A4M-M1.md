# DT-20261227-trust-data / A4M-M1

المهمة: O-TRUST-A4M-M1-GO (الشريحة M1 من PLAN-A4M، sha 83758c0a، مجمّدة مع errata E1-E6 في A4M-FROZEN، قرار D-0878). الفرع `team/DT-20261227-trust-data-a4m-m1` من `407c9223`. رقم الـ draft PR في تقرير الـ CTO.

## المشكلة (C7)
خطة compiled بجذر واحد (مثلاً 500 تغريدة، الحجز 275) والمحفظة أقل من الحجز كانت بتشوف `top_up` بس، لأن `reducibleCountBasket` بترجّع null لأي خطة compiled. عملاء paying ما كانش بيتعرض عليهم أكبر عدد يكفي رصيدهم.

## التغيير
- `overLimit.ts` `affordableVersionOf`: لو `reducibleCountBasket` null **و** الخطة `compiled` **و** مفيش `price_pin` **و** `sampleBasketOf` موجود، نفس بحث العدد (binary search + linear fallback) بيشتغل على الـ basket ده. كل عدد مرشّح: `applyPlanEdits` ثم شرط `planned_rows === count` و `sameStageScope` و `contact_steps` متساوية ثم `repriceAffordable`. مفيش دالة سعر جديدة.
- `customerActions.ts:683` (سطر الـ basket بس): `(price_pin sample أو compiled) ? sampleBasketOf : reducibleCountBasket`. باقي `smallerVersionForCustomer` زي ما هو (`sealCardParity` و `isDeepStrictEqual(saved.price, next.price)`).
- حساب الـ trial في enforce زي ما هو: بياخد عرض الـ sample (`offer.sample` موجود).
- سياسة النقاط ما اتغيرتش: الـ `settings` متساوية قبل وبعد، والحجز المعروض = `reservePointsFor(count, unit)`.

## الأرقام (fixture حقيقي)
500 تغريدة، unit 0.478157، max 240، hold 275.

| المحفظة | العدد المعروض | unit | الحجز | max |
|---|---|---|---|---|
| 120 | 98 | 1.064749 | 120 | |
| 150 | 175 | 0.743728 | 150 | |
| 226 | 373 | 0.526846 | 226 | 197 |

العدد الأصغر unit أعلى لأن تقدير النموذج الثابت بيتوزع على صفوف أقل. ده نفس كود السعر، مش حاجة جديدة.

## E1 (قرار D-0878): إعادة تثبيت (re-pin) بدون تخفيف
`tests/dt-20261213-trial-sample-compiled.test.ts`: كل سطر اتغيّر عليه تعليق `// A4M M1 CHANGED: ...`.
- `affordableVersionOf` من `null` إلى `{ kind: "count", count: 373 }` مع reserve 226 و max 197.
- `offer` لكل standing (paying، shadow، account_error، limits_error، throws) من undefined إلى count 373 / reserve 226 / max 197، و `.sample` undefined.
- shadow `[skip_logged_once]`: العرض count 373 و `.sample` undefined، وتأكيد الـ log زي ما هو.
- `tests/fixtures/trial-compiled-x-500.golden.json` اتسجّل تاني بـ `RECORD_GOLDEN=1`. الفرق = **31 مسار بالظبط** زي `a4m-m1-golden-diff.txt` عند HoCR (قورنت المسارات والقيم). `compiledNull` متطابق بايت ببايت، وكل `money` = `[]`.
- ملاحظة: عنوان الاختبار `[paying_unchanged]` فضل كما هو لأن الاسم هو مفتاح التتبّع، رغم إن الجملة «affordableVersionOf is null as on main» في العنوان قديمة.

## E2
- M1-3 بتأكد `stages[0].planned_rows === 373`، وفي تعليق إن `compiled.promises[root].n` فاضل 500 ومحدش بيقراه وقت التشغيل (`applyPlanEdits` في `planEdit.ts:186` ما بيحدّثوش).
- M1-4 بتسوّي (settle) عند الصفوف المخططة 373 وتأكد charged ≤ max، ومفيش تأكيد لصفوف فوق المخطط.
- ملاحظة على اسم الحزمة: HoCR كتب `dt-20261219-r6-oldpath-unavailable`، والملف الحقيقي `tests/r6-oldpath-unavailable.test.ts` (اتشغّل، 13 اختبار).

## الاختبارات (`tests/dt-20261228-a4m-c7.test.ts`، 22 اختبار)
M1-1 إلى M1-6 (ثلاث محافظ) + العدّادات: محفظة ≥ 275 = ready، تحت نقطة كاملة = top_up، حساب trial enforce = عرض الـ sample، خطة بـ price_pin sample ما ليهاش عرض عادي، 8 أشكال compiled تانية (counter، open، أكتر من promise، open replies، replies_off، child، per-post facebook، estimated) بدون عرض، عرض قديم (372 أو reserve تاني) = 409، محفظة اتغيّرت بين العرض والضغط = 409، وسياسة النقاط (settings + `reserve === reservePointsFor(n, unit)` + العدد التالي ما يكفيش).

## نتائج البوابة
- Fail-first على الأب (407c9223، بدون تعديل مصدر): 11 أحمر = 9 جديدة (M1-1، M1-2، M1-3، M1-4، M1-5، M1-6 ×3، محفظة اتغيّرت) + 2 من E1 (`[paying_unchanged]` و shadow `[skip_logged_once]`). الباقي (36) أخضر.
- بعد التعديل: 47/47 في الملفين، و183/183 في 7 ملفات مسماة، + `r6-oldpath-unavailable` 13/13. صفر فشل.
- `tsc` للجذر والـ agent typecheck: exit 0.
- `vitest related` كان هيغطي أكتر من 200 ملف اختبار (587)، فاتخطّى حسب D-0193(2): tsc + الحزم المسماة + next build.

## ما ما اتغيّرش
ما فيش ملف NEVER-TOUCH، ولا Arabic جديد في المصدر، ولا migration، ولا تغيير في `price.ts` أو `missionPricing.ts`.
أثر جانبي مقصود: `fitsCap` في `affordabilityOf` بيستعمل `affordableVersionOf(plan, capPoints)`، فخطة compiled بجذر واحد فوق سقف الحجز بيبقى ليها `top_up` لو عدد أصغر يدخل تحت السقف، زي باقي الخطط (متثبّت بـ SE-1..SE-4).
- سلوك معروف: «trial enforce + card above the cap in force → plain count offer, no sample (same as non-compiled plans; HoCR G2-960 P2-1, D-0890)».
