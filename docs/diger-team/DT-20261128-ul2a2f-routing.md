تنفيذ خطة تصحيح توجيه تعديل الطلب ولهجة وقراءة الأقواس في تشكيل الملفات وقياس إغفال `named` (DT-20261128-ul2a2f-routing، خطة plan-2f-v1-frozen المجمدة مع قرار CTO D-0301 وإضافات Gate 1 وGO) دون أي تعديل على ملفات المال أو النقاط أو الدفتر أو `chatHandler.ts` أو `chatTurn.ts` أو `fileSpec.ts` أو أي من ملفات PR-4.

أولًا التغيير وقاعدة (D-0301):
- تحديث `decideTurn` في (`src/lib/agentMission/conversationModel.ts`): تطبيق قاعدة D-0301 (`modelEditsRequest = hasResult && !ctx.open && type === "edit_of_open_request" && answer.file_turn === undefined`) وضمها إلى `requestChange` ضمن `FILE_TURN_TYPES` دون تغيير موجه القرار أو حقول `parseModelAnswer` (C6). إذا وُجدت نتيجة مفتوحة دون طلب مفتوح وأرجع النموذج `edit_of_open_request` دون `file_turn` يذهب المسار إلى مسار الطلب (`data_request` + `fileTurn: "request"`): استكمال المهمة المنتهية (`FOLLOW_UP_STARTED_AR` وبانتظار الاعتماد دون خصم) أو السطر الصادق للملفات القديمة (`REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR`، صفر مهام). أي قيمة صريحة يكتبها النموذج في `file_turn` (`"shape"` أو `"unclear"` أو `"request"`) لا تُلغى أبدًا، وأُزيل تحويل F1 القديم لتعديل الطلب دون `file_turn` إلى تشكيل ملف.
- تحديث (`src/lib/shapeTurn.ts`): إضافة السطور الثلاثة `D1` (اللهجة المطابقة لكلام العميل) و`P1` (الكلمة بين قوسين بجانب اسم العمود وصف وليست فلترًا ولا تقليص أعمدة) و`N1` (إلزام حقل `named` أو `[]` في النموذج الأول) داخل `shapeSystemPrompt` فقط بعد قاعدة الترتيب بالعمود المذكور وقبل `Answer with ONE JSON object…` دون لمس `closestSystemPrompt`، وإضافة `namedOmitted?: boolean` على `ShapeModelOutput` عند غياب مفتاح `named` فقط في `parseShapeModelAnswer` مع تسجيل وسم خالٍ من القيم `{"tag":"shape_named_omitted"}` مرة واحدة في `runShapeModel`.
- تحديث الاختبارات في (`tests/ul2a2e-routing.test.ts` و`tests/wl4-ul2a2b-fix.test.ts`): إضافة حزم الاختبارات `T1–T8` مع `T5b` (تغيير المنصة) و`T2a` بالصيغة الحية الحالية و`S2` (`edit_of_open_request` مع `file_turn` `"shape"`/`"unclear"`) وتثبيت `S4` و`S6` (`named: []` دون سجل)، وعكس `T2d` (نصف F1) واختبارَي `(1)` في `wl4-ul2a2b-fix.test.ts` إلى مسار الطلب.

ثانيًا المخاطر المقبولة والقيود الموثّقة والمؤجلات:
- خطر S4 (مقبول ضمن D-0301): تمرير قيمة غير صالحة في `file_turn` (مثل `"filter"`) يُقرأ كغياب للحقل (`undefined`) فيمرّر `edit_of_open_request` إلى مسار الطلب.
- خطر S7 (مقبول): إذا أخطأ النموذج وصنّف تحية أو سؤال خدمة أو طلبًا جديدًا كـ `edit_of_open_request` دون `file_turn`، فستُعرض بطاقة خطة تجمع النص مع الطلب السابق دون أي خصم أو اعتماد تلقائي (مراقَب حيًا في `C1`/`C2`/`C4`)؛ وينطبق الأثر نفسه على جمل التشكيل الفعلية التي تبدأ بأفعال التعديل إذا صُنّفت `edit+null` (دون خصم، وعلاجه الاحتياطي المسبق هو القراءة الثانية الضيقة عند الحاجة).
- قيد S9: في الملفات القديمة (legacy) بدون مهمة سابقة، إذا صُنّفت جملة تشكيل عن طريق الخطأ كـ `edit_of_open_request` دون `file_turn` فسيظهر السطر الصادق («اكتب الطلب كاملًا…») حتى يعيد العميل صياغة طلب التشكيل.
- قيد S8: يحسب `namedOmitted` غياب المفتاح `named` فقط، بينما يُعدّ `named: null` أو `named: []` مُعطًى.
- المؤجلات للـ PR القادم: دعم حد الصفوف في `FileSpec` (`«رتبهم واديني أول ١٠»`، متجه إلى `UL2a-2g`)؛ احتفاظ بطاقة توضيح الترتيب بفلاتر وتجميعات التعديل الأصلي (`4a`)؛ استكمال الملفات القديمة من رسالة الطلب الأصلية في المحادثة (`4c`)؛ وإلزام `named` في الكود بعد قياس نسبة إغفاله حيًا.

ثالثًا جدول الطفرات (١٢ / ١٢ مقتولة، إسقاط `Y6'` لمطابقته `Y1`):
| # | الطفرة | الاختبار القاتل | النتيجة |
|---|---|---|---|
| Y1 | جعل `modelEditsRequest = false` دائمًا | `tests/ul2a2e-routing.test.ts` (`T1`, `T3`, `T4`, `T5`, `T5b`) | مقتولة |
| Y2' | التحويل فقط عند وجود `supportedCount(...) !== null` | `tests/ul2a2e-routing.test.ts` (`T5b`, `T1`) | مقتولة |
| Y3' | التحويل فقط عند `refers_to_open_request === true` | `tests/ul2a2e-routing.test.ts` (`T5b`, `T1` `refers false`) | مقتولة |
| Y4 | حذف شرط `answer.file_turn === undefined` | `tests/ul2a2e-routing.test.ts` (`T2b & T2c (S2)`) | مقتولة |
| Y5 | حذف `!ctx.open` من `modelEditsRequest` و`requestChange` | `tests/ul2a2e-routing.test.ts` (`T2e`) | مقتولة |
| Y7 | شمول `service_question` في `modelEditsRequest` | `tests/ul2a2e-routing.test.ts` (`T2g`) | مقتولة |
| Y8-D1 | حذف سطر اللهجة `D1` من `shapeSystemPrompt` | `tests/ul2a2e-routing.test.ts` (`T7`) | مقتولة |
| Y8-P1 | حذف سطر الأقواس `P1` من `shapeSystemPrompt` | `tests/ul2a2e-routing.test.ts` (`T7`) | مقتولة |
| Y8-N1 | حذف سطر `N1` من `shapeSystemPrompt` | `tests/ul2a2e-routing.test.ts` (`T7`) | مقتولة |
| Y9 | جعل `namedOmitted = false` دائمًا | `tests/ul2a2e-routing.test.ts` (`T8 & S6`) | مقتولة |
| Y10 | طباعة نص العميل داخل سجل `shape_named_omitted` | `tests/ul2a2e-routing.test.ts` (`T8 & S6`) | مقتولة |
| Y11 | تسجيل `shape_named_omitted` لكل `shape_file` | `tests/ul2a2e-routing.test.ts` (`S6`) | مقتولة |

رابعًا الاختبارات الفاشلة قبل التنفيذ والتحقق والرجوع:
- فشل الاختبارات أولًا على `6e7e4a99`: `16 failed | 26 passed (42)` عبر `tests/ul2a2e-routing.test.ts` (`14 failed`) و`tests/wl4-ul2a2b-fix.test.ts` (`2 failed`)؛ وبعد تطبيق `P1` نجحت اختبارات `P1` كلها وبقي فشل `P2` وحده (`2 failed | 67 passed (69)`).
- التراجع: إرجاع هذا الـ PR (`git revert`) دون أي أثر على البيانات، وللتراجع الناعم عن القاعدة `P1` يكفي حذف سطري `modelEditsRequest` وإعادة `requestChange` إلى `answer.file_turn === "request"`.
