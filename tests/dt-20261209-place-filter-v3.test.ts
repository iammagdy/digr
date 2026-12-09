import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ItemStore } from "../agent/src/items/itemStore";
import { ingestRows } from "../agent/src/items/ingest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { planWithLlm, runMap, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { withTrustedPlace } from "../agent/src/llmPlanner/placeBinding";
import type { FieldMap } from "../agent/src/llmPlanner/planner";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { reenforceEditedPlan } from "../src/lib/agentMission/editEnforcement";
import { runnableRecipesOf } from "../src/lib/agentMission/enforcement";
import { applyGapNotes } from "../src/lib/agentMission/gapLines";
import { type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { compileStageConstraints, trustedPlaceFilter } from "../src/lib/agentMission/stageConstraints";
import { placeKeyKind } from "../src/lib/agentMission/places";
import { TRUSTED_PLACE_FIELDS, trustedPlaceFieldsOf, validatePlaceFields } from "../src/lib/treg/placeFields";

// DT-20261209-place-filter-v3 (D-0522): a place asked is enforced on the row's OWN place field (data), per recipe; no place asked changes nothing.
const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, "fixtures/dt-20261207-place-filter-bind/live-plan.json"), "utf8")) as PricedPlan;
const NOW = Date.parse("2026-12-07T02:00:00Z");
type Eng = NonNullable<PricedStage["engine"]> & { mapped_keys?: string[]; place_keys?: string[]; alternatives?: Array<{ mapped_keys?: string[]; place_keys?: string[] }> };

const baseMap = (): FieldMap => ({ fields: { text: ["text"] }, extra: [] } as unknown as FieldMap);
const shape = { isChild: false };

function compile(country: string | null, mutate?: (s: PricedStage) => void) {
  const plan = structuredClone(FIXTURE);
  const stage = plan.stages[0];
  mutate?.(stage);
  const recipes = runnableRecipesOf(stage);
  const s0 = plan.compiled!.llm!.steps[0];
  const ask = { period: s0.period ? { from: s0.period.from, to: s0.period.to } : null, language: (s0.language ?? null) as "ar" | "en" | "other" | null, country, exclude: (s0.exclude ?? []) as ("replies" | "reposts")[] };
  const eng = stage.engine as Eng;
  const cc = compileStageConstraints(ask, recipes, { columns: stage.columns, textColumns: ["text"], isChild: false, unitAr: "بوستات" }, eng.mapped_keys ?? []);
  return { cc, plan, stage, recipes };
}
const trustAll = (keys: string[]) => (s: PricedStage) => {
  const e = s.engine as Eng;
  e.mapped_keys = [...new Set([...(e.mapped_keys ?? []), ...keys])];
  e.place_keys = keys;
  for (const a of e.alternatives ?? []) { a.mapped_keys = [...new Set([...(a.mapped_keys ?? []), ...keys])]; a.place_keys = keys; }
};

describe("DT-20261209-place-filter-v3: data + binding", () => {
  it("D1: trusted list is item-owned, has only valid paths, and every endpoint id is in the catalog", () => {
    const cat = JSON.parse(readFileSync(resolve(__dirname, "../data/treg/treg_catalog_sellable.json"), "utf8"));
    const ids = new Set<string>((cat.endpoints ?? cat).map((e: { id?: string; endpoint_id?: string }) => e.id ?? e.endpoint_id));
    const keys = Object.keys(TRUSTED_PLACE_FIELDS);
    expect(keys.length).toBeGreaterThanOrEqual(40);
    for (const k of keys) { expect(ids.has(k), k).toBe(true); for (const f of trustedPlaceFieldsOf(k)) expect(f.path.split(".").every((s) => s && !/^\d+$/.test(s))).toBe(true); }
  });
  it("D2: validatePlaceFields drops author-owned, array-hop, unknown-kind entries", () => {
    const v = validatePlaceFields({ endpoints: {
      a: { owner: "author", fields: [{ path: "user.location", kind: "city" }] },
      b: { owner: "item", fields: [{ path: "items.0.city", kind: "city" }, { path: "x..y", kind: "city" }, { path: "z", kind: "planet" }] },
      c: { owner: "item", fields: [{ path: "address.city", kind: "city" }] },
    } });
    expect(Object.keys(v)).toEqual(["c"]);
  });
  it("D3: placeKeyKind classifies country/city/address and nothing else", () => {
    expect(placeKeyKind("country")).toBe("country");
    expect(placeKeyKind("city")).toBe("city");
    expect(placeKeyKind("address")).toBe("address");
    expect(placeKeyKind("text")).toBeNull();
  });
  it("B1: place asked + endpoint with trusted fields -> map reads the item's own fields under fixed keys; placeKeys recorded", () => {
    const id = Object.keys(TRUSTED_PLACE_FIELDS).find((k) => trustedPlaceFieldsOf(k).some((f) => f.kind === "city" || f.kind === "address"))!;
    const r = withTrustedPlace(id, baseMap(), true);
    expect(r.placeKeys.length).toBeGreaterThan(0);
    for (const f of trustedPlaceFieldsOf(id).filter((x) => r.placeKeys.includes(x.kind === "country_code" ? "country" : x.kind))) {
      const got = r.map.fields[f.kind === "country_code" || f.kind === "country" ? "country" : f.kind] ?? r.map.extra.find((e) => e.key === f.kind)?.path;
      if (got) expect(got.join(".")).toBeTypeOf("string");
    }
  });
  it("B2: the model's own `country` path (an author's place) is replaced by the item's field, never kept", () => {
    const id = Object.keys(TRUSTED_PLACE_FIELDS).find((k) => trustedPlaceFieldsOf(k).some((f) => f.kind === "country_code" || f.kind === "country"))!;
    const m = baseMap(); (m.fields as Record<string, string[]>).country = ["user", "location"];
    const r = withTrustedPlace(id, m, true);
    expect((r.map.fields as Record<string, string[]>).country.join(".")).not.toBe("user.location");
    expect(r.placeKeys).toContain("country");
  });
  it("B3: endpoint with no trusted field -> map unchanged, placeKeys []", () => {
    const m = baseMap();
    const r = withTrustedPlace("no_such_endpoint", m, true);
    expect(r.map).toBe(m);
    expect(r.placeKeys).toEqual([]);
  });
  it("B4: no place asked -> same map object, no keys (byte-identical)", () => {
    const id = Object.keys(TRUSTED_PLACE_FIELDS)[0];
    const m = baseMap();
    const r = withTrustedPlace(id, m, false);
    expect(r.map).toBe(m);
    expect(JSON.stringify(r.map)).toBe(JSON.stringify(baseMap()));
    expect(r.placeKeys).toEqual([]);
  });
});

describe("DT-20261209-place-filter-v3: filter + card", () => {
  it("F1: country asked, every recipe has a country key -> place filter level full on the common key; no gap", () => {
    const { cc } = compile("eg", trustAll(["country"]));
    const c = cc.constraints.find((x) => x.kind === "place");
    expect(c?.level).toBe("full");
    expect(cc.filters.find((f) => f.kind === "place")).toMatchObject({ kind: "place", field: "country", places: ["EG"] });
    expect(cc.gaps.some((g) => g.cls === "country")).toBe(false);
  });
  it("F2: city asked, recipe has country key only -> none + the existing gap (nothing pretended)", () => {
    const { cc } = compile("cairo", trustAll(["country"]));
    expect(cc.constraints.find((x) => x.kind === "place")?.level).toBe("none");
    expect(cc.filters.some((f) => f.kind === "place")).toBe(false);
    expect(cc.gaps).toContainEqual({ cls: "country", reason: "no_field", level: "none" });
  });
  it("F3: city asked, recipe has a city key -> filter on city/address keys only", () => {
    const { cc } = compile("cairo", trustAll(["country", "city"]));
    expect(cc.filters.find((f) => f.kind === "place")).toMatchObject({ field: "city" });
  });
  it("F4: one recipe without place keys (a fallback) -> none + gap: another recipe's key never proves the primary's", () => {
    const { cc } = compile("eg", (s) => { trustAll(["country"])(s); const e = s.engine as Eng; if (e.alternatives?.[0]) e.alternatives[0].place_keys = []; });
    expect(cc.constraints.find((x) => x.kind === "place")?.level).toBe("none");
    expect(cc.gaps).toContainEqual({ cls: "country", reason: "no_field", level: "none" });
  });
  it("F4b: city asked, primary has country+city but a fallback only country -> none (the common keys decide, not the primary's)", () => {
    expect(trustedPlaceFilter("cairo", [{ mappedKeys: ["country", "city"], placeKeys: ["country", "city"] }, { mappedKeys: ["country"], placeKeys: ["country"] }], shape)).toBeNull();
    expect(trustedPlaceFilter("cairo", [{ mappedKeys: ["country", "city"], placeKeys: ["country", "city"] }, { mappedKeys: ["city"], placeKeys: ["city"] }], shape)).toMatchObject({ field: "city" });
  });
  it("F4c: stored (pinned) rows are a recipe of their own: it keeps the engine's place keys only when EVERY stored row carries them", () => {
    const base = (rows: Array<Record<string, unknown>>) => ({ ...structuredClone(FIXTURE.stages[0]), pinned_rows: rows, spare_rows: [], engine: { ...(FIXTURE.stages[0].engine as object), place_keys: ["country"] } }) as unknown as PricedStage;
    const all = runnableRecipesOf(base([{ id: "1", country: "EG" }, { id: "2", country: "SA" }]));
    expect(all[all.length - 1].placeKeys).toEqual(["country"]);
    const some = runnableRecipesOf(base([{ id: "1", country: "EG" }, { id: "2" }]));
    expect(some[some.length - 1].placeKeys).toEqual([]);
  });
  it("F5: source with no place field at all (model mapped a `country` key itself, no place_keys record) -> none + gap, as in v2", () => {
    const { cc } = compile("eg", (s) => { const e = s.engine as Eng; e.mapped_keys = [...(e.mapped_keys ?? []), "country"]; });
    expect(cc.constraints.find((x) => x.kind === "place")?.level).toBe("none");
    expect(cc.gaps).toContainEqual({ cls: "country", reason: "no_field", level: "none" });
  });
  it("F6: place outside the table -> none + gap", () => {
    expect(trustedPlaceFilter("atlantis", [{ mappedKeys: ["country"], placeKeys: ["country"] }], shape)).toBeNull();
  });
  it("F7: child stage -> not enforced", () => {
    expect(trustedPlaceFilter("eg", [{ mappedKeys: ["country"], placeKeys: ["country"] }], { isChild: true })).toBeNull();
  });
  it("F8: no place asked -> constraints/filters/gaps byte-identical with or without place_keys on the recipe", () => {
    const a = compile(null);
    const b = compile(null, trustAll(["country", "city"]));
    expect(JSON.stringify([b.cc.filters, b.cc.gaps, b.cc.constraints])).toBe(JSON.stringify([a.cc.filters, a.cc.gaps, a.cc.constraints]));
  });
  it("F9: card parity seals clean for an enforced place (chip + condition agree)", () => {
    const { cc, plan, stage } = compile("eg", trustAll(["country"]));
    const box = { notes_ar: [...(plan.notes_ar ?? [])] };
    applyGapNotes(box, cc.gaps);
    const p2: PricedPlan = { ...plan, notes_ar: box.notes_ar, stages: [{ ...stage, filters: cc.filters }], compiled: { ...plan.compiled!, conditions: { ...plan.compiled!.conditions!, named: false, topic: false, period: cc.constraints.some((c) => c.kind === "period" && c.level === "full"), language: cc.constraints.some((c) => c.kind === "language" && c.level === "full"), country: cc.constraints.some((c) => c.kind === "place" && c.level === "full"), replies: cc.constraints.some((c) => c.kind === "exclude_replies" && c.level === "full"), reposts: cc.constraints.some((c) => c.kind === "exclude_reposts" && c.level === "full") }, constraints: { [stage.key]: cc.constraints } } };
    expect(sealCardParity(p2).issues).toEqual([]);
  });
});

describe("DT-20261209-place-filter-v3: ingest (delivered rows only)", () => {
  const rows = (items: Array<Record<string, unknown>>) => items.map((x, i) => ({ id: `r${i}`, text: `منشور ${i}`, author: "a", username: "u", posted_at: "2026-12-04T10:00:00Z", link: `https://x/${i}`, c_url: `https://x/${i}`, likes: 1, language: "ar", x_is_reply: false, ...x }));
  async function run(country: string | null, data: Array<Record<string, unknown>>, mutate?: (s: PricedStage) => void) {
    const { cc, plan, stage } = compile(country, mutate);
    const p2: PricedPlan = { ...plan, stages: [{ ...stage, filters: cc.filters }] };
    const store = createMemoryStore();
    const m = newMission({ id: "msn_pf3", user_id: "u-test", status: "executing", plan: p2 });
    store.missions.set(m.id, m);
    const items = await ItemStore.open(store, m.id);
    const res = await ingestRows({ items, plan: p2, addEvent: async () => undefined }, { ...stage, filters: cc.filters, relevance: undefined } as unknown as Parameters<typeof ingestRows>[1], rows(data), { raw: true, now: NOW, targetRows: 50 });
    const ex = [...items.stage(stage.key).items.values()].filter((i) => i.state === "excluded");
    return { res, ex };
  }
  it("I1: matching kept, non-matching dropped, unknown dropped; only kept rows are accepted (charged rows = delivered rows)", async () => {
    const { res, ex } = await run("eg", [{ country: "EG" }, { country: "مصر" }, { country: "SA" }, { country: "" }, {}], trustAll(["country"]));
    expect(res.counts.accepted).toBe(2);
    expect(ex.filter((i) => i.reason === "filter_place")).toHaveLength(3);
  });
  it("I2: city asked, item has only a country -> nothing silently dropped (filter not created), all pass", async () => {
    const { res, ex } = await run("cairo", [{ country: "EG" }, { country: "SA" }], trustAll(["country"]));
    expect(res.counts.accepted).toBe(2);
    expect(ex.filter((i) => i.reason === "filter_place")).toHaveLength(0);
  });
  it("I3: city asked, city key present -> city rows kept, others dropped", async () => {
    const { res } = await run("cairo", [{ city: "Cairo" }, { city: "القاهرة" }, { city: "Riyadh" }], trustAll(["country", "city"]));
    expect(res.counts.accepted).toBe(2);
  });
  it("I4: no place asked -> every row accepted regardless of place values", async () => {
    const { res } = await run(null, [{ country: "EG" }, { country: "SA" }, {}], trustAll(["country"]));
    expect(res.counts.accepted).toBe(3);
  });
  it("I5: content place vs author place — only the row's own `country` key decides; an author_country column is ignored", async () => {
    const { res } = await run("eg", [{ country: "SA", author_country: "EG" }, { country: "EG", author_country: "SA" }], trustAll(["country"]));
    expect(res.counts.accepted).toBe(1);
  });
});

describe("DT-20261209-place-filter-v3: planner end to end (scripted model, real catalog)", () => {
  const catalog = loadTregCatalog();
  const vid = (i: number, region: string) => ({ author: `a${i}`, caption: `فيديو ${i}`, comments: 1, createdUtc: 1789438609, id: `76855${i}`, likes: 5, region, saves: 1, shares: 1, views: 100 });
  const page = { output: { data: { nextCursor: "c2", videos: Array.from({ length: 12 }, (_, i) => vid(i + 1, i % 3 === 1 ? "SA" : "EG")) } } };
  const step = (country?: string) => ({ key: "videos", title_ar: "الفيديوهات", platform: "tiktok", capability: "tiktok.search.videos", parent: null, deliver: true, count: { total: 10, per_parent: null, all: false }, source: null, topic: "الأكل", search_terms: ["أكل"], period: null, ...(country ? { country } : {}) });
  const understood = (country?: string) => ({ decision: "plan", understanding_ar: "فيديوهات تيك توك عن الأكل.", assumptions_ar: [], steps: [step(country)] });
  const choice = { options: [{ endpoint_id: "anyapi.tiktok.search.videos", params: { query: "أكل" }, cursor_input: "cursor", parent_input: null, more_params: [] }] };
  const mapOf = (extra: Record<string, string[]> = {}) => ({ fields: { id: ["id"], text: ["caption"], author: ["author"], posted_at: ["createdUtc"], likes: ["likes"], ...extra }, link_template: null, extra: [] });
  async function plan(country?: string, modelMap = mapOf()) {
    const answers: Record<string, unknown[]> = { request_plan: [understood(country)], tool_choice: [choice], field_map: [modelMap] };
    const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
    const deps: LlmPlannerDeps = {
      model, catalog, access: null, today: "2026-12-09",
      probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 12, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
      readPage: async () => page,
    };
    return planWithLlm({ words: ["فيديوهات أكل"], request: "" }, deps);
  }
  it("P1: country asked -> the recipe's map reads the item's `region`, the recipe records place_keys, the card says the place is enforced", async () => {
    const r = await plan("مصر");
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const st = r.plan.stages[0];
    const eng = st.engine as Eng;
    expect(eng.place_keys).toEqual(["country"]);
    expect(runMap(eng.map_code, page)[0]).toMatchObject({ country: "مصر" });
    const recipes = runnableRecipesOf(st);
    expect(recipes.every((x) => (x.placeKeys ?? []).includes("country"))).toBe(true);
    expect(st.filters?.find((f) => f.kind === "place")).toMatchObject({ field: "country", level: "full" });
    expect(r.plan.compiled?.constraints?.videos?.find((c) => c.kind === "place")?.level).toBe("full");
  });
  it("P2: the model mapped `country` to some other path -> code replaces it with the item's `region`", async () => {
    const r = await plan("مصر", mapOf({ country: ["author"] }));
    if (r.kind !== "plan") throw new Error("no plan");
    expect(runMap((r.plan.stages[0].engine as Eng).map_code, page).slice(0, 3).map((x) => x.country)).toEqual(["مصر", "السعودية", "مصر"]);
  });
  it("P6: further input sets of the same tool (alternatives) carry the same place_keys, so the filter is bound for every recipe", async () => {
    const withMore = { options: [{ ...choice.options[0], more_params: [{ query: "طعام" }] }] };
    const answers: Record<string, unknown[]> = { request_plan: [understood("مصر")], tool_choice: [withMore], field_map: [mapOf()] };
    const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
    const deps: LlmPlannerDeps = { model, catalog, access: null, today: "2026-12-09", probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 12, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }), readPage: async () => page };
    const r = await planWithLlm({ words: ["فيديوهات أكل"], request: "" }, deps);
    if (r.kind !== "plan") throw new Error("no plan");
    const eng = r.plan.stages[0].engine as Eng;
    expect((eng.alternatives ?? []).length).toBeGreaterThan(0);
    for (const a of eng.alternatives ?? []) expect(a.place_keys).toEqual(["country"]);
    expect(r.plan.stages[0].filters?.some((f) => f.kind === "place")).toBe(true);
  });
  it("P3: no place asked -> the plan has no place key, no place filter, no country column (the same plan as before)", async () => {
    const r = await plan(undefined);
    if (r.kind !== "plan") throw new Error("no plan");
    const st = r.plan.stages[0];
    expect((st.engine as Eng).place_keys).toBeUndefined();
    expect(st.filters?.some((f) => f.kind === "place") ?? false).toBe(false);
    expect(runMap((st.engine as Eng).map_code, page)[0]).not.toHaveProperty("country");
  });
  it("P4: a place asked on a source with no trusted place field -> not enforced, the honest gap line is on the card", async () => {
    const r = await plan("مصر");
    if (r.kind !== "plan") throw new Error("no plan");
    const st = r.plan.stages[0];
    // same plan, the recipe's trusted record removed (what a source outside the data looks like)
    const eng = st.engine as Eng; delete eng.place_keys; for (const a of eng.alternatives ?? []) delete a.place_keys;
    const cc = compileStageConstraints({ period: null, language: null, country: "مصر", exclude: [] }, runnableRecipesOf(st), { columns: st.columns, textColumns: ["text"], isChild: false, unitAr: "فيديوهات" }, eng.mapped_keys ?? []);
    expect(cc.filters.some((f) => f.kind === "place")).toBe(false);
    expect(cc.gaps).toContainEqual({ cls: "country", reason: "no_field", level: "none" });
  });
  it("P5: the planned stage + its own mapped rows through ingest -> only the asked country is delivered (8 of 12), the rest are rejected as filter_place", async () => {
    const r = await plan("مصر");
    if (r.kind !== "plan") throw new Error("no plan");
    const st = r.plan.stages[0];
    const rows = runMap((st.engine as Eng).map_code, page);
    const store = createMemoryStore();
    const m = newMission({ id: "msn_pf3_e2e", user_id: "u-test", status: "executing", plan: r.plan });
    store.missions.set(m.id, m);
    const items = await ItemStore.open(store, m.id);
    const res = await ingestRows({ items, plan: r.plan, addEvent: async () => undefined }, { ...st, relevance: undefined } as unknown as Parameters<typeof ingestRows>[1], rows, { raw: true, now: Date.parse("2026-12-09T10:00:00Z"), targetRows: 12 });
    const ex = [...items.stage(st.key).items.values()].filter((i) => i.state === "excluded");
    expect(res.counts.accepted).toBe(8);
    expect(ex.filter((i) => i.reason === "filter_place")).toHaveLength(4);
  });
  it("E1: an edit of a planned place-filtered plan keeps the trusted place filter (re-derived, level full)", async () => {
    const r = await plan("مصر");
    if (r.kind !== "plan") throw new Error("no plan");
    const out = reenforceEditedPlan(r.plan);
    if (!out.ok) throw new Error("refused");
    expect(out.plan.stages[0].filters?.find((f) => f.kind === "place")).toMatchObject({ field: "country" });
    expect(out.plan.compiled?.constraints?.videos?.find((c) => c.kind === "place")?.level).toBe("full");
  });
  it("E2: an edit where one recipe has no place_keys removes the place filter and says none (a stored place filter of an earlier build never survives an edit)", async () => {
    const r = await plan("مصر");
    if (r.kind !== "plan") throw new Error("no plan");
    const plan2 = structuredClone(r.plan);
    delete (plan2.stages[0].engine as Eng).place_keys;
    const out = reenforceEditedPlan(plan2);
    if (!out.ok) throw new Error("refused");
    expect(out.plan.stages[0].filters?.some((f) => f.kind === "place") ?? false).toBe(false);
    expect(out.plan.compiled?.constraints?.videos?.find((c) => c.kind === "place")?.level).toBe("none");
  });
});
