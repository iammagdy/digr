/**
 * DT-20261219-treg-undercharge-sweep (rev 10, D-0651): the 2 /services rows (`platform|nameAr`) that appear because their only tools, getleadsio.companies.acquisitions.feed and
 * getleadsio.people.{colleagues,decision_makers}, were credit-zero (unsellable) and are priced at rev 10. Every earlier row keeps its name, explanation, group, slug, core flag and order
 * (checked against main bb6f1e7a); tests that pin "the existing rows are byte-identical" leave out exactly these 2.
 */
export const REV10_NEW_ROWS: readonly string[] = ["companies|أحدث إعلانات استحواذ الشركات", "people|جهات الاتصال في مؤسسة بالنطاق أو الدور"];
