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
  parseShapeModelAnswer,
  routeFileTurn,
  runShapeModel,
  shapeSystemPrompt,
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

  it("T2d: edit_of_open_request with NO file_turn routes to request path; unclear stays unclear", async () => {
    // UL2a-2f D-0301: current prompt writes file_turn shape for file sentences (G0 3/3); an edit without file_turn is a request change
    const f1 = await decision(
      { type: "edit_of_open_request", refers_to_open_request: false },
      { open: null, openResult: { columns: TITLES }, message: "فلتر النتائج على القاهرة" },
    );
    expect(f1.type).toBe("data_request");
    expect(f1.fileTurn).toBe("request");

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

const RAW_L3 = { type: "edit_of_open_request", count: 500, count_text: "٥٠٠", refers_to_open_request: true };
const RAW_F1_CURRENT = { file_turn: "shape", type: "other", count: null, refers_to_open_request: false };

describe("UL2a-2f P1: D-0301 edit_of_open_request without file_turn → request routing (T1, T2, S2, S4)", () => {
  it.each([
    { label: "L3 (refers true, count 500)", message: "عدّل الطلب خليه ٥٠٠", answer: RAW_L3 },
    {
      label: "L3 (refers false, count 500)",
      message: "عدّل الطلب خليه ٥٠٠",
      answer: { type: "edit_of_open_request", count: 500, count_text: "٥٠٠", refers_to_open_request: false },
    },
    {
      label: "platform change (count null, refers true)",
      message: "غيّر المنصة لإنستجرام",
      answer: { type: "edit_of_open_request", count: null, refers_to_open_request: true },
    },
    {
      label: "platform change (count null, refers false — D-0301)",
      message: "غيّر المنصة لإنستجرام",
      answer: { type: "edit_of_open_request", count: null, refers_to_open_request: false },
    },
    {
      label: "count limit phrasing (count 50, refers false)",
      message: "خليهم ٥٠ بس",
      answer: { type: "edit_of_open_request", count: 50, count_text: "٥٠", refers_to_open_request: false },
    },
  ])("T1: $label → type data_request, fileTurn request, reply null", async ({ message, answer }) => {
    const d = await decision(answer, { open: null, openResult: { columns: TITLES }, message });
    expect(d.type).toBe("data_request");
    expect(d.fileTurn).toBe("request");
    expect(d.reply).toBeNull();
  });

  it("T2a: current live filter raw (file_turn shape, type other) keeps fileTurn shape", async () => {
    const d = await decision(RAW_F1_CURRENT, {
      open: null,
      openResult: { columns: TITLES },
      message: "فلتر النتائج على القاهرة",
    });
    expect(d.type).toBe("other");
    expect(d.fileTurn).toBe("shape");
  });

  it("T2b & T2c (S2): edit_of_open_request WITH file_turn shape/unclear keeps fileTurn and never enters request path", async () => {
    const shapeTurn = await decision(
      { type: "edit_of_open_request", file_turn: "shape", count: 10, count_text: "١٠", refers_to_open_request: true },
      { open: null, openResult: { columns: TITLES }, message: "رتبهم واديني أول ١٠" },
    );
    expect(shapeTurn.type).not.toBe("data_request");
    expect(shapeTurn.fileTurn).toBe("shape");

    const unclearTurn = await decision(
      { type: "edit_of_open_request", file_turn: "unclear", count: 10, count_text: "١٠", refers_to_open_request: true },
      { open: null, openResult: { columns: TITLES }, message: "ظبطهم" },
    );
    expect(unclearTurn.type).not.toBe("data_request");
    expect(unclearTurn.fileTurn).toBe("unclear");
  });

  it("T2e/T2f/T2g (counters): OPEN plan_ready + RAW_L3, standalone data_request, and service_question never misroute", async () => {
    const openReq = await decision(RAW_L3, { open: OPEN, openResult: { columns: TITLES }, message: "عدّل الطلب خليه ٥٠٠" });
    expect(openReq.type).toBe("edit_of_open_request");
    expect(openReq.count).toBe(500);
    expect(openReq.fileTurn).toBeUndefined();

    const newReq = await decision(
      { type: "data_request", refers_to_open_request: false },
      { open: null, openResult: { columns: TITLES }, message: "عايز ٥٠ تعليق من إنستجرام عن الذهب" },
    );
    expect(newReq.type).toBe("data_request");
    expect(newReq.fileTurn).toBeUndefined();

    const svc = await decision(
      { type: "service_question", refers_to_open_request: true, reply: "البيانات من مصادر عامة." },
      { open: null, openResult: { columns: TITLES }, message: "ديجر بتجيب البيانات منين؟" },
    );
    expect(svc.type).toBe("service_question");
    expect(svc.fileTurn).toBeUndefined();
  });

  it("S4 pin (accepted D-0301 S4): edit_of_open_request with invalid file_turn string parses to absent and routes to request path", async () => {
    // accepted D-0301 S4
    const d = await decision(
      { type: "edit_of_open_request", file_turn: "filter", refers_to_open_request: false },
      { open: null, openResult: { columns: TITLES }, message: "غيّر المنصة" },
    );
    expect(d.type).toBe("data_request");
    expect(d.fileTurn).toBe("request");
  });
});

describe("UL2a-2f handler end-to-end (T3, T4, T5, T5b, T6)", () => {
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

  it.each(["completed", "unserved"] as const)(
    "T3 (M1): RAW_L3 on %s agent delivery creates FOLLOW_UP_STARTED_AR mission, 0 shaping calls, 0 charges",
    async (status) => {
      const w = routingWorld({ endedMission: { status }, decide: () => RAW_L3 });
      const r = await w.ask("عدّل الطلب خليه ٥٠٠");
      expect(r.outputType).toBe("agent_mission");
      expect(r.contentAr).toBe(FOLLOW_UP_STARTED_AR);
      expect(r.fileShape).toBeUndefined();
      expect(w.shapeCalls()).toBe(0);
      const created = w.newMissions();
      expect(created).toHaveLength(1);
      expect(created[0].request_text.startsWith(ENDED_TEXT)).toBe(true);
      expect(created[0].request_text).toContain(REVISION_JOINER_AR);
      expect(created[0].request_text).toContain("عدّل الطلب خليه ٥٠٠");
      w.assertNothingCharged();
    },
  );

  it("T4 (M1b): RAW_L3 on legacy delivery (no ended mission) returns REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR, 0 missions", async () => {
    const w = routingWorld({ endedMission: null, decide: () => RAW_L3 });
    const r = await w.ask("عدّل الطلب خليه ٥٠٠");
    expect(r.contentAr).toBe((chatTurnMod as any).REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR);
    expect(w.newMissions()).toHaveLength(0);
    expect(w.shapeCalls()).toBe(0);
    w.assertNothingCharged();
  });

  it("T5: topic change with {edit, count null, refers true} starts continuation mission on agent delivery", async () => {
    const msg = "غيّر الموضوع لشركات التطوير";
    const w = routingWorld({
      endedMission: { status: "completed" },
      decide: () => ({ type: "edit_of_open_request", count: null, refers_to_open_request: true }),
    });
    const r = await w.ask(msg);
    expect(r.outputType).toBe("agent_mission");
    expect(r.contentAr).toBe(FOLLOW_UP_STARTED_AR);
    const created = w.newMissions();
    expect(created).toHaveLength(1);
    expect(created[0].request_text.startsWith(ENDED_TEXT)).toBe(true);
    expect(created[0].request_text).toContain(REVISION_JOINER_AR);
    expect(created[0].request_text).toContain(msg);
    expect(w.shapeCalls()).toBe(0);
    w.assertNothingCharged();
  });

  it("T5b: raw {edit_of_open_request, count null, refers false} (no file_turn) + platform change routes to request path on agent & legacy", async () => {
    const msg = "غيّر المنصة لإنستجرام";
    const rawPlatform = { type: "edit_of_open_request", count: null, refers_to_open_request: false };

    const wAgent = routingWorld({ endedMission: { status: "completed" }, decide: () => rawPlatform });
    const rAgent = await wAgent.ask(msg);
    expect(rAgent.outputType).toBe("agent_mission");
    expect(rAgent.contentAr).toBe(FOLLOW_UP_STARTED_AR);
    const created = wAgent.newMissions();
    expect(created).toHaveLength(1);
    expect(created[0].request_text).toBe(`${ENDED_TEXT} ${REVISION_JOINER_AR} ${msg}`);
    expect(wAgent.shapeCalls()).toBe(0);
    wAgent.assertNothingCharged();

    const wLegacy = routingWorld({ endedMission: null, decide: () => rawPlatform });
    const rLegacy = await wLegacy.ask(msg);
    expect(rLegacy.contentAr).toBe((chatTurnMod as any).REQUEST_CHANGE_NEEDS_FULL_REQUEST_AR);
    expect(wLegacy.newMissions()).toHaveLength(0);
    expect(wLegacy.shapeCalls()).toBe(0);
    wLegacy.assertNothingCharged();
  });

  it("T6 (counters): (i) live filter raw -> 1 filter; (ii) shape limit phrase -> sorted file, 0 missions; (iii) standalone request -> own text only", async () => {
    const wFilter = routingWorld({
      endedMission: null,
      decide: () => RAW_F1_CURRENT,
      shape: {
        kind: "shape",
        spec: { filters: [{ column: "المدينة", op: "contains", value: "القاهرة" }] },
        named: [{ said: "المدينة", column: "المدينة", use: "column" }],
      },
    });
    const rFilter = await wFilter.ask("فلتر النتائج على القاهرة");
    expect(rFilter.fileShape?.spec?.filters).toHaveLength(1);
    expect(wFilter.newMissions()).toHaveLength(0);
    expect(rFilter.contentAr).not.toContain(REVISION_JOINER_AR);
    wFilter.assertNothingCharged();

    const wLimit = routingWorld({
      endedMission: { status: "completed" },
      decide: () => ({ type: "edit_of_open_request", file_turn: "shape", count: 10, count_text: "١٠", refers_to_open_request: true }),
      shape: {
        kind: "shape",
        spec: { sortBy: [{ column: "النص", direction: "desc" }] },
        named: [{ said: "النص", column: "النص", use: "column" }],
      },
    });
    const rLimit = await wLimit.ask("رتبهم واديني أول ١٠");
    expect(rLimit.outputType).not.toBe("agent_mission");
    expect(rLimit.fileShape?.spec?.sortBy).toEqual([{ column: "text", direction: "desc" }]);
    expect(wLimit.newMissions()).toHaveLength(0);
    wLimit.assertNothingCharged();

    const wNew = routingWorld({
      endedMission: { status: "completed" },
      decide: () => ({ type: "data_request", refers_to_open_request: false }),
    });
    const rNew = await wNew.ask("عايز ٥٠ تعليق من إنستجرام عن الذهب");
    expect(rNew.outputType).toBe("agent_mission");
    const created = wNew.newMissions();
    expect(created).toHaveLength(1);
    expect(created[0].request_text).toBe("عايز ٥٠ تعليق من إنستجرام عن الذهب");
    expect(created[0].request_text).not.toContain(REVISION_JOINER_AR);
    wNew.assertNothingCharged();
  });
});

describe("UL2a-2f P2: shapeSystemPrompt D1/P1/N1 lines & namedOmitted logging (T7, T8, S6)", () => {
  const D1 =
    "Write answerAr in the customer's own Arabic: the dialect of the customer's text when it is dialect, plain Modern Standard Arabic when it is plain or you are not sure; never in a dialect the customer did not write in.";
  const P1 =
    'A word the customer puts in brackets next to a column name only says what that column or the file holds: it is not a value to filter by and not a request to keep fewer columns. Write "filters" or "columns" in spec only when the customer asked for them.';
  const N1 = 'Form 1 must always include "named": write [] when the customer names no column.';

  it("T7: shapeSystemPrompt contains exact D1, P1, N1 lines after samples anchor, preserves Sort rule, and has no provider names", () => {
    const prompt = shapeSystemPrompt(COLUMNS, { text: ["عينة ١"] });
    const anchor = prompt.indexOf("A filter by a name");
    expect(anchor).toBeGreaterThan(-1);
    for (const line of [D1, P1, N1]) {
      expect(prompt).toContain(line);
      expect(prompt.indexOf(line)).toBeGreaterThan(anchor);
    }
    expect(prompt).toContain("Sort by the column the customer named");
    expect(PROVIDER_NAME_PATTERN.test(prompt)).toBe(false);
  });

  it("T8 & S6: parseShapeModelAnswer detects missing named key; runShapeModel logs value-free shape_named_omitted iff named is omitted", async () => {
    const omitted = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "النص", direction: "desc" }] } }));
    expect(omitted?.type).toBe("shape_file");
    if (omitted?.type === "shape_file") expect((omitted as any).namedOmitted).toBe(true);

    const emptyNamed = parseShapeModelAnswer(
      JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "النص", direction: "desc" }] }, named: [] }),
    );
    expect(emptyNamed?.type).toBe("shape_file");
    if (emptyNamed?.type === "shape_file") expect((emptyNamed as any).namedOmitted).toBeUndefined();

    const nullNamed = parseShapeModelAnswer(
      JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "النص", direction: "desc" }] }, named: null }),
    );
    expect(nullNamed?.type).toBe("shape_file");
    if (nullNamed?.type === "shape_file") expect((nullNamed as any).namedOmitted).toBeUndefined();

    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const secretText = "رتب حسب النص عمود سري";
      await runShapeModel({
        text: secretText,
        columns: COLUMNS,
        model: (async () => ({
          ok: true,
          text: JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "النص", direction: "desc" }] } }),
          usage: { inputTokens: 1, outputTokens: 1 },
        })) as ChatModelCall,
      });
      const tagCalls = infoSpy.mock.calls.filter((c) => String(c[0]).includes("shape_named_omitted"));
      expect(tagCalls).toHaveLength(1);
      expect(tagCalls[0]![0]).toBe('{"tag":"shape_named_omitted"}');
      for (const call of infoSpy.mock.calls) {
        const str = call.map(String).join(" ");
        expect(str).not.toContain(secretText);
        expect(str).not.toContain("النص");
      }

      // S6: runShapeModel with named: [] must NOT log shape_named_omitted
      infoSpy.mockClear();
      await runShapeModel({
        text: secretText,
        columns: COLUMNS,
        model: (async () => ({
          ok: true,
          text: JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "النص", direction: "desc" }] }, named: [] }),
          usage: { inputTokens: 1, outputTokens: 1 },
        })) as ChatModelCall,
      });
      expect(infoSpy.mock.calls.some((c) => String(c[0]).includes("shape_named_omitted"))).toBe(false);
    } finally {
      infoSpy.mockRestore();
    }
  });
});
