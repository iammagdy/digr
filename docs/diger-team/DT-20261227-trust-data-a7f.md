# DT-20261227-trust-data A7f: two items on one page are two items

## Problem

The identity of a non-platform link was its host and path only. Some sites use one path for every item and name the item in the query, so a "no repeats" mission excluded every item of such a site, including items the customer never received.

## Rule

Two links on one path are different items only when both carry the naming parameter with different values. No parameter, site or provider is known by name. One source file: `src/lib/agentMission/priorDelivery.ts`.

1. **Stored keys of a row:** `id:<id>`, plus from its first usable link: the platform item rule alone; or, when a query value is the row's own id (or ends with it after a mark that is no letter or digit), `<host+path>?<that parameter>`; else `<host+path>` as before.
2. **Lookup:** a row is excluded when its id, one of its keys, its path or any one of its parameters is stored, or when an earlier item on this path is named by a parameter this link does not carry.
3. **Snapshot:** inside one mission, a site root is dropped when another row of that mission proves by its own id that the site is a catalogue. A row that would lose every key keeps them all.
4. **Sample proof:** none when two rows of one page cannot be told apart by rule 2 (every naming parameter must be on every other row of that page, with another value).

Unchanged: `canonicalLinkOf`, `urlIdentity.ts`, the golden fixture, snapshot `v: 1`, limits, prices, points.

## Tests

`tests/dt-20261227-trust-data-a7f.test.ts`, offline, synthetic rows:

- Repeats stay excluded (the Gate 1 cases, both directions where the path names the item), through `ingestRows` with two missions.
- New items are delivered: another place of one catalogue site; a new place with the site root beside a catalogue row; two ids that share only `lang=ar`.
- Stored key forms, an old v1 snapshot, 8 missions of 5,000 rows with 3 parameters per link.
- Sample proof: allowed for two places of one site; refused when two rows cannot be told apart.

## Accepted residuals (P2)

- A one-row earlier delivery whose only link is a catalogue root: a later item with that root stays excluded (as before).
- Items with no id in the link, one path, different queries: the second is excluded (as before).
- A short id equal to a position parameter, and a homepage on a hosting domain: delivered again, where the old code excluded it. No such row was found in the saved catalog.
- A root link that carries a query without the row's id (for example `maps.google.com/?cid=…`), delivered beside a catalogue row: its root key is dropped, so the same link under another id is delivered again (the old code excluded it). The same id is still excluded.
- A row whose id sits in two parameters stores both, so it holds three keys, not two.
- Continuation from a proof does not drop catalogue roots (as before).
- In-mission dedupe of `?reference=7/8` (`ingest.ts`): separate task.

## Deploy check

CTO runs, read-only, right before the agent deploy and before any rollback: samples bound without a receipt = 0. Not 0 means wait.

## Rollback

Revert the commit and redeploy the agent, after the same check. No data step. Old snapshots stay valid. After a rollback the old code matches new snapshots by id, not by the new link keys.
