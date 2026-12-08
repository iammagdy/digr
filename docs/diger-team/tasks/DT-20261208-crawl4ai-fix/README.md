# DT-20261208-crawl4ai-fix (F3) — إيقاف مؤقت لـ 3 أدوات `crawl4ai` غيّرت عقدها

## إيه اللي اتكسر؟
المزود `TREG` غيّر عقد الـ `async` لـ 3 نقاط:
- `crawl4ai.web.crawl`
- `crawl4ai.ai-search.chatgpt.scrape`
- `crawl4ai.tiktok-shop.product.detail`

بقوا يرجّعوا رقم المهمة جوه `data.job_id` مع نقطة متابعة جديدة (`crawl4ai.web.crawl.status`)، وده كان بيخلي النظام يقرأ رد الإرسال نفسه كصف واحد وهمي (وصف المهمة) بدل ما يتابع ويجيب النتيجة الحقيقية.

## ليه وقفناهم مؤقتاً (Hold) بدل تفعيل المتابعة؟
تفعيل المتابعة الحقيقية (`F1 + F2`) بيغيّر تسوية تكلفة العميل ومحتاج قرار موافقة مالية من المالك وإصلاح ملاحظات المراجعة. فتم تنفيذ خطة `F3` الوقائية (بدون أي تغيير في الأسعار أو التكلفة أو الكود التنفيذي) علشان ما يتقدّمش أي صف وهمي للعملاء. صفحة الخدمات (`/services`) تفضل زي ما هي عند `1014` صف.

## إيه اللي اتغيّر؟
1. [`data/treg/endpoint_holds.json`](../../../../data/treg/endpoint_holds.json): ملف بيانات يضم الـ 3 نقاط الموقوفة مؤقتاً بالسبب والتاريخ.
2. [`scripts/treg/build-data-policy.mjs`](../../../../scripts/treg/build-data-policy.mjs): إضافة قاعدة `B6_held_contract` لقراءة `endpoint_holds.json` وتصنيفها `blocked`.
3. [`data/treg/data_policy.json`](../../../../data/treg/data_policy.json) و[`docs/proposals/agent-loop/DATA_POLICY_LISTS.md`](../../../proposals/agent-loop/DATA_POLICY_LISTS.md): إعادة التوليد؛ الـ 3 نقاط اتحولت من `public` إلى `blocked` (`public: 2956`, `blocked: 315`).
4. [`tests/endpoint-holds.test.ts`](../../../../tests/endpoint-holds.test.ts) و[`tests/data-policy.test.ts`](../../../../tests/data-policy.test.ts): اختبارات إثبات الحظر والتحقق من عدم تغيير أي سعر أو تكلفة أو نقطة شقيقة.

## إزاي نفك الإيقاف (Release)؟
لما يتفعل دعم العقد الجديد (`F1 + F2`) ويتوافق عليه: فرّغ كائن `holds` (`"holds": {}`) مع **الإبقاء على الملف** `data/treg/endpoint_holds.json` (حذف الملف يوقف مولّد السياسة)، وبعدها شغّل `node scripts/treg/build-data-policy.mjs` و`npx tsx scripts/capabilities/build-registry.ts` وأعد تشغيل الاختبارات.
