# إيقاف سبعة نماذج فيديو خرجت من كتالوج المزوّد

**المهمة:** DT-20261221-retired-hold · **القرار:** D-0718 · **الأساس:** `origin/main` = `0b384a7549cf68448ea98a726c505787d4907a21`

> النماذج دي كانت مستخبية أصلًا من مخطّط البيانات وصفحة الخدمات. الحجب دلوقتي بيمنع طلبها بالمعرّف كمان.
> لو معرّف اختفى من اللقطة، بنراجعه قبل أي قرار.

## إيه اللي اتغيّر

سبعة معرّفات فيديو اتقفلت في `data/treg/endpoint_holds.json`. الحجب لقاعدة `B6_held_contract` في
`data/treg/data_policy.json`، مش فلتر مؤقت في وقت الطلب. يعني:

- المعرّف مش بيتباعش.
- المعرّف مش بيترشّح من مخطّط البيانات ولا من صفحة الخدمات (كان مستخبي أصلًا بسبب تصنيفه `video-gen`).
- حتى لو حد طلبه بالمعرّف صراحة، الطلب بيت رفض قبل الوصول للمزوّد.
- الأدمن كمان مش بيقدر يتجاوز الحجب: الحجب مش صلاحية، هو قرار.

**صفر تغيير في الأسعار.** مفيش ولا حقل سعر ولا رصيد ولا نقاط اتلمس. التكلفة والأسعار اتولّدت ميكانيكيًا من نفس المدخلات.

## المعرّفات السبعة (R)

```text
openrouter.x.alibaba-wan-2-6
openrouter.x.alibaba-wan-2-7
openrouter.x.bytedance-seedance-1-5-pro
openrouter.x.kwaivgi-kling-v3-0-pro
openrouter.x.kwaivgi-kling-v3-0-std
openrouter.x.kwaivgi-kling-video-o1
openrouter.x.openai-sora-2-pro
```

## الإخوان اللي لازم يفضلوا متاحين (S)

```text
openrouter.x.bytedance-seedance-2-0
openrouter.x.alibaba-wan-3-0-prime
replicate.x.openai-sora-2
```

`replicate.openai-sora-2-pro` (نفس الاسم بس مزوّد تاني) مثال على تصادم مزوّدين: هو **مش** واحد من السبعة،
لأن الحجب بالمعرّف الكامل مش بالنوع أو بالاسم الجزئي.

## اللقطة الأساسية (TREG)

اللقطة الخام بره Git. ملفاتها في `/srv/diger-team/scout/snapshots/`:

| الملف | SHA-256 | عدد المعرّفات |
|---|---|---|
| `treg-20261221-0900.json` | `b410f7efd3f1af31e7d676d17cc8cac7054ce23fc8cfb7b6671900802a8633e0` | 4,409 |
| `treg-20261221-1300.json` | `07c1e43b0288033f2c8d01292c5596c547cad4f63ae2fc1e270270fd757b0e8d` | 4,421 |

الفرق بين اللقطتين: بالظبط السبعة بس راحوا من لقطة 13:00. الباقي موجود.

## الأرقام بعد التغيير

| البند | قبل | بعد |
|---|---|---|
| `public` | 2,960 | 2,953 |
| `b2b_contact` | 231 | 231 |
| `sensitive` | 50 | 50 |
| `blocked` | 312 | 319 |
| الإجمالي | 3,553 | 3,553 |
| `B6_held_contract` | 0 | 7 |

## أداة الفحص (P10)

`scripts/treg/check-retired.ts` أداة قراءة فقط بتشتغل بدون نت ولا مفاتيح ولا ملفات بيئة. بتقارن الكتالوج
المحلي بأحدث لقطة TREG كاملة. مفيش فيها لائحة معرّفات متقاعد ولا استثناءات قديمة — هي بتقارن، بس.

```bash
rc=0
npx tsx scripts/treg/check-retired.ts --snapshot-dir /srv/diger-team/scout/snapshots || rc=$?
printf 'catalog check exit %s\n' "$rc"
```

### statuses

| الكود | المعنى |
|---|---|
| 0 | مفيش معرّف ناقص قابل للتنفيذ. وجود معرّفات محجوبة ناقصة بيفضل تشخيص مش إنذار. |
| 1 | لقطة فيها معرّفات ناقصة قابلة للتنفيذ. **دي نتيجة حقيقية، مش failure.** |
| 2 | المدخلات مش موثوقة: فولدر ناقص، مفيش لقطة كاملة، أو أحدث ملف ناقص/مكسور. مفيش تقرير ولا رجوع لملف قديم. |

**مين يشغّلها وإمتى:** صاحب الكتالوج بعد كل تحديث scout مكتمل وقبل أي نشر للكتالوج.

### قاعدة المطابقة (alias)

اللقطة عند المزوّد بتكتب بعض المعرّفات من غير الجزء التاني `x.` (يعني `p.x.slug` محلي ↔ `p.slug` عند المزوّد).
القاعدة متماثلة وبتمسّ جزء واحد بس:

- لو الذيل بيبدأ بـ `x.` واللي بعده مش فاضي، شيل الـ marker ده.
- غير كده، حط `x.` بعد المزوّد على طول.
- بالظبط مرشّح واحد، لازم يكون موجود عند المزوّد، ومش يكون محجوز، ويكون له claimant واحد بس.
- لو فيه تعارض، كل claimants بيفضلوا ناقصين. مفيش تطبيع لحالة الأحرف ولا كاشف شرائح.

### النتيجة الفعلية (V)

| المدخل | قبل | بعد P06–P09 |
|---|---|---|
| 09:00 | 3,227 eligible، 11 alert، 0 محجوب ناقص | 3,220 eligible، 11 alert، 0 محجوب ناقص |
| 13:00 | 3,227 eligible، 18 alert، 0 محجوب ناقص | 3,220 eligible، 11 alert، 7 محجوب ناقص |

**الـ exit 1 نتيجة حقيقية في اللقطتين، مش نضيف.** الـ 11 alert دي موجودة قبل وبعد، محتاجة مراجعة منفصلة:

```text
brightdata.x.amazon-best-sellers
brightdata.x.instagram-hashtag-info
brightdata.x.telegram-channels
brightdata.x.tripadvisor-hotels
brightdata.x.xiaohongshu-posts
cloro.ai-search.copilot.scrape
cloro.ai-search.perplexity.answer
diffbot.x.account
exa.web.similar
tikhub.x.instagram-v1-fetch-user-about-info
treg.ai-search.perplexity.answer
```

السبعة المحجوبين طلعوا من الـ alert ودخلوا في سطر `heldMissing` — تشخيص مش إنذار.

##olicies التشغيل

- **إعادة الإصدار** بتحذف المفتاح من `data/treg/endpoint_holds.json` وبتعيد التوليد:
  `node scripts/treg/build-data-policy.mjs` ثم `npx tsx scripts/capabilities/build-registry.ts`.
- **مش بنمسح تلقائيًا.** رجوع المعرّف لللقطة عند المزوّد مش بيلغي الحجب. القرار لازم يكون صريح.
- **الـ rollback** عن طريق CTO: ترجع الـ PR كوحدة وتتحقق من الملفات المولّدة مقابل المدخلات المستعادة. ده بيعيد فتح
  طلبات السبعة مباشرة، فلازم قرار صريح.

## التحقق

- توليد ملفَّي السياسة: `node scripts/treg/build-data-policy.mjs --check` (exit 0).
- الـ registry: `npx tsx scripts/capabilities/build-registry.ts --check` (exit 0).
- البصمات: `data_policy.json` = `78217923eac35b359050025fd026e3da31c63d0f2d2984592f21a890f7b46746`،
  `DATA_POLICY_LISTS.md` = `595a4a9e6221ea729df0c64abab886e14e94e77a9bd4944eea0333f8e3aaa57e`،
  `registry.json` = `8b19afd7a26a025bee506274689d96fa041256edfeea16765a0674e894b151f3`.

### نتيجة الفحص التجريبي (mutation)

كل تعديل متعمّد اتعمل في نسخة مؤقتة لوحدها ورجع:

| التعديل | اللي اتحرّ:red |
|---|---|
| شيل حجب واحد بس من السبعة | T[0]: المجموعة، الحكم، والدخول غير المويدي |
| بدّل مفتاح R بمفتاح S والعدد سبعة | T[0]: المعرّفات بالظبط، وحق الإخوان |
| السياسة قديمة بعد P06 | `build-data-policy --check` exit 1 و T[0] |
| الـ registry قديم بعد P07 | `build-registry --check` exit 1 و `tests/phase3-registry.test.ts` |
| شيل الـ alias بالكامل | G1 و G3 |
| شيل اتجاه الـ alias العكسي بس | G1 و G2 |
| طابق بالاسم الأخير بس | G1 و G3 |
| شيل كل جزء `x.` | G1 و G2 و G3 و G4 |
| فلتر بالـ sellability الخام بس | G3 (المحجوبين اتبلّغوا غلط) |
| فلتر بصلاحية الخدمة بس | G3 (الإخوان الفيديو اتخفوا) |
| اختار أقدم ملف | G4 |
| تخطّى أحدث ملف مكسور | G5 |
