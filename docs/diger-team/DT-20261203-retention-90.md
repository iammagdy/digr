# DT-20261203-retention-90

## Why
Decision D-0403 (Megz 2026-12-03): unify file retention wording to 90 days across Terms, Privacy, and Help to match the dashboard («طلباتي») and delivery e-mail templates.

## What changed
- `src/lib/legalText.ts`: updated Terms §6 («٦. إنهاء الحساب والاحتفاظ بالملفات») and Privacy («مدة الاحتفاظ بالبيانات») first sentence to state 90-day result file availability and possible deletion after 90 days, keeping the 30-day account-deletion grace and financial-records sentences verbatim.
- `src/lib/helpContent.ts`: updated Help («كيف أستلم ملفاتي؟») with the identical 90-day retention sentence.
- `tests/dt-20261121-audit-fx06-07.test.ts`: updated the retention wording pin to the 90-day sentence and asserted Terms, Privacy, and Help all contain «٩٠ يومًا» and none contains «دون مدة انتهاء محددة».
