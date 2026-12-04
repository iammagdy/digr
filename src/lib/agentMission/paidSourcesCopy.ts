/**
 * THE PAID SOURCES COPY (DT-20261204-free-route-price A5 + C; UI/UX Designer approves the wording; each passes `checkCustomerText`, no «صف», the generic noun «عنصر», DIGER-TRUTH §6). Strings only and NO
 * imports, so a "use client" component can import them without pulling the planning modules into the browser bundle (tests/golden-quote-parity.test.ts A1). `plan.ts` re-exports them.
 */
export const PAID_SOURCES_LABEL_AR = "استخدام مصادر مدفوعة أيضًا لهذه المرحلة (تزيد العناصر المتاحة، ويدخل في السعر)";
export const PAID_SOURCES_NONE_AR = "لا توجد مصادر مدفوعة اختيارية لهذه المرحلة.";
export const PAID_SOURCES_REQUIRED_AR = "هذه المرحلة لا تعمل إلا بمصادر مدفوعة، فلا يمكن إيقافها. يمكنك الموافقة عليها بسعرها أو تعديل طلبك.";
export const PAID_SOURCES_OVER_CAP_AR = "تشغيل المصادر المدفوعة هنا يتجاوز الحد المسموح لحجز واحد. قلّل العدد ثم أعد المحاولة.";
/** B3: added to `notes_ar` when `pendingPaidStages(plan)` is not empty (free route empty / not proved, paid sources used). */
export const FREE_ROUTE_EMPTY_AR = "المصدر المجاني لم يُعطِ نتائج لهذا الطلب، فالخطة من مصادر مدفوعة وسعرها كما هو موضح.";
/** C3: the done card of a free-only mission that delivered short, and the prefill button beside it. No number in either. */
export const FREE_SHORT_LINE_AR = "اكتمل الجمع من المصادر المجانية وحدها بعدد أقل من المطلوب. يمكنك طلب الباقي مع تفعيل المصادر المدفوعة من الخطة الجديدة، ولن تدفع إلا على ما يُسلَّم.";
export const FREE_SHORT_BUTTON_AR = "اطلب الباقي بمصادر مدفوعة";
