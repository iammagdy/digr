# DT-20261203-size-next5 — the MODEL decides the company count (D-0419, D-0420)

Tier A. Spec: PLAN-v2 (d87eb54e), STEPS-v2 (8ee57558), CASES-v2 (52f8f87f) + CTO addendum R1 (HoCR Gate 1 r2).

## Design
- The understanding answer has a required `company_count = { value, quote, size_text }`: the model reads the number of COMPANIES in any wording, quotes the customer's exact words, and quotes the employee-size limit separately.
- Code only CHECKS it (`checkCompanyCount`, `agent/src/llmPlanner/planner.ts`): (a) the quote is a literal span of the customer's ORIGINAL words or answers (never the chat rewrite); (b) the quote lies outside every known size span — the model's own size words, the located quotes of stored or freshly mapped `company_size` conditions; a `company_size` condition PRESENT without a located quote (R1, the T7 shape) never proves a count apart; (c) reject-only: digits in the quote hold the value. No number words, no word lists.
- Proven → the ONE companies root (understanding: `platform === "companies"`; old path: the one root stage with a company-search source) takes that count; another root keeps its own.
- Size request + unproven positive count → one closed question built by code («فهمنا إنك عايز ٢٥ شركة — صح؟», option «٢٥ شركة»), before routing and before any probe; a second gate in the funded route re-checks after its conditions call and before its first probe. Over the question limit → «unserved», no call, no hold. A tapped answer to that question is an explicit confirmation.
- Size request + no count → the one default route: code never reads the company count from the text; the card says «لم تحدد عدد الشركات، فاعتمدنا …».
- EX1 P0-1 kept: `recordMissionAnswer` (state/answers.json; a failed read never writes). The newest answer that states a per-company count wins.
- Not changed: prices, holds, approval, settlement, the size proof.
