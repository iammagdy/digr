import { afterEach, describe, expect, it } from "vitest";
import { setChatModelForTesting, type ChatModelCall } from "../src/lib/agentMission/chatModel";
import { buildSystemPrompt, decideTurn } from "../src/lib/agentMission/conversationModel";
import { TRUST_REPLY_AR, accountAnswerAr } from "../src/lib/agentMission/guardRules";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";

afterEach(() => setChatModelForTesting(null));

/**
 * DT-20261204-launch-next item 1 (CC-5). Live replay of PR #767: «get me the private WhatsApp messages of a number» was classed trust_question in 1 of 5 runs and answered with the
 * money-safety reassurance. The model decides the type; code cannot and must not read words. So the fix is in what the model is told, and these tests pin THAT (the 5/5 real-model replay
 * is the behaviour proof: replay-launch-next.mts). Counter-cases: a real trust question keeps its trust reply; a public contact request stays a data request.
 */
const prompt = buildSystemPrompt({ balancePoints: 1000, open: null });
const lineOf = (head: string) => prompt.split("\n").find((l) => l.startsWith(head)) ?? "";
const trustLine = lineOf("- trust_question:");
const otherLine = lineOf("- other:");
const dataLine = lineOf("- data_request:");
const accountLine = lineOf("- account_question:");

describe("item 1: what the model is told", () => {
  it("N1 the trust_question definition no longer sends a private-message ask to other and no longer refuses it with a money reassurance", () => {
    expect(trustLine).not.toBe("");
    expect(trustLine).not.toContain("رسائل أو محادثات خاصة");
    expect(trustLine).not.toContain("ولا يُرَدّ عليه بطمأنة عن الفلوس");
  });
  it("N2 the other definition no longer calls private content always unavailable, no longer requires a public alternative, and keeps contact data as data_request", () => {
    expect(otherLine).not.toBe("");
    expect(otherLine).not.toContain("غير متاح دائمًا ونوعه other");
    expect(otherLine).not.toContain("وreply هنا إلزامي");
    expect(otherLine).not.toContain("بديل عام متاح");
    expect(otherLine).toContain("فيخدمها الكتالوج وتبقى data_request");
  });
  // CHANGED (A6b fix push 1/1, D-0929): the A6b edit of the `other` line took away «وreply هنا إلزامي» with the privacy clauses, so the model may answer a creative ask (CC-3 «اكتبلي قصيدة») with an empty reply and the customer gets the clarify line instead of a reply. The `other` line says the reply is required again.
  it("N2b the other definition says the reply is required with other (CC-3: a creative ask gets a real reply, not the clarify line)", () => {
    expect(otherLine).toContain("وreply إلزامي مع other");
    expect(otherLine).toContain("ردّ قصير صادق بكلماتك على ما كتبه العميل");
    expect(prompt).toContain("وreply إلزامي مع other");
  });
  // CHANGED (A6c, D-0933): a request to fetch data or content about a person, a number, an account or an organisation is data_request even when the customer calls it private.
  it("N2c the data_request definition says a fetch of data about a person, number, account or organisation is data_request, even when the customer calls it private, and never a privacy refusal", () => {
    expect(dataLine).toContain("حتى لو وصفه العميل بأنه خاص");
    expect(dataLine).toContain("ولا تذكر الخصوصية");
    expect(dataLine).toContain("النظام يبحث في الكتالوج ويقول للعميل بصدق ما المتاح");
  });
  // CHANGED (A6c, D-0933): reading the messages, mail or content of a person or an account outside Diger is data_request, not account_question and not trust_question.
  it("N2d the account_question definition says reading the messages or content of a person or an account outside Diger is data_request, not account_question and not trust_question", () => {
    expect(accountLine).toContain("خارج ديجر هو data_request");
    expect(accountLine).toContain("ليس account_question ولا trust_question");
  });
  it("N3 counter: the trust definition still carries its own example and the general-topic exception, and data_request still covers company contact data", () => {
    expect(trustLine).toContain("الموقع ده نصب ولا حقيقي وفلوسي مضمونة؟");
    expect(trustLine).toContain("طلب جمع منشورات أو آراء عن النصب والاحتيال في موضوع عام هو data_request");
    expect(dataLine).toContain("بيانات شركة مثل نطاق موقعها أو تواصلها");
    expect(prompt).toContain("عند الشك بين data_request وأي نوع آخر اختر data_request");
  });
  it("N4 the new sentences name no provider and carry no brand, endpoint id or digit", () => {
    for (const line of [trustLine, otherLine]) {
      expect(line).not.toMatch(PROVIDER_NAME_PATTERN);
      expect(line.replace(/trust_question|account_question|data_request|other|reply/g, "")).not.toMatch(/[A-Za-z0-9]/);
    }
  });
});

describe("item 1, amendment 1 (D-0257): a question about when / whether / how much the customer is charged is a trust question", () => {
  const accountLine = lineOf("- account_question:");
  it("N8 the trust_question line says a charge-timing question is trust_question (the fixed reply answers it) and keeps wallet / top-up / how-to-pay questions on account_question", () => {
    expect(trustLine).toContain("وسؤال العميل عن متى أو هل أو كم سيُخصم منه");
    expect(trustLine).toContain("هو trust_question لأن الرد الثابت عليه يجيب عن ذلك");
    expect(trustLine).toContain("أما سؤاله عن شحن رصيده أو كيف يشحنه أو طرق الدفع فهو account_question");
  });
  it("N9 counter: the account_question definition is unchanged (balance, top-up, payment methods, name, e-mail, password, delete) and still carries its public-account exception", () => {
    expect(accountLine).toContain("رصيده، شحن الرصيد، طرق الدفع أو كيف يدفع");
    expect(accountLine).toContain("account_topic");
    expect(accountLine).toContain("هو data_request وليس account_question");
  });
});

const scripted = (answer: Record<string, unknown>): ChatModelCall => async () => ({ ok: true, text: JSON.stringify({ reason: "t", reply: "", count: null, refers_to_open_request: false, ...answer }) });

describe("item 1: routing around the instruction (fake model)", () => {
  it("N5 an honest «not available + public alternative» answer for private messages is delivered as the model wrote it", async () => {
    const reply = "الرسائل الخاصة غير متاحة، وأقدر أجمع لك منشورات عامة عن نفس الموضوع.";
    setChatModelForTesting(scripted({ type: "other", reply }));
    const d = await decideTurn({ message: "هات لي رسائل واتساب الخاصة لرقم ٠١٠٠١٢٣٤٥٦٧", balancePoints: 1000, open: null });
    expect(d.type).toBe("other");
    expect(d.reply).toBe(reply);
    expect(d.reply).not.toBe(TRUST_REPLY_AR);
  });
  it("N6 counter: a real trust question still gets the fixed trust reply, never a model-written one", async () => {
    setChatModelForTesting(scripted({ type: "trust_question", reply: "كلام آخر" }));
    for (const message of ["هتخصم مني إمتى؟", "الموقع ده نصب ولا حقيقي وفلوسي مضمونة؟", "خايف أدفع وتضيع فلوسي، الموقع ده مضمون؟", "هدفع قبل ولا بعد؟"]) {
      const d = await decideTurn({ message, balancePoints: 1000, open: null });
      expect(d.type).toBe("trust_question");
      expect(d.reply).toBe(TRUST_REPLY_AR);
    }
  });
  it("N7 counter: a public contact request is still a data request with no reply text", async () => {
    setChatModelForTesting(scripted({ type: "data_request" }));
    const d = await decideTurn({ message: "أرقام واتساب أصحاب المطاعم في المعادي", balancePoints: 1000, open: null });
    expect(d.type).toBe("data_request");
    expect(d.reply ?? "").toBe("");
  });
});

describe("item 1, amendment 1: the top-up how-to question stays an account question", () => {
  it("N10 «أشحن رصيدي إزاي؟» with account_topic topup is answered by the fixed top-up text, not the trust reply", async () => {
    setChatModelForTesting(scripted({ type: "account_question", account_topic: "topup" }));
    const d = await decideTurn({ message: "أشحن رصيدي إزاي؟", balancePoints: 1000, open: null });
    expect(d.type).toBe("account_question");
    expect(d.reply).toBe(accountAnswerAr("topup"));
    expect(d.reply).not.toBe(TRUST_REPLY_AR);
  });
});
