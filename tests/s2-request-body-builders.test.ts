import { describe, expect, it } from "vitest";
import { anthropicJsonCall, anthropicReviewCall, jsonRequestBodies, reviewRequestBodies } from "../agent/src/review";
import { callClaudeChatWith, chatRequestBodies } from "../src/lib/agentMission/chatModel";

describe("DT-20261206-unified-llm-cap S2 (C13): request body builders match wire bodies byte-for-byte", () => {
  it("reviewRequestBodies: byte-identical to every attempt sent by anthropicReviewCall (rows, tool, and text-only; wire max_tokens unclamped)", async () => {
    const cases = [
      { model: "claude-haiku-4-5-20251001", system: "sys", user: "usr", maxTokens: 32000, rows: 5 },
      { model: "claude-haiku-4-5-20251001", system: "sys", user: "usr", maxTokens: 400, tool: { name: "pick", description: "pick one", schema: { type: "object", properties: { a: { type: "string" } } } } },
      { model: "claude-haiku-4-5-20251001", system: "sys", user: "usr", maxTokens: 300 },
    ];
    for (const input of cases) {
      const sent: string[] = [];
      const call = anthropicReviewCall("k", (async (_url: string, init: { body: string }) => {
        sent.push(init.body);
        return { ok: false, status: 400, json: async () => ({}) };
      }) as any, 5000);
      await call(input);
      const built = reviewRequestBodies(input);
      expect(sent.length).toBe(built.length);
      for (let i = 0; i < built.length; i += 1) {
        expect(sent[i]).toBe(JSON.stringify(built[i]));
        expect((built[i] as { max_tokens: number }).max_tokens).toBe(input.maxTokens);
      }
    }
    // Counter: changing a field in the input/builder changes the sent wire body
    const baseInput = { model: "claude-haiku-4-5-20251001", system: "sys", user: "usr", maxTokens: 300 };
    const altInput = { ...baseInput, maxTokens: 301 };
    const sentAlt: string[] = [];
    await anthropicReviewCall("k", (async (_u: string, init: { body: string }) => { sentAlt.push(init.body); return { ok: false, status: 500 }; }) as any)(altInput);
    expect(sentAlt[0]).not.toBe(JSON.stringify(reviewRequestBodies(baseInput)[0]));
    expect(sentAlt[0]).toBe(JSON.stringify(reviewRequestBodies(altInput)[0]));
  });

  it("jsonRequestBodies: byte-identical to both attempts sent by anthropicJsonCall (wire max_tokens unclamped)", async () => {
    const input = {
      model: "claude-sonnet-4-5-20250929",
      system: "plan sys",
      user: "plan usr",
      tool: { name: "plan_tool", description: "plan desc", schema: { type: "object", properties: { x: { type: "number", minimum: 1 } }, required: ["x"] } },
      maxTokens: 32000,
    };
    const sent: string[] = [];
    const call = anthropicJsonCall("k", input.model, {
      fetchFn: (async (_url: string, init: { body: string }) => {
        sent.push(init.body);
        return { ok: false, status: 400, json: async () => ({}), text: async () => "thinking between_tools unsupported" };
      }) as any,
    });
    await call({ system: input.system, user: input.user, tool: input.tool, maxTokens: input.maxTokens });
    const built = jsonRequestBodies(input);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(JSON.stringify(built[0]));
    expect(sent[1]).toBe(JSON.stringify(built[1]));
    expect((built[0] as { max_tokens: number }).max_tokens).toBe(32000);
    // Counter: changing a field changes the sent body
    const sentChanged: string[] = [];
    await anthropicJsonCall("k", input.model, {
      fetchFn: (async (_u: string, init: { body: string }) => { sentChanged.push(init.body); return { ok: false, status: 500, json: async () => ({}), text: async () => "" }; }) as any,
    })({ system: input.system, user: input.user, tool: input.tool, maxTokens: 16000 });
    expect(sentChanged[0]).not.toBe(JSON.stringify(built[0]));
  });

  it("chatRequestBodies: byte-identical to all 3 attempts sent by callClaudeChatWith (400 thinking fallback + 503 transient retry)", async () => {
    const input = { system: "chat sys", messages: [{ role: "user" as const, content: "مرحبا" }], maxTokens: 800, timeoutMs: 5000 };
    const model = "claude-haiku-5-5";
    const built = chatRequestBodies(input, model);
    expect(built).toHaveLength(3);

    const sent400: string[] = [];
    await callClaudeChatWith(input, {
      model,
      resolveKey: async () => "k",
      retryDelayMs: 0,
      fetchImpl: (async (_u: any, init: any) => {
        sent400.push(init.body);
        if (sent400.length === 1) return { ok: false, status: 400 } as any;
        return { ok: false, status: 503 } as any;
      }) as any,
    });
    expect(sent400).toHaveLength(3);
    expect(sent400[0]).toBe(JSON.stringify(built[0]));
    expect(sent400[1]).toBe(JSON.stringify(built[1]));
    expect(sent400[2]).toBe(JSON.stringify(built[2]));

    // Counter: changing a field changes the sent wire body
    const alt = { ...input, maxTokens: 700 };
    const sentAlt: string[] = [];
    await callClaudeChatWith(alt, {
      model,
      resolveKey: async () => "k",
      fetchImpl: (async (_u: any, init: any) => { sentAlt.push(init.body); return { ok: false, status: 500 } as any; }) as any,
    });
    expect(sentAlt[0]).not.toBe(JSON.stringify(built[0]));
    expect(sentAlt[0]).toBe(JSON.stringify(chatRequestBodies(alt, model)[0]));
  });
});
