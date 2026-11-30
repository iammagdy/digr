# models/

Real animated 3D character models for the Diger office (CC0, no attribution required).

| File | Source | Licence | Size | Clips (exact names) |
| --- | --- | --- | --- | --- |
| `cto.glb` | Quaternius "Soldier Male" (Ultimate Animated Characters), via Cinevva CDN | CC0 | 1,587,008 B | Death, Defeat, Idle, Jump, PickUp, Punch, RecieveHit, Roll, Run, Run_Carry, Shoot_OneHanded, SitDown, StandUp, SwordSlash, Victory, Walk, Walk_Carry |
| `dev.glb` | Kenney "Character Employee" (Mini Arcade), via Cinevva CDN | CC0 | 216,500 B | static, idle, walk, sprint, jump, fall, crouch, sit, drive, die, pick-up, emote-yes, emote-no, holding-right, holding-left, holding-both, holding-right-shoot, holding-left-shoot, holding-both-shoot, attack-melee-right, attack-melee-left, attack-kick-right, attack-kick-left, interact-right, interact-left, wheelchair-sit, wheelchair-look-left, wheelchair-look-right, wheelchair-move-forward, wheelchair-move-back, wheelchair-move-left, wheelchair-move-right |

Original authors: Quaternius (quaternius.com) and Kenney (kenney.nl). No credit needed, but they deserve it.

Clip mapping in the page (case-insensitive, `glbPickClip`): walking → clip containing `walk` or `run`; sitting/working → clip containing `sit` or `type`, else `idle`; standing/break → clip containing `idle`.

Notes:
- The office loads each file once and clones it per employee with `THREE.SkeletonUtils.clone()`, so every employee animates independently.
- Per-employee shirt tint is applied to clothing materials only (never skin/face/head/helmet).
- If a file is deleted, the page falls back to the procedural characters with only a console warning.
