import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// search_catalog and the agent turn are intercepted before chatHandler loads them.
vi.mock("../src/functions/shared/catalogClient", () => ({
  searchCatalog: vi.fn(),
  getCachedCatalogEndpoints: vi.fn(() => []),
}));
vi.mock("../src/lib/agentMission/chatTurn", async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, agentChatTurn: vi.fn(async () => ({ ok: true, contentAr: "تمام", missionId: "m1" })) };
});

import { searchCatalog } from "../src/functions/shared/catalogClient";
import { agentChatTurn } from "../src/lib/agentMission/chatTurn";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { SPEND_CAP_REASON_AR, SPEND_CAP_UNAVAILABLE_AR, resetSpendReadCacheForTesting } from "../src/functions/shared/rateLimits";
import { createChatDb } from "./helpers/chatSession";
import { createMemoryDb } from "./helpers/memoryDb";

const mockedSearch = vi.mocked(searchCatalog);
const mockedAgent = vi.mocked(agentChatTurn);

const ENDPOINT: any = {
  slug: "facebook-post-comments", id: "e1", nameAr: "تعليقات", nameEn: "c", platform: "facebook", summaryAr: "x",
  billingUnit: "page", catalogPriceUsd: 100, pointsPerUnit: 11, pagination: { type: "cursor", maxLimit: 50 },
  observedSuccessRate: 0.9, method: "GET", paramsSchema: { type: "object", properties: { postUrl: { type: "string" } }, required: ["postUrl"] },
};
const QUESTION = "ما أفضل طريقة لتنظيم بحث السوق؟";
const SEARCH = { type: "search_catalog", query: "تعليقات فيسبوك", platform: "facebook" };
const ANSWER = { type: "answer_question", answerAr: "تمام", intent: "chat" };

/** The day's spend is whatever llm_usage rows exist: seeded rows stand for the other customers' spend. */
async function seededDb(spentUsd: number, userId = "u_cap") {
  const db = createChatDb();
  await db.createRow({ tableId: "conversations", rowId: "c_cap", data: { userId, title: "x", status: "active", totalTokens: 0 } });
  if (spentUsd > 0) await db.createRow({ tableId: "llm_usage", rowId: "seed", data: { userId: "someone", costUsd: spentUsd, createdAt: new Date().toISOString() } });
  return db;
}
const capReads = (db: any) => db.listRows.mock.calls.filter((c: any[]) => c[0]?.tableId === "llm_usage").length;
const usageRows = (db: any) => ((db.store.get("llm_usage") || []) as any[]).filter((r) => r.$id !== "seed");
const messages = (db: any, role: string) => ((db.store.get("messages") || []) as any[]).filter((r) => r.role === role);

function handlerWith(db: any, outputs: any[], costUsd: number) {
  const handler = new ChatHandler(db);
  const calls = vi.fn(async () => {
    const output = outputs[Math.min(calls.mock.calls.length - 1, outputs.length - 1)];
    return { output, inputTokens: 1000, outputTokens: 50, costUsd, model: "claude-haiku-5-5", promptVersion: "t" };
  });
  (handler as any).llm.executeTurn = calls;
  return { handler, calls };
}
const send = (handler: ChatHandler, extra: any = {}) => handler.handleUserMessage({ userId: "u_cap", conversationId: "c_cap", message: QUESTION, userBalance: 500, ...extra });

beforeEach(() => {
  resetSpendReadCacheForTesting();
  mockedSearch.mockResolvedValue([ENDPOINT] as any);
  mockedAgent.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("S4 A4: the cap is checked before every model call of a turn", () => {
  it("room for one call: the second call is refused with the exact customer text, nothing is lost", async () => {
    const db = await seededDb(19.99);
    const { handler, calls } = handlerWith(db, [SEARCH], 0.02);
    const res: any = await send(handler);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(res.contentAr).toBe(SPEND_CAP_REASON_AR);
    expect(res.outputType).toBe("answer_question");
    // the stored assistant message is the same text; the customer's message is marked failed with it
    expect(messages(db, "assistant").at(-1)?.content).toBe(SPEND_CAP_REASON_AR);
    const user = messages(db, "user").at(-1);
    expect(user?.requestStatus).toBe("failed");
    expect(user?.requestError).toBe(SPEND_CAP_REASON_AR);
    // exactly one usage row, with what call 1 really cost
    const rows = usageRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].costUsd).toBe(0.02);
    expect(rows[0].inputTokens).toBe(1000);
  });

  // S4 G2-r1 P2-b: the day's total plus this turn's spend EQUALS the cap exactly: the cap is used up, so the next call is refused
  it("the total reaches the cap exactly (equal, not above): the second call is refused", async () => {
    const db = await seededDb(19.98);
    const { handler, calls } = handlerWith(db, [SEARCH], 0.02);
    const res: any = await send(handler);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(res.contentAr).toBe(SPEND_CAP_REASON_AR);
  });

  it("a big catalog estimate with room left is NOT refused (no per-call estimate is compared)", async () => {
    const db = await seededDb(15);
    const { handler, calls } = handlerWith(db, [SEARCH, SEARCH, ANSWER], 0.01);
    const res: any = await send(handler);
    expect(calls.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(res.contentAr).not.toBe(SPEND_CAP_REASON_AR);
    expect(usageRows(db)).toHaveLength(1);
  });

  it("a normal turn is unchanged: one call, one row, one answer", async () => {
    const db = await seededDb(0);
    const { handler, calls } = handlerWith(db, [ANSWER], 0.0009);
    const res: any = await send(handler);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(res.outputType).toBe("answer_question");
    expect(res.contentAr).toBe("تمام");
    expect(usageRows(db)).toHaveLength(1);
    expect(usageRows(db)[0].costUsd).toBe(0.0009);
  });

  it("a cap read that fails before the second call refuses with the protection text (fail closed)", async () => {
    const db = await seededDb(1);
    const real = db.listRows.getMockImplementation()!;
    let usageReads = 0;
    db.listRows.mockImplementation(async (arg: any) => {
      if (arg.tableId === "llm_usage" && ++usageReads >= 2) throw new Error("storage down");
      return real(arg);
    });
    const { handler, calls } = handlerWith(db, [SEARCH], 0.01);
    const res: any = await send(handler);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(res.contentAr).toBe(SPEND_CAP_UNAVAILABLE_AR);
    expect(messages(db, "user").at(-1)?.requestStatus).toBe("failed");
    const rows = usageRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].costUsd).toBe(0.01);
  });

  it("a turn that makes no model call does no cap read", async () => {
    const db = await seededDb(1);
    const { handler, calls } = handlerWith(db, [ANSWER], 0.01);
    const res: any = await send(handler, { message: "مساء الخير" });
    expect(calls).not.toHaveBeenCalled();
    expect(res.outputType).toBe("answer_question");
    expect(capReads(db)).toBe(0);
  });

});

/** The agent's turn (calculatorPlanOnly) on the Supabase-style fake: the day's spend is a seeded llm_usage row. */
function agentWorld(spentUsd: number) {
  const db: any = createMemoryDb();
  db.seed("conversations", [{ id: "conv1", user_id: "u1", title: "محادثة جديدة", status: "active" }]);
  db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
  if (spentUsd > 0) db.seed("llm_usage", [{ id: "seed", user_id: "someone", cost_usd: spentUsd, created_at: new Date().toISOString() }]);
  const handler = new ChatHandler(db);
  (handler as any).llm.executeTurn = vi.fn(async () => { throw new Error("the old model path ran"); });
  handler.agentChat = { enabled: true };
  const ask = () => handler.handleUserMessage({ userId: "u1", conversationId: "conv1", message: "هات ١٠٠ تغريدة عن كرة القدم", userBalance: 40_000, calculatorPlanOnly: true });
  return { db, ask };
}

describe("S4 A4 (P2-1, P2-3): the agent's own turn", () => {
  it("P2-1: the cap is checked BEFORE the agent's internal decision call", async () => {
    const { db, ask } = agentWorld(20.5);
    const res: any = await ask();
    expect(mockedAgent).not.toHaveBeenCalled();
    expect(res.contentAr).toBe(SPEND_CAP_REASON_AR);
    const user = db.rows("messages").find((m: any) => m.role === "user");
    expect(user.request_status).toBe("failed");
    expect(user.request_error).toBe(SPEND_CAP_REASON_AR);
  });

  it("P2-1 control: with room the agent's turn runs, and its decision cost lands on the turn's row", async () => {
    mockedAgent.mockImplementationOnce((async (input: any) => {
      input.onDecisionUsage?.({ inputTokens: 2000, outputTokens: 100 });
      return { ok: true, contentAr: "تمام", missionId: "m1" };
    }) as any);
    const { db, ask } = agentWorld(1);
    await ask();
    expect(mockedAgent).toHaveBeenCalledTimes(1);
    const rows = db.rows("llm_usage").filter((r: any) => r.id !== "seed");
    expect(rows).toHaveLength(1);
    expect(rows[0].tokens_in).toBe(2000);
    expect(rows[0].tokens_out).toBe(100);
    expect(rows[0].cost_usd).toBeGreaterThan(0);
    expect(rows[0].model).not.toBe("agent");
  });

  it("P2-3: a cap stop is answered as a cap stop, never as a completed follow-up", async () => {
    const { db, ask } = agentWorld(20.5);
    const res: any = await ask();
    expect(res.contentAr).toBe(SPEND_CAP_REASON_AR);
    expect(db.rows("messages").find((m: any) => m.role === "user").request_status).not.toBe("completed");
  });
});
