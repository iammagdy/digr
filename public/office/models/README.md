# models/

Real animated 3D human character models for the Diger office from the Microsoft Rocketbox Avatar Library (MIT licence).

| File | Source | Licence | Size | Clips (exact names) |
| --- | --- | --- | --- | --- |
| `alatra.glb` | Microsoft Rocketbox Adult Male 08 | MIT | 920,428 B | Idle, Walk, Sit |
| `ashraf.glb` | Microsoft Rocketbox Business Male 05 | MIT | 821,860 B | Idle, Walk, Sit |
| `cto.glb` | Microsoft Rocketbox Business Male 01 | MIT | 949,872 B | Idle, Walk, Sit |
| `fazza.glb` | Microsoft Rocketbox Business Male 04 | MIT | 820,320 B | Idle, Walk, Sit |
| `hagras.glb` | Microsoft Rocketbox Adult Male 02 | MIT | 966,496 B | Idle, Walk, Sit |
| `hazalqom.glb` | Microsoft Rocketbox Adult Female 04 | MIT | 1,094,204 B | Idle, Walk, Sit |
| `johnny.glb` | Microsoft Rocketbox Business Male 02 | MIT | 894,300 B | Idle, Walk, Sit |
| `marbouha.glb` | Microsoft Rocketbox Adult Female 01 | MIT | 1,034,000 B | Idle, Walk, Sit |
| `nafady.glb` | Microsoft Rocketbox Adult Male 01 | MIT | 951,208 B | Idle, Walk, Sit |
| `officemanager.glb` | Microsoft Rocketbox Business Female 01 | MIT | 1,038,096 B | Idle, Walk, Sit |
| `salem.glb` | Microsoft Rocketbox Adult Male 05 | MIT | 959,524 B | Idle, Walk, Sit |
| `scout.glb` | Microsoft Rocketbox Business Female 02 | MIT | 1,100,900 B | Idle, Walk, Sit |

Total size: 11,551,208 B (~11.02 MB, well within 25 MB budget).

Original author: Microsoft Corporation (https://github.com/microsoft/Microsoft-Rocketbox).
Licence: MIT License (see https://github.com/microsoft/Microsoft-Rocketbox/blob/master/LICENSE.md).

Clip mapping in the page (case-insensitive, `glbPickClip`):
- Walking → clip containing `walk` or `run` (`Walk`)
- Sitting/working → clip containing `sit` or `type`, else `idle` (`Sit`)
- Standing/break → clip containing `idle` (`Idle`)

Notes:
- The office loads each file once and clones it per employee with `THREE.SkeletonUtils.clone()`, so every employee animates independently.
- Natural human walk speed is synchronized with `timeScale = speed / 1.402` so feet do not slide on ground.
- Realistic skin and textures are preserved under sRGB office lighting.
- If a file fails to load, the page falls back to procedural characters with only a console warning.
