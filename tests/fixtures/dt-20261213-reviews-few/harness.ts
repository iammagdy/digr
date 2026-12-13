import { readFileSync } from "node:fs";
import { planWithLlm, type LlmPlanResult } from "../../../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../../../src/lib/treg/catalog";

/** DT-20261213-reviews-few: the scripted planner harness shared by the replay and golden suites (anonymized fixtures only). */
export const fixture = (name: string): { output: { data: { items: Array<Record<string, unknown>> } } } =>
  JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));
export const rowsOf = (name: string): Array<Record<string, unknown>> => fixture(name).output.data.items;

export type ModelCall = { tool: string; user: string };
export type Script = {
  words: string[];
  /** per tool name: a queue of answers (shifted) or a function of the call; an empty queue answers null */
  answers: Record<string, unknown[] | ((call: ModelCall, n: number) => unknown)>;
  /** per endpoint id: the page that probe returns */
  pages: Record<string, { rows: Array<Record<string, unknown>>; hasMore?: boolean; nextCursor?: string | null }>;
  /** a later probe of the same endpoint (second input set / next page) */
  laterPages?: Record<string, Array<{ rows: Array<Record<string, unknown>>; hasMore?: boolean; nextCursor?: string | null } | "error">>;
  exchanges?: unknown;
};
export type Recorded = { result: LlmPlanResult; calls: ModelCall[]; probes: Array<{ id: string; params: Record<string, unknown> }>; logs: string[] };

export async function runScript(script: Script): Promise<Recorded> {
  const calls: ModelCall[] = [];
  const probes: Recorded["probes"] = [];
  const logs: string[] = [];
  const counts = new Map<string, number>();
  const pages = new Map<string, unknown>();
  const later = new Map(Object.entries(script.laterPages ?? {}).map(([k, v]) => [k, [...v]]));
  let n = 0;
  const result = await planWithLlm({ words: script.words, request: "", ...(script.exchanges ? { exchanges: script.exchanges as never } : {}) } as never, {
    model: async ({ tool, user }) => {
      calls.push({ tool: tool.name, user });
      const a = script.answers[tool.name];
      const k = counts.get(tool.name) ?? 0; counts.set(tool.name, k + 1);
      const next = typeof a === "function" ? a({ tool: tool.name, user }, k) : (a ?? []).shift();
      return next === undefined || next === null ? null : { input: next, costUsd: 0.001 };
    },
    catalog: loadTregCatalog(), access: null, today: "2026-12-13",
    probe: async (id, params) => {
      probes.push({ id, params });
      n += 1; const call_id = `call_${n}`;
      const q = later.get(id);
      const first = script.pages[id];
      const page = q && q.length > 0 && probes.filter((p) => p.id === id).length > 1 ? q.shift()! : first;
      if (!page || page === "error") return { ok: false, call_id, http_status: 500, rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: null } as never;
      pages.set(call_id, { output: { found: true, data: { items: page.rows } } });
      return { ok: true, call_id, http_status: 200, rows_in_page: page.rows.length, has_more: Boolean(page.hasMore), next_cursor: page.nextCursor ?? null, shape: null, first_rows: [], warnings: [], saved: call_id } as never;
    },
    readPage: async (id) => pages.get(id) ?? null,
    log: (line) => { logs.push(line); },
  });
  return { result, calls, probes, logs };
}

/** The shared request_plan answers (a lookup find_place + the reviews child) and the maps endpoints of the fixture. */
export const SEARCH_ID = "anyapi.google.serp.maps";
export const REVIEWS_ID = "anyapi.google.maps.reviews";
export const lookupReviewsPlan = (over: { total?: number; topic?: string; reviewsTopic?: string; lookupTopic?: string | null; lookupSource?: string | null } = {}): unknown => ({
  decision: "plan", understanding_ar: "تقييمات مطعم ماما نورة في الرياض على خرائط جوجل.", assumptions_ar: [], accepts_available: false,
  steps: [
    { key: "find_place", title_ar: "المطعم", platform: "google", capability: "google.serp.maps", parent: null, deliver: false, count: { total: 1, per_parent: null, all: false }, ...(over.lookupTopic === null ? {} : { topic: over.lookupTopic ?? "مطعم ماما نورة الرياض" }), ...(over.lookupSource ? { source: { kind: "name", value: over.lookupSource } } : {}), search_terms: ["ماما نورة"] },
    { key: "reviews", title_ar: "التقييمات", platform: "google", capability: "google.maps.reviews", parent: "find_place", deliver: true, count: { total: over.total ?? 20, per_parent: null, all: false }, order: "newest", ...(over.reviewsTopic === undefined ? { topic: "تقييمات مطعم ماما نورة" } : over.reviewsTopic ? { topic: over.reviewsTopic } : {}), search_terms: [] },
  ],
});
export const lookupToolChoices = (): unknown[] => [
  { options: [{ endpoint_id: SEARCH_ID, params_json: JSON.stringify({ query: "مطعم ماما نورة", location: "الرياض" }) }] },
  { options: [{ endpoint_id: REVIEWS_ID, params_json: JSON.stringify({ limit: 100 }), parent_input: { param: "placeId", from_field: "id" } }] },
];
export const lookupFieldMaps = (): unknown[] => [
  { fields: { id: ["placeId"], text: ["name"] }, extra: [] },
  { fields: { id: ["reviewId"], text: ["text"], rating: ["rating"] }, extra: [] },
];

/** R6 (one top-level maps search, a topic, no lookup, a sample judge) and R9 (a lookup by source value only, one option, terminal search page): the two customer-visible guarantees pinned before any planner edit. */
export const scriptR6 = (): Script => ({
  words: ["مطاعم مندي بالرياض"],
  answers: {
    request_plan: [{ decision: "plan", understanding_ar: "مطاعم مندي في الرياض من خرائط جوجل.", assumptions_ar: [], accepts_available: false, steps: [
      { key: "places", title_ar: "المطاعم", platform: "google", capability: "google.serp.maps", parent: null, deliver: true, count: { total: 2, per_parent: null, all: false }, topic: "مندي", search_terms: ["مندي"] },
    ] }],
    tool_choice: [{ options: [{ endpoint_id: SEARCH_ID, params_json: JSON.stringify({ query: "مندي", location: "الرياض" }) }] }],
    field_map: [{ fields: { id: ["placeId"], text: ["name"] }, extra: [] }],
    judge_sample: [{ matching_indices: [0, 2] }],
  },
  pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") } },
});
export const scriptR9 = (): Script => ({
  words: ["هاتلي تقييمات مطعم ماما نورة بالرياض"],
  answers: {
    request_plan: [lookupReviewsPlan({ lookupTopic: null, lookupSource: "ماما نورة" })],
    tool_choice: lookupToolChoices(),
    field_map: lookupFieldMaps(),
    pick_item: [{ index: 1 }],
    item_conditions: [null],
  },
  pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: { rows: rowsOf("reviews_page.json") } },
});
