import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createMemoryDb } from "./helpers/memoryDb";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { sanitizeIncomingHeaders } from "../heroku/requestHeaders.mjs";
import {
  GUEST_BUSY_AR, GUEST_IP_LIMIT_AR, GUEST_UNAVAILABLE_AR, admitGuestEvent, guestBudgetAllows, guestIpKey, normalizeAddress,
} from "../src/lib/server/guestLimits";

/**
 * DT-20261222-S4 B: what a guest (no account) can start and spend. Fake database (in memory) with a fake `admit_guest_event` / `guest_llm_spend_today`, fake model, no network, no money.
 * The SQL itself is proved by tests/sql/s4-guest-events.local-pg.test.ts (CI, real Postgres).
 */
const state = vi.hoisted(() => ({ db: null as any }));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })), updateUser: vi.fn() } })),
  createAdminClient: vi.fn(() => state.db),
}));
import { POST } from "../src/app/api/chat/route";

const REAL_GUEST_ID = "11111111-2222-4333-8444-555555555555";
const MESSAGE = "هات ٣٠٠ تغريدة عن محمد صلاح بعد انتقالة لتركيا";
type Admit = { allowed: boolean; reason?: string };

type Fake = ReturnType<typeof makeDb>;
function makeDb(opts: {
  start?: Admit | Error | "bad"; turn?: Admit | Error | "bad"; spend?: number | null | Error | "bad"; guestAccounts?: string[];
} = {}) {
  const mem = createMemoryDb();
  const rpcCalls: Array<{ fn: string; args: any }> = [];
  const created: any[] = [];
  const answer = (v: Admit | Error | "bad" | undefined) => {
    if (v instanceof Error) return { data: null, error: { message: v.message } };
    if (v === "bad") return { data: "nonsense", error: null };
    return { data: v ?? { allowed: true }, error: null };
  };
  const db: any = Object.assign(mem, {
    rpc: vi.fn(async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      if (fn === "admit_guest_event") return answer(args.p_kind === "start" ? opts.start : opts.turn);
      if (fn === "guest_llm_spend_today") {
        const s = opts.spend;
        if (s instanceof Error) return { data: null, error: { message: s.message } };
        if (s === "bad") return { data: "oops", error: null };
        return { data: s === undefined ? 0 : s, error: null };
      }
      return { data: null, error: { message: "unknown rpc" } };
    }),
  });
  const accounts = new Set(opts.guestAccounts ?? []);
  db.auth = {
    admin: {
      getUserById: vi.fn(async (id: string) => accounts.has(id)
        ? { data: { user: { id, email: `guest_${"a".repeat(32)}@diger.tech`, email_confirmed_at: null, user_metadata: { is_guest: true } } }, error: null }
        : { data: { user: null }, error: null }),
      createUser: vi.fn(async (a: any) => {
        created.push(a);
        return { data: { user: { id: REAL_GUEST_ID, email: a.email } }, error: null };
      }),
    },
  };
  return Object.assign(db, { rpcCalls, created });
}
const kinds = (db: Fake) => db.rpcCalls.filter((c: any) => c.fn === "admit_guest_event").map((c: any) => c.args.p_kind);

const request = (extra: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/chat", {
    method: "POST", body: JSON.stringify({ message: MESSAGE }),
    headers: { "content-type": "application/json", "x-guest-mode": "true", "x-forwarded-for": "203.0.113.7", ...extra },
  });

let modelCalls = 0;
beforeEach(() => {
  modelCalls = 0;
  vi.spyOn(ChatHandler.prototype, "handleUserMessage").mockImplementation(async () => { modelCalls += 1; throw new Error("stop: the gates were passed"); });
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("S4 B2: a NEW guest is admitted before any account is made", () => {
  it("G1: the connection has used its starts -> 403, G1 text, no account created, no model run", async () => {
    state.db = makeDb({ start: { allowed: false, reason: "ip" } });
    const res = await POST(request());
    const json = await res.json();
    expect(res.status).toBe(403);
    expect(json.error).toBe(GUEST_IP_LIMIT_AR);
    expect(json.guestLimitReached).toBe(true);
    expect(state.db.created).toHaveLength(0);
    expect(modelCalls).toBe(0);
    expect(res.headers.get("set-cookie") ?? "").not.toMatch(/guest_session_id=gst_/);
  });
  it("G2: the platform-wide start count is used -> 403, G2 text, no account created", async () => {
    state.db = makeDb({ start: { allowed: false, reason: "global" } });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(GUEST_BUSY_AR);
    expect(state.db.created).toHaveLength(0);
  });
  it.each([
    ["a database error", new Error("db down")],
    ["an odd answer", "bad" as const],
    ["a refusal with no known reason", { allowed: false, reason: "bad_input" }],
  ])("G3 fail closed: %s -> 503, G3 text, no account created, no model run", async (_n, start) => {
    state.db = makeDb({ start: start as any });
    const res = await POST(request());
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe(GUEST_UNAVAILABLE_AR);
    expect(state.db.created).toHaveLength(0);
    expect(modelCalls).toBe(0);
  });
  it("the start is asked exactly once, with the hashed connection (never the raw address) and the start limits", async () => {
    state.db = makeDb({ start: { allowed: false, reason: "ip" } });
    await POST(request());
    const call = state.db.rpcCalls.find((c: any) => c.fn === "admit_guest_event");
    expect(kinds(state.db)).toEqual(["start"]);
    expect(call.args.p_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(call.args)).not.toContain("203.0.113.7");
    expect(call.args.p_ip_limit).toBe(3);
    expect(call.args.p_global_limit).toBe(150);
  });
  it("COUNTER: an allowed start makes ONE account, then the turn and the budget are checked, then the model runs", async () => {
    state.db = makeDb();
    const res = await POST(request());
    expect(state.db.created).toHaveLength(1);
    expect(kinds(state.db)).toEqual(["start", "turn"]);
    expect(state.db.rpcCalls.map((c: any) => c.fn)).toEqual(["admit_guest_event", "admit_guest_event", "guest_llm_spend_today"]);
    expect(modelCalls).toBe(1);
    expect(res.status).not.toBe(403);
  });
  it("the account is created AFTER the start was admitted (order of calls)", async () => {
    state.db = makeDb();
    const order: string[] = [];
    const rpc = state.db.rpc; state.db.rpc = vi.fn(async (...a: any[]) => { order.push(`rpc:${a[0]}:${a[1]?.p_kind ?? ""}`); return rpc(...a); });
    const cu = state.db.auth.admin.createUser; state.db.auth.admin.createUser = vi.fn(async (...a: any[]) => { order.push("createUser"); return cu(...a); });
    await POST(request());
    expect(order.indexOf("rpc:admit_guest_event:start")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("rpc:admit_guest_event:start")).toBeLessThan(order.indexOf("createUser"));
  });
  it("the old 'prune the oldest guest' block is gone: listUsers is never read", async () => {
    state.db = makeDb(); state.db.auth.admin.listUsers = vi.fn(async () => ({ data: { users: [] } })); state.db.auth.admin.deleteUser = vi.fn();
    await POST(request());
    expect(state.db.auth.admin.listUsers).not.toHaveBeenCalled();
    expect(state.db.auth.admin.deleteUser).not.toHaveBeenCalled();
  });
});

describe("S4 B2: a guest with an account of ours takes a turn event only", () => {
  const cookie = { cookie: `guest_session_id=gst_${REAL_GUEST_ID}` };
  it("no start event and no new account; the turn and the budget are checked", async () => {
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID] });
    await POST(request(cookie));
    expect(kinds(state.db)).toEqual(["turn"]);
    expect(state.db.created).toHaveLength(0);
    const turn = state.db.rpcCalls.find((c: any) => c.fn === "admit_guest_event");
    expect(turn.args.p_ip_limit).toBe(12);
    expect(turn.args.p_global_limit).toBe(2147483647);
    expect(state.db.rpcCalls.some((c: any) => c.fn === "guest_llm_spend_today")).toBe(true);
    expect(modelCalls).toBe(1);
  });
  it("the turn limit of the connection is reached -> 403 G1, no model run", async () => {
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID], turn: { allowed: false, reason: "ip" } });
    const res = await POST(request(cookie));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(GUEST_IP_LIMIT_AR);
    expect(modelCalls).toBe(0);
    expect(state.db.rpcCalls.some((c: any) => c.fn === "guest_llm_spend_today")).toBe(false);
  });
  it("the guests' daily budget is spent -> 403 G2, no model run", async () => {
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID], spend: 1.0 });
    const res = await POST(request(cookie));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(GUEST_BUSY_AR);
    expect(modelCalls).toBe(0);
  });
  it("just under the budget still runs the model (COUNTER)", async () => {
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID], spend: 0.99 });
    await POST(request(cookie));
    expect(modelCalls).toBe(1);
  });
  it.each([["a read error", new Error("down")], ["an odd value", "bad" as const], ["no value", null]])("the budget read fails closed (%s) -> 503 G3, no model run", async (_n, spend) => {
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID], spend: spend as any });
    const res = await POST(request(cookie));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe(GUEST_UNAVAILABLE_AR);
    expect(modelCalls).toBe(0);
  });
  it("a turn error of the database fails closed -> 503", async () => {
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID], turn: new Error("down") });
    const res = await POST(request(cookie));
    expect(res.status).toBe(503);
    expect(modelCalls).toBe(0);
  });
  it("the guest budget is read through the environment: a bigger number lets 1.5 through", async () => {
    vi.stubEnv("GUEST_DAILY_BUDGET_USD", "2");
    state.db = makeDb({ guestAccounts: [REAL_GUEST_ID], spend: 1.5 });
    await POST(request(cookie));
    expect(modelCalls).toBe(1);
  });
  it("a guest turn refused after the account was made in the SAME request still sends the new cookie", async () => {
    state.db = makeDb({ turn: { allowed: false, reason: "ip" } });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie") ?? "").toContain(`guest_session_id=gst_${REAL_GUEST_ID}`);
    expect(state.db.created).toHaveLength(1);
  });
});

describe("S4 B2: a signed-in customer never meets the guest limits", () => {
  it("no guest rpc is called (the guest header with no account is a plain 401 for the others, not covered here)", async () => {
    const { createServerSideClient } = await import("../src/lib/supabase/server");
    (createServerSideClient as any).mockImplementationOnce(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: { id: "u1", email: "a@example.com", email_confirmed_at: "2026-10-01T00:00:00Z", user_metadata: {} } }, error: null })), updateUser: vi.fn() } }));
    state.db = makeDb(); state.db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    await POST(request({ "x-guest-mode": "false" }));
    expect(state.db.rpcCalls.filter((c: any) => c.fn === "admit_guest_event" || c.fn === "guest_llm_spend_today")).toEqual([]);
  });
});

describe("S4 B2: the connection key", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it("is a hash, never the address, and is stable", () => {
    const k = guestIpKey(h({ "x-forwarded-for": "203.0.113.7" }));
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).not.toContain("203");
    expect(guestIpKey(h({ "x-forwarded-for": "203.0.113.7" }))).toBe(k);
    expect(guestIpKey(h({ "x-forwarded-for": "203.0.113.8" }))).not.toBe(k);
  });
  it("P2-5: a request with no address is hashed too (64 hex characters, not the word)", () => {
    const k = guestIpKey(h({}));
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).not.toBe("unknown");
    expect(k.length).toBeGreaterThanOrEqual(16); // what admit_guest_event accepts
  });
  it("IPv6: two addresses of the same /64 share one key; another /64 does not", () => {
    const a = guestIpKey(h({ "x-forwarded-for": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }));
    const b = guestIpKey(h({ "x-forwarded-for": "2001:0db8:0001:0002:1111:2222:3333:4444" }));
    const c = guestIpKey(h({ "x-forwarded-for": "2001:db8:1:3:aaaa:bbbb:cccc:dddd" }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
  it("normalizeAddress: mapped IPv4, port, brackets, zone, compressed IPv6", () => {
    expect(normalizeAddress("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeAddress("0:0:0:0:0:ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeAddress("203.0.113.7:5555")).toBe("203.0.113.7");
    expect(normalizeAddress("[2001:db8::1]:443".replace(":443", ""))).toBe("v6:2001:db8:0:0");
    expect(normalizeAddress("fe80::1%eth0")).toBe("v6:fe80:0:0:0");
    expect(normalizeAddress("2001:db8::")).toBe("v6:2001:db8:0:0");
    expect(guestIpKey(h({ "x-forwarded-for": "::ffff:203.0.113.7" }))).toBe(guestIpKey(h({ "x-forwarded-for": "203.0.113.7" })));
  });
  it("P2-5: a spoofed x-forwarded-for from the client is cut by the Heroku wrapper: the key is the router's address, not the forged one", () => {
    const raw: Record<string, string> = { host: "diger-web-c600a5e614bf.herokuapp.com", "x-forwarded-for": "198.51.100.99, 203.0.113.9" };
    expect(sanitizeIncomingHeaders(raw).ok).toBe(true);
    const viaWrapper = guestIpKey(h(raw));
    expect(viaWrapper).toBe(guestIpKey(h({ "x-forwarded-for": "203.0.113.9" })));
    expect(viaWrapper).not.toBe(guestIpKey(h({ "x-forwarded-for": "198.51.100.99" })));
  });
  it("another forged hop (many) never changes the key either", () => {
    const keys = ["1.1.1.1", "2.2.2.2", "3.3.3.3, 4.4.4.4"].map((fake) => {
      const raw: Record<string, string> = { host: "diger-web-c600a5e614bf.herokuapp.com", "x-forwarded-for": `${fake}, 203.0.113.9` };
      sanitizeIncomingHeaders(raw);
      return guestIpKey(h(raw));
    });
    expect(new Set(keys).size).toBe(1);
  });
});

describe("S4 B: the database helpers fail closed", () => {
  it("admitGuestEvent: no client / no rpc / throws / error / non-object / unknown reason -> unavailable", async () => {
    expect(await admitGuestEvent(null, "start", "x")).toBe("unavailable");
    expect(await admitGuestEvent({}, "start", "x")).toBe("unavailable");
    expect(await admitGuestEvent({ rpc: async () => { throw new Error("x"); } }, "start", "x")).toBe("unavailable");
    expect(await admitGuestEvent({ rpc: async () => ({ data: null, error: { message: "x" } }) }, "start", "x")).toBe("unavailable");
    expect(await admitGuestEvent({ rpc: async () => ({ data: true, error: null }) }, "start", "x")).toBe("unavailable");
    expect(await admitGuestEvent({ rpc: async () => ({ data: { allowed: false, reason: "bad_input" }, error: null }) }, "start", "x")).toBe("unavailable");
    expect(await admitGuestEvent({ rpc: async () => ({ data: { allowed: "true" }, error: null }) }, "start", "x")).toBe("unavailable");
  });
  it("admitGuestEvent maps the explicit answers", async () => {
    const ask = (data: any) => admitGuestEvent({ rpc: async () => ({ data, error: null }) }, "start", "x");
    expect(await ask({ allowed: true })).toBe("allowed");
    expect(await ask({ allowed: false, reason: "ip" })).toBe("ip");
    expect(await ask({ allowed: false, reason: "global" })).toBe("global");
  });
  it("limits come from the environment, a bad value falls back to the start numbers", async () => {
    const seen: any[] = [];
    const client = { rpc: async (_f: string, a: any) => { seen.push(a); return { data: { allowed: true }, error: null }; } };
    vi.stubEnv("GUEST_IP_START_LIMIT", "5"); vi.stubEnv("GUEST_GLOBAL_START_LIMIT", "-1");
    await admitGuestEvent(client, "start", "x");
    expect(seen[0].p_ip_limit).toBe(5);
    expect(seen[0].p_global_limit).toBe(150);
  });
  it("guestBudgetAllows: below ok, equal/above over, negative/NaN/null/error unavailable", async () => {
    const read = (data: any, error: any = null) => guestBudgetAllows({ rpc: async () => ({ data, error }) });
    expect(await read(0)).toBe("ok");
    expect(await read("0.5")).toBe("ok");
    expect(await read(1)).toBe("over");
    expect(await read(7)).toBe("over");
    expect(await read(-1)).toBe("unavailable");
    expect(await read("x")).toBe("unavailable");
    expect(await read(null)).toBe("unavailable");
    expect(await read(0, { message: "x" })).toBe("unavailable");
    expect(await guestBudgetAllows({})).toBe("unavailable");
  });
});

describe("S4 B: customer texts", () => {
  it.each([["G1", GUEST_IP_LIMIT_AR], ["G2", GUEST_BUSY_AR], ["G3", GUEST_UNAVAILABLE_AR]])("%s passes checkCustomerText and carries no digit, amount or provider name", (_n, text) => {
    expect(checkCustomerText(text, { maxChars: 240 }).issues).toEqual([]);
    expect(text).not.toMatch(/[0-9٠-٩$]|دولار|جنيه/);
    expect(text).not.toMatch(/firecrawl|serper|contextdev|treg|claude|openai|gemini/i);
  });
});

describe("S4 B (P2-8): the Heroku keep-alive path", () => {
  const LIMIT = "20000";
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); });
  afterEach(() => { vi.useRealTimers(); });
  async function drain(p: Promise<Response>) {
    let res: Response | undefined; let done = false;
    const run = p.then(async (r) => { res = r; const text = await r.text(); done = true; return text; });
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(500);
    const text = await run;
    return { res: res!, text };
  }
  it("a start refusal (before the cookie decision) is a plain response even with RESPONSE_START_LIMIT_MS set", async () => {
    vi.stubEnv("RESPONSE_START_LIMIT_MS", LIMIT);
    state.db = makeDb({ start: { allowed: false, reason: "ip" } });
    const { res, text } = await drain(POST(request()));
    expect(res.status).toBe(403);
    expect(JSON.parse(text).error).toBe(GUEST_IP_LIMIT_AR);
  });
  it("a turn refusal (after the cookie decision) still parses, carries the cookie and is the same text on the held path", async () => {
    vi.stubEnv("RESPONSE_START_LIMIT_MS", LIMIT);
    state.db = makeDb({ turn: { allowed: false, reason: "ip" } });
    const { res, text } = await drain(POST(request()));
    expect(res.headers.get("set-cookie") ?? "").toMatch(/guest_session_id=gst_/);
    expect(JSON.parse(text).error).toBe(GUEST_IP_LIMIT_AR);
    expect(modelCalls).toBe(0);
  });
});
