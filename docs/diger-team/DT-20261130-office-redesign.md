# DT-20261130-office-redesign: Virtual Office 3D Redesign Deployment

## Overview
Megz redesigned the virtual office into a self-contained 3D experience (Three.js r186, realistic isometric low-poly layout, autonomous behaviors, 12 desks, live status poll, and full GLB models) and ordered it deployed replacing the live page at `diger.tech/office` (decision D-0371).

## Changes
1. **Office HTML (`public/office/index.html`)**:
   - Replaced byte-for-byte with tested source `/srv/wegz/office-redesign-20261130/diger-office-redesign.html`.
   - Source SHA256: `d338f382f95f6d4592d62631ccb812603ad68ec9dce6ff20ad8381977223d7bd`.
   - Backup of previous v4.7 dark page stored at: `docs/diger-team/tasks/DT-20261130-office-redesign/office-v47-backup.html`.

2. **3D Models (`public/office/models/`)**:
   - Copied tested models directory:
     - `cto.glb` (1,587,008 B)
     - `dev.glb` (216,500 B)
     - `Textures/colormap.png` (8,706 B)
     - `README.md` (CC0 licensing & sources)

3. **Routing and Host Configuration (`next.config.mjs`)**:
   - Route `/office` rewrite preserved to `/office/index.html`.
   - Noindex headers preserved for `/office` and `/office/:path*`.
   - Preserves `#hatch_target=tv` without strip/redirect.
   - Added `Content-Type: model/gltf-binary` header for `/office/models/:path*.glb`.

4. **Live Feed Contract**:
   - Unchanged backend feed: `GET https://pfinlfaqwnytesedchik.supabase.co/storage/v1/object/public/office-status/status.json` with `cache: "no-store"`, polled every 30s (`POLL_MS = 30000`).
   - 10 feed keys mapped in `PEOPLE`: `elkebir`, `johnny`, `nafady`, `hagras`, `salem`, `alatra`, `fazza`, `ashraf`, `marbouha`, `hazalqom`.
   - `Office Manager` and `Provider Analyst` local only (`key: null`).

5. **Test Suite & Amendment**:
   - `tests/office-page.test.ts` and `tests/office-board.test.ts` updated to assert the new 3D office page specifications.
   - Amendment verification:
     - The old Arabic lead name appears strictly within `NAME_MAP` translation table (`["الكبير", "CTO"]`) and maps to `"CTO"`.
     - Every visible label for key `elkebir` is `"CTO"`.
     - Exactly 12 `PEOPLE` entries: 10 feed keys + 2 with `key: null` (`Office Manager`, `Provider Analyst`), 1 using `./models/cto.glb` and 11 using `./models/dev.glb`.
     - `public/office/index.html` remains byte-for-byte untouched.
   - `tests/office-feed-function.test.ts` and `tests/office-feed-updater.test.ts` untouched and passing (34/34).
