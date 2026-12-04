/**
 * THE PAID SOURCES COPY (DT-20261204-free-route-price A5 + C; UI/UX Designer approves the wording; each passes `checkCustomerText`, no «صف», the generic noun «عنصر», DIGER-TRUTH §6). Strings only and NO
 * imports, so a "use client" component can import them without pulling the planning modules into the browser bundle (tests/golden-quote-parity.test.ts A1). `plan.ts` re-exports them.
 */
export const PAID_SOURCES_LABEL_AR = "استخدام مصادر مدفوعة أيضًا لهذه المرحلة (تزيد العناصر المتاحة، ويدخل في السعر)";
export const PAID_SOURCES_NONE_AR = "لا توجد مصادر مدفوعة اختيارية لهذه المرحلة.";
export const PAID_SOURCES_REQUIRED_AR = "هذه المرحلة لا تعمل إلا بمصادر مدفوعة، فلا يمكن إيقافها. يمكنك الموافقة عليها بسعرها أو تعديل طلبك.";
export const PAID_SOURCES_OVER_CAP_AR = "تشغيل المصادر المدفوعة هنا يتجاوز الحد المسموح لحجز واحد. قلّل العدد ثم أعد المحاولة.";
/** D-0458 note, cause «cost_unproven»: the stage's own documented-free tool charged money on its measured page, or a zero charge is not proved. */
export const FREE_ROUTE_COST_UNPROVEN_AR = "لم نتأكد أن استخدام المصدر مجاني لهذا الطلب.";
/** D-0458 note, cause «free_empty»: a documented-free option of the step was probed and answered with 0 items. */
export const FREE_ROUTE_EMPTY_AR = "المصدر المجاني لم يُرجع نتائج لهذا الطلب.";
/** C3: the done card of a free-only mission that delivered short, and the prefill button beside it. No number in either. */
export const FREE_SHORT_LINE_AR = "المصادر المجانية وفّرت جزءًا من المطلوب. بعد اعتماد الخطة الجديدة، تدفع فقط مقابل ما يصلك.";
export const FREE_SHORT_BUTTON_AR = "جهّز طلب الباقي بمصادر مدفوعة";
