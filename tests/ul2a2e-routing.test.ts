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
import { FOLLOW_UP_STARTED_AR, REVISION_JOINER_AR, REVISION_TOO_LONG_AR } from "../src/lib/agentMission/chatTurn";
import * as chatTurnMod from "../src/lib/agentMission/chatTurn";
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

const SHAPE_MARK = "You turn a customer's request about HOW";
const ENDED_ID = "msn_abcdefgh12345678";
const ENDED_TEXT = "عايز ٣٠ تعليق من يوتيوب عن الذهب";

function routingWorld(opts: {
  decide: (text: string) => Record<string, unknown>;
  shape?: Record<string, unknown>;
  endedMission?: {
    id?: string;
    user_id?: string;
    status?: string;
    request_text?: string;
    plan?: Record<string, unknown>;
  } | null;
}) {
  const db: any = createMemoryDb();
  db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "x", status: "active" }]);
  db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
  db.seed("credit_ledger", [{ user_id: "u1", delta: 11676 }]);
  for (const t of ["plans_quotes", "jobs", "missions", "messages"]) db.seed(t, []);

  if (opts.endedMission) {
    const id = opts.endedMission.id ?? ENDED_ID;
    db.seed("missions", [
      {
        id,
        user_id: opts.endedMission.user_id ?? "u1",
        status: opts.endedMission.status ?? "completed",
        request_text: opts.endedMission.request_text ?? ENDED_TEXT,
        plan: opts.endedMission.plan ?? {},
      },
    ]);
    db.seed("messages", [
      {
        id: "msg_prev_card",
        conversation_id: "conv1",
        user_id: opts.endedMission.user_id ?? "u1",
        role: "assistant",
        content_ar: "بطاقة الطلب السابق",
        plan: { agentMissionId: id },
        created_at: "2026-11-28T00:00:00Z",
      },
    ]);
  }

  const calls: ChatModelInput[] = [];
  setChatModelForTesting((async (input: ChatModelInput) => {
    calls.push(input);
    if (input.system.includes(SHAPE_MARK)) {
      return {
        ok: true,
        text: JSON.stringify(opts.shape ?? { kind: "cant" }),
        usage: { inputTokens: 5, outputTokens: 5 },
      };
    }
    const text = input.messages[input.messages.length - 1]?.content ?? "";
    return {
      ok: true,
      text: JSON.stringify({ type: "other", reason: "t", reply: "", count: null, ...opts.decide(text) }),
      usage: { inputTokens: 7, outputTokens: 4 },
    };
  }) as ChatModelCall);

  const handler = new ChatHandler(db);
  (handler as any).llm.executeTurn = vi.fn(async () => {
    throw new Error("the legacy planning model must never run");
  });
  handler.agentChat = { enabled: true };
  const ledger0 = JSON.stringify(db.rows("credit_ledger"));
  const initialMissions = db.rows("missions").length;

  const ask = (message: string, columns = true) =>
    handler.handleUserMessage({
      userId: "u1",
      conversationId: "conv1",
      message,
      userBalance: 40_000,
      ...(columns ? { resultColumns: COLUMNS } : {}),
    } as any) as Promise<any>;

  const assertNothingCharged = () => {
    expect(db.rows("jobs")).toHaveLength(0);
    expect(db.rows("plans_quotes")).toHaveLength(0);
    expect(JSON.stringify(db.rows("credit_ledger"))).toBe(ledger0);
  };
  const newMissions = () => db.rows("missions").slice(initialMissions);
  const shapeCalls = () => calls.filter((c) => c.system.includes(SHAPE_MARK)).length;

  return { db, ask, assertNothingCharged, newMissions, calls, shapeCalls };
}

describe("UL2a-2e P4: request-change routing through ChatHandler (A1, T3a-e, G1-S1, G1-S6)", () => {
  beforeEach(() => {
    clearBriefCacheForTesting();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no network in this test");
      }),
    );
  });
  afterEach(() => {
    setChatModelForTesting(null);
    vi.unstubAllGlobals();
  });

  it("A1: pins exact REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR constant and checks 0 customer-text issues", () => {
    const exact =
      "هذا الملف سُلّم من طلب سابق، ولا أستطيع تعديل ذلك الطلب من هنا. اكتب الطلب كاملًا بموضوعه ومنصته وعدده الجديد، فأجهّز لك خطة بسعرها قبل أي خصم، ولن يُخصم شيء قبل موافقتك.";
    const actual = (chatTurnMod as any).REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR;
    expect(actual).toBe(exact);
    expect(checkCustomerText(actual).issues).toEqual([]);
  });

  it("T3a (M2): agent delivery + file_turn=request starts continuation mission from old text + joiner + change, 0 shaping calls, 0 charges", async () => {
    for (const [status, msg] of [
      ["completed", "عدّل الطلب خليه ٥٠٠"],
      ["unserved", "عدّل الطلب خليه ٥٠٠"],
      ["completed", "خليه ٥٠٠ تعليق من تيك توك"],
    ] as const) {
      const w = routingWorld({
        endedMission: { status },
        decide: () => ({ type: "edit_of_open_request", file_turn: "request", refers_to_open_request: false }),
      });
      const r = await w.ask(msg);
      expect(r.outputType, `${status}:${msg}`).toBe("agent_mission");
      expect(r.contentAr, `${status}:${msg}`).toBe(FOLLOW_UP_STARTED_AR);
      expect(r.contentAr, `${status}:${msg}`).not.toContain("لم أفهم");
      expect(r.fileShape, `${status}:${msg}`).toBeUndefined();
      expect(w.shapeCalls(), `${status}:${msg}`).toBe(0);
      const created = w.newMissions();
      expect(created, `${status}:${msg}`).toHaveLength(1);
      expect(created[0].request_text.startsWith(ENDED_TEXT)).toBe(true);
      expect(created[0].request_text).toContain(REVISION_JOINER_AR);
      expect(created[0].request_text).toContain(msg);
      w.assertNothingCharged();
    }
  });

  it("T3b (M3): legacy delivery (no mission) + file_turn=request replies REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR with 0 missions and 0 charges", async () => {
    const w = routingWorld({
      endedMission: null,
      decide: () => ({ type: "edit_of_open_request", file_turn: "request", refers_to_open_request: false }),
    });
    const r = await w.ask("عدّل الطلب خليه ٥٠٠");
    expect(r.outputType).toBe("answer_question");
    expect(r.contentAr).toBe((chatTurnMod as any).REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR);
    expect(r.fileShape).toBeUndefined();
    expect(w.newMissions()).toHaveLength(0);
    expect(w.shapeCalls()).toBe(0);
    w.assertNothingCharged();
  });

  it("T3c (M4): fallback empty-spec shaping routes produce generic text with no banned fixed column words and no file", async () => {
    for (const decideAnswer of [
      { type: "other", file_turn: "shape" },
      { type: "edit_of_open_request", refers_to_open_request: false },
    ]) {
      const w = routingWorld({
        endedMission: null,
        decide: () => decideAnswer,
        shape: { kind: "shape", spec: {} },
      });
      const r = await w.ask("عدّل الطلب خليه ٥٠٠");
      expect(r.outputType).not.toBe("agent_mission");
      expect(r.fileShape).toBeUndefined();
      expect(w.newMissions()).toHaveLength(0);
      for (const word of ["محافظة", "المدينة", "مدينة", "التاريخ"]) {
        expect(r.contentAr).not.toContain(word);
      }
      w.assertNothingCharged();
    }
  });

  it("T3d (counter C2): new standalone research request with result open and ended mission keeps its own request_text alone (no joiner)", async () => {
    const w = routingWorld({
      endedMission: { status: "completed" },
      decide: () => ({ type: "data_request", file_turn: null, refers_to_open_request: false }),
    });
    const r = await w.ask("عايز ٣٠ شركة مقاولات في دبي");
    expect(r.outputType).toBe("agent_mission");
    const created = w.newMissions();
    expect(created).toHaveLength(1);
    expect(created[0].request_text).toBe("عايز ٣٠ شركة مقاولات في دبي");
    expect(created[0].request_text).not.toContain(REVISION_JOINER_AR);
    expect(w.shapeCalls()).toBe(0);
    w.assertNothingCharged();
  });

  it("T3e (counter C1): service_question with file_turn=null returns service answer, 0 missions, 0 shaping calls", async () => {
    const reply = "ديجر خدمة لجمع بيانات البحث وتسليمها في ملف منظم.";
    const w = routingWorld({
      endedMission: null,
      decide: () => ({ type: "service_question", file_turn: null, reply }),
    });
    const r = await w.ask("ديجر بتجيب البيانات منين؟");
    expect(r.contentAr).toBe(reply);
    expect(w.newMissions()).toHaveLength(0);
    expect(w.shapeCalls()).toBe(0);
    w.assertNothingCharged();
  });

  it("G1-S1: file_turn=request + ended mission + combined text > REVISION_MAX_CHARS replies REVISION_TOO_LONG_AR with 0 new missions", async () => {
    const w = routingWorld({
      endedMission: { status: "completed", request_text: "أ".repeat(3890) },
      decide: () => ({ type: "other", file_turn: "request", refers_to_open_request: false }),
    });
    const r = await w.ask("عدّل الطلب خليه ٥٠٠");
    expect(r.outputType).toBe("answer_question");
    expect(r.contentAr).toBe(REVISION_TOO_LONG_AR);
    expect(w.newMissions()).toHaveLength(0);
    expect(w.shapeCalls()).toBe(0);
    w.assertNothingCharged();
  });

  it("G1-S6: foreign user mission, cancelled/failed/running statuses, and addon missions (completed or plan_ready) reply honest line with 0 new missions", async () => {
    const honest = (chatTurnMod as any).REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR;
    const cases: Array<{ label: string; endedMission: NonNullable<Parameters<typeof routingWorld>[0]["endedMission"]> }> = [
      { label: "other user completed mission", endedMission: { user_id: "u_other", status: "completed" } },
      { label: "cancelled mission", endedMission: { status: "cancelled" } },
      { label: "failed mission", endedMission: { status: "failed" } },
      { label: "running mission", endedMission: { status: "running" } },
      { label: "addon completed mission", endedMission: { status: "completed", plan: { addon: { kind: "review" } } } },
      { label: "addon plan_ready mission", endedMission: { status: "plan_ready", plan: { addon: { kind: "review" } } } },
    ];
    for (const c of cases) {
      const w = routingWorld({
        endedMission: c.endedMission,
        decide: () => ({ type: "edit_of_open_request", file_turn: "request", refers_to_open_request: false }),
      });
      const r = await w.ask("عدّل الطلب خليه ٥٠٠");
      expect(r.outputType, c.label).toBe("answer_question");
      expect(r.contentAr, c.label).toBe(honest);
      expect(w.newMissions(), c.label).toHaveLength(0);
      w.assertNothingCharged();
    }
  });
});
