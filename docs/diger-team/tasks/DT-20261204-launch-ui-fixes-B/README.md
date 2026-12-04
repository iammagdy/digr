# DT-20261204-launch-ui-fixes-B (non-money UI/copy, D-0449)

Applies two ready patches by Technical Planner on origin/main 3d3b8866. Plan: STEPS-B-launch-ui-fixes-v1.md. Head of Code Review Gate 1 r1 GREEN.

1. Wording (rows 10, 11): Terms drops the file-type mention (XLSX/CSV labels); row 11 changes only the noun «سجلات» to «النتائج» (landing, pricing answers, Terms clause); digit sequences identical (W11 test).
2. Calculator too-large hint: only an amount over 7 digits shows «المبلغ ده أكبر من اللي تقدر الحاسبة تحسبه. اكتب مبلغ أصغر.»; «-5», «abc» and empty keep the old hint. Parser and math are untouched.

Pins updated because the copy changed: dt-20261121-audit-fx06-07, landing-clarity, audit-phase3-landing, dt-20261202-calc-value-ui.
Not in this PR: rows 2-9 and 12 (PR-1, PR-2).
