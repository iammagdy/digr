import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assemblePlan } from "../agent/src/llmPlanner/planner";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { CATALOG_PRICE_REV, loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { catalogWithoutRev20, R20_CHANGED, R20_IDS, R20_OLD } from "./helpers/rev20";

/**
 * DT-20270101-PRICE-REV20 (Tier A, catalog revision 20): the provider halved the published price of its 26 PredictLeads tools (TREG public pages, read 2027-01-01, checked 2026-12-31).
 * Every price and point below is a literal. No network, no provider, no model, no money.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const before = catalogWithoutRev20();
const usd = (from: TregCatalog, id: string) => unitCost(from.byId.get(id)!, from)!.usd;
const JOBS = "treg.companies.jobs.search";
const NEWS = "treg.companies.news";
const SIMILAR = "treg.companies.similar";
const PL = "predictleads.";

/** [tool, price before, price now], USD per call or per record. */
const PRICES: ReadonlyArray<readonly [string, number, number]> = [
  ...["companies.connections", "companies.discover", "companies.enrich", "companies.financing_events", "companies.github_repositories", "companies.job_openings", "companies.news_events", "companies.products",
    "companies.sec_filings", "companies.similar", "companies.technology_detections", "companies.website_evolution", "financing.discover", "jobs.detail", "jobs.discover", "news.detail", "news.discover",
    "portfolio_companies", "products.detail", "products.discover", "sec_filings.detail", "startup_platform_posts", "technologies.detection_detail", "technologies.users"].map((name) => [`${PL}${name}`, 0.04, 0.02] as const),
  [`${PL}technologies.detail`, 0.12, 0.06],
  [`${PL}technologies.list`, 0.12, 0.06],
];

describe("R1: the data", () => {
  it("revision 20, 971 entries, the sha pin matches the bytes on disk, and exactly the 26 ids carry sinceRev 20", () => {
    const bytes = readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"));
    const file = JSON.parse(bytes.toString("utf8")) as { revision: number; entries: { id: string; sinceRev?: number }[] };
    expect([CATALOG_PRICE_REV, file.revision, file.entries.length]).toEqual([20, 20, 971]);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(file.entries.filter((e) => e.sinceRev === 20).map((e) => e.id)).toEqual([...R20_IDS]);
    expect(R20_IDS).toEqual(PRICES.map((x) => x[0]).sort());
  });

  it.each(PRICES)("%s: %f before, %f now", (id, was, now) => {
    expect([usd(before, id), usd(catalog, id)]).toEqual([was, now]);
  });

  it("no other tool's stored cost moved", () => {
    const moved = new Set(R20_IDS);
    const rest = (from: TregCatalog) => from.endpoints.filter((e) => !moved.has(e.id)).map((e) => [e.id, e.cost]);
    expect(rest(catalog)).toEqual(rest(before));
  });

  it.each([...R20_CHANGED])("%s: unit and bill rules are the old entry's", (id) => {
    const entry = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"), "utf8")).entries.find((e: { id: string }) => e.id === id);
    const { usd: _now, ...rules } = entry.now;
    const { usd: _was, ...old } = R20_OLD[id].now as Record<string, unknown>;
    expect(rules).toEqual(old);
  });
});

describe("R2: routed prices are the dearest source", () => {
  it.each([[JOBS, 0.04, 0.025], [NEWS, 0.04, 0.02], [SIMILAR, 0.049, 0.049]] as const)("%s: %f before, %f now", (id, was, now) => {
    expect([usd(before, id), usd(catalog, id)]).toEqual([was, now]);
  });

  it("no other routed price moved", () => {
    const rest = (from: TregCatalog) => from.endpoints.filter((e) => e.kind === "routed" && e.id !== JOBS && e.id !== NEWS).map((e) => [e.id, unitCost(e, from)]);
    expect(rest(catalog)).toEqual(rest(before));
  });
});

/** A fresh one-step card of this tool at `rows`, the sample a page of `rpp` rows charged at the catalog rate (the helper of tests/dt-20261230-treg-drift-rev19.test.ts). */
const card = (from: TregCatalog, id: string, rows: number, rpp: number): [number, number] => {
  const e: CatalogEndpoint = from.byId.get(id)!;
  const uc = unitCost(e, from)!;
  const params = { q: "test" };
  const built = {
    step: { key: "items", title_ar: "العناصر", platform: e.platform, capability: e.capability?.trim() ? e.capability : `${e.platform}.other`, parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
    option: { endpoint: e, params, cursor: null, parent: null, more: [], notCarried: [] },
    mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: rpp, callIds: ["call_0001"], hasMore: rows > rpp,
    sample: { rowsPerPage: rpp, chargedUsd: uc.unit === "call" ? uc.usd : uc.usd * rpp, checkedParams: params },
  };
  const { price } = assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [built.step] } as never, [built as never], [], undefined, [], undefined, from);
  return [price.maxChargePoints, price.reservePoints];
};

describe("R3: the customer card, [charged at most, held] in points, at 1, 10 and 100 rows", () => {
  it.each([
    [`${PL}companies.enrich`, [[358, 412], [2932, 3372], [28672, 32973]], [[215, 247], [1502, 1727], [14372, 16528]]],
    [`${PL}companies.discover`, [[2932, 3372], [2932, 3372], [28672, 32973]], [[1502, 1727], [1502, 1727], [14372, 16528]]],
    [`${PL}technologies.detail`, [[930, 1069], [8652, 9950], [85872, 98753]], [[501, 576], [4362, 5016], [42972, 49418]]],
    [`${PL}technologies.list`, [[8652, 9950], [8652, 9950], [85872, 98753]], [[4362, 5016], [4362, 5016], [42972, 49418]]],
    [JOBS, [[358, 412], [358, 412], [2932, 3372]], [[251, 288], [251, 288], [1859, 2138]]],
    [NEWS, [[358, 412], [358, 412], [2932, 3372]], [[215, 247], [215, 247], [1502, 1727]]],
  ] as const)("%s", (id, was, now) => {
    const shapes = [[1, 1], [10, 10], [100, 10]] as const;
    // the one-record tools (a company, a technology) need one call per row, so their page is 1 row
    const one = id === `${PL}companies.enrich` || id === `${PL}technologies.detail`;
    const at = (from: TregCatalog) => shapes.map(([rows, rpp]) => card(from, id, rows, one ? 1 : rpp));
    expect([at(before), at(catalog)]).toEqual([was, now]);
  });

  it("no number goes up on any of the 26 tools or the 2 routed ones", () => {
    const up: string[] = [];
    for (const id of [...R20_IDS, JOBS, NEWS]) for (const [rows, rpp] of [[1, 1], [10, 1], [100, 1], [10, 10], [100, 10], [100, 100]] as const) {
      const was = card(before, id, rows, rpp);
      const now = card(catalog, id, rows, rpp);
      if (now[0] > was[0] || now[1] > was[1]) up.push(`${id} ${rows}/${rpp}`);
    }
    expect(up).toEqual([]);
  });
});

describe("R4: an unapproved card made under revision 19 is priced again", () => {
  const stage = (id: string): PricedStage => ({ key: "items", title_ar: "العناصر", endpoint_id: id, parent_key: null, expected_rows: 5, planned_rows: 5, measured_cost_per_row_usd: 0.01, measured_from_calls: [], deliver: true, columns: [], sample_rows: [] }) as unknown as PricedStage;
  const at = (id: string, revision: number): PricedPlan => {
    const stages = [stage(id)];
    return { summary_ar: "خطة", stages, price: { ...priceMissionByCode(stagePriceInputs(stages)), pricedUnder: revision } } as PricedPlan;
  };
  it.each([...R20_IDS, JOBS, NEWS])("%s: re-quoted from revision 19, not from revision 20", (id) => {
    expect([planNeedsRequote(at(id, 19), catalog), planNeedsRequote(at(id, 20), catalog)]).toEqual([true, false]);
  });

  it("treg.companies.similar keeps its price, so its revision-19 card stands", () => {
    expect(planNeedsRequote(at(SIMILAR, 19), catalog)).toBe(false);
  });
});
