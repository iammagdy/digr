# A7e delivery links and contact disclosures

DT-20261227-trust-data, D-0974. Base `7b57c60690b275335831149680928dab1bf95318`. Implements plan §§2 and 4 with CTO corrections and the D-0977 / O-A7e-P0 follow-ups.

- The dead maps-root link is not fixed here, because a bare address is often the item's own site; it gets its own task at the source of the link.
- An international number can be marked incomplete even when it includes a trunk zero after the country code. The XLSX phone cell gets the existing «رقم قد يكون ناقصًا» note. The written number and CSV field value stay as supplied.
- F2 stores each unmet contact ask on its stage. The result and orders page show one line about what cannot be guaranteed, using only delivering stages. The approval card keeps its existing caveats.
- F3 adds the incomplete number note for phone fields proven by their source. The display flag survives sealing and edits and leaves the priced plan identical apart from the flag.
- D-0976 withdrew §5 because contact-key URLs could displace the actual item link. The previous field classification is restored.

## Fail-first evidence

The initial regressions were replayed on base `7b57c606`. The D-0977 regressions were replayed on the original draft head `02905683`. The bare-homepage regressions were replayed on `66bcf828`.

| Item | Base observation |
| --- | --- |
| §2 | `+20 02 5087419` returned `false` for incomplete and the workbook note was `undefined`. |
| §4 | The result view returned `undefined` for `unservedResultAr`. The assembled plan omitted both the merged and the overflow contact disclosures. |
| F2 | Expected `ما نقدرش نضمن الإيميل.` after the phone column was removed. The result still claimed the file had numbers. |
| F3 | Expected the reloaded phone cell note to be `رقم قد يكون ناقصًا`. The note was missing. |

The former “a number without «+», a country not in the table, text and a trunk zero are never judged” test in `tests/small-fix-batch-2.test.tsx` now limits that exemption to inputs the helper cannot judge. The valid-number case still tests `+20 02 25087419`, and the incomplete-number case adds `+20 02 5087419`.

The regression test also checks a completed result with zero delivered rows and no files. The card makes no claim about a file.

## Verification

The tests cover bare company homepages kept across XLSX, CSV, and live outputs, phone columns removed by an edit or empty at delivery, hidden and removed stages, five long contact asks on both result surfaces, and a phone note on a sealed mapped listing. All fixtures are local and spend was 0 USD.

## Scope

Section 3, contact-based row selection, and `canonicalLinkOf` are separate from this PR. Row counts, prices and charges stay as before. Production and live-model checks are outside this local verification.
