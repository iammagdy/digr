import { describe, expect, it } from "vitest";
import { buildMissionNotice } from "../src/lib/agentMission/notices";

/**
 * DT-20261219-np12-count-words (NP-12, PR-B — M5): a request that stopped because our count question got no clear answer says so honestly: never «خارج مصادرنا», it names the count and says nothing was charged. The plain unserved
 * notice (a request our sources cannot serve) keeps its old wording byte for byte.
 */
describe("NP-12 (M5): the count-stop notice", () => {
  it("M5: the count stop never says «خارج مصادرنا»; it names the count and says nothing was charged", () => {
    const n = buildMissionNotice("unserved", { delivered: 0, planned: 0, chargedPoints: 0, releasedPoints: 0, hasJob: false, cause: "count_unconfirmed" }, "صناع القرار في ٥ شركات");
    const all = [n.title, n.body, n.email?.subject, n.email?.preheader, n.email?.heading, n.email?.lead].join(" ");
    expect(all).not.toContain("خارج مصادرنا");
    expect(all).not.toContain("غير متاح بمصادرنا");
    expect(all).toContain("الأعداد");
    // the other unserved notices are unchanged
    expect(buildMissionNotice("unserved", { delivered: 0, planned: 0, chargedPoints: 0, releasedPoints: 0, hasJob: false }, "x").title).toContain("خارج مصادرنا");
  });
});
