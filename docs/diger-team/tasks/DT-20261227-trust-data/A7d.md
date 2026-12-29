# A7d: an honest contact line that names what is missing

Task DT-20261227-trust-data. Non-money. Base `d06a278c`. One new line in the field-map prompt and one new optional schema field. No price, points, ledger or page change.

## Customer problem
A customer asks for e-mails and the source only carries phone numbers. The plan card showed a generic line, or no line, instead of saying which kind is missing (QA-976-LIVE, message 4).

## What changes
- The model that maps the source's fields also names the contact class that is missing (`unmet_contact`: none, phone or email). It is a claim, never shown as is.
- The code checks the claim against every mapped column (`missingContactKindOf`): the other class must be proven, and no column may carry the missing one. Two more claims of the model count the same way: a phone/e-mail claim on a column whose field proves the other class, and a claimed path that reads nothing under a title the customer asked for (`unreadContactClaims`, never a column).
- «May carry» is read generously (`possibleContactKindsOf`): an address inside a text, a number in any script's digits. Every value of every mapped column is read, because one source field can hold phones and e-mails together. Values written against each other (a link, a number and an address joined by a comma, a semicolon, a bar, a slash, a bracket) are read apart, and a number counts however it is written (any dash, slash, dot or space). The digits of a link or an address are read too, because a number can be written against either or be part of it. Only a date, a map coordinate, a count and one very long id are not phones. When in doubt the card does not name a missing kind.
- A missing kind is named by the code's own label. Two free phrases never prove one.
- A claimed kind that another column provably delivers only corrects the wrong column title; no line is owed.
- The line never denies a title the file lists.
- An ask narrower than phone or e-mail keeps its own specific line even when the model names the wrong broad class. Correcting one wrong title never renames another column that is already right.
- Stages that miss two kinds share one line (`addContactLine`), because the page hides a second near-identical line.
- No word lists, no provider or platform names.

## Tests
`tests/trust-a7d-email-availability.test.ts` (new). `tests/trust-a7-contact-promise.test.ts` passes unchanged. The three pins of the field-map schema size move from 30 to 31 for the one new field.

## Known limits
- A source that proves no contact class at all (a website-only source) stays without this line, as before.
- A stage whose model gives no `unmet_contact` and no matching claim keeps the earlier behaviour (a generic line or none).
- A link or an address that carries 7 to 15 digits of its own reads as «may be a phone»: the card then stays silent about phones, as before.
- A stage's customer phrase replaces another stage's generic ask on the shared line, as before.

## Rollback
Revert the single PR. No switch, migration or data change.
