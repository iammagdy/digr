# DT-20261203-catalog-batch1

## Why
Decision D-0407 (Megz 2026-12-03, Batch 1 from `/srv/diger-team/shared/handoff/DT-20261203-catalog-all/INVENTORY-v1.md` Appendix A): expose the 3 sellable-not-listed public Facebook page endpoints (events, photos, reels) that were hidden under `cls: "own"`. Metadata-only, non-money change; prices and own-account/write endpoints remain unchanged.

## What changed
- `scripts/catalog/classification.json`: updated `cls` (`own` → `read`), `group`, and `nameAr` on the 3 existing `facebook` rows (`page.events`, `page.photos`, `page.reels`).
- `scripts/catalog/explanations.json`: added customer-facing Arabic explanations for the 3 new `facebook|<nameAr>` entries.
- `tests/fx-cat-ph3-services-redesign.test.tsx`: updated pinned service/card count `999` → `1002`.
- `tests/treg-company-admission.test.ts`: updated pinned service count `999` → `1002`.
