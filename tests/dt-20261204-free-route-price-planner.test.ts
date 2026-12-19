import { describe, expect, it } from "vitest";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { candidatesFor, isDocumentedFreeEndpoint } from "../agent/src/llmPlanner/catalogView";
import { assemblePlan, chooseTools, probeStep, type UnderstoodStep } from "../agent/src/llmPlanner/planner";
import { FREE_ROUTE_COST_UNPROVEN_AR, FREE_ROUTE_EMPTY_AR, stagePriceInputs } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { freeRoutePair, sampleParams, textInputOf } from "./helpers/freeRoutePair";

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
// DT-20261219-treg-undercharge-sweep: revision 10 prices tinyfish's web news search (TREG bills it, D-0651); the suite's free / paid pair is now chosen from the catalog's data (tests/helpers/freeRoutePair.ts)
const PAIR = freeRoutePair(catalog);

describe("DT-20261204-free-route-price Part B (planner S1–S4)", () => {
  it("S1: candidatesFor puts documented-free exact-capability endpoint first and within max even with >= 9 paid endpoints (both return paths)", () => {
    const freeNews = PAIR.free;
    const paidNews = PAIR.paid;
    expect(isDocumentedFreeEndpoint(freeNews)).toBe(true);

    // Build >= 9 high-reliability paid endpoints of the free search's capability so tregCandidatesFor(max=8) drops the lower-ranked free one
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
        ...catalog.endpoints.filter((e) => e.id !== freeNews.id && e.platform !== PAIR.free.platform),
      ],
      byId: new Map(),
    };
    searchCat.byId = new Map(searchCat.endpoints.map((e) => [e.id, e]));

    // Search return path
    const searchCands = candidatesFor(searchCat, null, PAIR.free.platform, PAIR.free.capability!, 8);
    expect(searchCands[0].id).toBe(lowFreeNews.id);
    expect(searchCands.some((e) => e.id === lowFreeNews.id)).toBe(true);
    // Count of exact-capability endpoints didn't exceed max (8)
    expect(searchCands.filter((e) => e.platform === PAIR.free.platform && e.capability === PAIR.free.capability).length).toBeLessThanOrEqual(8);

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
    const freeNews = PAIR.free;
    const paidNews = PAIR.paid;
    const step = (parent: string | null = null): UnderstoodStep => ({
      key: "news",
      title_ar: "الأخبار",
      platform: PAIR.free.platform,
      capability: PAIR.free.capability!,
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
          { endpoint_id: paidNews.id, params: sampleParams(paidNews, "ذكاء اصطناعي"), cursor_param: null, parent_input: { param: textInputOf(paidNews), from_field: "id" } },
          { endpoint_id: freeNews.id, params: sampleParams(freeNews, "ذكاء اصطناعي"), cursor_param: null, parent_input: { param: textInputOf(freeNews), from_field: "id" } },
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
    const freeNews = PAIR.free;
    const paidNews = PAIR.paid;
    const step: UnderstoodStep = {
      key: "news",
      title_ar: "الأخبار",
      platform: PAIR.free.platform,
      capability: PAIR.free.capability!,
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
          // Model omits the free search and returns only the paid one
          return {
            input: {
              unit_noun: "خبر",
              options: [{ endpoint_id: paidNews.id, params: sampleParams(paidNews, "ذكاء اصطناعي"), cursor_param: null }],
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
            options: [{ endpoint_id: freeNews.id, params: sampleParams(freeNews, "ذكاء اصطناعي"), cursor_param: null }],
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

  it("S4 (D-0458): a paid tool with no free probe: paid only, no consent, no cause, no note", () => {
    const paidNews = PAIR.paid;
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
    expect([plan.stages[0].paid_sources?.paid_only, plan.stages[0].paid_consent, plan.stages[0].paid_reason]).toEqual([true, undefined, undefined]);
    expect(plan.notes_ar).not.toContain(FREE_ROUTE_EMPTY_AR);
    expect(plan.notes_ar).not.toContain(FREE_ROUTE_COST_UNPROVEN_AR);
  });

  it("S5: extra free-first call failure (null, empty, throw, or unusable) keeps original options without failing the step; lookup steps (deliver: false) skip extra call", async () => {
    const paidNews = PAIR.paid;
    const step = (deliver: boolean): UnderstoodStep => ({
      key: "news",
      title_ar: "الأخبار",
      platform: PAIR.free.platform,
      capability: PAIR.free.capability!,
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
        options: [{ endpoint_id: paidNews.id, params: sampleParams(paidNews, "ذكاء اصطناعي"), cursor_param: null }],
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

  const makeBuilt = (key: string, endpoint: CatalogEndpoint, extra: Record<string, unknown> = {}) => {
    const params = { query: "ذكاء اصطناعي" };
    return {
      step: {
        key,
        title_ar: "الأخبار",
        platform: endpoint.platform,
        capability: endpoint.capability,
        parent: null,
        deliver: true,
        count: { total: 5, per_parent: null, all: false },
      },
      option: { endpoint, params, cursor: null, parent: null, more: [], notCarried: [] },
      mapCode: "return []",
      columns: [{ key: "id", title_ar: "المعرّف" }],
      carryKeys: [],
      sampleRows: [{ id: "1" }],
      rowsPerPage: 10,
      callIds: [`call_${key}`],
      hasMore: true,
      ...extra,
    } as any;
  };

  it("S6 (D-0458): cost_unproven when documented-free primary charged money or has unproved zero charge", () => {
    const freeNews = PAIR.free;
    const params = { query: "ذكاء اصطناعي" };
    const charged = makeBuilt("news_charged", freeNews, { sample: { rowsPerPage: 10, chargedUsd: 0.00099, checkedParams: params } });
    const unproved = makeBuilt("news_unproved", freeNews);

    for (const b of [charged, unproved]) {
      const plan = assemblePlan(
        { understanding_ar: "طلب أخبار", assumptions_ar: [], steps: [b.step] } as any,
        [b],
        [],
        undefined,
        [],
        undefined,
        catalog,
      );
      expect(plan.stages[0].paid_reason).toBe("cost_unproven");
      expect((plan.notes_ar ?? []).filter((n) => n === FREE_ROUTE_COST_UNPROVEN_AR)).toHaveLength(1);
      expect(plan.notes_ar).not.toContain(FREE_ROUTE_EMPTY_AR);
    }
  });

  it("S7 (D-0458): free_empty when paid primary has freeEmpty: true", () => {
    const paidNews = PAIR.paid;
    const params = { query: "ذكاء اصطناعي" };
    const b = makeBuilt("news_empty", paidNews, {
      sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: params },
      freeEmpty: true,
    });
    const plan = assemblePlan(
      { understanding_ar: "طلب أخبار", assumptions_ar: [], steps: [b.step] } as any,
      [b],
      [],
      undefined,
      [],
      undefined,
      catalog,
    );
    expect(plan.stages[0].paid_reason).toBe("free_empty");
    expect((plan.notes_ar ?? []).filter((n) => n === FREE_ROUTE_EMPTY_AR)).toHaveLength(1);
    expect(plan.notes_ar).not.toContain(FREE_ROUTE_COST_UNPROVEN_AR);
  });

  it("S8 (D-0458): probeStep records empty documented-free option in trace.emptyFreeIds, and ignores failed 500 probe", async () => {
    const freeNews = PAIR.free;
    const paidNews = PAIR.paid;
    const step: UnderstoodStep = {
      key: "news",
      title_ar: "الأخبار",
      platform: PAIR.free.platform,
      capability: PAIR.free.capability!,
      parent: null,
      deliver: true,
      count: { total: 5, per_parent: null, all: false },
      source: null,
      topic: "الذكاء الاصطناعي",
      search_terms: ["الذكاء الاصطناعي"],
      period: null,
    };
    const freeOpt = { endpoint: freeNews, params: sampleParams(freeNews, "ذكاء اصطناعي"), cursor: null, parent: null, more: [], notCarried: [] };
    const paidOpt = { endpoint: paidNews, params: sampleParams(paidNews, "ذكاء اصطناعي"), cursor: null, parent: null, more: [], notCarried: [] };

    const traceOk = { empties: 0, failures: 0, uncertain: false, emptyFreeIds: new Set<string>() };
    const got = await probeStep(
      step,
      [freeOpt, paidOpt],
      null,
      {
        probe: async (endpointId: string) =>
          endpointId === freeNews.id
            ? { ok: true, call_id: "c_free", rows_in_page: 0, has_more: false, next_cursor: null }
            : { ok: true, call_id: "c_paid", rows_in_page: 5, has_more: false, next_cursor: null },
        readPage: async () => ({
          results: Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, title: `خبر ${i}` })),
        }),
        catalog,
      } as any,
      { left: 4 },
      traceOk,
    );
    expect(got?.option.endpoint.id).toBe(paidNews.id);
    expect([...traceOk.emptyFreeIds]).toEqual([freeNews.id]);

    const traceFail = { empties: 0, failures: 0, uncertain: false, emptyFreeIds: new Set<string>() };
    const gotFail = await probeStep(
      step,
      [freeOpt, paidOpt],
      null,
      {
        probe: async (endpointId: string) =>
          endpointId === freeNews.id
            ? { ok: false, http_status: 500 }
            : { ok: true, call_id: "c_paid2", rows_in_page: 5, has_more: false, next_cursor: null },
        readPage: async () => ({
          results: Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, title: `خبر ${i}` })),
        }),
        catalog,
      } as any,
      { left: 4 },
      traceFail,
    );
    expect(gotFail?.option.endpoint.id).toBe(paidNews.id);
    expect([...traceFail.emptyFreeIds]).toEqual([]);
  });

  it("S9 (D-0458): two stages (cost_unproven + free_empty) emit both notes, cost first, each once", () => {
    const freeNews = PAIR.free;
    const paidNews = PAIR.paid;
    const params = { query: "ذكاء اصطناعي" };
    const a = makeBuilt("news_a", freeNews, { sample: { rowsPerPage: 10, chargedUsd: 0.00099, checkedParams: params } });
    const b = makeBuilt("news_b", paidNews, { sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: params }, freeEmpty: true });

    const plan = assemblePlan(
      { understanding_ar: "طلب أخبار", assumptions_ar: [], steps: [a.step, b.step] } as any,
      [a, b],
      [],
      undefined,
      [],
      undefined,
      catalog,
    );
    const notes = plan.notes_ar ?? [];
    const iCost = notes.indexOf(FREE_ROUTE_COST_UNPROVEN_AR);
    const iEmpty = notes.indexOf(FREE_ROUTE_EMPTY_AR);
    expect(iCost).toBeGreaterThanOrEqual(0);
    expect(iEmpty).toBeGreaterThan(iCost);
    expect(notes.filter((n) => n === FREE_ROUTE_COST_UNPROVEN_AR)).toHaveLength(1);
    expect(notes.filter((n) => n === FREE_ROUTE_EMPTY_AR)).toHaveLength(1);
  });

  it("S10 (D-0458): paid_reason does not affect price; both notes pass checkCustomerText and have no digits or صف", () => {
    const freeNews = PAIR.free;
    const paidNews = PAIR.paid;
    const params = { query: "ذكاء اصطناعي" };
    const s6 = makeBuilt("news_s6", freeNews, { sample: { rowsPerPage: 10, chargedUsd: 0.00099, checkedParams: params } });
    const s7 = makeBuilt("news_s7", paidNews, { sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: params }, freeEmpty: true });

    for (const b of [s6, s7]) {
      const plan = assemblePlan(
        { understanding_ar: "طلب أخبار", assumptions_ar: [], steps: [b.step] } as any,
        [b],
        [],
        undefined,
        [],
        undefined,
        catalog,
      );
      const stripped = plan.stages.map(({ paid_reason: _r, ...rest }) => rest);
      expect(priceMissionByCode(stagePriceInputs(stripped), {})).toEqual(plan.price);
    }

    for (const note of [FREE_ROUTE_COST_UNPROVEN_AR, FREE_ROUTE_EMPTY_AR]) {
      expect(checkCustomerText(note).issues).toEqual([]);
      expect(note).not.toMatch(/صف|[0-9٠-٩]/);
    }
  });
});
