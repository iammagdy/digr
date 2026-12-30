import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = ""; });
import { assemblePlan } from "../agent/src/llmPlanner/planner";
import { CATALOG_PRICE_REV, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { costFollowsRows, unitCost } from "../src/lib/modelPlanner/pricing";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { buildPriceSync, type PriceObservation } from "../src/lib/treg/priceSync";
import type { PriceSyncFile } from "../src/lib/treg/priceSyncFile";
import priceSync from "../data/treg/price_sync.json";
import { affordableVersionOf } from "../src/lib/agentMission/overLimit";
import { planB2BByCode } from "../src/lib/agentMission/stage3/b2bPlan";
import { companyPhoneSourcesOf, validatorSourcesOf, verifierSourcesOf, type FinderKind } from "../src/lib/agentMission/contactFinders";
import type { PricedPlan } from "../src/lib/agentMission/plan";
vi.stubGlobal("fetch", () => { throw new Error("no fetch"); });

/**
 * DT-20261230-edit-count-price: an edit to N prices exactly like a fresh card at N (unit, maximum, reserve, provider cost), up and down, and is refused exactly when the fresh card is refused, for EVERY sellable tool of the catalog
 * (the same measured page on both sides). No provider, no model, no id in the rule.
 */
const catalog = loadTregCatalog();
const pageRows = (e: CatalogEndpoint): number => {
  const input = (e.inputs ?? []).find((i) => LIMIT_PARAM_NAMES.includes(i.name)) as { default?: unknown; maximum?: number } | undefined;
  const d = input ? Number(input.default) : NaN;
  const n = Number.isFinite(d) && d > 0 ? d : 10;
  return Math.max(1, Math.floor(input?.maximum ? Math.min(n, input.maximum) : n));
};
/** A fresh model-planned card of one stage of this tool at `rows`, the sample a page of `rpp` rows charged at the catalog rate. */
const fresh = (e: CatalogEndpoint, rows: number, rpp: number): PricedPlan => {
  const uc = unitCost(e, catalog);
  const chargedUsd = uc ? (uc.unit === "call" ? uc.usd : uc.usd * rpp) : 0;
  const params = { q: "test" };
  const built = {
    step: { key: "items", title_ar: "العناصر", platform: e.platform, capability: e.capability?.trim() ? e.capability : `${e.platform}.other`, parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
    option: { endpoint: e, params, cursor: null, parent: null, more: [], notCarried: [] },
    mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: rpp, callIds: ["call_0001"], hasMore: rows > rpp,
    sample: { rowsPerPage: rpp, chargedUsd, checkedParams: params },
  };
  return assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [built.step] } as never, [built as never], [], undefined, [], undefined, catalog);
};
const card = (p: PricedPlan) => [p.price.unitPricePoints, p.price.maxChargePoints, p.price.reservePoints, p.price.totalCostUsd.toFixed(12), p.stages[0].planned_rows];
const tool = (id: string): CatalogEndpoint => catalog.byId.get(id)!;
const edit = (plan: PricedPlan, count: number) => applyPlanEdits(plan, { count }, { catalog });
/** A card as it was saved before this change: no stored price basis. */
const saved = (plan: PricedPlan): PricedPlan => ({ ...plan, stages: plan.stages.map(({ quote_floor: _old, ...s }) => s) });
const REPLAN = "حدّثنا حساب السعر بعد تجهيز هذه الخطة، فلا يمكن تغيير العدد فيها. يمكنك اعتمادها كما هي، أو الضغط على «اكتب الطلب من جديد» وإرساله بالعدد الذي تريده.";

describe("every sellable tool: an edit to N is a fresh card at N", () => {
  it("edits 1>10, 1>100, 10>1 and page>1 over the whole catalog", () => {
    const bad: string[] = [];
    let built = 0;
    for (const e of catalog.endpoints) {
      const page = pageRows(e);
      const rpp = Math.min(10, page);
      try { fresh(e, 1, rpp); } catch (error) { if (String(error).includes("unpriceable endpoint")) continue; throw error; }
      built += 1;
      for (const [from, to] of [[1, 10], [1, 100], [10, 1], [page, 1]]) {
        if (from === to) continue;
        const want = fresh(e, to, rpp);
        const got = edit(fresh(e, from, rpp), to);
        const same = want.price.overCap === true
          ? !got.ok && got.code === "over_cap"
          : got.ok && JSON.stringify(card(got.plan)) === JSON.stringify(card(want));
        if (!same) bad.push(`${e.id} ${from}>${to}`);
      }
    }
    expect([catalog.endpoints.length, built]).toEqual([3281, 3029]);
    expect({ failing: bad.length, tools: new Set(bad.map((x) => x.split(" ")[0])).size, first: bad.slice(0, 10) }).toEqual({ failing: 0, tools: 0, first: [] });
  }, 600_000);
});

describe("the other callers of the edit: the cut to the balance", () => {
  // a sample page of 100 rows: below 100 rows one call is still paid, so a smaller card never costs less than that call
  it.each(["sumble.technologies.lookup", "apify.linkedin.search.jobs", "blitzapi.jobs.search", "hunter.companies.emails"])("%s: the smaller card costs what a fresh card at that count costs; none is offered only when a fresh 1-row card is over the balance too", (id) => {
    const e = tool(id);
    const full = fresh(e, 500, 100);
    const limit = Math.floor(full.price.reservePoints / 8);
    const cut = affordableVersionOf(full, limit);
    if (cut) expect(card(cut.plan)).toEqual(card(fresh(e, cut.count, 100)));
    else expect(fresh(e, 1, 100).price.reservePoints).toBeGreaterThan(limit);
  });
});

describe("a card saved before the change is planned again, never guessed", () => {
  it.each(["sumble.technologies.lookup", "apify.linkedin.search.jobs", "blitzapi.jobs.search", "limadata.companies.search", "limadata.people.employees.search", "limadata.people.search", "crawl4ai.web.crawl", "anyapi.web.crawl", "tomba.companies.search.reveal"])("%s: a count edit is refused", (id) => {
    expect(edit(saved(fresh(tool(id), 1, 10)), 10)).toEqual({ ok: false, errorAr: REPLAN });
  });
  it("an edit that moves no count keeps the stored cost", () => {
    const before = saved(fresh(tool("sumble.technologies.lookup"), 10, 10));
    const after = edit(before, 10);
    expect(after.ok && after.plan.stages[0].measured_cost_per_row_usd).toBe(before.stages[0].measured_cost_per_row_usd);
  });
  it("a tool whose price does not follow the count is still edited (the price is the fresh one)", () => {
    const e = tool("brightdata.x.x-posts");
    const after = edit(saved(fresh(e, 1, 10)), 100);
    expect(after.ok && card(after.plan)).toEqual(card(fresh(e, 100, 10)));
  });
  it("the code-built companies and people card (no model mark, constant cost per row) is still edited", () => {
    const allowed = () => true;
    const aids = (kind: FinderKind) => (kind === "email" ? { verifiers: verifierSourcesOf(catalog, allowed) } : { validators: validatorSourcesOf(catalog, allowed), company_phone: companyPhoneSourcesOf(catalog, allowed) });
    const made = planB2BByCode({ requestText: "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا، ومعاهم صناع القرار", catalog, isAllowed: allowed, aids, counts: { companies: 10, per_company: 3 } });
    if (!made.ok) throw new Error(made.reason);
    const after = edit(made.plan, 60);
    expect(after.ok && after.plan.stages[1].measured_cost_per_row_usd).toBe(made.plan.stages[1].measured_cost_per_row_usd);
  });
});

describe("a re-synced price keeps the declared floor mark", () => {
  it("brightdata.x.x-posts at a new price still carries quote_floor", () => {
    const id = "brightdata.x.x-posts";
    const baseline = loadTregPriceBaseline();
    const ours = baseline.byId.get(id)!;
    const entries = (priceSync as unknown as PriceSyncFile).entries;
    expect(entries.find((e) => e.id === id)!.now).toMatchObject({ usd: 0.0015, quote_floor: true });
    const usd = 0.00165;
    // TREG's page for the tool: the snapshot's own billing basis and inputs, only the price moved
    const input: Record<string, Record<string, unknown>> = {};
    for (const f of ours.inputs) {
      const group = f.in === "path" || f.in === "params" ? "pathParams" : String(f.in);
      (input[group] ??= {})[f.name] = { min: f.minimum, max: f.maximum, default: f.default, enum: f.enum, note: f.note };
    }
    const observed: PriceObservation = { kind: "live", endpoint: { id, cost: { ...ours.cost, usd }, input } } as PriceObservation;
    const made = buildPriceSync(baseline, { revision: CATALOG_PRICE_REV, entries }, new Map([[id, observed]]), PINNED_PRICE_IDS, "2027-01-04");
    expect(made.rows.map((r) => r.state)).toEqual(["applied"]);
    expect(made.file.entries.find((e) => e.id === id)!.now).toMatchObject({ usd, quote_floor: true });
  });
});

describe("the smaller version keeps the stored cost", () => {
  // Gate 1 P2-1: `smallerVersionOf` (compiled Facebook, Instagram and YouTube posts and comments) changes rows without recosting, which is right only while no tool there has a cost that follows the count
  it("no Facebook, Instagram or YouTube tool has a cost that follows the count", () => {
    const there = catalog.endpoints.filter((e) => ["facebook", "instagram", "youtube"].includes(e.platform));
    const following = there.filter((e) => { const uc = unitCost(e, catalog); return uc !== null && costFollowsRows(e, uc); }).map((e) => e.id);
    expect(there.length).toBeGreaterThan(0);
    expect(following, "`withCommentsPerPost` must then recost through `stageQuoteFloorCostUsd`").toEqual([]);
  });
});
