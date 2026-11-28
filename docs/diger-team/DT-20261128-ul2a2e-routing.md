تنفيذ خطة تحسين توجيه طلبات الملفات وتعديل الطلب والفرز للملفات العريضة (DT-20261128-ul2a2e-routing، خطة plan-2e-v1 المجمدة بقرار D-0293 وإضافات CTO: A1 وA2 وG1-S1..G1-S8) دون أي تعديل على ملفات المال أو النقاط أو الدفتر أو الإيصالات أو الهجرات أو `chatHandler.ts`.

أولًا التغيير:
- تحديث موجه القرار و`decideTurn` في (`src/lib/agentMission/conversationModel.ts`): إضافة القيمة الثالثة `"request"` في `FileTurn` (`FILE_TURNS`)، وتوضيح قاعدة الطلبات المهذبة وبصيغة سؤال القدرة («ممكن…؟» / «تقدر…؟» / «ينفع…؟») حتى بدون علامات تنصيص أو قوسين حول اسم العمود، وإضافة قاعدة `file_turn: "request"` لتعديل الطلب الذي أنتج الملف المفتوح، وتقديم `"file_turn":null` في قالب JSON المفتوح للنتيجة دون تغيير قالب عدم وجود نتيجة، وتحويل `requestChange` (مع نتيجة مفتوحة وبدون طلب مفتوح وضمن `FILE_TURN_TYPES`) إلى `data_request` مع إبقاء تعديل الطلب المفتوح وسلوك `F1` دون تغيير.
- تحديث (`src/lib/shapeTurn.ts`): إضافة `"request"` في `FileTurnDecision` (مع بقاء `routeFileTurn` دون تشكيل على `"request"`)، وتعميم الجمل الأربع (`SHAPING_NEVER_A_PLAN_AR` و`SHAPE_NOT_UNDERSTOOD_AR` و`SHAPE_MODEL_FAILED_AR` و`SHAPE_UNCLEAR_AGAIN_AR`) دون أسماء أعمدة ثابتة، وتحديث `alignSortWithNamed` (G1-S2) لإرجاع `same` فقط عندما يكون عمود الترتيب الأساسي (`sortKeys[0]`) مذكورًا ضمن `nsKeys` مع تغطية كل مفاتيح الترتيب بالأسماء المذكورة أو وجود عمود مذكور واحد غير مفسّر.
- تحديث (`src/lib/fileSpec.ts`): تعميم رسالتَي `validateFileSpec` (`errorAr`) و`SHAPE_ANSWER_FAILED_AR` دون أسماء أعمدة ثابتة.
- تحديث (`src/lib/agentMission/chatTurn.ts`): تصدير `REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR` بصياغة A1 الدقيقة وتمرير `checkCustomerText` بصفر مشاكل، وتوسيع حارس المتابعة ليشمل `decision.fileTurn === "request"` مع إرجاع السطر الصادق عند عدم وجود مهمة منتهية قابلة للاستكمال (ملف قديم أو لمستخدم آخر أو ملغاة/فاشلة/جارية أو addon)، وإرجاع `REVISION_TOO_LONG_AR` عند تجاوز النص المدمج لحد `REVISION_MAX_CHARS` (G1-S1) دون فتح مهمة مجتزأة.
- تحديث (`src/lib/server/savedResultColumns.ts`): إضافة `INFLIGHT_JOIN_MAX_WAIT_MS = 5_000` وحصر انتظار المنضمّين عند `timeoutMs: 0` في `Math.min(INFLIGHT_MAX_AGE_MS - age, INFLIGHT_JOIN_MAX_WAIT_MS)` حتى يشارك المنضمّون قراءة واحدة جديدة بعد ٥ ثوانٍ (بدل ٣٠ ثانية).

ثانيًا القيود الموثّقة والنقاط المؤجلة للـ PR التالي (G1-S5، G1-S7/S8، A2):
- نقطة G1-S5 (مقبولة كاعتماد على النموذج): مسار `"request"` في `chatTurn.ts` لا يعيد فحص النص بقارئ الكلمات ضد كونه طلبًا مستقلاً؛ الفحص الحي يؤكد أن الطلبات المستقلة لا تحمل فاصل الاستكمال (`REVISION_JOINER_AR`).
- نقطة G1-S7: قد تظهر بطاقة التوضيح مرة واحدة متكررة مباشرة بعد النشر للمحادثات التي خزّنت الصياغة القديمة لجملة `SHAPE_UNCLEAR_AGAIN_AR` في رسالتها السابقة، كما قد تتحمّل القراءات الأبطأ من ٥ ثوانٍ حتى قراءة متزامنة واحدة إضافية لكل نافذة ٥ ثوانٍ (محدودة بالوقت).
- نقطة G1-S8: وضع `briefMode` (مغلق في الإنتاج) يمرّر `"request"` كـ `data_request` إلى `briefTurn` دون تعديل.
- قائمة الـ PR التالي (A2 وباقي المؤجلات): استكمال طلبات التسليم القديم (legacy) من رسالة الطلب الأصلية في المحادثة نفسها دون إعادة الكتابة؛ احتفاظ بطاقة توضيح الترتيب بفلاتر وتجميعات التعديل الأصلي (N2 / G1-E)؛ التعامل مع إغفال النموذج لـ `named` (G1-K)؛ وإبقاء عينات النص الطويل بحد ٣٠ حرفًا وحارس الخصوصية الحالي (N4).

ثالثًا جدول الطفرات (١٣ / ١٣ مقتولة):
استبدال `X4` المكافئة بطفرة حذف `if (requestChange) type = "data_request";` (`X4-new`)، واستبدال التكرار `X13 = X2` بطفرة حذف حارس الطول في G1-S1 (`X13-new`):
| # | الطفرة | الاختبار القاتل | النتيجة |
|---|---|---|---|
| X1 | حذف `"request"` من `FILE_TURNS` | `tests/ul2a2e-routing.test.ts` (`T1c`, `T2a`) | مقتولة |
| X2 | إزالة `!ctx.open` من `requestChange` | `tests/ul2a2e-routing.test.ts` (`T2b`) | مقتولة |
| X3 | إزالة `FILE_TURN_TYPES.has(type)` من `requestChange` | `tests/ul2a2e-routing.test.ts` (`T2c`) | مقتولة |
| X4-new | حذف `if (requestChange) type = "data_request";` | `tests/ul2a2e-routing.test.ts` (`T2a`) | مقتولة |
| X5 | إرجاع حارس `chatTurn` إلى `isFollowUpOfEndedRequest` فقط | `tests/ul2a2e-routing.test.ts` (`T3a`, `T3b`) | مقتولة |
| X6 | إزالة فرع السطر الصادق `!ended && request` | `tests/ul2a2e-routing.test.ts` (`T3b`) | مقتولة |
| X7 | عكس ترتيب `"file_turn"` بعد `"type"` في القالب | `tests/ul2a2e-routing.test.ts` (`T1b`) | مقتولة |
| X8 | حذف صياغة سؤال القدرة من سطر `:179` في الموجه | `tests/ul2a2e-routing.test.ts` (`T1a`) | مقتولة |
| X9 | إبقاء «لكل محافظة» في `SHAPE_NOT_UNDERSTOOD_AR` | `tests/ul2a2e-routing.test.ts` (`T4 (P2b)`) | مقتولة |
| X10 | إعادة شرط `alignSortWithNamed` القديم `!hasOutsideN && hasInNS` | `tests/ul2a2d-wide-file.test.ts` (`T5a(i)`) | مقتولة |
| X11 | قبول أي موضع لعمود `named` في `sortBy` بدل الأساسي فقط | `tests/ul2a2d-wide-file.test.ts` (`T5a(iii)`) | مقتولة |
| X12 | إزالة `INFLIGHT_JOIN_MAX_WAIT_MS` والرجوع إلى ٣٠ ثانية | `tests/ul2a2c-columns-cache.test.ts` (`T6 + G1-S6`) | مقتولة |
| X13-new | إزالة حارس `REVISION_TOO_LONG_AR` عند تجاوز الطول في G1-S1 | `tests/ul2a2e-routing.test.ts` (`G1-S1`) | مقتولة |

رابعًا الاختبارات الفاشلة قبل التنفيذ والتحقق والتراجع:
- فشل الاختبارات أولًا على الأساس `d419cab1` قبل كتابة الكود: P1 (`6 failed | 28 passed (34)` عبر `ul2a2e-routing` و`wl4-ul2a2b-file-turn` و`ul2a2c-prompt`)؛ P2 (`6 failed | 103 passed (109)` عبر `wl4-ul2a2-shape-turn` و`ul2a2d-wide-file` و`ul2a2c-flow` و`ul2a2e-routing`)؛ P3 (`1 failed | 9 passed (10)` في `ul2a2e-routing`)؛ P4 (`5 failed | 13 passed (18)` في `ul2a2e-routing`)؛ P5 (`1 failed | 7 passed (8)` في `ul2a2c-columns-cache`).
- التراجع: إرجاع هذا الـ PR (`git revert`) دون أي أثر على البيانات أو الجداول؛ وللتراجع الناعم عن مسار `"request"` وحده تكفي إزالة سطر التوجيه الجديد من موجه `conversationModel.ts`.
