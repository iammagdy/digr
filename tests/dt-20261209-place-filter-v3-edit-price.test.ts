import { describe, expect, it } from "vitest";
import { planWithLlm, runMap, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";

/**
 * D-0532 (DT-20261209-place-filter-v3, Code Reviewer Gate 1 r1 P0-1): a customer edit re-reads the yield through the stage's enabled filters (planEdit.ts step 3). The trusted place filter (bound to the recipes'
 * `engine.place_keys`) must NOT enter that read: the plan was priced without it, so the edited price, hold and max equal the same plan WITHOUT the place filter, whatever share of the measured page is in the place.
 * Plans with no `engine.place_keys` (funded-place, legacy) keep reading their place filter exactly as before.
 */
const catalog = loadTregCatalog();
const NOW = Date.parse("2026-12-09T10:00:00Z");
const vid = (i: number, region: string) => ({ author: `a${i}`, caption: `فيديو ${i} عن الأكل`, comments: 1, createdUtc: 1789438609, id: `76855${i}`, likes: 5, region, saves: 1, shares: 1, views: 100 });
// 12 videos, `inPlace` of them from the asked country (EG), the rest from another one (SA)
const pageOf = (inPlace: number) => ({ output: { data: { nextCursor: "c2", videos: Array.from({ length: 12 }, (_, i) => vid(i + 1, i < inPlace ? "EG" : "SA")) } } });
const step = (country?: string) => ({ key: "videos", title_ar: "الفيديوهات", platform: "tiktok", capability: "tiktok.search.videos", parent: null, deliver: true, count: { total: 10, per_parent: null, all: false }, source: null, topic: "الأكل", search_terms: ["أكل"], period: null, ...(country ? { country } : {}) });
const choice = { options: [{ endpoint_id: "anyapi.tiktok.search.videos", params: { query: "أكل" }, cursor_input: "cursor", parent_input: null, more_params: [] }] };
const mapOf = () => ({ fields: { id: ["id"], text: ["caption"], author: ["author"], posted_at: ["createdUtc"], likes: ["likes"] }, link_template: null, extra: [] });

async function planned(page: unknown, country?: string) {
  const answers: Record<string, unknown[]> = { request_plan: [{ decision: "plan", understanding_ar: "فيديوهات تيك توك عن الأكل.", assumptions_ar: [], steps: [step(country)] }], tool_choice: [choice], field_map: [mapOf()] };
  const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
  const deps: LlmPlannerDeps = {
    model, catalog, access: null, today: "2026-12-09",
    probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 12, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
    readPage: async () => page,
  };
  const r = await planWithLlm({ words: ["فيديوهات أكل"], request: "" }, deps);
  if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
  return r.plan as any;
}
const placeFilters = (plan: any) => (plan.stages[0].filters ?? []).filter((f: any) => f.kind === "place");
const withoutPlace = (plan: any) => { const p = structuredClone(plan); p.stages[0].filters = (p.stages[0].filters ?? []).filter((f: any) => f.kind !== "place"); return p; };
const money = (p: any) => ({ max: p.price.maxChargePoints, hold: p.price.reservePoints, unit: p.price.unitPricePoints, yield: p.stages[0].yield_share, planned: p.stages[0].planned_rows });
function edit(plan: any, count: number, page: unknown) {
  const rows = runMap(plan.stages[0].engine.map_code, page);
  const e = applyPlanEdits(plan, { count }, { yieldRows: () => rows, now: NOW });
  if (!e.ok) throw new Error(`edit refused: ${(e as any).errorAr}`);
  return e.plan as any;
}

describe("D-0532: the edit price never follows the place pass rate (trusted place filter left out of the yield read)", () => {
  for (const inPlace of [12, 8, 1, 0]) {
    for (const count of [5, 20]) {
      it(`${inPlace}/12 rows in the asked country, edit count ${count}: price, hold, max and yield == the same plan without the place filter`, async () => {
        const page = pageOf(inPlace);
        const plan = await planned(page, "مصر");
        expect(placeFilters(plan)).toHaveLength(1);
        expect(Array.isArray(plan.stages[0].engine.place_keys)).toBe(true);
        const withPlace = money(edit(plan, count, page));
        const noPlace = money(edit(withoutPlace(plan), count, page));
        expect(withPlace).toEqual(noPlace);
        // the place filter itself is still on the edited plan (enforcement unchanged)
        expect(placeFilters(edit(plan, count, page))).toHaveLength(1);
      });
    }
  }
  it("pins main's numbers: edit 5 -> max 80 / hold 92, edit 20 -> max 105 / hold 120 (12, 1 and 0 of 12 in place)", async () => {
    for (const inPlace of [12, 1, 0]) {
      const page = pageOf(inPlace);
      const plan = await planned(page, "مصر");
      expect([money(edit(plan, 5, page)).max, money(edit(plan, 5, page)).hold]).toEqual([80, 92]);
      expect([money(edit(plan, 20, page)).max, money(edit(plan, 20, page)).hold]).toEqual([105, 120]);
    }
  });
  it("no place asked: the edit is the same as main (no place filter, no place_keys)", async () => {
    const page = pageOf(1);
    const plan = await planned(page);
    expect(placeFilters(plan)).toHaveLength(0);
    expect(plan.stages[0].engine.place_keys).toBeUndefined();
    expect([money(edit(plan, 5, page)).max, money(edit(plan, 20, page)).max]).toEqual([80, 105]);
  });
  // counter-cases: a stage with NO engine.place_keys keeps reading its place filter for the yield, exactly as main (1 of 12 in the place -> yield 0.042 and a higher price)
  const readsPlace = (e: any) => {
    expect(placeFilters(e)).toHaveLength(1);
    expect(e.stages[0].yield_share).toBeCloseTo(0.042, 3); // the 1 in-place row of 12 counts as review (0.5): (0.5) / 12, as Code Reviewer measured
    expect(money(e).max).toBeGreaterThan(105);
  };
  it("counter-case funded-place: a verified funded recipe's bound place filter (funded_recipe_version 1, no place_keys) is still read for the yield", async () => {
    const page = pageOf(1);
    const plan = await planned(page, "مصر");
    const funded = structuredClone(plan);
    delete funded.stages[0].engine.place_keys;
    funded.stages[0].engine.funded_recipe_version = 1;
    readsPlace(edit(funded, 20, page));
  });
  it("counter-case legacy: a plan that is not model-first (no compiled.llm) with a place filter and no place_keys is still read for the yield", async () => {
    const page = pageOf(1);
    const plan = await planned(page, "مصر");
    const legacy = structuredClone(plan);
    delete legacy.stages[0].engine.place_keys;
    delete legacy.compiled;
    readsPlace(edit(legacy, 20, page));
  });
});
