# DT-20261229: the nightly price check reads tools TREG publishes under another name

- Our ids never change (catalog, overlay, breaker, stored plans).
- A tool is read under our id first. Another name counts only if it comes from the general `.x.` rule (our `.x.` marker is not part of TREG's name) or from a declared pair in `data/treg/published_names.json`, AND it has the same provider, method and path.
- Any other name is reported as `renamed: old -> new, needs review`. It is never accepted and never counted as gone.
- A price read under a published name is report only (`held/published_name`): `--apply` never writes it.
- The report states coverage (checked, read, NOT READ) and lists every dearer price.
- It names the tools that answer but are marked `retired` by TREG, and counts the ids that answer under our own id with another path. Both are report only.
- No hand-run `--apply` until REV17 and REV18 are merged. After that its output is a draft only, never merged as is: leave out rows where `usd_default` equals our price, add `sinceRev` = the new revision to every changed price, then a normal price order with Gate 1 and Gate 2.
- To accept a new rename: add the pair to `data/treg/published_names.json` in a reviewed PR.
