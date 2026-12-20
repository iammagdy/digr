# تقرير تنفيذ S5-web (`DT-20261220-sec-seo-audit`)

- **المرجع:** `PLAN DT-20261220-S5-web r2` + موافقة Gate 1 (`G1-r2.md` GREEN) + قرار CTO (`D-0677`).
- **النطاق المالي:** `money_empty` (تغييرات ويب وتهيئة غير مالية؛ لا مساس بالرصيد أو التسعير أو الـ ledger أو SQL).
- **الفرع:** [`team/DT-20261220-S5-web`](https://github.com/iammagdy/digr/compare/main...team/DT-20261220-S5-web) على أساس `origin/main` (`436a81f2`).
- **رابط PR:** قيد الفتح كمسودة (يُحدَّث عند فتح الـ PR).
- **حكم QA:** قيد المراجعة (`pending`).

## 1. النطاق المنفّذ والمستبعد
- **البنود المنفّذة في هذا الـ PR:**
  - **Item 2 (`csp-report`):** تحديد حجم جسم البلاغ بحد `8192` بايت UTF-8 عبر قراءة متدفقة (`readBoundedText`) قبل `JSON.parse` مع إلغاء الـ stream فور التجاوز، وتقييد المعدل بـ `60/min` لكل زائر وبحد أقصى `5000` مفتاح في ذاكرة العملية (`createRateLimiter` + `clientKey`).
  - **Item 3 (`server-only` وفحص حزمة العميل):** إضافة `import "server-only";` في `src/lib/supabase/server.ts`، وحل `server-only` لاختبارات Vitest في `vitest.config.mts`، وإضافة `scripts/tsconfig.s5-server.json` لتشغيل سكربتات السيرفر عبر CLI بالصيغة `npx tsx --tsconfig=scripts/tsconfig.s5-server.json -e '...'`، وتشديد `scripts/check-client-bundle-secrets.ts` ليرفض غياب أو فراغ `.next/static` (`bundle_unavailable` / `bundle_empty`) دون طباعة أي مقاطع سرية.
  - **Item 5 (`.env.example`):** استبدال القالب بـ `11` اسم متغير فقط بقيم فارغة (`NAME=`) دون تعليقات أو قيم قديمة.
  - **Item 6 (`deps-audit.yml` + `dependabot.yml`):** إضافة workflow منفصل غير مُعيق `.github/workflows/deps-audit.yml` يكتب ملخص الثغرات في `$GITHUB_STEP_SUMMARY` على `[".", "agent"]` مع إبقاء `.github/workflows/tests.yml` بدون أي تعديل، وإضافة `.github/dependabot.yml` لـ 3 جداول (`npm / weekly`, `npm /agent weekly`, `github-actions / monthly`) مع `open-pull-requests-limit: 2` لكل منها (بحد أقصى 6 PRs مفتوحة).
  - **Item 7 (`poweredByHeader: false`):** تعطيل `X-Powered-By` في `next.config.mjs` مع بقاء `Strict-Transport-Security: max-age=31536000` و`Content-Security-Policy-Report-Only` كما هي.
- **خارج هذا الـ PR (مُؤجّل/مَنقول):**
  - **البند 1 (تعليق الحساب على المسارات الخام) والبند 4 (حد حجم استجابة المزوّدين):** نُقلا إلى `S5-protected` (Lead Architect) ولم يُشحنا في هذا الـ PR.
  - **تفعيل `npm audit --audit-level=high` المانع:** مُؤجّل لمرحلة `S5-deps` بعد معالجة أو استثناء النتائج الحالية، بينما `deps-audit.yml` يكتفي بالإبلاغ غير المانع.

## 2. ملاحظات تشغيلية مهمة (`D-0677`)
- **متغير `LLM_DAILY_SPEND_CAP_USD=` الفارغ:** وجود `LLM_DAILY_SPEND_CAP_USD=` بقيمة فارغة في `.env` محلي يعني حد إنفاق يومي `0 USD` (fail closed)؛ انسخ فقط أسماء المتغيرات التي تضبط لها قيمة فعلية.
- **مسار `build:functions` القديم (Appwrite / `esbuild`):** لا يحل استيراد `server-only` بعد P07، وهو مسار قديم وميت غير مدعوم بعد هذا التحديث ولا يؤثر على الخادم الفعلي.
- **بوابة CI الفعلية:** ملف `.github/workflows/deps-audit.yml` للمعلومات فقط، وبوابة الـ CI الإلزامية هي `.github/workflows/tests.yml` (`vitest` + `typecheck`).

## 3. الأدلة والاختبارات
- **Fail-first (P01–P04 على الأساس):** `tests/s5-web-bodies.test.ts` (6 فاشلة / 4 ناجحة)، `tests/s5-web-build.test.ts` (4 فاشلة / 3 ناجحة)، `tests/s5-web-config.test.ts` (3 فاشلة / 2 ناجحة، hash `.env.example` = `7f6a2f8b`)، `tests/security-hygiene.test.tsx` (1 فاشل / 6 ناجحة).
- **البناء النظيف وفحص الحدود:** `npm run build` نجح (234 ملف حزمة عميل نظيف)، واختبار العميل الوهمي (`s5-boundary-probe/page.tsx`) فشل أثناء البناء بسبب `server-only` مع مسار الاستيراد `./src/lib/supabase/server.ts -> ./src/app/s5-boundary-probe/page.tsx`.
- **الطفرات (`M1`–`M10`):** قُتلت جميع الطفرات الـ 10 (`EXIT=1` لكل منها).
- **بوابة الدفع (`D-0274` تحت `heavy.lock`):**
  - `npx tsc --noEmit`: `0` أخطاء.
  - `npm run agent:typecheck`: `0` أخطاء.
  - `vitest` (12 ملفاً): `12/12` ملفات، `149/149` اختبار ناجح.
- **شجرة الملفات:** 15 ملفاً إجمالاً (8 جديدة، 7 معدّلة)، و`.github/workflows/tests.yml` غير معدّل.

## 4. المخاطر المتبقية
- محدد المعدل في `/api/csp-report` محلي لكل عملية خادم (`in-memory`) ويعتمد على تطبيع الترويسة عند طبقة الدخول.
- تفعيل جداول Dependabot يظهر بعد الدمج على الفرع الافتراضي `main`.
