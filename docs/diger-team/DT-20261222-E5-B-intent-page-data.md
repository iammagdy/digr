# E5 · PR-B · the frozen buying-intent page data

- **Task:** `DT-20261220-sec-seo-audit` (E5 buying-intent pages) · PR-B · content and page metadata
- **Order:** `O-E5-B-CODE` (`commander/tasks/DT-20261220-sec-seo-audit/order-E5-B-code-SD.md`)
- **Branch:** `diger/DT-20261222-E5-B`
- **Copy (the only text source):** `designer/work/DT-20261222-E5-pages/COPY.md` **r4** (Megz D-0758 + D-0761)
- **Plan:** `architect2/work/DT-20261222-E5-pages/BUILD-PLAN.md` section B (B0–B2) · **CR Gate 1:** `bughunter2/.../G1-r1.md`

## What this PR holds

The ten approved E5 pages as **data**, with no route and no live page:

| Key | Path | Kind | Calculator row · count |
|---|---|---|---|
| H | `/data/egypt-companies` | hub | companies · ١٠ |
| S1 | `/data/egypt-contractors` | sector | companies · ٥٠ |
| S2 | `/data/cairo-restaurants` | sector | places · ١٠ |
| S3 | `/data/egypt-real-estate` | sector | companies · ٢٠ |
| S4 | `/data/egypt-textile-manufacturers` | sector | companies · ٢٥ |
| S5 | `/data/egypt-marketing-agencies` | sector | companies · ١٥ |
| L | `/use-cases/b2b-leads` | leads | companies · ٣٠ |
| G2 | `/guides/workbook-or-csv` | guide | places · ٢٠ |
| G4 | `/guides/company-or-contact` | guide | companies · ١٠ |
| O | `/about` | about | companies · ١٠ |

## Files

- `src/lib/intentPages.ts` (**new**) — `INTENT_PAGES` in the approved table order, `intentByPath(path)` by exact full path,
  and the shared copy of the copy (the four sector lines, the shared CTA block, the shared four questions).
- `src/lib/seoMetadata.ts` — **only** `intentSeoMeta(page)` added, beside the existing helpers. `fixedCopy`,
  `platformSeoMeta` and `segmentSeoMeta` are untouched.
- `tests/e5-content.test.ts` (**new**) — the independent assertions of the copy (r4).
- `docs/diger-team/DT-20261222-E5-B-intent-page-data.md` (this note).

## The three rules of the data

1. **No point amount is written anywhere.** The example quantity is literal («حتى ١٠ شركات»); the points number is a
   build-time calculator result, so the sentence around it is stored as two immutable fragments
   (`example.priceBefore` / `example.priceAfter`) with the slot in the middle. The test rejects any digit before
   «نقطة» in the source or in the data, and proves the detector on a sample built at runtime.
2. **The r4 wording, not the r3 wording.** The three retired claims («جمع ولا خصم»، «وبتشوف النتيجة قبل»، «بتقولك أنهي
   حقل») must not appear in the source; the test fails if they do. The r4 replacements are on the page: the CTA line on
   the nine pages that carry it, the collecting answer on the hub and the five sectors, the hub field line.
3. **Real destinations only.** Every link is a real path with a visible label. The hub summarizes its five sectors by
   reference to the sector records (the label is the sector's own visible line), never by copying a string.

## What this PR does NOT do

No route, no page, no layout, no middleware, no `publicPaths` (that is PR-A, Lead Architect), no calculator binding
(that is PR-D, Lead Architect), no sitemap, no footer, no home change, no price, no EGP, no publish. The module imports
nothing from the admin area, the catalog or the calculator. The pages stay unreachable until PR-E ships the routes.

## Gates run on this branch

`flock /srv/diger-team/shared/heavy.lock npx tsc --noEmit` · `npm run agent:typecheck` ·
`npx vitest run --maxWorkers=2 tests/e5-content.test.ts` · the design-guard suites · `vitest related` on the changed
paths. No merge: the PR stays a draft until the CTO clears it.
