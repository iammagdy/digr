import { describe, expect, it } from "vitest";
import { loadTregCatalog, applyPriceCorrections, DECLARED_PRICE_CORRECTIONS, CATALOG_PRICE_REV } from "../src/lib/treg/catalog";
import { ONE_SHOT_NOTE_MARK, oneShotSizeOf } from "../src/lib/treg/asyncJobs";
import { assemblePlan, stageCostPerRawRowUsd } from "../agent/src/llmPlanner/planner";
import { candidatesFor, isPollOnlyEndpoint } from "../agent/src/llmPlanner/catalogView";
import { getLiveServicesCatalog } from "../src/lib/liveServicesCatalog";
import { unitPriceMicro, UNIT_SCALE } from "../src/lib/recordPricing";
import { chargeAtUnit, reserveAtUnit, basisOf } from "../src/lib/missionPricing";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../src/lib/missionPricing";
import { validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { NOT_ADMIN } from "./helpers/agentHarness";

/**
 * DT-20261208-crawl4ai-fix PLAN-v3 (D-0527): the per-page price (3.575 points a delivered page, D-0521), the one-shot size (25 pages a crawl) on the plan and edit paths, and the price revision. No network.
 */
const catalog = loadTregCatalog();
const CRAWL = "crawl4ai.web.crawl";
const POLL = "crawl4ai.web.crawl.status";
const crawl = catalog.byId.get(CRAWL)!;
const unitOf = (costPerRowUsd: number) => unitPriceMicro(costPerRowUsd, basisOf(DEFAULT_MISSION_PRICING_SETTINGS)) / UNIT_SCALE;
const built = (sample: { rows: number; chargedUsd: number }, total: number) => ({
  step: { key: "pages", title_ar: "صفحات الموقع", platform: crawl.platform, capability: crawl.capability, parent: null, deliver: true, count: { total, per_parent: null, all: false } },
  option: { endpoint: crawl, params: { url: "https://a.example", max_pages: Math.min(25, total) }, cursor: null, parent: null, more: [], notCarried: [] },
  mapCode: "return []", columns: [{ key: "url", title_ar: "الرابط" }], carryKeys: [], sampleRows: [{ url: "https://a.example/p0" }],
  rowsPerPage: sample.rows, callIds: ["call_pages"], hasMore: false, sample: { rowsPerPage: sample.rows, chargedUsd: sample.chargedUsd, checkedParams: { url: "https://a.example" } },
}) as never;
const plan = (total: number, sampleRows = 25) => {
  const b = built({ rows: sampleRows, chargedUsd: 0.00025 * (sampleRows + 1) }, total);
  return assemblePlan({ understanding_ar: "صفحات موقع", assumptions_ar: [], steps: [(b as { step: unknown }).step] } as never, [b], [], undefined, [], undefined, catalog);
};

describe("M13: the price of a page", () => {
  it("the corrected catalog: $0.0005 per delivered page (result), max_pages 1..25 default 25", () => {
    expect(crawl.cost).toMatchObject({ unit: "result", usd: 0.0005 });
    expect(crawl.inputs.find((i) => i.name === "max_pages")).toMatchObject({ default: 25, minimum: 1, maximum: 25 });
    expect(oneShotSizeOf(catalog, CRAWL)).toBe(25);
  });
  it("a plain 10-page sample ($0.00275) prices at the listed floor: $0.00065 a raw page -> 3.575 points", () => {
    const b = built({ rows: 10, chargedUsd: 0.00275 }, 10);
    expect(stageCostPerRawRowUsd(b, catalog)).toBeCloseTo(0.00065, 12);
    expect(unitOf(0.00065)).toBe(3.575);
  });
  it("hard pages measured by the sample ($0.0375 for 10) raise the quote to ~26.8 points (the measured cost wins)", () => {
    const b = built({ rows: 10, chargedUsd: 0.0375 }, 10);
    expect(stageCostPerRawRowUsd(b, catalog)).toBeCloseTo(0.004875, 12);
    expect(unitOf(stageCostPerRawRowUsd(b, catalog))).toBeCloseTo(26.8125, 6);
  });
  it("M1-M4 the customer's charge at 3.575: 1 page 4 points, 25 pages 90 points, 0 pages (or a failed job) 0", () => {
    expect(chargeAtUnit(1, 3.575)).toBe(4);
    expect(chargeAtUnit(25, 3.575)).toBe(90);
    expect(chargeAtUnit(0, 3.575)).toBe(0);
  });
  it("M5 the reserve covers the charge of every delivered count up to the volume, V = 1..500", () => {
    for (let v = 1; v <= 500; v += 1) expect(reserveAtUnit(v, 3.575), `V=${v}`).toBeGreaterThanOrEqual(chargeAtUnit(v, 3.575));
  });
});

describe("M15: only web.crawl's price moved; revision 3 re-quotes old web.crawl cards", () => {
  it("the revision is 3 and web.crawl is a declared correction that applies on a fresh catalog", () => {
    expect(CATALOG_PRICE_REV).toBe(3);
    expect(DECLARED_PRICE_CORRECTIONS.map((c) => c.id)).toContain(CRAWL);
    expect(applyPriceCorrections(loadTregCatalog()).find((x) => x.id === CRAWL)?.state).toBe("already_correct");
  });
  it("the other job tools keep their own cost objects (per call)", () => {
    for (const id of ["crawl4ai.ai-search.chatgpt.scrape", "crawl4ai.tiktok-shop.product.detail"]) expect(catalog.byId.get(id)!.cost?.unit, id).not.toBe("result");
  });
  it("a web.crawl card priced under revision 2 needs a re-quote; under 3 it does not; a card with no corrected endpoint never does", () => {
    const card = (endpoint: string, rev: number) => ({ stages: [{ endpoint_id: endpoint }], price: { pricedUnder: rev } }) as never;
    expect(planNeedsRequote(card(CRAWL, 2))).toBe(true);
    expect(planNeedsRequote(card(CRAWL, 3))).toBe(false);
    expect(planNeedsRequote(card("crawl4ai.web.search", 2))).toBe(false);
  });
});

describe("M18a / M18c: the plan path caps a job-only stage at its one-shot size and keeps the asked count", () => {
  it("M18a asked 100 pages: planned 25, requested_rows 100, the note says it, the quote is on 25 pages", () => {
    const p = plan(100);
    const s = p.stages[0];
    expect(s.planned_rows).toBe(25);
    expect(s.expected_rows).toBe(25);
    expect((s as { requested_rows?: number }).requested_rows).toBe(100);
    expect((p.notes_ar ?? []).filter((n) => n.includes(ONE_SHOT_NOTE_MARK))).toHaveLength(1);
    expect(p.price.deliveredRows).toBe(25);
    expect(p.price.reservePoints).toBe(reserveAtUnit(25, p.price.unitPricePoints));
  });
  it("M18c asked 10 pages: planned 10, no note, no requested_rows", () => {
    const p = plan(10, 10);
    expect(p.stages[0].planned_rows).toBe(10);
    expect((p.stages[0] as { requested_rows?: number }).requested_rows).toBeUndefined();
    expect((p.notes_ar ?? []).some((n) => n.includes(ONE_SHOT_NOTE_MARK))).toBe(false);
  });
});

describe("M18b / M18d: the edit path caps, keeps the asked count and re-seals the run's size", () => {
  const sample = (n: number) => ({ url: `https://a.example/p${n}`, title: `صفحة ${n}` });
  const mapped = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(sample);
  const lookup = (): PlanLookup => ({
    call: (id) => (id === "call_0001" ? { id, endpointId: CRAWL, ok: true, costUsd: 0.00275, rows: 10, params: { url: "https://a.example", max_pages: 10 } } : null),
    evidenceText: () => `${JSON.stringify(mapped)} https://a.example/p1 https://a.example/p2`,
    endpointAllowed: () => true, requestText: "هات ١٠ صفحات من موقع الشركة",
  });
  const tenPages = (): PricedPlan => {
    const r = validateAndPricePlan({
      summary_ar: "ستحصل على ١٠ صفحات من الموقع.", assumptions_ar: ["المقصود: صفحات موقع الشركة."],
      stages: [{ key: "pages", title_ar: "صفحات الموقع", endpoint_id: CRAWL, expected_rows: 10, parent_key: null, deliver: true,
        columns: [{ key: "url", title_ar: "الرابط" }, { key: "title", title_ar: "العنوان" }], sample_rows: mapped.slice(0, 2), measured_by: ["call_0001"], how_ar: "قراءة صفحات الموقع." }],
    }, lookup());
    if (!r.ok) throw new Error(r.issues.join("; "));
    r.plan.stages[0].engine = { endpoint_id: CRAWL, params: { url: "https://a.example", max_pages: 10 }, cursor_param: null, map_code: "return []", map_file_id: "call_0001", parent_binding: null } as never;
    return r.plan;
  };
  it("M18b an edit to 100: planned 25, requested 100, the note, the run sealed at 25", () => {
    const r = applyPlanEdits(tenPages(), { count: 100 }, { catalog });
    if (!r.ok) throw new Error(r.errorAr);
    const s = r.plan.stages[0];
    expect([s.planned_rows, s.requested_rows, s.engine?.params.max_pages]).toEqual([25, 100, 25]);
    expect(r.plan.quantity).toMatchObject({ requested: 100, target: 25 });
    expect((r.plan.notes_ar ?? []).filter((n) => n.includes(ONE_SHOT_NOTE_MARK))).toHaveLength(1);
  });
  it("M18d then an edit down to 5: planned 5, no requested_rows, no note, sealed 5", () => {
    const a = applyPlanEdits(tenPages(), { count: 100 }, { catalog });
    if (!a.ok) throw new Error(a.errorAr);
    const r = applyPlanEdits(a.plan, { count: 5 }, { catalog });
    if (!r.ok) throw new Error(r.errorAr);
    const s = r.plan.stages[0];
    expect([s.planned_rows, s.requested_rows, s.engine?.params.max_pages]).toEqual([5, undefined, 5]);
    expect((r.plan.notes_ar ?? []).some((n) => n.includes(ONE_SHOT_NOTE_MARK))).toBe(false);
  });
});

describe("M10f: the job-only poll is not offered (planner view, /services)", () => {
  it("it is a poll-only endpoint, absent from the planner's candidates and from the services listing", () => {
    expect(isPollOnlyEndpoint(catalog.byId.get(POLL)!, catalog)).toBe(true);
    expect(candidatesFor(catalog, NOT_ADMIN, "web", "web.crawl.status", 50).map((e) => e.id)).not.toContain(POLL);
    expect(JSON.stringify(getLiveServicesCatalog(catalog))).not.toContain(`"${POLL}"`);
  });
});
