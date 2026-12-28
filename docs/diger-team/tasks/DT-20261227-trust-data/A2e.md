# DT-20261227-trust-data / A2e

Task: A2e-GO (D-0886). Freeze A2e-FROZEN sha 89e256e2 wins over PLAN-A2e sha da361ffe. Errata A2e-CTO-ERRATA sha ac537962. Gate 1 G1-A2e-r1 sha 09bec4e7. Branch `team/DT-20261227-trust-data-a2e` from A2a `e0c8e596`. Local only. Not pushed. No pull request.

A held row is billed only after its own yes. The stored row keeps the language tag and the reply flag the body check reads, even when they are not columns of the file. A carried row with an open body question stays out of the topic rule. A carried row past the room stays pending. An incoming held row past the room is still `target_reached`. Children stay raw. `tests/dt-20261227-trust-b2.test.ts` is unchanged.

## Known limits

- P2-1 wording: never above `planned_rows`; never a row without its own yes. A plain row can take the place of a skipped held row in one call through its own topic yes.
- P2-2: a carried row that already passed the body check and waits only for the topic review is asked the body question again on every carry round. That spends review budget only. Accepted. Not a defect to fix here.
- P2-3: `room − fresh.length` counts plain rows before their topic verdict. When those plain rows later fail the topic check, incoming held rows already past the room are excluded `target_reached`. That lowers delivery only. A5 candidate. Not fixed in this slice.
- Rows already stored pending before this change have no tag on the row. They behave as the A2a base. No backfill.
