import { describe, expect, it } from "vitest";
import { buildSystemPrompt, openResultPromptLines, parseModelAnswer } from "../src/lib/agentMission/conversationModel";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";

describe("P5 / T5: openResultPromptLines conversational shaping guidance & schema guard", () => {
  const titles = ["النص (الفيديوهات)", "المدينة"];

  it("includes polite/conversational shaping guidance (with «مثال:», E2) ONLY when OPEN_RESULT is active", () => {
    const withResult = buildSystemPrompt({ balancePoints: 100, open: null, openResult: { columns: titles } });
    expect(withResult).toContain("OPEN_RESULT: yes");
    expect(withResult).toContain("مثال:");
    expect(withResult).toContain("الطلبات المهذبة أو الحوارية");
    expect(PROVIDER_NAME_PATTERN.test(openResultPromptLines(titles).join("\n"))).toBe(false);

    const withoutResult = buildSystemPrompt({ balancePoints: 100, open: null });
    expect(withoutResult).not.toContain("OPEN_RESULT");
    expect(withoutResult).not.toContain("الطلبات المهذبة أو الحوارية");
    expect(buildSystemPrompt({ balancePoints: 100, open: null, openResult: { columns: [] } })).toBe(withoutResult);
  });

  it("schema guard: parseModelAnswer returns the exact property set of main (no schema drift)", () => {
    const base = parseModelAnswer(JSON.stringify({ type: "data_request", reason: "r", reply: "", count: null }));
    expect(Object.keys(base!).sort()).toEqual(["account_topic", "count", "countText", "open_plan_question_kind", "reason", "reply", "type"]);

    const withOpen = parseModelAnswer(
      JSON.stringify({ type: "other", reason: "r", reply: "", count: null, refers_to_open_request: false, file_turn: "shape" }),
    );
    expect(Object.keys(withOpen!).sort()).toEqual([
      "account_topic",
      "count",
      "countText",
      "file_turn",
      "open_plan_question_kind",
      "reason",
      "refers_to_open_request",
      "reply",
      "type",
    ]);
  });
});
