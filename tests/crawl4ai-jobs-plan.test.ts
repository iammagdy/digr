import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import type { RunnerDeps } from "../agent/src/runMission";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";
import { fakeMoneyClient } from "./helpers/agentMoney";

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
  it("M5 on the REAL built card of every count 1..25: the hold covers the charge of every delivered count up to it, and 0 pages are charged 0", () => {
    for (let n = 1; n <= 25; n += 1) {
      const p = plan(n, n);
      expect(chargeAtUnit(0, p.price.unitPricePoints)).toBe(0);
      for (let d = 1; d <= n; d += 1) expect(p.price.reservePoints, `n=${n} d=${d}`).toBeGreaterThanOrEqual(chargeAtUnit(d, p.price.unitPricePoints));
    }
  });
});

describe("M15: only web.crawl's price moved; revision 3 re-quotes old web.crawl cards", () => {
  it("the revision is at least 3 (4 since DT-20261212-r6-oldpath) and web.crawl is a declared correction that applies on a fresh catalog", () => {
    expect(CATALOG_PRICE_REV).toBeGreaterThanOrEqual(3);
    expect(DECLARED_PRICE_CORRECTIONS.map((c) => c.id)).toContain(CRAWL);
    expect(applyPriceCorrections(loadTregCatalog()).find((x) => x.id === CRAWL)?.state).toBe("already_correct");
  });
  it("the other job tools keep their own cost objects (per call)", () => {
    for (const id of ["crawl4ai.ai-search.chatgpt.scrape", "crawl4ai.tiktok-shop.product.detail"]) expect(catalog.byId.get(id)!.cost?.unit, id).not.toBe("result");
  });
  it("a web.crawl card priced under revision 2 needs a re-quote; under the current revision it does not; a card with no corrected endpoint never does", () => {
    const card = (endpoint: string, rev: number) => ({ stages: [{ endpoint_id: endpoint }], price: { pricedUnder: rev } }) as never;
    expect(planNeedsRequote(card(CRAWL, 2))).toBe(true);
    expect(planNeedsRequote(card(CRAWL, CATALOG_PRICE_REV))).toBe(false);
    // DT-20261212-r6-oldpath (Gate 1 r1 P0-2): revision 4 changed no crawl price, so a revision-3 crawl card was not re-quoted; DT-20261218-treg-price-holds (D-0649): revision 7 adds the crawl's
    // minimum per call (sinceRev 7), so every crawl card priced under revision 6 or older is re-quoted now, and a revision-7 card is not
    expect(planNeedsRequote(card(CRAWL, 3))).toBe(true);
    expect(planNeedsRequote(card(CRAWL, 6))).toBe(true);
    expect(planNeedsRequote(card(CRAWL, 7))).toBe(false);
    expect(planNeedsRequote(card("crawl4ai.ai-search.chatgpt.scrape", 2))).toBe(false);
    expect(planNeedsRequote(card("crawl4ai.web.search", 2))).toBe(true); // DT-20261216-treg-repricing: web.search is a synced price since revision 6, and a card from before revision 3 is re-quoted on any synced id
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
    expect([p.price.unitPricePoints, p.price.reservePoints, p.price.maxChargePoints]).toEqual([6.435, 186, 161]); // the real card's numbers (D-0530 option A), not derived from its own price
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

/**
 * Gate 2 P0-1 (D-0530, option A): the customer rate is the EXISTING rule for every mission: the provider's 3.575 points a page plus the request's model and planning cost, spread over the planned pages.
 * These numbers are read from the REAL built card (assemblePlan with a plain sample: 0.25 credit a crawl + 0.25 a page), the REAL edited card (applyPlanEdits) and the REAL settlement (approveMission on the money fake,
 * then advanceMissionDelivery over a real workbook), never from a literal.
 */
describe("P0-1 (D-0530 option A): the real card, edit, hold and settlement numbers", () => {
  const card = (n: number) => {
    const b = built({ rows: n, chargedUsd: 0.00025 * (n + 1) }, n);
    (b as { option: { params: Record<string, unknown> } }).option.params = { url: "https://a.example" };
    return assemblePlan({ understanding_ar: "صفحات موقع", assumptions_ar: [], steps: [(b as { step: unknown }).step] } as never, [b], [], undefined, [], undefined, catalog);
  };
  const numbers = (p: PricedPlan) => [p.price.unitPricePoints, p.price.reservePoints, p.price.maxChargePoints];
  // DT-20261218-treg-price-holds (revision 7, D-0649): a crawl is billed 0.0019 USD at least (TREG's 0.38-credit crawl fee), so the 1- and 3-page cards rose (1: 75.075/87/76 -> 85.085/98/86; 3: 27.408334/95/83 -> 28.361667/98/86); 10 and 25 pages are above the minimum and unchanged
  // the 1- and 3-page provider cost is the crawl minimum's quote floor (0.00247 USD), not 0.00065 a page
  it.each([[1, 85.085, 98, 86, 0.00247], [3, 28.361667, 98, 86, 0.00247], [10, 10.725, 124, 108, 0.0065], [25, 6.435, 186, 161, 0.01625]])("a built card of %i page(s): unit %d, hold %d, full charge %d (provider 3.575/page or the crawl minimum + the model cost $0.013)", (n, unit, hold, full, providerUsd) => {
    const p = card(n);
    expect(numbers(p)).toEqual([unit, hold, full]);
    expect(p.price.providerCostUsd).toBeCloseTo(providerUsd, 12);
    expect(p.price.modelCostUsd).toBeCloseTo(0.013, 12);
    if (n >= 10) expect(unitOf((p.price.providerCostUsd ?? 0) / n)).toBe(3.575);
    expect(p.stages[0].engine?.params).toEqual({ url: "https://a.example", max_pages: n });
  });
  it("the edited card: 10 -> 25 and 10 -> 3 are priced by the same rule, and the run's size follows", () => {
    const up = applyPlanEdits(card(10), { count: 25 }, { catalog });
    const down = applyPlanEdits(card(10), { count: 3 }, { catalog });
    if (!up.ok || !down.ok) throw new Error("edit refused");
    expect([...numbers(up.plan), up.plan.stages[0].engine?.params.max_pages]).toEqual([6.435, 186, 161, 25]);
    expect([...numbers(down.plan), down.plan.stages[0].engine?.params.max_pages]).toEqual([28.361667, 98, 86, 3]); // revision 7: the 3-page card at the crawl minimum (was 27.408334/95/83)
  });
});

describe("P0-1 (D-0530 option A): the real settlement of a real 10-page card (approveMission on the money fake, a real workbook, advanceMissionDelivery)", () => {
  const START = Date.parse("2026-12-09T10:00:00Z");
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
  afterEach(() => vi.useRealTimers());
  const card10 = () => {
    const b = built({ rows: 10, chargedUsd: 0.00275 }, 10);
    return assemblePlan({ understanding_ar: "صفحات موقع", assumptions_ar: [], steps: [(b as { step: unknown }).step] } as never, [b], [], undefined, [], undefined, catalog);
  };
  async function settle(delivered: number) {
    const plan = { ...card10(), summary_ar: "ستحصل على صفحات الموقع." } as PricedPlan;
    const money = fakeMoneyClient({ balance: 10_000 });
    const approved = await approveMission(money.client, { id: "msn_c4ai_settle", user_id: "u_c4ai", plan });
    if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
    const store = createMemoryStore();
    store.missions.set("msn_c4ai_settle", newMission({ id: "msn_c4ai_settle", user_id: "u_c4ai", plan, status: "executing", worker_id: "first", job_id: approved.jobId, quote_id: approved.quoteId,
      lease_until: new Date(START + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints }));
    money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const deps = { store, client: money.client, ownerId: "first", call: vi.fn(async () => { throw new Error("a provider was called"); }), driver: { run: vi.fn() }, models: { execution: "fixture" } } as unknown as RunnerDeps;
    const rows = Array.from({ length: delivered }, (_, i) => ({ id: `p${i}`, url: `https://a.example/p${i}` }));
    const workbook = await buildMissionFiles(plan, { pages: rows });
    const result = await advanceMissionDelivery(deps, { ...store.missions.get("msn_c4ai_settle")! }, async () => ({ workbook, notes: { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null } }));
    if (typeof result === "string") throw new Error(result);
    return { approved, receipt: result.receipt };
  }
  it("the quote holds 124 at 10.725 a page; 10 pages delivered -> 108 charged, 16 back", async () => {
    const { approved, receipt } = await settle(10);
    expect([approved.unitPricePoints, approved.reservePoints]).toEqual([10.725, 124]);
    expect(receipt).toMatchObject({ charged_credits: 108, refunded_credits: 16 });
  });
  it("4 of 10 pages delivered -> ceil(4 x 10.725) = 43 charged, 81 back", async () => {
    const { receipt } = await settle(4);
    expect(receipt).toMatchObject({ charged_credits: 43, refunded_credits: 81 });
  });
});
