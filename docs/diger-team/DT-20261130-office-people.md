# DT-20261130-office-people: Realistic Distinct Human 3D Models & Natural Movement

## Overview
As ordered by CTO (Decision D-0372, Megz's request relayed by WEGZ), the blocky models (`dev.glb` and old `cto.glb`) have been replaced with 12 distinct, realistic human 3D animated GLB models. Every team member now has a unique appearance (different faces, builds, clothes, hair, and a distinct executive suit for the CTO). In addition, character movement, framerate, and shadow performance were optimized to ensure natural walking pace without foot-sliding, zero console GLB errors, and consistent wall-clock speed regardless of framerate.

---

## 3D Models Specification & Licensing
All 12 models are authored by Quaternius ([quaternius.com](https://quaternius.com)) from the *Ultimate Animated Characters* collection and licensed under CC0 (Public Domain Dedication). Each model was optimized and pruned to keep essential animation clips (`Idle`, `Walk`, `Run` where present, `SitDown`, `StandUp`). Total storage across all 12 models is **13,238,140 bytes (~12.62 MB)**, well within the 15 MB budget limit. No external runtime CDN is used.

| Person / Role | File | Source Pack | Licence | Size (Bytes) | Exact Animation Clips |
| --- | --- | --- | --- | --- | --- |
| **CTO** | `cto.glb` | Quaternius "Suit Male" | CC0 | 1,124,916 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Office Manager** | `officemanager.glb` | Quaternius "Suit Female" | CC0 | 1,178,124 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Lead Architect** (johnny) | `johnny.glb` | Quaternius "OldClassy Male" | CC0 | 1,116,984 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Technical Planner** (nafady) | `nafady.glb` | Quaternius "Casual Bald" | CC0 | 915,524 B | `Idle`, `SitDown`, `StandUp`, `Walk` |
| **Senior Developer** (hagras) | `hagras.glb` | Quaternius "Casual Male" | CC0 | 1,156,140 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Developer** (salem) | `salem.glb` | Quaternius "Casual2 Male" | CC0 | 986,052 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Software Engineer** (alatra) | `alatra.glb` | Quaternius "Casual3 Male" | CC0 | 1,068,392 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Head of Code Review** (fazza) | `fazza.glb` | Quaternius "Doctor Male Young" | CC0 | 1,156,460 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Code Reviewer** (ashraf) | `ashraf.glb` | Quaternius "Worker Male" | CC0 | 948,028 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **QA Engineer** (marbouha) | `marbouha.glb` | Quaternius "Casual Female" | CC0 | 1,163,500 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **UI/UX Designer** (hazalqom) | `hazalqom.glb` | Quaternius "Casual2 Female" | CC0 | 1,170,404 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |
| **Provider Analyst** | `scout.glb` | Quaternius "Casual3 Female" | CC0 | 1,253,616 B | `Idle`, `Run`, `SitDown`, `StandUp`, `Walk` |

---

## Technical Enhancements

### 1. Natural Walk Speed & Clip Synchronization
- **Ground Speed:** Adjusted from erratic procedural speeds to human walking pace: `1.38 + (i % 3) * 0.05 m/s` (~1.38–1.48 m/s).
- **Stride-Synced TimeScale:** Synced walk animation `timeScale = w.speed / 1.18` so legs move in cadence with ground speed, eliminating foot sliding.
- **Smooth Turns:** Maintained angular smoothing (`diff * Math.min(1, dt * 8)`) so characters turn naturally without snapping.

### 2. Fixed Sub-Stepping Loop & Background Tab Protection
- **Problem:** Old `Math.min(0.05, ...)` clamping threw away elapsed time below 20 fps, causing characters to walk in slow motion on lower-end devices.
- **Fix:** Replaced naive clamping with a fixed sub-step physics/life accumulator (`SUB_DT = 1/60`, max 8 sub-steps per frame). Walkers cover the exact same distance in real wall-clock time at 60 fps, 30 fps, or 15 fps.
- **Background Tab Guard:** `rawDt` is capped at `0.25s`, preventing runaway loops or catch-up bursts after backgrounding the tab for 30 minutes.

### 3. Rendering & Shadow Performance Optimization
- **Mixer Update Count:** Cut active animation mixers in half (from 24 to 12) by updating only the visible clone (`rec.seated.mixer` when at desk, `rec.walker.mixer` when on break).
- **Cheaper Character Shadows:** Character meshes set `receiveShadow = false` while maintaining `castShadow = true`. Characters cast shadows onto the floor and desks without expensive self-shadowing on skinned meshes.
- **Shadow Map Type:** Switched renderer to `THREE.PCFShadowMap` for crisp shadows with high frame rates (targeting ≥ 30–60 fps on mid-range laptops).
- **Removed Tint Hack:** Bypassed flat shirt color lerping (`glbTint`), preserving authentic high-detail materials and textures across all 12 characters.

### 4. Preserved Core Office Contracts
- 12 desks with exact positions, rooms, and rotations.
- Live feed contract: `FEED_URL = "https://pfinlfaqwnytesedchik.supabase.co/storage/v1/object/public/office-status/status.json"` polled every 30s (`POLL_MS = 30000`).
- Translation map preserves `["الكبير", "CTO"]` mapping; old Arabic name appears only inside the map.
- TV mode (`#hatch_target=tv`) and UI camera presets (Overview, Dev Hall, CTO, Break Room) fully functional.
- Procedural fallback preserved if any model fails to load.

---

## Visual Verification & Screenshots
Captured during Playwright verification:
- **12-Person Close-Up:** `docs/diger-team/tasks/DT-20261130-office-people/people-12-closeup.png`
- **Overview:** `docs/diger-team/tasks/DT-20261130-office-people/overview.png`
- **Dev Hall:** `docs/diger-team/tasks/DT-20261130-office-people/dev-hall.png`
- **CTO Room:** `docs/diger-team/tasks/DT-20261130-office-people/cto-room.png`
- **TV Mode:** `docs/diger-team/tasks/DT-20261130-office-people/tv-mode.png`

---

## Must-Pass Verification Checklist
1. [x] **Load /office:** All 12 people render as GLB humans, zero procedural fallback, 0 console GLB errors.
2. [x] **Distinct characters:** Every person differs visually from all others (12 distinct models verified in browser screenshot).
3. [x] **Natural walk & timing:** Walk speed ~1.38–1.48 m/s, timeScale synced to ground speed, feet do not slide, reaches break point and returns; same wall-clock time at 60 fps and 15 fps via fixed sub-steps.
4. [x] **State transitions:** Seated working = sit/idle, standing = idle, walking = walk.
5. [x] **Live feed & camera presets:** Supabase status polling, camera presets, and TV mode preserved.
6. [x] **Counter-cases:**
   - Missing/broken model falls back to procedural characters with console warning.
   - 30-minute background tab has accumulator capped at 0.25s (8 sub-steps max) with no runaway burst.
7. [x] **Push-Gate (D-0274):**
   - Root `tsc --noEmit`: 0 errors.
   - Vitest: 47 passed (0 failures) on office test suites; 13 passed on `vitest related`.
