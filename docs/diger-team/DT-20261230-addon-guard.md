# DT-20261230-addon-guard

A card no longer holds points for a step the gateway will refuse.

## What changes for the customer

- A list longer than one call of the tool takes: the card is planned at what one call takes, says how many of the items it covers, and keeps one short reason when the customer asked for more. It runs and delivers that number.
- A count edit on such a card never goes above that number.
- A card stored earlier whose every call would be refused on its values (a value outside the tool's declared list, more items than one call takes, or a topic search that needs a login) cannot be approved. The page shows the existing "tool not available, send the request again" line, with no price and no approve button.
- A list that fits one call, a step that gets its values from a parent step, a funded step, and a step with at least one usable source are unchanged.
- The rebuilt companies and managers card over one call's size is the same card with the same smaller offers as before.

The limits come from the catalog data. No tool id, provider name or word list is in the code. No price, hold rule, cap or ledger code changes.

## Not in this change

- Splitting one long list into several calls.
- A list shorter than the number asked for.
- A rebuilt plan above one call's size that fits under the job limit is now refused before approval; planning it at one call's size instead is left for later.

## Deploy and rollback

Deploy the agent first, then the web app. Rollback is a revert of the one pull request. No migration and no stored data changes.
