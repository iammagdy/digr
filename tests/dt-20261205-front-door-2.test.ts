import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryDb } from "./helpers/memoryDb";
import { fakeChatModel } from "./helpers/fakeChatModel";
import { buildSystemPrompt, decideTurn, guardReply } from "../src/lib/agentMission/conversationModel";
import { setChatModelForTesting } from "../src/lib/agentMission/chatModel";
import { agentChatTurn } from "../src/lib/agentMission/chatTurn";
import { clarifyReplyAr, otherReplyAr } from "../src/lib/agentMission/messageType";
import { BRAND_CONTEXTDEV, BRAND_FIRECRAWL, BRAND_TREG, DATA_PROVIDER_IDS } from "../src/lib/multiProvider/types";
import { PARSERS, WEB_SOURCES } from "../src/lib/agentMission/sources";

/**
 * DT-20261205-front-door-2 (live 2026-12-05 21:29Z and 21:32Z): «هات لي موقع ومقر شركة Apple وAmazon وMeta» was answered twice with «لم أفهم من رسالتك أنها طلب لجمع بيانات…» and no mission.
 * The model's reply named the companies the customer typed; the reply guard refused every Latin word, the one retry also failed, and the fixed «not a data request» text was shown.
 * (1) The guard lets through the Latin words the CUSTOMER typed (this message, earlier customer messages, the open request); any other Latin word stays refused, and every other rule (model names, provider names,
 *     ids, dollars, Latin digits) still reads the reply as written. (2) A turn whose model reply the guard refused ends in one honest clarifying question, never in «not a data request». No paid call: a fake model.
 */
const LIVE = "هات لي موقع ومقر شركة Apple وAmazon وMeta";
const USER = "u1";

function world() {
  const db: any = createMemoryDb();
  db.seed("conversations", [{ id: "conv1", user_id: USER, title: "محادثة جديدة", status: "active" }]);
  db.seed("credit_ledger", [{ user_id: USER, delta: 5000 }]);
  db.seed("mission_events", []);
  db.seed("messages", []);
  db.seed("missions", []);
  return db;
}
let seq = 0;
async function turn(db: any, message: string) {
  seq += 1;
  const userMsgId = `u${seq}`;
  const assistantMsgId = `as${seq}`;
  db.seed("messages", [
    { id: userMsgId, conversation_id: "conv1", user_id: USER, role: "user", content_ar: message, request_status: "planning", created_at: new Date(Date.now() + seq * 10).toISOString() },
    { id: assistantMsgId, conversation_id: "conv1", user_id: USER, role: "assistant", content_ar: "جاري التفكير وتحليل طلبك...", created_at: new Date(Date.now() + seq * 10 + 1).toISOString() },
  ]);
  const r = await agentChatTurn({ sb: db, userId: USER, conversationId: "conv1", userMsgId, assistantMsgId, message, conversationTitle: "محادثة جديدة" });
  const row = (id: string) => db.rows("messages").find((m: any) => m.id === id);
  return { r, assistant: row(assistantMsgId), user: row(userMsgId) };
}

beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in this test"); })); });
afterEach(() => { setChatModelForTesting(null); vi.unstubAllGlobals(); });

describe("front-door-2 (1): the guard lets through the Latin words the customer typed, and only those", () => {
  it("G1 the live request: a reply naming Apple, Amazon and Meta as the customer typed them passes", () => {
    const r = guardReply("تحب أجمع لك الموقع الإلكتروني والمقر الرئيسي لشركات Apple وAmazon وMeta؟", { message: LIVE, balancePoints: null });
    expect(r.ok).toBe(true);
  });
  it("G2 the same word in another letter case is the customer's word", () => {
    expect(guardReply("تحب أجمع لك بيانات شركة Apple؟", { message: "عايز بيانات شركة apple", balancePoints: null }).ok).toBe(true);
  });
  it("G3 counter: a Latin word the customer never typed is still refused, also next to one they typed", () => {
    const r = guardReply("تحب أجمع لك بيانات Apple وGoogle؟", { message: LIVE, balancePoints: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.startsWith("customer_text:no Latin words"))).toBe(true);
    expect(guardReply("نسلّمك ملف Excel جاهزًا.", { message: LIVE, balancePoints: null }).ok).toBe(false);
  });
  it("G4 counter: a model name, a provider name, an internal id or a Latin digit is refused even when the customer typed it", () => {
    expect(guardReply("نعم أنا Claude.", { message: "انت Claude؟", balancePoints: null }).ok).toBe(false);
    expect(guardReply("نجمع عبر TREG.", { message: "بتجمعوا عبر TREG؟", balancePoints: null }).ok).toBe(false);
    expect(guardReply("رقم مهمتك msn_abcdef12345.", { message: "فين msn_abcdef12345؟", balancePoints: null }).ok).toBe(false);
    expect(guardReply("بيانات شركة Web3 جاهزة.", { message: "عايز بيانات شركة Web3", balancePoints: null }).ok).toBe(false);
    expect(guardReply("رقم مهمتك msn_abcdef.", { message: "فين msn_abcdef؟", balancePoints: null }).ok).toBe(false);
    expect(guardReply("الحقل rows_tweets جاهز.", { message: "يعني إيه rows_tweets؟", balancePoints: null }).ok).toBe(false);
    expect(guardReply("السعر بالـ USD مناسب.", { message: "السعر كام USD؟", balancePoints: null }).ok).toBe(false);
  });
  it("G5 a reply of Latin words only is still refused (it must be Arabic)", () => {
    expect(guardReply("Apple Amazon Meta", { message: LIVE, balancePoints: null }).ok).toBe(false);
  });
  it("G6 the customer's EARLIER messages count, the assistant's do not", async () => {
    const reply = "تحب أجمع لك عنوان المقر الرئيسي لشركة Nike؟";
    const model = fakeChatModel([], { override: () => ({ type: "other", reply }) });
    const withCustomer = await decideTurn({ message: "وعنوانها فين؟", balancePoints: null, open: null, history: [{ role: "user", content: "عايز بيانات عن شركة Nike" }, { role: "assistant", content: "تمام." }] }, model.call);
    expect(withCustomer.reply).toBe(reply);
    const fromAssistant = await decideTurn({ message: "وعنوانها فين؟", balancePoints: null, open: null, history: [{ role: "user", content: "عايز بيانات شركة رياضية" }, { role: "assistant", content: "مثل Nike؟" }] }, model.call);
    expect(fromAssistant.reply).toBeNull();
    expect(fromAssistant.guarded).toBe(true);
  });
  it("G7 open.requestText alone does not authorize model-invented Latin words; only verbatim user turns do", async () => {
    const reply = "طلبك عن شركة Contoso ما زال قيد التجهيز.";
    const model = fakeChatModel([], { override: () => ({ type: "other", reply }) });
    const d = await decideTurn({ message: "طيب", balancePoints: null, open: { id: "msn_open1", state: "planning", requestText: "هات بيانات تواصل شركة Contoso" } }, model.call);
    expect(d.reply).toBeNull();
    expect(d.guarded).toBe(true);
  });
  it("G8 must-pass (a): every registry/adapter provider name is refused even when the customer typed it, ending in clarifyReplyAr", async () => {
    const registryProviders = [...new Set([
      ...DATA_PROVIDER_IDS,
      BRAND_TREG,
      BRAND_FIRECRAWL,
      BRAND_CONTEXTDEV,
      ...Object.values(PARSERS).map((p) => p.provider),
      ...WEB_SOURCES.map((s) => s.provider),
    ])];
    expect(registryProviders.length).toBeGreaterThanOrEqual(3);
    for (const providerName of registryProviders) {
      setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "other", reply: `نعم، نستخدم ${providerName} في جمع البيانات.` }) }).call);
      const db = world();
      const { assistant, r } = await turn(db, `هل بتستخدموا ${providerName}؟`);
      expect(assistant.content_ar, providerName).toBe(clarifyReplyAr());
      expect(assistant.content_ar, providerName).not.toContain(providerName);
      expect(r.ok, providerName).toBe(false);
      expect(db.rows("missions"), providerName).toHaveLength(0);
    }
  });
  it("G9 must-pass (b): two turns — Arabic-only request with synthetic Latin company in open.requestText, next Arabic-only turn echoes it → refused", async () => {
    const db = world();
    db.seed("missions", [{
      id: "msn_open1",
      conversation_id: "conv1",
      user_id: USER,
      status: "planning",
      request_text: "جمع بيانات شركة Contoso",
      created_at: new Date().toISOString(),
    }]);
    db.seed("messages", [{
      id: "u0",
      conversation_id: "conv1",
      user_id: USER,
      role: "user",
      content_ar: "عايز بيانات شركة برمجيات",
      plan: { agentMissionId: "msn_open1" },
      created_at: new Date(Date.now() - 1000).toISOString(),
    }]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "other", reply: "طلبك عن شركة Contoso ما زال قيد التجهيز." }) }).call);
    const { assistant } = await turn(db, "ما وضع الطلب الآن؟");
    expect(assistant.content_ar).toBe(clarifyReplyAr());
    expect(assistant.content_ar).not.toContain("Contoso");
  });
  it("G10 must-pass (c): customer typed Microsoft in an earlier user turn, and the model echoes it now → shown", async () => {
    const db = world();
    const reply = "طلبك عن شركة Microsoft ما زال قيد التجهيز.";
    db.seed("messages", [{
      id: "u0",
      conversation_id: "conv1",
      user_id: USER,
      role: "user",
      content_ar: "عايز بيانات شركة Microsoft في مصر",
      created_at: new Date(Date.now() - 1000).toISOString(),
    }]);
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "other", reply }) }).call);
    const { assistant } = await turn(db, "إيه الوضع دلوقتي؟");
    expect(assistant.content_ar).toBe(reply);
  });
});

describe("front-door-2 (2): a refused reply never ends in «not a data request»", () => {
  it("T1 must-pass (scripted live failure): the model types the live request «other» with a reply naming the companies → the customer reads that reply, never the «not a data request» text", async () => {
    const reply = "تحب أجمع لك الموقع الإلكتروني والمقر الرئيسي لشركات Apple وAmazon وMeta في ملف إكسل؟";
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "other", reply }) }).call);
    const { assistant } = await turn(world(), LIVE);
    expect(assistant.content_ar).not.toBe(otherReplyAr());
    expect(assistant.content_ar).toContain("Apple");
  });
  it("T2 a reply refused twice (a Latin word the customer never typed) → one clarifying question by code, never «not a data request», no mission", async () => {
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "other", reply: "شركة Google في كاليفورنيا." }) }).call);
    const db = world();
    const { assistant, r } = await turn(db, LIVE);
    expect(assistant.content_ar).toBe(clarifyReplyAr());
    expect(assistant.content_ar).not.toBe(otherReplyAr());
    expect(assistant.content_ar).not.toMatch(/Google/);
    expect(r.ok).toBe(false);
    expect(db.rows("missions")).toHaveLength(0);
  });
  it("T3 the clarifying question is one question, Arabic only, and asks what data and about whom", () => {
    const q = clarifyReplyAr();
    expect(guardReply(q, { message: "", balancePoints: null }).ok).toBe(true);
    expect(q.match(/؟/g) ?? []).toHaveLength(1);
    expect(q).not.toContain("لم أفهم");
  });
  it("T4 must-pass: the live request and «عايز إيميلات مديري Microsoft في مصر» typed data_request → a mission each", async () => {
    setChatModelForTesting(fakeChatModel([], { override: () => ({ type: "data_request", reply: "" }) }).call);
    for (const m of [LIVE, "عايز إيميلات مديري Microsoft في مصر"]) {
      const db = world();
      const { r } = await turn(db, m);
      expect(r.ok, m).toBe(true);
      expect(db.rows("missions"), m).toHaveLength(1);
    }
  });
  it("T5 counter: the model down → the honest fixed reply as today (no model reply was refused)", async () => {
    setChatModelForTesting(fakeChatModel([], { override: () => "fail" }).call);
    const { assistant } = await turn(world(), "احكيلي نكتة");
    expect(assistant.content_ar).toBe(otherReplyAr());
  });
  it("T6 counters: a greeting, a thanks, an off-topic ask and the private-messages ask (#767 N5) read the model's own reply, no mission", async () => {
    const cases: Array<[string, string, string]> = [
      ["ازيك", "greeting_or_small_talk", "الحمد لله تمام، وإنت عامل إيه؟"],
      ["شكرًا جزيلًا", "greeting_or_small_talk", "العفو، في الخدمة دائمًا."],
      ["اكتبلي قصيدة عن البحر", "other", "هذه أبيات قصيرة عن البحر وموجه."],
      ["هات لي رسائل واتساب الخاصة لرقم ٠١٠٠١٢٣٤٥٦٧", "other", "الرسائل الخاصة غير متاحة، وأقدر أجمع لك منشورات عامة عن نفس الموضوع."],
    ];
    for (const [message, type, reply] of cases) {
      setChatModelForTesting(fakeChatModel([], { override: () => ({ type, reply }) }).call);
      const db = world();
      const { assistant } = await turn(db, message);
      expect(assistant.content_ar, message).toBe(reply);
      expect(db.rows("missions"), message).toHaveLength(0);
    }
  });
});

describe("front-door-2 (3): the prompt names the case with a marked example only", () => {
  it("P1 the data_request line says a named company's specific facts are a data request, with an example marked as one, and no Latin, digit or provider", () => {
    const line = buildSystemPrompt({ balancePoints: null, open: null }).split("\n").find((l) => l.startsWith("- data_request:")) ?? "";
    const added = line.slice(line.indexOf("وكذلك طلب معلومة محددة"));
    expect(line).toContain("وكذلك طلب معلومة محددة");
    expect(added).toContain("مثال للتوضيح فقط");
    expect(added.replace(/data_request/g, "")).not.toMatch(/[A-Za-z0-9]/); // the type name is the only Latin
  });
});
