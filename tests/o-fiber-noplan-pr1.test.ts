import { describe, expect, it } from "vitest";
import { classifyNoCardEnd, NO_PLAN_SILENT_AR, noCardSentenceAr } from "../src/lib/agentMission/refusal";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { formatAr } from "../src/lib/arabicDigits";

describe("O-FIBER-NOPLAN PR-1: no_plan_silent classifier", () => {
  // MP4: classifyNoCardEnd({endedWithoutAnswer:true, stop:"end", calls:[]}) → {cls:"unsupported", reason:"no_plan_silent"}
  it("MP4: classifyNoCardEnd with no planning calls returns no_plan_silent", () => {
    const result = classifyNoCardEnd({
      endedWithoutAnswer: true,
      stop: "end",
      calls: [],
      claim: "empty",
      peopleAsked: false,
      peopleEndpointIds: new Set(),
      planRejections: { count: 0, last: "", categories: {} },
      sourcesAvailable: false,
    } as any);
    expect(result.cls).toBe("unsupported");
    expect(result.reason).toBe("no_plan_silent");
  });

  // MP4: noCardSentenceAr gives NO_PLAN_SILENT_AR and passes checkCustomerText
  it("MP4: noCardSentenceAr gives NO_PLAN_SILENT_AR with 0 checkCustomerText issues", () => {
    const verdict = { cls: "unsupported" as const, reason: "no_plan_silent" } as const;
    const sentence = noCardSentenceAr(verdict);
    expect(sentence).toBe(NO_PLAN_SILENT_AR);
    const checked = checkCustomerText(sentence);
    expect(checked.issues).toEqual([]);
  });

  // CC4: classifyNoCardEnd with planning calls ≥1 should return internal no_plan(end)
  it("CC4: classifyNoCardEnd with planning calls returns internal no_plan", () => {
    const result = classifyNoCardEnd({
      endedWithoutAnswer: true,
      stop: "end",
      claims: [],
      calls: [{ phase: "planning", status: "ok", endpoint_id: "some-id", rows_returned: 5 }],
      peopleAsked: false,
      peopleEndpointIds: new Set(),
      planRejections: { count: 0, last: "", categories: {} },
      sourcesAvailable: false,
    } as any);
    // With ≥1 planning call row, should be internal no_plan(end), not no_plan_silent
    expect(result.reason).not.toBe("no_plan_silent");
    expect(result.cls).toBe("internal");
  });

  // CC7: checkCustomerText: NO_PLAN_SILENT_AR passes cleanly
  it("CC7: checkCustomerText: NO_PLAN_SILENT_AR passes cleanly", () => {
    const checked = checkCustomerText(NO_PLAN_SILENT_AR);
    expect(checked.issues).toEqual([]);
  });

  // Forbidden: NO_PLAN_SILENT_AR contains no forbidden words
  it("Forbidden words: NO_PLAN_SILENT_AR has no forbidden words", () => {
    // Check that none of the forbidden phrases appear
    expect(NO_PLAN_SILENT_AR).not.toContain("حد من جانبنا");
    expect(NO_PLAN_SILENT_AR).not.toContain("بعد قليل");
    expect(NO_PLAN_SILENT_AR).not.toContain("جرّب مرة أخرى");
    expect(NO_PLAN_SILENT_AR).not.toContain("$");
  });
});