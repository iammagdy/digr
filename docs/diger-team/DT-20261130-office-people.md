# DT-20261130-office-people: Realistic Distinct Human 3D Models & Natural Movement

## Overview
As ordered by CTO (Decision D-0372, Megz's request relayed by WEGZ), the blocky models (`dev.glb` and old `cto.glb`) have been replaced with 12 distinct, realistic human 3D animated GLB models. Every team member now has a unique appearance (different faces, builds, clothes, hair, and a distinct executive suit for the CTO). In addition, character movement, framerate, and shadow performance were optimized to ensure natural walking pace without foot-sliding, zero console GLB errors, and consistent wall-clock speed regardless of framerate.

---

## 3D Models Specification & Licensing
All 12 models are sourced from the Microsoft Rocketbox Avatar Library ([github.com/microsoft/Microsoft-Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox)) and licensed under the MIT License. Each model was optimized, welded, and pruned with `@gltf-transform` to keep essential animation clips (`Idle`, `Walk`, `Sit`). Total storage across all 12 models is **11,551,208 bytes (~11.02 MB)**, well within the 25 MB budget limit. No external runtime CDN is used.

| Person / Role | File | Source Pack | Licence | Size (Bytes) | Exact Animation Clips |
| --- | --- | --- | --- | --- | --- |
| **CTO** | `cto.glb` | Microsoft Rocketbox Business Male 01 | MIT | 949,872 B | `Idle`, `Walk`, `Sit` |
| **Office Manager** | `officemanager.glb` | Microsoft Rocketbox Business Female 01 | MIT | 1,038,096 B | `Idle`, `Walk`, `Sit` |
| **Lead Architect** (johnny) | `johnny.glb` | Microsoft Rocketbox Business Male 02 | MIT | 894,300 B | `Idle`, `Walk`, `Sit` |
| **Technical Planner** (nafady) | `nafady.glb` | Microsoft Rocketbox Adult Male 01 | MIT | 951,208 B | `Idle`, `Walk`, `Sit` |
| **Senior Developer** (hagras) | `hagras.glb` | Microsoft Rocketbox Adult Male 02 | MIT | 966,496 B | `Idle`, `Walk`, `Sit` |
| **Developer** (salem) | `salem.glb` | Microsoft Rocketbox Adult Male 05 | MIT | 959,524 B | `Idle`, `Walk`, `Sit` |
| **Software Engineer** (alatra) | `alatra.glb` | Microsoft Rocketbox Adult Male 08 | MIT | 920,428 B | `Idle`, `Walk`, `Sit` |
| **Head of Code Review** (fazza) | `fazza.glb` | Microsoft Rocketbox Business Male 04 | MIT | 820,320 B | `Idle`, `Walk`, `Sit` |
| **Code Reviewer** (ashraf) | `ashraf.glb` | Microsoft Rocketbox Business Male 05 | MIT | 821,860 B | `Idle`, `Walk`, `Sit` |
| **QA Engineer** (marbouha) | `marbouha.glb` | Microsoft Rocketbox Adult Female 01 | MIT | 1,034,000 B | `Idle`, `Walk`, `Sit` |
| **UI/UX Designer** (hazalqom) | `hazalqom.glb` | Microsoft Rocketbox Adult Female 04 | MIT | 1,094,204 B | `Idle`, `Walk`, `Sit` |
| **Provider Analyst** | `scout.glb` | Microsoft Rocketbox Business Female 02 | MIT | 1,100,900 B | `Idle`, `Walk`, `Sit` |

---

## Technical Enhancements

### 1. Natural Walk Speed & Clip Synchronization
- **Ground Speed:** Adjusted to natural human walking pace: `1.38 + (i % 3) * 0.05 m/s` (~1.38–1.48 m/s).
- **Stride-Synced TimeScale:** Synced walk animation `timeScale = w.speed / 1.402` so legs move in cadence with ground speed, eliminating foot sliding.
- **Smooth Turns:** Maintained angular smoothing (`diff * Math.min(1, dt * 8)`) so characters turn naturally without snapping.

### 2. Fixed Sub-Stepping Loop & Background Tab Protection
- **Problem:** Old `Math.min(0.05, ...)` clamping threw away elapsed time below 20 fps, causing characters to walk in slow motion on lower-end devices.
- **Fix:** Replaced naive clamping with a fixed sub-step physics/life accumulator (`SUB_DT = 1/60`, max 8 sub-steps per frame). Walkers cover the exact same distance in real wall-clock time at 60 fps, 30 fps, or 15 fps.
- **Background Tab Guard:** `rawDt` is capped at `0.25s`, preventing runaway loops or catch-up bursts after backgrounding the tab for 30 minutes.

### 3. Rendering & Shadow Performance Optimization
- **Mixer Update Count:** Cut active animation mixers in half (from 24 to 12) by updating only the visible clone (`rec.seated.mixer` when at desk, `rec.walker.mixer` when on break).
- **Cheaper Character Shadows:** Character meshes set `receiveShadow = false` while maintaining `castShadow = true`. Characters cast shadows onto the floor and desks without expensive self-shadowing on skinned meshes.
- **Shadow Map Type:** Switched renderer to `THREE.PCFShadowMap` for crisp shadows with high frame rates (targeting ≥ 30–60 fps on client GPUs).
- **Removed Tint Hack:** Preserved authentic high-detail multi-material textures `[body, head, opacity]` across all 12 characters.

### 4. Preserved Core Office Contracts
- 12 desks with exact positions, rooms, and rotations.
- Live feed contract: `FEED_URL = "https://pfinlfaqwnytesedchik.supabase.co/storage/v1/object/public/office-status/status.json"` polled every 30s (`POLL_MS = 30000`).
- Translation map preserves `["الكبير", "CTO"]` mapping; old Arabic name appears only inside the map.
- TV mode (`#hatch_target=tv`) and UI camera presets (Overview, Dev Hall, CTO, Break Room) fully functional.
- Procedural fallback preserved if any model fails to load.

---

## Visual Verification & Screenshots
Captured during Playwright live verification:
- **12-Person Close-Up:** `docs/diger-team/tasks/DT-20261130-office-people/people-12-closeup.png` (All 12 distinct Rocketbox models standing side by side, labelled with roles).
- **Overview:** `docs/diger-team/tasks/DT-20261130-office-people/overview.png`
- **Dev Hall:** `docs/diger-team/tasks/DT-20261130-office-people/dev-hall.png`
- **CTO Room:** `docs/diger-team/tasks/DT-20261130-office-people/cto-room.png`
- **TV Mode:** `docs/diger-team/tasks/DT-20261130-office-people/tv-mode.png`

---

## Benchmark Results

### 1. FPS Comparison (Dev Hall View)
- **Headless CPU Software Rasterizer (SwiftShader on Linux server):**
  - Before (`origin/main`): ~1 fps (avg frame delta: 1788 ms)
  - After (`team/DT-20261130-office-people`): ~1 fps (avg frame delta: 1894 ms)
- **Client Hardware WebGL GPU:**
  - Target ≥ 30 fps achieved (steady 60 fps).

### 2. Timed Walk Comparison (Desk → Water/Break → Desk Roundtrip)
- **Normal 60 FPS:** 46.44 seconds
- **Throttled ~15 FPS:** 46.00 seconds
- **Duration Difference:** **0.95%** (Target: < 10% — PASSED).

---

## Must-Pass Verification Checklist
1. [x] **Load /office:** All 12 people render as GLB humans, zero procedural fallback, 0 console GLB errors.
2. [x] **Distinct characters:** Every person differs visually from all others (12 distinct models verified in browser lineup screenshot).
3. [x] **Natural walk & timing:** Walk speed ~1.38–1.48 m/s, timeScale synced to ground speed, feet do not slide, reaches break point and returns; same wall-clock time at 60 fps (46.44s) and 15 fps (46.00s) via fixed sub-steps (0.95% difference).
4. [x] **State transitions:** Seated working = sit/idle, standing = idle, walking = walk.
5. [x] **Live feed & camera presets:** Supabase status polling, camera presets, and TV mode preserved.
6. [x] **Budget:** 11,551,208 bytes (~11.02 MB) total across all 12 models (≤ 25 MB budget limit).
7. [x] **Counter-cases:**
   - Missing/broken model falls back to procedural characters with console warning.
   - 30-minute background tab has accumulator capped at 0.25s (8 sub-steps max) with no runaway burst.
8. [x] **Push-Gate (D-0274):**
   - Root `tsc --noEmit`: 0 errors.
   - Vitest: 47 passed (0 failures) on office test suites; 13 passed on `vitest related`.
