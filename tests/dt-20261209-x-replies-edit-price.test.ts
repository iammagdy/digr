import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { planWithLlm, runMap, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { compileStageConstraints } from "../src/lib/agentMission/stageConstraints";
import { filterVerdict, yieldReadOf, type StageFilter } from "../src/lib/agentMission/filters";
import type { PricedPlan } from "../src/lib/agentMission/plan";

// DT-20261209-x-replies fix 1 (Gate 2 r1 P0-1, HoCR + Code Reviewer probe): a fresh model-first «without replies» plan now binds the mapper's `x_is_reply`; the edit's yield read applied it and the
// price after an edit rose (count 5: 82/94 vs main 77/89; count 20: 112/128 vs main 94/108). The yield read keeps main's binding (`yield_filter`) only when the opt-in changed it. Fake model, fake provider, no paid call.
// Every price pin below is the whole price object main 2ab6da7c gave for the same plan and edit.
// DT-20261212-r6-oldpath CHANGED: only the `pricedUnder` stamp of the four pins moved 3 → 4 (CATALOG_PRICE_REV 4, the Sixtyfour $0.30/credit correction; no Sixtyfour row here); every other field is byte-identical to main.
// DT-20261212-catalog-cost-drift PR-2 fix 1 (CTO ruling on Gate 2 r1): only the `pricedUnder` stamp of the four pins moved 4 → 5 (CATALOG_PRICE_REV 5; no corrected row here); every other field, every price included, is byte-identical.
// DT-20261216-treg-repricing (revision 6): only the `pricedUnder` stamp of the four pins moved 5 → 6 (no revision-6 row here); every other field, every price included, is byte-identical.
// DT-20261218-treg-price-holds (revision 7, D-0649): only the `pricedUnder` stamp of the four pins moved 6 → 7 (no revision-7 row here); every other field, every price included, is byte-identical.
// DT-20261218-treg-rev8-holds (revision 8): only the `pricedUnder` stamp of the four pins moved 7 → 8 (no revision-8 row here); every other field, every price included, is byte-identical.
// DT-20261219-diffbot-facet-cap (revision 9): only the `pricedUnder` stamp of the four pins moved 8 → 9 (no diffbot search row here); every other field, every price included, is byte-identical.
// DT-20261219-treg-undercharge-sweep (revision 10, D-0651): only the `pricedUnder` stamp of the four pins moved 9 → 10 (no revision-10 row and no cap-only row here); every other field, every price included, is byte-identical.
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
const MAIN_PLAIN_EDIT5 = JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.0008125000000000001,\"providerCostUsd\":0.0008125000000000001,\"modelCostUsd\":0.01318,\"deliveredRows\":5,\"costPerFinalRowUsd\":0.0027985,\"ruleUnitPoints\":15.39175,\"unitPricePoints\":15.39175,\"reservePoints\":89,\"maxChargePoints\":77,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.028000000000000004}");
const MAIN_PLAIN_EDIT20 = JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.0032500000000000003,\"providerCostUsd\":0.0032500000000000003,\"modelCostUsd\":0.013720000000000001,\"deliveredRows\":20,\"costPerFinalRowUsd\":0.0008485000000000001,\"ruleUnitPoints\":4.66675,\"unitPricePoints\":4.66675,\"reservePoints\":108,\"maxChargePoints\":94,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.03418181818181819}");
const MAIN_TITLED_EDIT5 = JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.0016250000000000001,\"providerCostUsd\":0.0016250000000000001,\"modelCostUsd\":0.01318,\"deliveredRows\":5,\"costPerFinalRowUsd\":0.002961,\"ruleUnitPoints\":16.2855,\"unitPricePoints\":16.2855,\"reservePoints\":94,\"maxChargePoints\":82,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.029818181818181824}");
const MAIN_TITLED_EDIT20 = JSON.parse("{\"rule\":2,\"pricedUnder\":20,\"totalCostUsd\":0.006500000000000001,\"providerCostUsd\":0.006500000000000001,\"modelCostUsd\":0.013720000000000001,\"deliveredRows\":20,\"costPerFinalRowUsd\":0.0010110000000000002,\"ruleUnitPoints\":5.5605,\"unitPricePoints\":5.5605,\"reservePoints\":128,\"maxChargePoints\":112,\"minChargePoints\":0,\"minApplied\":false,\"settings\":{\"markup\":10,\"minChargePoints\":0},\"overCap\":false,\"freeSourceUnitPoints\":5.5,\"reviewBudgetUsd\":0.04072727272727273}");

const catalog = loadTregCatalog();
const NOW = Date.parse("2026-12-09T10:00:00Z");
const ctx = { now: NOW, textKey: "text" };
// the measured page: 12 posts, every second one flagged as a reply by the source
const tw = (i: number, reply: boolean) => ({ id: `1789${i}`, text: `تغريدة عن العقارات رقم ${i} في مصر`, url: `https://x.com/u${i}/status/1789${i}`, authorName: `اسم ${i}`, authorUsername: `u${i}`, createdUtc: 1789438609, likeCount: 5, replyCount: 1, retweetCount: 1, viewCount: 100, lang: "ar", isReply: reply });
const page = { output: { data: { nextCursor: "c2", items: Array.from({ length: 12 }, (_, i) => tw(i + 1, i % 2 === 1)) } } };
const step = (exclude?: string[]) => ({ key: "posts", title_ar: "التغريدات", platform: "x", capability: "x.search.posts", parent: null, deliver: true, count: { total: 10, per_parent: null, all: false }, source: null, topic: "العقارات", search_terms: ["عقارات"], period: null, ...(exclude ? { exclude } : {}) });
const choice = { options: [{ endpoint_id: "anyapi.x.search.posts", params: { query: "عقارات" }, cursor_input: "cursor", parent_input: null, more_params: [] }] };
/** plain: the model maps the source's flag as an extra under an ordinary title (the live case); titled: the same extra titled «هل هو رد» (main already bound it by title); none: no flag mapped. */
const EXTRA = {
  plain: [{ key: "is_reply", title_ar: "حالة التغريدة", path: ["isReply"] }],
  titled: [{ key: "is_reply", title_ar: "هل هو رد", path: ["isReply"] }],
  none: [] as unknown[],
};
async function freshPlan(extra: unknown[], exclude?: string[]): Promise<PricedPlan> {
  const answers: Record<string, unknown[]> = {
    request_plan: [{ decision: "plan", understanding_ar: "تغريدات عن العقارات.", assumptions_ar: [], steps: [step(exclude)] }],
    tool_choice: [choice],
    field_map: [{ fields: { id: ["id"], text: ["text"], author: ["authorName"], username: ["authorUsername"], posted_at: ["createdUtc"], link: ["url"], likes: ["likeCount"] }, link_template: null, extra }],
  };
  const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
  const deps: LlmPlannerDeps = { model, catalog, access: null, today: "2026-12-09",
    probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 12, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
    readPage: async () => page };
  const r = await planWithLlm({ words: ["تغريدات عقارات بدون الردود"], request: "" }, deps);
  if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
  return r.plan as PricedPlan;
}
const rowsOf = (plan: PricedPlan) => runMap((plan.stages[0] as { engine: { map_code: string } }).engine.map_code, page) as Record<string, unknown>[];
function edit(plan: PricedPlan, count: number): PricedPlan {
  const e = applyPlanEdits(plan, { count }, { yieldRows: () => rowsOf(plan), now: NOW });
  if (!e.ok) throw new Error(e.errorAr);
  return e.plan;
}
const replyFilterOf = (plan: PricedPlan) => (plan.stages[0].filters ?? []).find((f) => f.kind === "exclude_replies");

describe("X-REPLIES fix 1: the price after an edit stays main's", () => {
  it("M1: fresh «without replies» plan (flag mapped under an ordinary title): edit to 5 and 20 → the whole price object equals main (77/89, 94/108)", async () => {
    const plan = await freshPlan(EXTRA.plain, ["replies"]);
    const e5 = edit(plan, 5);
    const e20 = edit(plan, 20);
    expect(e5.price).toEqual(MAIN_PLAIN_EDIT5);
    expect(e20.price).toEqual(MAIN_PLAIN_EDIT20);
    expect([e5.price.maxChargePoints, e5.price.reservePoints, e20.price.maxChargePoints, e20.price.reservePoints]).toEqual([77, 89, 94, 108]);
    expect([e5.stages[0].yield_share, e20.stages[0].yield_share]).toEqual([0.5, 0.5]);
  });

  it("M2: delivery enforcement stays FULL on the plan and after the edit (the source's flag, the missing flag and the leading handle all exclude)", async () => {
    const plan = await freshPlan(EXTRA.plain, ["replies"]);
    for (const p of [plan, edit(plan, 5), edit(plan, 20)]) {
      const f = replyFilterOf(p)!;
      expect(f).toMatchObject({ kind: "exclude_replies", field: "x_is_reply", level: "full" });
      // the pricing binding is main's: the text check only (it keeps the leading-handle check)
      expect(f.yield_filter).toEqual({ kind: "exclude_replies", level: "partial" });
      const filters = p.stages[0].filters;
      expect(filterVerdict(filters, { text: "تغريدة", x_is_reply: true }, ctx)).toBe("filter_reply");
      expect(filterVerdict(filters, { text: "تغريدة", x_is_reply: false }, ctx)).toBeNull();
      expect(filterVerdict(filters, { text: "تغريدة" }, ctx)).toBe("filter_reply");
      expect(filterVerdict(filters, { text: "@someone شكرا", x_is_reply: false }, ctx)).toBe("filter_reply");
    }
    expect((plan.notes_ar ?? []).join(" ")).not.toContain("بقدر ما يتيحه المصدر");
  });

  it("M3: no reply flag mapped → no pricing binding is added; plan and edits keep main's filter and price", async () => {
    const plan = await freshPlan(EXTRA.none, ["replies"]);
    expect(plan.stages[0].filters).toEqual([{ kind: "exclude_replies", level: "partial" }]);
    expect(JSON.stringify(plan)).not.toContain("yield_filter");
    const e5 = edit(plan, 5);
    const e20 = edit(plan, 20);
    expect(JSON.stringify([e5, e20])).not.toContain("yield_filter");
    expect(e5.price).toEqual(MAIN_PLAIN_EDIT5);
    expect(e20.price).toEqual(MAIN_PLAIN_EDIT20);
  });

  it("M4: a reply flag main already bound by its title keeps main's price (82/94, 112/128): the fix is not a blanket strip of `x_` flags", async () => {
    const plan = await freshPlan(EXTRA.titled, ["replies"]);
    expect(replyFilterOf(plan)).toEqual({ kind: "exclude_replies", field: "x_is_reply", level: "full" });
    const e5 = edit(plan, 5);
    const e20 = edit(plan, 20);
    expect(e5.price).toEqual(MAIN_TITLED_EDIT5);
    expect(e20.price).toEqual(MAIN_TITLED_EDIT20);
    expect([e5.price.maxChargePoints, e5.price.reservePoints, e20.price.maxChargePoints, e20.price.reservePoints]).toEqual([82, 94, 112, 128]);
  });

  it("COUNTER: with no reply condition asked, plan and edits are main's (no filter, no pricing binding)", async () => {
    const plan = await freshPlan(EXTRA.plain);
    expect(plan.stages[0].filters ?? []).toEqual([]);
    expect(edit(plan, 5).price).toEqual(MAIN_PLAIN_EDIT5);
    expect(edit(plan, 20).price).toEqual(MAIN_PLAIN_EDIT20);
  });

  it("M5: a pre-ship stored plan re-measured on rows that show 0 on-topic matches is refused (zero_match), never priced", () => {
    // HoCR's 340/391 case (DT-20261212 Bushehr, plan RCA-bushehr-LA-r2.md §2c, PR-1 F2-4): main re-measured these 12 synthetic rows to 12 examined / 0 matching / 0 review
    // and still priced the edit at 139/160 (count 5) and 340/391 (count 20) on the 0.02 yield floor. The zero-match gate refuses it before any price.
    const stored = JSON.parse(readFileSync(resolve(__dirname, "fixtures/dt-20261207-place-filter-bind/live-plan.json"), "utf8")) as PricedPlan;
    const keys = ["id", "text", "author", "username", "posted_at", "link", "likes", "replies_count", "shares", "views", "language", "x_is_reply"];
    const rows = Array.from({ length: 12 }, (_, i) => Object.fromEntries(keys.map((k) => [k, k === "x_is_reply" ? i % 2 === 1 : k === "text" ? `نص ${i}` : `${k}${i}`])));
    expect(JSON.stringify(stored)).not.toContain("yield_filter");
    for (const count of [5, 20]) expect(applyPlanEdits(stored, { count }, { yieldRows: () => rows, now: NOW })).toEqual({ ok: false, errorAr: "هذا الخيار غير متاح لهذه الخطة." });
  });
});

describe("X-REPLIES fix 1: the pricing binding is code's, from main's own compile", () => {
  const shape = { columns: [{ key: "text", title_ar: "النص" }, { key: "x_is_reply", title_ar: "حالة التغريدة" }, { key: "x_reply_state", title_ar: "هل هو رد" }], textColumns: ["text"], isChild: false, unitAr: "تغريدات" };
  const ask = { period: null, language: null, country: null, exclude: ["replies" as const] };
  const reply = (keys: string[]) => compileStageConstraints(ask, [{ mappedKeys: keys }], shape, keys).filters.find((f) => f.kind === "exclude_replies");
  it("text-only on main → the text check (kept: it reads the leading handle)", () => {
    expect(reply(["id", "text", "x_is_reply"])).toEqual({ kind: "exclude_replies", field: "x_is_reply", level: "full", yield_filter: { kind: "exclude_replies", level: "partial" } });
  });
  it("no filter on main (no text, no title) → null: the yield read drops it", () => {
    const f = reply(["id", "x_is_reply"])!;
    expect(f).toMatchObject({ field: "x_is_reply", level: "full", yield_filter: null });
    expect(yieldReadOf(f)).toEqual([]);
  });
  it("a title main bound keeps its field and level for the price, even when the new detection prefers another field", () => {
    const f = reply(["id", "text", "x_is_reply", "x_reply_state"]) as StageFilter;
    expect(f.field).toBe("x_is_reply");
    expect(f.yield_filter).toEqual({ kind: "exclude_replies", field: "x_reply_state", level: "full" });
  });
  it("same binding as main (an exact key, a title-bound `x_` key) → nothing added", () => {
    expect(reply(["id", "text", "is_reply"])).toEqual({ kind: "exclude_replies", field: "is_reply", level: "full" });
    expect(reply(["id", "text", "x_reply_state"])).toEqual({ kind: "exclude_replies", field: "x_reply_state", level: "full" });
    expect(reply(["id", "text"])).toEqual({ kind: "exclude_replies", level: "partial" });
  });
  it("yieldReadOf: a filter with no pricing binding is read as itself", () => {
    const f: StageFilter = { kind: "exclude_replies", field: "is_reply", level: "full" };
    expect(yieldReadOf(f)).toEqual([f]);
  });
});

// DT-20261209-x-replies fix 2 (Gate 2 r2 P0, HoCR replay): a runnable fallback that maps main's titled reply field but neither the text nor the prefixed flag. The opt-in binding cannot serve it,
// so compilation dropped the reply filter: replies reached the customer and the price after an edit fell (count 20: 112/128 → 94/108). Main's stronger result now stands whole. Fake model, fake providers, no paid call.
const twoSourcePage = { output: { data: { nextCursor: "c2", items: Array.from({ length: 12 }, (_, i) => ({ ...tw(i + 1, i % 2 === 1), replyState: i % 2 === 1 })) } } };
const fallbackPage = { output: { data: { nextCursor: "f2", items: Array.from({ length: 12 }, (_, i) => ({ id: `2789${i}`, url: `https://x.com/f${i}/status/2789${i}`, replyState: i % 2 === 1 })) } } };
async function freshTwoSourcePlan(): Promise<PricedPlan> {
  const answers: Record<string, unknown[]> = {
    request_plan: [{ decision: "plan", understanding_ar: "تغريدات عن العقارات.", assumptions_ar: [], steps: [step(["replies"])] }],
    tool_choice: [{ options: [choice.options[0], { endpoint_id: "justoneapi.x.twitter-search-v1", params: { keyword: "شقق للبيع" }, cursor_input: "cursor", parent_input: null, more_params: [] }] }],
    field_map: [
      // the primary maps the source's flag twice: under an ordinary title (the new prefixed flag) and under main's reply title
      { fields: { id: ["id"], text: ["text"], author: ["authorName"], username: ["authorUsername"], posted_at: ["createdUtc"], link: ["url"], likes: ["likeCount"] }, link_template: null, extra: [{ key: "is_reply", title_ar: "حالة التغريدة", path: ["isReply"] }, { key: "reply_state", title_ar: "هل هو رد", path: ["replyState"] }] },
      // the fallback maps only main's titled field: no text, no prefixed flag
      { fields: { id: ["id"], link: ["url"] }, link_template: null, extra: [{ key: "reply_state", title_ar: "هل هو رد", path: ["replyState"] }] },
    ],
  };
  const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
  let n = 0;
  const pages: Record<string, unknown> = {};
  const deps: LlmPlannerDeps = { model, catalog, access: null, today: "2026-12-09",
    probe: async (endpointId) => { const id = `call_000${++n}`; const fallback = endpointId !== "anyapi.x.search.posts"; pages[id] = fallback ? fallbackPage : twoSourcePage; return { ok: true, call_id: id, http_status: 200, rows_in_page: 12, has_more: true, next_cursor: fallback ? "f2" : "c2", shape: null, first_rows: [], warnings: [], saved: id }; },
    readPage: async (id) => pages[id] ?? null };
  const r = await planWithLlm({ words: ["تغريدات عقارات بدون الردود"], request: "" }, deps);
  if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
  return r.plan as PricedPlan;
}

describe("X-REPLIES fix 2: a fallback the new binding cannot serve keeps main's reply filter", () => {
  it("P0 replay: the planner stores the fallback; the plan keeps main's full filter, constraint and condition; edits to 5 and 20 equal main (82/94, 112/128)", async () => {
    const plan = await freshTwoSourcePlan();
    const engine = plan.stages[0].engine as { alternatives?: Array<{ endpoint_id: string; mapped_keys?: string[] }> };
    expect(engine.alternatives?.map((a) => a.endpoint_id)).toEqual(["justoneapi.x.twitter-search-v1"]);
    expect(engine.alternatives?.[0].mapped_keys).toContain("x_reply_state");
    expect(engine.alternatives?.[0].mapped_keys).not.toContain("text");
    expect(plan.stages[0].filters).toEqual([{ kind: "exclude_replies", field: "x_reply_state", level: "full" }]);
    const compiled = plan.compiled as { constraints: Record<string, Array<{ kind: string; level: string }>>; conditions: { replies: boolean } };
    expect(compiled.constraints.posts).toEqual([{ kind: "exclude_replies", value: true, level: "full", recipes: 2 }]);
    expect(compiled.conditions.replies).toBe(true);
    const rows = runMap((plan.stages[0] as { engine: { map_code: string } }).engine.map_code, twoSourcePage) as Record<string, unknown>[];
    const out = [5, 20].map((count) => { const e = applyPlanEdits(plan, { count }, { yieldRows: () => rows, now: NOW }); if (!e.ok) throw new Error(e.errorAr); return e.plan; });
    expect(out[0].price).toEqual(MAIN_TITLED_EDIT5);
    expect(out[1].price).toEqual(MAIN_TITLED_EDIT20);
    expect(out.map((p) => [p.price.maxChargePoints, p.price.reservePoints, p.stages[0].yield_share])).toEqual([[82, 94, 0.25], [112, 128, 0.25]]);
    // delivery: a reply from either recipe is excluded (the fallback's rows carry only main's titled field)
    for (const p of [plan, ...out]) {
      expect(filterVerdict(p.stages[0].filters, { id: "1", x_reply_state: true }, ctx)).toBe("filter_reply");
      expect(filterVerdict(p.stages[0].filters, { id: "2", x_reply_state: false }, ctx)).toBeNull();
    }
  });
});

describe("X-REPLIES fix 2: main's binding stands whole when it is stronger (Code Reviewer N1 included)", () => {
  const shape = { columns: [{ key: "text", title_ar: "النص" }, { key: "x_is_reply", title_ar: "حالة التغريدة" }, { key: "x_reply_state", title_ar: "هل هو رد" }, { key: "is_reply", title_ar: "رد" }, { key: "reply_to", title_ar: "رد على" }], textColumns: ["text"], isChild: false, unitAr: "تغريدات" };
  const ask = { period: null, language: "ar" as const, country: null, exclude: ["replies" as const, "reposts" as const] };
  const compile = (recipes: string[][]) => compileStageConstraints(ask, recipes.map((mappedKeys) => ({ mappedKeys })), shape, recipes[0]);
  const replyOf = (r: ReturnType<typeof compile>) => ({ filter: r.filters.find((f) => f.kind === "exclude_replies") ?? null, constraint: r.constraints.find((c) => c.kind === "exclude_replies"), gap: r.gaps.find((g) => g.cls === "replies") ?? null });
  it("HoCR: primary maps both flags, fallback only main's titled field → main's full filter, no gap, no pricing binding", () => {
    const r = replyOf(compile([["id", "text", "x_is_reply", "x_reply_state"], ["id", "x_reply_state"]]));
    expect(r).toEqual({ filter: { kind: "exclude_replies", field: "x_reply_state", level: "full" }, constraint: { kind: "exclude_replies", value: true, level: "full", recipes: 2 }, gap: null });
  });
  it.each([
    ["an exact reply key", ["id", "is_reply"]],
    ["main's titled field", ["id", "x_reply_state"]],
    ["a reply-to key", ["id", "reply_to"]],
  ])("N1: primary maps the prefixed flag, the fallback maps %s and no text → main's partial text check and its gap (not level none)", (_label, fallback) => {
    const r = replyOf(compile([["id", "text", "x_is_reply"], fallback]));
    expect(r).toEqual({ filter: { kind: "exclude_replies", level: "partial" }, constraint: { kind: "exclude_replies", value: true, level: "partial", recipes: 2 }, gap: { cls: "replies", reason: "not_enforced", level: "partial" } });
  });
  it("COUNTER: the new binding equally strong but different → the fix 1 pricing-only binding, not main's result", () => {
    const r = replyOf(compile([["id", "text", "x_is_reply"], ["id", "text", "x_reply_state"]]));
    expect(r.filter).toEqual({ kind: "exclude_replies", field: "x_is_reply", level: "partial", yield_filter: { kind: "exclude_replies", level: "partial" } });
  });
  it("COUNTER: the new binding stronger → kept (the opt-in still wins where it serves every recipe)", () => {
    expect(replyOf(compile([["id", "x_is_reply"], ["id", "x_is_reply"]])).filter).toEqual({ kind: "exclude_replies", field: "x_is_reply", level: "full", yield_filter: null });
    expect(replyOf(compile([["id", "text", "x_is_reply"]])).filter).toEqual({ kind: "exclude_replies", field: "x_is_reply", level: "full", yield_filter: { kind: "exclude_replies", level: "partial" } });
  });
  it("other conditions are the same whichever result stands", () => {
    const a = compile([["id", "text", "x_is_reply", "x_reply_state", "lang"], ["id", "x_reply_state"]]);
    const b = compileStageConstraints({ ...ask, exclude: ["reposts"] }, [["id", "text", "x_is_reply", "x_reply_state", "lang"], ["id", "x_reply_state"]].map((mappedKeys) => ({ mappedKeys })), shape, ["id", "text", "x_is_reply", "x_reply_state", "lang"]);
    expect(a.constraints.filter((c) => c.kind !== "exclude_replies")).toEqual(b.constraints);
    expect(a.filters.filter((f) => f.kind !== "exclude_replies")).toEqual(b.filters);
    expect(a.gaps.filter((g) => g.cls !== "replies")).toEqual(b.gaps);
  });
});
