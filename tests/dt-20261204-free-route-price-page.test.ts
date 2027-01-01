import { afterAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import * as planner from "../agent/src/llmPlanner/planner";
import { callUsdOf, reliabilityOf } from "../agent/src/llmPlanner/catalogView";
import { GATEWAY_DEFAULT_PAGE_ROWS, isZeroFreeEndpoint } from "../agent/src/gateway";
import { buildLiveServicesCatalog, getLiveServicesCatalog, isLiveCatalogEndpoint } from "../src/lib/liveServicesCatalog";
import { listedCapabilities, listedCardUnitOf } from "../src/lib/agentMission/listedRate";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { effectiveJobPointsCap } from "../src/lib/jobPointsCap";
import { DEFAULT_MISSION_PRICING_SETTINGS, FREE_SOURCE_UNIT_POINTS, normalizeMissionPricingSettings } from "../src/lib/missionPricing";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { VARIANT_OVERLAP_FACTOR } from "../src/lib/agentMission/variantOverlap";
import { PAGE_DEFAULT_ROWS, displayRate, rowPagePrice, routePageRows, routeReplay, type RowPagePrice } from "../src/lib/servicePagePrice";
import { FINAL_PRICE_CLAUSE_AR, pointsPhraseAr } from "../src/lib/pointsPhraseAr";
import { PAGE_PRICE_OVER_CAP_AR, getSellableCatalogView, pagePriceLineAr, type SellableCapabilityItem } from "../src/lib/servicesCatalogView";
import { CapabilityCard } from "../src/components/services/CapabilityCard";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { PaidSourcesSwitch, editsFromState, initialState } from "../src/components/mission/PlanEditor";
import { FREE_SHORT_BUTTON_AR, FREE_SHORT_LINE_AR, PAID_SOURCES_LABEL_AR, PAID_SOURCES_OVER_CAP_AR, customerPlanView, planEditorView, type PlanEditorView, type PricedPlan } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { freeRoutePair, sampleParams } from "./helpers/freeRoutePair";
import { catalogWithoutRetired41 } from "./helpers/retired41";

/**
 * DT-20261204-free-route-price Part C (CASES r3 P1–P8; C2 card editor, C3 done card). Real catalog, real planner (`assemblePlan`) on the other side of every comparison; fakes only (`fetch` throws).
 * The /services page price of a non-listed row is the plan card's own number for the row's smallest request, replayed (servicePagePrice.ts); nothing here feeds the helper under test into the planner.
 */
// the cap of one request is the production one (25,000), not the test setup's: stubbed before ANY row is priced (the module's own set-up below runs first)
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = ""; }); // before any import builds the live catalog: the page prices are built once, with the production cap
vi.stubGlobal("fetch", () => { throw new Error("no fetch"); });
afterAll(() => { vi.unstubAllGlobals(); });

const catalog = loadTregCatalog();
const CAP = 25_000;

// ------------------------------------------------------------------ the planner side: one measured page that charged exactly the catalog price of that page (the planner takes max(catalog, measured) x 1.3 overlap, model work included)
const LIMITS = LIMIT_PARAM_NAMES;
const pageRows = (e: CatalogEndpoint): number => {
  const input = (e.inputs ?? []).find((i: any) => LIMITS.includes(i.name)) as any;
  const d = input ? Number(input.default) : NaN;
  const n = Number.isFinite(d) && d > 0 ? d : 10;
  return Math.max(1, Math.floor(input?.maximum ? Math.min(n, input.maximum) : n));
};
const capOf = (e: CatalogEndpoint) => (e.capability && e.capability.trim() ? e.capability : `${e.platform}.other`);
function replay(e: CatalogEndpoint, rows: number, rpp: number, free: boolean) {
  const uc = free ? null : unitCost(e, catalog);
  const charged = free ? 0 : uc ? (uc.unit === "call" ? uc.usd : uc.usd * rpp) : 0.01;
  const params = { q: "test" };
  const b: any = {
    step: { key: "items", title_ar: "العناصر", platform: e.platform, capability: capOf(e), parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
    option: { endpoint: e, params, cursor: null, parent: null, more: [], notCarried: [] }, mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [],
    sampleRows: [{ id: "1" }], rowsPerPage: rpp, callIds: ["call_0001"], hasMore: rows > rpp, sample: { rowsPerPage: rpp, chargedUsd: charged, checkedParams: params },
  };
  const p = planner.assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], undefined, catalog).price;
  return { max: p.maxChargePoints, hold: p.reservePoints, unit: p.unitPricePoints, free: p.providerFree === true, overCap: p.overCap === true || p.reservePoints > CAP };
}

// ------------------------------------------------------------------ the rows: every live endpoint grouped under the row the page puts it in (the endpoint alone in a catalog with its poll, as the Lead Architect's replay did)
function rowsOfCatalog(): Map<string, CatalogEndpoint[]> {
  const live = catalog.endpoints.filter((e) => isLiveCatalogEndpoint(e, catalog));
  const rowOf = new Map<string, string>();
  for (const e of live) {
    const poll = (e.async_config as any)?.poll?.endpoint;
    const extra = poll && catalog.byId.get(poll) ? [catalog.byId.get(poll)!] : [];
    const one = { ...catalog, endpoints: [e, ...extra], byId: new Map([[e.id, e], ...extra.map((x) => [x.id, x] as const)]) } as TregCatalog;
    const svc = buildLiveServicesCatalog(one).sectors.flatMap((s) => s.platforms).flatMap((p) => p.services.map((x) => `${p.slug}|${x.nameAr}`));
    if (svc.length) rowOf.set(e.id, svc[0]);
  }
  const rows = new Map<string, CatalogEndpoint[]>();
  for (const e of live) { const k = rowOf.get(e.id); if (k) rows.set(k, [...(rows.get(k) ?? []), e]); }
  return rows;
}
const rows = rowsOfCatalog();
const pageOfRow = new Map<string, any>();
for (const sector of getLiveServicesCatalog(catalog).sectors) for (const p of sector.platforms) for (const s of p.services) pageOfRow.set(`${p.slug}|${s.nameAr}`, s);
const capsOf = (eps: CatalogEndpoint[]) => [...new Set(eps.map((e) => e.capability))];
const isListedRow = (eps: CatalogEndpoint[]) => capsOf(eps).length === 1 && listedCardUnitOf(String(capsOf(eps)[0])) !== null;
const nonListed = [...rows].filter(([, eps]) => !isListedRow(eps));
const isFreeRow = (eps: CatalogEndpoint[]) => {
  const free = eps.filter((e) => isZeroFreeEndpoint(e));
  const paid = eps.filter((e) => !isZeroFreeEndpoint(e));
  const paidCaps = new Set(paid.map((e) => e.capability ?? ""));
  return free.some((e) => (e.capability ?? "") !== "" && (paid.length === 0 || paidCaps.has(e.capability ?? ""))) || (free.length > 0 && paid.length === 0);
};
const rank = (eps: CatalogEndpoint[]) => eps.filter((e) => !isZeroFreeEndpoint(e)).sort((a, b) => reliabilityOf(b) - reliabilityOf(a) || callUsdOf(a, catalog) - callUsdOf(b, catalog));
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

describe("P1: every route of every non-listed row: the page's replay is the real planner's 1-row card and per-item rate", () => {
  it("N == the assemblePlan 1-row card max on a one-row page; R == (100 rows - 1 row) / 99 on the catalog page size; over-cap agrees (all paid routes)", () => {
    let routes = 0;
    for (const [key, eps] of nonListed) {
      if (isFreeRow(eps)) continue;
      for (const e of rank(eps)) {
        let planner1: ReturnType<typeof replay>, t1: ReturnType<typeof replay>, t100: ReturnType<typeof replay>;
        // DT-20261208-crawl4ai-fix: the plan of a job-only source is capped at its one-shot size (tested in crawl4ai-jobs-plan); the page's rate arithmetic is replayed without that cap
        const priced = (e.async_config as { job_only?: unknown } | null)?.job_only === true ? ({ ...e, async_config: null } as CatalogEndpoint) : e;
        try { planner1 = replay(priced, 1, 1, false); t1 = replay(priced, 1, pageRows(e), false); t100 = replay(priced, 100, pageRows(e), false); } catch { expect(() => routeReplay(e, catalog), `${key} ${e.id}`).toThrow(); continue; }
        const mine = routeReplay(e, catalog);
        routes++;
        expect(mine.n, `${key} ${e.id} N`).toBe(planner1.max);
        expect(mine.overCap, `${key} ${e.id} cap`).toBe(planner1.overCap);
        expect(mine.r, `${key} ${e.id} R`).toBeCloseTo((t100.max - t1.max) / 99, 9);
        expect(routePageRows(e), `${key} ${e.id} page rows`).toBe(pageRows(e));
      }
    }
    expect(routes).toBe(2402); // DT-20261230-catalog-input-schema CHANGED: the 38 held ids leave the replay (2440 -> 2402). Earlier: DT-20261229-RETIRED-41 CHANGED: the routes of retired tools leave the replay (2447 -> 2440). Earlier: O-RETIRED-HOLD-2 (D-0828): the 26 routes of the 28 held ids leave the replay (2473 -> 2447). Earlier: OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 2467 -> 2473 (+6): leadsforge.companies.lookalike.preview and people.search(.count) are priced (D-0785); proof: this whole file passes with its old pins on the production-like world without those 3 entries. Earlier: O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): +1, the GitHub trigger of row ea02e17 is now replayed (its free poll no longer makes the row a free route); DT-20261214-douyin-collects-withdraw: one withdrawn route removed from 2399; DT-20261219-treg-undercharge-sweep (rev 10, D-0651): +68 routes, 0 lost, all on rows holding a rev-10 id (getleadsio, seranking, serpstat, exa, influencersclub now priced, so they join their rows' routes)
  });
  it("the page-size definition is the gateway's: one shared name list, the same default", () => {
    expect(PAGE_DEFAULT_ROWS).toBe(GATEWAY_DEFAULT_PAGE_ROWS);
    expect(VARIANT_OVERLAP_FACTOR).toBe(planner.VARIANT_OVERLAP_FACTOR);
  });
});

describe("P2: free bound rows", () => {
  const free = nonListed.filter(([, eps]) => isFreeRow(eps));
  it("49 rows; each page N = 6 = the assemblePlan free-only 1-row max (providerFree, hold 7); R shown ٥٫٥", () => {
    expect(free.length).toBe(43); // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 44 -> 43, row be4e581 «شركات مشابهة لشركة أو نطاق نموذجي» loses its free route (leadsforge.companies.lookalike.preview is priced). Earlier: O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): 45 -> 44, row ea02e17 loses the false free route (its only free endpoint was the job's poll); DT-20261219-treg-undercharge-sweep (rev 10, D-0651): 49 -> 45: the 4 web rows whose only free source was tinyfish (fetch, search, news, publications) lose the free route; tinyfish is priced at rev 10
    for (const [key, eps] of free) {
      const f = eps.filter((e) => isZeroFreeEndpoint(e)).find((e) => (e.capability ?? "") !== "") ?? eps.find((e) => isZeroFreeEndpoint(e))!;
      const one = replay(f, 1, 1, true);
      const hundred = replay(f, 100, pageRows(f), true);
      const oneTyp = replay(f, 1, pageRows(f), true);
      expect(one.free, key).toBe(true);
      expect(one.hold, key).toBe(7);
      const page = pageOfRow.get(key).pagePrice as RowPagePrice;
      expect(page, key).toEqual({ kind: "bound", n: one.max, r: displayRate((hundred.max - oneTyp.max) / 99) });
      expect(page, key).toEqual({ kind: "bound", n: 6, r: 5.5 });
      expect(pageOfRow.get(key).startingUnitPoints, `${key}: no second price`).toBeUndefined();
    }
    expect(FREE_SOURCE_UNIT_POINTS).toBe(5.5);
  });
});

/** The planner-side classification of every paid row, from the assemblePlan replay of each route (independent of routeReplay). */
function classify() {
  const out: Array<{ key: string; cls: "estimate" | "outside_band" | "over_cap"; n?: number; r?: number }> = [];
  for (const [key, eps] of nonListed) {
    if (isFreeRow(eps)) continue;
    const ok: Array<{ n: number; r: number }> = [];
    for (const e of rank(eps)) {
      try {
        const one = replay(e, 1, 1, false), t1 = replay(e, 1, pageRows(e), false), t100 = replay(e, 100, pageRows(e), false);
        if (!one.overCap) ok.push({ n: one.max, r: (t100.max - t1.max) / 99 });
      } catch { /* not offered */ }
    }
    if (ok.length === 0) { out.push({ key, cls: "over_cap" }); continue; }
    const def = ok[0];
    const max = ok.reduce((a, b) => (b.n > a.n ? b : a));
    const inBand = ok.every((x) => x.n <= 1.15 * def.n);
    const shown = inBand ? def : max;
    out.push({ key, cls: inBand ? "estimate" : "outside_band", n: shown.n, r: displayRate(shown.r) });
  }
  return out;
}
const classes = classify();

describe("P3: estimate rows", () => {
  // DT-20261218-treg-price-holds (revision 7, D-0649): 2 rows move to outside-band (763 -> 761, 191 -> 193): their revision-7 route's smallest request now pays TREG's whole sealed first call (10 rows), so it is no longer within 15% of the default route
  it("760 rows; page N == the default route's replay; every eligible route's replay <= 1.15 x N", () => {
    const rowsOf = classes.filter((c) => c.cls === "estimate");
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): linkedin job-detail row leaves estimate (79 / 0.71) for outside-band (429 / 35.7): 762 -> 761.
    expect(rowsOf.length).toBe(763); // DT-20270101-PRICE-REV20 CHANGED (revision 20): 762 -> 763, one row leaves outside-band: «التقنيات التي تستخدمها شركة», its dearest route (predictleads.companies.technology_detections) halved, so every route is now within 15% of the default (358 / 28.6 -> 214 / 14.2). Earlier: DT-20261230-TREG-DRIFT CHANGED (revision 19): 761 -> 762. Earlier: OPS-TREG-price-rev13 CHANGED (D-0781): 761 -> 762, one row leaves outside-band: companies «التقنيات التي تستخدمها شركة» (findymail.technologies, 0.0198 -> 0.049) now sits within 15% of its default route (checked row by row against main 98d3d46a: that is the only row whose class moved). Earlier pin: 761 // O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): 760 -> 761, row ea02e17 is now an estimate (787, 715 per item); DT-20261219-treg-undercharge-sweep (rev 10, D-0651): 761 -> 760: -4 moved to outside_band (getleadsio funding feed, exa/influencersclub creators, seranking/serpstat keyword ideas, seranking/serpstat linking domains), +2 tinyfish web rows (news, publications) now estimate, +1 new getleadsio acquisitions row
    for (const c of rowsOf) expect(pageOfRow.get(c.key).pagePrice, c.key).toEqual({ kind: "estimate", n: c.n, r: c.r });
  });
});

describe("P4: outside-band rows", () => {
  it("200 rows; page N == the highest eligible route's replay; no route above it", () => {
    const rowsOf = classes.filter((c) => c.cls === "outside_band");
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the same row joins outside-band: 197 -> 198.
    expect(rowsOf.length).toBe(194); // DT-20270101-PRICE-REV20 CHANGED (revision 20): 195 -> 194, the same row joins estimate. Earlier: DT-20261230-TREG-DRIFT CHANGED (revision 19): 196 -> 195. Earlier: DT-20261229-RETIRED-41 CHANGED: the 2 rows with no tool left (JD current price, Taobao shop products) leave (198 -> 196). Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the outside-band rows (200 -> 197). Earlier: OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 199 -> 200, row be4e581 joins the outside-band rows (bound 6 / 5.5 -> estimate 422 / 35). Earlier: OPS-TREG-price-rev13 CHANGED (D-0781): 200 -> 199, the same single row moved to estimate (see P3). Earlier pin: 200 // DT-20261219-treg-undercharge-sweep (rev 10, D-0651): 193 -> 200: +4 from estimate (rows above), +2 tinyfish web rows (fetch, search), +1 new getleadsio colleagues/decision-makers row
    for (const c of rowsOf) {
      const page = pageOfRow.get(c.key).pagePrice as Extract<RowPagePrice, { kind: "estimate" }>;
      expect(page, c.key).toEqual({ kind: "estimate", n: c.n, r: c.r });
      for (const e of rank(rows.get(c.key)!)) { try { const x = replay(e, 1, 1, false); if (!x.overCap) expect(x.max, `${c.key} ${e.id}`).toBeLessThanOrEqual(page.n); } catch { /* not offered */ } }
    }
  });
});

describe("P5: over-cap rows", () => {
  it("1 row (the async deep research): the page says the smallest request is above the one-request limit, with no number", () => {
    const rowsOf = classes.filter((c) => c.cls === "over_cap");
    expect(rowsOf.map((c) => c.key)).toEqual(["research|بحث معمّق موثّق غير متزامن"]);
    expect(pageOfRow.get(rowsOf[0].key).pagePrice).toEqual({ kind: "over_cap" });
    const e = rank(rows.get(rowsOf[0].key)!)[0];
    const one = replay(e, 1, 1, false);
    expect(one.max).toBe(107_322);
    expect(one.hold).toBe(123_420);
    expect(one.hold).toBeGreaterThan(effectiveJobPointsCap());
    expect(pagePriceLineAr({ kind: "over_cap" })).not.toMatch(/[0-9٠-٩]/);
  });
});

describe("P6: listed rows", () => {
  it("6 rows; unit unchanged; no page price; the card max == ceil(n x unit) at 1, 100 and 1,000 rows", () => {
    const listed = [...rows].filter(([, eps]) => isListedRow(eps));
    expect(listed.length).toBe(6);
    for (const [key, eps] of listed) {
      const cap = String(capsOf(eps)[0]);
      const unit = listedCardUnitOf(cap)!;
      const svc = pageOfRow.get(key);
      expect(svc.startingUnitPoints, key).toBe(unit);
      expect(svc.pagePrice, key).toBeUndefined();
      expect(listedCapabilities()[cap], key).toBeDefined();
      for (const n of [1, 100, 1000]) {
        const microCeil = Math.ceil((Math.round(unit * 1e6) * n) / 1e6);
        const b: any = { step: { key: "items", title_ar: "العناصر", platform: eps[0].platform, capability: cap, parent: null, deliver: true, count: { total: n, per_parent: null, all: false } }, option: { endpoint: eps[0], params: { q: "x" }, cursor: null, parent: null, more: [], notCarried: [] }, mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: true };
        const plan = planner.assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], { stageKey: "items", rate: { unitPoints: unit, nounAr: listedCapabilities()[cap]!.nounAr }, settings: normalizeMissionPricingSettings(undefined), catalog } as any, catalog);
        expect(plan.price.maxChargePoints, `${key} x${n}`).toBe(microCeil);
      }
    }
  });
});

describe("P7: the lines", () => {
  const forms: Array<[number, string]> = [[1, "١ نقطة"], [2, "٢ من النقاط"], [3, "٣ نقاط"], [6, "٦ نقاط"], [10, "١٠ نقاط"], [11, "١١ نقطة"], [17947, "١٧٬٩٤٧ نقطة"], [5.5, "٥٫٥ نقطة"], [0.275, "٠٫٢٧٥ نقطة"], [0, "٠ نقطة"]];
  it.each(forms)("the unit follows the displayed value: %s -> %s", (v, expected) => { expect(pointsPhraseAr(v)).toBe(expected); });
  it("the three C0 lines are the Designer's words, with Arabic-Indic digits", () => {
    expect(pagePriceLineAr({ kind: "bound", n: 6, r: 5.5 })).toBe("أصغر طلب بحد أقصى ٦ نقاط (≈\u00A0٠٫٦\u00A0جنيه)، ثم ٥٫٥ نقطة (≈\u00A0٠٫٥٥\u00A0جنيه) للعنصر"); // DT-20261221-sunzu-ux: + the ≈ EGP after each points figure (display only)
    expect(pagePriceLineAr({ kind: "estimate", n: 178, r: 10.5 })).toBe("أصغر طلب حوالي ١٧٨ نقطة (≈\u00A0١٧٫٨\u00A0جنيه)، ثم حوالي ١٠٫٥ نقطة (≈\u00A0١٫١\u00A0جنيه) للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق");
    expect(pagePriceLineAr({ kind: "over_cap" })).toBe("أصغر طلب أكبر من حد الطلب الواحد");
    expect(PAGE_PRICE_OVER_CAP_AR).toBe("أصغر طلب أكبر من حد الطلب الواحد");
    expect(FINAL_PRICE_CLAUSE_AR).toBe("السعر النهائي يظهر في خطتك قبل أن توافق");
  });
  it("every page line of the live catalog passes the customer-text check, has no «صف» and no Latin letter; parser rows are unchanged", () => {
    const view = getSellableCatalogView(getLiveServicesCatalog(catalog));
    let wide = 0;
    for (const item of view.groups.flatMap((g) => g.items)) {
      const t = item.pricingUnitLabelAr;
      if (!item.pricingWide) { if (t?.startsWith("أصغر طلب بحد أقصى")) expect(t, "parser row").toMatch(/^أصغر طلب بحد أقصى [٠-٩٬]+ نقطة \(≈\u00A0[٠-٩٬٫]+\u00A0جنيه\)$/); continue; }
      wide++;
      expect(t, item.titleAr).toBeDefined();
      expect(checkCustomerText(t!).issues, t).toEqual([]);
      expect(t!, t).not.toMatch(/صف/);
      expect(t!, t).not.toMatch(/[A-Za-z0-9]/);
    }
    expect(wide).toBe(1001); // DT-20261229-RETIRED-41 CHANGED: the same 2 rows (1003 -> 1001). Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the wide-price rows (1006 -> 1003). Earlier: DT-20261219-treg-undercharge-sweep (rev 10, D-0651): +2 new getleadsio rows (acquisitions feed, colleagues/decision makers), now priced
  });
  it("390 px: a page price takes the card's full width above the button; the estimate's final-price clause is on its own line; a listed price keeps the row", () => {
    const base: SellableCapabilityItem = { id: "x", titleAr: "عنوان", summaryAr: "ملخص", outputColumnsAr: [], sampleQueryAr: "أريد" } as SellableCapabilityItem;
    const estimate = renderToStaticMarkup(createElement(CapabilityCard, { item: { ...base, pricingUnitLabelAr: pagePriceLineAr({ kind: "estimate", n: 178, r: 10.5 }), pricingWide: true } }));
    expect(estimate).toContain("flex-col items-stretch");
    expect(estimate).toContain('data-testid="page-price-x"');
    expect(estimate).toContain('<span class="block">أصغر طلب حوالي ١٧٨ نقطة (≈\u00A0١٧٫٨\u00A0جنيه)، ثم حوالي ١٠٫٥ نقطة (≈\u00A0١٫١\u00A0جنيه) للعنصر،</span>');
    expect(estimate).toContain('<span class="block">السعر النهائي يظهر في خطتك قبل أن توافق</span>');
    const bound = renderToStaticMarkup(createElement(CapabilityCard, { item: { ...base, pricingUnitLabelAr: pagePriceLineAr({ kind: "bound", n: 6, r: 5.5 }), pricingWide: true } }));
    expect(bound).toContain("flex-col items-stretch");
    expect(bound).toContain("أصغر طلب بحد أقصى ٦ نقاط (≈\u00A0٠٫٦\u00A0جنيه)، ثم ٥٫٥ نقطة (≈\u00A0٠٫٥٥\u00A0جنيه) للعنصر");
    const listed = renderToStaticMarkup(createElement(CapabilityCard, { item: { ...base, pricingUnitLabelAr: "٥ نقطة" } }));
    expect(listed).toContain("items-center justify-between");
    expect(listed).not.toContain("flex-col items-stretch");
  });
});

describe("P8: the digests", () => {
  it("names, explanations, groups, slugs, core flags and order of all 1014 rows are byte-identical to Part A (17053e03); only the price fields changed (cause: C1, D-0445)", () => {
    const all = getLiveServicesCatalog(catalog).sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => ({ sector: s.id, platform: p.slug, v }))));
    const strip = (r: (typeof all)[number]) => JSON.stringify([r.sector, r.platform, { ...r.v, startingUnitPoints: undefined, startingRequestPoints: undefined, pagePrice: undefined }]);
    expect(all.length).toBe(1011); // DT-20261229-RETIRED-41 CHANGED: the same 2 rows (1013 -> 1011); the old digest still holds with the withdrawals undone. Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the live catalog (1016 -> 1013). Earlier: DT-20261219-treg-undercharge-sweep (rev 10): +2 getleadsio rows (acquisitions feed, colleagues/decision makers) now priced; the 1014 earlier rows are byte-identical (checked against main bb6f1e7a)
    // DT-20261220-E3-claims (D-0672): the people enrich row (930fe28) carries the new name and explanation; every other row is byte-identical (proof: docs/diger-team/DT-20261220-E3-claims/proof/)
    const before = getLiveServicesCatalog(catalogWithoutRetired41()).sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => ({ sector: s.id, platform: p.slug, v }))));
    expect([before.length, sha(before.map(strip).join("\n"))]).toEqual([1013, "5978efa404d293077c82afd8cc01dc286e07090c615f5c24056d653e92493d5e"]);
    expect(sha(all.map(strip).join("\n"))).toBe("4b69f6fc272b2ccceebc16a4c3f3c9e570361d6500f9433d5d29c2e1eb083e50"); // DT-20261229-RETIRED-41 CHANGED (was 5978efa4…, asserted above). Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the digest (was c4dfa655…)
    // the price kinds of the 1016 rows: 1006 page prices (45 bound + 960 estimate + 1 over the limit), 6 listed, 4 parsers; DT-20261219-treg-undercharge-sweep (rev 10): 4 tinyfish web rows bound -> estimate, +2 new getleadsio rows
    const kinds = new Map<string, number>();
    for (const r of all) { const k = r.v.pagePrice ? r.v.pagePrice.kind : r.v.startingUnitPoints !== undefined ? "listed" : r.v.startingRequestPoints !== undefined ? "parser" : "none"; kinds.set(k, (kinds.get(k) ?? 0) + 1); }
    // O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): row ea02e17 bound -> estimate (6 / 5.5 -> 787 / 715 per item); no other row moved (row-by-row diff against main e7406ac3)
    expect(Object.fromEntries(kinds)).toEqual({ bound: 43, estimate: 957, over_cap: 1, listed: 6, parser: 4 }); // DT-20261229-RETIRED-41 CHANGED: the same 2 rows were estimate rows (959 -> 957). Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the estimate rows (962 -> 959); no other row moved. Earlier: OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): row be4e581 bound -> estimate (bound 44 -> 43, estimate 961 -> 962); no other row moved
  });
  it("C touches no price code: the page module reads the card's function and the shared names, and adds no formula of its own", () => {
    const src = readFileSync("src/lib/servicePagePrice.ts", "utf8");
    expect(src).toContain("priceMissionByCode");
    expect(src).not.toMatch(/unitPriceMicro|priceByRule|chargeAtUnit|reserveAtUnit/);
    expect(src).toContain('from "./treg/limitParamNames"');
    expect(src).not.toMatch(/\["limit", "count"|"max_results", "maxItems"/);
  });
  it("the price module is server only: no client file imports it", () => {
    for (const f of ["src/components/services/CapabilityCard.tsx", "src/components/mission/PlanEditor.tsx", "src/components/mission/AgentMissionCard.tsx", "src/lib/pointsPhraseAr.ts"]) {
      const imports = readFileSync(f, "utf8").split("\n").filter((l) => /^import /.test(l));
      for (const l of imports) {
        expect(l, f).not.toMatch(/servicePagePrice|liveServicesCatalog/);
        if (/servicesCatalogView/.test(l)) expect(l, `${f}: a type only`).toMatch(/^import type /);
      }
    }
  });
  it("rowPagePrice is deterministic on the live endpoints of a row (the same call twice)", () => {
    const [, eps] = nonListed[0];
    expect(rowPagePrice(eps, catalog)).toEqual(rowPagePrice(eps, catalog));
    expect(DEFAULT_MISSION_PRICING_SETTINGS).toBeDefined();
  });
});

// ------------------------------------------------------------------ C2: the card plan editor renders what the server returns
const stageView = (over: Partial<PlanEditorView["stages"][number]> = {}): PlanEditorView["stages"][number] => ({ key: "items", title_ar: "الأخبار", target: 20, columns: [], filters: [], paid_sources: { on: false, pending: false, label_ar: PAID_SOURCES_LABEL_AR }, ...over });
const editorView = (stages: PlanEditorView["stages"]): PlanEditorView => ({ max_rows: 5000, target_stage_key: stages[0].key, stages });

describe("C2: the paid sources switch on the card editor", () => {
  it("a stage on its free side starts off and turning it on sends paid_sources:true; a stage on its paid side starts on and turning it off sends false; nothing changed sends nothing", () => {
    const free = editorView([stageView()]);
    expect(initialState(free).paid).toEqual({ items: false });
    expect(editsFromState(free, initialState(free))).toEqual({});
    expect(editsFromState(free, { ...initialState(free), paid: { items: true } }).stages).toEqual([{ key: "items", paid_sources: true }]);
    const paid = editorView([stageView({ paid_sources: { on: true, pending: false, label_ar: PAID_SOURCES_LABEL_AR } })]);
    expect(initialState(paid).paid).toEqual({ items: true });
    expect(editsFromState(paid, { ...initialState(paid), paid: { items: false } }).stages).toEqual([{ key: "items", paid_sources: false }]);
  });
  it("a PENDING stage (runs paid, not confirmed) starts off: its one click is the affirmative confirmation, never a toggle-off", () => {
    const pending = editorView([stageView({ paid_sources: { on: true, pending: true, label_ar: PAID_SOURCES_LABEL_AR } })]);
    expect(initialState(pending).paid).toEqual({ items: false });
    expect(editsFromState(pending, initialState(pending))).toEqual({});
    expect(editsFromState(pending, { ...initialState(pending), paid: { items: true } }).stages).toEqual([{ key: "items", paid_sources: true }]);
  });
  it("only the stage's own switch is sent: two stages, one chosen", () => {
    const two = editorView([stageView({ key: "a" }), stageView({ key: "b", title_ar: "الثانية" })]);
    expect(editsFromState(two, { ...initialState(two), paid: { a: false, b: true } }).stages).toEqual([{ key: "b", paid_sources: true }]);
  });
  it("the switch shows the server's number as given («N نقطة بحد أقصى») and no number before the preview arrives", () => {
    const s = stageView();
    const none = renderToStaticMarkup(createElement(PaidSourcesSwitch, { stage: s, stageCount: 1, checked: false, preview: undefined, onChange: () => undefined }));
    expect(none).toContain(PAID_SOURCES_LABEL_AR);
    expect(none).not.toContain("بحد أقصى");
    const withPrice = renderToStaticMarkup(createElement(PaidSourcesSwitch, { stage: s, stageCount: 1, checked: false, preview: { on: false, pending: false, asks: true, overCap: false, maxChargePoints: 85, approvalVersion: null }, onChange: () => undefined }));
    expect(withPrice).toContain("٨٥ نقطة بحد أقصى");
    expect(withPrice).not.toContain("disabled");
  });
  it("over the one-request cap: the switch is disabled and says why (the typed over-cap, not a missing price)", () => {
    const html = renderToStaticMarkup(createElement(PaidSourcesSwitch, { stage: stageView(), stageCount: 1, checked: false, preview: { on: false, pending: false, asks: true, overCap: true, maxChargePoints: 30_000, approvalVersion: null }, onChange: () => undefined }));
    expect(html).toContain('disabled=""');
    expect(html).toContain(PAID_SOURCES_OVER_CAP_AR);
    expect(html).not.toContain("٣٠٬٠٠٠");
  });
  it("the editor view of a plan carries no price and no side choice: the card renders planEditorView() as it is", () => {
    const view = planEditorView({ stages: [{ key: "items", title_ar: "الأخبار", planned_rows: 20, columns: [], paid_sources: { on: false, free_only: { alternatives: [] }, with_paid: { alternatives: [] } } }] } as unknown as PricedPlan);
    expect(view.stages[0].paid_sources).toEqual({ on: false, pending: false, label_ar: PAID_SOURCES_LABEL_AR });
    expect(JSON.stringify(view)).not.toMatch(/price|points|maxCharge/i);
  });
});

// ------------------------------------------------------------------ C2/C3 on the real card
const cardPlan = (stageExtra: Record<string, unknown> = {}, planExtra: Record<string, unknown> = {}): any => {
  const stages = [{ key: "tweets", title_ar: "التغريدات", expected_rows: 120, columns: [{ key: "text", title_ar: "نص" }], filters: [], deliver: true, ...stageExtra }];
  return {
    summary_ar: "ستحصل على تغريدات.", notes_ar: [], stages, price: { unit_price_points: 5.5, reserve_points: 700, max_charge_points: 670, delivered_rows: 120 },
    edit: { max_rows: 5000, target_stage_key: "tweets", stages: [{ key: "tweets", title_ar: "التغريدات", target: 120, columns: [], filters: [], ...(stageExtra.paid_sources ? { paid_sources: stageExtra.paid_sources } : {}) }] },
    ...planExtra,
  };
};
const missionRow = (patch: Partial<MissionRowForCustomer>): MissionRowForCustomer => ({ id: "msn_a", status: "plan_ready", question_ar: null, plan_public: cardPlan(), reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: new Date().toISOString(), ...patch });
const body = (view: ReturnType<typeof customerMissionView>, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, ...props }));
const approveButton = (html: string) => html.match(/<button[^>]*data-testid="agent-approve"[^>]*>/)?.[0] ?? "";
const isDisabled = (tag: string) => / disabled=""/.test(tag);

describe("C2: approval waits for the stage's confirmation", () => {
  it("while a stage is pending the approve button is disabled (guest or not); with no pending stage it is enabled", () => {
    const pending = customerMissionView({ mission: missionRow({ plan_public: cardPlan({ paid_sources: { on: true, pending: true, label_ar: PAID_SOURCES_LABEL_AR } }) }), events: [] });
    expect(pending.phase).toBe("plan");
    expect(isDisabled(approveButton(body(pending)))).toBe(true);
    expect(approveButton(body(pending, { isGuest: true })), "a guest has no approve button (the sign-up link); the server refuses a pending plan after sign-up").toBe("");
    const given = customerMissionView({ mission: missionRow({ plan_public: cardPlan({ paid_sources: { on: true, pending: false, label_ar: PAID_SOURCES_LABEL_AR } }) }), events: [] });
    expect(isDisabled(approveButton(body(given)))).toBe(false);
    expect(approveButton(body(given))).toContain("agent-approve");
    const none = customerMissionView({ mission: missionRow({}), events: [] });
    expect(isDisabled(approveButton(body(none)))).toBe(false);
  });
});

describe("C3: a free-only mission that delivered short offers the paid sources", () => {
  const partial = (planExtra: Record<string, unknown>) => customerMissionView({
    mission: missionRow({ status: "completed", plan_public: { ...cardPlan(), quantity: { requested: 300, target: 120, stage_key: "tweets" }, ...planExtra }, delivered_units: 60, charged_points: 330, reserved_points: 700 }), events: [],
  });
  it("one line and a prefill button (it prefills the request; no money path). The BUTTON needs a safe draft (stored request parts); an old plan keeps the line but has no paid-sources button (mission-progress-3 amendment 1)", () => {
    const view = partial({ free_only: true, request_parts_ar: ["إكس", "لقاح"] });
    expect(view.phase).toBe("partial");
    expect(view.freeOnlyShort).toBe(true);
    const html = body(view, { onRetry: () => undefined, onFreeShortRetry: () => undefined });
    expect(html).toContain('data-testid="agent-free-short"');
    expect(html).toContain(FREE_SHORT_LINE_AR);
    expect(html).toContain(FREE_SHORT_BUTTON_AR);
    for (const t of [FREE_SHORT_LINE_AR, FREE_SHORT_BUTTON_AR]) { expect(checkCustomerText(t).issues, t).toEqual([]); expect(t).not.toMatch(/صف|[0-9٠-٩]/); }
    const noParts = body(partial({ free_only: true }), { onRetry: () => undefined });
    expect(noParts).toContain(FREE_SHORT_LINE_AR);
    expect(noParts).not.toContain(FREE_SHORT_BUTTON_AR);
  });
  it("a partial delivery of any other mission has no such offer; the existing retry button stays", () => {
    const view = partial({});
    expect(view.freeOnlyShort).toBeUndefined();
    const html = body(view, { onRetry: () => undefined });
    expect(html).not.toContain("agent-free-short");
    expect(html).toContain('data-testid="agent-retry-partial"');
  });
  it("the stored plan's free_only mark is set by code from providerFree and a stage on its free side: the real planner's split plan has it; switching the paid sources on removes it", () => {
    // DT-20261219-treg-undercharge-sweep: tinyfish is priced at rev 10, so the free/paid pair is chosen from the catalog data (a documented-free search and its cheapest paid sibling)
    const PAIR = freeRoutePair(catalog);
    const params = sampleParams(PAIR.free, "ذكاء اصطناعي");
    const opt = (e: CatalogEndpoint) => ({ endpoint: e, params, cursor: null, parent: null, more: [], notCarried: [] });
    const b: any = {
      step: { key: "items", title_ar: "العناصر", platform: PAIR.free.platform, capability: PAIR.free.capability, parent: null, deliver: true, count: { total: 2, per_parent: null, all: false } },
      option: opt(PAIR.free), mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: true,
      sample: { rowsPerPage: 10, chargedUsd: 0, checkedParams: params },
      alternates: [{ option: opt(PAIR.paid), mapCode: "return []", rowsPerPage: 10, sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: params } }],
    };
    const plan = planner.assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], undefined, catalog);
    expect(plan.price.providerFree).toBe(true);
    expect(plan.stages[0].paid_sources?.on).toBe(false);
    expect((customerPlanView(plan) as any).free_only).toBe(true);
    const r = applyPlanEdits(plan, { stages: [{ key: "items", paid_sources: true }] });
    if (!r.ok) throw new Error(r.errorAr);
    expect((customerPlanView(r.plan) as any).free_only).toBeUndefined();
    // a split stage on its free side in a plan that is NOT provider-free (another stage costs the provider) does not carry the mark
    expect((customerPlanView({ ...plan, price: { ...plan.price, providerFree: undefined } }) as any).free_only).toBeUndefined();
  });
  it("prefills ONLY the remaining items (requested - delivered) in Arabic-Indic digits with paid sources requested, built from the stored counts (mission-progress-3: no replace inside the text); delivered >= requested hides the offer", () => {
    const draft = partial({ free_only: true, request_parts_ar: ["إكس"] }).freeShortDraftAr as string;
    expect(draft).toContain("٢٤٠");
    expect(draft).not.toContain("٣٠٠");
    expect(draft).toContain("بمصادر مدفوعة");
    const full = customerMissionView({
      mission: missionRow({ status: "completed", plan_public: { ...cardPlan(), free_only: true }, delivered_units: 120, charged_points: 660, reserved_points: 700 }), events: [],
    });
    expect(full.freeOnlyShort).toBeUndefined();
    expect(body(full, { onRetry: () => undefined })).not.toContain("agent-free-short");
    const cardSrc = readFileSync("src/components/mission/AgentMissionCard.tsx", "utf8");
    expect(cardSrc).toContain("onEdit?.(v.freeShortDraftAr as string)");
    expect(cardSrc).toContain("onClick={onFreeShortRetry}");
    expect(cardSrc).not.toContain("onClick={onFreeShortRetry ?? onRetry}");
  });
});
