import { describe, expect, it } from "vitest";
import { planWithLlm, runMap, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { reenforceEditedPlan } from "../src/lib/agentMission/editEnforcement";
import { compileStageConstraints } from "../src/lib/agentMission/stageConstraints";
import { filterVerdict } from "../src/lib/agentMission/filters";
import type { PricedPlan } from "../src/lib/agentMission/plan";

// DT-20261209-x-replies-p1 (HoCR P1 on #804): three runnable recipes — the primary maps both reply flags, one fallback only main's titled flag and no text, one the new prefixed flag and text.
// The quote keeps main's partial reply binding (stageConstraints.ts); the edit re-read it with the opt-in on, got none and refused every count edit. The edit now reads it the way the quote did.
// Every price pin is the whole price object main 2ab6da7c gave for the same plan and edit. Fake model, fake providers, no paid call.
// DT-20261212-r6-oldpath CHANGED: only the `pricedUnder` stamp of the three pins moved 3 → 4 (CATALOG_PRICE_REV 4, the Sixtyfour $0.30/credit correction; no Sixtyfour row here); every other field is byte-identical to main.
// DT-20261212-catalog-cost-drift PR-2 fix 1 (CTO ruling on Gate 2 r1): only the `pricedUnder` stamp of the three pins moved 4 → 5 (CATALOG_PRICE_REV 5; no corrected row here); every other field, every price included, is byte-identical.
// DT-20261216-treg-repricing (revision 6): only the `pricedUnder` stamp of the three pins moved 5 → 6 (no revision-6 row here); every other field, every price included, is byte-identical.
// DT-20261218-treg-price-holds (revision 7, D-0649): only the `pricedUnder` stamp of the three pins moved 6 → 7 (no revision-7 row here); every other field, every price included, is byte-identical.
// DT-20261218-treg-rev8-holds (revision 8): only the `pricedUnder` stamp of the three pins moved 7 → 8 (no revision-8 row here); every other field, every price included, is byte-identical.
// DT-20261219-diffbot-facet-cap (revision 9): only the `pricedUnder` stamp of the three pins moved 8 → 9 (no diffbot search row here); every other field, every price included, is byte-identical.
// DT-20261219-treg-undercharge-sweep (revision 10): only the `pricedUnder` stamp of the three pins moved 9 → 10 (no revision-10 row here); every other field, every price included, is byte-identical.
// OPS-TREG-cloro-reprice CHANGED (revision 11): only the price stamp pricedUnder 10 -> 11 was re-pinned; the run where ONLY the stamps were 11 (no Cloro price moved) gives the same pins byte for byte, so rows, prices, holds and money are unchanged.
// OPS-TREG-price-rev12 CHANGED (revision 12): only the price stamp pricedUnder 11 -> 12 was re-pinned (no revision-12 id is used here); every other field, every price included, is byte-identical.
// OPS-TREG-price-rev13 CHANGED (revision 13, D-0719 + D-0781, OWNER APPROVAL as rev 12): only the price stamp pricedUnder 12 -> 13 was re-pinned (no Findymail id is used here); every other field is main's, byte for byte.
// OPS-TREG-price-rev14 CHANGED (revision 14, PART 2, D-0788): only the price stamp pricedUnder 13 -> 14 was re-pinned (no Akta, DFS serp or leadsforge id is used here); every other field, every price included, is byte-identical.
// OPS-TREG-price-rev15 CHANGED (revision 15, D-0796): only the price stamp pricedUnder 14 -> 15 was re-pinned (no DFS per_result id is used here); every other field, every price included, is byte-identical.
// OPS-TREG-price-rev16 CHANGED (revision 16, D-0810): only the price stamp pricedUnder 15 -> 16 was re-pinned (none of the 7 revision-16 ids is used here); every other field, every price included, is byte-identical (the run with ONLY the stamps at 16 gives the same pins, proved in docs/diger-team/OPS-TREG-price-rev16.md).
// OPS-TREG-price-rev17 CHANGED (revision 17, D-0838): only the price stamp pricedUnder 16 -> 17 was re-pinned; every other field, every price included, is byte-identical.
// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the price stamp pricedUnder 17 -> 18 was re-pinned; every other number is byte-identical.
// DT-20261230-TREG-DRIFT CHANGED (revision 19): only the price stamp pricedUnder 18 -> 19 was re-pinned; every other number is byte-identical.
// DT-20270101-PRICE-REV20 CHANGED (revision 20): only the price stamp pricedUnder 19 -> 20 was re-pinned; every other number is byte-identical.
const MAIN_EDIT = {
  5: JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.0016250000000000001,\"providerCostUsd\":0.0016250000000000001,\"modelCostUsd\":0.01318,\"deliveredRows\":5,\"costPerFinalRowUsd\":0.002961,\"ruleUnitPoints\":16.2855,\"unitPricePoints\":16.2855,\"reservePoints\":94,\"maxChargePoints\":82,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.029818181818181824}"),
  20: JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.006500000000000001,\"providerCostUsd\":0.006500000000000001,\"modelCostUsd\":0.013720000000000001,\"deliveredRows\":20,\"costPerFinalRowUsd\":0.0010110000000000002,\"ruleUnitPoints\":5.5605,\"unitPricePoints\":5.5605,\"reservePoints\":128,\"maxChargePoints\":112,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.04072727272727273}"),
  3: JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.0009750000000000002,\"providerCostUsd\":0.0009750000000000002,\"modelCostUsd\":0.013108000000000002,\"deliveredRows\":3,\"costPerFinalRowUsd\":0.004694333333333334,\"ruleUnitPoints\":25.818834,\"unitPricePoints\":25.818834,\"reservePoints\":90,\"maxChargePoints\":78,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.02836363636363637}"),
} as const;

const catalog = loadTregCatalog();
const NOW = Date.parse("2026-12-09T10:00:00Z");
const ctx = { now: NOW, textKey: "text" };
const tw = (i: number, reply: boolean) => ({ id: `1789${i}`, text: `تغريدة عن العقارات رقم ${i} في مصر`, url: `https://x.com/u${i}/status/1789${i}`, authorName: `اسم ${i}`, authorUsername: `u${i}`, createdUtc: 1789438609, likeCount: 5, replyCount: 1, retweetCount: 1, viewCount: 100, lang: "ar", isReply: reply, replyState: reply });
const page = { output: { data: { nextCursor: "c2", items: Array.from({ length: 12 }, (_, i) => tw(i + 1, i % 2 === 1)) } } };
const titledOnlyPage = { output: { data: { nextCursor: "f2", items: Array.from({ length: 12 }, (_, i) => ({ id: `2789${i}`, url: `https://x.com/f${i}/status/2789${i}`, replyState: i % 2 === 1 })) } } };
const prefixedPage = { output: { data: { nextCursor: "t2", items: Array.from({ length: 12 }, (_, i) => ({ id: `3789${i}`, url: `https://x.com/t${i}/status/3789${i}`, text: `منشور شقق ${i}`, isReply: i % 2 === 1 })) } } };
const PRIMARY = "anyapi.x.search.posts";
const TITLED_ONLY = "justoneapi.x.twitter-search-v1";
const PREFIXED = "tikhub.x.twitter-web-fetch-search-timeline";

async function threeSourcePlan(): Promise<PricedPlan> {
  const answers: Record<string, unknown[]> = {
    request_plan: [{ decision: "plan", understanding_ar: "تغريدات عن العقارات.", assumptions_ar: [], steps: [{ key: "posts", title_ar: "التغريدات", platform: "x", capability: "x.search.posts", parent: null, deliver: true, count: { total: 10, per_parent: null, all: false }, source: null, topic: "العقارات", search_terms: ["عقارات"], period: null, exclude: ["replies"] }] }],
    tool_choice: [{ options: [
      { endpoint_id: PRIMARY, params: { query: "عقارات" }, cursor_input: "cursor", parent_input: null, more_params: [] },
      { endpoint_id: TITLED_ONLY, params: { keyword: "شقق للبيع" }, cursor_input: "cursor", parent_input: null, more_params: [] },
      { endpoint_id: PREFIXED, params: { keyword: "عقارات القاهرة" }, cursor_input: "cursor", parent_input: null, more_params: [] },
    ] }],
    field_map: [
      { fields: { id: ["id"], text: ["text"], author: ["authorName"], username: ["authorUsername"], posted_at: ["createdUtc"], link: ["url"], likes: ["likeCount"] }, link_template: null, extra: [{ key: "is_reply", title_ar: "حالة التغريدة", path: ["isReply"] }, { key: "reply_state", title_ar: "هل هو رد", path: ["replyState"] }] },
      { fields: { id: ["id"], link: ["url"] }, link_template: null, extra: [{ key: "reply_state", title_ar: "هل هو رد", path: ["replyState"] }] },
      { fields: { id: ["id"], text: ["text"], link: ["url"] }, link_template: null, extra: [{ key: "is_reply", title_ar: "حالة التغريدة", path: ["isReply"] }] },
    ],
  };
  const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
  let n = 0;
  const pages: Record<string, unknown> = {};
  const deps: LlmPlannerDeps = { model, catalog, access: null, today: "2026-12-09",
    probe: async (endpointId) => { const id = `call_000${++n}`; pages[id] = endpointId === PRIMARY ? page : endpointId === TITLED_ONLY ? titledOnlyPage : prefixedPage; return { ok: true, call_id: id, http_status: 200, rows_in_page: 12, has_more: true, next_cursor: "n2", shape: null, first_rows: [], warnings: [], saved: id }; },
    readPage: async (id) => pages[id] ?? null };
  const r = await planWithLlm({ words: ["تغريدات عقارات بدون الردود"], request: "" }, deps);
  if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
  return r.plan as PricedPlan;
}
const rowsOf = (plan: PricedPlan) => runMap((plan.stages[0] as { engine: { map_code: string } }).engine.map_code, page) as Record<string, unknown>[];

describe("X-REPLIES P1: a count edit on a restored partial reply binding reprices like main", () => {
  it("three recipes: the quote keeps main's partial filter; edits to 5, 20 and 3 are accepted with main's whole price; level, constraint and gap line stay the quote's", async () => {
    const plan = await threeSourcePlan();
    const engine = plan.stages[0].engine as { alternatives?: Array<{ endpoint_id: string; mapped_keys?: string[] }> };
    expect(engine.alternatives?.map((a) => a.endpoint_id)).toEqual([TITLED_ONLY, PREFIXED]);
    const quoteFilters = plan.stages[0].filters;
    const quoteConstraints = plan.compiled!.constraints;
    expect(quoteFilters).toEqual([{ kind: "exclude_replies", field: "x_reply_state", level: "partial" }]);
    expect(quoteConstraints).toEqual({ posts: [{ kind: "exclude_replies", value: true, level: "partial", recipes: 3 }] });
    for (const count of [5, 20, 3] as const) {
      const e = applyPlanEdits(plan, { count }, { yieldRows: () => rowsOf(plan), now: NOW });
      expect(e.ok, `count ${count}`).toBe(true);
      if (!e.ok) continue;
      expect(e.plan.price).toEqual(MAIN_EDIT[count]);
      expect(e.plan.stages[0].yield_share).toBe(0.25);
      expect(e.plan.stages[0].filters).toEqual(quoteFilters);
      expect(e.plan.compiled!.constraints).toEqual(quoteConstraints);
      expect(e.plan.notes_ar).toEqual(plan.notes_ar);
      expect(filterVerdict(e.plan.stages[0].filters, { id: "1", text: "تغريدة", x_reply_state: true }, ctx)).toBe("filter_reply");
    }
    const prices = [5, 20].map((count) => { const e = applyPlanEdits(plan, { count }, { yieldRows: () => rowsOf(plan), now: NOW }); return e.ok ? [e.plan.price.maxChargePoints, e.plan.price.reservePoints] : null; });
    expect(prices).toEqual([[82, 94], [112, 128]]);
  });

  it("COUNTER: a count whose hold exceeds the job cap is still refused after repricing (over_cap, never widened into an accept)", async () => {
    const plan = await threeSourcePlan();
    // a markup that puts the hold of 20 posts above the 25,000-point job cap (the same plan at the shipped markup is accepted above)
    const dear = { ...plan, price: { ...plan.price, settings: { ...plan.price.settings, markup: 100_000 } } } as PricedPlan;
    const over = applyPlanEdits(dear, { count: 20 }, { yieldRows: () => rowsOf(plan), now: NOW });
    expect(over.ok).toBe(false);
    if (!over.ok) { expect(over.code).toBe("over_cap"); expect(over.price!.overCap).toBe(true); expect(over.price!.reservePoints).toBeGreaterThan(25_000); }
  });
});

describe("X-REPLIES P1: the edit reads main's way only where the opt-in reading refuses", () => {
  const shape = { columns: [{ key: "text", title_ar: "النص" }, { key: "x_is_reply", title_ar: "حالة التغريدة" }, { key: "x_reply_state", title_ar: "هل هو رد" }, { key: "lang", title_ar: "اللغة" }], textColumns: ["text"], isChild: false, unitAr: "تغريدات" };
  const planOf = (recipes: string[][], exclude: Array<"replies" | "reposts">, language: "ar" | null = null): PricedPlan => {
    const c = compileStageConstraints({ period: null, language, country: null, exclude }, recipes.map((mappedKeys) => ({ mappedKeys })), shape, recipes[0]);
    const alt = recipes.slice(1).map((m, i) => ({ endpoint_id: `alt${i}`, params: {}, map_code: `m${i + 1}`, mapped_keys: m }));
    return { stages: [{ key: "s", columns: shape.columns, hidden_columns: [], relevance: { text_columns: ["text"] }, parent_key: null, filters: c.filters, engine: { endpoint_id: "e0", params: {}, map_code: "m0", mapped_keys: recipes[0], alternatives: alt } }], notes_ar: [], compiled: { llm: true, constraints: { s: c.constraints } } } as unknown as PricedPlan;
  };
  it("the restored partial binding is re-derived at the quote's level (opt-in alone gave none)", () => {
    const plan = planOf([["id", "text", "x_is_reply", "x_reply_state"], ["id", "x_reply_state"], ["id", "text", "x_is_reply"]], ["replies"]);
    const r = reenforceEditedPlan(plan);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.plan.compiled!.constraints).toEqual(plan.compiled!.constraints);
  });
  it("COUNTER: a reply filter no reading can enforce is still refused", () => {
    const plan = planOf([["id", "text", "x_is_reply"]], ["replies"]);
    plan.stages[0].engine!.alternatives = [{ endpoint_id: "alt0", params: {}, map_code: "m1", mapped_keys: ["id"] }] as never;
    expect(reenforceEditedPlan(plan)).toEqual({ ok: false, refused: ["s:exclude_replies"] });
  });
  it("COUNTER: another condition that reads none is still refused (the fallback reading is for replies only)", () => {
    const plan = planOf([["id", "text", "lang"]], [], "ar");
    plan.stages[0].engine!.alternatives = [{ endpoint_id: "alt0", params: {}, map_code: "m1", mapped_keys: ["id"] }] as never;
    expect(reenforceEditedPlan(plan)).toEqual({ ok: false, refused: ["s:language"] });
  });
});
