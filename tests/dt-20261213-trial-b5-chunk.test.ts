import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * DT-20261213 PR-B5, HoCR C1 (D-0619): `/api/worker/chunk` sets the JOB OWNER's caller at its entry and binds the owner from the claimed job row, before
 * any paid call. A paying owner's legacy chunk job is never refused and makes no trial reserve; a trial owner's TREG call is gated (and refused at the cap
 * before anything is sent, never a 500). Fake database, fake TREG: no network, no money.
 */
const db = vi.hoisted(() => ({
  owner: "user_paying",
  trialOwners: new Set<string>(),
  atCap: false,
  jobs: [] as any[],
  quotes: [] as any[],
  partials: new Map<string, Buffer>(),
  results: new Map<string, Buffer>(),
  rpcCalls: [] as Array<{ name: string; args: any }>,
  events: [] as any[],
  step: 0,
  cursor: null as string | null,
  deliveredUnits: 0,
}));

function builder(rows: () => any[]) {
  const filters: Array<[string, unknown]> = [];
  const apply = () => rows().filter((row) => filters.every(([col, val]) => row[col] === val));
  const api: any = {
    select: () => api,
    eq: (col: string, val: unknown) => { filters.push([col, val]); return api; },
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
      if (name === "claim_job_chunk") {
        return { data: { claimed: true, job_id: args.p_job_id, user_id: db.owner, step: db.step, current_cursor: db.cursor, delivered_units: db.deliveredUnits, target_volume_max: 4, target_volume_min: 1, endpoint_id: "icypeas.companies.search", unit_price: 3 }, error: null };
      }
      if (name === "trial_account") return { data: db.trialOwners.has(args.p_uid), error: null };
      if (name === "trial_limits") return { data: { mode: "enforce", maxOutputTokens: 8192 }, error: null };
      if (name === "trial_call_reserve_atomic") return { data: db.atCap ? { ok: false, trial: true, reason: "account_day" } : { ok: true, trial: true, id: args.p_key }, error: null };
      if (name === "trial_call_settle_atomic") return { data: { ok: true }, error: null };
      if (name === "reserve_provider_spend_atomic") return { data: { allowed: true, cost_id: 11 }, error: null };
      if (name === "complete_chunk") {
        db.step += 1;
        db.deliveredUnits = args.p_new_delivered_units;
        db.cursor = args.p_new_cursor;
        const job = db.jobs.find((row) => row.id === args.p_job_id);
        if (job) Object.assign(job, { current_cursor: db.cursor, delivered_units: db.deliveredUnits, status: "running" });
        return { data: { success: true, delivered_units: db.deliveredUnits }, error: null };
      }
      if (name === "settle_job_atomic") return { data: { success: true, already_settled: false, reserved_credits: 14, charged_credits: Math.ceil(db.deliveredUnits * 3), delivered_units: db.deliveredUnits }, error: null };
      if (name === "release_job_atomic") return { data: { success: true, released_credits: 14 }, error: null };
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
      if (table === "jobs") return builder(() => db.jobs);
      if (table === "plans_quotes") return builder(() => db.quotes);
      if (table === "job_events" || table === "notifications" || table === "artifact_versions") {
        const base = builder(() => (table === "job_events" ? db.events : []));
        return { ...base, insert: async (row: any) => { if (table === "job_events") db.events.push({ created_at: new Date().toISOString(), ...row }); return { data: row, error: null }; }, upsert: async (row: any) => ({ data: row, error: null }) };
      }
      return builder(() => []);
    },
  })),
}));
vi.mock("../src/lib/server/sendPlatformEmail", () => ({ sendPlatformEmail: vi.fn(async () => undefined), getRecipient: vi.fn(async () => null) }));
vi.mock("../src/functions/shared/catalogClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/functions/shared/catalogClient")>()),
  getEndpointDetails: vi.fn(async () => null),
  searchCatalog: vi.fn(async () => []),
}));

import { setProviderAdapterForTesting } from "../src/lib/server/tregAdapter";
import { jobIdForQuote } from "../src/lib/server/retryReuse";
import { setRowAdvisorForTesting } from "../src/lib/server/rowReviewAdvisor";
import { __resetCallRecorderForTests } from "../src/lib/server/multiProvider/callRecorder";
import { currentPaidCaller, setNoCallerPlainForTests } from "../src/lib/server/spendGate/paidCaller";

// PR-B5: the trial suites test the real "no caller" rule: the legacy test seam (tests/setup/paidCallerLegacy.ts) is off here
beforeEach(() => { setNoCallerPlainForTests(false); });
import { executeTregCall, TRIAL_REFUSED_ERROR } from "../src/functions/shared/tregClient";
import { TRIAL_DAY_DONE_AR } from "../src/lib/trialText";

const JOB = jobIdForQuote("quote_b5_chunk");
const electrical = (id: string, name: string) => ({ company_name: name, industry: "Electrical/Electronic Manufacturing", description: `${name} builds substations and switchgear`, location: "Cairo, Egypt", website: `https://${id}.example.com` });

function resetDb(owner: string, trial: boolean, atCap = false) {
  db.owner = owner;
  db.trialOwners = new Set(trial ? [owner] : []);
  db.atCap = atCap;
  db.jobs = [{ id: JOB, user_id: owner, status: "running", step: 0, current_cursor: null, delivered_units: 0, target_volume_max: 4, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }];
  db.quotes = [{ id: "quote_b5_chunk", user_id: owner, items: [{ capabilitySlug: "icypeas-companies-search", endpointId: "icypeas.companies.search", params: { count: 4, query: { keyword: { include: ["electrical"] }, location: { include: ["Egypt"] } }, country: "مصر", industry: "كهرباء" }, targetVolumeMax: 4, paginationStrategy: "cursor", unitCostUsd: 0.00038, pricingUnit: "item" }], output_formats: ["xlsx"] }];
  db.partials.clear(); db.results.clear(); db.rpcCalls = []; db.events = [];
  db.step = 0; db.cursor = null; db.deliveredUnits = 0;
}

describe("C1 (D-0619): /api/worker/chunk spends for the job owner", () => {
  let saved: Record<string, string | undefined>;
  const seen: unknown[] = [];
  const tregResults: any[] = [];
  const sent: string[] = [];
  beforeEach(() => {
    saved = { CRON_SECRET: process.env.CRON_SECRET, ENABLE_MOCK_PROVIDER: process.env.ENABLE_MOCK_PROVIDER, NODE_ENV: process.env.NODE_ENV, VERCEL_ENV: process.env.VERCEL_ENV };
    process.env.CRON_SECRET = "b5-secret"; process.env.ENABLE_MOCK_PROVIDER = "true"; (process.env as any).NODE_ENV = "test"; process.env.VERCEL_ENV = "development";
    seen.length = 0; tregResults.length = 0; sent.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: any) => { sent.push(String(url)); return new Response(JSON.stringify({ ok: true, rows: [] }), { status: 200, headers: { "x-treg-cost-micro": "2280" } }); }));
    setRowAdvisorForTesting(async () => { seen.push({ where: "review", caller: currentPaidCaller() }); return { verdicts: new Map(), usage: null, failure: null }; });
    // the page provider: the REAL tregClient send (so the trial gate decides), then the page the worker reads
    setProviderAdapterForTesting(async () => {
      seen.push({ where: "treg", caller: currentPaidCaller() });
      const r = await executeTregCall({ endpointId: "icypeas.companies.search", params: { count: 4 }, userId: db.owner, jobId: JOB, routeMaxCostUsd: 0.01, token: "t", baseUrl: "http://treg.test", skipControlProbe: true } as any);
      tregResults.push(r);
      return r.ok
        ? { ok: true as const, httpStatus: 200, rows: [electrical("a1", "Alpha Electric"), electrical("a2", "Beta Power")], nextCursor: null, costUsd: 0.00228, costMicro: 2280, tregCallId: "call_ok" }
        : { ok: false as const, httpStatus: 503, rows: [], nextCursor: null, costUsd: 0, costMicro: 0, tregCallId: "", errorMessageAr: r.errorDetails ?? "تعذر" } as any;
    });
    __resetCallRecorderForTests();
  });
  afterEach(() => {
    setProviderAdapterForTesting(null);
    setRowAdvisorForTesting(null);
    __resetCallRecorderForTests();
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete (process.env as any)[k]; else (process.env as any)[k] = v; }
  });

  async function runChunk(extraBody: Record<string, unknown> = {}): Promise<number> {
    const route = await import("../src/app/api/worker/chunk/route");
    const res = await route.POST(new NextRequest("http://127.0.0.1:3000/api/worker/chunk", { method: "POST", headers: { authorization: "Bearer b5-secret" }, body: JSON.stringify({ jobId: JOB, expectedStep: 0, disableSelfChain: true, ...extraBody }) }));
    return res.status;
  }
  const trialRpcs = () => db.rpcCalls.filter((c) => c.name.startsWith("trial_call_"));

  it("must-pass: a paying owner's legacy chunk job is never refused: TREG sent, 0 trial reserve/settle, the caller is the owner (no mission)", async () => {
    resetDb("user_paying", false);
    expect(await runChunk()).toBeLessThan(500);
    expect(seen.filter((s: any) => s.where === "treg").length).toBeGreaterThanOrEqual(1);
    for (const s of seen as any[]) expect(s.caller, s.where).toEqual({ userId: "user_paying", missionId: null });
    expect(tregResults.every((r) => r.ok === true)).toBe(true);
    expect(sent.length).toBe(tregResults.length);
    expect(trialRpcs()).toEqual([]);
    expect(db.rpcCalls.filter((c) => c.name === "trial_account").every((c) => c.args.p_uid === "user_paying")).toBe(true);
  });

  it("the owner comes from the CLAIM ROW, never from the request body (HoCR P2-7 / OWN3): a body naming another (trial) user changes nothing", async () => {
    resetDb("user_paying", false);
    db.trialOwners.add("user_from_body");
    expect(await runChunk({ userId: "user_from_body", user_id: "user_from_body", ownerId: "user_from_body" })).toBeLessThan(500);
    expect(seen.filter((s: any) => s.where === "treg").length).toBeGreaterThanOrEqual(1);
    for (const s of seen as any[]) expect(s.caller, s.where).toEqual({ userId: "user_paying", missionId: null });
    expect(trialRpcs()).toEqual([]);
    expect(db.rpcCalls.filter((c) => c.name === "trial_account").map((c) => c.args.p_uid)).not.toContain("user_from_body");
  });

  it("must-pass: a trial owner's chunk-job TREG call is gated: one reserve per send, as the owner, at account level", async () => {
    resetDb("user_trial", true);
    expect(await runChunk()).toBeLessThan(500);
    const reserves = db.rpcCalls.filter((c) => c.name === "trial_call_reserve_atomic");
    expect(reserves.length).toBe(sent.length);
    expect(reserves.length).toBeGreaterThanOrEqual(1);
    for (const r of reserves) expect(r.args).toMatchObject({ p_user_id: "user_trial", p_mission_id: null, p_kind: "provider", p_bound_usd: 0.01 });
  });

  it("must-pass: a trial owner at the cap: the TREG call is refused BEFORE the send (nothing sent, zero charge, the Arabic text in the result)", async () => {
    resetDb("user_trial", true, true);
    await runChunk();
    expect(sent).toEqual([]);
    expect(tregResults.length).toBeGreaterThanOrEqual(1);
    for (const r of tregResults) expect(r).toMatchObject({ ok: false, error: TRIAL_REFUSED_ERROR, costMicro: 0, errorDetails: TRIAL_DAY_DONE_AR });
    // GATES deviation D-B5-3: the chunk then takes the route's EXISTING provider-failure path (record_chunk_failure, retry or release at zero charge);
    // that path is unchanged by PR-B5
    expect(db.rpcCalls.some((c) => c.name === "record_chunk_failure")).toBe(true);
    expect(db.rpcCalls.filter((c) => /^commit_provider_spend/.test(c.name) && Number(c.args.p_actual_cost_usd) > 0)).toEqual([]);
  });
});
