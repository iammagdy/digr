import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_LIMITS_PER_MINUTE } from "../src/lib/server/publicRateLimit";

type Row = { key: string; value: unknown; sentinel?: string };

const h = vi.hoisted(() => ({
  user: null as null | Record<string, unknown>,
  createError: null as Error | null,
  queryHandler: null as null | ((signal?: AbortSignal) => Promise<{ data: Row[] | null; error: unknown }>),
  calls: [] as Array<{ table: string; select: string; inCol: string; inKeys: string[]; aborted?: boolean }>,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user }, error: null }),
    },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => {
    if (h.createError) throw h.createError;
    return {
      from: (table: string) => {
        if (table !== "settings_private") throw new Error(`unexpected table: ${table}`);
        return {
          select: (cols: string) => {
            if (cols !== "key,value") throw new Error(`unexpected select: ${cols}`);
            return {
              in: (col: string, keys: string[]) => {
                if (col !== "key") throw new Error(`unexpected filter col: ${col}`);
                const call: { table: string; select: string; inCol: string; inKeys: string[]; aborted?: boolean } = {
                  table,
                  select: cols,
                  inCol: col,
                  inKeys: [...keys],
                };
                h.calls.push(call);
                let sig: AbortSignal | undefined;
                const exec = () => (h.queryHandler ? h.queryHandler(sig) : Promise.resolve({ data: [], error: null }));
                const builder: Record<string, unknown> = {
                  abortSignal(signal: AbortSignal) {
                    sig = signal;
                    signal.addEventListener("abort", () => {
                      call.aborted = true;
                    });
                    return builder;
                  },
                  then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
                    return exec().then(onFulfilled, onRejected);
                  },
                };
                return builder;
              },
            };
          },
        };
      },
    };
  },
}));

import { middleware } from "../src/middleware";

const EXPECTED_KEYS = [
  "signup_bonus_enabled",
  "signup_bonus_from",
  "signup_bonus_points",
  "trial_limits",
];
const NOW_ISO = "2026-12-21T12:00:00.000Z";
const DEFAULT_FROM = "2026-12-21T11:59:59.999Z";
const SENTINEL = "SENTINEL_LEAK_XYZ";

function defaultRows(overrides: Record<string, unknown> = {}): Row[] {
  const base: Record<string, unknown> = {
    signup_bonus_enabled: true,
    signup_bonus_points: 300,
    trial_limits: { mode: "enforce" },
    signup_bonus_from: DEFAULT_FROM,
    ...overrides,
  };
  return Object.entries(base)
    .map(([key, value]) => ({ key, value, sentinel: SENTINEL }))
    .reverse();
}

let ipSeq = 10;
const nextIp = () => `198.51.100.${(ipSeq += 1)}`;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "mock-anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "mock-service-key");
  h.user = null;
  h.createError = null;
  h.queryHandler = null;
  h.calls = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("P01: middleware email redirect & public gift disclosure", () => {
  it("email conversation stays with login and guest gift passes middleware", async () => {
    const chatRes = await middleware(new NextRequest("https://diger.test/dashboard/chat?c=abc"));
    expect(chatRes.status).toBe(307);
    expect(chatRes.headers.get("location")).toBe("https://diger.test/login?c=abc");

    const giftRes = await middleware(new NextRequest("https://diger.test/api/register/gift"));
    expect(giftRes.status).toBe(200);
    expect(giftRes.headers.get("location")).toBeNull();
  });

  type Case = {
    label: string;
    expected: number | null;
    expectQuery: boolean;
    setup: () => void;
  };

  const cases: Case[] = [
    {
      label: "true + 300",
      expected: 300,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows(), error: null });
      },
    },
    {
      label: "true + 1234",
      expected: 1234,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_points: 1234 }), error: null });
      },
    },
    {
      label: "false",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_enabled: false }), error: null });
      },
    },
    {
      label: "absent enabled",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows().filter((r) => r.key !== "signup_bonus_enabled"),
          error: null,
        });
      },
    },
    {
      label: "absent amount",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows().filter((r) => r.key !== "signup_bonus_points"),
          error: null,
        });
      },
    },
    {
      label: "null data",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: null, error: null });
      },
    },
    {
      label: "duplicate key",
      expected: null,
      expectQuery: true,
      setup: () => {
        const rows = defaultRows();
        h.queryHandler = async () => ({ data: [...rows, { key: "signup_bonus_points", value: 300 }], error: null });
      },
    },
    {
      label: 'string "true"',
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_enabled: "true" }), error: null });
      },
    },
    {
      label: "wrapped flag",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_enabled: { value: true } }), error: null });
      },
    },
    {
      label: 'string "300"',
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_points: "300" }), error: null });
      },
    },
    {
      label: "zero",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_points: 0 }), error: null });
      },
    },
    {
      label: "negative",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_points: -50 }), error: null });
      },
    },
    {
      label: "fractional",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_points: 300.5 }), error: null });
      },
    },
    {
      label: "unsafe integer",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows({ signup_bonus_points: Number.MAX_SAFE_INTEGER + 1 }),
          error: null,
        });
      },
    },
    {
      label: "shadow mode",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ trial_limits: { mode: "shadow" } }), error: null });
      },
    },
    {
      label: "missing mode",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ trial_limits: {} }), error: null });
      },
    },
    {
      label: "non-object limits string",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ trial_limits: "enforce" }), error: null });
      },
    },
    {
      label: "non-object limits null",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ trial_limits: null }), error: null });
      },
    },
    {
      label: "non-object limits array",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ trial_limits: ["enforce"] }), error: null });
      },
    },
    {
      label: "missing start key",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows().filter((r) => r.key !== "signup_bonus_from"),
          error: null,
        });
      },
    },
    {
      label: "absent start value",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_from: undefined }), error: null });
      },
    },
    {
      label: "null start value",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_from: null }), error: null });
      },
    },
    {
      label: "numeric start value",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_from: 1797854399999 }), error: null });
      },
    },
    {
      label: "invalid start value",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows({ signup_bonus_from: "not-a-date" }), error: null });
      },
    },
    {
      label: "future start",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows({ signup_bonus_from: "2026-12-21T12:00:00.001Z" }),
          error: null,
        });
      },
    },
    {
      label: "equality start",
      expected: 300,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows({ signup_bonus_from: NOW_ISO }),
          error: null,
        });
      },
    },
    {
      label: "three rows omitting trial_limits",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({
          data: defaultRows().filter((r) => r.key !== "trial_limits"),
          error: null,
        });
      },
    },
    {
      label: "five rows with duplicate valid key",
      expected: null,
      expectQuery: true,
      setup: () => {
        const rows = defaultRows();
        h.queryHandler = async () => ({
          data: [...rows, { key: "signup_bonus_enabled", value: true }],
          error: null,
        });
      },
    },
    {
      label: "four rows with duplicate replacing required key",
      expected: null,
      expectQuery: true,
      setup: () => {
        const rows = defaultRows().filter((r) => r.key !== "trial_limits");
        h.queryHandler = async () => ({
          data: [...rows, { key: "signup_bonus_enabled", value: true }],
          error: null,
        });
      },
    },
    {
      label: "valid data with non-null error",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => ({ data: defaultRows(), error: { message: "db error" } });
      },
    },
    {
      label: "rejected read",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = async () => {
          throw new Error("connection failed");
        };
      },
    },
    {
      label: "thrown client creation",
      expected: null,
      expectQuery: false,
      setup: () => {
        h.createError = new Error("missing env");
      },
    },
    {
      label: "abort-aware pending query",
      expected: null,
      expectQuery: true,
      setup: () => {
        h.queryHandler = (signal) =>
          new Promise((_, reject) => {
            if (signal?.aborted) return reject(new Error("aborted"));
            signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
      },
    },
  ];

  it.each(cases)("gift disclosure $label", async ({ expected, expectQuery, setup }) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW_ISO) });
    setup();
    const { GET } = await import("../src/app/api/register/gift/route");
    const t0 = Date.now();
    const res = await GET(
      new NextRequest("https://diger.test/api/register/gift?extra=ignored", {
        headers: { "x-forwarded-for": nextIp() },
      }),
    );
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body).toStrictEqual({ enabled: expected !== null, points: expected });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(SENTINEL);
    expect(serialized).not.toContain("enforce");
    expect(serialized).not.toContain("shadow");
    expect(serialized).not.toContain(DEFAULT_FROM);
    for (const [, v] of res.headers.entries()) {
      expect(v).not.toContain(SENTINEL);
    }

    if (expectQuery) {
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.table).toBe("settings_private");
      expect(h.calls[0]!.select).toBe("key,value");
      expect([...h.calls[0]!.inKeys].sort()).toStrictEqual([...EXPECTED_KEYS].sort());
    } else {
      expect(h.calls).toHaveLength(0);
    }
  });

  it("rate-limited reads disclose nothing", async () => {
    const ip = "203.0.113.77";
    h.queryHandler = async () => ({ data: defaultRows(), error: null });
    const { GET } = await import("../src/app/api/register/gift/route");
    for (let i = 0; i < PUBLIC_LIMITS_PER_MINUTE.status; i++) {
      const okRes = await GET(new NextRequest("https://diger.test/api/register/gift", { headers: { "x-forwarded-for": ip } }));
      expect(okRes.status).toBe(200);
    }
    const callsBefore = h.calls.length;
    const limited = await GET(new NextRequest("https://diger.test/api/register/gift", { headers: { "x-forwarded-for": ip } }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited.headers.get("cache-control")).toContain("no-store");
    expect(await limited.json()).toStrictEqual({ enabled: false, points: null });
    expect(h.calls.length).toBe(callsBefore);
  });
});
