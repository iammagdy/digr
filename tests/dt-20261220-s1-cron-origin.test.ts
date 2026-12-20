import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * DT-20261220-S1 (P0): the internal worker call never goes to a client-chosen origin and never carries the raw CRON_SECRET.
 * Fake secret, fake fetch, fake database; no network, no money, no production value.
 */
const SECRET = "fake-cron-secret-for-s1-test-only";
const EVIL = "evil.example";

function stubProd(extra: Record<string, string> = {}) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("VERCEL_URL", "");
  vi.stubEnv("DYNO", "");
  vi.stubEnv("APP_URL", "https://diger.tech");
  vi.stubEnv("CRON_SECRET", SECRET);
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); vi.doUnmock("../src/lib/supabase/server"); });

// ---------- nudge route harness (same fake world as tests/dt-20261216-heroku-web-trial-headers.test.ts case 5) ----------
const calls: Array<{ url: string; headers: Record<string, string> }> = [];
const JOB = { id: "job_1", user_id: "user_1", status: "running", step: 1, attempt_count: 1, created_at: new Date().toISOString(), lease_until: null, next_attempt_at: null, updated_at: new Date().toISOString() };

async function nudge(url: string, headers: Record<string, string>) {
  vi.resetModules();
  vi.doMock("../src/lib/supabase/server", () => ({
    createServerSideClient: vi.fn(async () => ({
      auth: { getUser: vi.fn(async () => ({ data: { user: { id: "user_1" } }, error: null })) },
      from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: JOB, error: null })) })) })) })),
    })),
    createAdminClient: vi.fn(() => ({ rpc: vi.fn(async () => ({ data: { success: true }, error: null })), from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })), update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })) })) })),
  }));
  calls.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any) => {
    calls.push({ url: String(input?.url ?? input), headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()) });
    return new Response(JSON.stringify({ success: true, claimed: true }), { status: 200 });
  });
  const { POST } = await import("../src/app/api/jobs/[id]/nudge/route");
  const res = await POST(new NextRequest(url, { method: "POST", headers: { authorization: "Bearer user-token", ...headers } }), { params: Promise.resolve({ id: "job_1" }) });
  return res.status;
}
const hosts = () => calls.map((c) => new URL(c.url).origin);
const secretSent = () => calls.some((c) => JSON.stringify(c.headers).includes(SECRET));

describe("S1 origin: production never takes the internal origin from the request", () => {
  it("case 1: prod (NODE_ENV=production, no VERCEL vars, APP_URL=https://diger.tech) + X-Forwarded-Host: evil.example -> https://diger.tech only", async () => {
    stubProd();
    expect(await nudge("https://diger.tech/api/jobs/job_1/nudge", { host: "diger.tech", "x-forwarded-host": EVIL, "x-forwarded-proto": "https" })).toBe(200);
    expect(hosts()).toEqual(["https://diger.tech"]);
  });

  it("case 2: prod + Host: evil.example (request URL on the evil host) -> https://diger.tech only", async () => {
    stubProd();
    expect(await nudge(`https://${EVIL}/api/jobs/job_1/nudge`, { host: EVIL })).toBe(200);
    expect(hosts()).toEqual(["https://diger.tech"]);
  });

  it("case 3: prod with APP_URL unset -> https://diger.tech", async () => {
    stubProd({ APP_URL: "" });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(resolveInternalBaseUrl()).toBe("https://diger.tech");
  });

  it("case 3b (P2-1 / X5): prod with trailing-slash APP_URL=https://diger.tech/ -> https://diger.tech", async () => {
    stubProd({ APP_URL: "https://diger.tech/" });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(resolveInternalBaseUrl()).toBe("https://diger.tech");
  });

  it("case 4: prod with APP_URL=https://evil.example (not allowlisted) -> throws, and the nudge sends no request and no secret", async () => {
    stubProd({ APP_URL: `https://${EVIL}` });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(() => resolveInternalBaseUrl()).toThrow("internal worker origin is invalid");
    await nudge("https://diger.tech/api/jobs/job_1/nudge", { host: "diger.tech" });
    expect(calls).toEqual([]);
  });

  it.each([["http://127.0.0.1:3000"], ["http://diger.tech"], ["https://diger.tech.evil.example"], ["https://diger.tech/path"], ["https://user:pw@diger.tech"]])("case 4b: prod with APP_URL=%s -> throws (fail closed)", async (appUrl) => {
    stubProd({ APP_URL: appUrl });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(() => resolveInternalBaseUrl()).toThrow("internal worker origin is invalid");
  });

  it("case 5: VERCEL_ENV=production -> the fixed origin still works", async () => {
    stubProd({ NODE_ENV: "production", VERCEL_ENV: "production", VERCEL: "1" });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(resolveInternalBaseUrl()).toBe("https://diger.tech");
    vi.stubEnv("APP_URL", "");
    expect(resolveInternalBaseUrl()).toBe("https://diger.tech");
  });

  it("case 5b: Vercel preview uses its own platform-set deployment URL, never the request", async () => {
    stubProd({ VERCEL_ENV: "preview", VERCEL: "1", VERCEL_URL: "digr-abc123-team.vercel.app" });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(resolveInternalBaseUrl()).toBe("https://digr-abc123-team.vercel.app");
    vi.stubEnv("VERCEL_URL", EVIL);
    expect(() => resolveInternalBaseUrl()).toThrow("internal worker origin is invalid");
  });

  it("case 5c: Heroku DYNO set counts as production even if NODE_ENV were not production", async () => {
    stubProd({ NODE_ENV: "development", DYNO: "web.1", APP_URL: "http://localhost:3000" });
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(() => resolveInternalBaseUrl()).toThrow("internal worker origin is invalid");
    vi.stubEnv("APP_URL", "https://diger.tech");
    expect(resolveInternalBaseUrl()).toBe("https://diger.tech");
  });

  it("case 6: NODE_ENV=development keeps APP_URL / localhost", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DYNO", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("APP_URL", "http://localhost:3000");
    const { resolveInternalBaseUrl } = await import("../src/lib/server/cronAuth");
    expect(resolveInternalBaseUrl()).toBe("http://localhost:3000");
    vi.stubEnv("APP_URL", "");
    expect(resolveInternalBaseUrl()).toBe("http://127.0.0.1:3000");
  });

  it("case 8: nudge with a foreign X-Forwarded-Host -> fetch only to https://diger.tech, and no raw secret in any outgoing header", async () => {
    stubProd();
    expect(await nudge("https://diger.tech/api/jobs/job_1/nudge", { host: "diger.tech", "x-forwarded-host": EVIL, "x-forwarded-proto": "http" })).toBe(200);
    expect(hosts()).toEqual(["https://diger.tech"]);
    expect(calls[0].url).toBe("https://diger.tech/api/worker/chunk");
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].headers["x-cron-secret"]).toBeUndefined();
    expect(calls[0].headers["x-worker-signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(secretSent()).toBe(false);
  });
});

describe("S1 headers: outgoing internal dispatch is HMAC only", () => {
  it("case 7a: createInternalWorkerAuthHeaders has no Authorization and no x-cron-secret, and carries the HMAC trio", async () => {
    stubProd();
    const { createInternalWorkerAuthHeaders } = await import("../src/lib/server/cronAuth");
    const h = createInternalWorkerAuthHeaders("job_1");
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("authorization");
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-cron-secret");
    expect(JSON.stringify(h)).not.toContain(SECRET);
    expect(h["x-worker-job-id"]).toBe("job_1");
    expect(h["x-worker-timestamp"]).toMatch(/^\d+$/);
    expect(h["x-worker-signature"]).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ---------- case 7b: every receiver of verifyCronSecret accepts an HMAC-only call; counter: no auth -> 401; scheduler Bearer -> accepted ----------
const AFTER_AUTH = "s1-after-auth-stub";
type Receiver = { name: string; call: (req: NextRequest) => Promise<Response> };
const receivers: Receiver[] = [
  { name: "cron/drive", call: async (req) => (await import("../src/app/api/cron/drive/route")).GET(req) },
  { name: "cron/chat-reminder", call: async (req) => (await import("../src/app/api/cron/chat-reminder/route")).GET(req) },
  { name: "cron/signup-bonus", call: async (req) => (await import("../src/app/api/cron/signup-bonus/route")).GET(req) },
  { name: "cron/treg-pool", call: async (req) => (await import("../src/app/api/cron/treg-pool/route")).GET(req) },
  { name: "cron/watchdog", call: async (req) => (await import("../src/app/api/cron/watchdog/route")).GET(req) },
  { name: "worker/chunk", call: async (req) => (await import("../src/app/api/worker/chunk/route")).POST(req) },
  { name: "retention handler", call: async (req) => (await import("../src/lib/retention/handler")).handleRetentionCron(req, () => { throw new Error(AFTER_AUTH); }) },
];

/** Status the receiver answers, or "past-auth" when it got past verifyCronSecret and hit the stubbed database. */
async function hit(r: Receiver, headers: Record<string, string>): Promise<number | "past-auth"> {
  vi.resetModules();
  vi.doMock("../src/lib/supabase/server", () => ({
    // worker/chunk builds the client before it authenticates: the client itself is a trap that throws on first use.
    createAdminClient: vi.fn(() => new Proxy({}, { get: () => { throw new Error(AFTER_AUTH); } })),
    createServerSideClient: vi.fn(async () => { throw new Error(AFTER_AUTH); }),
  }));
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error(AFTER_AUTH); });
  const req = new NextRequest(`https://diger.tech/api/${r.name}`, { method: r.name === "worker/chunk" ? "POST" : "GET", headers, ...(r.name === "worker/chunk" ? { body: JSON.stringify({ jobId: "job_1", expectedStep: 0, disableSelfChain: true }) } : {}) });
  try {
    const res = await r.call(req);
    return res.status === 401 || res.status === 403 ? res.status : "past-auth";
  } catch (e: any) {
    if (String(e?.message).includes(AFTER_AUTH)) return "past-auth";
    throw e;
  }
}

describe("S1 receivers", () => {
  beforeEach(() => stubProd());
  for (const r of receivers) {
    it(`case 7b ${r.name}: HMAC-only headers from createInternalWorkerAuthHeaders are accepted`, async () => {
      const { createInternalWorkerAuthHeaders } = await import("../src/lib/server/cronAuth");
      expect(await hit(r, createInternalWorkerAuthHeaders("job_1"))).toBe("past-auth");
    });
    it(`counter ${r.name}: no auth -> 401`, async () => {
      expect(await hit(r, {})).toBe(401);
    });
    it(`counter ${r.name}: the real scheduler's Bearer CRON_SECRET is still accepted`, async () => {
      expect(await hit(r, { authorization: `Bearer ${SECRET}` })).toBe("past-auth");
    });
  }
});

// ---------- P1-2 (C2 drive + C3 chunk self-chain forged-host) & P1-1 (bad APP_URL must not fail/release a saved chunk) ----------
describe("S1 callers C2 (drive) and C3 (chunk self-chain) + P1-1", () => {
  afterEach(async () => {
    const { setProviderAdapterForTesting } = await import("../src/lib/server/tregAdapter");
    setProviderAdapterForTesting(null);
    vi.doUnmock("../src/lib/server/sendPlatformEmail");
    vi.doUnmock("../src/functions/shared/catalogClient");
  });

  it("P1-2 C2: cron/drive with forged X-Forwarded-Host -> fetch only https://diger.tech/api/worker/chunk, HMAC only, no raw secret", async () => {
    stubProd();
    vi.resetModules();
    const dueJob = {
      id: "job_drive_1",
      step: 0,
      status: "running",
      lease_until: null,
      next_attempt_at: null,
      updated_at: new Date(Date.now() - 120_000).toISOString(),
    };
    const makeChain = (rows: any[]) => {
      const chain: any = {
        select: () => chain, eq: () => chain, in: () => chain, or: () => chain,
        gt: () => chain, lt: () => chain, is: () => chain, not: () => chain,
        order: () => chain, limit: () => chain,
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        upsert: async () => ({ data: null, error: null }),
        insert: async () => ({ data: null, error: null }),
        update: () => chain,
        then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej),
      };
      return chain;
    };
    const emptyChain = makeChain([]);
    const jobsChain = makeChain([dueJob]);
    vi.doMock("../src/lib/supabase/server", () => ({
      createServerSideClient: vi.fn(async () => { throw new Error("unused"); }),
      createAdminClient: vi.fn(() => ({
        rpc: vi.fn(async () => ({ data: [], error: null })),
        from: (table: string) => (table === "jobs" ? jobsChain : emptyChain),
      })),
    }));
    calls.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any) => {
      calls.push({ url: String(input?.url ?? input), headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()) });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const { GET } = await import("../src/app/api/cron/drive/route");
    const res = await GET(new NextRequest("https://diger.tech/api/cron/drive", {
      headers: { authorization: `Bearer ${SECRET}`, host: EVIL, "x-forwarded-host": EVIL, "x-forwarded-proto": "http" },
    }));
    expect(res.status).toBe(200);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe("https://diger.tech/api/worker/chunk");
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].headers["x-cron-secret"]).toBeUndefined();
    expect(calls[0].headers["x-worker-signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(secretSent()).toBe(false);
  });

  async function runNotFinishedChunk(appUrl: string, extraHeaders: Record<string, string> = {}) {
    // DYNO="web.1" keeps resolveInternalBaseUrl() in production allowlist mode while allowing setProviderAdapterForTesting in chunk/route.ts
    stubProd({ APP_URL: appUrl, DYNO: "web.1", NODE_ENV: "development", ENABLE_MOCK_PROVIDER: "true" });
    vi.resetModules();
    const rpcCalls: Array<{ name: string; args: any }> = [];
    const partials = new Map<string, Buffer>();
    const jobRow = {
      id: "job_chunk_1",
      user_id: "user_1",
      status: "running",
      step: 0,
      current_cursor: null,
      delivered_units: 0,
      target_volume_max: 4,
      target_volume_min: 1,
      endpoint_id: "icypeas.companies.search",
      unit_price: 3,
      reserved_credits: 14,
      params_json: { query: "tech" },
    };
    const makeTable = (rows: any[]) => {
      const api: any = {
        select: () => api, eq: () => api, in: () => api, or: () => api, not: () => api, order: () => api, limit: () => api,
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        insert: async () => ({ data: null, error: null }),
        upsert: async () => ({ data: null, error: null }),
        then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej),
      };
      return api;
    };
    vi.doMock("../src/lib/supabase/server", () => ({
      createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) } })),
      createAdminClient: vi.fn(() => ({
        rpc: vi.fn(async (name: string, args: any) => {
          rpcCalls.push({ name, args });
          if (name === "claim_job_chunk") {
            return { data: { claimed: true, job_id: args.p_job_id, user_id: "user_1", step: 0, current_cursor: null, delivered_units: 0, target_volume_max: 4, target_volume_min: 1, endpoint_id: "icypeas.companies.search", unit_price: 3 }, error: null };
          }
          if (name === "trial_account") return { data: false, error: null };
          if (name === "reserve_provider_spend_atomic") return { data: { allowed: true, cost_id: 11 }, error: null };
          if (name === "complete_chunk") return { data: { success: true, delivered_units: args.p_new_delivered_units }, error: null };
          return { data: { success: true }, error: null };
        }),
        storage: {
          from: () => ({
            upload: async (path: string, body: any) => { partials.set(path, Buffer.isBuffer(body) ? body : Buffer.from(String(body))); return { data: { path }, error: null }; },
            download: async (path: string) => { const b = partials.get(path); return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "not_found" } }; },
            remove: async () => ({ data: [], error: null }),
          }),
        },
        from: (table: string) => makeTable(table === "jobs" ? [jobRow] : []),
      })),
    }));
    vi.doMock("../src/lib/server/sendPlatformEmail", () => ({ sendPlatformEmail: vi.fn(async () => undefined), getRecipient: vi.fn(async () => null) }));
    vi.doMock("../src/functions/shared/catalogClient", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../src/functions/shared/catalogClient")>()),
      getEndpointDetails: vi.fn(async () => null),
      searchCatalog: vi.fn(async () => []),
    }));

    const { setProviderAdapterForTesting } = await import("../src/lib/server/tregAdapter");
    setProviderAdapterForTesting(async () => ({
      ok: true as const,
      httpStatus: 200,
      rows: [{ name: "Co A", domain: "a.example" }, { name: "Co B", domain: "b.example" }],
      nextCursor: "cursor_1",
      costUsd: 0.001,
      costMicro: 1000,
      tregCallId: "call_ok",
    }));

    calls.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any) => {
      calls.push({ url: String(input?.url ?? input), headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()) });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const { createInternalWorkerAuthHeaders } = await import("../src/lib/server/cronAuth");
    const { POST } = await import("../src/app/api/worker/chunk/route");
    const res = await POST(new NextRequest("https://diger.tech/api/worker/chunk", {
      method: "POST",
      headers: { "content-type": "application/json", ...createInternalWorkerAuthHeaders("job_chunk_1"), ...extraHeaders },
      body: JSON.stringify({ jobId: "job_chunk_1", expectedStep: 0 }),
    }));
    // Flush the non-Next.js fallback scheduled self-chain task
    await new Promise((r) => setTimeout(r, 20));
    return { status: res.status, body: await res.json(), rpcCalls };
  }

  it("P1-2 C3: worker/chunk self-chain with forged X-Forwarded-Host -> fetch only https://diger.tech/api/worker/chunk, HMAC only, no raw secret", async () => {
    const out = await runNotFinishedChunk("https://diger.tech", { host: EVIL, "x-forwarded-host": EVIL, "x-forwarded-proto": "http" });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ success: true, done: false });
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe("https://diger.tech/api/worker/chunk");
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].headers["x-cron-secret"]).toBeUndefined();
    expect(calls[0].headers["x-worker-signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(secretSent()).toBe(false);
  });

  it("P1-1: worker/chunk with bad APP_URL=https://evil.example after saving rows -> still returns 200 done:false, no record_chunk_failure, no release RPC, no fetch", async () => {
    const out = await runNotFinishedChunk(`https://${EVIL}`);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ success: true, done: false });
    expect(calls).toEqual([]);
    expect(out.rpcCalls.map((c) => c.name)).not.toContain("record_chunk_failure");
    expect(out.rpcCalls.map((c) => c.name)).not.toContain("release_job_atomic");
  });
});
