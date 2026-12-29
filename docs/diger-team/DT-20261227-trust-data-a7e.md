# A7e delivery links and contact disclosures

DT-20261227-trust-data, D-0974. Base `7b57c60690b275335831149680928dab1bf95318`. Implements plan §§1, 2 and 4 with CTO corrections and the D-0977 follow-up.

- In the item link column, a bare site origin appears as «غير متوفر» in XLSX and CSV. A website column keeps the original address.
- An international number can be marked incomplete even when it includes a trunk zero after the country code. The XLSX phone cell gets the existing «رقم قد يكون ناقصًا» note. The written number and CSV field value stay as supplied.
- F1 keeps the requested website column when it shares bare origins with the item link column. Projection happens before comparing columns, so each surface shows the same values.
- F2 stores each unmet contact ask on its stage. The result and orders page show one line about what cannot be guaranteed, using only delivering stages. The approval card keeps its existing caveats.
- F3 adds the incomplete number note for phone fields proven by their source. The display flag survives sealing and edits and leaves the priced plan identical apart from the flag.
- F4 applies the same link projection to parent context in child sheets. Bare origins appear as «غير متوفر» in XLSX, CSV, and the live-sheet renderer.
- D-0976 withdrew §5 because contact-key URLs could displace the actual item link. The previous field classification is restored.

## Fail-first evidence

The initial regressions were replayed on base `7b57c606`. The D-0977 regressions were replayed on the original draft head `02905683`.

| Item | Base observation |
| --- | --- |
| §1 | Expected `https://maps.google.com/` to be `غير متوفر` in the XLSX. The generated CSV also contained the bare origin. |
| §2 | `+20 02 5087419` returned `false` for incomplete and the workbook note was `undefined`. |
| §4 | The result view returned `undefined` for `unservedResultAr`. The assembled plan omitted both the merged and the overflow contact disclosures. |
| F1 | Expected the workbook headers to include `الموقع الإلكتروني` when both columns had the same bare origins. |
| F2 | Expected `ما نقدرش نضمن الإيميل.` after the phone column was removed. The result still claimed the file had numbers. |
| F3 | Expected the reloaded phone cell note to be `رقم قد يكون ناقصًا`. The note was missing. |
| F4 | Expected the child-sheet parent link to be `غير متوفر`. It still showed the bare origin. |

The former “a number without «+», a country not in the table, text and a trunk zero are never judged” test in `tests/small-fix-batch-2.test.tsx` now limits that exemption to inputs the helper cannot judge. The valid-number case still tests `+20 02 25087419`, and the incomplete-number case adds `+20 02 5087419`.

The regression test also checks a completed result with zero delivered rows and no files. The card makes no claim about a file.

## Verification

The fix tests cover both link column orders, mixed rows, identical item links, phone columns removed by an edit or empty at delivery, hidden and removed stages, five long contact asks on both result surfaces, and a phone note on a sealed mapped listing. The test guard review found no new violations. All fixtures are local and spend was 0 USD.

## Scope

Section 3, contact-based row selection, and `canonicalLinkOf` are separate from this PR. Row counts, prices and charges stay as before. Production and live-model checks are outside this local verification.
