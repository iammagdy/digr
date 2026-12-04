import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createMemoryDb, type MemoryDb } from "./helpers/memoryDb";

const state = vi.hoisted(() => ({ user: null as any, db: null as any }));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: state.user }, error: null })), updateUser: vi.fn(async () => ({ data: { user: state.user }, error: null })) } })),
  createAdminClient: vi.fn(() => state.db),
}));
// the chat route, with the rollback constant as shipped (true): no pin here
import { POST } from "../src/app/api/chat/route";
const post = (body: unknown, extra: Record<string, string> = {}) => POST(new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...extra } }));
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { DeadlineExceededError } from "../src/functions/shared/deadline";

/**
 * DT-20261204-mission-progress-3, item 8. A slow chat reply (live: 28 s on the first try, answered on the second) had no measured cause. The route now writes ONE server-log line per turn that reached the
 * answering step or failed: {tag:"chat_turn_total", requestId, ok, status, step, reason?, totalMs, authMs, rateLimitMs, handlerMs, deadline}. Counts and codes only; never in the response.
 */
describe("the chat route's one measured line per turn", () => {
  let db: MemoryDb;
  beforeEach(() => { db = createMemoryDb(); state.db = db; db.seed("profiles", [{ id: "u1", email: "a@example.com" }]); state.user = { id: "u1", email: "a@example.com", email_confirmed_at: "2026-10-01T00:00:00Z", user_metadata: {} }; });
  afterEach(() => { vi.restoreAllMocks(); });
  const linesOf = (spy: { mock: { calls: unknown[][] } }): Array<Record<string, any>> => spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"chat_turn_total"')).map((l) => JSON.parse(l));

  it("MUST PASS: a served turn writes one line with the request id, the total, the stage times and the handler time; the message, the user and the conversation are not in it; the response has no timing", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const message = "هات ٣٠٠ تغريدة عن محمد صلاح بعد انتقاله لتركيا";
    const res = await post({ message });
    const body = await res.json();
    expect(res.status).toBe(200);
    const lines = linesOf(info);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ tag: "chat_turn_total", requestId: body.requestId, ok: true, status: 200, step: "chat_handler", deadline: false });
    for (const k of ["totalMs", "authMs", "rateLimitMs", "handlerMs"]) expect(typeof lines[0][k], k).toBe("number");
    expect(lines[0].totalMs).toBeGreaterThanOrEqual(lines[0].handlerMs);
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain("محمد");
    expect(text).not.toContain("u1");
    expect(text).not.toContain("a@example.com");
    expect(JSON.stringify(body)).not.toContain("chat_turn_total");
    expect(res.headers.get("server-timing")).toBeNull();
  });

  it("MUST PASS: a turn that hits its deadline writes ok:false, status 504, reason deadline_exceeded, deadline:true and a handler time (the 28 s case now has a measured cause); the customer's error answer is unchanged", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(ChatHandler.prototype, "handleUserMessage").mockRejectedValue(new DeadlineExceededError("chat_handler", 50_000));
    const res = await post({ message: "هات ٣٠٠ تغريدة عن محمد صلاح بعد انتقاله لتركيا" });
    const body = await res.json();
    expect(res.status).toBe(504);
    expect(body).toMatchObject({ success: false, reason: "deadline_exceeded", step: "chat_handler" });
    const lines = linesOf(info);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ requestId: body.requestId, ok: false, status: 504, step: "chat_handler", reason: "deadline_exceeded", deadline: true });
    expect(typeof lines[0].handlerMs).toBe("number");
  });

  it("COUNTER: a request refused before the answering step (empty message) writes no line and is answered as before", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await post({ message: "   " });
    expect(res.status).toBe(400);
    expect(linesOf(info)).toEqual([]);
  });
});
