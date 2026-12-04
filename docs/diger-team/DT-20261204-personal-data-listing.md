# DT-20261204-personal-data-listing

## Why
Decision D-0430 (Megz, Q-CAT-5 b): list the personal-data lookup services on `/services` (42 were hidden, 14 shown) and amend Terms clause 4 so the customer is responsible for a lawful purpose (D-0185). Media generation stays out. D-0432 (CTO under D-0430/D-0086) closed the open points: **D1** the 7 non-contact sensitive endpoints stay unlisted (1014 services, not 1021); **D2** clause 4 says the data comes from «مصادر عامة أو مرخّصة», not "public only"; **D3** the Privacy section makes no new promise and gives only the existing contact channel. No Option B for the price line.

## What changed
Applied `pdl-v2.patch` (16 files; 294 insertions, 51 deletions) on `e3bf282d` (planned on `4dc4446a`; PR #761 touches none of the patch's files). Customer page and legal text only: the planner and the plan card read `categoryOf` / `policyVerdict`, which are byte-identical.
- `scripts/treg/build-data-policy.mjs`, `data/treg/data_policy.json`, `docs/proposals/agent-loop/DATA_POLICY_LISTS.md`: policy rules S1 personal contact, S2 reverse lookup, S3 identity resolve, S4 person lookup, S5 enrich by email carry `listed: true` (5 lines in the json). The category of an endpoint does not change; policy counts stay 2959 / 231 / 50 / 312. S6 advertising ids, S7 personality, S8 postal address are not marked.
- `src/lib/treg/dataPolicy.ts`: new `isListableOnServices` (public and b2b_contact yes; sensitive only when its rule is marked `listed`; blocked never; an id outside the policy file keeps today's answer). Only the customer catalog asks it.
- `src/lib/liveServicesCatalog.ts`: `isLiveCatalogEndpoint` asks the new question, and the classification label `private` no longer hides a line (the data policy decides). `own`, `write`, `helper` still hide.
- `scripts/catalog/explanations.json`: 12 one-sentence explanations for the new rows (otherwise the generic fallback «جمع … من هذه المنصة» would show).
- `data/capabilities/registry.json`: regenerated with `npx tsx scripts/capabilities/build-registry.ts`; 1 line (`"policy"` digest).
- `src/lib/legalText.ts`, `src/components/LegalPage.tsx`: legal text below; the shared date line becomes «آخر تحديث: ديسمبر ٢٠٢٦».
- Tests: new `tests/dt-20261204-personal-data-listing.test.ts` (10 tests); 6 existing pins edited by number or name only (998→1010, 1002→1014, 1006→1018, date, the `"private"` entry removed from one hidden-class loop): `dt-20261203-batch3b-services-listing`, `dt-20261203-treg-ce-v2-withdraw`, `fx-cat-ph3-services-redesign`, `treg-company-admission`, `services-catalog-page`, `dt-20261121-audit-fx06-07`.

## Counts
| | Before | After |
|---|---|---|
| `/services` services | 1002 | **1014** (+12) |
| platforms / sectors / core services | 101 / 10 / 38 | 101 / 10 / 38 |
| live endpoints | 2806 | 2840 (**+34**) |
| policy public / b2b_contact / sensitive / blocked | 2959 / 231 / 50 / 312 | unchanged |

The 42 hidden endpoints: **34 listed** (26 sensitive in S1–S3 and S5, plus 8 creator, profile-picture and GitHub-to-profile endpoints that were only hidden by the `private` label); **7 stay unlisted** by rule (5 advertising ids, personality, postal-address check); **1 stays unlisted because it has no price** (`tomba.people.email.sources`, cost null). The 14 already shown stay shown. Two more personal lookups (zero price without the «free» type) were already off the page for the price rule and are unchanged. The 34 endpoints make 12 services because the page groups endpoints by the reviewed Arabic name of their classification row. The 1002 old rows are byte-identical (name, explanation, group, price, order); the planner/card view of all ids is identical.

## Legal changes (`src/lib/legalText.ts`)
**Terms clause 4** (replaces «٤. الاستخدام المقبول»; the old text banned «جمع بيانات شخصية حساسة» outright, which contradicted the listing):

> ٤. الاستخدام المقبول ومسؤولية العميل عن مشروعية الغرض
> تتيح المنصة خدمات بحث عن بيانات تخص أشخاصًا، مثل البريد الإلكتروني أو رقم الهاتف أو الربط بين بريد أو رقم وحساب أو ملف شخصي. نقدّم بيانات من مصادر عامة أو مرخّصة، ولا نضمن توفر أي بيان بعينه. وأنت وحدك المسؤول عن أن يكون غرضك من كل طلب مشروعًا، وعن التزامك بأنظمة حماية البيانات الشخصية المطبقة عليك وعلى من تتواصل معهم، وبحقوق أصحاب البيانات وشروط المصادر. ويُمنع استخدام المنصة لملاحقة الأفراد أو التحرش بهم أو الاحتيال عليهم أو انتحال هويتهم، أو لأغراض تمييزية أو غير قانونية، أو لجمع بيانات الصحة أو المعتقد الديني أو الأصل العرقي أو الرأي السياسي أو الحياة الجنسية أو أي فئة خاصة أخرى من البيانات. يحق لنا إيقاف أي حساب يخالف ذلك، ورفض أي طلب نرى أنه يخالفه.

**Privacy**, new section after «مدة الاحتفاظ بالبيانات» and before «حقوقك وضوابط الخصوصية»:

> بيانات الأشخاص الواردة في نتائج طلبك
> قد تتضمن نتائج طلبك بيانات تخص أشخاصًا آخرين، مثل بريد إلكتروني أو رقم هاتف أو حساب، وتُجمع بتكليف منك لتسليمها إليك وحدك، وتسري عليها مدة الاحتفاظ نفسها. وللاستفسار عن بيانات تخصك وردت في نتائج أحد العملاء يمكنك مراسلة فريق الدعم.

**Acceptable-use §2**, one bullet appended:

> • عند طلب بيانات تواصل شخصية (بريد إلكتروني أو رقم هاتف أو الربط بينهما وبين حساب)، يلتزم العميل بأن يكون له غرض مشروع، وبأنظمة حماية البيانات الشخصية المطبقة عليه، وبألا يستخدمها في الملاحقة أو التحرش أو الاحتيال.

No change to Refunds, Cookies or the register-page consent line (money rules and clause numbers are not touched).

## Gates
- **Lead Architect, price: GREEN, 0 money P0** (`architect/work/pdl-price/VERDICT.md`, checked on `pdl-v1.patch`; v2 changes no code, only the two legal sentences below). New rows use the same price path as the 1002 others; no row has a zero or missing price; card, planner and price math untouched.
- **Code Reviewer (BUG HUNTER-2), Gate 1: GREEN, 0 P0 on v2** (`bughunter2/work/DT-20261204-personal-data-listing-G1.md`); v1 was GREEN on the code, v2 changed 3 legal lines and 3 test lines (clause 4 «مصادر عامة أو مرخّصة», Privacy last sentence, P10 assertions).

## Tests
- D-0274 push gate (Technical Planner scratch, v2 tree): root `tsc --noEmit` exit 0, agent typecheck exit 0, named set of 71 files / 1,590 tests / 0 failed. Do not use `vitest related` on `dataPolicy.ts` (it pulls most of the suite); CI runs the full suite.
- New test file fails first on main code: 7 red / 3 green. Mutants: 11 caught, 1 equivalent (`own`-class lines never reach that check).

## Out of scope (STEPS-v2 §8)
No price code and no Option B (card-equal price line). No planner, prompt or card change. Sensitive endpoints S6–S8 are not listed (D1). The two zero-price personal lookups and the unpriced one stay off the page; the price rule is unchanged. No browser render of `/services` at desktop and 390 px and no real-model run were done by the planner.

## Next-PR notes
- «جيت هب» (a platform name in Arabic script) is in the service name «تحويل اسم مستخدم جيت هب إلى ملف شخصي» (`scripts/catalog/classification.json`). If CTO reads the no-source-name rule as covering it, rename that row and its keys in `explanations.json` and the new test.
- `scripts/build-services-catalog.ts` header and `docs/services-catalog-classes.md` still say `private` lines «never reach the page»: stale comments.
- Page vs card: the page's unit price leaves out about 71.5 points of review-model cost that the card adds per row (all unit-priced rows, old and new); for cheap rows the page shows a number below the 200-point minimum charge. Next calc PR list.
- The GitHub-to-profile row shows 200 on the page (a free poll endpoint merged with a paid trigger) while the card prices a 1-row request at 622. Next calc PR list.
- The admin note in `src/components/admin/UserSheet.tsx` («verified accounts can request sensitive services») is stale since FX-PRIV (#633).
