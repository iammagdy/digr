import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RATE_LIMITS,
  checkGlobalDailySpendCap,
  llmDailyCapState,
  resetSpendReadCacheForTesting,
} from "../src/functions/shared/rateLimits";
import {
  DEFAULT_LLM_DAILY_LIMIT_USD,
  PROVIDER_LIMITS_KEY,
  defaultProviderLimits,
  flushProviderLimitsCache,
  resolveProviderLimits,
} from "../src/lib/server/providerLimits";

/**
 * DT-20261222-S4-caps, PR-1 A1 + A2 + P1-1 (Head of Code Review G1 r1).
 * A1: the code default of the model daily cap is 20 USD in BOTH places (the resolver constant and the rate-limit config).
 * A2/P1-1: the chat's cap reader FAILS CLOSED. A settings read that fails never turns into a default cap, and the cache entry a
 * NON-strict caller made after an error (planManager, providerSpend, liveDailyCap, admin) is never served to a strict caller.
 * Fakes only: no network, no key, no SQL.
 */
const TODAY = () => new Date().toISOString();

function makeClient(opts: { settings?: Record<string, unknown>; usageUsd?: number } = {}) {
  const settings = new Map<string, unknown>(Object.entries(opts.settings ?? {}));
  const state = { settingsError: false, settingsThrow: false, settingsErrorKeys: new Set<string>(), settingsReads: 0, usageReads: 0 };
  const client = {
    from(table: string) {
      if (table === "settings_private") {
        let key: string | null = null;
        const chain: any = {
          select: () => chain,
          eq: (_c: string, v: string) => { key = v; return chain; },
          maybeSingle: async () => {
            state.settingsReads += 1;
            if (state.settingsThrow) throw new Error("settings_private connection dropped");
            if (state.settingsError || (key !== null && state.settingsErrorKeys.has(key))) return { data: null, error: { message: "read error" } };
            return key !== null && settings.has(key) ? { data: { value: settings.get(key) }, error: null } : { data: null, error: null };
          },
        };
        return chain;
      }
      if (table === "llm_usage") {
        const chain: any = {
          select: () => chain,
          gte: () => chain,
          then: (resolve: any, reject: any) => {
            state.usageReads += 1;
            return Promise.resolve({ data: [{ cost_usd: opts.usageUsd ?? 0, created_at: TODAY() }], error: null }).then(resolve, reject);
          },
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { client, state };
}

const ENV_KEYS = ["LLM_DAILY_SPEND_CAP_USD", "PROVIDER_DAILY_SPEND_CAP_USD"] as const;
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  flushProviderLimitsCache();
  resetSpendReadCacheForTesting();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  flushProviderLimitsCache();
  resetSpendReadCacheForTesting();
  vi.restoreAllMocks();
});

describe("S4 A1: the code default is 20 USD in both places", () => {
  it("resolver constant, built-in limits and rate-limit config all say 20", () => {
    expect(DEFAULT_LLM_DAILY_LIMIT_USD).toBe(20);
    expect(defaultProviderLimits().llmDailyUsd).toBe(20);
    expect(DEFAULT_RATE_LIMITS.globalDailySpendCapUsd).toBe(20);
  });

  it("an env override still wins over the default (and an empty env is NOT an override in the resolver)", () => {
    process.env.LLM_DAILY_SPEND_CAP_USD = "7";
    expect(defaultProviderLimits().llmDailyUsd).toBe(7);
    process.env.LLM_DAILY_SPEND_CAP_USD = "";
    expect(defaultProviderLimits().llmDailyUsd).toBe(20);
  });

  it("pin of the env quirk (not changed): an EMPTY env var is 0 in the rate-limit reader, so the chat refuses (fail closed)", async () => {
    process.env.LLM_DAILY_SPEND_CAP_USD = "";
    const db = makeClient({ usageUsd: 0 });
    const state = await llmDailyCapState(db.client);
    expect(state.capUsd).toBe(0);
    expect(state.allowed).toBe(false);
  });

  it("no rows, no env: the cap is 20 for the chat and a normal customer day under it is allowed (counter-case M1)", async () => {
    const under = makeClient({ usageUsd: 19.99 });
    expect(await llmDailyCapState(under.client)).toMatchObject({ allowed: true, capUsd: 20 });
    flushProviderLimitsCache();
    resetSpendReadCacheForTesting();
    const at = makeClient({ usageUsd: 20 });
    expect(await llmDailyCapState(at.client)).toMatchObject({ allowed: false, capUsd: 20 });
  });

  it("live settings (20) over legacy pricing (50) keep the cap at 20: unchanged for customers (counter-case M1)", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 }, pricing: { llmDailySpendCapUsd: 50 } }, usageUsd: 10 });
    expect(await llmDailyCapState(db.client)).toMatchObject({ allowed: true, capUsd: 20 });
  });
});

describe("S4 A2: the chat reader fails closed", () => {
  it("cold cache + settings read error => throws (the route answers 503), never a default cap", async () => {
    const db = makeClient({ usageUsd: 0 });
    db.state.settingsError = true;
    await expect(llmDailyCapState(db.client)).rejects.toThrow("provider_limits_read_failed");
    await expect(checkGlobalDailySpendCap(db.client)).rejects.toThrow("provider_limits_read_failed");
    expect(db.state.usageReads).toBe(0);
  });

  it("a thrown client behaves the same", async () => {
    const db = makeClient();
    db.state.settingsThrow = true;
    await expect(llmDailyCapState(db.client)).rejects.toThrow("settings_private connection dropped");
  });

  it("only the legacy pricing row failing is also an error", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 20 } } });
    db.state.settingsErrorKeys.add("pricing");
    await expect(llmDailyCapState(db.client)).rejects.toThrow("provider_limits_read_failed");
  });

  it("the error is NOT cached: the next call after recovery succeeds", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } }, usageUsd: 1 });
    db.state.settingsError = true;
    await expect(llmDailyCapState(db.client)).rejects.toThrow();
    db.state.settingsError = false;
    expect(await llmDailyCapState(db.client)).toMatchObject({ allowed: true, capUsd: 5 });
  });

  it("a warm CLEAN cache (read less than 30 s ago) is still served when a later read would fail (the existing 30 s design, pinned)", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } }, usageUsd: 1 });
    expect(await llmDailyCapState(db.client)).toMatchObject({ capUsd: 5 });
    db.state.settingsError = true;
    expect(await llmDailyCapState(db.client)).toMatchObject({ allowed: true, capUsd: 5 });
    expect(db.state.settingsReads).toBe(2);
  });

  it("a MISSING row (no error) is the default 20 and is allowed under it (counter-case)", async () => {
    const db = makeClient({ usageUsd: 3 });
    expect(await llmDailyCapState(db.client)).toMatchObject({ allowed: true, capUsd: 20 });
  });

  it("a client without a store keeps the env/default branch (old stubs unchanged)", async () => {
    process.env.LLM_DAILY_SPEND_CAP_USD = "9";
    expect((await llmDailyCapState({} as any)).capUsd).toBe(9);
  });
});

describe("S4 P1-1: strict callers trust only cache entries from CLEAN reads", () => {
  it("a NON-strict read errors first (default cached), then the fail-closed call must THROW", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } }, usageUsd: 0 });
    db.state.settingsError = true;
    // the non-strict callers (planManager, providerSpend, liveDailyCap, admin) get the built-in constants and cache them 30 s
    const sizing = await resolveProviderLimits(db.client);
    expect(sizing.source).toBe("default");
    expect(sizing.limits.llmDailyUsd).toBe(20);
    // the settings are STILL unreadable: the chat reader must not be answered from that error-derived entry
    await expect(llmDailyCapState(db.client)).rejects.toThrow("provider_limits_read_failed");
    await expect(resolveProviderLimits(db.client, { failClosed: true })).rejects.toThrow("provider_limits_read_failed");
  });

  it("the same when only ONE of the two reads failed in the non-strict read", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } } });
    db.state.settingsErrorKeys.add("pricing");
    await resolveProviderLimits(db.client);
    await expect(resolveProviderLimits(db.client, { failClosed: true })).rejects.toThrow("provider_limits_read_failed");
  });

  it("the same when the non-strict read THREW", async () => {
    const db = makeClient();
    db.state.settingsThrow = true;
    const sizing = await resolveProviderLimits(db.client);
    expect(sizing.source).toBe("default");
    await expect(resolveProviderLimits(db.client, { failClosed: true })).rejects.toThrow("settings_private connection dropped");
  });

  it("once the settings are readable again the fail-closed call reads fresh, and its clean entry then serves everyone", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } } });
    db.state.settingsError = true;
    await resolveProviderLimits(db.client);
    db.state.settingsError = false;
    const strictAnswer = await resolveProviderLimits(db.client, { failClosed: true });
    expect(strictAnswer).toMatchObject({ source: "settings", limits: { llmDailyUsd: 5 } });
    const reads = db.state.settingsReads;
    // the non-strict caller now sees the clean entry (no new read) ...
    expect((await resolveProviderLimits(db.client)).limits.llmDailyUsd).toBe(5);
    expect(db.state.settingsReads).toBe(reads);
    // ... and so does the next fail-closed caller
    expect((await resolveProviderLimits(db.client, { failClosed: true })).limits.llmDailyUsd).toBe(5);
    expect(db.state.settingsReads).toBe(reads);
  });

  it("a CLEAN entry made by a non-strict caller IS served to a fail-closed caller (no extra read, counter-case)", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } } });
    await resolveProviderLimits(db.client);
    const reads = db.state.settingsReads;
    expect((await resolveProviderLimits(db.client, { failClosed: true })).limits.llmDailyUsd).toBe(5);
    expect(db.state.settingsReads).toBe(reads);
  });

  it("non-strict callers keep their old behaviour: an error still gives the constants, cached for 30 s (display and sizing)", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } } });
    db.state.settingsError = true;
    const first = await resolveProviderLimits(db.client, { now: 1_000 });
    expect(first).toMatchObject({ source: "default", limits: { llmDailyUsd: 20 } });
    db.state.settingsError = false;
    expect((await resolveProviderLimits(db.client, { now: 2_000 })).source).toBe("default");
    expect((await resolveProviderLimits(db.client, { now: 40_000 })).limits.llmDailyUsd).toBe(5);
  });

  it("an expired clean entry is not served either (30 s)", async () => {
    const db = makeClient({ settings: { [PROVIDER_LIMITS_KEY]: { llmDailyUsd: 5 } } });
    await resolveProviderLimits(db.client, { now: 1_000 });
    db.state.settingsError = true;
    await expect(resolveProviderLimits(db.client, { failClosed: true, now: 1_000 + 31_000 })).rejects.toThrow("provider_limits_read_failed");
  });
});
