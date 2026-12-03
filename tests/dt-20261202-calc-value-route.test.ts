import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_LIMITS_PER_MINUTE } from "../src/lib/server/publicRateLimit";

const mockState = vi.hoisted(() => ({ shouldThrow: false, markup: 10, minChargePoints: 200 }));

vi.mock("../src/lib/supabase/server", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (_col: string, key: string) => ({
          maybeSingle: async () => {
            if (mockState.shouldThrow) throw new Error("db_down");
            if (table === "agent_settings" && key === "mission_pricing") {
              return { data: { value: { markup: mockState.markup, min_charge_points: mockState.minChargePoints } } };
            }
            if (table === "settings_public" && key === "pricing") {
              return { data: { value: { creditValueEgp: 0.1 } } };
            }
            return { data: null };
          },
        }),
      }),
    }),
  }),
}));

afterEach(() => {
  mockState.shouldThrow = false;
  mockState.markup = 10;
  mockState.minChargePoints = 200;
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("DT-20261202-calc-value routes (C2, N-A, N-B, N-F, MU9, MU17, MU21, MU28)", () => {
  it("value route exports force-dynamic, whitelists payload keys, follows JOB_MAX_POINTS_CAP (N-A), and sets 60s cache without SWR (MU28)", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    const { GET, dynamic } = await import("../src/app/api/calculator/value/route");
    expect(dynamic).toBe("force-dynamic");

    const res = await GET(new NextRequest("http://localhost/api/calculator/value", { headers: { "x-forwarded-for": "10.1.0.1" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
    expect(res.headers.get("cache-control")).not.toContain("stale-while-revalidate");

    const json = await res.json();
    const serialized = JSON.stringify(json);
    expect(serialized).not.toMatch(/markup|costPerRowUsd|unitPoints|NaN|Infinity|treg|scrapecreators|tikhub|serpapi|aiark|tomba/i);
    expect(Object.keys(json).sort()).toEqual(["capPoints", "ceilingRows", "cv", "minChargePoints", "minTopupPoints", "presets", "rows"]);
    expect(json.capPoints).toBe(25_000);

    vi.resetModules();
    vi.stubEnv("JOB_MAX_POINTS_CAP", "600");
    const mod2 = await import("../src/app/api/calculator/value/route");
    const res2 = await mod2.GET(new NextRequest("http://localhost/api/calculator/value", { headers: { "x-forwarded-for": "10.1.0.2" } }));
    expect((await res2.json()).capPoints).toBe(600);
  });

  it("value route returns 503 no-store on throw (MU21) and 429 no-store with Retry-After past limit (N-F, MU17)", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    vi.doMock("../src/lib/calculator/rates", async (orig) => {
      const mod = await orig<typeof import("../src/lib/calculator/rates")>();
      return {
        ...mod,
        loadCalculatorRates: async () => {
          if (mockState.shouldThrow) throw new Error("db_down");
          return mod.loadCalculatorRates({
            from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
          });
        },
      };
    });
    const { GET } = await import("../src/app/api/calculator/value/route");

    mockState.shouldThrow = true;
    const res503 = await GET(new NextRequest("http://localhost/api/calculator/value", { headers: { "x-forwarded-for": "10.2.0.0" } }));
    expect(res503.status).toBe(503);
    expect(res503.headers.get("cache-control")).toBe("no-store");
    mockState.shouldThrow = false;

    let limited: Response | null = null;
    for (let i = 0; i <= PUBLIC_LIMITS_PER_MINUTE.value; i += 1) {
      const r = await GET(new NextRequest("http://localhost/api/calculator/value", { headers: { "x-forwarded-for": "10.2.0.1" } }));
      if (r.status === 429) {
        limited = r;
        break;
      }
    }
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get("cache-control")).toBe("no-store");
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
    vi.doUnmock("../src/lib/calculator/rates");
  });

  it("price route enforces strict ^\\d{1,8}$ params (N-B), returns 400 no-store, and computes A & B without sensitive keys", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    const { GET, dynamic } = await import("../src/app/api/calculator/price/route");
    expect(dynamic).toBe("force-dynamic");

    const badQueries = [
      "",
      "points=",
      "points=1e3",
      "points=0x10",
      "points=-5",
      "points=10000001",
      "row=news&count=0",
      "row=news&count=1e2",
      "row=unknown-kind&count=20",
      "points=100&row=news&count=20",
    ];
    for (const q of badQueries) {
      const res = await GET(new NextRequest(`http://localhost/api/calculator/price?${q}`, { headers: { "x-forwarded-for": "10.3.0.1" } }));
      expect(res.status, q).toBe(400);
      expect(res.headers.get("cache-control"), q).toBe("no-store");
      expect(await res.json()).toEqual({ success: false });
    }

    const resA = await GET(new NextRequest("http://localhost/api/calculator/price?points=1000", { headers: { "x-forwarded-for": "10.3.0.2" } }));
    expect(resA.status).toBe(200);
    expect(resA.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
    const jsonA = await resA.json();
    expect(jsonA.points).toBe(1000);
    expect(jsonA.minRequests).toBeNull(); // D-0404: no minimum -> no "minimum requests" count (D4 guard)
    expect(jsonA.counts.news).toBe(1127);

    const resB = await GET(new NextRequest("http://localhost/api/calculator/price?row=news&count=20", { headers: { "x-forwarded-for": "10.3.0.3" } }));
    expect(resB.status).toBe(200);
    const jsonB = await resB.json();
    expect(jsonB).toMatchObject({ row: "news", count: 20, maxChargePoints: 86, maxChargeEgp: 8.6, reservePoints: 99, overCap: false, aboveCeiling: false, package: { egp: 100, times: 10 } });
    expect(JSON.stringify(jsonB)).not.toMatch(/markup|costPerRowUsd|unitPoints|NaN|Infinity/i);

    let limited: Response | null = null;
    for (let i = 0; i <= PUBLIC_LIMITS_PER_MINUTE.price; i += 1) {
      const r = await GET(new NextRequest("http://localhost/api/calculator/price?points=100", { headers: { "x-forwarded-for": "10.4.0.1" } }));
      if (r.status === 429) {
        limited = r;
        break;
      }
    }
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get("cache-control")).toBe("no-store");
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
