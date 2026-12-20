# OPS-TREG-cloro-reprice (Tier A, provider price update, D-0648)

TREG removed Cloro's +2-credit sync surcharge (source: https://cloro.com/docs/guides/providers.md "There is no sync surcharge";
report `/srv/diger-team/shared/provider-updates/reports/treg-cloro-sync-surcharge-removed-20261220.md`). 1 credit = 0.0004 USD.

Change: `data/treg/price_sync.json` revision 10 → 11 with five `sinceRev: 11` entries, and `src/lib/treg/priceRev.ts`
`CATALOG_PRICE_REV` 10 → 11 plus the matching `PRICE_SYNC_SHA256` pin. No change to the pricing formula, margins, points
policy, holds logic, SQL, migrations or any other entry.

## The 9 tools in the report

| TREG id | TREG old → new (credits / USD) | Our declared cost old → new (USD) | In our catalog |
|---|---|---|---|
| `cloro.ai-search.chatgpt.scrape` | 7 → 5 / 0.0028 → 0.0020 | 0.0036 → 0.0028 (9 → 7 credits: base + our declared shopping add-on of 2) | yes, repriced |
| `cloro.ai-search.gemini.scrape` | 6 → 4 / 0.0024 → 0.0016 | 0.0024 → 0.0016 | yes, repriced |
| `cloro.google.serp.ai_mode` | 6 → 4 / 0.0024 → 0.0016 | 0.0024 → 0.0016 | yes, repriced |
| `cloro.google.serp.news` | 5 → 3 / 0.0020 → 0.0012 | 0.0020 → 0.0012 | yes, repriced |
| `cloro.google.serp.organic` | 5 → 3 / 0.0020 → 0.0012 | 0.0028 → 0.0020 (7 → 5 credits: base + our declared AI Overview add-on of 2) | yes, repriced |
| `cloro.ai-search.chatgpt.shopping` | 9 → 7 / 0.0036 → 0.0028 | — | no (not sold; nothing to change) |
| `cloro.ai-search.meta_ai.scrape` | 6 → 4 / 0.0024 → 0.0016 | — | no |
| `cloro.bing.serp.ai_mode` | 6 → 4 / 0.0024 → 0.0016 | — | no |
| `cloro.bing.serp.organic` | 5 → 3 / 0.0020 → 0.0012 | — | no |

The two TREG router ids `treg.ai-search.chatgpt.scrape` (0.0028 → 0.0020) and `treg.ai-search.gemini.scrape`
(0.0024 → 0.0016) are not in our catalog or code either (grep over `data/`, `src/`, `agent/src/`: 0 hits).
Every repriced id drops by exactly 2 credits (0.0008 USD) and keeps the add-on it was declared with.

## Customer quote stays above cost (unchanged formula)

`unitPricePointsFromCost(usd)` = usd × 5500 points; 1 point = 0.1 / 55 USD.

| id | new cost (USD) | points per call | customer USD per call | ≥ cost |
|---|---|---|---|---|
| `cloro.ai-search.chatgpt.scrape` | 0.0028 | 15.4 (was 19.8 at 0.0036) | 15.4 × 0.1/55 = 0.028 | yes (10×) |
| `cloro.ai-search.gemini.scrape` | 0.0016 | 8.8 (was 13.2 at 0.0024) | 8.8 × 0.1/55 = 0.016 | yes (10×) |

## Must-pass (`tests/ops-treg-cloro-reprice.test.ts`)

- Revision 11 in both pins; exactly the five ids above carry `sinceRev: 11`, each `{ unit: "call", usd: new }`.
- Each of the five: the snapshot keeps the old price, the loaded catalog and the gateway estimate return the new price, a 2-credit drop.
- Each of the five: the customer charge for one call is at least its new cost; the chatgpt/gemini math above.
- Counter-cases: `limadata.google.serp.organic` (non-Cloro, 0.002) and `cloro.ai-search.perplexity.answer` (Cloro, untouched, 0.0024) keep their exact old price.
- A card priced under revision 10 that reads a repriced id is re-quoted; one that reads none is not; a revision-11 card is not.

Pin fixtures: only the revision stamp and SHA pin moved (skill price-revision-pin-updates); see the gate counts in the PR.
