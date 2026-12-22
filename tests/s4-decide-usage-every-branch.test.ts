import { afterEach, describe, expect, it, vi } from "vitest";
import { decideTurn } from "../src/lib/agentMission/conversationModel";
import { agentChatTurn, prepareAgentTurn } from "../src/lib/agentMission/chatTurn";
import { setChatModelForTesting, type ChatModelCall } from "../src/lib/agentMission/chatModel";
import { createMemoryDb } from "./helpers/memoryDb";

/**
 * DT-20261222-S4 A3: what a decision cost is on the turn on EVERY branch of `decideTurn` (a model decision, a keyword fallback after a billed call,
 * the alone-reading, with or without a result file open), counted once, and handed out of `agentChatTurn` only when that turn made the decision itself.
 */
const answer = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: "other", reason: "r", reply: "", count: null, ...extra });
type Step = { kind: "ok"; text?: string; usage: { inputTokens: number; outputTokens: number } } | { kind: "fail" };
function scripted(steps: Step[]): ChatModelCall & ReturnType<typeof vi.fn> {
  let i = 0;
  return vi.fn(async () => {
    const s = steps[Math.min(i++, steps.length - 1)];
    if (s.kind === "fail") return { ok: false as const, failure: "http_529" };
    return { ok: true as const, text: s.text ?? answer(), usage: s.usage };
  }) as any;
}
afterEach(() => setChatModelForTesting(null));

const ctx = { message: "رتبهم زي ما تحب", balancePoints: 100, open: null };

describe("decideTurn: usage is on every branch", () => {
  it("a model decision with no result open reports the tokens of its call", async () => {
    const d = await decideTurn(ctx, scripted([{ kind: "ok", usage: { inputTokens: 700, outputTokens: 40 } }]));
    expect(d.source).toBe("model");
    expect(d.usage).toEqual({ inputTokens: 700, outputTokens: 40 });
  });

  it("a billed reply the code could not read ends in the keyword rules, and the billed tokens are still counted", async () => {
    const model = scripted([{ kind: "ok", text: "عذرًا، لا أستطيع.", usage: { inputTokens: 500, outputTokens: 30 } }]);
    const d = await decideTurn(ctx, model);
    expect(d.source).not.toBe("model");
    // every try is billed: the sum is exactly the tries made (the decision retries an unreadable reply once)
    const tries = model.mock.calls.length;
    expect(tries).toBeGreaterThanOrEqual(1);
    expect(d.usage).toEqual({ inputTokens: 500 * tries, outputTokens: 30 * tries });
  });

  it("a call that failed bills nothing: zeros, not a missing field", async () => {
    const d = await decideTurn(ctx, scripted([{ kind: "fail" }]));
    expect(d.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it("the alone-reading is added ONCE to the same total (two calls, one sum, no double count)", async () => {
    // two unreadable tries (the first and its one retry), then the message read alone: three billed calls, one sum
    const model = scripted([
      { kind: "ok", text: "عذرًا، لا أستطيع.", usage: { inputTokens: 500, outputTokens: 30 } },
      { kind: "ok", text: "عذرًا، لا أستطيع.", usage: { inputTokens: 500, outputTokens: 30 } },
      { kind: "ok", usage: { inputTokens: 300, outputTokens: 20 } },
    ]);
    const d = await decideTurn({ ...ctx, history: [{ role: "user", content: "مرحبا" }] }, model);
    expect(model).toHaveBeenCalledTimes(3);
    expect(d.source).toBe("model");
    expect(d.usage).toEqual({ inputTokens: 1300, outputTokens: 80 });
  });
});

describe("agentChatTurn hands the decision's usage out once, only when it made the decision", () => {
  const USER = "u1";
  function world() {
    const db: any = createMemoryDb();
    db.seed("conversations", [{ id: "conv1", user_id: USER, title: "x", status: "active" }]);
    db.seed("profiles", [{ id: USER, email: "a@example.com" }]);
    db.seed("credit_ledger", [{ user_id: USER, delta: 5000 }]);
    for (const t of ["plans_quotes", "jobs", "missions", "messages"]) db.seed(t, []);
    return db;
  }
  const input = (db: any, message: string) => ({ sb: db, userId: USER, conversationId: "conv1", userMsgId: "um1", assistantMsgId: "am1", message });
  const MESSAGE = "عايز ٥٠ شركة مقاولات في مصر";

  it("not prepared: the internal decision's tokens go to the callback exactly once", async () => {
    setChatModelForTesting(scripted([{ kind: "ok", text: answer({ type: "data_request" }), usage: { inputTokens: 900, outputTokens: 60 } }]));
    const seen: any[] = [];
    const r = await agentChatTurn({ ...input(world(), MESSAGE), onDecisionUsage: (u: any) => seen.push(u) });
    expect(r.ok).toBe(true);
    expect(seen).toEqual([{ inputTokens: 900, outputTokens: 60 }]);
  });

  it("a prepared decision is NOT counted again by the agent's turn (the handler counted it when it made it)", async () => {
    const db = world();
    setChatModelForTesting(scripted([{ kind: "ok", text: answer({ type: "data_request" }), usage: { inputTokens: 900, outputTokens: 60 } }]));
    const prepared = await prepareAgentTurn(input(db, MESSAGE));
    expect(prepared?.decision.usage).toEqual({ inputTokens: 900, outputTokens: 60 });
    const seen: any[] = [];
    const r = await agentChatTurn({ ...input(db, MESSAGE), prepared, onDecisionUsage: (u: any) => seen.push(u) });
    expect(r.ok).toBe(true);
    expect(seen).toEqual([]);
  });

  it("a callback that throws never breaks the turn", async () => {
    setChatModelForTesting(scripted([{ kind: "ok", text: answer({ type: "data_request" }), usage: { inputTokens: 1, outputTokens: 1 } }]));
    const r = await agentChatTurn({ ...input(world(), MESSAGE), onDecisionUsage: () => { throw new Error("boom"); } });
    expect(r.ok).toBe(true);
  });
});
