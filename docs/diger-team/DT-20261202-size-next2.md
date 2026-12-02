# DT-20261202-size-next2 — size flow root causes (Megz D-0386), Lead Architect part (count / money)
Spec: PLAN-v2 (sha 6cb747fb), the one amendment (D-0257), plus the binding CTO rulings A1–A10, A5(b'), G1, G1a, G2, G3 and G4. Base e924fa77 (PR #746 stays a parked draft).
This file covers RC3, the count, which is LA's part. RC1 (the send-back, visibility and per-condition proof) belongs to the Developer and Senior Developer. RC2 (continued words) belongs to the Developer.

## RC3 rule (src/lib/agentMission/plan.ts, quantity.ts)
- **Main is untouched.** These inputs keep e924fa77's code: `refs`, `changedQuantityText`, `nounBoundAnswer`, `answerBoundCount`, `quantityText` and `readBound0`. Every route without a stored size quote is byte-identical: posts, places, jobs and companies without a size condition.
- **Structural company stage** (`sizeStageIndex`), selected exactly as EX1 X1 does: a root, read by the size proof, size-capable. Size-capable means it carries a size marker or has the catalog capability of a marked endpoint. It is now computed whenever a size context exists, not only after the old trigger.
- **Count nouns of a stage** (`stageCountNouns`) come from catalog data only: the forms of the overlay `item_noun_ar`.
  - The structural company stage adds the noun of every size-marked endpoint. Today that is «شركة» on all 6.
  - This holds only when its own endpoint has a reviewed noun. So a place-noun source in that stage counts «شركة» (C-10), and an endpoint with no reviewed noun still names nothing (P0-FIX R3).
- **Trust.** The main read is trusted when any of these holds:
  - an answer gave the count (`nounBoundAnswer`, `answerBoundCount`);
  - the read binds ANOTHER stage than the company stage (G1a: that binding is kept);
  - the counted noun (`bindQuantityNoun`) shares a stem with a catalog count noun of the company stage.
- **Title text is never a trust signal** (A5(b'), D-0382). A read that a title named, or an unnamed read, on the company stage is not trusted.
- **Trigger** = the old trigger (the main read's number is a size number, on ANY stage: the size guard of G1) OR (a size context, a company stage exists, and the main read is not trusted).
- **The re-read** is EX1's code, with one change: its nouns are `stageCountNouns(sizeStageIndex)`. Only catalog-noun-named counts of the customer's masked typed turns bind. «٢٠٠ تقييم» and «٢٠٠ موظف» never bind there. No named count → E2 (the companies planner's no-number default).
- `bindQuantityDetailed` is now `bindQuantityNoun` minus the noun: one code path, the same output.

## Counter-cases pinned
- **Validator → public card → fake approval** (tests/size-next2-count.test.ts):
  - C-1 Count words 10/200; C-1b «٣٠٠ تقييم» 10/200; C-2 10/200.
  - C-3/C-3b no count → 20; C-3c no size context → 51; C-3d → 20; C-4 200/209.
  - C-6, C-7 (title «الموظفين» + «٣٠٠ موظف» → 10).
  - C-8 12; C-8e request-only «عددها ١٢ شركة» → 12.
  - C-8b, C-8c and C-8d: people 50 on «موظف»/«شخص» children, 50 / hold 203.
  - G1: «٥٠ مدير من ١٠ شركات» → 10 + 50, displayed hold = approved hold.
  - G1: the size limit never binds 200 on any stage.
  - C-9 and C-9b: titles «الموظفين» never give 200; Mixed uses `REVISION_JOINER_AR`.
  - C-10/C-11: a place-noun structural stage gives 32, 10/200 and 200/209.
  - X-1/X-2: posts 20/209 and 200/1,348. R58 32. G-1 (gap G) on a valid plan shape.
- **Worker end to end** (tests/treg-company-old-path.test.ts «size-next2»): E-CT Count words 10 / hold 200 = approved. «٣ مديرين من كل شركة» → 10 × 3.
  - The existing «L1 review» test keeps Mixed at 10 + 10 / 2,758 = approved.
  - The RC1-proof pins (E-W1, E-W2, E-W4, E-F1, E-F3) and M2's extended lines run once the Developer's `conditionProofsOf` is in the tree (`CP_LANDED`). The Developer's CP-0 test asserts the export, so they run on the final head.
- **G4 fixture move:** treg-company-old-path's `ARK_BASE`/`ARK_EXACT` (used by M1) send location and industry at aiark's DECLARED paths (`account.location.any.include`, `account.industries.any.include.content`) with the customer's values. M2's expectation gains the «البلد» and «مجال العمل» lines once the proof is in. Both are extensions, not loosening.
- **K-keep** (tests/size-enforce.test.ts): an answer count after an untrusted read is never dropped by the re-read (M14). Q-3 is renamed only, see R7.

## Residuals (honest)
- **R7 (A1 scope):** with NO size context, main's existing code can still bind «٢٠٠ موظف» to a companies stage (Q-3, kept as is). That code reads titles (`ownTitleWords`). The same holds for a non-size number that main names by title on a people child («٣٠٠ موظف», CR r2 note).
  - This change adds no title signal. It does not remove main's own, because A1 keeps main byte-identical.
  - RC2 closes the multi-turn way into it: the size quote is now stored.
- **R8:** a bare answer with no main read at all is not applied (pre-existing: `bound0` needs a read). This is unchanged.
- **R9 (CR r2 N3):** a single string «…ومدير من كل شركة ويكون الحد الأقصى ٢٠٠ موظف» without the revision joiner prices the people child per parent, on main and here alike. The chat path joins revisions with `REVISION_JOINER_AR`.
- **M13 note:** with G1a in place, C-8b's child read is trusted by the other-stage clause, so C-8b cannot kill the catalog-noun mutant (G4's expectation). C-8e kills it instead: the request's own catalog-named count, with no count in the typed turns.

## EXC-1 (D-0388): one fix push after the acceptance campaign (Lead Architect part)
Campaign causes (O-CAMP + O-CAMP-MX on f59221c9):
- **Mixed:** «الحد الأقصى ٢٠٠ موظف» became 200 people per company (2,000 rows, hold 2,121). The causes, with a local probe:
  - **a1:** the people-of-companies hand-over stored no conditions (Senior Developer).
  - **a2:** even with a size context, the per-parent read took «حجم كل شركة لا يتجاوز ٢٠٠ موظف» from the chat rewrite as 200 per company.
  - **a3:** a bucket-tagged limit (1–10 / 11–50 / 51–200) made the K1 refusal veto «١٠ شركات».
- **Count:** a reviews child stage was taken as a people stage (Developer, b1), and the planner made «ويكون عندهم ٢٠٠ تقييم» a stage (Senior Developer, b2).

Count rules in `plan.ts` (money):
- **a2:** in a size context the per-parent read blanks every digit run equal to a stored size-QUOTE digit, together with the word it counts (`quantity.ts` `withoutNumbers`). An answer is read as typed. With no size context the read is byte-identical.
- **a3/X2 (CTO):** a ROOT count the customer named in THEIR OWN typed turns with the root's CATALOG noun is the root's count, even when its digit is a size bound or a size-quote digit.
  - It is never read from the chat rewrite or a title.
  - The typed re-read against the company stage's catalog nouns no longer refuses bound-equal counts.
  - A size number named with another noun («٢٠٠ موظف», «٢٠٠ تقييم») is still never the count.
- **P3 changes by design (X2):** typed «عايز ٢٠٠ شركة من ٥١ لـ٢٠٠ موظف» → 200 / hold 209. It was «no count → 20».

Risks:
- **R-E3:** a per-parent number equal to a quote digit («٢٠٠ مدير من كل شركة» with «الحد الأقصى ٢٠٠ موظف») is not read as a per-parent count. The understood count or the proposal stands; the card shows it before approval.
- **R-E5:** a typed company count equal to the size bound with the catalog noun (P3, E7) is now taken. That is the customer's own words (X2).

Pins:
- `tests/size-next2-count.test.ts` «EXC-1»: E1–E8, E3b, E7b, E7c.
- `tests/treg-company-old-path.test.ts` «EXC-1»: E-MX1/E-MX2 2,758 displayed = approved; E-CT2/E-CT3.
- `tests/size-enforce.test.ts` M3: `quoteNumbers`.
