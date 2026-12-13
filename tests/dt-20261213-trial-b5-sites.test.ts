import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { currentPaidCaller, setNoCallerPlainForTests, paidModelFetch, paidRefusalTextAr, PaidCallRefusedError, withPaidCaller, type PaidCallerClient } from "../src/lib/server/spendGate/paidCaller";

// PR-B5: the trial suites test the real "no caller" rule: the legacy test seam (tests/setup/paidCallerLegacy.ts) is off here
beforeEach(() => { setNoCallerPlainForTests(false); });
import { PAID_PATH_GROUPS } from "../src/lib/server/spendGate/paidPaths";
import { TRIAL_DAY_DONE_AR, TRIAL_PLANS_DONE_AR } from "../src/lib/trialText";

/**
 * DT-20261213 PR-B5 (PLAN.md §B5 row «website sites 1», CTO D-0619): the four website model senders (chatModel.ts, llmClient.ts Anthropic + OpenAI,
 * companyRelevanceReview.ts, rowReviewAdvisor.ts) and the TREG send (tregClient.ts, D-0614(1)) go through paidCaller.ts; the admin invoices routes set an
 * admin caller. A fake trial database (the B1 SQL's answers) and a fake provider: no network, no database, no money.
 */
const inv = vi.hoisted(() => ({ api: null as null | ((input: any, init?: RequestInit) => Promise<Response>), seen: [] as unknown[] }));
vi.mock("../src/lib/server/adminAuth", () => ({ authenticateAdmin: vi.fn(async () => ({ ok: true, ctx: { adminId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } })) }));
vi.mock("../src/lib/server/invoices/http", () => ({
  invoiceDb: () => ({}),
  invoiceErrorResponse: (e: unknown) => new Response(JSON.stringify({ error: String((e as Error)?.message ?? e) }), { status: 500 }),
  readBody: async () => ({ text: "سحبت ٢٠٠ شركة" }),
}));
vi.mock("../src/lib/server/invoices/service", () => ({ listItemTypes: vi.fn(async () => []) }));
/** The admin's model turn: a model request through paidModelFetch, exactly as invoices/assist.ts will send it in PR-B6. */
const adminTurn = async () => {
  const { currentPaidCaller: caller, paidModelFetch: send } = await import("../src/lib/server/spendGate/paidCaller");
  inv.seen.push(caller());
  const r = await send("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 50_000, messages: [{ role: "user", content: "x" }] }) }, inv.api!);
  return r.status;
};
vi.mock("../src/lib/server/invoices/chat/run", () => ({
  AGENT_ERRORS_AR: { empty: "فاضي", tooManyFiles: "كتير" },
  agentAuditDeps: () => ({}),
  runAgent: vi.fn(async () => ({ ok: true, status: await adminTurn() })),
}));
vi.mock("../src/lib/server/invoices/assist", () => ({
  auditDeps: () => ({}),
  callAnthropic: vi.fn(),
  callAnthropicBlocks: vi.fn(),
  runAssist: vi.fn(async () => ({ ok: true, sectors: [{ status: await adminTurn() }], usage: null })),
}));

import { callClaudeChatWith, callClaudeChatWorker, getChatModel, getWorkerChatModel, setChatModelForTesting } from "../src/lib/agentMission/chatModel";
import { LlmClient } from "../src/functions/shared/llmClient";
import { callClaudeCompanyReviewer } from "../src/lib/server/companyRelevanceReview";
import { callClaudeRowAdvisor } from "../src/lib/server/rowReviewAdvisor";
import { executeTregCall, TRIAL_REFUSED_ERROR } from "../src/functions/shared/tregClient";
import { POST as invoicesAgentPost } from "../src/app/api/admin/invoices/agent/route";
import { POST as invoicesAssistPost } from "../src/app/api/admin/invoices/assist/route";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADMIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const HAIKU = "claude-haiku-5-5";

type Rpc = { fn: string; args: Record<string, any> };
interface World { client: PaidCallerClient; rpcs: Rpc[]; sent: Array<{ url: string; init: RequestInit | undefined }>; api: (input: any, init?: RequestInit) => Promise<Response> }

/** A reply every sender can read: a text block (chat, row review) and the llmClient actionResult tool. */
const REPLY = {
  content: [
    { type: "text", text: "{\"reviews\":[]}" },
    { type: "tool_use", id: "toolu_1", name: "actionResult", input: { type: "ask_clarification", questions: [{ question: "أي بلد؟", options: ["مصر", "السعودية"] }], reasonAr: "تحديد البلد" } },
  ],
  model: HAIKU,
  usage: { input_tokens: 900, output_tokens: 300 },
  stop_reason: "end_turn",
};

/** The trial database: `account` answers trial_account, `mode` trial_limits, `reserve` the per-call gate (default: the B1 SQL's admitted trial call). */
function world(o: { account?: boolean; mode?: "shadow" | "enforce"; reserve?: (args: Record<string, any>) => unknown; missions?: Record<string, { user_id: string; created_by: string | null }> } = {}): World {
  const rpcs: Rpc[] = [];
  const sent: World["sent"] = [];
  const client: PaidCallerClient = {
    rpc: async (fn, args) => {
      rpcs.push({ fn, args });
      if (fn === "trial_account") return { data: o.account ?? true, error: null };
      if (fn === "trial_limits") return { data: { mode: o.mode ?? "enforce", maxOutputTokens: 8192 }, error: null };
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
    return new Response(JSON.stringify(REPLY), { status: 200, headers: { "content-type": "application/json", "x-treg-cost-micro": "2280" } });
  };
  return { client, rpcs, sent, api };
}
const AT_CAP = (reason = "account_day") => () => ({ ok: false, trial: true, reason });
const reserves = (w: World) => w.rpcs.filter((r) => r.fn === "trial_call_reserve_atomic");
const settles = (w: World) => w.rpcs.filter((r) => r.fn === "trial_call_settle_atomic");
const as = <T>(w: World, fn: () => Promise<T>, userId = USER, missionId?: string) => withPaidCaller({ userId, missionId, client: w.client }, fn);

/**
 * The four website sites: each runs ONE call on the world's fake API (the global fetch is the fake) and returns what its caller sees:
 * `refusedAr` = the Arabic text it carries when the trial gate refused (null: not refused), `outcome` = a short value for the paying assertions.
 */
type Seen = { refusedAr: string | null; failure: string | null };
const SITES: Array<[string, (w: World) => Promise<Seen>]> = [
  ["chatModel.ts (the chat's model)", async (w) => {
    const r = await callClaudeChatWith({ system: "s", messages: [{ role: "user", content: "مرحبا" }], maxTokens: 400, timeoutMs: 5000 }, { fetchImpl: w.api as typeof fetch, resolveKey: async () => "test-key", retryDelayMs: 0 });
    return r.ok ? { refusedAr: null, failure: null } : { refusedAr: r.failure === "trial_refused" ? r.messageAr ?? "" : null, failure: r.failure };
  }],
  ["llmClient.ts (the chat turn, Anthropic)", async () => {
    const r = await new LlmClient().executeTurn({ messages: [{ role: "user", content: "عاوز شركات كهرباء" }], sanitizedCapabilities: [] } as any);
    return { refusedAr: r.fallbackCode === "trial_refused" ? (r.output as any).reasonAr : null, failure: r.fallbackCode ?? null };
  }],
  ["companyRelevanceReview.ts (the company review)", async () => {
    const r = await callClaudeCompanyReviewer({ customerRequest: "شركات كهرباء", activityKeywords: ["electrical"], country: "Egypt", rows: [{ index: 0, row: { company_name: "Alpha" } }] }, { timeoutMs: 5000 });
    return { refusedAr: r.failure === "trial_refused" ? r.messageAr ?? "" : null, failure: r.failure };
  }],
  ["rowReviewAdvisor.ts (the row review)", async () => {
    const r = await callClaudeRowAdvisor({ customerRequest: "شركات كهرباء", kind: "companies", rows: [{ index: 0, row: { company_name: "Alpha" } }], timeoutMs: 5000 });
    return { refusedAr: r.failure === "trial_refused" ? r.messageAr ?? "" : null, failure: r.failure ?? null };
  }],
];

let w: World;
const useWorld = (next: World) => { w = next; vi.stubGlobal("fetch", vi.fn((input: any, init?: RequestInit) => w.api(input, init))); return next; };
beforeEach(() => {
  vi.stubEnv("LLM_PROVIDER", "anthropic");
  vi.stubEnv("LLM_LIVE", "true");
  vi.stubEnv("LLM_ENABLED", "true");
  vi.stubEnv("ANTHROPIC_API_KEY", "test-anthropic-key");
  vi.stubEnv("OPENAI_API_KEY", "test-openai-key");
  vi.stubEnv("ANTHROPIC_MODEL", HAIKU);
  vi.stubEnv("TREG_TOKEN", "not-a-real-token");
  inv.seen = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setChatModelForTesting(null);
});

describe("must-pass: a paying customer on each website site is never refused, 0 trial reserve/settle (D-0619)", () => {
  it.each(SITES)("%s: sent once, as it is; the only trial rpc is the one standing read", async (_name, run) => {
    useWorld(world({ account: false }));
    const seen = await as(w, () => run(w));
    expect(seen.failure === null || seen.failure !== "trial_refused", String(seen.failure)).toBe(true);
    expect(seen.refusedAr).toBeNull();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(reserves(w)).toHaveLength(0);
    expect(settles(w)).toHaveLength(0);
    expect(w.rpcs.map((r) => r.fn)).toEqual(["trial_account"]);
  });
});

describe("must-pass: a trial account at its cap on each website site is refused BEFORE the send, with the approved Arabic text, never a throw", () => {
  it.each(SITES)("%s: nothing sent, the day text; the plans cap gives the plans text", async (_name, run) => {
    useWorld(world({ reserve: AT_CAP("account_day") }));
    const day = await as(w, () => run(w));
    expect(day.failure).toBe("trial_refused");
    expect(day.refusedAr).toBe(TRIAL_DAY_DONE_AR);
    expect(w.sent).toHaveLength(0);
    expect(reserves(w)).toHaveLength(1);
    expect(reserves(w)[0].args).toMatchObject({ p_user_id: USER, p_kind: "model" });

    useWorld(world({ reserve: AT_CAP("plans") }));
    expect((await as(w, () => run(w))).refusedAr).toBe(TRIAL_PLANS_DONE_AR);
    expect(w.sent).toHaveLength(0);
  });
  it.each(SITES)("%s: an input refusal (not a cap) is refused too, with no trial text", async (_name, run) => {
    useWorld(world({ reserve: AT_CAP("bound_invalid") }));
    const seen = await as(w, () => run(w));
    expect(seen.failure).toBe("trial_refused");
    expect(seen.refusedAr === "" || seen.refusedAr === "المساعد غير متاح الآن، حاول لاحقًا.").toBe(true);
    expect(w.sent).toHaveLength(0);
  });
  it.each(SITES)("%s: no caller on the website = refused before the send (no_caller), never a 500", async (_name, run) => {
    useWorld(world());
    const seen = await run(w);
    expect(seen.failure).toBe("trial_refused");
    expect(w.sent).toHaveLength(0);
    expect(w.rpcs).toHaveLength(0);
  });
  it("the refusal text: only the trial SQL's cap reasons map to the trial texts", () => {
    expect(paidRefusalTextAr(new PaidCallRefusedError("trial:account_day"))).toBe(TRIAL_DAY_DONE_AR);
    for (const r of ["pool_model", "pool_provider", "pool_tripped"]) expect(paidRefusalTextAr(new PaidCallRefusedError(`trial:${r}`)), r).toBe(TRIAL_DAY_DONE_AR);
    expect(paidRefusalTextAr(new PaidCallRefusedError("trial:plans"))).toBe(TRIAL_PLANS_DONE_AR);
    for (const d of ["trial:bound_invalid", "trial:mismatch", "no_caller", "standing: owner: not known yet", "trial:account_day "]) expect(paidRefusalTextAr(new PaidCallRefusedError(d)), d).toBeNull();
    expect(paidRefusalTextAr(new Error("trial:account_day"))).toBeNull();
  });
});

describe("must-pass: shadow mode logs only and blocks nobody (D-0612 G1/G4)", () => {
  it.each(SITES)("%s: a trial account in shadow is sent, with its record, max_tokens as it was", async (_name, run) => {
    useWorld(world({ mode: "shadow", reserve: (a) => ({ ok: true, trial: true, id: a.p_key, would_refuse: "account_day" }) }));
    const seen = await as(w, () => run(w));
    expect(seen.failure === null || seen.failure !== "trial_refused").toBe(true);
    expect(w.sent).toHaveLength(1);
    expect(reserves(w)).toHaveLength(1);
    const before = reserves(w)[0].args.p_max_tokens;
    expect(JSON.parse(String(w.sent[0].init?.body)).max_tokens).toBe(before);
  });
  it("llmClient's OpenAI call (no bound on the website): shadow sends it as it is with no record; enforce refuses it before the send", async () => {
    vi.stubEnv("LLM_PROVIDER", "openai");
    useWorld(world({ mode: "shadow" }));
    await as(w, () => new LlmClient().executeTurn({ messages: [{ role: "user", content: "x" }], sanitizedCapabilities: [] } as any));
    expect(w.sent.map((s) => s.url)).toEqual(["https://api.openai.com/v1/responses"]);
    expect(reserves(w)).toHaveLength(0);

    useWorld(world({ mode: "enforce" }));
    const r = await as(w, () => new LlmClient().executeTurn({ messages: [{ role: "user", content: "x" }], sanitizedCapabilities: [] } as any));
    expect(r.fallbackCode).toBe("trial_refused");
    expect(w.sent).toHaveLength(0);

    useWorld(world({ account: false }));
    await as(w, () => new LlmClient().executeTurn({ messages: [{ role: "user", content: "x" }], sanitizedCapabilities: [] } as any));
    expect(w.sent.map((s) => s.url), "a paying caller: sent").toEqual(["https://api.openai.com/v1/responses"]);
  });
});

describe("C2 (D-0619): the admin exemption is the caller's OWN admin-created mission only", () => {
  it("must-pass: trial A on user B's admin mission is gated (reserve as A); A's own admin mission is not", async () => {
    useWorld(world({ missions: { msn_b: { user_id: OTHER, created_by: ADMIN }, msn_a: { user_id: USER, created_by: ADMIN } } }));
    await as(w, () => paidModelFetch("https://api.anthropic.com/v1/messages", { method: "POST", body: JSON.stringify({ model: HAIKU, max_tokens: 100, messages: [{ role: "user", content: "x" }] }) }, w.api), USER, "msn_b");
    expect(reserves(w)).toHaveLength(1);
    expect(reserves(w)[0].args.p_user_id).toBe(USER);

    useWorld(world({ missions: { msn_a: { user_id: USER, created_by: ADMIN } } }));
    await as(w, () => paidModelFetch("https://api.anthropic.com/v1/messages", { method: "POST", body: JSON.stringify({ model: HAIKU, max_tokens: 100, messages: [{ role: "user", content: "x" }] }) }, w.api), USER, "msn_a");
    expect(w.rpcs).toHaveLength(0);
    expect(w.sent).toHaveLength(1);
  });
});

describe("C1: a caller whose owner is not bound yet (the chunk route before its claim) is refused, nothing sent", () => {
  it("userId \"\": refused with «owner: not known yet», no trial rpc", async () => {
    useWorld(world({ account: false }));
    const e = await as(w, () => paidModelFetch("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" }, w.api), "").then(() => null, (x) => x);
    expect(e).toBeInstanceOf(PaidCallRefusedError);
    expect((e as PaidCallRefusedError).detail).toBe("standing: owner: not known yet");
    expect(w.sent).toHaveLength(0);
    expect(w.rpcs).toHaveLength(0);
  });
});

describe("must-pass: the admin invoices routes are never trial-gated (admin caller, D-0619)", () => {
  it.each([["agent", () => { const fd = new FormData(); fd.set("message", "x"); return invoicesAgentPost(new NextRequest("http://x/api/admin/invoices/agent", { method: "POST", body: fd })); }], ["assist", () => invoicesAssistPost(new NextRequest("http://x/api/admin/invoices/assist", { method: "POST", body: "{}" }))]] as const)(
    "%s: the turn runs under the admin caller; its model call is sent as it is with no trial rpc, even on a database that would refuse",
    async (_n, call) => {
      const trialDb = useWorld(world({ reserve: AT_CAP() }));
      inv.api = trialDb.api;
      const res = await call();
      expect(res.status).toBe(200);
      expect(inv.seen).toEqual([{ userId: ADMIN, missionId: null, admin: true }]);
      expect(trialDb.sent).toHaveLength(1);
      expect(JSON.parse(String(trialDb.sent[0].init?.body)).max_tokens, "no rewrite").toBe(50_000);
      expect(trialDb.rpcs).toHaveLength(0);
      expect(currentPaidCaller()).toBeNull();
    },
  );
});

describe("the worker's chat (paying worker missions, agent/src/runMission.ts) is never refused for want of a website caller", () => {
  it("callClaudeChatWorker / getWorkerChatModel: no caller, sent as it is; the website's getChatModel with no caller is refused", async () => {
    useWorld(world());
    vi.stubEnv("VITEST", "");
    expect(getWorkerChatModel()).toBe(callClaudeChatWorker);
    const ok = await getWorkerChatModel()({ system: "s", messages: [{ role: "user", content: "x" }], maxTokens: 100, timeoutMs: 5000 });
    expect(ok.ok).toBe(true);
    expect(w.sent).toHaveLength(1);
    expect(w.rpcs).toHaveLength(0);
    const refused = await getChatModel()({ system: "s", messages: [{ role: "user", content: "x" }], maxTokens: 100, timeoutMs: 5000 });
    expect(refused).toMatchObject({ ok: false, failure: "trial_refused" });
    expect(w.sent).toHaveLength(1);
  });
  it("the worker's model inside a trial website caller is still gated (noCaller applies only when NO caller is set)", async () => {
    useWorld(world({ reserve: AT_CAP() }));
    const r = await as(w, () => callClaudeChatWith({ system: "s", messages: [{ role: "user", content: "x" }], maxTokens: 100, timeoutMs: 5000 }, { fetchImpl: w.api as typeof fetch, resolveKey: async () => "k", noCaller: "plain" }));
    expect(r).toMatchObject({ ok: false, failure: "trial_refused", messageAr: TRIAL_DAY_DONE_AR });
    expect(w.sent).toHaveLength(0);
  });
  it("agent/src/runMission.ts uses only the worker's chat model; agent/src/main.ts's trial chat passes noCaller", () => {
    const run = readFileSync("agent/src/runMission.ts", "utf8");
    expect(run).not.toMatch(/\bgetChatModel\b/);
    expect(run.match(/getWorkerChatModel\(?/g)?.length).toBe(4);
    expect(readFileSync("agent/src/main.ts", "utf8")).toContain(`chatModel: (input) => callClaudeChatWith(input, { fetchImpl: fetchFn as unknown as typeof fetch, noCaller: "plain" }),`);
  });
  it("noCaller \"plain\" is passed ONLY by tregClient.ts, chatModel.ts's worker entry and agent/src/main.ts", () => {
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p); continue; }
        if (/\.(ts|tsx)$/.test(name) && /noCaller/.test(readFileSync(p, "utf8"))) users.push(p);
      }
    };
    ["src", "agent/src"].forEach(walk);
    expect(users.sort()).toEqual(["agent/src/main.ts", "src/functions/shared/tregClient.ts", "src/lib/agentMission/chatModel.ts", "src/lib/server/spendGate/paidCaller.ts"]);
    const chat = readFileSync("src/lib/agentMission/chatModel.ts", "utf8");
    expect(chat.match(/callClaudeChatWith\(input, \{ noCaller: "plain" \}\)/g)).toHaveLength(1);
    expect(chat).toMatch(/export const callClaudeChat: ChatModelCall = async \(input\) => \{\n  if \(process\.env\.VITEST\) return \{ ok: false, failure: "disabled_in_tests" \};\n  return callClaudeChatWith\(input\);\n\};/);
    expect(readFileSync("src/functions/shared/tregClient.ts", "utf8").match(/noCaller: "plain"/g)).toHaveLength(1);
  });
  it("the legacy test seam: only tests/setup/paidCallerLegacy.ts sets it; dead outside vitest; a website send with no caller is refused again", async () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p); continue; }
        if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) files.push(p);
      }
    };
    ["src", "agent/src", "scripts", "tests/setup"].filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } }).forEach(walk);
    const setters = files.filter((f) => /setNoCallerPlainForTests\(/.test(readFileSync(f, "utf8"))).sort();
    expect(setters).toEqual(["tests/setup/paidCallerLegacy.ts"]);
    expect(readFileSync("src/lib/server/spendGate/paidCaller.ts", "utf8")).toContain('(opts?.noCaller === "plain" || (noCallerPlainForTests && !!process.env.VITEST))');
    // on, but not under vitest: a website send with no caller is refused, nothing sent
    useWorld(world());
    setNoCallerPlainForTests(true);
    vi.stubEnv("VITEST", "");
    try {
      const r = await getChatModel()({ system: "s", messages: [{ role: "user", content: "x" }], maxTokens: 100, timeoutMs: 5000 });
      expect(r).toMatchObject({ ok: false, failure: "trial_refused" });
      expect(w.sent).toHaveLength(0);
    } finally { setNoCallerPlainForTests(false); vi.unstubAllEnvs(); }
  });
  it("D-0620: the worker's model (getWorkerChatModel / callClaudeChatWorker / callClaudeChatWith) is not imported or reachable from any src/app or website.* file", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p); continue; }
        if (/\.(ts|tsx)$/.test(name)) files.push(p);
      }
    };
    ["src", "agent/src"].forEach(walk);
    const worker = /\b(getWorkerChatModel|callClaudeChatWorker|callClaudeChatWith)\b/;
    // code only: a doc comment naming them (paidCaller.ts) is not a use
    const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const CHAT = "src/lib/agentMission/chatModel.ts";
    const users = files.filter((f) => f !== CHAT && worker.test(code(f))).sort();
    // only the worker's two entries name them; no src/ file at all
    expect(users).toEqual(["agent/src/main.ts", "agent/src/runMission.ts"]);
    // no website file reaches them another way: no namespace import or re-export of chatModel.ts, and no src/ file imports the worker's entries
    for (const f of files.filter((x) => x.startsWith("src/"))) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/import \* as \w+ from "[^"]*agentMission\/chatModel"|export \* from "[^"]*agentMission\/chatModel"|export \{[^}]*\} from "[^"]*agentMission\/chatModel"/);
      // a src/ file may import the worker's pure helpers, never runMission.ts or main.ts (the two worker entries)
      expect(s, f).not.toMatch(/(from |import |import\(|require\()"[^"]*\/agent\/src\/(runMission|main)(\.ts)?"/);
    }
    const website = PAID_PATH_GROUPS.filter((g) => g.id.startsWith("website.")).flatMap((g) => g.files);
    expect(website.length).toBeGreaterThan(0);
    // chatModel.ts defines them (a website.chat file: the website reaches it only through getChatModel)
    for (const f of [...website, ...files.filter((x) => x.startsWith("src/app/"))].filter((x) => x !== CHAT)) expect(worker.test(code(f)), f).toBe(false);
  });
});

describe("tregClient.ts: the TREG send (D-0614(1))", () => {
  const call = () => executeTregCall({ endpointId: "icypeas.companies.search", params: { count: 4 }, userId: "u", jobId: "j", routeMaxCostUsd: 0.0123, token: "t", baseUrl: "http://treg.test", skipControlProbe: true } as any);
  it("no website caller (the worker): byte-identical, header order kept, no trial rpc", async () => {
    useWorld(world());
    const r = await call();
    expect(r.ok).toBe(true);
    expect(w.sent).toHaveLength(1);
    expect(Object.keys(w.sent[0].init!.headers as Record<string, string>).slice(0, 4)).toEqual(["X-Treg-Token", "X-Treg-Route-Max-Cost", "Idempotency-Key", "X-Treg-Idempotency-Key"]);
    expect((w.sent[0].init!.headers as Record<string, string>)["X-Treg-Route-Max-Cost"]).toBe("0.0123");
    expect(w.rpcs).toHaveLength(0);
  });
  it("a paying caller: sent as it is, 0 reserve", async () => {
    useWorld(world({ account: false }));
    expect((await as(w, call)).ok).toBe(true);
    expect(w.sent).toHaveLength(1);
    expect(reserves(w)).toHaveLength(0);
  });
  it("must-pass: a trial caller's TREG call is gated: reserves the cap header it sends, settles TREG's reported charge", async () => {
    useWorld(world());
    expect((await as(w, call)).ok).toBe(true);
    expect(reserves(w)).toHaveLength(1);
    expect(reserves(w)[0].args).toMatchObject({ p_user_id: USER, p_kind: "provider", p_bound_usd: 0.0123, p_mission_id: null });
    expect(settles(w)).toHaveLength(1);
    expect(JSON.stringify(settles(w)[0].args)).toContain("0.00228");
  });
  it("must-pass: a trial caller at its cap: refused BEFORE the send, a known zero charge, the Arabic text, never a network failure", async () => {
    useWorld(world({ reserve: AT_CAP() }));
    const r = await as(w, call);
    expect(r).toMatchObject({ ok: false, error: TRIAL_REFUSED_ERROR, httpStatus: 0, costMicro: 0, detail: "trial:account_day", errorDetails: TRIAL_DAY_DONE_AR });
    expect(w.sent).toHaveLength(0);
  });
});
