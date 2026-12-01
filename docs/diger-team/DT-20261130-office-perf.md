# Office Rendering Performance

## Original frame exception

The wake/jolt animation referenced an undefined `dt`, producing `ReferenceError: dt is not defined`. The update now uses the frame's `rawDt`; frame errors retain their message and stack in the error box and are logged once per distinct error.

## Confirmed click-freeze cause

Before the interaction fix, `pickables` contained the 12 desk groups and 12 walker groups. Both hover and click called `Raycaster.intersectObjects(pickables, true)`, so each synchronous pick recursively visited the scene subtrees, including the loaded skinned models.

On the local page after all models loaded, one click passed 24 roots with recursion enabled. The scene contained 230 `SkinnedMesh` objects; that click took 121.7 ms in `intersectObjects` and made 74,867 skinned vertex-position evaluations. The card update itself took 7.9 ms. This confirms that recursive scene raycasting—not card rendering—caused the click stall.

## Interaction fix

- Each person now has one simple box hitbox on a dedicated, non-rendered layer. The hitboxes follow the active person position.
- A shared raycaster queries only those 12 boxes, with recursion disabled.
- Hover pointer moves are coalesced to at most one pick per animation frame.

## Local interaction verification

The local page used a mocked feed and loaded all 12 compressed models (2,344,583 bytes total). Synthetic pointer events clicked each person and opened the matching card:

- Click dispatch: 2.4–11.8 ms; maximum card-selection work: 10 ms.
- Pick calls: 12 simple boxes, non-recursive; maximum measured raycast: 1 ms.
- No skinned-mesh raycasts were observed during picking.
- 100 hover events over 10 seconds produced 32 picks; the page coalesced pending moves.
- No red error box or page exception occurred.

The harness blocked external requests. It recorded one `net::ERR_FAILED` console message from that block; this was not a page exception or a live-feed request.

## Performance gate and limits

The post-fix 10-second interaction run did **not** meet the frame/long-task acceptance limits: median frame interval was 416.7 ms, p95 was 2,966.5 ms, maximum was 5,483.1 ms, and 38 long tasks were observed. These measurements include rendering and cannot be attributed to the picking code, whose measured calls were at most 1 ms.

This host has a virtual Virtio display device. The test's forced SwiftShader backend and the non-forced WebGL probe (`ANGLE (Mesa, llvmpipe (LLVM 20.1.2 128 bits), OpenGL 4.5)`) both use software rendering. A hardware-accelerated client result therefore remains unverified. The CTO's matched same-environment A/B below replaces the absolute frame-time gate.

Before the hitbox fix, the separate three-minute desktop check reported a 466.7 ms median frame interval, 1,066.6 ms p95, 20 long tasks over 200 ms, and a 1,774 ms maximum. The post-fix interaction run was not a replacement three-minute desktop/mobile check; mobile emulation was not rerun.

## Validation status

- Focused office regressions: 2 files, 25 tests passed.
- Camera review regressions: 2 tests passed after each was observed failing before the fix.
- D-0274 local gates: root `npx tsc --noEmit` and `npm run agent:typecheck` passed with zero diagnostics; `npx vitest related --run` on the changed files passed with 2 files and 25 tests; `git diff --check` passed.
- Test-guard review of `tests/office-page.test.ts` and `tests/office-board.test.ts`: no violations found.
- The matched desktop A/B below did not meet the original 2x median improvement threshold; CTO D-0257 waived that bar. The camera fit passed the four viewport checks below. Final review found two Medium camera-control findings; both were fixed in a follow-up commit with RED→GREEN regressions. Two local commits exist; the final D-0274 rerun, one push, and draft PR remain pending.

## CTO matched desktop A/B — 2026-12-01

Both versions ran sequentially in one headless Chromium process using SwiftShader, the same flags, a 1440x900 viewport, the same mocked feed and request interception, 12 person clicks, and 10 seconds of hover. The baseline HTML was read from `origin/main` at `e0f06aafba7ba921874323c2257e1ec5263e6760`; each 120-second measurement started after all 12 models loaded.

| Metric | `origin/main` | Branch |
|---|---:|---:|
| Median frame interval | 516.6 ms | 466.7 ms |
| P95 frame interval | 1,183.3 ms | 1,200 ms |
| Long tasks >200 ms | 5; max 6,342 ms | 4; max 2,265 ms |
| Model response bytes | 11,551,208 | 2,344,583 |
| Time to first model ready | 12,755 ms | 9,395 ms |
| Console errors / page errors | 0 / 0 | 0 / 0 |

The branch median is only 1.107x better, below the required 2x; its P95 is slightly worse, and the long-task count is one lower. The measured click-frame intervals in person order (`elkebir` through `scout`) were:

- Main: 76.9, 166.6, 50.0, 283.4, 350.0, 483.3, 116.6, 133.3, 650.0, 150.0, 633.3, 66.7 ms.
- Branch: 609.1, 633.3, 166.7, 733.3, 583.3, 750.0, 49.9, 733.4, 616.7, 4,199.8, 50.0, 516.6 ms.

The branch P95 was 1,200 ms, so its 4,199.8 ms click-frame interval fails the click-frame criterion. All 12 branch cards opened correctly. Branch picking used 12 `BoxGeometry` hitboxes with recursion disabled; its maximum measured pick was 2.1 ms, with zero skinned-mesh raycasts or vertex queries. Main used 24 recursive group roots; its first click pick took 367.9 ms and evaluated 390,172 skinned vertices. That hitbox change is the largest isolated measured interaction gain. The branch also reduced model bytes by about 79.7% and reached its first ready model 3,360 ms sooner.

## Trace of the 4,199.8 ms click frame

One trace around the same `hazalqom` click did not reproduce the 4,199.8 ms interval: click-to-next-frame was 773.8 ms. The pointer-up handler took 20.22 ms, the only recorded DOM layout took 6.92 ms, and the next animation-frame callback (`frame`, including rendering) took 74 ms. On the GPU thread, `GLContextEGL::MakeCurrent` took 429.55 ms and 155.03 ms. No shader/program compilation or texture-upload events appeared in the interval. This points to time spent acquiring the SwiftShader GL context rather than a click-time material swap or expensive card layout. **Conclusion: the cause of the original 4.2-second stall is unclear**; this single trace did not reproduce it. No change was made from the trace.

Structural checks from the branch source: desktop pixel ratio is capped at 1.5 and mobile at 1; the key-light shadow map is 1024x1024; hidden tabs stop scheduling frames; overlay layout returns early when clean, stationary, and with no walking people; frame errors retain their message and stack in the console and error box. Shadow casting now uses explicit person tags and the named furniture allowlist (`desk`, `server-rack`, `meeting-table`, `coffee-counter`, `coffee-table`, `coffee-sofa`, `water-dispenser`, `games-sofa`, `games-table`); every other mesh is disabled by the scene policy.

The matched A/B did not meet the 2x median target, but CTO D-0257 waived that bar and ordered the trace, explicit shadow policy, mobile check, and D-0274 push gates. The click trace is recorded above; the shadow-policy regression test now passes. The initial mobile check failed, then the camera-fit follow-up passed at all four required viewports below. Final review found and fixed the pinch/wheel radius clamp and stale Overview fit; the D-0274 rerun after those fixes is recorded in Validation status. One push and draft PR remain pending. real-GPU smoothness to be confirmed by Megz on the live page

## Initial CTO branch-only mobile check — 390x844 (failed)

The emulated viewport was 390x844 at DPR 3. All 12 compressed models loaded; there were no console or page errors, the render error box stayed hidden, and the explicit shadow-policy check found no violations. However, only 9 of 12 people were inside the camera viewport at the initial overview: CTO projected to x=1.32 NDC, Code Reviewer to x=-1.18, and Provider Analyst to x=-1.16. The mobile all-12-visible acceptance therefore failed. No D-0274 checks, commit, push, or PR were made.

## CTO-ordered camera fit — 2026-12-01

The initial mobile failure was fixed by fitting the active camera and the overview home camera independently to the 12 person anchors after model loading and on resize/orientation changes. This keeps the Overview preset valid after rotating while another view is active. Pinch and wheel zoom now allow the overview's fitted radius, avoiding the old 74-unit clamp on portrait screens. All 12 model records and visible character groups loaded at each viewport. Every person center and each visible model's projected bounding box stayed within the screen frustum (NDC ±1); there were no console/page errors and the render error box stayed hidden.

An interaction follow-up selected the Dev Hall preset, resized to portrait, then selected Overview. While at the preset, the active view fit to radius 142.5155; Overview restored its independently fitted 106.4986 radius. Wheel zoom-out stayed at 106.4986 instead of snapping to 74, and zoom-in reached 94.7837. The sequence produced no browser errors.

| Viewport (DPR) | Camera radius | Maximum absolute center NDC | Centers / visible models in frame |
|---|---:|---:|---:|
| 390x844 portrait (3) | 106.4986 | 0.8924 | 12 / 12 |
| 360x740 portrait (3) | 101.3315 | 0.8922 | 12 / 12 |
| 844x390 landscape (3) | 33 | 0.8140 | 12 / 12 |
| 1440x900 desktop (1) | 33 | 0.9052 | 12 / 12 |

Desktop camera radius remains at its original 33-unit framing. One desktop center is just outside the extra 0.9-NDC padding but remains inside the viewport, and all visible character bounds remain on-screen.
