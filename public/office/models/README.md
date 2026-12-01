# Office character models

The 12 animated characters are Microsoft Rocketbox Avatar Library models (MIT). Each GLB was optimized with Meshopt geometry compression, WebP textures capped at 1024 pixels, and resampled animation before gzip packaging. The original `.glb` source files remain in this directory for provenance; the page downloads only the compressed `.glb.gz` versions.

| File | Rocketbox source | Compressed size |
| --- | --- | ---: |
| `alatra.glb.gz` | Adult Male 08 | 191,497 B |
| `ashraf.glb.gz` | Business Male 05 | 157,059 B |
| `cto.glb.gz` | Business Male 01 | 179,544 B |
| `fazza.glb.gz` | Business Male 04 | 146,579 B |
| `hagras.glb.gz` | Adult Male 02 | 189,917 B |
| `hazalqom.glb.gz` | Adult Female 04 | 232,188 B |
| `johnny.glb.gz` | Business Male 02 | 170,127 B |
| `marbouha.glb.gz` | Adult Female 01 | 223,642 B |
| `nafady.glb.gz` | Adult Male 01 | 213,094 B |
| `officemanager.glb.gz` | Business Female 01 | 193,407 B |
| `salem.glb.gz` | Adult Male 05 | 206,252 B |
| `scout.glb.gz` | Business Female 02 | 241,277 B |

Total compressed model payload: **2,344,583 B** (under the 4 MiB budget).

The page waits until the room's first render, then fetches and decompresses one model at a time. Meshopt geometry decoding uses the local `meshopt_decoder.mjs` module; its MIT license is in `meshoptimizer-LICENSE.md`. Model source: [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox), MIT license: [LICENSE.md](https://github.com/microsoft/Microsoft-Rocketbox/blob/master/LICENSE.md).

Each model is loaded once and cloned per employee with `THREE.SkeletonUtils.clone()`, so animations remain independent. Walking speed is synchronized with `timeScale = speed / 1.402`. If a model fails to load or decode, its procedural character remains visible and the failure is logged.
