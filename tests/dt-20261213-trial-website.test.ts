import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryDb, type MemoryDb } from "./helpers/memoryDb";
import { providerCallBound } from "../src/lib/server/spendGate/bounds";
import { modelRequestBound, modelUsageCost } from "../src/lib/server/spendGate/modelBound";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { PAID_CALL_MARKERS, PAID_PATH_GROUPS, TRIAL_PENDING, TRIAL_WEBSITE_FILES } from "../src/lib/server/spendGate/paidPaths";
import { currentPaidCaller, setNoCallerPlainForTests, paidModelFetch, paidProviderCall, PaidCallRefusedError, withPaidCaller, type PaidCallerClient } from "../src/lib/server/spendGate/paidCaller";

// PR-B5: the trial suites test the real "no caller" rule: the legacy test seam (tests/setup/paidCallerLegacy.ts) is off here
beforeEach(() => { setNoCallerPlainForTests(false); });

/**
 * DT-20261213 PR-B4 (PLAN.md §B5 «Website», binding fix B1): the website caller. A fake trial database (the B1 SQL's answers) and a fake model API:
 * no network, no database, no money.
 */
const state = vi.hoisted(() => ({ user: null as any, db: null as any, seen: [] as Array<{ where: string; caller: unknown }>, viewer: null as any, client: null as any }));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: state.user }, error: null })), updateUser: vi.fn(async () => ({ data: { user: state.user }, error: null })) } })),
  createAdminClient: vi.fn(() => state.client ?? state.db),
}));
vi.mock("../src/functions/shared/chatHandler", async () => {
  const { currentPaidCaller: caller } = await import("../src/lib/server/spendGate/paidCaller");
  class ChatHandler {
    agentChat: unknown = null;
    constructor(_tables: unknown) {}
    async handleUserMessage() {
      state.seen.push({ where: "chat", caller: caller() });
      // a call the turn starts and does not await still knows its caller
      await new Promise<void>((resolve) => setTimeout(() => { state.seen.push({ where: "chat:later", caller: caller() }); resolve(); }, 1));
      return { reply: "ok" };
    }
  }
  return { ChatHandler };
});
vi.mock("../src/lib/server/missionViewer", async (orig) => {
  const real = await orig<typeof import("../src/lib/server/missionViewer")>();
  return { ...real, resolveMissionViewer: vi.fn(async () => ({ ok: true, viewer: state.viewer })) };
});
vi.mock("../src/lib/agentMission/customerActions", async (orig) => {
  const real = await orig<typeof import("../src/lib/agentMission/customerActions")>();
  const { currentPaidCaller: caller } = await import("../src/lib/server/spendGate/paidCaller");
  return {
    ...real,
    loadCustomerMission: vi.fn(async () => { state.seen.push({ where: "missions:get", caller: caller() }); return { ok: false, status: 404, error: "not_found" }; }),
    answerForCustomer: vi.fn(async () => { state.seen.push({ where: "missions:answer", caller: caller() }); return { ok: true }; }),
  };
});
import { POST as chatPost } from "../src/app/api/chat/route";
import { GET as missionGet, POST as missionPost } from "../src/app/api/missions/[id]/route";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADMIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const URL_MESSAGES = "https://api.anthropic.com/v1/messages";
const HAIKU = "claude-haiku-5-5";
const USAGE = { input_tokens: 900, output_tokens: 300 };

type Rpc = { fn: string; args: Record<string, any> };
interface World {
  client: PaidCallerClient;
  rpcs: Rpc[];
  sent: Array<{ url: string; init: RequestInit | undefined }>;
  api: (input: any, init?: RequestInit) => Promise<Response>;
}

/** The trial database: `account` answers trial_account, `mode`/`cap` trial_limits, `reserve` the per-call gate (default: the B1 SQL's admitted trial call). */
function world(o: { account?: boolean | "error"; mode?: "shadow" | "enforce"; cap?: number; reserve?: (args: Record<string, any>) => unknown; missions?: Record<string, { user_id: string; created_by: string | null }>; api?: (init: RequestInit | undefined) => Response | Promise<Response> } = {}): World {
  const rpcs: Rpc[] = [];
  const sent: World["sent"] = [];
  const client: PaidCallerClient = {
    rpc: async (fn, args) => {
      rpcs.push({ fn, args });
      if (fn === "trial_account") return o.account === "error" ? { data: null, error: { message: "down" } } : { data: o.account ?? true, error: null };
      if (fn === "trial_limits") return { data: { mode: o.mode ?? "enforce", maxOutputTokens: o.cap ?? 8192 }, error: null };
      if (fn === "trial_call_reserve_atomic") return { data: o.reserve ? o.reserve(args) : { ok: true, trial: true, id: args.p_key }, error: null };
      if (fn === "trial_call_settle_atomic") return { data: { ok: true }, error: null };
      return { data: null, error: { message: `unexpected ${fn}` } };
    },
    from: (table: string) => ({
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => (table === "missions" ? { data: o.missions?.[id] ?? null, error: null } : { data: null, error: { message: "no" } }) }) }),
    }),
  };
  const api = async (input: any, init?: RequestInit) => {
    sent.push({ url: String(input), init });
    if (o.api) return o.api(init);
    return new Response(JSON.stringify({ content: [{ type: "text", text: "hi" }], usage: USAGE }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { client, rpcs, sent, api };
}

const body = (over: Record<string, unknown> = {}) => ({ model: HAIKU, messages: [{ role: "user", content: "مرحبا" }], ...over });
const post = (b: unknown, headers: Record<string, string> = {}): RequestInit => ({ method: "POST", headers: { "content-type": "application/json", "x-api-key": "test-key", ...headers }, body: typeof b === "string" ? b : JSON.stringify(b) });
const reserves = (w: World) => w.rpcs.filter((r) => r.fn === "trial_call_reserve_atomic");
const settles = (w: World) => w.rpcs.filter((r) => r.fn === "trial_call_settle_atomic");
const sentBody = (w: World, i = 0) => JSON.parse(String(w.sent[i].init?.body));
const as = <T>(w: World, fn: () => Promise<T>, missionId?: string) => withPaidCaller({ userId: USER, missionId, client: w.client }, fn);

async function refusal(p: Promise<unknown>): Promise<PaidCallRefusedError> {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(PaidCallRefusedError);
  return e as PaidCallRefusedError;
}

describe("no caller: a website paid call that names nobody is refused before anything is sent", () => {
  it("model and provider", async () => {
    const w = world();
    expect((await refusal(paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api))).detail).toBe("no_caller");
    const fn = vi.fn(async () => "x");
    expect((await refusal(paidProviderCall({ provider: "firecrawl", op: "search", limit: 10 }, fn))).detail).toBe("no_caller");
    expect(w.sent).toHaveLength(0);
    expect(fn).not.toHaveBeenCalled();
    expect(currentPaidCaller()).toBeNull();
  });
});

describe("a paying account (trial_account false): the plain call, byte-identical, no trial row", () => {
  it("model: the same init object is sent; the standing is read once per caller", async () => {
    const w = world({ account: false });
    const init = post(body({ max_tokens: 50_000 }));
    await as(w, async () => {
      await paidModelFetch(URL_MESSAGES, init, w.api);
      await paidModelFetch(URL_MESSAGES, init, w.api);
    });
    expect(w.sent).toHaveLength(2);
    expect(w.sent[0].init, "no max_tokens rewrite, no copy").toBe(init);
    expect(w.rpcs.map((r) => r.fn)).toEqual(["trial_account"]);
  });
  it("provider: the call runs as it is, no reserve", async () => {
    const w = world({ account: false });
    const fn = vi.fn(async () => "rows");
    expect(await as(w, () => paidProviderCall({ provider: "nobody", op: "x" }, fn))).toBe("rows");
    expect(reserves(w)).toHaveLength(0);
  });
  it("an admin-created mission is not trial: no trial rpc at all", async () => {
    const w = world({ missions: { msn_admin: { user_id: USER, created_by: ADMIN } } });
    const init = post(body({ max_tokens: 50_000 }));
    await as(w, () => paidModelFetch(URL_MESSAGES, init, w.api), "msn_admin");
    expect(w.sent[0].init).toBe(init);
    expect(w.rpcs).toHaveLength(0);
  });
});

describe("a trial account in ENFORCE (binding fix B1)", () => {
  it.each([
    ["no max_tokens", undefined, 8192],
    ["above the cap", 20_000, 8192],
    ["below the cap", 1024, 1024],
  ])("%s: the body sent has max_tokens = min(asked ?? cap, cap) and the reserve bound = modelRequestBound(sent body)", async (_n, asked, expected) => {
    const w = world({ cap: 8192 });
    await as(w, () => paidModelFetch(URL_MESSAGES, post(body(asked === undefined ? {} : { max_tokens: asked })), w.api));
    const sentText = String(w.sent[0].init?.body);
    expect(sentBody(w).max_tokens).toBe(expected);
    const b = modelRequestBound(JSON.parse(sentText), Buffer.byteLength(sentText, "utf8"), { maxOutputTokens: 8192 });
    expect(b.ok).toBe(true);
    const r = reserves(w);
    expect(r).toHaveLength(1);
    expect(r[0].args).toMatchObject({ p_user_id: USER, p_mission_id: null, p_kind: "model", p_bound_usd: (b as any).usd, p_model: HAIKU, p_max_tokens: expected, p_input_bytes: Buffer.byteLength(sentText, "utf8") });
  });
  it("a body already within the cap is sent as the same bytes", async () => {
    const w = world();
    const init = post(body({ max_tokens: 1024 }));
    await as(w, () => paidModelFetch(URL_MESSAGES, init, w.api));
    expect(w.sent[0].init?.body).toBe(init.body);
  });
  it("settled by usage; the caller reads the same answer", async () => {
    const w = world();
    const res = await as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 1024 })), w.api));
    expect((await res.json()).content[0].text).toBe("hi");
    const r = reserves(w)[0].args;
    const sentText = String(w.sent[0].init?.body);
    const b = modelRequestBound(JSON.parse(sentText), Buffer.byteLength(sentText, "utf8"), { maxOutputTokens: 8192 }) as any;
    expect(settles(w).map((s) => s.args)).toEqual([{ p_key: r.p_key, p_actual: modelUsageCost(HAIKU, USAGE, b).usd }]);
  });
  it.each([
    ["429 (not billed)", 429, 0],
    ["500 (unknown)", 500, null],
  ])("an answer %s settles %s", async (_n, status, actual) => {
    const w = world({ api: () => new Response("{}", { status }) });
    const res = await as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api));
    expect(res.status).toBe(status);
    expect(settles(w)[0].args.p_actual).toBe(actual);
  });
  it("an answer with no usage settles unknown (the bound counts)", async () => {
    const w = world({ api: () => new Response("not json", { status: 200 }) });
    await as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api));
    expect(settles(w)[0].args.p_actual).toBeNull();
  });
  it("a thrown request settles unknown and the error goes on", async () => {
    const w = world({ api: () => { throw new Error("socket"); } });
    await expect(as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api))).rejects.toThrow("socket");
    expect(settles(w)[0].args.p_actual).toBeNull();
  });
  it("a refusal of the database: refused, nothing sent, no settle", async () => {
    const w = world({ reserve: () => ({ ok: false, trial: true, reason: "day_cap" }) });
    const e = await refusal(as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api)));
    expect(e.detail).toBe("trial:day_cap");
    expect(w.sent).toHaveLength(0);
    expect(settles(w)).toHaveLength(0);
  });
  it("no reply from the database: refused (fail closed), nothing sent", async () => {
    const w = world();
    const rpc = w.client.rpc;
    w.client.rpc = (fn, args) => (fn === "trial_call_reserve_atomic" ? Promise.resolve({ data: null, error: { message: "down" } }) : rpc(fn, args));
    expect((await refusal(as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api)))).detail).toBe("trial gate: no answer");
    expect(w.sent).toHaveLength(0);
  });
  it.each([
    ["an image block", body({ max_tokens: 100, messages: [{ role: "user", content: [{ type: "image", source: {} }] }] }), {}],
    ["a server tool", body({ max_tokens: 100, tools: [{ type: "web_search_20250305", name: "web_search" }] }), {}],
    ["an anthropic-beta header", body({ max_tokens: 100 }), { "anthropic-beta": "something-new" }],
    ["an unpriced model", body({ max_tokens: 100, model: "claude-unknown" }), {}],
  ])("a request with no safe bound (%s): refused, nothing sent, no reserve", async (_n, b, h) => {
    const w = world();
    expect((await refusal(as(w, () => paidModelFetch(URL_MESSAGES, post(b, h), w.api)))).detail).toMatch(/^no_safe_bound: /);
    expect(w.sent).toHaveLength(0);
    expect(reserves(w)).toHaveLength(0);
  });
  it("the standing could not be read: refused (fail closed)", async () => {
    const w = world({ account: "error" });
    expect((await refusal(as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api)))).detail).toMatch(/^standing: /);
    expect(w.sent).toHaveLength(0);
  });
  it("the mission could not be read: refused (fail closed)", async () => {
    const w = world();
    w.client.from = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "down" } }) }) }) });
    expect((await refusal(as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api), "msn_1"))).detail).toBe("standing: mission: no answer");
  });
  it("the customer's own mission is trial and reserves at account level (no admission is opened from the website)", async () => {
    const w = world({ missions: { msn_own: { user_id: USER, created_by: USER } } });
    await as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api), "msn_own");
    expect(reserves(w)[0].args.p_mission_id).toBeNull();
    // the SQL side (a plan_ready mission keeps 0 run admissions) is tests/sql/trial-gate.local-pg.test.ts «B4 website»
    expect(w.rpcs.map((r) => r.fn), "no admission rpc from the website").toEqual(["trial_account", "trial_limits", "trial_call_reserve_atomic", "trial_call_settle_atomic"]);
  });
  it("every call is its own reservation with its own key", async () => {
    const w = world();
    await as(w, async () => {
      await paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api);
      await paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api);
    });
    const keys = reserves(w).map((r) => r.args.p_key);
    expect(new Set(keys).size).toBe(2);
    expect(w.rpcs.filter((r) => r.fn === "trial_account")).toHaveLength(1);
  });
});

describe("a trial account in SHADOW (D-0612 G1/G4)", () => {
  it("the body is never rewritten; the reserve records the request as it is", async () => {
    const w = world({ mode: "shadow", cap: 8192 });
    const init = post(body({ max_tokens: 20_000 }));
    await as(w, () => paidModelFetch(URL_MESSAGES, init, w.api));
    expect(w.sent[0].init).toBe(init);
    expect(reserves(w)[0].args.p_max_tokens).toBe(20_000);
  });
  it("a body with no bound is sent as it is, with no record (shadow never refuses)", async () => {
    const w = world({ mode: "shadow" });
    const init = post(body());
    await as(w, () => paidModelFetch(URL_MESSAGES, init, w.api));
    expect(w.sent[0].init).toBe(init);
    expect(reserves(w)).toHaveLength(0);
  });
  it("no reply from the database: sent, no record", async () => {
    const w = world({ mode: "shadow" });
    const rpc = w.client.rpc;
    w.client.rpc = (fn, args) => (fn === "trial_call_reserve_atomic" ? Promise.resolve({ data: null, error: { message: "down" } }) : rpc(fn, args));
    await as(w, () => paidModelFetch(URL_MESSAGES, post(body({ max_tokens: 100 })), w.api));
    expect(w.sent).toHaveLength(1);
    expect(settles(w)).toHaveLength(0);
  });
});

describe("paidProviderCall: the bounds.ts maximum", () => {
  const op = { provider: "firecrawl", op: "search", limit: 15 } as const;
  it("enforce: reserved at providerCallBound, settled with the reported charge", async () => {
    const w = world();
    const out = await as(w, () => paidProviderCall(op, async () => ({ credits: 4 }), (r) => r.credits * 0.001));
    expect(out).toEqual({ credits: 4 });
    expect(reserves(w)[0].args).toMatchObject({ p_kind: "provider", p_bound_usd: (providerCallBound(op) as any).usd, p_mission_id: null });
    expect(settles(w)[0].args.p_actual).toBe(0.004);
  });
  it("enforce: an operation with no bound is refused (bound_unknown), not run", async () => {
    const w = world();
    const fn = vi.fn(async () => 1);
    expect((await refusal(as(w, () => paidProviderCall({ provider: "contextdev", op: "parser", parser: "maps" }, fn)))).detail).toMatch(/^bound_unknown: /);
    expect(fn).not.toHaveBeenCalled();
    expect(reserves(w)).toHaveLength(0);
  });
  it("shadow: an operation with no bound runs, with no record", async () => {
    const w = world({ mode: "shadow" });
    expect(await as(w, () => paidProviderCall({ provider: "contextdev", op: "parser", parser: "maps" }, async () => 7))).toBe(7);
    expect(reserves(w)).toHaveLength(0);
  });
  it("a refusal of the database: not run", async () => {
    const w = world({ reserve: () => ({ ok: false, trial: true, reason: "pool_tripped" }) });
    const fn = vi.fn(async () => 1);
    expect((await refusal(as(w, () => paidProviderCall(op, fn)))).detail).toBe("trial:pool_tripped");
    expect(fn).not.toHaveBeenCalled();
  });
  it("a thrown call settles unknown; no reported charge settles unknown", async () => {
    const w = world();
    await expect(as(w, () => paidProviderCall(op, async () => { throw new Error("boom"); }))).rejects.toThrow("boom");
    await as(w, () => paidProviderCall(op, async () => "x"));
    expect(settles(w).map((s) => s.args.p_actual)).toEqual([null, null]);
  });
});

describe("the caller travels with the request, and only with it", () => {
  it("two requests at once keep their own caller", async () => {
    const a = world();
    const b = world();
    const seen: string[] = [];
    await Promise.all([
      withPaidCaller({ userId: USER, client: a.client }, async () => { await new Promise((r) => setTimeout(r, 5)); seen.push(`a:${currentPaidCaller()?.userId}`); }),
      withPaidCaller({ userId: OTHER, client: b.client }, async () => { seen.push(`b:${currentPaidCaller()?.userId}`); }),
    ]);
    expect(seen.sort()).toEqual([`a:${USER}`, `b:${OTHER}`]);
    expect(currentPaidCaller()).toBeNull();
  });
});

describe("the routes set the caller at their entry", () => {
  let db: MemoryDb;
  beforeEach(() => {
    state.seen = [];
    state.client = null;
    db = createMemoryDb();
    state.db = db;
  });
  it("/api/chat: the turn of a signed-in customer (and what it starts) runs as that customer", async () => {
    state.user = { id: USER, email: "c@example.com", email_confirmed_at: "2026-10-01T00:00:00Z", user_metadata: {} };
    db.seed("profiles", [{ id: USER, email: "c@example.com" }]);
    const res = await chatPost(new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ message: "مرحبا" }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(200);
    expect(state.seen).toEqual([{ where: "chat", caller: { userId: USER, missionId: null } }, { where: "chat:later", caller: { userId: USER, missionId: null } }]);
  });
  it("/api/chat: a guest's turn runs as the guest id the route made", async () => {
    state.user = null;
    (db.auth.admin as any).createUser = async () => ({ data: { user: { id: OTHER } }, error: null });
    const res = await chatPost(new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ message: "مرحبا", isGuest: true }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(200);
    expect(state.seen[0]).toEqual({ where: "chat", caller: { userId: OTHER, missionId: null } });
  });
  it("/api/missions/[id] GET and POST run as the viewer, on that mission", async () => {
    state.viewer = { userId: USER, isGuest: false, emailVerified: true };
    const ctx = { params: Promise.resolve({ id: "msn_route0001" }) };
    await missionGet(new NextRequest("http://localhost/api/missions/msn_route0001"), ctx);
    await missionPost(new NextRequest("http://localhost/api/missions/msn_route0001", { method: "POST", body: JSON.stringify({ action: "answer", text: "نعم" }), headers: { "content-type": "application/json" } }), ctx);
    expect(state.seen).toEqual([
      { where: "missions:get", caller: { userId: USER, missionId: "msn_route0001" } },
      { where: "missions:answer", caller: { userId: USER, missionId: "msn_route0001" } },
    ]);
  });
});

/**
 * THE TRIAL SCAN (PLAN.md §B5, CTO D-0614). In a file whose paid calls must go through paidCaller.ts:
 *  - a RAW marker (a model or provider host, the Agent SDK, the TREG cost header) must sit inside a `paidModelFetch(…)` / `paidProviderCall(…)` call;
 *  - an IMPORT marker (`…/llmClient`, `…/tregClient`) is covered only when the imported module is itself scanned (and so clean) or still pending;
 *  - a `routeMaxCostUsd` option is an argument of tregClient's call: covered only when the file imports tregClient and tregClient is covered
 *    (in tregClient.ts itself, the option is the file's own input: covered when tregClient is covered, its header still has to sit in the span, PR-B5).
 * Comments cannot pay: they are blanked first. Strings are kept (a host is a string).
 */
const RAW_MARKERS: RegExp[] = [/api\.anthropic\.com/g, /api\.openai\.com/g, /@anthropic-ai\/claude-agent-sdk/g, /api\.firecrawl\.dev|api\.context\.dev/g, /X-Treg-Route-Max-Cost|x-treg-route-max-cost/g];
const OPTION_MARKER = /routeMaxCostUsd/g;
const IMPORT_MARKER = /from "([^"]*\/(tregClient|llmClient))"/g;
const TREG_CLIENT = "src/functions/shared/tregClient.ts";

/** The source with every comment blanked (same length) and a mask of the characters inside a string or template. */
function lexed(src: string): { code: string; inString: boolean[] } {
  const out = src.split("");
  const inString: boolean[] = new Array(src.length).fill(false);
  let i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") out[i++] = " "; continue; }
    if (c === "/" && n === "*") { const end = src.indexOf("*/", i + 2); const stop = end < 0 ? src.length : end + 2; for (; i < stop; i++) if (src[i] !== "\n") out[i] = " "; continue; }
    if (c === '"' || c === "'" || c === "`") {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === "\\") { inString[i] = true; i++; } inString[i] = true; i++; }
      i++; continue;
    }
    i++;
  }
  return { code: out.join(""), inString };
}

/** [open, close] of every paidModelFetch( … ) / paidProviderCall( … ) call. */
function paidSpans(code: string, inString: boolean[]): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const m of code.matchAll(/\b(paidModelFetch|paidProviderCall)\s*\(/g)) {
    if (inString[m.index!]) continue;
    const open = m.index! + m[0].length - 1;
    let depth = 0, j = open;
    for (; j < code.length; j++) {
      if (inString[j]) continue;
      if (code[j] === "(") depth++;
      else if (code[j] === ")" && --depth === 0) break;
    }
    spans.push([open, j]);
  }
  return spans;
}

function resolveImport(file: string, spec: string): string {
  const base = spec.startsWith("@/") ? `src/${spec.slice(2)}` : posix.normalize(posix.join(posix.dirname(file), spec));
  return `${base}.ts`;
}

function trialScan(file: string, src: string, o: { scanned: ReadonlySet<string>; pending: ReadonlySet<string> }): string[] {
  const { code, inString } = lexed(src);
  const spans = paidSpans(code, inString);
  const line = (at: number) => code.slice(0, at).split("\n").length;
  const covered = (mod: string) => o.pending.has(mod) || o.scanned.has(mod);
  const bad: string[] = [];
  for (const re of RAW_MARKERS) for (const m of code.matchAll(re)) {
    if (!spans.some(([a, b]) => m.index! > a && m.index! < b)) bad.push(`${file}:${line(m.index!)} raw «${m[0]}» outside paidModelFetch/paidProviderCall`);
  }
  const imports = [...code.matchAll(IMPORT_MARKER)].map((m) => ({ at: m.index!, mod: resolveImport(file, m[1]) }));
  for (const im of imports) if (!covered(im.mod)) bad.push(`${file}:${line(im.at)} import of ${im.mod}, which is neither gated nor pending`);
  const tregOk = (file === TREG_CLIENT || imports.some((im) => im.mod === TREG_CLIENT)) && covered(TREG_CLIENT);
  for (const m of code.matchAll(OPTION_MARKER)) {
    if (!tregOk && !spans.some(([a, b]) => m.index! > a && m.index! < b)) bad.push(`${file}:${line(m.index!)} routeMaxCostUsd with no covered tregClient import`);
  }
  return bad;
}

const SCANNED = new Set(TRIAL_WEBSITE_FILES.filter((f) => !TRIAL_PENDING.includes(f)));
const PENDING = new Set(TRIAL_PENDING);

describe("the trial scan over the website's paid files (PLAN.md §B5, D-0614)", () => {
  it.each([...SCANNED])("%s: every paid marker goes through paidCaller.ts", (file) => {
    expect(trialScan(file, readFileSync(file, "utf8"), { scanned: SCANNED, pending: PENDING })).toEqual([]);
  });
  it("TRIAL_PENDING is the three PR-B6 sites, each a real website file; the four website sites and the TREG send are scanned (PR-B5, D-0619)", () => {
    expect([...TRIAL_PENDING].sort()).toEqual([
      "src/lib/modelPlanner/transport.ts", "src/lib/server/invoices/assist.ts", "src/lib/server/multiProvider/planRouting.ts",
    ]);
    for (const f of ["src/lib/agentMission/chatModel.ts", "src/functions/shared/llmClient.ts", "src/lib/server/companyRelevanceReview.ts", "src/lib/server/rowReviewAdvisor.ts", TREG_CLIENT]) expect(SCANNED.has(f), f).toBe(true);
    for (const f of TRIAL_PENDING) { expect(TRIAL_WEBSITE_FILES).toContain(f); expect(existsSync(f), f).toBe(true); }
  });
  it("paidCaller.ts touches the missions table once: one row by id, user_id and created_by, read-only; never add-on rows (money7e REVIEWED, CTO D-0617)", () => {
    const code = lexed(readFileSync("src/lib/server/spendGate/paidCaller.ts", "utf8")).code;
    expect(code.match(/\.from\(/g) ?? []).toHaveLength(1);
    expect(code).toContain(`.from("missions").select("user_id, created_by").eq("id", c.missionId).maybeSingle()`);
    expect(code).not.toMatch(/\.(insert|update|upsert|delete)\(|addon|MISSION_TABLE|plan_kind/i);
  });
  it("every group belongs to a known family: a new family cannot slip past the scan unclassified", () => {
    for (const g of PAID_PATH_GROUPS) expect(["website", "worker", "admin", "scripts", "gate"], g.id).toContain(g.id.split(".")[0]);
  });
  it("every website file is trial-gated; admin screens and scripts are admin_only", () => {
    for (const g of PAID_PATH_GROUPS) expect(g.trial, g.id).toBe(g.id.startsWith("admin.") || g.id.startsWith("scripts.") ? "admin_only" : "gated");
    for (const f of TRIAL_WEBSITE_FILES) expect(existsSync(f), f).toBe(true);
  });
  it("the scan knows every campaign marker (a new marker must be classified here too)", () => {
    expect(PAID_CALL_MARKERS.map((r) => r.source)).toEqual([
      "api\\.anthropic\\.com", "api\\.openai\\.com", "@anthropic-ai\\/claude-agent-sdk", "api\\.firecrawl\\.dev|api\\.context\\.dev", "X-Treg-Route-Max-Cost|x-treg-route-max-cost|routeMaxCostUsd", 'from "[^"]*\\/(tregClient|llmClient)"',
    ]);
  });
  describe("the scan itself", () => {
    const F = "src/lib/server/example.ts";
    const opts = (o: { pending?: string[]; scanned?: string[] } = {}) => ({ scanned: new Set(o.scanned ?? []), pending: new Set(o.pending ?? []) });
    it("RED: a raw model fetch outside paidModelFetch", () => {
      expect(trialScan(F, 'const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST" });', opts())).toHaveLength(1);
    });
    it("green: the same fetch through paidModelFetch, even with nested calls and parentheses in strings", () => {
      expect(trialScan(F, 'const r = await paidModelFetch("https://api.anthropic.com/v1/messages", { method: "POST", body: JSON.stringify({ a: ")" }) });', opts())).toEqual([]);
    });
    it("RED: a marker right after the paidModelFetch call closed", () => {
      expect(trialScan(F, 'await paidModelFetch(url, init); await fetch("https://api.anthropic.com/v1/messages");', opts())).toHaveLength(1);
    });
    it("green: a marker in a comment", () => {
      expect(trialScan(F, '// sends to https://api.anthropic.com/v1/messages\n/* X-Treg-Route-Max-Cost */ const x = 1;', opts())).toEqual([]);
    });
    it("RED: the TREG header or a Firecrawl host outside paidProviderCall; green inside", () => {
      expect(trialScan(F, 'headers["X-Treg-Route-Max-Cost"] = "0.05";', opts())).toHaveLength(1);
      expect(trialScan(F, 'await fetch("https://api.firecrawl.dev/v1/scrape");', opts())).toHaveLength(1);
      expect(trialScan(F, 'await paidProviderCall(op, () => fetch("https://api.firecrawl.dev/v1/scrape"));', opts())).toEqual([]);
    });
    it("RED: an import of a module that is neither gated nor pending; green when it is either", () => {
      const src = 'import { callLLM } from "../../functions/shared/llmClient";';
      expect(trialScan(F, src, opts())).toHaveLength(1);
      expect(trialScan(F, src, opts({ pending: ["src/functions/shared/llmClient.ts"] }))).toEqual([]);
      expect(trialScan(F, src, opts({ scanned: ["src/functions/shared/llmClient.ts"] }))).toEqual([]);
      expect(trialScan(F, 'import { x } from "@/functions/shared/tregClient";', opts({ pending: [TREG_CLIENT] }))).toEqual([]);
    });
    it("C3: the OpenAI host is a raw marker: RED outside paidModelFetch, green inside", () => {
      expect(trialScan(F, 'const r = await fetch("https://api.openai.com/v1/responses", { method: "POST" });', opts())).toHaveLength(1);
      expect(trialScan(F, 'const r = await paidModelFetch("https://api.openai.com/v1/responses", { method: "POST" });', opts())).toEqual([]);
    });
    it("scan finds llmClient's raw OpenAI fetch when it is not routed (C3)", () => {
      const src = readFileSync("src/functions/shared/llmClient.ts", "utf8").replace('paidModelFetch("https://api.openai.com/v1/responses"', 'fetch("https://api.openai.com/v1/responses"');
      expect(trialScan("src/functions/shared/llmClient.ts", src, { scanned: SCANNED, pending: PENDING }).join("\n")).toMatch(/raw «api\.openai\.com» outside/);
    });
    it("tregClient.ts: its own routeMaxCostUsd is covered once tregClient is covered; its cap header still has to sit inside paidProviderCall", () => {
      const own = 'const cap = options.routeMaxCostUsd;\nawait paidProviderCall(op, () => fetch(u, { headers: { "X-Treg-Route-Max-Cost": cap } }));';
      expect(trialScan(TREG_CLIENT, own, opts({ scanned: [TREG_CLIENT] }))).toEqual([]);
      expect(trialScan(TREG_CLIENT, own, opts()), "tregClient neither scanned nor pending").toHaveLength(1);
      expect(trialScan(TREG_CLIENT, 'const cap = options.routeMaxCostUsd;\nawait fetch(u, { headers: { "X-Treg-Route-Max-Cost": cap } });', opts({ scanned: [TREG_CLIENT] }))).toHaveLength(1);
      expect(trialScan(F, 'const cap = options.routeMaxCostUsd;', opts({ scanned: [TREG_CLIENT] })), "another file still needs the import").toHaveLength(1);
    });
    it("routeMaxCostUsd: covered only through a covered tregClient import", () => {
      const call = 'executeTregCall({ endpointId: "x", routeMaxCostUsd: "0.05" });';
      expect(trialScan(F, `import { executeTregCall } from "../../functions/shared/tregClient";\n${call}`, opts({ pending: [TREG_CLIENT] }))).toEqual([]);
      expect(trialScan(F, `import { executeTregCall } from "../../functions/shared/tregClient";\n${call}`, opts()), "tregClient neither gated nor pending").toHaveLength(2);
      expect(trialScan(F, call, opts({ pending: [TREG_CLIENT] })), "no tregClient import").toHaveLength(1);
    });
  });
});
