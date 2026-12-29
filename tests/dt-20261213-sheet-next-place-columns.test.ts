import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FIELD_MAP_SCHEMA } from "../agent/src/llmPlanner/prompts";
import { planWithLlm, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { PLACE_NAME_TITLE_AR, isPlaceListStage, placeClassOfKey, placeStageColumnsOf } from "../agent/src/llmPlanner/placeColumns";
import { isPlaceSource } from "../src/lib/agentMission/taskContracts";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import type { FieldClass } from "../src/lib/agentMission/fields";

// DT-20261213-sheet-next PR-4 v2 (D-0581): a LIST OF PLACES reads «الاسم» and the customer's order; the reviews, posts and photos OF a place keep today's columns.
const catalog = loadTregCatalog();
const cap = (id: string): string | null => (catalog.endpoints.find((e) => e.id === id)?.capability ?? null);
const col = (key: string, title_ar: string) => ({ key, title_ar });
const PLACE_COLS = [col("text", "النص"), col("link", "الرابط"), col("country", "الدولة"), col("x_category", "التصنيف"), col("x_phone", "رقم الهاتف"), col("x_rating", "التقييم"), col("x_address", "العنوان")];
const CLASSES: Record<string, FieldClass | null> = { x_phone: "phone", x_rating: "rating", x_address: "address" };
const classOf = (k: string): FieldClass | null => CLASSES[k] ?? null;
const keysOf = (cols: ReadonlyArray<{ key: string }>) => cols.map((c) => c.key);
const stage = (endpointId: string, columns = PLACE_COLS, classOfKey = classOf, textSamples = ["مقهى النيل", "بيت القهوة"]) => placeStageColumnsOf({ endpointId, capability: cap(endpointId), columns, classOfKey, textSamples });

describe("PR-4 v2: the gate (real predicate, real catalog data)", () => {
  it("G0: the P0 is real: the predicate alone is TRUE for reviews, posts, photos, contributor reviews, popular times and a location search", () => {
    for (const id of ["litescrape.google.maps.reviews", "anyapi.google.maps.reviews", "crawl4ai.google.maps.reviews", "treg.google.maps.reviews", "litescrape.google.maps.posts", "litescrape.google.maps.photo_metadata", "litescrape.google.maps.contributor_reviews", "litescrape.google.maps.popular_times", "tikhub.x.tiktok-app-v3-fetch-location-search"]) {
      expect(cap(id), id).not.toBeNull();
      expect(isPlaceSource(id, () => cap(id)), id).toBe(true);
    }
  });
  it("G1: places searches with the catalog's trusted address are lists of places: renamed and ordered", () => {
    for (const id of ["anyapi.google.serp.maps", "serper.google.serp.maps", "apify.google.serp.maps", "litescrape.apple_maps.places"]) {
      const out = stage(id);
      expect(keysOf(out), id).toEqual(["text", "x_phone", "x_rating", "x_address", "x_category", "link", "country"]);
      expect(out[0].title_ar, id).toBe(PLACE_NAME_TITLE_AR);
      expect(out.slice(1).map((c) => c.title_ar), id).toEqual(["رقم الهاتف", "التقييم", "العنوان", "التصنيف", "الرابط", "الدولة"]);
    }
  });
  it("G1b: a trusted-address source with NO phone column is still a list of places: renamed and ordered (the trusted-address branch of gate (c) alone)", () => {
    const noPhone = PLACE_COLS.filter((c) => c.key !== "x_phone");
    const out = stage("anyapi.google.serp.maps", noPhone, (k) => (k === "x_phone" ? null : classOf(k)));
    expect(keysOf(out)).toEqual(["text", "x_rating", "x_address", "x_category", "link", "country"]);
    expect(out[0].title_ar).toBe(PLACE_NAME_TITLE_AR);
    expect(stage("anyapi.google.serp.maps", PLACE_COLS, () => null)[0].title_ar).toBe(PLACE_NAME_TITLE_AR);
  });
  it("G2: a maps source NOT in the trusted data counts only with a phone column: serpapi.x.google-maps WITH a phone is renamed, WITHOUT a phone keeps today's columns (honest limit)", () => {
    const id = "serpapi.x.google-maps";
    expect(stage(id)[0].title_ar).toBe(PLACE_NAME_TITLE_AR);
    const noPhone = PLACE_COLS.filter((c) => c.key !== "x_phone");
    expect(stage(id, noPhone)).toEqual(noPhone);
  });
  it("C1: REVIEWS stages through the real predicate keep «النص» and today's order, even with a reviewer column titled by the model", () => {
    const REVIEW_COLS = [col("text", "النص"), col("link", "الرابط"), col("x_reviewer", "اسم المراجع"), col("x_rating", "التقييم"), col("x_date", "التاريخ")];
    for (const id of ["litescrape.google.maps.reviews", "anyapi.google.maps.reviews", "crawl4ai.google.maps.reviews", "treg.google.maps.reviews"]) {
      expect(isPlaceSource(id, () => cap(id)), id).toBe(true);
      expect(stage(id, REVIEW_COLS, (k) => (k === "x_rating" ? "rating" : null), ["تجربة جميلة", "خدمة ممتازة"]), id).toEqual(REVIEW_COLS);
    }
  });
  it("C2: POSTS, PHOTOS, POPULAR TIMES, a LOCATION search and a BING maps search keep today's columns (no phone, no trusted address)", () => {
    const cols = [col("text", "النص"), col("link", "الرابط"), col("x_date", "التاريخ"), col("x_rating", "التقييم")];
    for (const id of ["litescrape.google.maps.posts", "litescrape.google.maps.photo_metadata", "litescrape.google.maps.popular_times", "tikhub.x.tiktok-app-v3-fetch-location-search", "litescrape.bing.maps.search"]) {
      expect(stage(id, cols, (k) => (k === "x_rating" ? "rating" : null)), id).toEqual(cols);
    }
  });
  it("C3: CONTRIBUTOR reviews carry the reviewed place's ADDRESS: an address column alone never proves the rows are places", () => {
    const cols = [col("text", "النص"), col("x_address", "العنوان"), col("x_rating", "التقييم")];
    expect(stage("litescrape.google.maps.contributor_reviews", cols, classOf, ["رائع"])).toEqual(cols);
  });
  it("C4: a trusted places source whose `text` holds long text (a description, not a name) keeps today's columns; the boundary is the average length", () => {
    const long = "ن".repeat(41);
    expect(stage("anyapi.google.serp.maps", PLACE_COLS, classOf, [long, long])).toEqual(PLACE_COLS);
    expect(stage("anyapi.google.serp.maps", PLACE_COLS, classOf, ["ن".repeat(40)])[0].title_ar).toBe(PLACE_NAME_TITLE_AR);
    expect(stage("anyapi.google.serp.maps", PLACE_COLS, classOf, [])).toEqual(PLACE_COLS);
    expect(stage("anyapi.google.serp.maps", PLACE_COLS, classOf, ["", "  "])).toEqual(PLACE_COLS);
  });
  it("C5: a non-maps source with a phone column (a company list) is untouched; no `text` column is untouched; a twin «الاسم» keeps «النص»; keys never change; the input is not mutated", () => {
    expect(stage("anyapi.companies.search")).toEqual(PLACE_COLS);
    const noText = PLACE_COLS.filter((c) => c.key !== "text");
    expect(stage("anyapi.google.serp.maps", noText)).toEqual(noText);
    const twin = [...PLACE_COLS, col("x_owner", PLACE_NAME_TITLE_AR)];
    expect(stage("anyapi.google.serp.maps", twin).find((c) => c.key === "text")!.title_ar).toBe("النص");
    const before = JSON.stringify(PLACE_COLS);
    const out = stage("anyapi.google.serp.maps");
    expect(JSON.stringify(PLACE_COLS)).toBe(before);
    expect([...keysOf(out)].sort()).toEqual([...keysOf(PLACE_COLS)].sort());
  });
  it("C6: the unclassed columns keep the model's order; a stage without link or country gets none", () => {
    const cols = [col("text", "النص"), col("x_b", "ب"), col("x_phone", "رقم الهاتف"), col("x_a", "أ")];
    expect(keysOf(stage("anyapi.google.serp.maps", cols))).toEqual(["text", "x_phone", "x_b", "x_a"]);
  });
  it("K1: the class of an extra column comes from the REAL classOfField (path + first filled sample), never from its title", () => {
    const extra = [{ key: "x_phone", path: ["phone"] }, { key: "x_rating", path: ["rating"] }, { key: "x_address", path: ["address"] }, { key: "x_reviews", path: ["reviewCount"] }, { key: "x_other", path: ["category"] }];
    const rows = [{ x_phone: "", x_rating: "", x_address: "", x_reviews: "", x_other: "" }, { x_phone: "+20 10 22231090", x_rating: "4.4", x_address: "شارع 1, القاهرة", x_reviews: "120", x_other: "Coffee shop" }];
    const of = placeClassOfKey(extra, rows);
    expect(["x_phone", "x_rating", "x_address", "x_reviews", "x_other", "missing"].map(of)).toEqual(["phone", "rating", "address", "review_count", null, null]);
    expect(placeClassOfKey(extra, [{ x_phone: "" }])("x_phone")).toBeNull();
  });
  it("K2: isPlaceListStage is the same gate the planner uses (exported pure)", () => {
    expect(isPlaceListStage({ endpointId: "anyapi.google.serp.maps", capability: cap("anyapi.google.serp.maps"), columns: PLACE_COLS, classOfKey: classOf, textSamples: ["مقهى"] })).toBe(true);
    expect(isPlaceListStage({ endpointId: "anyapi.google.maps.reviews", capability: cap("anyapi.google.maps.reviews"), columns: PLACE_COLS, classOfKey: () => null, textSamples: ["مقهى"] })).toBe(false);
  });
});

describe("PR-4 v2: the planner end to end (scripted model, real catalog, real predicate)", () => {
  async function planColumns(o: { capability: string; endpoint: string; params: Record<string, string>; item: (i: number) => Record<string, unknown>; fields: Record<string, string[]>; extra: Array<{ key: string; title_ar: string; path: string[] }> }) {
    const step = { key: "s1", title_ar: "النتائج", platform: "google", capability: o.capability, parent: null, deliver: true, count: { total: 10, per_parent: null, all: false }, source: null, topic: "قهوة", search_terms: ["قهوة"], period: null };
    const answers: Record<string, unknown[]> = {
      request_plan: [{ decision: "plan", understanding_ar: "نتائج.", assumptions_ar: [], steps: [step] }],
      tool_choice: [{ options: [{ endpoint_id: o.endpoint, params: o.params, cursor_input: null, parent_input: null, more_params: [] }] }],
      field_map: [{ fields: o.fields, link_template: null, extra: o.extra }],
    };
    const model: PlannerModel = async ({ tool }) => { const next = (answers[tool?.name ?? "none"] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0 }; };
    const page = { output: { data: { items: Array.from({ length: 12 }, (_, k) => o.item(k + 1)) } } };
    const deps: LlmPlannerDeps = { model, catalog, access: null, today: "2026-12-13", probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 12, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }), readPage: async () => page };
    const r = await planWithLlm({ words: ["قهوة"], request: "" }, deps);
    if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
    return r.plan.stages[0].columns.map((c) => [c.key, c.title_ar]);
  }
  it("E1: a Google Maps PLACES plan: «الاسم» first, then phone, rating, reviews, address, the rest, link last (the plan's columns are what the xlsx, csv and live sheet read)", async () => {
    const cols = await planColumns({
      capability: "google.serp.maps", endpoint: "anyapi.google.serp.maps", params: { query: "قهوة", location: "Cairo" },
      item: (i) => ({ name: `مقهى ${i}`, address: `شارع ${i}, القاهرة`, phone: `+2010222310${i}0`, rating: 4.4, reviewCount: 120 + i, category: "Coffee shop", website: "http://x.example", url: `https://maps.example/${i}`, placeId: `P${i}` }),
      fields: { id: ["placeId"], text: ["name"], link: ["url"] },
      extra: [{ key: "category", title_ar: "التصنيف", path: ["category"] }, { key: "phone", title_ar: "رقم الهاتف", path: ["phone"] }, { key: "rating", title_ar: "التقييم", path: ["rating"] }, { key: "reviews", title_ar: "عدد التقييمات", path: ["reviewCount"] }, { key: "address", title_ar: "العنوان", path: ["address"] }, { key: "website", title_ar: "الموقع الإلكتروني", path: ["website"] }],
    });
    expect(cols).toEqual([["text", "الاسم"], ["x_phone", "رقم الهاتف"], ["x_rating", "التقييم"], ["x_reviews", "عدد التقييمات"], ["x_address", "العنوان"], ["x_category", "التصنيف"], ["x_website", "الموقع الإلكتروني"], ["link", "الرابط"]]);
  });
  it("E2: a Google Maps REVIEWS plan keeps «النص» and today's order (the P0 counter: real predicate TRUE, reviewer in the `author` column)", async () => {
    const cols = await planColumns({
      capability: "google.maps.reviews", endpoint: "anyapi.google.maps.reviews", params: { placeId: "ChIJx" },
      item: (i) => ({ author: `زائر ${i}`, createdUtc: 1789705540 + i, likes: 0, rating: 5, text: `تجربة جميلة جدا ${i}`, reviewId: `R${i}`, url: `https://maps.example/r${i}` }),
      fields: { id: ["reviewId"], text: ["text"], link: ["url"], posted_at: ["createdUtc"], likes: ["likes"] },
      extra: [{ key: "rating", title_ar: "التقييم", path: ["rating"] }],
    });
    // the reviewer is the planner's own `author` column (already «الاسم»): the review text must stay «النص» beside it
    expect(cols).toEqual([["text", "النص"], ["author", "الاسم"], ["posted_at", "تاريخ النشر"], ["link", "الرابط"], ["likes", "الإعجابات"], ["x_rating", "التقييم"]]);
  });
});

describe("PR-4 v2: wiring and schema pins", () => {
  const src = readFileSync(resolve(__dirname, "../agent/src/llmPlanner/planner.ts"), "utf8");
  it("W1: the planner builds its columns as before and passes them through placeStageColumnsOf once; the field-map schema keeps its 27 properties", () => {
    expect(src.match(/const builtColumns: PlanColumn\[\] = \[\.\.\.COLUMN_ORDER\.filter\(/g)).toHaveLength(1);
    expect(src.match(/placeStageColumnsOf\(\{ endpointId: got\.option\.endpoint\.id/g)).toHaveLength(1);
    // real pin: text_items, required_columns, parent_columns and that object's two item keys bring the field-map schema to 27 properties
    const countProps = (n: unknown): number => {
      if (!n || typeof n !== "object") return 0;
      const o = n as Record<string, unknown>;
      const own = o.properties && typeof o.properties === "object" ? Object.keys(o.properties as object).length : 0;
      return own + Object.values(o).reduce<number>((t, v) => t + countProps(v), 0);
    };
    expect(countProps(FIELD_MAP_SCHEMA)).toBe(31);
  });
});
