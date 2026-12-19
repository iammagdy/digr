# DT-20261219-np14-unconfirmed-no-charge: no charge for delivered rows our own checks mark unconfirmed

Decision: D-0661 (Wegz for Megz). Plan: Lead Architect VERIFY.md + STEPS.md (sha fc43975a…). HoCR Gate 1 r1 GREEN (0 P0 / 0 P1 / 4 P2).

## What the customer sees

| | Before (main) | After (NP-14) |
|---|---|---|
| Live R3c: Fedora Project (identity not confirmed) + Paul Mellors («صانع قرار: لا») | 2 rows charged: 417 of the 480 hold, 63 returned | 0 charged, the whole 480 returned |
| The file | both rows, with their notes | the same file, the same bytes |
| The chat line | none about these rows | «لم يُحتسب عليك عنصران لأن فحوصنا لم تؤكد مطابقتهما لطلبك (هوية شركة غير مؤكدة أو شخص ليس صانع قرار)، وهما باقيان في الملف دون مقابل.» |
| Release reason when nothing is billable | (D-0117 sentence only) | «لم تؤكد فحوصنا مطابقة ما سُلّم لطلبك (هوية الشركة أو صفة صانع القرار)، فلم يُخصم شيء، ورجع الحجز لمحفظتك كاملًا.» |
| A clean company with a clean decision maker | charged | charged exactly as before (manifest byte-identical) |

## The signals (all already shown in the file)

1. Company identity not confirmed: `companyQuality.ts` report `uncertain` («الهوية غير مؤكدة…» in «ملاحظات التحقق»).
2. Company stored as a possible branch or copy: `_company_uncertain = "yes"` (`runMission.ts` dedupeCompanyStages).
3. A person whose «صانع قرار» cell is «لا» on a decision-maker ask (`role_preference.role = "manager"`).
4. Every delivered row under an unconfirmed row (the people of an unconfirmed company).

Each row is counted once. A person without the asked contact (D-0117) is still not charged, as before.

## How (the only money change)

`buildMissionFiles` adds an optional `unconfirmed: { idColumn, ids }` to a sheet's billing layout (only when there are ids) → `readDeliveredWorkbook` marks those rows by their «المعرّف» cell (any malformed binding = mismatch = the delivery is refused whole) → `unbilledRowsOf` → `billedUnits` (unchanged) → `billable_units` → the unchanged SQL settlement. The trial sample proof skips the unconfirmed ids.

## Boundary

- No change to the unit price, the hold margin (×1.15), `billedUnits`, any SQL function, any migration, or the D-0117 rule (an unverified e-mail still counts).
- It can only LOWER the billable count. HoCR's 205-scenario probe on the real plan found 0 charge-more.
- **OPTION B (parked for Megz, not built):** skipping a person only because the e-mail status is «غير موثّق لهذه الشركة» (`other_company`). That would reverse D-0117 and needs Megz's decision.

## Known limits

- **«صانع قرار: لا» breadth (P2-2):** the marker comes from `titleTierOf(title, "manager")`, so «Partner», «Managing Partner», «Board Member» and an empty title also read «لا» and are not charged. This only lowers the charge and matches what the file shows. A tier tweak is logged as NP-16; no tier change here.
- **Trial proof (P2-3):** if a cleaned layout id ever differs from the stored item id, the sample proof is null and no continuation is offered (lost upsell, never a charge).
- **Continuation (P2-4):** an unconfirmed company outside `sample_keys` can be delivered again in a continuation; it is flagged again, and the total stays capped at the full price.
- **Stage caps (note):** on the per-stage path, the split of the line between "unconfirmed" and "no e-mail" is approximate (`min(unconfirmed, reduced)`), but the total always equals what was not charged.
- **Past charges:** the 417 already charged on R3c is not touched by this code.

## Tests

`tests/np14-unconfirmed-no-charge.test.ts`, including the real stored R3c plan (`tests/fixtures/np14-r3c-plan.json`): main 417 → NP-14 0, release 480. Mutants: 15/15 killed, including 3 that would charge more than main.

`tests/stage3-planning-wiring.test.ts` and `tests/stage3-engine-attempts.test.ts`: their fake world lists an «Engineer» as the fifth company's second decision maker. That row now reads «صانع قرار: لا» and is not charged, so the expected charge is 5 companies + 9 people by the stage weights (973, was 1069), and the NP-14 line is asserted.
