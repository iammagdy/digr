# E1 — canonical وOpen Graph لكل صفحة (DT-20261220-sec-seo-audit)

تقرير داخلي قصير. الفرع: `diger/DT-20261220-E1-canonical` — الأساس: `f9e6047b` (origin/main). PR: #921.

## المشكلة
كل صفحة من الـ118 صفحة اللي في sitemap كان الـ`canonical` بتاعها `https://diger.tech/`، و`og:url` كمان — يعني جوجل كانت شايفة الصفحات كلها نسخة من الرئيسية.

## السبب الجذري
`src/app/layout.tsx` (الـroot layout) كان بيحط `alternates: { canonical: "/" }` و`openGraph.url: "/"`. الـmetadata بتورَّث لكل الصفحات، والصفحة اللي بتحط `openGraph` بتستبدل كائن الـroot بالكامل فبتفقد كمان الصورة والـlocale.

## اللي اتغير (20 خطوة P01–P20)
- `src/lib/pageMetadata.ts` (جديد): `websiteGraph` (type/siteName/locale/الصورة كاملة) + `pageMetadata(path, copy?)` بيحط self canonical و`og:url` = المسار، ويشيل الـquery/hash، ويرفض أي مسار غلط بدل ما يرجّعه للرئيسية. مفيش `og:title`/`og:description` جوه عشان Next يملأهم من عنوان/وصف الصفحة نفسها.
- 17 ملف route: الرئيسية `pageMetadata("/")` بس، وكل صفحة تلفّ نسختها الحالية (النصوص ما اتغيرتش ولا حرف).
- `src/app/login/layout.tsx` و`src/app/register/layout.tsx` (جديد): layout سيرفر بيضيف `robots:{index:false}` والـself canonical. صفحة الواجهة نفسها ما اتلمستش.
- `src/app/layout.tsx`: شيلت `alternates` خالص، والـopenGraph بقى `{...websiteGraph, title, description}` من غير URL.
- `tests/seo-canonical.test.ts` (جديد) + تحديث `tests/services-platform-pages.test.tsx`. `docs/diger-team/DT-20261220-E1-canonical/README.md` (الملف ده).

التغطية: sitemap فيه 118 مسار (13 ثابت + 101 منصة + 4 قطاعات). `tests/seo-canonical.test.ts` = 253 اختبار (134 على الـroute exports دايمًا + 119 على HTML مبني ب`E1_BUILT=1`)، و`tests/services-platform-pages.test.tsx` = 9.

## Fail-first
- قبل أي تعديل إنتاج: P01+P02 على الأساس = **122 فشل / 20 نجاح / 119 متخطّى** (R2 على الرئيسية وكل الأبناء، R3 الـroot لسه فيه canonical، R4 مفيش robots، R5 مفيش OG).
- بناء الأساس + HTML مبني = **239 فشل / 13 نجاح**: مثال `/services` canonical طلع `https://diger.tech/` بدل `https://diger.tech/services`.
- بعد E1: نفس الأوامر = **253 نجاح / 0 فشل** (ورندر 253/0).

## الطفرات (اتصلحت كلها ورجعت زي ما كانت، وكل واحدة اتمسكت)
- canonical دايمًا `/` → R2 (118 فشل). منصة تاخد صفحة `/services` → R2 على مسارات المنصات (101 فشل).
- query يعدي من غير تقشير → R3 helper. شيل `robots` من login → R4. شيل صور الـsocial → R5 (2 فشل).
- og:title ثابت (مش متسق مع `doc.title`) + إعادة بناء → R1 على الرندر (118 فشل: `expected 'ثابت' to be 'خدماتنا — ديجر'`).

## الحجم والبناء
`npm run build` = 0 (المرشّح والأساس). First Load JS المشترك 103 kB زي الأساس. `/login` و`/register` 189 kB (ثابتين). مقاسات المسارات الثابتة ثابتة. الفرق الوحيد: مسارات `ƒ` +2B في الـSize، واتنين chunk صغيرين (795B) للـlogin/register layout — من غير أي dependency عميل جديدة ولا prerendering ضايع. `revalidate` بتاع `/for/[segment]` فاضل 5 دقايق.

## قرار الـindexing
`/login` و`/register` بيفضلوا في الـsitemap في E1، وبقى عليهم `noindex` + self canonical. إزالتهم من الـsitemap وعناوين عربية فريدة = E2. صفحات الإدارة/الـapi زي ما هي (`X-Robots-Tag`).

## Gate 1 وQA
Gate 1 r1 GREEN على الخطة (0 P0/P1، 4 ملاحظات P2 — نفّذت P2-1 وP2-2). QA بعد النشر بس. راجع كمان `_not-found` (مفيش canonical/og:url) و`/services/google` كحالة اختبار.

## لسه متحققش
قياسات حية على diger.tech بعد النشر (home, /services, /services/google, /pricing, /help) + `/contact?src=test` (صفحة dynamic، من غير HTML مبني — بتتفحص بالـQA)، وردود زحف الـsocial. النسخة الكاملة من الـvitest بتجري في CI (D-0274).
