# O-RETIRED-HOLD-2 — حجب ٢٨ معرّف خدمة خرجت من كتالوج المزوّد

**المهمة:** O-RETIRED-HOLD-2 · **الأمر:** D-0828 (GO) و D-0830 · **الخطة:** `architect2/plans/retired-hold-2.md`
(sha256 `957d3a848187e29058e8ec7031d1f7e132589f41264c307bd79aaecc53e37038`)
**الأساس:** `origin/main` = `cd536d000eb6b24d0a12b8fdc209d748e0c28d3d`
**بوابة مراجعة الكود (Gate 1):** تقرير رئيس مراجعة الكود (Head of Code Review) في
`architect2/plans/G1-r1.md` (sha256 `68fd8d820e4e03881eae215f359a540a63642dbbc5664927a34dd005fa28ae1c`)،
النتيجة **GREEN** بثلاثة أرقام: **P0: 0 · P1: 1 · P2: 3**.
**الحالة:** مسودة PR واحدة (draft) — رقم الـ PR: **#955** (https://github.com/iammagdy/digr/pull/955)،
ورأس الفرع الحالي `de979b0f1d12f49de4ee2114616a503e2089e840`.

> مفيش ولا سطر في الكود اتغيّر. التغيير كله في **جداول البيانات** (availability data): الحجب قرار سياسة
> (policy)، مش فلتر وقت الطلب. صفر تغيير في الأسعار ولا في التعرفة ولا في الأرصدة ولا في النقاط.

## ليه البوابة راحت لرئيس مراجعة الكود مش لمهندس الكود (P2-3)

الخطة نفسها كانت مكتوب فيها «Code Reviewer Gate 1» و«غير مالي»، بس المراجعة راحت لرئيس مراجعة الكود
لسببين اتأكدوا في نفس البوابة:

1. **ملفات اختبار الفلوس (money suites) هتتعاد دبابيسها** (P05 و P11–P16)، ودي فلوس مش توافر.
2. **تقدير معروض (display estimate) بيتحرّك** في صف واحد (`linkedin/099f5dc`)، وده رقم عميل.

## المعطيات (اللقطة الأساسية TREG)

اللقطة الخام بره Git. ملفاتها في `scout/snapshots/`:

| الملف | SHA-256 | عدد المعرّفات |
|---|---|---|
| `treg-20261224-0700.json` | `6f7229a1acaa48b9911cac19e43bcd05b04cc28ff3d49093a7cc598f701cf102` | 4,602 |
| `treg-20261224-1300.json` | `42184f44af19c764d9b0fef2a160a948d9c2c1014fcd1fc146c60f7bb5f8f450` | 4,597 |

## الأساس: ١٧ + ١١ (A و B)

| المجموعة | العدد | الدليل | سبب الحجب في `data/treg/endpoint_holds.json` |
|---|---:|---|---|
| **A** | 17 | موجودة في لقطة 07:00 واختفت من لقطة 13:00 | `Retired upstream in TREG 2026-12-24 13:00 UTC snapshot (D-0828)` |
| **B** | 11 | غايبين من لقطة 21 ديسمبر ولقطة 24 ديسمبر 13:00 | `Absent from TREG 2026-12-21 and 2026-12-24 13:00 UTC snapshots (D-0828)` |

المعرّفات الـ 28 بالتطابق الحرفي (exact match) من جداول الخطة. مفيش ولا معرّف اتقفل لا بالاسم الجزئي
ولا على مستوى المزوّد كله ولا على مستوى المنصة. **مفيش بديل (replacement) اتختار** — معرّف بديل ممكن
يكون عقده (input contract) مختلف.

## اللي ما اتغيّرش

- **H (7 معرّفات):** (openrouter…) اتقفلوا قبل كده في `DT-20261221-retired-hold` (D-0718) واتفضلوا زي ما هما
  بالظبط: نفس السبب، نفس التاريخ `2026-12-21`، نفس المهمة `DT-20261221-retired-hold`.
- **W (10 معرّفات):** أصلًا مش للبيع (withdrawn) من كتالوج TREG، ما اتمسوش خالص.
- **الأسعار والتعرفة والنقاط والمحفظة:** صفر تغيير. `price_sync.json` و`declared_price_corrections.json`
  و`wallet_estimate_costs.json` و`treg_catalog_sellable.json` كلها بتفرق صفر مقابل الـ base.

## الأرقام بعد التغيير

| البند | قبل | بعد |
|---|---:|---:|
| خدمات حية (live services) | 1,016 | **1,013** |
| `public` | 2,953 | **2,925** |
| `b2b_contact` | 231 | 231 |
| `sensitive` | 50 | 50 |
| `blocked` | 319 | **347** |
| `B6_held_contract` | 7 | **35** |
| `B1_write_action` | 276 | 276 |
| `usable_now` في السجل (registry) | 438 | **436** |

## الكروت اللي راحت من صفحة الخدمات (3)

| الكارت | السبب |
|---|---|
| `web/3bd4aa1` | المعرّف `exa.web.similar` (B) كان مساره الوحيد |
| `pinterest/c8cc444` | المعرّف `dataforseo.x.business-data-social-media-pinterest-live` (A) كان مساره الوحيد |
| `tripadvisor/3dc8969` | المعرّف `brightdata.x.tripadvisor-hotels` (B) كان مساره الوحيد |

**مفيش كارت جديد اتضاف.** الفرق 1,016 → 1,013 هو التلاتة بس.

## التقديرات المعروضة اللي اتغيرت (Q1 من بوابة Gate 1)

بعد الحجب، المسار الغالي الميت بيخرج من الصف، فالصف بيعرض أرقام مساره الأرخص. الأرقام دي **عرض فقط**
(display only): النص بيختم بجملة «السعر النهائي يظهر في خطتك قبل ما توافق»، واللي بيتحاسب فعليًا هو سعر
الكارت في الخطة. والمخطّط (planner) والبوابة (gateway) بيرفضوا المسار المحجوب (B6 ← `policy_blocked`)،
فمفيش حد يقدر يتسعر تحت التكلفة الحقيقية.

| الكارت | قبل | بعد | ملاحظة |
|---|---:|---:|---|
| `linkedin/099f5dc` | 283 نقطة / 21.1 | **98 نقطة / 2.6** | المسار المحجوب (`justoneapi.x.linkedin-search-user-v1`) كان 2.9× المسار الافتراضي، والباقي اتنين قريبين (98 و 101) |
| `linkedin/a9a4fc8` | 283 / 21.1 | **`over_cap`** | سعة الاختبار 600: المسار الوحيد المتبقي (823) فوق السقف. بسقف الإنتاج 25,000 الصف بيفضل 823 / 75.1 زي ما هو |
| `web/bd12d27` | 429 / 35.7 | **358 / 28.6** | المسار المحجوب (`valyu.web.answer`) كان الأعلى، وأعلى مسار متبقي هو ده |

كل صف تاني حي بيفضل بنفس `pagePrice` بتاعه. الأرقام دي متثبتة بسطر صريح في `tests/endpoint-holds.test.ts`
(P2-1 من بوابة Gate 1)، مش بس في الـ digest (البصمة).

## الكارت اللي فضل: Douyin Xingtu

التلات معرّفات المحجوبة من مجموعة Xingtu منصّتها `douyin`، مش `douyin-xingtu`. منصة `douyin-xingtu`
نفسها فاضلها **29 خدمة** ومنصة `douyin` فاضلها **52 خدمة**، والاتنين متثبتين في
`tests/endpoint-holds.test.ts`. مفيش أي تعديل على الكود ولا على الصفحة.

## التحقق الفعلي على الفرع (الأوامر والنتيجة)

كل أوامر الاختبار و`tsc` اتشغّلت تحت `flock /srv/diger-team/shared/heavy.lock` مع `--maxWorkers=2`.

| الأمر | النتيجة |
|---|---|
| `node scripts/treg/build-data-policy.mjs --check` | `data policy files are up to date` |
| `node_modules/.bin/tsx scripts/capabilities/build-registry.ts --check` | `data/capabilities/registry.json is up to date` |
| `sha256sum data/treg/data_policy.json` | `3daa34ba2824810281481a5ba3df17c8eb8db43b0c6674a21513bb24e2991287` |
| `sha256sum data/capabilities/registry.json` | `04cb09b553ba50f99e5a9829c130ead0999d06bb1995dd93d85919b1a53c59b6` |
| `tsx scripts/treg/check-retired.ts --snapshot-dir scout/snapshots` | `missing == []` و `heldMissing == 35` ومطابقين لمفاتيح الحجب، خرج 0 |
| مقارنة السجل بايت-ببايت (P2-2) | بعد رجوع القيم الخمسة بس لمتغيرات الـ base: **مطابق بايت ببايت** |
| `git diff --exit-code BASE -- src agent scripts` + ملفات الفلوس | فرق **فاضي** |
| `diff` على `key`/`pricing`/`usd_per_row` من السجل | فرق **فاضي** |
| مجموعة اختبارات الخطة (16 ملف) + 8 ملفات تغطية | النتيجة في تقرير التسليم |
| `npx tsc --noEmit` / `npm run agent:typecheck` | النتيجة في تقرير التسليم |

## الفحص قبل التعديل (fail first)

على نفس الفرع وقبل تعديل ملفات البيانات، أول ٤ ملفات اختبار اتشغّلوا وطلعوا **أحمر**:
`Tests 98 failed | 105 passed (203)` — مفاتيح الحجب مش مطابقة، وB6 لسه 7 مش 35، والأرقام القديمة 1,016
و2,953 لسه موجودة. ده يثبت إن الاختبارات الجديدة بتمسك التغيير فعلًا.

## ملاحظات P1 من بوابة Gate 1

- **P1-1:** كان الـ main أحمر في `tests/ops-treg-price-rev16.test.ts` (R16-T14) قبل ما نبدأ، بسبب دمج
  اتنين ورا بعض من غير CI. اتصلّح بPR مستقل (#954) والـ base هنا `cd536d00` بعد الإصلاح. إصلاح R16-T14
  **مش** جزء من الـ PR ده.
- **P2-1:** أسطر صريحة لأرقام العرض الثلاثة (فوق).
- **P2-2:** مقارنة السجل بايت-ببايت بقت فحص مشكول (scripted) مش كلام.
- **P2-3:** البوابة كانت لرئيس مراجعة الكود، والأرقام دي مسجّلة (فوق).

## تصنيف ملفات الاختبار الثمانية اللي كانت حمرا في الـ CI (أمر O-RETIRED-HOLD-2-FIX1)

الـ CI على رأس `de979b0f` كان **8 ملفات حمرا / 23,734 خضرا**. التلاتة و자들을 كلهم بيعدّوا على نفس
الأساس (base = `cd536d00`): الـ 8 ملفات **بتخضر على الـ base**، يعني كل فشل سببه تغيير الحجب نفسه.

| # | الملف | التصنيف | السبب بالدليل |
|---|---|---|---|
| 1 | `tests/private-data-guards.test.ts` | **INTENDED** | قاعدة «تيليجرام = محتوى قناة عام» بقت شايفة معرّف محجوب (`brightdata.x.telegram-channels`): بيتوقّع `public` وهو `blocked`. التثبيت بقى: المعرّف المحجوب = `blocked`، وكل معرّف تاني = `public` زي ما هو، وفحص «مفيش group ولا private ولا chat» فضل على كل معرّف تيليجرام (متاعملناش أي تساهل). |
| 2 | `tests/mixed-items-child-item.counter.test.ts` | **INTENDED** | لقطة الـ people stage: **16 مصدر → 15**، لأن `justoneapi.x.linkedin-search-user-v1` محجوب وطلع من القائمة، فالمصدر رقم 8 بقى `leadmagic.x.role-finder`. غير كده اللقطة زي ما هي (٤ سطور اتغيّروا بس). |
| 3 | `tests/intelligence-phases-2-4-acceptance.test.ts` (J14) | **REGRESSION** (اتصلّح بتعديل D-0835) | السبب `provider_unavailable` بقى `not_permitted` لعميل لسه عنده مصادر تانية غير محجوبة (السقف اليومي خلص). السبب الوحيد: `tikhub.x.tiktok-web-fetch-general-search` (معرّف محجوب) بقى `not_permitted` بدل `provider_daily_cap_exhausted`، فخلط الأسباب في `src/lib/agentMission/capabilities/discover.ts:248` غيّر **نص الرد للعميل** («مفيش مصدر متاح» ← «المصادر غير مسموح بها لحسابك»). |
| 4 | `tests/fx-cat-pricing.test.ts` | **INTENDED** | أرضية المصادر المجانية: **183 → 182**، والسبب الوحيد `diffbot.x.account` المحجوب (كان ضمن الـ 183 وهو مصدر مجاني قابل للبيع). |
| 5 | `tests/foundation-flags-off.test.ts` | **INTENDED** | 9 بعثات TikTok: بصمة التخطيط `800a18b32e1cce56 → 2f486e008d87fe8d`، وبصمة الـ selector زي ما هي. السبب الوحيد: **3 معرّفات TikHub TikTok المحجوبة خرجت من قائمة `catalog_search`** (الـ «hidden» من 0 لـ 3). إثبات: بنفس الكود وبـ holds/‏policy/‏registry بتوع الـ main الـ 20 بصمة رجعت زي ما هي. |
| 6 | `tests/dt-20261221-services-egp.test.ts` | **INTENDED** | عدد الـ chunks على صفحة الخدمات: **2020 → 2014**. فرق التلاتة (6) = تلات كروت راحت × 2 chunks لكل كارت (`3bd4aa1`، `c8cc444`، `3dc8969`)، و**مفيش** أي label تاني اتغيّر. |
| 7 | `tests/dt-20261219-treg-undercharge-sweep.test.ts` | **INTENDED** | `dataforseo.x.business-data-social-media-pinterest-live` بقى يترفض قبل أي نداء (محجوب) زي المعرّفين التانيين، فالسطر طلع 3 بدل 2. |
| 8 | `tests/cross-platform-retrieval.test.ts` | **INTENDED** | الشكل D كان بيختار أول معرّف في الـ archetype، وهو دلوقتي محجوب (`brightdata.x.amazon-best-sellers` / `brightdata.x.tripadvisor-hotels`) فمش بيترشّح من قائمة المرشّحين. الاختيار بقى على **أول معرّف لسه معروض** (sellable)، والفحص نفسه اتغيّرش. |

**تعديل الخطة الوحيد (D-0835) — المعرّف المحجوب «مش بنبيعه دلوقتي»، مش «حسابك مش مسموح»**

المهندس لم يقدر يصلّح J14 من ملف اختبار من غير ما يمسح الفحص نفسه، فالـ CTO يجوز تعديل واحد على الخطة
(D-0835) في ملف واحد بس: `src/lib/agentMission/capabilities/registry.ts`.

- **القاعدة:** المعرّف المحجوب (held) أداة **مش بنبيعها دلوقتي**، مش رفض إذن لحساب العميل. فبيبقى
  `unavailable` = `"not_sellable"` بالظبط زي الأداة المسحوبة من الكتالوج، مش `"not_permitted"`.
- **التنفيذ:** سطرين بس في ملف واحد (`registry.ts`): مسار الكتالوج (:425) ومسار الكروت (:445) بيستخدموا
  نفس الدالة `tregUnavailable(id, sellable, allowed, cap)`، واللي بتقرأ `policyRuleOf(id)` من
  `src/lib/treg/dataPolicy.ts`: لو القاعدة `B6_held_contract` ⇒ `"not_sellable"`، وكل حالة تانية
  مرفوضة (رسالة خاصة، كتابة، حساب العميل نفسه) بتفضل `"not_permitted"`.
- **مفيش** ولا معرّف ولا مزوّد ولا اسم في `src`، و**مفيش** قائمة جديدة: القاعدة بتتقرأ من ملف السياسة نفسه.
- **`discover.ts` ما اتمسّش**: قاعدته بتقول أصلًا إن الأداة اللي الكتالوج مش بيبيعها «ما بتقولش حاجة عن سبب
  إن المرحلة مش متاحة»، فالمحجوب بيخرج من مجموعة الأسباب ومبيرجعش يغيّر السبب اللي العميل بيقراه.

**سلسلة سبب J14 (اللي اتغيّر ولّا ما اتغيّرش):**

| # | المكان | السلوك قبل وبعد |
|---|---|---|
| 1 | `src/lib/treg/data_policy.json` (من `endpoint_holds.json`) | المعرّف المحجوب بقى `blocked` بالقاعدة `B6_held_contract` — زي ما هو |
| 2 | `src/lib/agentMission/capabilities/registry.ts:425` (وكمان :445) | `unavailable` بقى `"not_sellable"` بدل `"not_permitted"` (**التعديل الجديد**) |
| 3 | `src/lib/agentMission/capabilities/discover.ts:107` | سبب الرفض بقى `not_sellable` (كان `not_permitted`) |
| 4 | `src/lib/agentMission/capabilities/discover.ts:248` | مجموعة الأسباب ما بقاش فيها `not_permitted`، فالمجموعة المختلطة رجعت `provider_unavailable` |
| 5 | `src/lib/agentMission/capabilities/discover.ts:285` | جملة العميل رجعت «المصدر الذي يقدّمها غير متاح الآن» (بدل «المصادر التي تقدّمها غير مسموح بها لحسابك») |

**الاختبارات (P01، نفس الملف `tests/endpoint-holds.test.ts`، مفيش ملف اختبار جديد):** ٥ حالات لازم تعدّي:
(1) J14 زي ما هو: السبب `provider_unavailable` وجملة العميل «المصدر الذي يقدّمها غير متاح الآن»، والعميل لسه
عنده مصادر غير محجوبة مرفوضة بسقف اليومي؛ (2) أي معرّف محجوب له capability ⇒ `unavailable === "not_sellable"`؛
(3) عكسي: معرّف مرفوض بغير الحجب (قاعدته `B5_catalog_class`) ⇒ لسه `"not_permitted"`؛ (4) عكسي: مرحلة كل
مساراتها capable معرّفات محجوبة ⇒ `"no_capability"` مش `"not_permitted"`؛ (5) بوابة التنفيذ لسه بترفض المعرّف
المحجوب (`blockedEndpointReason === "policy_blocked"`).

## الملفات

**الأساس (P01–P21):** 16 ملف اختبار (P01–P16) + `data/treg/endpoint_holds.json` +
`data/treg/data_policy.json` + `docs/proposals/agent-loop/DATA_POLICY_LISTS.md` +
`data/capabilities/registry.json` + هذا الملف (P21) = **21 ملف**.

**تعديل D-0835 (دفعة الإصلاح الأولى):** ملف `src` واحد
(`src/lib/agentMission/capabilities/registry.ts`) + ملفات الاختبارات اللي التصنيف بيغطيها
(`tests/private-data-guards.test.ts`, `tests/mixed-items-child-item.counter.test.ts` +لقطة `tests/__snapshots__/mixed-items-child-item.counter.test.ts.snap`, `tests/fx-cat-pricing.test.ts`,
`tests/foundation-flags-off.test.ts` + `tests/fixtures/foundation-flags-off.json`,
`tests/dt-20261221-services-egp.test.ts`, `tests/dt-20261219-treg-undercharge-sweep.test.ts`,
`tests/cross-platform-retrieval.test.ts`, `tests/endpoint-holds.test.ts`).

مفيش ولا ملف SQL ولا migration ولا سر (secret) ولا استدعاء مزوّد مدفوع. ولا ملف فلوس ولا أسعار ولا نقاط.
