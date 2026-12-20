import { describe, expect, it } from "vitest";
import { unbilledAdminFlagAr } from "../agent/src/runMission";
import { guardEvent } from "../src/lib/agentMission/eventText";

/** NP-16 / P2-5 (#908 G2): the admin-only flag names the real reason a delivery's charge was lowered. Pure; no money path is called. */
describe("NP-16 P2-5: the admin flag of the unbilled rows", () => {
  it("no unconfirmed row: exactly today's text (people without a contact)", () => {
    expect(unbilledAdminFlagAr(5, 0)).toBe("علامة داخلية للمشرف: أشخاص بلا إيميل أو تليفون لم يُحتسبوا.");
  });
  it("only unconfirmed rows: names our checks, never «بلا إيميل أو تليفون»", () => {
    expect(unbilledAdminFlagAr(2, 2)).toBe("علامة داخلية للمشرف: عناصر لم تؤكدها فحوصنا (هوية الشركة أو صفة صانع القرار) لم تُحتسب.");
    expect(unbilledAdminFlagAr(2, 9)).toBe(unbilledAdminFlagAr(2, 2));
  });
  it("both reasons: says both", () => {
    expect(unbilledAdminFlagAr(3, 1)).toBe("علامة داخلية للمشرف: عناصر لم تؤكدها فحوصنا (هوية الشركة أو صفة صانع القرار) وأشخاص بلا إيميل أو تليفون لم يُحتسبوا.");
  });
  it("every text keeps the internal prefix the admin inspector hides from the customer", () => {
    for (const [t, u] of [[1, 0], [1, 1], [4, 2]]) expect(unbilledAdminFlagAr(t, u)).toMatch(/^علامة داخلية للمشرف: /);
  });
  it("every text passes the event guard as written (a refused text is stored as «يقرأ الوكيل من المصدر.» and the admin sees no reason)", () => {
    for (const [t, u] of [[1, 0], [1, 1], [4, 2]]) expect(guardEvent({ kind: "call", message_ar: unbilledAdminFlagAr(t, u) })).toMatchObject({ replaced: false, message_ar: unbilledAdminFlagAr(t, u) });
  });
});
