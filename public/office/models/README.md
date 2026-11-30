# models/

Real animated 3D character models for the Diger office (CC0, no attribution required).

| File | Source | Licence | Size | Clips (exact names) |
| --- | --- | --- | --- | --- |
| `alatra.glb` | Quaternius "Casual3 Male" (Ultimate Animated Characters) | CC0 | 1,068,392 B | Idle, Run, SitDown, StandUp, Walk |
| `ashraf.glb` | Quaternius "Worker Male" (Ultimate Animated Characters) | CC0 | 948,028 B | Idle, Run, SitDown, StandUp, Walk |
| `cto.glb` | Quaternius "Suit Male" (Ultimate Animated Characters) | CC0 | 1,124,916 B | Idle, Run, SitDown, StandUp, Walk |
| `fazza.glb` | Quaternius "Doctor Male Young" (Ultimate Animated Characters) | CC0 | 1,156,460 B | Idle, Run, SitDown, StandUp, Walk |
| `hagras.glb` | Quaternius "Casual Male" (Ultimate Animated Characters) | CC0 | 1,156,140 B | Idle, Run, SitDown, StandUp, Walk |
| `hazalqom.glb` | Quaternius "Casual2 Female" (Ultimate Animated Characters) | CC0 | 1,170,404 B | Idle, Run, SitDown, StandUp, Walk |
| `johnny.glb` | Quaternius "OldClassy Male" (Ultimate Animated Characters) | CC0 | 1,116,984 B | Idle, Run, SitDown, StandUp, Walk |
| `marbouha.glb` | Quaternius "Casual Female" (Ultimate Animated Characters) | CC0 | 1,163,500 B | Idle, Run, SitDown, StandUp, Walk |
| `nafady.glb` | Quaternius "Casual Bald" (Ultimate Animated Characters) | CC0 | 915,524 B | Idle, SitDown, StandUp, Walk |
| `officemanager.glb` | Quaternius "Suit Female" (Ultimate Animated Characters) | CC0 | 1,178,124 B | Idle, Run, SitDown, StandUp, Walk |
| `salem.glb` | Quaternius "Casual2 Male" (Ultimate Animated Characters) | CC0 | 986,052 B | Idle, Run, SitDown, StandUp, Walk |
| `scout.glb` | Quaternius "Casual3 Female" (Ultimate Animated Characters) | CC0 | 1,253,616 B | Idle, Run, SitDown, StandUp, Walk |

Total size: 13,238,140 B (~12.62 MB, within 15 MB budget).

Original author: Quaternius (quaternius.com). No credit needed, but deeply appreciated.

Clip mapping in the page (case-insensitive, `glbPickClip`):
- Walking → clip containing `walk` or `run`
- Sitting/working → clip containing `sit` or `type`, else `idle`
- Standing/break → clip containing `idle`

Notes:
- The office loads each file once and clones it per employee with `THREE.SkeletonUtils.clone()`, so every employee animates independently.
- If a file fails to load, the page falls back to the procedural characters with only a console warning.
