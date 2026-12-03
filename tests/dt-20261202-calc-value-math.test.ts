import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  egpOf,
  holdOf,
  largestFitting,
  maxAllowed,
  minRequests,
  packageFor,
  pointsOf,
  priceFor,
  stageOf,
  type CalculatorContext,
  type CalculatorExampleRow,
} from "../src/lib/calculator/math";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../src/lib/missionPricing";
import { ITEM_NOUNS } from "../src/lib/agentMission/itemNoun";
import { TOPUP_MIN_POINTS, TOPUP_PRESET_POINTS } from "../src/lib/topupConfig";

const noun = (singular: string) => ITEM_NOUNS.find((n) => n.singular === singular)!;

const CTX: CalculatorContext = {
  settings: DEFAULT_MISSION_PRICING_SETTINGS,
  capPoints: 25_000,
  ceilingRows: 5_000,
  cv: 0.1,
  minTopupPoints: TOPUP_MIN_POINTS,
  presets: TOPUP_PRESET_POINTS,
};

const newsRow: CalculatorExampleRow = {
  id: "news",
  labelAr: "أخبار",
  scopeAr: "من نتايج البحث عن موضوع",
  noun: noun("خبر"),
  stage: { costPerRowUsd: 0.0001287 },
  rowsAtCapture: 20,
};

const fbRow: CalculatorExampleRow = {
  id: "facebook-posts",
  labelAr: "بوستات فيسبوك",
  scopeAr: "من صفحة فيسبوك معروفة",
  noun: noun("منشور"),
  stage: { costPerRowUsd: 3.4485 / 5500, listedUnitPoints: 3.4485 },
  rowsAtCapture: 20,
};

const ytVideosRow: CalculatorExampleRow = {
  id: "youtube-videos",
  labelAr: "فيديوهات يوتيوب",
  scopeAr: "من قناة يوتيوب",
  noun: noun("فيديو"),
  stage: { costPerRowUsd: 5 / 5500, listedUnitPoints: 5 },
  rowsAtCapture: 20,
};

describe("DT-20261202-calc-value math (M1, M3, M4, D4, MU3..MU6, MU10, MU11, MU13, MU18)", () => {
  beforeEach(() => { vi.stubEnv("JOB_MAX_POINTS_CAP", ""); });
  afterEach(() => { vi.unstubAllEnvs(); });
  it("M1 & MU8: pointsOf / egpOf follow dynamic credit value", () => {
    expect(pointsOf(100, 0.1)).toBe(1_000);
    expect(pointsOf(100, 0.2)).toBe(500);
    expect(egpOf(1_000, 0.1)).toBe(100);
    expect(egpOf(214, 0.1)).toBe(21.4);
  });

  it("M2 & MU6: binary search satisfies hold(N) <= P < hold(N+1) and handles 0 points", () => {
    // D-0404 (DT-20261203-no-minimum): no minimum any more; 20 news hold their own 15% buffer (99), not the old 200.
    expect(holdOf(newsRow, 20, CTX)).toBe(99);
    expect(largestFitting(newsRow, 0, CTX)).toBe(0);
    expect(largestFitting(fbRow, 0, CTX)).toBe(0);
    for (const p of [1_000, 2_500, 5_000, 10_000]) {
      const nFb = largestFitting(fbRow, p, CTX);
      expect(holdOf(fbRow, nFb, CTX)).toBeLessThanOrEqual(p);
      if (nFb < CTX.ceilingRows) expect(holdOf(fbRow, nFb + 1, CTX)).toBeGreaterThan(p);
    }
    expect(largestFitting(fbRow, 1_000, CTX)).toBe(289);
    expect(largestFitting(ytVideosRow, 1_000, CTX)).toBe(200);
  });

  it("M3 & MU3: 20 news -> reserve 99, max 86 (no minimum, D-0404); 200 news -> reserve 246, max 214", () => {
    const p20 = priceFor(newsRow, 20, CTX);
    expect(p20).toMatchObject({ reservePoints: 99, maxChargePoints: 86, overCap: false, aboveCeiling: false });
    const p200 = priceFor(newsRow, 200, CTX);
    expect(p200).toMatchObject({ reservePoints: 246, maxChargePoints: 214, overCap: false, aboveCeiling: false });
  });

  it("MU10 & MU11: packageFor uses reservePoints (HOLD) and Math.floor, never maxChargePoints or Math.round", () => {
    // hold 715, max 622 against 2,500 preset -> floor(2500/715)=3, NOT floor(2500/622)=4, NOT round(2500/715)=3 vs 700->4
    const pkg = packageFor(715, [1_000, 2_500, 5_000, 10_000], 0.1);
    expect(pkg).toEqual({ points: 1_000, egp: 100, times: 1 });
    const pkg2500 = packageFor(715, [2_500], 0.1);
    expect(pkg2500).toEqual({ points: 2_500, egp: 250, times: 3 });
    // 1,600 into 2,500 -> floor = 1 (round would give 2)
    expect(packageFor(1_600, [2_500], 0.1)).toEqual({ points: 2_500, egp: 250, times: 1 });
    expect(packageFor(200, TOPUP_PRESET_POINTS, 0.1)).toEqual({ points: 1_000, egp: 100, times: 5 });
    expect(packageFor(246, TOPUP_PRESET_POINTS, 0.1)).toEqual({ points: 1_000, egp: 100, times: 4 });
    expect(packageFor(15_000, TOPUP_PRESET_POINTS, 0.1)).toBeNull();
  });

  it("M4, MU4, MU5: overCap and aboveCeiling flags + largestAllowed", () => {
    const overCeil = priceFor(fbRow, 6_000, CTX);
    expect(overCeil.aboveCeiling).toBe(true);
    expect(overCeil.overCap).toBe(false);
    expect(overCeil.largestAllowed).toBe(5_000);

    const overCap = priceFor(fbRow, 8_000, CTX);
    expect(overCap.overCap).toBe(true);
    expect(overCap.aboveCeiling).toBe(true);
    expect(overCap.largestAllowed).toBe(5_000);
    expect(maxAllowed(fbRow, CTX)).toBe(5_000);

    // Low cap (150) on news @20 -> overCap true
    const lowCapCtx = { ...CTX, settings: { markup: 10, minChargePoints: 200 }, capPoints: 150 };
    expect(priceFor(newsRow, 20, lowCapCtx).overCap).toBe(true);
  });

  it("D4 (P0-2) & MU13, MU25, MU26: minRequests guard", () => {
    expect(minRequests(1_100, 200, 25_000)).toBe(5);
    expect(minRequests(1_000, 200, 25_000)).toBe(5);
    expect(minRequests(2_500, 200, 25_000)).toBe(12);
    expect(minRequests(1_000, 0, 25_000)).toBeNull();
    expect(minRequests(1_000, -5, 25_000)).toBeNull();
    expect(minRequests(1_000, 300, 200)).toBeNull();
    expect(minRequests(1_000, Number.NaN, 25_000)).toBeNull();
    expect(minRequests(-1, 200, 25_000)).toBeNull();
  });

  it("listed stage costPerRowUsd cannot move listed price", () => {
    const st = stageOf(fbRow, 100, CTX);
    expect(st[0].listedRate?.unitPoints).toBe(3.4485);
    expect(priceFor(fbRow, 100, CTX).reservePoints).toBe(345);
  });

  it("MU18: no forbidden modern-only APIs in src/lib/calculator/*", () => {
    const forbidden = /\bAbortSignal\.(any|timeout)\b|\bObject\.hasOwn\b|\bstructuredClone\b|\.at\(|\.replaceAll\(|\.findLast\(|\.toSorted\(|\bIntl\./;
    for (const f of ["math.ts", "rates.ts", "copy.ts"]) {
      const src = readFileSync(join(process.cwd(), "src/lib/calculator", f), "utf8");
      expect(src).not.toMatch(forbidden);
    }
  });
});
