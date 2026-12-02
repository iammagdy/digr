import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { stageIsPeopleByCatalog, unaskedChildKeys, type ToolContext } from "../agent/src/tools";

const catalog = loadTregCatalog();

const baseCtx = (over: Partial<Pick<ToolContext, "plannerUnderstanding" | "sizeAsk" | "sizeCount" | "catalog">> = {}): Pick<ToolContext, "plannerUnderstanding" | "sizeAsk" | "sizeCount" | "catalog"> => ({
  catalog,
  sizeAsk: { min: 51, max: 200, quote: "من ٥١ لـ٢٠٠ موظف" },
  plannerUnderstanding: {
    decision: "plan",
    summary_ar: "شركات برمجيات",
    steps: [{ key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", deliver: true }],
    people_of_companies: { asked: false },
  } as any,
  ...over,
});

describe("DT-20261202-size-next3 (2, D-0389): unaskedChildKeys + B1c", () => {
  it("U1: size context + understanding [companies.search root] + stages [companies (deliver), glassdoor reviews child] → {'extra'}", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "crawl4ai.glassdoor.company.reviews", parent_key: "companies", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx(), stages)).toEqual(new Set(["extra"]));
  });

  it("U2: no size context (no sizeAsk/sizeCount) → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "crawl4ai.glassdoor.company.reviews", parent_key: "companies", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx({ sizeAsk: undefined, sizeCount: undefined }), stages)).toEqual(new Set());
  });

  it("U3: the understanding has a child step (glassdoor.company.reviews, parent companies) → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "predictleads.companies.news_events", parent_key: "companies", deliver: true },
    ];
    const ctx = baseCtx({
      plannerUnderstanding: {
        decision: "plan",
        summary_ar: "تقييمات",
        steps: [
          { key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", deliver: true },
          { key: "reviews", title_ar: "تقييمات", platform: "glassdoor", capability: "glassdoor.company.reviews", parent: "companies", deliver: true },
        ],
        people_of_companies: { asked: false },
      } as any,
    });
    expect(unaskedChildKeys(ctx, stages)).toEqual(new Set());
  });

  it("U4: people asked → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "crawl4ai.glassdoor.company.reviews", parent_key: "companies", deliver: true },
    ];
    const ctx = baseCtx({
      plannerUnderstanding: {
        decision: "plan",
        summary_ar: "شركات ومديرين",
        steps: [{ key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", deliver: true }],
        people_of_companies: { asked: true },
      } as any,
    });
    expect(unaskedChildKeys(ctx, stages)).toEqual(new Set());
  });

  it("U5: a people child (blitzapi.people.employee-finder) → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "people", endpoint_id: "blitzapi.people.employee-finder", parent_key: "companies", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx(), stages)).toEqual(new Set());
  });

  it("U6: parent deliver:false → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: false },
      { key: "extra", endpoint_id: "crawl4ai.glassdoor.company.reviews", parent_key: "companies", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx(), stages)).toEqual(new Set());
  });

  it("U7: the child capability equals an understood step capability → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "aiark.companies.search", parent_key: "companies", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx(), stages)).toEqual(new Set());
  });

  it("U8: a grandchild of a dropped child is dropped too", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "crawl4ai.glassdoor.company.reviews", parent_key: "companies", deliver: true },
      { key: "grand", endpoint_id: "contextdev.parse.google-maps-reviews", parent_key: "extra", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx(), stages)).toEqual(new Set(["extra", "grand"]));
  });

  it("U9: an unknown endpoint id → empty set", () => {
    const stages = [
      { key: "companies", endpoint_id: "aiark.companies.search", parent_key: null, deliver: true },
      { key: "extra", endpoint_id: "unknown.provider.endpoint", parent_key: "companies", deliver: true },
    ];
    expect(unaskedChildKeys(baseCtx(), stages)).toEqual(new Set());
  });

  it("B1c: people-platform endpoint whose capability is not in PEOPLE_OF_COMPANY_CAPABILITIES (pdl.people.enrich) → people", () => {
    expect(catalog.byId.get("pdl.people.enrich")).toBeTruthy();
    expect(stageIsPeopleByCatalog(catalog, "pdl.people.enrich")).toBe(true);
  });
});
