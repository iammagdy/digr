import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { clearBriefCacheForTesting } from "../src/functions/shared/briefManager";
import { setChatModelForTesting, type ChatModelCall, type ChatModelInput } from "../src/lib/agentMission/chatModel";
import {
  buildSystemPrompt,
  decideTurn,
  openResultPromptLines,
  parseModelAnswer,
  type OpenRequest,
} from "../src/lib/agentMission/conversationModel";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { checkCustomerText } from "../src/lib/agentMission/text";
import {
  SHAPE_MODEL_FAILED_AR,
  SHAPE_NOT_UNDERSTOOD_AR,
  SHAPE_UNCLEAR_AGAIN_AR,
  SHAPING_NEVER_A_PLAN_AR,
  buildUnclearShapeReply,
  routeFileTurn,
} from "../src/lib/shapeTurn";
import { resolveShapeAnswer, validateFileSpec, type DatasetColumn } from "../src/lib/fileSpec";
import { createMemoryDb } from "./helpers/memoryDb";

const COLUMNS: DatasetColumn[] = [
  { key: "text", titleAr: "النص" },
  { key: "city", titleAr: "المدينة" },
  { key: "published_at", titleAr: "تاريخ النشر" },
];
const TITLES = COLUMNS.map((c) => c.titleAr);
const OPEN: OpenRequest = { id: "m1", state: "plan_ready", requestText: "هات ٥٠ شركة مقاولات في مصر" };

const decision = async (
  answer: Record<string, unknown>,
  ctx: { open: OpenRequest | null; openResult?: { columns: string[] }; message?: string },
) =>
  decideTurn(
    {
      message: ctx.message ?? "عدّل الطلب خليه ٥٠٠",
      balancePoints: 100,
      open: ctx.open,
      ...(ctx.openResult ? { openResult: ctx.openResult } : {}),
    },
    (async () => ({
      ok: true,
      text: JSON.stringify({ type: "other", reason: "t", reply: "رد مقترح", count: null, ...answer }),
      usage: { inputTokens: 1, outputTokens: 1 },
    })) as ChatModelCall,
  );

describe("UL2a-2e P1: prompt ability/unquoted rule, field order, schema guard, and decideTurn routing", () => {
  it("T1a: openResult prompt carries ability/unquoted shaping rule and request category; no-result prompt is unchanged", () => {
    const withRes = buildSystemPrompt({ balancePoints: 100, open: null, openResult: { columns: TITLES } });
    expect(withRes).toContain("OPEN_RESULT: yes");
    expect(withRes).toContain("ممكن…؟");
    expect(withRes).toContain("تقدر…؟");
    expect(withRes).toContain("ينفع…؟");
    expect(withRes).toContain("بصيغة سؤال عن القدرة");
    expect(withRes).toContain('"request"');
    expect(withRes).toContain("الطلبات المهذبة أو الحوارية");
    expect(withRes).toContain("مثال:");
    expect(withRes).toMatch(/file_turn[^\n]*shape[^\n]*edit_of_open_request/);
    expect(PROVIDER_NAME_PATTERN.test(openResultPromptLines(TITLES).join("\n"))).toBe(false);

    const withoutRes = buildSystemPrompt({ balancePoints: 100, open: null });
    expect(withoutRes).not.toContain("OPEN_RESULT");
    expect(withoutRes).not.toContain('"request"');
    expect(withoutRes).toContain('{"type":"...","reason":"...","reply":"...","count":null,"refers_to_open_request":false}');
  });

  it("T1b: in the open-result JSON template file_turn precedes type; no-result template is unchanged", () => {
    const withRes = buildSystemPrompt({ balancePoints: 100, open: null, openResult: { columns: TITLES } });
    const tplIdx = withRes.indexOf('{"file_turn":null,"type":"..."');
    expect(tplIdx).toBeGreaterThan(-1);
    const tplLine = withRes.slice(tplIdx, withRes.indexOf("\n", tplIdx));
    expect(tplLine.indexOf('"file_turn"')).toBeLessThan(tplLine.indexOf('"type"'));

    const withoutRes = buildSystemPrompt({ balancePoints: 100, open: null });
    expect(withoutRes).toContain('{"type":"...","reason":"...","reply":"...","count":null,"refers_to_open_request":false}');
    expect(withoutRes).not.toContain('"file_turn"');
  });

  it("T1c: schema guard — parseModelAnswer keeps the exact key set of main and accepts request while rejecting foo", () => {
    const parsed = parseModelAnswer(
      JSON.stringify({ type: "other", reason: "r", reply: "", count: null, refers_to_open_request: false, file_turn: "request" }),
    );
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed!).sort()).toEqual([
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
    expect(parsed!.file_turn).toBe("request");
    expect(
      parseModelAnswer(JSON.stringify({ type: "other", reason: "r", reply: "", count: null, file_turn: "foo" }))?.file_turn,
    ).toBeUndefined();
  });

  it("T2a: decideTurn maps openResult + no open + FILE_TURN_TYPES + file_turn=request to data_request/request and drops reply", async () => {
    for (const modelType of ["edit_of_open_request", "other", "service_question", "data_request", "open_request_question"] as const) {
      const d = await decision(
        { type: modelType, file_turn: "request", refers_to_open_request: false, reply: "نقدر نعدله" },
        { open: null, openResult: { columns: TITLES } },
      );
      expect(d.type, modelType).toBe("data_request");
      expect(d.fileTurn, modelType).toBe("request");
      expect(d.reply, modelType).toBeNull();
    }
  });

  it("T2b (counter C7): same file_turn=request while an open request exists (plan_ready) leaves open-request behaviour identical", async () => {
    const d = await decision(
      { type: "edit_of_open_request", file_turn: "request", refers_to_open_request: true, count: 500, reply: "" },
      { open: OPEN, openResult: { columns: TITLES } },
    );
    expect(d.type).toBe("edit_of_open_request");
    expect(d.fileTurn).toBeUndefined();
    expect(d.count).toBe(500);
  });

  it("T2c (counter): file_turn=request with non-file-turn types leaves type intact and fileTurn undefined", async () => {
    for (const [modelType, extra] of [
      ["account_question", { account_topic: "topup" }],
      ["cancel_open_request", {}],
      ["greeting_or_small_talk", {}],
      ["trust_question", {}],
      ["methodology_request", {}],
    ] as const) {
      const d = await decision(
        { type: modelType, file_turn: "request", ...extra },
        { open: null, openResult: { columns: TITLES } },
      );
      expect(d.type, modelType).not.toBe("data_request");
      expect(d.fileTurn, modelType).toBeUndefined();
    }
  });

  it("T2d (counter F1 kept): edit_of_open_request with NO file_turn keeps fileTurn=shape; unclear stays unclear", async () => {
    const f1 = await decision(
      { type: "edit_of_open_request", refers_to_open_request: false },
      { open: null, openResult: { columns: TITLES }, message: "فلتر النتائج على القاهرة" },
    );
    expect(f1.type).toBe("other");
    expect(f1.fileTurn).toBe("shape");

    const unclear = await decision(
      { type: "other", file_turn: "unclear", refers_to_open_request: false },
      { open: null, openResult: { columns: TITLES }, message: "ظبطه" },
    );
    expect(unclear.fileTurn).toBe("unclear");
  });
});

describe("UL2a-2e P2: generic shaping sentences & routeFileTurn with request", () => {
  it("T4 (P2b): shapeTurn generic sentences contain no fixed column words, pass checkCustomerText, and keep startsWith detection", () => {
    const banned = ["محافظة", "المدينة", "مدينة", "التاريخ"];
    for (const sentence of [
      SHAPING_NEVER_A_PLAN_AR,
      SHAPE_NOT_UNDERSTOOD_AR,
      SHAPE_MODEL_FAILED_AR,
      SHAPE_UNCLEAR_AGAIN_AR,
    ]) {
      for (const word of banned) expect(sentence, `${sentence} / ${word}`).not.toContain(word);
      expect(checkCustomerText(sentence).issues).toEqual([]);
    }
    const again = buildUnclearShapeReply({ columns: COLUMNS, previousAssistantText: SHAPE_UNCLEAR_AGAIN_AR });
    expect(again).toEqual({
      kind: "answer",
      finalContentAr: SHAPE_UNCLEAR_AGAIN_AR,
      output: { type: "answer_question", answerAr: SHAPE_UNCLEAR_AGAIN_AR },
    });
  });

  it("routeFileTurn maps fileTurn=request to shaping=false, unclear=false, by=model", () => {
    expect(routeFileTurn({ readerSaysShaping: true, decision: { source: "model", fileTurn: "request" } })).toEqual({
      shaping: false,
      unclear: false,
      by: "model",
    });
  });
});

describe("UL2a-2e P3: generic fileSpec error sentences", () => {
  it("T4 (P3): validateFileSpec & resolveShapeAnswer errorAr contain no fixed column words and pass checkCustomerText", () => {
    const banned = ["محافظة", "المدينة", "مدينة", "التاريخ"];
    const specErr = validateFileSpec(5, COLUMNS);
    expect(specErr.ok).toBe(false);
    if (!specErr.ok) {
      for (const word of banned) expect(specErr.errorAr, word).not.toContain(word);
      expect(checkCustomerText(specErr.errorAr).issues).toEqual([]);
    }
    const ansErr = resolveShapeAnswer({ questionId: "shape_sort_asc_required", value: "x", columns: COLUMNS });
    expect(ansErr.ok).toBe(false);
    if (!ansErr.ok) {
      for (const word of banned) expect(ansErr.errorAr, word).not.toContain(word);
      expect(checkCustomerText(ansErr.errorAr).issues).toEqual([]);
    }
  });
});
