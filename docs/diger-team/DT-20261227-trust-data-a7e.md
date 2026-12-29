# A7e delivery links and contact disclosures

DT-20261227-trust-data, D-0974. Base `7b57c60690b275335831149680928dab1bf95318`. Implements plan §§1, 2, 4 and 5 with CTO corrections C1–C4.

- In the item link column, a bare site origin appears as «غير متوفر» in XLSX and CSV. A website column keeps the original address.
- An international number can be marked incomplete even when it includes a trunk zero after the country code. The XLSX phone cell gets the existing «رقم قد يكون ناقصًا» note. The written number and CSV field value stay as supplied.
- The delivery result carries the contact disclosures from the finished plan notes, including separate lines for distinct asks that exceed the merge limit. The approval card shows its existing caveats once. The result projection uses `unserved_result_ar`. The internal `result_notes_ar` field stays private.
- A URL in a contact field is classified as an item link. Real contact values and website fields keep their existing classification.

## Fail-first evidence

All six test files were replayed on the exact base with the updated tests and base production code. Thirteen tests failed for the expected assertions and 71 passed.

| Item | Base observation |
| --- | --- |
| §1 | Expected `https://maps.google.com/` to be `غير متوفر` in the XLSX. The generated CSV also contained the bare origin. |
| §2 | `+20 02 5087419` returned `false` for incomplete and the workbook note was `undefined`. |
| §4 | The result view returned `undefined` for `unservedResultAr`. The assembled plan omitted both the merged and the overflow contact disclosures. |
| §5 | A URL under `email` classified as `null` and the saved page returned no useful field. A map URL with an at-sign classified as e-mail. |

The former “a number without «+», a country not in the table, text and a trunk zero are never judged” test in `tests/small-fix-batch-2.test.tsx` now limits that exemption to inputs the helper cannot judge. The valid-number case still tests `+20 02 25087419`, and the incomplete-number case adds `+20 02 5087419`.

The result tests use `unserved` and `failed` for zero-row outcomes, matching the worker. The orders page is also tested with a known zero-row delivery.

## Local verification

- Root TypeScript and agent type checks both exited 0.
- Vitest selected 1,026 related files. The D-0274 fallback ran the 19 named suites and passed all 347 tests.
- The four D-0968 guard suites passed all 35 tests. The combined local gate passed 382 tests with zero failures.

The test changes passed review against the test-guard rules. The new tests use local fixtures, scripted model answers or direct execution of existing code. Spend was 0 USD.

## Scope

Section 3, contact-based row selection, and `canonicalLinkOf` are separate from this PR. Row counts, prices and charges stay as before. Production and live-model checks are outside this local verification.
