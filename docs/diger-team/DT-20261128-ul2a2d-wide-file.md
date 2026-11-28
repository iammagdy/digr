تنفيذ خطة تحسين تشكيل الملفات العريضة في المحادثة (DT-20261128-ul2a2d-wide-file، خطة plan-next-v1 المجمدة وإضافات G1-A..G1-J) دون أي تعديل على ملفات المال أو النقاط أو الدفتر أو الإيصالات أو الهجرات أو المسارات غير المصرح بها.

أولًا التغيير:
- إضافة `LONG_TEXT_P90_CHARS = 80` و`p90Len` في `columnProfile` وإضافة `longTextKeys` وتحديث `groupableKeys` لاستبعاد الأعمدة النصية الطويلة في (src/lib/server/resultTable.ts)، وتحديث `sampleValues` لإخراج أول خليتين مختلفتين بترتيب الصفوف لأعمدة النص الطويل مع إلحاق `«…»` عند تجاوز ٣٠ حرفًا وتجاهل أي خلية تحتوي `@` أو `://` أو ٧+ أرقام متتالية (G1-D) مع قبول `profile` المحسوب مسبقًا.
- تحديث `tests/ul2a2c-result-table.test.ts` (حالة `SF8 samples.desc` فقط كما نصت الخطة) ليعكس إرجاع عينتين من النص الطويل بحد ٣١ حرفًا وبنهاية `«…»`.
- إضافة `INFLIGHT_MAX_AGE_MS = 30_000` ومقارنة كائن القيد في `.finally` (G1-F) وسباق المهلة المتبقية عند `timeoutMs: 0` (G1-G) في (src/lib/server/savedResultColumns.ts).
- إضافة `pruneEmptySpecFields` (مع إبقاء `sortBy.direction` دون حذف حسب G1-B) و`alignSortWithNamed` و`SORT_COLUMN_UNSURE_AR` و`NO_ROWS_MATCHED_FILTERS_AR` في (src/lib/shapeTurn.ts)، وتحديث `shapeSystemPrompt` و`runShapeModel` لدعم `[long text]` وبقاء `«…»` (G1-C) والأسطر التوجيهية الثلاثة، وتحديث `unclearShapeOptions` (قائمة تقسيم فارغة عند `groupable.size === 0`)، وتحديث `emptyFilterReply` لاختيار الفلتر الأقل تطابقًا (`numericRange` والبطاقة مع تجنب الادعاء الكاذب عند الصفر المشترك حسب G1-I).
- ربط `getTableProfile` المحسوب مرة واحدة لكل جدول بالطلب (G1-H) مع تمرير `longKeys` و`groupable` الفارغة لملفات الوكيل غير المقروءة في (src/functions/shared/chatHandler.ts).

ثانيًا القيود الموثّقة والنقاط المؤجلة للمراجعة القادمة:
- ضمان «عدم الترتيب الصامت بعمود غير مذكور» (G1-A) ينطبق فقط عندما تدرج مصفوفة `named` ذلك العمود؛ عند إغفال النموذج للعمود من `named` أو عند تدرّج اختيار جزئي لـ ١٨ عمودًا يبقى السلوك الموثق كما هو.
- (G1-E) عند اختيار العمود من بطاقة توضيح الترتيب (`shape_sort_*_required`) يُعاد بناء الطلب من الترتيب وحده دون نقل شروط `filter` أو `groupBy` أو `columns` من الرسالة الأولى (مؤجل للـ PR التالي).

ثالثًا جدول الطفرات (٢١ / ٢١ مقتولة):
| # | الطفرة | الاختبار القاتل | النتيجة |
|---|---|---|---|
| 1 | تعطيل `pruneEmptySpecFields` | `tests/ul2a2d-wide-file.test.ts -t "T1-a"` | مقتولة |
| 2 | حذف المفاتيح المجهولة غير الفارغة | `tests/ul2a2d-wide-file.test.ts -t "T1-a"` | مقتولة |
| 3 | إرجاع `same` دائمًا في `alignSortWithNamed` | `tests/ul2a2c-flow.test.ts -t "W2 & W2b"` | مقتولة |
| 4 | احتساب قائمة كل الأعمدة ١٩ كاختيار | `tests/ul2a2d-wide-file.test.ts -t "all-19-columns spec"` | مقتولة |
| 5 | تصرّف `alignSortWithNamed` عند خلو `named` | `tests/ul2a2d-wide-file.test.ts -t "named []"` | مقتولة |
| 6 | فرض `asc` دائمًا عند الإصلاح | `tests/ul2a2c-flow.test.ts -t "W2 & W2b"` | مقتولة |
| 7 | تجاهل `p90Len` في `groupableKeys` | `tests/ul2a2d-wide-file.test.ts -t "groupableKeys excludes long-text"` | مقتولة |
| 8 | رجوع `unclearShapeOptions` لأول عمودين عند الفراغ | `tests/ul2a2d-wide-file.test.ts -t "T1-e: unclearShapeOptions"` | مقتولة |
| 9 | إبقاء ٣+ عينات أو ٦٠ حرفًا للنص الطويل | `tests/ul2a2d-wide-file.test.ts -t "sampleValues returns <=2"` | مقتولة |
| 10 | وسم `[long text]` على عمود قصير | `tests/ul2a2d-wide-file.test.ts -t "T1-b"` | مقتولة |
| 11 | حذف سطر التوجيه الثالث من الموجه | `tests/ul2a2d-wide-file.test.ts -t "T1-b"` | مقتولة |
| 12 | اختيار أول فلتر بدل الأقل تطابقًا في N5 | `tests/ul2a2d-wide-file.test.ts -t "T1-f"` | مقتولة |
| 13 | تعطيل انتهاء صلاحية القيد الجاري في `savedResultColumns` | `tests/ul2a2c-columns-cache.test.ts -t "FIX1-N1"` | مقتولة |
| 14 | عدم تمرير `longKeys` من `chatHandler` | `tests/ul2a2c-flow.test.ts -t "W1 + W4"` | مقتولة |
| 15 | حذف `direction` الفارغ داخل `sortBy` | `tests/ul2a2d-wide-file.test.ts -t "T1-a"` | مقتولة |
| 16 | تضمين `use:value` أو `use:file` في `N` | `tests/ul2a2d-wide-file.test.ts -t "use:value and use:file"` | مقتولة |
| 17 | بناء `numericRange` من الفلتر الأول | `tests/ul2a2d-wide-file.test.ts -t "T1-f"` | مقتولة |
| 18 | عدم تقديم أعمدة `named` أولًا في خيارات البطاقة | `tests/ul2a2d-wide-file.test.ts -t "validateShapedOutput ask branch"` | مقتولة |
| 19 | الحذف غير المشروط من `inflightColumnReads` في `.finally` | `tests/ul2a2c-columns-cache.test.ts -t "FIX1-N1"` | مقتولة |
| 20 | مقارنة `promise` بدل `entry` في `.finally` | `tests/ul2a2c-columns-cache.test.ts -t "SF4:"` | مقتولة |
| 21 | إبقاء خلية نص طويل تحوي `@` أو `://` أو ٧+ أرقام | `tests/ul2a2d-wide-file.test.ts -t "sampleValues returns <=2"` | مقتولة |

رابعًا التحقق والرجوع: اجتازت حزم الخطة وبوابة (D-0274) (`tsc --noEmit` و`agent:typecheck` تحت `heavy.lock` وفحص `design-guards-allow --check` دون أي إضافة في `design-guards-allow.json`)، ويمكن التراجع عن التغيير عبر (git revert) أو إغلاق الـ PR دون أي أثر على البيانات.
