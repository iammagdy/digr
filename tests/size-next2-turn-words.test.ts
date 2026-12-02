import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryDb } from "./helpers/memoryDb";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { setChatModelForTesting } from "../src/lib/agentMission/chatModel";
import { fakeChatModel } from "./helpers/fakeChatModel";
import { continuedCustomerWords, CUSTOMER_WORDS_MAX_TURNS } from "../src/lib/agentMission/customerWords";
import { agentChatTurn, FOLLOW_UP_STARTED_AR } from "../src/lib/agentMission/chatTurn";
import { validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";
import { sizeCountOf } from "../agent/src/sizeEnforce";

function setup(enabled = true) {
  const db: any = createMemoryDb();
  db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة جديدة", status: "active" }]);
  db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
  const handler = new ChatHandler(db);
  (handler as any).llm.executeTurn = vi.fn(async () => { throw new Error("old model path ran"); });
  handler.agentChat = { enabled };
  return { db, handler };
}

const ask = (handler: ChatHandler, message: string, conversationId = "conv1", userId = "u1") =>
  handler.handleUserMessage({ userId, conversationId, message, userBalance: 40_000 });

describe("DT-20261202-size-next2 RC2: authenticated continuation of customerWords", () => {
  afterEach(() => { setChatModelForTesting(null); });

  it("R-1: reviseOpenRequest inherits turn 1 + turn 2 in customerWords with no earlierWords", async () => {
    let turn = 0;
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: turn++ === 0 ? "data_request" : "edit_of_open_request" }) }).call);
    const { db, handler } = setup();
    const r1: any = await ask(handler, "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف");
    const r2: any = await ask(handler, "ويكون عندهم ٢٠٠ تقييم");
    expect(r2.agentMission.id).not.toBe(r1.agentMission.id);
    const card2 = db.rows("messages").find((m: any) => m.id === r2.messageId);
    expect(card2.plan.customerWords).toEqual([
      "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف",
      "ويكون عندهم ٢٠٠ تقييم",
    ]);
    expect(card2.plan.earlierWords).toBeUndefined();
  });

  it("R-2: briefEditOfOpen (plan_ready, edit_replaced) inherits turn 1 + turn 2", async () => {
    const { db, handler } = setup();
    const t1 = "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
    const t2 = "خليهم في القاهرة بس";
    let turn = 0;
    setChatModelForTesting(fakeChatModel([], {
      override: () => (turn++ === 0 ? { type: "data_request" } : { type: "edit_of_open_request", request: `${t1} في القاهرة فقط` }),
    }).call);
    const r1: any = await ask(handler, t1);
    db.rows("missions")[0].status = "plan_ready";
    db.rows("messages").find((m: any) => m.id === r1.messageId).plan.researchBrief = {
      status: "ready",
      request: t1,
      platform: "companies",
      topic: "شركات برمجيات",
    };
    const r2: any = await ask(handler, t2);
    const card2 = db.rows("messages").find((m: any) => m.id === r2.messageId);
    expect(card2.plan.customerWords).toEqual([t1, t2]);
    expect(card2.plan.earlierWords).toBeUndefined();
  });

  it("R-3: turn 3 (second change) chains [turn 1, turn 2, turn 3]", async () => {
    let turn = 0;
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: turn++ === 0 ? "data_request" : "edit_of_open_request" }) }).call);
    const { db, handler } = setup();
    const t1 = "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
    const t2 = "ويكون عندهم ٢٠٠ تقييم";
    const t3 = "وفي القاهرة";
    await ask(handler, t1);
    await ask(handler, t2);
    const r3: any = await ask(handler, t3);
    const card3 = db.rows("messages").find((m: any) => m.id === r3.messageId);
    expect(card3.plan.customerWords).toEqual([t1, t2, t3]);
  });

  it("R-4 (counter): completed mission A followed by a NEW request splits as today", async () => {
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "data_request" }) }).call);
    const { db, handler } = setup();
    const t1 = "عايز ١٠ شركات برمجيات في مصر";
    const t2 = "هات ١٠٠ تغريدة على إكس عن الذكاء الاصطناعي";
    await ask(handler, t1);
    db.rows("missions")[0].status = "completed";
    db.rows("messages")[0].created_at = "2026-12-02T10:00:00.000Z";
    db.rows("messages")[1].created_at = "2026-12-02T10:00:01.000Z";
    const r2: any = await ask(handler, t2);
    const card2 = db.rows("messages").find((m: any) => m.id === r2.messageId);
    expect(card2.plan.customerWords).toEqual([t2]);
    expect(card2.plan.earlierWords).toEqual([t1]);
  });

  it("R-5 (counter): follow-up of an ENDED request (FOLLOW_UP_STARTED_AR) splits as today", async () => {
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "data_request" }) }).call);
    const { db, handler } = setup();
    const t1 = "هات ٢٠ تغريدة على إكس عن القهوة";
    const t2 = "نفس الطلب بس خليهم ٣٠";
    await ask(handler, t1);
    db.rows("missions")[0].status = "completed";
    db.rows("messages")[0].created_at = "2026-12-02T10:00:00.000Z";
    db.rows("messages")[1].created_at = "2026-12-02T10:00:01.000Z";
    const r2: any = await ask(handler, t2);
    expect(r2.contentAr).toContain(FOLLOW_UP_STARTED_AR);
    const card2 = db.rows("messages").find((m: any) => m.id === r2.messageId);
    expect(card2.plan.customerWords).toEqual([t2]);
    expect(card2.plan.earlierWords).toEqual([t1]);
  });

  it("R-6 (A3): words-less card A + older mission B with «خليها ٢٠٠ شركة» never leaks B into A's revision or planning", async () => {
    const db: any = createMemoryDb();
    db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة", status: "active" }]);
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    db.seed("missions", [
      { id: "msn_bbbbbbbbbbbbbbbbbbbb", user_id: "u1", status: "completed", request_text: "شركات", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف", created_at: "2026-12-02T10:01:00.000Z" },
    ]);
    db.seed("messages", [
      { id: "m1", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "شركات", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "m2", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "B", plan: { agentMissionId: "msn_bbbbbbbbbbbbbbbbbbbb", customerWords: ["شركات"] }, created_at: "2026-12-02T10:00:01.000Z" },
      { id: "m3", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "خليها ٢٠٠ شركة", created_at: "2026-12-02T10:00:02.000Z" },
      { id: "m4", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف", created_at: "2026-12-02T10:01:00.000Z" },
      { id: "m5", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: "2026-12-02T10:01:01.000Z" },
    ]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
    const handler = new ChatHandler(db);
    handler.agentChat = { enabled: true };
    const r: any = await ask(handler, "ويكون عندهم تقييمات");
    const cardNew = db.rows("messages").find((m: any) => m.id === r.messageId);
    expect(cardNew.plan.customerWords).toEqual(["ويكون عندهم تقييمات"]);

    const lookup: PlanLookup = {
      call: () => ({ id: "call_0001", endpointId: "tomba.companies.search.reveal", ok: true, costUsd: 0.001, rows: 10, params: {} }),
      evidenceText: () => "1 https://acme.example Acme EG",
      endpointAllowed: () => true,
      requestText: "عايز ١٠ شركات برمجيات في مصر",
      sizeCount: sizeCountOf([{ key: "company_size", names: [], values: ["51 to 200"], said: "من ٥١ لـ٢٠٠ موظف" }], cardNew.plan.customerWords) ?? undefined,
    };
    const checked = validateAndPricePlan({
      summary_ar: "شركات برمجيات.",
      stages: [{
        key: "companies",
        title_ar: "شركات برمجيات",
        endpoint_id: "tomba.companies.search.reveal",
        expected_rows: 10,
        parent_key: null,
        deliver: true,
        columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع" }, { key: "country", title_ar: "الدولة" }],
        sample_rows: [{ id: "1", name: "Acme", website: "https://acme.example", country: "EG" }],
        measured_by: ["call_0001"],
      }],
    }, lookup);
    expect(checked.ok, JSON.stringify(checked)).toBe(true);
    if (checked.ok) expect(checked.plan.stages[0].planned_rows).not.toBe(200);
  });

  it("R-6b: forged card with matching agentMissionId from another user or conversation is never inherited", async () => {
    const db: any = createMemoryDb();
    db.seed("conversations", [
      { id: "conv1", user_id: "u1", title: "محادثة ١", status: "active" },
      { id: "conv2", user_id: "u2", title: "محادثة ٢", status: "active" },
    ]);
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }, { id: "u2", email: "b@example.com" }]);
    db.seed("missions", [
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز ١٠ شركات", created_at: "2026-12-02T10:01:00.000Z" },
    ]);
    db.seed("messages", [
      { id: "m_forged_conv", conversation_id: "conv2", user_id: "u1", role: "assistant", content_ar: "X", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa", customerWords: ["كلمات مسروقة ١"] }, created_at: "2026-12-02T10:00:50.000Z" },
      { id: "m_forged_user", conversation_id: "conv1", user_id: "u2", role: "assistant", content_ar: "Y", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa", customerWords: ["كلمات مسروقة ٢"] }, created_at: "2026-12-02T10:00:55.000Z" },
      { id: "m_u1", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ١٠ شركات", created_at: "2026-12-02T10:01:00.000Z" },
      { id: "m_a1", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: "2026-12-02T10:01:01.000Z" },
    ]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
    const handler = new ChatHandler(db);
    handler.agentChat = { enabled: true };
    const r: any = await ask(handler, "وفي القاهرة");
    const cardNew = db.rows("messages").find((m: any) => m.id === r.messageId);
    expect(cardNew.plan.customerWords).toEqual(["وفي القاهرة"]);
  });

  it("G3: intervening mission B card or unassigned user turn between anchor A and revision excludes intervening turns", async () => {
    const db: any = createMemoryDb();
    db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة", status: "active" }]);
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    db.seed("missions", [
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
    ]);
    db.seed("messages", [
      { id: "m1", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "m2", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa", customerWords: ["عايز ١٠ شركات"] }, created_at: "2026-12-02T10:00:01.000Z" },
      { id: "m3", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "خليها ٢٠٠ شركة", created_at: "2026-12-02T10:00:02.000Z" },
      { id: "m4", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "B", plan: { agentMissionId: "msn_bbbbbbbbbbbbbbbbbbbb", customerWords: ["خليها ٢٠٠ شركة"] }, created_at: "2026-12-02T10:00:03.000Z" },
      { id: "m5", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "إجابة على A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: "2026-12-02T10:00:03.500Z" },
    ]);
    db.seed("messages", [
      { id: "u_cur", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "وفي القاهرة", created_at: "2026-12-02T10:00:04.000Z" },
      { id: "a_cur", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "", created_at: "2026-12-02T10:00:05.000Z" },
    ]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
    const r = await agentChatTurn({
      sb: db,
      userId: "u1",
      conversationId: "conv1",
      userMsgId: "u_cur",
      assistantMsgId: "a_cur",
      message: "وفي القاهرة",
    });
    expect(r.ok).toBe(true);
    const cardNew = db.rows("messages").find((m: any) => m.id === "a_cur");
    expect(cardNew.plan.customerWords).toEqual(["عايز ١٠ شركات", "وفي القاهرة"]);
  });

  it("R-7: continuedCustomerWords returns null for null prior and caps at CUSTOMER_WORDS_MAX_TURNS (8)", () => {
    expect(continuedCustomerWords(null, [], "hi")).toBeNull();
    const res = continuedCustomerWords({ current: ["1", "2", "3", "4", "5", "6", "7"], earlier: ["e1"] }, ["8"], "9");
    expect(res).not.toBeNull();
    expect(res!.current).toHaveLength(CUSTOMER_WORDS_MAX_TURNS);
    expect(res!.current).toEqual(["2", "3", "4", "5", "6", "7", "8", "9"]);
    expect(res!.earlier).toEqual(["e1"]);
  });

  it("R-8 (A7): user turn linked to A between anchor A and revision is kept in customerWords", async () => {
    const db: any = createMemoryDb();
    db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة", status: "active" }]);
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    db.seed("missions", [
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
    ]);
    db.seed("messages", [
      { id: "m1", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "m2", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa", customerWords: ["عايز ١٠ شركات"] }, created_at: "2026-12-02T10:00:01.000Z" },
      { id: "m3", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "ومن القاهرة بس", created_at: "2026-12-02T10:00:02.000Z" },
      { id: "m4", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "تم تسجيل إجابتك", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: "2026-12-02T10:00:03.000Z" },
      { id: "u_cur", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "وزودهم ٢٠", created_at: "2026-12-02T10:00:04.000Z" },
      { id: "a_cur", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "", created_at: "2026-12-02T10:00:05.000Z" },
    ]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
    const r = await agentChatTurn({
      sb: db,
      userId: "u1",
      conversationId: "conv1",
      userMsgId: "u_cur",
      assistantMsgId: "a_cur",
      message: "وزودهم ٢٠",
    });
    expect(r.ok).toBe(true);
    const cardNew = db.rows("messages").find((m: any) => m.id === "a_cur");
    expect(cardNew.plan.customerWords).toEqual(["عايز ١٠ شركات", "ومن القاهرة بس", "وزودهم ٢٠"]);
  });

  it("R-9 (N5): inherited «من غير تكرار» sets priorDelivery (asksNoRepeat) on the new mission", async () => {
    let turn = 0;
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: turn++ < 2 ? "data_request" : "edit_of_open_request" }) }).call);
    const { db, handler } = setup();
    const r0: any = await ask(handler, "هات ٥ شركات قديمة");
    db.rows("missions")[0].status = "completed";
    await ask(handler, "عايز ١٠ شركات برمجيات في مصر من غير تكرار");
    const r2: any = await ask(handler, "وفي القاهرة بس");
    const card2 = db.rows("messages").find((m: any) => m.id === r2.messageId);
    expect(card2.plan.priorDelivery?.missionIds).toContain(r0.agentMission.id);
  });

  it("R-10: continued card 30 messages back (beyond 24-row window) is still inherited", async () => {
    const db: any = createMemoryDb();
    db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة", status: "active" }]);
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    db.seed("missions", [
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
    ]);
    const msgs: any[] = [
      { id: "m0", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "m1", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa", customerWords: ["عايز ١٠ شركات"] }, created_at: "2026-12-02T10:00:01.000Z" },
    ];
    for (let i = 0; i < 30; i += 1) {
      const s = String(i + 2).padStart(2, "0");
      msgs.push({ id: `ma_${i}`, conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: `جواب ${i}`, plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: `2026-12-02T10:00:${s}.500Z` });
    }
    msgs.push({ id: "u_cur", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "وفي القاهرة", created_at: "2026-12-02T10:01:00.000Z" });
    msgs.push({ id: "a_cur", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "", created_at: "2026-12-02T10:01:01.000Z" });
    db.seed("messages", msgs);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
    const r = await agentChatTurn({
      sb: db,
      userId: "u1",
      conversationId: "conv1",
      userMsgId: "u_cur",
      assistantMsgId: "a_cur",
      message: "وفي القاهرة",
    });
    expect(r.ok).toBe(true);
    const cardNew = db.rows("messages").find((m: any) => m.id === "a_cur");
    expect(cardNew.plan.customerWords).toEqual(["عايز ١٠ شركات", "وفي القاهرة"]);
  });

  it("P0 (Gate 2 r1): words-less A + newer pending B row «عايز ٢٠٠ شركة عقارات» never imports B (20 rows / hold 200, control matches)", async () => {
    const runCase = async (withNewerB: boolean) => {
      const db: any = createMemoryDb();
      db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة", status: "active" }]);
      db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
      db.seed("missions", [
        { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز شركات برمجيات من ٥١ لـ٢٠٠ موظف", created_at: "2026-12-02T10:00:00.000Z" },
      ]);
      const msgs: any[] = [
        { id: "m1", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز شركات برمجيات من ٥١ لـ٢٠٠ موظف", created_at: "2026-12-02T10:00:00.000Z" },
        // Legacy/answer-only A card with NO customerWords
        { id: "m2", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: "2026-12-02T10:00:01.000Z" },
        { id: "u_cur", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "ويكون عندهم موقع", created_at: "2026-12-02T10:00:02.000Z" },
        { id: "a_cur", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "", created_at: "2026-12-02T10:00:03.000Z" },
      ];
      if (withNewerB) {
        msgs.push({ id: "u_later_b", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ٢٠٠ شركة عقارات", created_at: "2026-12-02T10:00:04.000Z" });
      }
      db.seed("messages", msgs);
      setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
      const r = await agentChatTurn({
        sb: db,
        userId: "u1",
        conversationId: "conv1",
        userMsgId: "u_cur",
        assistantMsgId: "a_cur",
        message: "ويكون عندهم موقع",
      });
      expect(r.ok).toBe(true);
      const cardNew = db.rows("messages").find((m: any) => m.id === "a_cur");
      expect(cardNew.plan.customerWords).toEqual(["ويكون عندهم موقع"]);
      expect(cardNew.plan.customerWords.join(" ")).not.toContain("٢٠٠");

      const lookup: PlanLookup = {
        call: () => ({ id: "call_0001", endpointId: "tomba.companies.search.reveal", ok: true, costUsd: 0.001, rows: 10, params: {} }),
        evidenceText: () => "1 https://acme.example Acme EG",
        endpointAllowed: () => true,
        requestText: "عايز شركات برمجيات من ٥١ لـ٢٠٠ موظف",
        sizeCount: sizeCountOf([{ key: "company_size", names: [], values: ["51 to 200"], said: "من ٥١ لـ٢٠٠ موظف" }], cardNew.plan.customerWords) ?? undefined,
      };
      const checked = validateAndPricePlan({
        summary_ar: "شركات برمجيات.",
        stages: [{
          key: "companies",
          title_ar: "شركات برمجيات",
          endpoint_id: "tomba.companies.search.reveal",
          expected_rows: 20,
          parent_key: null,
          deliver: true,
          columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع" }, { key: "country", title_ar: "الدولة" }],
          sample_rows: [{ id: "1", name: "Acme", website: "https://acme.example", country: "EG" }],
          measured_by: ["call_0001"],
        }],
      }, lookup);
      expect(checked.ok, JSON.stringify(checked)).toBe(true);
      if (checked.ok) {
        expect(checked.plan.stages[0].planned_rows).toBe(20);
        expect(checked.plan.quantity).toBeUndefined();
        expect(checked.plan.price.reservePoints).toBe(200);
      }
    };
    await runCase(true);
    await runCase(false);
  });

  it("P0 rule 2: when submitted user row is missing, authenticated A inherits prior words only without appending intervening rows", async () => {
    const db: any = createMemoryDb();
    db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة", status: "active" }]);
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    db.seed("missions", [
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "plan_ready", request_text: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
    ]);
    db.seed("messages", [
      { id: "m1", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "عايز ١٠ شركات", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "m2", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "A", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa", customerWords: ["عايز ١٠ شركات"] }, created_at: "2026-12-02T10:00:01.000Z" },
      { id: "m3", conversation_id: "conv1", user_id: "u1", role: "user", content_ar: "ومن القاهرة بس", created_at: "2026-12-02T10:00:02.000Z" },
      { id: "m4", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "تم تسجيل إجابتك", plan: { agentMissionId: "msn_aaaaaaaaaaaaaaaaaaaa" }, created_at: "2026-12-02T10:00:03.000Z" },
      { id: "a_cur", conversation_id: "conv1", user_id: "u1", role: "assistant", content_ar: "", created_at: "2026-12-02T10:00:05.000Z" },
    ]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "edit_of_open_request" }) }).call);
    const r = await agentChatTurn({
      sb: db,
      userId: "u1",
      conversationId: "conv1",
      userMsgId: "u_missing",
      assistantMsgId: "a_cur",
      message: "وزودهم ٢٠",
    });
    expect(r.ok).toBe(true);
    const cardNew = db.rows("messages").find((m: any) => m.id === "a_cur");
    expect(cardNew.plan.customerWords).toEqual(["عايز ١٠ شركات", "وزودهم ٢٠"]);
  });
});
