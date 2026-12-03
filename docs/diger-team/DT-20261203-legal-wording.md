# DT-20261203-legal-wording

## Why
Decision D-0406 (CTO 2026-12-03, preliminary legal wording per Megz morning direction): clarify the 15% temporary hold and 24-hour full hold return for stuck tasks, remove « في الكود» from Refunds §2, and add preliminary cash-refund policy (§4) to Refunds while renumbering inquiries to §5. No commercial register or tax numbers added (D-0405); minimum-charge sentences left unchanged.

## What changed
- `src/lib/legalText.ts`:
  - Terms §3: updated the temporary hold sentence to state the 15% reserve on the requested count estimate, charging only for delivered results, and returning the full hold within 24 hours if stuck; appended the cash-refund policy reference sentence.
  - Refunds §2: removed « في الكود» from the third bullet.
  - Refunds §3: replaced the two hold bullets with the unified 15% hold and 24-hour stuck-task return wording, keeping the minimum-charge bullet unchanged.
  - Refunds §4–§5: inserted «٤. استرداد الرصيد نقدًا» (14-day window, same InstaPay account within 7 business days, exclusions, 7-day mismatch review, deletion rule) and renumbered «٥. الاستفسارات ومراجعة الرصيد».
- `tests/dt-20261121-audit-fx06-07.test.ts`: updated Terms §3 and Refunds wording pins and added D-0406 assertions for «١٥٪», «خلال ٢٤ ساعة», «١٤ يومًا», «٧ أيام عمل», and 5 Refunds sections.
