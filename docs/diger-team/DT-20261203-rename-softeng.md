# Rename Software Engineer in Live Office Feed (DT-20261203-rename-softeng)

Task: `DT-20261203-rename-softeng` (D-0410, non-money).
Branch: `team/DT-20261203-rename-softeng` from `origin/main`.
Implementer: Software Engineer (FAWAALY-3).

## Summary of Changes

1. `scripts/office-feed-updater.mjs`:
   - Updated `BOT_ARABIC_NAMES.alatra` from `"العترة"` to `"Software Engineer"`.
   - Updated `BOT_ROLES.alatra` from `"المنفّذ التالت"` to `"مهندس البرمجيات"`.
   - Preserved the internal feed key `"alatra"`, all other bot names/roles byte-identically, JSONL filenames, and model filenames (D-0266).
2. `tests/office-feed-updater.test.ts`:
   - Pinned `BOT_ARABIC_NAMES.alatra === "Software Engineer"`, `feed.bots.alatra.bot === "alatra"` and `feed.bots.alatra.role === "مهندس البرمجيات"` (a feed bot entry has no `name` field: the display name is read from `BOT_ARABIC_NAMES`).
