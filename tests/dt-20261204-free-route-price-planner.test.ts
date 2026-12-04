import { describe, expect, it } from "vitest";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { candidatesFor, isDocumentedFreeEndpoint } from "../agent/src/llmPlanner/catalogView";
import { assemblePlan, chooseTools, type UnderstoodStep } from "../agent/src/llmPlanner/planner";
import { FREE_ROUTE_EMPTY_AR } from "../src/lib/agentMission/plan";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * DT-20261204-free-route-price, Part B (D-0440 / D-0445; CASES r3 S1–S4):
 * - B1: candidatesFor puts usable, available documented-free exact-capability endpoints first (added when missing, keeping max by dropping the last paid one).
 * - B2: chooseTools moves documented-free options first for `!funded && !step.parent` and runs one restricted re-choice if a documented-free candidate was omitted.
 * - B3: assemblePlan adds FREE_ROUTE_EMPTY_AR to notes_ar when a stage is paid only (D-0458: such a stage is no longer pending).
 */
const catalog = loadTregCatalog();
const ep = (id: string): CatalogEndpoint => {
  const found = catalog.byId.get(id);
  if (!found) throw new Error(`missing endpoint ${id}`);
  return found;
};

describe("DT-20261204-free-route-price Part B (planner S1–S4)", () => {
  it("S1: candidatesFor puts documented-free exact-capability endpoint first and within max even with >= 9 paid endpoints (both return paths)", () => {
    const freeNews = ep("tinyfish.web.search.news");
    const paidNews = ep("exa.web.search.news");
    expect(isDocumentedFreeEndpoint(freeNews)).toBe(true);

    // Build >= 9 high-reliability paid web.search.news endpoints so tregCandidatesFor(max=8) drops the lower-ranked free one
    const syntheticPaidNews: CatalogEndpoint[] = Array.from({ length: 9 }, (_, i) => ({
      ...paidNews,
      id: `test.paid.web.news.${i + 1}`,
      observed: { ok_rate: 1, hit_rate: 1, samples: 500, last_ok_days: 0 } as any,
    }));
    const lowFreeNews: CatalogEndpoint = {
      ...freeNews,
      observed: { ok_rate: 0.1, hit_rate: 0.1, samples: 1, last_ok_days: 30 } as any,
    };
    const searchCat: TregCatalog = {
      ...catalog,
      endpoints: [
        ...syntheticPaidNews,
        lowFreeNews,
        ...catalog.endpoints.filter((e) => e.id !== freeNews.id && e.platform !== "web"),
      ],
      byId: new Map(),
    };
    searchCat.byId = new Map(searchCat.endpoints.map((e) => [e.id, e]));

    // Search return path
    const searchCands = candidatesFor(searchCat, null, "web", "web.search.news", 8);
    expect(searchCands[0].id).toBe(lowFreeNews.id);
    expect(searchCands.some((e) => e.id === lowFreeNews.id)).toBe(true);
    // Count of exact-capability endpoints didn't exceed max (8)
    expect(searchCands.filter((e) => e.platform === "web" && e.capability === "web.search.news").length).toBeLessThanOrEqual(8);

    // Non-search return path (e.g. a non-search capability with >= 9 paid + 1 low-reliability free)
    const nonSearchPaid: CatalogEndpoint[] = Array.from({ length: 9 }, (_, i) => ({
      ...paidNews,
      id: `test.paid.nonsearch.${i + 1}`,
      platform: "demo",
      capability: "demo.items.list",
      observed: { ok_rate: 1, hit_rate: 1, samples: 500, last_ok_days: 0 } as any,
    }));
    const nonSearchFree: CatalogEndpoint = {
      ...freeNews,
      id: "test.free.nonsearch",
      platform: "demo",
      capability: "demo.items.list",
      observed: { ok_rate: 0.1, hit_rate: 0.1, samples: 1, last_ok_days: 30 } as any,
    };
    const nonSearchCat: TregCatalog = {
      ...catalog,
      endpoints: [...nonSearchPaid, nonSearchFree],
      byId: new Map(),
    };
    nonSearchCat.byId = new Map(nonSearchCat.endpoints.map((e) => [e.id, e]));
    const nonSearchCands = candidatesFor(nonSearchCat, null, "demo", "demo.items.list", 8);
    expect(nonSearchCands.length).toBe(8);
    expect(nonSearchCands[0].id).toBe("test.free.nonsearch");
  });

  it("S2: chooseTools moves documented-free options first for !funded && !step.parent, leaving funded and child steps untouched", async () => {
    const freeNews = ep("tinyfish.web.search.news");
    const paidNews = ep("exa.web.search.news");
    const step = (parent: string | null = null): UnderstoodStep => ({
      key: "news",
      title_ar: "الأخبار",
      platform: "web",
      capability: "web.search.news",
      parent,
      deliver: true,
      count: { total: 10, per_parent: null, all: false },
      source: null,
      topic: "الذكاء الاصطناعي",
      search_terms: ["الذكاء الاصطناعي"],
      period: null,
    });
    const deps = (modelFn: any): any => ({
      model: modelFn,
      catalog,
      access: null,
      today: "2026-12-04",
    });
    const paidFirstModel = async () => ({
      input: {
        unit_noun: "خبر",
        options: [
          { endpoint_id: paidNews.id, params: { query: "ذكاء اصطناعي", category: "news" }, cursor_param: null, parent_input: { param: "query", from_field: "id" } },
          { endpoint_id: freeNews.id, params: { query: "ذكاء اصطناعي", domain_type: "news" }, cursor_param: null, parent_input: { param: "query", from_field: "id" } },
        ],
      },
      costUsd: 0,
    });

    // Top-level, not funded: free moves first (kills MB1 if reorder removed)
    const topRes = await chooseTools(step(null), null, deps(paidFirstModel), { usd: 0 }, false, [paidNews, freeNews], false);
    expect(topRes.options.map((o) => o.endpoint.id)).toEqual([freeNews.id, paidNews.id]);

    // Funded: order stays [paid, free]
    const fundedRes = await chooseTools(step(null), null, deps(paidFirstModel), { usd: 0 }, true, [paidNews, freeNews], true);
    expect(fundedRes.options.map((o) => o.endpoint.id)).toEqual([paidNews.id, freeNews.id]);

    // Child step (step.parent !== null): order stays [paid, free]
    const childRes = await chooseTools(step("companies"), [{ id: "1" }], deps(paidFirstModel), { usd: 0 }, false, [paidNews, freeNews], false);
    expect(childRes.options.map((o) => o.endpoint.id)).toEqual([paidNews.id, freeNews.id]);
  });

  it("S3: when a documented-free candidate is present and the model omits it, chooseTools makes one restricted re-choice and prepends its options", async () => {
    const freeNews = ep("tinyfish.web.search.news");
    const paidNews = ep("exa.web.search.news");
    const step: UnderstoodStep = {
      key: "news",
      title_ar: "الأخبار",
      platform: "web",
      capability: "web.search.news",
      parent: null,
      deliver: true,
      count: { total: 10, per_parent: null, all: false },
      source: null,
      topic: "الذكاء الاصطناعي",
      search_terms: ["الذكاء الاصطناعي"],
      period: null,
    };
    let calls = 0;
    const seenCandidates: string[][] = [];
    const deps: any = {
      model: async ({ user }: { user: string }) => {
        calls += 1;
        if (calls === 1) {
          seenCandidates.push(["call1"]);
          // Model omits tinyfish.web.search.news and returns only exa.web.search.news
          return {
            input: {
              unit_noun: "خبر",
              options: [{ endpoint_id: paidNews.id, params: { query: "ذكاء اصطناعي", category: "news" }, cursor_param: null }],
            },
            costUsd: 0,
          };
        }
        // Call 2 is restricted to the free candidate only
        expect(user).toContain(freeNews.id);
        expect(user).not.toContain(paidNews.id);
        seenCandidates.push(["call2"]);
        return {
          input: {
            unit_noun: "خبر",
            options: [{ endpoint_id: freeNews.id, params: { query: "ذكاء اصطناعي", domain_type: "news" }, cursor_param: null }],
          },
          costUsd: 0,
        };
      },
      catalog,
      access: null,
      today: "2026-12-04",
    };

    const res = await chooseTools(step, null, deps);
    expect(calls).toBe(2);
    expect(seenCandidates.length).toBe(2);
    // Free option from the restricted re-choice is prepended first (kills MB2 if removed)
    expect(res.options[0].endpoint.id).toBe(freeNews.id);
    expect(res.options.some((o) => o.endpoint.id === paidNews.id)).toBe(true);
  });

  it("S4 (D-0458): when the free option was empty and paid answered, assemblePlan marks the stage paid only with NO consent mark and adds FREE_ROUTE_EMPTY_AR to notes_ar", () => {
    const paidNews = ep("exa.web.search.news");
    const params = { query: "ذكاء اصطناعي" };
    const b: any = {
      step: {
        key: "news",
        title_ar: "الأخبار",
        platform: paidNews.platform,
        capability: paidNews.capability,
        parent: null,
        deliver: true,
        count: { total: 5, per_parent: null, all: false },
      },
      option: { endpoint: paidNews, params, cursor: null, parent: null, more: [], notCarried: [] },
      mapCode: "return []",
      columns: [{ key: "id", title_ar: "المعرّف" }],
      carryKeys: [],
      sampleRows: [{ id: "1" }],
      rowsPerPage: 10,
      callIds: ["call_0001"],
      hasMore: true,
      sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: params },
    };

    const plan = assemblePlan(
      { understanding_ar: "طلب أخبار", assumptions_ar: [], steps: [b.step] } as any,
      [b],
      [],
      undefined,
      [],
      undefined,
      catalog,
    );
    expect([plan.stages[0].paid_sources?.paid_only, plan.stages[0].paid_consent]).toEqual([true, undefined]);
    expect(plan.notes_ar).toContain(FREE_ROUTE_EMPTY_AR);
    expect(checkCustomerText(FREE_ROUTE_EMPTY_AR).issues).toEqual([]);
    expect(FREE_ROUTE_EMPTY_AR).not.toMatch(/صف|[0-9٠-٩]/);
  });

  it("S5: extra free-first call failure (null, empty, throw, or unusable) keeps original options without failing the step; lookup steps (deliver: false) skip extra call", async () => {
    const paidNews = ep("exa.web.search.news");
    const step = (deliver: boolean): UnderstoodStep => ({
      key: "news",
      title_ar: "الأخبار",
      platform: "web",
      capability: "web.search.news",
      parent: null,
      deliver,
      count: { total: 10, per_parent: null, all: false },
      source: null,
      topic: "الذكاء الاصطناعي",
      search_terms: ["الذكاء الاصطناعي"],
      period: null,
    });

    const firstPaidAnswer = {
      input: {
        unit_noun: "خبر",
        options: [{ endpoint_id: paidNews.id, params: { query: "ذكاء اصطناعي", category: "news" }, cursor_param: null }],
      },
      costUsd: 0,
    };

    const extraOutcomes: Array<() => Promise<unknown>> = [
      async () => null,
      async () => ({ input: { options: [] }, costUsd: 0 }),
      async () => { throw new Error("extra call failed"); },
      async () => ({ input: { options: [{ endpoint_id: "nonexistent.endpoint", params: {} }] }, costUsd: 0 }),
    ];

    for (const extraOutcome of extraOutcomes) {
      let calls = 0;
      const res = await chooseTools(step(true), null, {
        model: async () => {
          calls += 1;
          return calls === 1 ? firstPaidAnswer : await extraOutcome();
        },
        catalog,
        access: null,
        today: "2026-12-04",
      } as any);
      expect(calls).toBe(2);
      expect(res.options.map((o) => o.endpoint.id)).toEqual([paidNews.id]);
    }

    // Lookup step (deliver: false): does not make the extra free-first call
    let lookupCalls = 0;
    const lookupRes = await chooseTools(step(false), null, {
      model: async () => {
        lookupCalls += 1;
        return firstPaidAnswer;
      },
      catalog,
      access: null,
      today: "2026-12-04",
    } as any);
    expect(lookupCalls).toBe(1);
    expect(lookupRes.options.map((o) => o.endpoint.id)).toEqual([paidNews.id]);
  });
});
