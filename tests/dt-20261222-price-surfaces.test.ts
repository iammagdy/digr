import { describe, expect, it } from "vitest";
import { estimateMission, estimatePerRecord, estimateSlug, estimateSummaryAr, type EstimateInput, type EstimateKind } from "../src/lib/missionEstimate";
import { buildCalculatorRows, defaultCalculatorRows, loadCalculatorRates, type RawExampleEntry } from "../src/lib/calculator/rates";
import { priceFor } from "../src/lib/calculator/math";
import { homePriceStrip } from "../src/lib/pricingPage";
import { SEGMENTS, segmentExample } from "../src/lib/segments";
import { buildLandingDemos } from "../src/lib/landingDemos";
import { listedCapabilities } from "../src/lib/agentMission/listedRate";
import { AGENT_MAX_DELIVERED_ROWS } from "../src/lib/agentMission/constants";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../src/lib/missionPricing";
import { effectiveJobPointsCap } from "../src/lib/jobPointsCap";
import type { SocialPlatformId } from "../src/lib/socialTasks";
import examples from "../data/calculator/examples.json";

// DT-20261222-PRICE-FIX1 (D-0764): a public page shows the calculator's price (priceFor on the calculator rows), never a typed or per-record tariff.
// The numbers below come from the calculator call itself; the one literal pin guards the calculator.

const ctx = { settings: DEFAULT_MISSION_PRICING_SETTINGS, capPoints: effectiveJobPointsCap(), ceilingRows: AGENT_MAX_DELIVERED_ROWS };
const rows = () => defaultCalculatorRows();
const row = (id: string) => {
  const found = rows().find((r) => r.id === id);
  if (!found) throw new Error(`calculator example ${id} is missing`);
  return found;
};
const calc = (id: string, n: number) => priceFor(row(id), n, ctx);

function okOf(input: EstimateInput) {
  const r = estimateMission(input);
  if (r.status !== "ok") throw new Error(`estimate is not ok: ${r.status}`);
  return r;
}

/** One estimate input per calculator example that a public page can price (news and places have no page surface). */
const PAGE_INPUT_BY_EXAMPLE: Record<string, (volume: number) => EstimateInput> = {
  companies: (volume) => ({ kind: "companies", volume }),
  "x-posts": (volume) => ({ kind: "posts", platform: "x", volume }),
  "facebook-posts": (volume) => ({ kind: "posts", platform: "facebook", volume }),
  "youtube-comments": (volume) => ({ kind: "comments", platform: "youtube", volume }),
  "tiktok-comments": (volume) => ({ kind: "comments", platform: "tiktok", volume }),
  "youtube-videos": (volume) => ({ kind: "videos", platform: "youtube", volume }),
};
const NO_PAGE_SURFACE = ["news", "places"];

describe("(a) every public example equals the calculator price", () => {
  it("pins the calculator itself: 5 companies = 97 charge / 111 hold", () => {
    const p = calc("companies", 5);
    expect([p.maxChargePoints, p.reservePoints]).toEqual([97, 111]);
  });

  it("the estimate for a mapped kind equals priceFor, charge and hold", () => {
    for (const [id, volume] of [["companies", 5], ["companies", 50], ["x-posts", 100], ["x-posts", 300], ["x-posts", 500]] as const) {
      const r = okOf(PAGE_INPUT_BY_EXAMPLE[id](volume));
      const p = calc(id, volume);
      expect(r.expectedPoints, `${id} ${volume} charge`).toBe(p.maxChargePoints);
      expect(r.reservePoints, `${id} ${volume} hold`).toBe(p.reservePoints);
      expect(r.expectedEgp).toBeCloseTo(p.maxChargePoints * r.creditValueEgp, 2);
      expect(r.reserveEgp).toBeCloseTo(p.reservePoints * r.creditValueEgp, 2);
    }
  });

  it("the home strip shows the calculator price", () => {
    const strip = homePriceStrip();
    const companies = strip.find((s) => s.id === "companies");
    const xPosts = strip.find((s) => s.id === "x-posts");
    expect(companies?.points).toBe(calc("companies", 5).maxChargePoints);
    expect(xPosts?.points).toBe(calc("x-posts", 100).maxChargePoints);
  });

  it("the sales-teams, researchers and journalists pages show the calculator price", () => {
    const expected: Record<string, [string, number]> = { "sales-teams": ["companies", 50], researchers: ["x-posts", 500], journalists: ["x-posts", 300] };
    for (const [slug, [id, volume]] of Object.entries(expected)) {
      const segment = SEGMENTS.find((s) => s.slug === slug);
      expect(segment, slug).toBeTruthy();
      const example = segmentExample(segment!);
      expect(example.result.status).toBe("ok");
      if (example.result.status !== "ok") continue;
      const p = calc(id, volume);
      expect(example.result.expectedPoints, `${slug} charge`).toBe(p.maxChargePoints);
      expect(example.result.reservePoints, `${slug} hold`).toBe(p.reservePoints);
      expect(example.priceAr).toBe(estimateSummaryAr(example.result));
    }
  });

  it("the landing and register demos (companies 50, X posts 100) show the calculator price", () => {
    const demos = buildLandingDemos();
    for (const [demoId, id, volume] of [["companies", "companies", 50], ["event-x", "x-posts", 100]] as const) {
      const demo = demos.find((d) => d.id === demoId);
      expect(demo, demoId).toBeTruthy();
      const r = okOf(PAGE_INPUT_BY_EXAMPLE[id](volume));
      expect(demo!.priceAr).toBe(estimateSummaryAr(r));
      expect(r.expectedPoints).toBe(calc(id, volume).maxChargePoints);
    }
  });

  it("a budget in points holds only what the calculator holds for that budget", () => {
    const r = estimateMission({ kind: "companies", budgetPoints: 300 });
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.reservePoints).toBeLessThanOrEqual(300);
    expect(calc("companies", r.volume + 1).reservePoints).toBeGreaterThan(300);
  });
});

describe("(b) a page is never below the calculator", () => {
  const COUNTS = Array.from({ length: 200 }, (_, i) => i + 1);

  it("covers every count from 1 to 200", () => {
    expect(COUNTS.length).toBe(200);
    expect(COUNTS[0]).toBe(1);
    expect(COUNTS[199]).toBe(200);
  });

  it("charge and hold of the page are not below priceFor, for every page-priced example and count", () => {
    const ids = Object.keys(PAGE_INPUT_BY_EXAMPLE);
    for (const id of ids) {
      for (const n of COUNTS) {
        const r = okOf(PAGE_INPUT_BY_EXAMPLE[id](n));
        const p = calc(id, n);
        if (r.expectedPoints < p.maxChargePoints) throw new Error(`${id} x ${n}: page charge ${r.expectedPoints} < calculator ${p.maxChargePoints}`);
        if (r.reservePoints < p.reservePoints) throw new Error(`${id} x ${n}: page hold ${r.reservePoints} < calculator ${p.reservePoints}`);
      }
    }
  });

  it("every calculator example is either page-priced above or named as having no page surface", () => {
    const known = new Set([...Object.keys(PAGE_INPUT_BY_EXAMPLE), ...NO_PAGE_SURFACE]);
    for (const r of rows()) expect(known.has(r.id), `new calculator example ${r.id}: add it to the property test`).toBe(true);
  });
});

describe("(c) no non-listed kind can fall back to the per-record price silently", () => {
  const KINDS: EstimateKind[] = ["comments", "posts", "videos", "companies", "people"];
  const PLATFORMS: Array<SocialPlatformId | null> = [null, "facebook", "youtube", "tiktok", "instagram", "x", "reddit", "linkedin"];
  const MAPPED_SLUGS = ["icypeas-companies-search", "social-x-posts"];
  // Named kinds that keep the per-record price on purpose (PLAN-r2 section 2): a new slug must be added here or mapped, never left out.
  const PER_RECORD_ONLY = ["professional-people-search", "social-facebook-keyword-comments", "social-tiktok-videos"];

  it("every slug reachable from estimateSlug is mapped, listed, or named per-record-only", () => {
    const listedSlugs = new Set(Object.values(listedCapabilities()).map((c) => c.slug));
    const reachable = new Set<string>();
    for (const kind of KINDS) {
      for (const platform of PLATFORMS) {
        for (const byKeyword of [false, true]) {
          const slug = estimateSlug(kind, platform, byKeyword);
          if (slug) reachable.add(slug);
        }
      }
    }
    expect(reachable.size).toBeGreaterThan(0);
    for (const slug of reachable) {
      const known = MAPPED_SLUGS.includes(slug) || listedSlugs.has(slug) || PER_RECORD_ONLY.includes(slug);
      expect(known, `slug ${slug} is reachable from the public estimate but is not mapped to a calculator example, listed, or named per-record-only`).toBe(true);
    }
  });

  it("the mapped slugs reach a calculator example (mapping exists and prices above the per-record price)", () => {
    for (const [input, id] of [[{ kind: "companies" as const, volume: 10 }, "companies"], [{ kind: "posts" as const, platform: "x" as const, volume: 100 }, "x-posts"]] as const) {
      const viaPage = okOf(input);
      const perRecord = estimatePerRecord(input);
      expect(perRecord.status).toBe("ok");
      if (perRecord.status !== "ok") continue;
      expect(viaPage.expectedPoints).toBe(calc(id, input.volume).maxChargePoints);
      expect(viaPage.expectedPoints).toBeGreaterThan(perRecord.expectedPoints);
    }
  });

  it("listed and per-record-only kinds keep the per-record estimate", () => {
    for (const input of [
      { kind: "comments", platform: "youtube", volume: 100 },
      { kind: "videos", platform: "youtube", volume: 20 },
      { kind: "posts", platform: "facebook", volume: 40 },
      { kind: "people", volume: 3 },
    ] as EstimateInput[]) {
      expect(estimateMission(input)).toEqual(estimatePerRecord(input));
    }
  });
});

describe("(d) buildCalculatorRows is the loader's row builder", () => {
  const settings = { ...DEFAULT_MISSION_PRICING_SETTINGS };
  const noClient = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) };

  it("gives the same rows as loadCalculatorRates for the same settings", async () => {
    const loaded = await loadCalculatorRates(noClient);
    expect(buildCalculatorRows(loaded.ctx.settings, examples as ReadonlyArray<RawExampleEntry>)).toEqual(loaded.rows);
  });

  it("defaultCalculatorRows uses the default settings and the shipped examples", () => {
    expect(defaultCalculatorRows()).toEqual(buildCalculatorRows(settings, examples as ReadonlyArray<RawExampleEntry>));
    expect(defaultCalculatorRows().length).toBeGreaterThanOrEqual(8);
  });
});
