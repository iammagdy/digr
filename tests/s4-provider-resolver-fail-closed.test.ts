import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * S4 C2: the provider resolver FAILS CLOSED. A settings read that fails is not a missing value: the day's cap is then 0 and nothing is spent.
 * The chunk route is replayed through the same harness shape as provider-call-caps.test.ts, with the settings row answering an error, a value, or nothing.
 */
const db = vi.hoisted(() => ({
  jobs: [] as any[], quotes: [] as any[],
  partials: new Map<string, Buffer>(), results: new Map<string, Buffer>(),
  rpcCalls: [] as Array<{ name: string; args: any }>, events: [] as any[],
  step: 0, cursor: null as string | null, deliveredUnits: 0, targetVolumeMax: 2, unitPrice: 2, reserved: 6, settings: "missing" as "missing" | "error" | { value: unknown },
}));

function builder(rows: () => any[]) {
  const filters: Array<[string, unknown]> = [];
  const apply = () => rows().filter((row) => filters.every(([col, val]) => row[col] === val));
  const api: any = {
    select: () => api, eq: (c: string, v: unknown) => { filters.push([c, v]); return api; },
    in: () => api, or: () => api, not: () => api, order: () => api, limit: () => api,
    maybeSingle: async () => ({ data: apply()[0] ?? null, error: null }),
    then: (resolve: any, reject: any) => Promise.resolve({ data: apply(), error: null }).then(resolve, reject),
  };
  return api;
}

vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) } })),
  createAdminClient: vi.fn(() => ({
    rpc: vi.fn(async (name: string, args: any) => {
      db.rpcCalls.push({ name, args });
      if (name === "claim_job_chunk") return { data: { claimed: true, job_id: args.p_job_id, user_id: "user_1", step: db.step, current_cursor: db.cursor, delivered_units: db.deliveredUnits, target_volume_max: db.targetVolumeMax, target_volume_min: 1, endpoint_id: "icypeas.companies.search", unit_price: db.unitPrice }, error: null };
      if (name === "reserve_provider_spend_atomic") return { data: { allowed: true, cost_id: 11 }, error: null };
      if (name === "commit_provider_spend") return { data: { success: true }, error: null };
      if (name === "complete_chunk") {
        db.step += 1; db.deliveredUnits = args.p_new_delivered_units; db.cursor = args.p_new_cursor;
        const job = db.jobs.find((row) => row.id === args.p_job_id);
        if (job) Object.assign(job, { current_cursor: db.cursor, delivered_units: db.deliveredUnits, status: "running" });
        return { data: { success: true, delivered_units: db.deliveredUnits }, error: null };
      }
      if (name === "settle_job_atomic") return { data: { success: true, charged_credits: Math.min(Math.ceil(db.deliveredUnits * db.unitPrice), db.reserved), refunded_credits: 0 }, error: null };
      if (name === "release_job_atomic") return { data: { success: true, released_credits: db.reserved }, error: null };
      return { data: { success: true }, error: null };
    }),
    storage: {
      from: (bucket: string) => {
        const store = bucket === "partials" ? db.partials : db.results;
        return {
          upload: async (path: string, body: any) => { store.set(path, Buffer.isBuffer(body) ? body : Buffer.from(String(body))); return { data: { path }, error: null }; },
          download: async (path: string) => { const buf = store.get(path); return buf ? { data: new Blob([new Uint8Array(buf)]), error: null } : { data: null, error: { message: "not_found" } }; },
          remove: async (paths: string[]) => { for (const p of paths) store.delete(p); return { data: paths, error: null }; },
        };
      },
    },
    from: (table: string) => {
      if (table === "settings_private") {
        const api: any = { select: () => api, eq: () => api, maybeSingle: async () => (db.settings === "error" ? { data: null, error: { message: "settings_read_failed" } } : db.settings === "missing" ? { data: null, error: null } : { data: { value: db.settings.value }, error: null }) };
        return api;
      }
      if (table === "jobs") return builder(() => db.jobs);
      if (table === "plans_quotes") return builder(() => db.quotes);
      if (table === "job_events" || table === "notifications" || table === "artifact_versions") {
        const base = builder(() => (table === "job_events" ? db.events : []));
        return { ...base, insert: async (row: any) => { if (table === "job_events") db.events.push(row); return { data: row, error: null }; }, upsert: async (row: any) => ({ data: row, error: null }) };
      }
      return builder(() => []);
    },
  })),
}));
vi.mock("../src/lib/server/sendPlatformEmail", () => ({ sendPlatformEmail: vi.fn(async () => undefined), getRecipient: vi.fn(async () => null) }));
vi.mock("../src/functions/shared/catalogClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/functions/shared/catalogClient")>()),
  getEndpointDetails: vi.fn(async () => null), searchCatalog: vi.fn(async () => []),
}));

import { jobIdForQuote } from "../src/lib/server/retryReuse";
import { setProviderAdapterForTesting } from "../src/lib/server/tregAdapter";
import { resolveProviderDailyCapUsd, resolveAllProviderDailyCaps } from "../src/lib/server/multiProvider/providerCaps";
import { createCallRecorder } from "../src/lib/server/multiProvider/callRecorder";
import { PROVIDER_LIMITS_KEY } from "../src/lib/server/providerLimits";
import { DEFAULT_PROVIDER_DAILY_SPEND_CAP_USD } from "../src/lib/calculatorPricing";

const JOB = jobIdForQuote("quote_s4c2");

function quote(target: number) {
  return {
    id: "quote_s4c2", user_id: "user_1", output_formats: ["xlsx"],
    items: [{ capabilitySlug: "icypeas-companies-search", endpointId: "icypeas.companies.search", targetVolumeMax: target, paginationStrategy: "cursor",
      params: { country: "Egypt", industry: "الكهرباء والطاقة الكهربائية", query: { location: { include: ["Egypt"] } }, pagination: { size: 6 } } }],
  };
}
function reset(settings: typeof db.settings) {
  db.jobs = [{ id: JOB, user_id: "user_1", status: "running", current_cursor: null, target_volume_max: 2, delivered_units: 0, created_at: new Date().toISOString() }];
  db.quotes = [quote(2)];
  db.partials.clear(); db.results.clear(); db.rpcCalls = []; db.events = [];
  db.step = 0; db.cursor = null; db.deliveredUnits = 0; db.targetVolumeMax = 2; db.unitPrice = 2; db.reserved = 6;
  db.settings = settings;
}

/** A settings client for the resolver unit tests: one row, an error, or nothing. */
function settingsClient(mode: "error" | "missing" | { value: unknown }) {
  return { from: (_t: string) => { const api: any = { select: () => api, eq: () => api, maybeSingle: async () => (mode === "error" ? { data: null, error: { message: "boom" } } : mode === "missing" ? { data: null, error: null } : { data: { value: mode.value }, error: null }) }; return api; } };
}

describe("S4 C2: the resolver fails closed", () => {
  it("a settings read error makes the TREG daily cap REJECT (never the built-in default)", async () => {
    await expect(resolveProviderDailyCapUsd(settingsClient("error"), "treg")).rejects.toThrow("provider_limits_read_failed");
  });

  it("the call recorder turns that rejection into a refusal: cap, no reserve RPC, and the adapter is never reached", async () => {
    const rpc = vi.fn(async () => ({ data: { allowed: true, cost_id: 1 }, error: null }));
    const client = { ...settingsClient("error"), rpc };
    const recorder = createCallRecorder(client);
    const res = await recorder.reserve({ provider: "treg", capabilityId: "directory", estimatedUsd: 0.01, jobId: "job_1" });
    expect(res).toEqual({ allowed: false, costId: null, reason: "cap" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a healthy read gives the live cap exactly as before", async () => {
    expect(await resolveProviderDailyCapUsd(settingsClient({ value: { dailyUsd: 2.5 } }), "treg")).toBe(2.5);
    const rpc = vi.fn(async () => ({ data: { allowed: true, cost_id: 7 }, error: null }));
    const res = await createCallRecorder({ ...settingsClient({ value: { dailyUsd: 2.5 } }), rpc }).reserve({ provider: "treg", capabilityId: "c", estimatedUsd: 0.01, jobId: "j" });
    expect(res).toEqual({ allowed: true, costId: 7 });
    expect(rpc).toHaveBeenCalledWith("reserve_provider_spend_atomic", { p_job_id: "j", p_provider: "treg", p_estimated_cost_usd: 0.01, p_daily_cap_usd: 2.5 });
  });

  it("a MISSING row (no error) keeps the documented default, as before", async () => {
    expect(await resolveProviderDailyCapUsd(settingsClient("missing"), "treg")).toBe(DEFAULT_PROVIDER_DAILY_SPEND_CAP_USD);
    expect(DEFAULT_PROVIDER_DAILY_SPEND_CAP_USD).toBe(0.8);
  });

  it("the routing/display helper is unchanged and never throws on a read error (it only ranks providers; every real spend still goes through the strict reserve above)", async () => {
    const caps = await resolveAllProviderDailyCaps(settingsClient("error"));
    expect(caps).toMatchObject({ firecrawl: 0, contextdev: 0 });
    expect(Number.isFinite(caps.treg)).toBe(true);
  });

  it("the settings key read is the provider limits row", () => {
    expect(PROVIDER_LIMITS_KEY).toBe("provider_limits");
  });
});

describe("S4 C2 / P2-2: the chunk route with an unreadable or zero day cap", () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = { CRON_SECRET: process.env.CRON_SECRET, ENABLE_MOCK_PROVIDER: process.env.ENABLE_MOCK_PROVIDER, NODE_ENV: process.env.NODE_ENV, VERCEL_ENV: process.env.VERCEL_ENV };
    process.env.CRON_SECRET = "caps-test-secret"; process.env.ENABLE_MOCK_PROVIDER = "true"; (process.env as any).NODE_ENV = "test"; process.env.VERCEL_ENV = "development";
  });
  afterEach(() => {
    setProviderAdapterForTesting(null);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete (process.env as any)[k]; else (process.env as any)[k] = v; }
  });

  async function callOnce() {
    const route = await import("../src/app/api/worker/chunk/route");
    let adapterCalls = 0;
    setProviderAdapterForTesting(async (input) => {
      adapterCalls += 1;
      const rows = Array.from({ length: input.pageSize }, (_, i) => ({ id: `eg_${i}`, company_name: `Egypt Electric ${i}`, industry: "Utilities", description: "Electricity and power distribution grid operator", location: "Cairo, Egypt", website: `https://eg-electric-${i}.example.com` }));
      return { ok: true, httpStatus: 200, rows, nextCursor: "c1", costUsd: 0.001, costMicro: 1000, tregCallId: "call_1" };
    });
    const res = await route.POST(new NextRequest("http://127.0.0.1:3000/api/worker/chunk", {
      method: "POST", headers: { authorization: "Bearer caps-test-secret" },
      body: JSON.stringify({ jobId: JOB, expectedStep: db.step, disableSelfChain: true }),
    }));
    return { status: res.status, json: await res.json(), adapterCalls, reserves: db.rpcCalls.filter((c) => c.name === "reserve_provider_spend_atomic") };
  }

  it("a settings read ERROR: the reserve is refused, the RPC is never asked, no provider call is made, the job is released with the cap message", async () => {
    reset("error");
    const out = await callOnce();
    expect(out.reserves).toHaveLength(0);
    expect(out.adapterCalls).toBe(0);
    expect(out.status).toBe(429);
    expect(out.json).toMatchObject({ released: true, capExceeded: true, chargedCredits: 0 });
    expect(db.rpcCalls.some((c) => c.name === "release_job_atomic")).toBe(true);
  });

  it("a stored day cap of 0 is refused in JS as well: no reserve RPC, no provider call (P2-2)", async () => {
    reset({ value: { dailyUsd: 0 } });
    const out = await callOnce();
    expect(out.reserves).toHaveLength(0);
    expect(out.adapterCalls).toBe(0);
    expect(out.json).toMatchObject({ released: true, capExceeded: true });
  });

  it("a healthy read: the live cap is the one sent to the reserve, and the call goes ahead", async () => {
    reset({ value: { dailyUsd: 3.25 } });
    const out = await callOnce();
    expect(out.reserves).toHaveLength(1);
    expect(out.reserves[0].args.p_daily_cap_usd).toBe(3.25);
    expect(out.adapterCalls).toBe(1);
  });

  it("a missing row (no error): the default 0.80 is sent, as before", async () => {
    reset("missing");
    const out = await callOnce();
    expect(out.reserves).toHaveLength(1);
    expect(out.reserves[0].args.p_daily_cap_usd).toBe(0.8);
    expect(out.adapterCalls).toBe(1);
  });
});
