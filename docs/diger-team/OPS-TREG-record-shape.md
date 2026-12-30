# OPS-TREG-record-shape (Tier A: one record is one row, never its side list)

Some tools answer ONE thing (a post, a person, a company, a brand), and that thing carries lists inside it: comments, work history, branches, colours. The reader took such a list as the rows, so a request for one record could deliver, and count, the list instead. 31 tools now declare where their record sits. Plan: `DT-20261230-linkedin-record-shape`, frozen.

## Change

- `data/treg/endpoint_metadata_overlay.json`: an optional `record_path` (`root` or a dotted path) on 31 tools. The stored catalog snapshot (`list_path`, item fields) is unchanged.
- `src/lib/treg/shapeReader.ts`: when a tool declares `record_path` (and no paging contract applies), the answer is that one record, or no row. An error answer, an empty object, or an object with fewer than three plain values is no record. The side list is never read in its place.
- `src/lib/treg/catalog.ts`: reads and checks the field.
- `src/lib/modelPlanner/` (`validate.ts`, `reader.ts`, `stageCall.ts`, `types.ts`): the plan stores `recordPath`, so the worker and the other sources of a step read the same record the sample read.
- `agent/src/engine/run.ts`: a recipe built on the record gives no row for a page with no record.
- `agent/src/tools.ts` (`collect_pages`): keeps the one record of such a tool. Every other tool behaves as before.
- The planning model is shown that record's own keys, at most 40, in both descriptions of the tool. Wrapper keys are left out only when the record is the whole answer. A tool with no declared record, or no example object at that path, keeps today's fields. The described list path is the record path, and none when the record is the whole answer.
- Both descriptions of the other 3,250 tools were byte-identical before and after (sha256 b4dcd8c87d5b9c2f676d9f58b55f87d850782c0f78a9dcfe14975b3cd61514dd and 1933c07ae3497376148879a5ecc07935029830fd817f79d38dd10d77e47515f8, computed on 09572c4a and c671d9e1).

No price, menu or price-sync revision changes.

## Customer effect

- No card price and no `/services` price moves.
- A request to one of these tools delivers one record for the call. If one of them once returned several side rows, the customer paid a share of the call per side row; now it is one record for the whole call.
- An error, empty or echo-only answer is never a charged row.
- A real record with fewer than three plain values gives 0 rows: nothing is charged.
- A plan approved before the release keeps the way it was approved: same map, same rows, same price.
- Such an old plan, edited after the release together with a new sample, can be refused (`reader_mismatch`). It is a refusal, never a charge; ask for the plan again.

## The 31 tools

| record | tools |
|---|---|
| the whole answer (`root`) | `scrapecreators.x.v1-linkedin-post`, `fetchinio.linkedin.user.profile`, `enrichlayer.school.profile`, `enrichlayer.company.profile`, `oceanio.companies.enrich`, `enrichlayer.person.profile`, `leadmagic.people.enrich`, `scrapecreators.x.v1-kwai-post`, `scrapecreators.x.v1-google-ad`, `scrapecreators.x.v1-facebook-marketplace-item` |
| `element` | `harvestapi.linkedin.user.profile`, `harvestapi.linkedin.user.profile.main`, `harvestapi.linkedin.post.get`, `harvestapi.linkedin.company.profile`, `harvestapi.linkedin.job.get` |
| `output.data` | `anyapi.linkedin.user.profile`, `anyapi.linkedin.user.profile.full`, `anyapi.tiktok_shop.creator` |
| `output.profile` | `fiber-ai.linkedin.user.profile` |
| `output.company` | `fiber-ai.linkedin.company.profile` |
| `data` | `justoneapi.x.linkedin-get-user-detail-v1`, `justoneapi.x.taobao-get-item-detail-v4` |
| `result` | `icypeas.people.enrich`, `influencersclub.creators.enrich.full` |
| `brand` | `branddev.brand.retrieve`, `branddev.brand.retrieve-by-email`, `branddev.brand.retrieve-by-isin`, `branddev.brand.retrieve-by-name`, `branddev.brand.retrieve-by-ticker`, `branddev.brand.transaction-identifier` |
| `data.itemInfo.itemStruct` | `tikhub.tiktok.video.detail` |

Not included: `scrapecreators.x.v1-amazon-shop` (its collections are part of what is asked for) and `influencersclub.creators.enrich.analytics` (its record sits in a different place for each platform).

## Rollback

- **Preferred: remove the data, keep the code.** Delete the `record_path` line of one tool, or all of them, from the overlay (and revert the tests that pin the 31). New plans read as before. Plans approved while the release was live keep reading one record.
- **Full revert of the commits.** A plan approved while the release was live stores `recordPath`; the old reader ignores it and can read the side list again, within the approved price. Ask for such plans again before they run.
