import { describe, expect, it } from "vitest";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { capabilityOf, usableEndpoint, describeForModel, JOB_ONE_CALL_NOTE, peopleOfCompanyHint, platformIndex, sitePagesCapabilitiesOf, sitePagesHint, candidatesFor, callUsdOf } from "../agent/src/llmPlanner/catalogView";
import { assemblePlan, understandRequest, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { UNDERSTAND_SYSTEM } from "../agent/src/llmPlanner/prompts";
import endpointMetadataOverlay from "../data/treg/endpoint_metadata_overlay.json";
import { NOT_ADMIN } from "./helpers/agentHarness";

/**
 * DT-20261209-crawl-routing (O14/O15, CTO design check OK): a clear «N pages of this site» request reached a web search or a one-link fetch, never the site-crawl capability, because the planner read only bare
 * capability names. F1: a SITE PAGES hint derived from the catalog's STRUCTURE (a job-only tool with a page count and a required http(s)-link input). F2: the model reads a job-only tool as ONE call. F3: its noun is «صفحة».
 */
const catalog = loadTregCatalog();
const CRAWL = "crawl4ai.web.crawl";

/** The same catalog with one endpoint changed (a fresh object, so every per-catalog cache is rebuilt). */
function withEndpoint(id: string, change: (e: CatalogEndpoint) => CatalogEndpoint): TregCatalog {
  const endpoints = catalog.endpoints.map((e) => (e.id === id ? change(structuredClone(e)) : e));
  return { ...catalog, endpoints, byId: new Map(endpoints.map((e) => [e.id, e])) };
}
const noSize = withEndpoint(CRAWL, (e) => { delete (e.async_config as Record<string, unknown>).size; return e; });
const noLinkExample = withEndpoint(CRAWL, (e) => ({ ...e, inputs: e.inputs.map((i) => (i.name === "url" ? { ...i, example: "docs page" } : i)) }));
const notRequired = withEndpoint(CRAWL, (e) => ({ ...e, inputs: e.inputs.map((i) => (i.name === "url" ? { ...i, required: false } : i)) }));

/** The UNDERSTAND system prompt exactly as main built it (planner.ts:827 before this task). */
const mainSystem = (c: TregCatalog) => `${UNDERSTAND_SYSTEM}\n\nCATALOG INDEX (platform: capability(number of tools), …):\n${platformIndex(c, null, false, [])}${peopleOfCompanyHint(c, null) ? `\n\n${peopleOfCompanyHint(c, null)}` : ""}`;
async function systemOf(c: TregCatalog): Promise<string> {
  let seen = "";
  const model: PlannerModel = async ({ system }) => { seen = system; return null; };
  await understandRequest({ words: ["اسحب ٣ صفحات من https://books.toscrape.com"], request: "" }, { model, catalog: c, access: null, today: "2026-12-09" });
  return seen;
}

describe("M1 F1: the site-pages capabilities come from the catalog's structure only", () => {
  it("the real catalog: web.crawl, its page-count input and its one-shot size", () => {
    expect(sitePagesCapabilitiesOf(catalog, null)).toEqual([{ capability: "web.crawl", countInput: "max_pages", max: 25 }]);
    expect(sitePagesHint(catalog, null)).toContain("web.crawl (up to 25 pages in one request)");
  });
  it.each([["no page count (async_config.size removed)", noSize], ["the link input's example is not an http(s) link", noLinkExample], ["the link input is not required", notRequired]])("fail-first: %s -> no capability, empty hint", (_name, c) => {
    expect(sitePagesCapabilitiesOf(c, null)).toEqual([]);
    expect(sitePagesHint(c, null)).toBe("");
  });
  it("the other job-only tools (no page count) never enter the hint", () => {
    expect(sitePagesHint(catalog, null)).not.toMatch(/ai-search|tiktok-shop/);
  });
  it("the hint names no provider and no customer word (only the capability the catalog gives)", () => {
    const hint = sitePagesHint(catalog, null);
    for (const p of new Set(catalog.endpoints.map((e) => e.provider))) expect(hint.toLowerCase().includes(`${p.toLowerCase()}.`), p).toBe(false);
    expect(hint).not.toMatch(/[؀-ۿ]/);
  });
});

describe("M2 F1 in UNDERSTAND: added only when non-empty; otherwise byte-identical to main", () => {
  it("no site-pages capability -> the system prompt is exactly main's", async () => {
    expect(await systemOf(noSize)).toBe(mainSystem(noSize));
  });
  it("with the real catalog -> main's prompt + one blank line + the hint, nothing else", async () => {
    expect(await systemOf(catalog)).toBe(`${mainSystem(catalog)}\n\n${sitePagesHint(catalog, null)}`);
  });
});

describe("M3 F2: the model reads a job-only tool as ONE call; every other tool exactly as before", () => {
  it("crawl4ai.web.crawl: runs_as_one_call, the note, the page-count input; no is_async", () => {
    const d = describeForModel(catalog.byId.get(CRAWL)!, catalog);
    expect(d.is_async).toBeUndefined();
    expect(d).toMatchObject({ runs_as_one_call: true, one_call_note: JOB_ONE_CALL_NOTE, count_input: "max_pages", count_max: 25 });
  });
  it("a job-only tool without a page count: one call, no count fields", () => {
    const d = describeForModel(catalog.byId.get("crawl4ai.ai-search.chatgpt.scrape")!, catalog);
    expect(d).toMatchObject({ runs_as_one_call: true });
    expect(d.count_input).toBeUndefined();
  });
  it("counter: a non-job async tool still reads is_async and nothing new; a sync tool gets no new key", () => {
    const asyncOther = catalog.endpoints.find((e) => (e.async_config as { poll?: { endpoint?: string }; job_only?: boolean } | null)?.poll?.endpoint && (e.async_config as { job_only?: boolean }).job_only !== true)!;
    expect(asyncOther).toBeDefined();
    const a = describeForModel(asyncOther, catalog);
    expect(a.is_async).toBe(true);
    expect(Object.keys(a)).not.toEqual(expect.arrayContaining(["runs_as_one_call"]));
    const s = describeForModel(catalog.byId.get("tinyfish.web.fetch")!, catalog);
    expect(Object.keys(s).sort()).toEqual(["capability", "cost_unit", "id", "inputs", "item_fields", "measured", "paging_inputs", "usd_per_call", "what"]);
  });
});

describe("M5 the site-crawl candidates: the job-only crawl is offered and is the cheapest per page", () => {
  it("candidatesFor(web, web.crawl) holds crawl4ai.web.crawl, at the lowest price of the list", () => {
    const list = candidatesFor(catalog, NOT_ADMIN, "web", "web.crawl", 8);
    expect(list.map((e) => e.id)).toContain(CRAWL);
    const mine = callUsdOf(catalog.byId.get(CRAWL)!, catalog);
    for (const e of list) expect(mine, e.id).toBeLessThanOrEqual(callUsdOf(e, catalog));
  });
});

describe("F3 + price: the page noun, and the D-0530 card price unchanged", () => {
  it("the noun of crawl4ai.web.crawl is «صفحة» (data only)", () => {
    expect((endpointMetadataOverlay as Record<string, { item_noun_ar?: { singular?: string; plural?: string } }>)[CRAWL]?.item_noun_ar).toMatchObject({ singular: "صفحة", plural: "صفحات" });
  });
  // DT-20261218-treg-price-holds (revision 7, D-0649): the crawl's 0.0019 USD minimum per call is a quote floor, so the 3-page card rose 27.408334/95/83 -> 28.361667/98/86
  it("D-0530: a built web.crawl card of 3 pages is unit 28.361667 / hold 98 / max 86 (the crawl minimum + the model cost)", () => {
    const crawl = catalog.byId.get(CRAWL)!;
    const b = {
      step: { key: "pages", title_ar: "صفحات الموقع", platform: crawl.platform, capability: crawl.capability, parent: null, deliver: true, count: { total: 3, per_parent: null, all: false } },
      option: { endpoint: crawl, params: { url: "https://a.example" }, cursor: null, parent: null, more: [], notCarried: [] },
      mapCode: "return []", columns: [{ key: "url", title_ar: "الرابط" }], carryKeys: [], sampleRows: [{ url: "https://a.example/p0" }],
      rowsPerPage: 3, callIds: ["call_pages"], hasMore: false, sample: { rowsPerPage: 3, chargedUsd: 0.001, checkedParams: { url: "https://a.example" } },
    } as never;
    const p = assemblePlan({ understanding_ar: "صفحات موقع", assumptions_ar: [], steps: [(b as { step: unknown }).step] } as never, [b], [], undefined, [], undefined, catalog);
    expect([p.price.unitPricePoints, p.price.reservePoints, p.price.maxChargePoints]).toEqual([28.361667, 98, 86]);
  });
});

describe("M6 F4 (the live cause): a sourced site-crawl step is offered its own tools; every other list is unchanged", () => {
  it("web.crawl with a source link: all 8 site-crawl tools, crawl4ai.web.crawl among them (main: 0 of them, web searches and fetches only)", () => {
    const ids = candidatesFor(catalog, null, "web", "web.crawl", 8, { hasSource: true }).map((e) => e.id);
    expect(ids).toHaveLength(8);
    expect(ids).toContain(CRAWL);
    for (const id of ids) expect(capabilityOf(catalog.byId.get(id)!), id).toBe("web.crawl");
  });
  it("fail-first: with no site-pages capability in the catalog the general rule gives >= 6 web.crawl tools without crawl4ai (F4 pinned)", () => {
    const ids = candidatesFor(noSize, null, "web", "web.crawl", 8, { hasSource: true }).map((e) => e.id);
    const crawlIds = ids.filter((id) => capabilityOf(noSize.byId.get(id)!) === "web.crawl");
    expect(crawlIds.length).toBeGreaterThanOrEqual(6);
    expect(crawlIds).not.toContain(CRAWL);
  });
  it("counter: every other (platform, capability), sourced or not, gets exactly the list it gets without the site-pages rule", () => {
    const pairs = new Map<string, [string, string]>();
    for (const e of catalog.endpoints) if (usableEndpoint(e, catalog, null)) pairs.set(`${e.platform}|${capabilityOf(e)}`, [e.platform, capabilityOf(e)]);
    let compared = 0;
    for (const [key, [platform, capability]] of pairs) {
      if (key === "web|web.crawl") continue;
      for (const hasSource of [true, false]) {
        const now = candidatesFor(catalog, null, platform, capability, 8, { hasSource }).map((e) => e.id);
        const without = candidatesFor(noSize, null, platform, capability, 8, { hasSource }).map((e) => e.id);
        expect(now, `${key} hasSource=${hasSource}`).toEqual(without);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(1900);
  });
});
