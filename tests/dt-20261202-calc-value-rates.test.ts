import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCalculatorRates, buildCalculatorValuePayload } from "../src/lib/calculator/rates";
import { holdOf, largestFitting } from "../src/lib/calculator/math";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { APPROVED_CAPABILITY_CATALOG } from "../src/functions/shared/capabilityRegistry";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../src/lib/missionPricing";
import { AGENT_MAX_DELIVERED_ROWS } from "../src/lib/agentMission/constants";
import { DEFAULT_PRICING_SETTINGS, unitPricePointsForCapability } from "../src/functions/shared/quotes";

const fakeClient = (opts: { markup?: number; min?: number; cv?: number } = {}) => ({
  from: (table: string) => ({
    select: () => ({
      eq: (_col: string, _key: string) => ({
        maybeSingle: async () => {
          if (table === "agent_settings") {
            return { data: opts.markup !== undefined || opts.min !== undefined ? { value: { markup: opts.markup ?? 10, min_charge_points: opts.min ?? 200 } } : null };
          }
          if (table === "settings_public") {
            return { data: opts.cv !== undefined ? { value: { creditValueEgp: opts.cv } } : null };
          }
          return { data: null };
        },
      }),
    }),
  }),
});

describe("DT-20261202-calc-value rates & provenance (M2, M7, C2, C3, C4, R-A, MU7..MU9, MU16, MU22, MU27, MU29)", () => {
  beforeEach(() => { vi.stubEnv("JOB_MAX_POINTS_CAP", ""); });
  afterEach(() => { vi.unstubAllEnvs(); });
  it("R-A & MU22: companies row uses funded source cost 0.0009 USD/row and places uses 0.00011 (0.00141 final @10)", async () => {
    const raw = JSON.parse(readFileSync(join(process.cwd(), "data/calculator/examples.json"), "utf8")) as Array<any>;
    const companies = raw.find((r) => r.id === "companies");
    expect(companies.stage.costPerRowUsd).toBe(0.0009);
    const places = raw.find((r) => r.id === "places");
    expect(places.stage.costPerRowUsd).toBe(0.00011);

    // Provenance: cost rows reproduce recorded costPerFinalRowUsd at rowsAtCapture
    const expectedFinals: Record<string, number> = {
      news: 0.0007787,
      "x-posts": 0.00017875,
      places: 0.00141,
    };
    // D-0404 (DT-20261203-no-minimum): no minimum, so each capture holds its own price + 15% (was 200 for all three).
    const expectedHolds: Record<string, number> = { news: 99, "x-posts": 114, places: 90 };
    for (const [id, recordedFinal] of Object.entries(expectedFinals)) {
      const row = raw.find((r) => r.id === id);
      const p = priceMissionByCode([{ rows: row.rowsAtCapture, costPerRowUsd: row.stage.costPerRowUsd, deliver: true }], { settings: DEFAULT_MISSION_PRICING_SETTINGS });
      expect(p.costPerFinalRowUsd).toBeCloseTo(recordedFinal, 10);
      expect(p.reservePoints).toBe(expectedHolds[id]);
    }
  });

  it("M2 & R-A: exact hold(n) <= P < hold(n+1) pairs for all 8 rows at 1,000 / 2,500 / 5,000 / 10,000 points", async () => {
    const loaded = await loadCalculatorRates(fakeClient());
    expect(loaded.rows).toHaveLength(8);
    const ctx = loaded.ctx;

    const expected: Record<string, Record<number, number>> = {
      news: { 1000: 1127, 2500: 2970, 5000: 5000, 10000: 5000 },
      companies: { 1000: 161, 2500: 424, 5000: 863, 10000: 1742 },
      "facebook-posts": { 1000: 289, 2500: 724, 5000: 1449, 10000: 2899 },
      "youtube-comments": { 1000: 3636, 2500: 5000, 5000: 5000, 10000: 5000 },
      "tiktok-comments": { 1000: 3636, 2500: 5000, 5000: 5000, 10000: 5000 },
      "x-posts": { 1000: 2976, 2500: 5000, 5000: 5000, 10000: 5000 },
      "youtube-videos": { 1000: 200, 2500: 500, 5000: 1000, 10000: 2000 },
      places: { 1000: 1319, 2500: 3475, 5000: 5000, 10000: 5000 },
    };

    for (const row of loaded.rows) {
      for (const p of [1000, 2500, 5000, 10000]) {
        const n = largestFitting(row, p, ctx);
        expect(n, `${row.id} @ ${p}`).toBe(expected[row.id][p]);
        expect(holdOf(row, n, ctx)).toBeLessThanOrEqual(p);
        if (n < AGENT_MAX_DELIVERED_ROWS) expect(holdOf(row, n + 1, ctx)).toBeGreaterThan(p);
      }
    }
    const companiesRow = loaded.rows.find((r) => r.id === "companies")!;
    expect([
      [161, holdOf(companiesRow, 161, ctx), holdOf(companiesRow, 162, ctx)],
      [424, holdOf(companiesRow, 424, ctx), holdOf(companiesRow, 425, ctx)],
      [863, holdOf(companiesRow, 863, ctx), holdOf(companiesRow, 864, ctx)],
      [1742, holdOf(companiesRow, 1742, ctx), holdOf(companiesRow, 1743, ctx)],
    ]).toEqual([
      [161, 999, 1005],
      [424, 2496, 2502],
      [863, 4995, 5001],
      [1742, 9999, 10005],
    ]);
    const comp500 = priceMissionByCode([{ rows: 500, costPerRowUsd: 0.0009, deliver: true }], { settings: DEFAULT_MISSION_PRICING_SETTINGS, capPoints: ctx.capPoints });
    expect(comp500).toMatchObject({ reservePoints: 2929, maxChargePoints: 2547 });
  });

  it("M2 & MU16 & MU29: listed rows parity with priceMissionByCode on matching capability endpoints", async () => {
    const loaded = await loadCalculatorRates(fakeClient());
    const treg = loadTregCatalog();
    const epByCap: Record<string, string> = {
      "facebook-posts": "facebook.user.posts",
      "youtube-comments": "youtube.video.comments",
      "tiktok-comments": "tiktok.video.comments",
      "youtube-videos": "youtube.search.videos",
    };
    const capMap: Record<string, string> = {
      "facebook-posts": "social-facebook-posts",
      "youtube-comments": "social-youtube-comments",
      "tiktok-comments": "social-tiktok-comments",
      "youtube-videos": "social-youtube-videos",
    };
    for (const [id, capKey] of Object.entries(epByCap)) {
      const row = loaded.rows.find((r) => r.id === id)!;
      const slug = capMap[id];
      const cap = APPROVED_CAPABILITY_CATALOG.find((c) => c.slug === slug && c.enabled)!;
      const unit = unitPricePointsForCapability(cap, { ...DEFAULT_PRICING_SETTINGS, markup: 10 });
      const ep = treg.endpoints.find((e) => e.capability === capKey);
      expect(ep, `endpoint for ${capKey}`).toBeTruthy();
      const pricedListed = priceMissionByCode(
        [{ rows: 1000, costPerRowUsd: 0.001, deliver: true, listedRate: { unitPoints: unit, nounAr: row.noun.singular } }],
        { settings: DEFAULT_MISSION_PRICING_SETTINGS, capPoints: loaded.ctx.capPoints },
      );
      expect(holdOf(row, 1000, loaded.ctx)).toBe(pricedListed.reservePoints);

      const costBased = priceMissionByCode(
        [{ rows: 1000, costPerRowUsd: 0.001, deliver: true }],
        { settings: DEFAULT_MISSION_PRICING_SETTINGS, capPoints: loaded.ctx.capPoints },
      );
      expect(costBased.reservePoints).not.toBe(holdOf(row, 1000, loaded.ctx));
    }
  });

  it("C3 & MU7 & MU8: changing settings (markup 20, cv 0.2) changes payload without code edit; a stored minimum (300) reads as 0 (D-0404)", async () => {
    const loaded = await loadCalculatorRates(fakeClient({ markup: 20, min: 300, cv: 0.2 }));
    expect(loaded.ctx.cv).toBe(0.2);
    expect(loaded.ctx.settings).toEqual({ markup: 20, minChargePoints: 0 });
    const payload = buildCalculatorValuePayload(loaded);
    expect(payload.minChargePoints).toBe(0);
    expect(payload.presets[0].egp).toBe(200);
    // D4 guard of the calculator: no minimum -> no "minimum requests" count (null, never NaN or Infinity).
    expect(payload.presets[0].minRequests).toBeNull();
  });

  it("C2 & MU9 & MU27: whitelist payload has NO markup, costPerRowUsd, unitPoints, or provider names, and no NaN/Infinity", async () => {
    const loaded = await loadCalculatorRates(fakeClient());
    const payload = buildCalculatorValuePayload(loaded);
    const json = JSON.stringify(payload);
    expect(json).not.toMatch(/markup|costPerRowUsd|unitPoints|aiark|tomba|apify|scrapecreators|brightdata|crawl4ai/i);
    // The only null allowed is the D4 "minimum requests" of a preset when there is no minimum (D-0404).
    expect(payload.presets.every((p) => p.minRequests === null)).toBe(true);
    expect(json.replace(/"minRequests":null/g, "")).not.toMatch(/NaN|Infinity|null(?=,)/);
    expect(Object.keys(payload).sort()).toEqual(["capPoints", "ceilingRows", "cv", "minChargePoints", "minTopupPoints", "presets", "rows"]);
    for (const r of payload.rows) {
      expect(Object.keys(r).sort()).toEqual(["id", "labelAr", "noun", "scopeAr"]);
    }
  });

  it("C4: missing/disabled capability omits listed row rather than guessing", async () => {
    const loaded = await loadCalculatorRates(fakeClient(), {
      examples: [
        { id: "bad", nounAr: "منشور", platformKey: "facebook", scopeKey: "facebook_posts", stage: { listedSlug: "nonexistent-slug" }, rowsAtCapture: 20 },
      ],
    });
    expect(loaded.rows).toEqual([]);
  });
});
