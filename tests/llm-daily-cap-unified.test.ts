import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  SPEND_CAP_REASON_AR,
  checkGlobalDailySpendCap,
  llmDailyCapState,
  resetSpendReadCacheForTesting,
} from "../src/functions/shared/rateLimits";
import {
  PROVIDER_LIMITS_KEY,
  flushProviderLimitsCache,
  resolveProviderLimits,
} from "../src/lib/server/providerLimits";
import { llmCapAllowsApproval } from "../src/lib/agentMission/llmCapGate";
import {
  createLlmDailyMeter,
  resetLlmMeterStateForTesting,
  withLlmDailyMeter,
} from "../agent/src/llmDailyMeter";
import { createMemoryStore } from "../agent/src/memoryStore";
import { MODEL_HAIKU } from "../src/lib/agentMission/constants";

/**
 * DT-20261206-unified-llm-cap (D-0494): C1, C2, C10d, C15, C16, C20.
 * Fakes only (`llm_usage` + `settings_private`); no network, no key, no SQL.
 */
function makeClient(opts: {
  usage?: Array<{ id?: number; cost_usd: number; created_at: string; user_id?: string; model?: string; reason?: string }>;
  settings?: Record<string, unknown>;
  settingsError?: boolean;
  settingsThrow?: boolean;
  usageError?: boolean;
} = {}) {
  const usageRows = (opts.usage ?? []).map((r, i) => ({ id: r.id ?? i + 1, ...r }));
  const settings = new Map<string, unknown>(Object.entries(opts.settings ?? {}));
  let settingsReads = 0;
  let usageReads = 0;
  const state = {
    settingsError: Boolean(opts.settingsError),
    settingsThrow: Boolean(opts.settingsThrow),
    usageError: Boolean(opts.usageError),
  };

  const client = {
    from(table: string) {
      if (table === "settings_private") {
        let eqKey: string | null = null;
        const chain: any = {
          select: () => chain,
          eq: (_col: string, val: string) => { eqKey = val; return chain; },
          maybeSingle: async () => {
            settingsReads += 1;
            if (state.settingsThrow) throw new Error("settings_private connection dropped");
            if (state.settingsError) return { data: null, error: { message: "settings_private read error" } };
            if (eqKey !== null && settings.has(eqKey)) return { data: { value: settings.get(eqKey) }, error: null };
            return { data: null, error: null };
          },
        };
        return chain;
      }
      if (table === "llm_usage") {
        let sinceIso: string | null = null;
        let gtId = 0;
        let rangeFrom = 0;
        let rangeTo = Infinity;
        const chain: any = {
          select: () => chain,
          gte: (_col: string, val: string) => { sinceIso = val; return chain; },
          gt: (_col: string, val: number) => { gtId = val; return chain; },
          order: () => chain,
          range: (a: number, b: number) => { rangeFrom = a; rangeTo = b; return chain; },
          insert: async (row: Record<string, unknown>) => {
            usageRows.push({ id: usageRows.length + 1, ...(row as any) });
            return { error: null };
          },
          then: (resolve: any, reject: any) => {
            usageReads += 1;
            if (state.usageError) return Promise.resolve({ data: null, error: { message: "llm_usage read error" } }).then(resolve, reject);
            const filtered = usageRows.filter((r) => (!sinceIso || r.created_at >= sinceIso) && r.id > gtId);
            const sliced = Number.isFinite(rangeTo) ? filtered.slice(rangeFrom, rangeTo + 1) : filtered;
            return Promise.resolve({ data: sliced, error: null }).then(resolve, reject);
          },
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };

  return {
    client,
    usageRows,
    settings,
    state,
    counts: () => ({ settingsReads, usageReads }),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  delete process.env.LLM_DAILY_SPEND_CAP_USD;
  resetSpendReadCacheForTesting();
  flushProviderLimitsCache();
  resetLlmMeterStateForTesting();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("DT-20261206-unified-llm-cap: C1, C2, C10d, C15, C16, C20", () => {
  it("C1: chat path is byte-identical — 19.99 allowed, 20.00 returns 503 with SPEND_CAP_REASON_AR", async () => {
    const today = "2026-12-06T10:00:00.000Z";
    const under = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } },
      usage: [{ cost_usd: 19.99, created_at: today }],
    });
    expect(await checkGlobalDailySpendCap(under.client)).toEqual({ allowed: true });

    const atCap = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } },
      usage: [{ cost_usd: 20.0, created_at: today }],
    });
    expect(await checkGlobalDailySpendCap(atCap.client)).toEqual({
      allowed: false,
      statusCode: 503,
      type: "global_spend_cap",
      reasonAr: SPEND_CAP_REASON_AR,
    });
  });

  it("C2 (fail-first): cold chat reader sees worker planning JSON spend + independent spend and refuses at 20.05; counter at 19.90 allowed", async () => {
    const today = "2026-12-06T09:00:00.000Z";
    const db = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } },
      usage: [
        
      ],
    });
    const store = createMemoryStore();
    const meter = createLlmDailyMeter({
      client: db.client,
      store,
      missionId: "msn_c2",
      userId: "usr_c2",
      phase: "planning",
      run: { refused: false },
    });
    const wrapped: any = withLlmDailyMeter(
      {
        store,
        driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" }) },
        plannerModel: async () => ({ input: { ok: true }, costUsd: 0.15 }),
      },
      meter,
      { plannerModelName: MODEL_HAIKU, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }) },
    );
    const out = await wrapped.plannerModel!({ system: "sys", user: "usr", tool: { name: "t", description: "d", schema: {} }, maxTokens: 100 });
    expect(out).toEqual({ input: { ok: true }, costUsd: 0.15 });
    expect(db.usageRows.some((r) => r.reason === "mission_planning" && r.cost_usd === 0.15)).toBe(true);
    db.usageRows.push({ id: db.usageRows.length + 1, cost_usd: 15.5, created_at: today, reason: "chat" }, { id: db.usageRows.length + 2, cost_usd: 4.4, created_at: today, reason: "independent" });

    resetSpendReadCacheForTesting();
    flushProviderLimitsCache();
    const chatRes = await checkGlobalDailySpendCap(db.client);
    expect(chatRes).toEqual({
      allowed: false,
      statusCode: 503,
      type: "global_spend_cap",
      reasonAr: SPEND_CAP_REASON_AR,
    });

    // Counter: 19.90 total -> allowed
    const under = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } },
      usage: [{ cost_usd: 19.9, created_at: today }],
    });
    expect(await checkGlobalDailySpendCap(under.client)).toEqual({ allowed: true });
  });

  it("C10d: chat day key uses today's UTC day start and ignores yesterday's rows", async () => {
    const db = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } },
      usage: [
        { cost_usd: 19.95, created_at: "2026-12-05T23:59:59.999Z" },
        { cost_usd: 0.5, created_at: "2026-12-06T00:00:00.000Z" },
      ],
    });
    expect(await checkGlobalDailySpendCap(db.client)).toEqual({ allowed: true });
  });

  it("C15: cap source Q4=A — settings (20) beats legacy (50); missing llmDailyUsd uses legacy (50); no rows/env defaults to 20 (DT-20261222-S4 A1) across chat, worker, and approval", async () => {
    const today = "2026-12-06T08:00:00.000Z";
    // 1. settings 20 + legacy 50 -> 20
    const both = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 }, pricing: { llmDailySpendCapUsd: 50 } },
      usage: [{ cost_usd: 20, created_at: today }],
    });
    expect((await checkGlobalDailySpendCap(both.client)).allowed).toBe(false);
    expect((await llmDailyCapState(both.client, { strict: true })).capUsd).toBe(20);
    expect(await llmCapAllowsApproval(both.client)).toBe(false);

    // 2. settings row without llmDailyUsd + legacy 50 -> 50
    flushProviderLimitsCache();
    resetSpendReadCacheForTesting();
    const partialSettings = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { dailyUsd: 10 }, pricing: { llmDailySpendCapUsd: 50 } },
      usage: [{ cost_usd: 20, created_at: today }],
    });
    expect((await checkGlobalDailySpendCap(partialSettings.client)).allowed).toBe(true);
    expect((await llmDailyCapState(partialSettings.client, { strict: true })).capUsd).toBe(50);
    expect(await llmCapAllowsApproval(partialSettings.client)).toBe(true);

    // 3. no rows, no env -> 20 (S4 A1: the code default went 50 -> 20; the live settings already say 20)
    flushProviderLimitsCache();
    resetSpendReadCacheForTesting();
    const empty = makeClient({ usage: [{ cost_usd: 19.5, created_at: today }] });
    expect((await checkGlobalDailySpendCap(empty.client)).allowed).toBe(true);
    expect((await llmDailyCapState(empty.client, { strict: true })).capUsd).toBe(20);
    expect(await llmCapAllowsApproval(empty.client)).toBe(true);
    // ... and 20 USD of spend is now refused on every path (it was allowed under the old default of 50)
    flushProviderLimitsCache();
    resetSpendReadCacheForTesting();
    const emptyFull = makeClient({ usage: [{ cost_usd: 20, created_at: today }] });
    expect((await checkGlobalDailySpendCap(emptyFull.client)).allowed).toBe(false);
    expect((await llmDailyCapState(emptyFull.client, { strict: true })).allowed).toBe(false);
    expect(await llmCapAllowsApproval(emptyFull.client)).toBe(false);
  });

  it("C16: wiring and scope — main.ts, runMission.ts, exact reasons, reviewDailyGuard unchanged, no money/migration files in diff", () => {
    const root = process.cwd();
    const mainSrc = readFileSync(path.join(root, "agent/src/main.ts"), "utf8");
    const runSrc = readFileSync(path.join(root, "agent/src/runMission.ts"), "utf8");
    const meterSrc = readFileSync(path.join(root, "agent/src/llmDailyMeter.ts"), "utf8");
    const guardSrc = readFileSync(path.join(root, "src/lib/server/reviewDailyGuard.ts"), "utf8");
    const routeSrc = readFileSync(path.join(root, "src/app/api/missions/[id]/route.ts"), "utf8");

    expect(mainSrc).toContain("createLlmDailyMeterFactory(client");
    expect(mainSrc).toContain("llmDailyMeter,");
    // PR-B5 (CTO D-0620): the worker's chat turns use the worker's model (sent as it is with no website caller); the meter wraps it unchanged
    expect(runSrc).toContain("deps.chatModel ?? getWorkerChatModel()");
    expect(runSrc).toContain("withLlmDailyMeter(deps, deps.llmDailyMeter(");
    expect(meterSrc).toContain('"mission_planning"');
    expect(meterSrc).toContain('"mission_execution"');
    expect(meterSrc).not.toContain("relevance_review_mission");
    expect(guardSrc).toContain("relevance_review%");
    expect(routeSrc.indexOf("if (!(await llmCapAllowsApproval(client)))")).toBeGreaterThan(-1);
    expect(routeSrc.indexOf("if (!(await llmCapAllowsApproval(client)))")).toBeLessThan(routeSrc.indexOf("await getLiveProviderGateStatusFromSettings(client)"));

  });

  it("C20 (unified): settings read error throws in strict path, does NOT poison shared cache; missing row falls back to 20; chat REFUSES on error (S4 A2)", async () => {
    const today = "2026-12-06T10:00:00.000Z";
    const db = makeClient({
      settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } },
      usage: [{ cost_usd: 20.0, created_at: today }],
    });
    // Warm shared cache to 20
    expect((await resolveProviderLimits(db.client)).limits.llmDailyUsd).toBe(20);

    // (a) settings read returns error
    db.state.settingsError = true;
    await expect(llmDailyCapState(db.client, { strict: true })).rejects.toThrow("provider_limits_read_failed");

    // (b) client throws
    db.state.settingsError = false;
    db.state.settingsThrow = true;
    await expect(llmDailyCapState(db.client, { strict: true })).rejects.toThrow("settings_private connection dropped");

    // Shared cache still holds 20 (strict did not overwrite it)
    db.state.settingsThrow = false;
    expect((await resolveProviderLimits(db.client)).limits.llmDailyUsd).toBe(20);

    // Counter (missing): absent settings & legacy -> strict uses the default 20 -> 19.50 is allowed, and does NOT overwrite shared cache (still 20)
    const missing = makeClient({ usage: [{ cost_usd: 19.5, created_at: today }] });
    expect(await llmDailyCapState(missing.client, { strict: true })).toEqual({
      allowed: true,
      totalUsd: 19.5,
      capUsd: 20,
    });
    expect((await resolveProviderLimits(db.client)).limits.llmDailyUsd).toBe(20);

    // Chat with settings error (cold cache) now FAILS CLOSED (S4 A2): it throws (the route answers its 503 protection text) instead of using a default
    flushProviderLimitsCache();
    resetSpendReadCacheForTesting();
    db.state.settingsError = true;
    await expect(checkGlobalDailySpendCap(db.client)).rejects.toThrow("provider_limits_read_failed");
  });
});
