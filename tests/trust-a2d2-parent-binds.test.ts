import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import * as planner from "../agent/src/llmPlanner/planner";
import { FIELD_MAP_SCHEMA, FIELD_MAP_SYSTEM } from "../agent/src/llmPlanner/prompts";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { applyPaidSourcesSide, cheaperPaidSourcesDefault, customerPlanView, stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { billedUnits, peopleWithoutRequestedContact } from "../src/lib/agentMission/billableRows";
import { findFilterFields } from "../src/lib/agentMission/filters";
import { mediaFieldsOf } from "../src/lib/agentMission/mediaProof";
import { isPlaceEvidenceKey } from "../src/lib/agentMission/places";
import { chooseIdField, textKeyOf } from "../src/lib/agentMission/contract";
import { sealJobCopies } from "../src/lib/treg/asyncJobs";
import type { LlmPlannerDeps, PlannerModel } from "../agent/src/llmPlanner/planner";
import type { ReviewCall } from "../agent/src/review";

/**
 * DT-20261227-trust-data A2d-2. Scripted answers only. No new customer Arabic.
 * P1, I2 and F2 pin today's bytes. The rest is red until parent binds exist.
 */
const PARENT_PROMPT_4 = "Tool: crawl4ai.reddit.post.comments — Every comment Reddit sends for one post, flattened in reading order: author, score, text, depth in the thread, time, id, the parent's id and the comment's own link. `url` is the post's page or its id; `sort` top, best, new, controversial or old; `limit` caps the rows (up to about 500). `session` (yo\nItems of this step: التعليقات (reddit.post.comments)\nParent columns: title, link\n\nSample items:\n{\"id\":\"c0\",\"text\":\"تعليق 0 على 0\",\"author\":\"u0\",\"created\":\"2026-08-31T09:51:27Z\",\"score\":0,\"parent_ref\":\"https://www.reddit.com/r/egypt/comments/p0/x/\",\"post_ref\":\"p0\"}\n{\"id\":\"c1\",\"text\":\"تعليق 1 على 1\",\"author\":\"u1\",\"created\":\"2026-08-31T09:51:27Z\",\"score\":1,\"parent_ref\":\"https://www.reddit.com/r/egypt/comments/p1/x/\",\"post_ref\":\"p1\"}";
const PARENT_PROMPT_3 = "Tool: crawl4ai.reddit.post.comments — Every comment Reddit sends for one post, flattened in reading order: author, score, text, depth in the thread, time, id, the parent's id and the comment's own link. `url` is the post's page or its id; `sort` top, best, new, controversial or old; `limit` caps the rows (up to about 500). `session` (yo\nItems of this step: التعليقات (reddit.post.comments)\n\nSample items:\n{\"id\":\"c0\",\"text\":\"تعليق 0 على 0\",\"author\":\"u0\",\"created\":\"2026-08-31T09:51:27Z\",\"score\":0,\"parent_ref\":\"https://www.reddit.com/r/egypt/comments/p0/x/\",\"post_ref\":\"p0\"}\n{\"id\":\"c1\",\"text\":\"تعليق 1 على 1\",\"author\":\"u1\",\"created\":\"2026-08-31T09:51:27Z\",\"score\":1,\"parent_ref\":\"https://www.reddit.com/r/egypt/comments/p1/x/\",\"post_ref\":\"p1\"}";
const PARENT_STAGES = "[{\"key\":\"posts\",\"title_ar\":\"المنشورات\",\"endpoint_id\":\"scrapecreators.reddit.search.posts\",\"capability\":\"reddit.search.posts\",\"expected_rows\":3,\"planned_rows\":3,\"parent_key\":null,\"deliver\":true,\"columns\":[{\"key\":\"text\",\"title_ar\":\"النص\"},{\"key\":\"title\",\"title_ar\":\"العنوان\"},{\"key\":\"author\",\"title_ar\":\"الاسم\"},{\"key\":\"posted_at\",\"title_ar\":\"تاريخ النشر\"},{\"key\":\"link\",\"title_ar\":\"الرابط\"},{\"key\":\"likes\",\"title_ar\":\"الإعجابات\"},{\"key\":\"comments_count\",\"title_ar\":\"عدد التعليقات\"},{\"key\":\"x_subreddit\",\"title_ar\":\"المجتمع\"}],\"sample_rows\":[{\"id\":\"p0\",\"text\":\"نص المنشور\",\"title\":\"منشور عن الذكاء الاصطناعي 0\",\"author\":\"user0\",\"posted_at\":\"2026-07-27T15:52:58.000Z\",\"link\":\"https://www.reddit.com/r/egypt/comments/p0/x/\",\"likes\":10,\"comments_count\":5,\"c_id\":\"p0\",\"c_url\":\"https://www.reddit.com/r/egypt/comments/p0/x/\",\"c_permalink\":\"/r/egypt/comments/p0/x/\",\"x_subreddit\":\"egypt\"},{\"id\":\"p1\",\"text\":\"نص المنشور\",\"title\":\"منشور عن الذكاء الاصطناعي 1\",\"author\":\"user1\",\"posted_at\":\"2026-07-27T15:52:59.000Z\",\"link\":\"https://www.reddit.com/r/egypt/comments/p1/x/\",\"likes\":11,\"comments_count\":5,\"c_id\":\"p1\",\"c_url\":\"https://www.reddit.com/r/egypt/comments/p1/x/\",\"c_permalink\":\"/r/egypt/comments/p1/x/\",\"x_subreddit\":\"egypt\"},{\"id\":\"p2\",\"text\":\"نص المنشور\",\"title\":\"منشور عن الذكاء الاصطناعي 2\",\"author\":\"user2\",\"posted_at\":\"2026-07-27T15:53:00.000Z\",\"link\":\"https://www.reddit.com/r/egypt/comments/p2/x/\",\"likes\":12,\"comments_count\":5,\"c_id\":\"p2\",\"c_url\":\"https://www.reddit.com/r/egypt/comments/p2/x/\",\"c_permalink\":\"/r/egypt/comments/p2/x/\",\"x_subreddit\":\"egypt\"}],\"measured_by\":[\"call_1\"],\"measured_from_calls\":[\"call_1\"],\"measured_cost_per_row_usd\":0.0002444,\"yield_share\":1,\"review_share\":0,\"sample_examined\":10,\"sample_matching\":10,\"relevance\":{\"subject_ar\":\"محتوى يتحدث فعلًا عن: الذكاء الاصطناعي أو AI\",\"terms\":[\"الذكاء الاصطناعي\",\"AI\"],\"text_columns\":[\"text\",\"title\"],\"min_own_words\":0,\"review\":true,\"judge\":\"model\",\"criterion\":{\"entity\":\"\",\"country\":\"\",\"topic\":\"الذكاء الاصطناعي\",\"brief\":\"ثلاثة منشورات من ريديت عن الذكاء الاصطناعي مع تعليقين على كل منشور.\"},\"accepted_ids\":[\"p0\",\"p1\",\"p2\",\"p3\",\"p4\",\"p5\",\"p6\",\"p7\",\"p8\",\"p9\"]},\"carry_keys\":[\"c_id\",\"c_url\",\"c_permalink\"],\"engine\":{\"endpoint_id\":\"scrapecreators.reddit.search.posts\",\"params\":{\"query\":\"الذكاء الاصطناعي\",\"sort\":\"relevance\"},\"cursor_param\":\"after\",\"map_code\":\"const P = Object.values(inputs)[0];\\nconst LIST = [\\\"posts\\\"];\\nconst ITEM = [];\\nconst F = {\\\"id\\\":[\\\"id\\\"],\\\"text\\\":[\\\"selftext\\\"],\\\"title\\\":[\\\"title\\\"],\\\"author\\\":[\\\"author\\\"],\\\"posted_at\\\":[\\\"created_utc\\\"],\\\"link\\\":[\\\"url\\\"],\\\"likes\\\":[\\\"score\\\"],\\\"comments_count\\\":[\\\"num_comments\\\"],\\\"c_id\\\":[\\\"id\\\"],\\\"c_url\\\":[\\\"url\\\"],\\\"c_permalink\\\":[\\\"permalink\\\"],\\\"x_subreddit\\\":[\\\"subreddit\\\"]};\\nconst AR = {\\\"EG\\\":\\\"مصر\\\",\\\"SA\\\":\\\"السعودية\\\",\\\"AE\\\":\\\"الإمارات\\\",\\\"KW\\\":\\\"الكويت\\\",\\\"QA\\\":\\\"قطر\\\",\\\"BH\\\":\\\"البحرين\\\",\\\"OM\\\":\\\"عمان\\\",\\\"JO\\\":\\\"الأردن\\\",\\\"LB\\\":\\\"لبنان\\\",\\\"IQ\\\":\\\"العراق\\\",\\\"SY\\\":\\\"سوريا\\\",\\\"LY\\\":\\\"ليبيا\\\",\\\"TN\\\":\\\"تونس\\\",\\\"DZ\\\":\\\"الجزائر\\\",\\\"MA\\\":\\\"المغرب\\\",\\\"SD\\\":\\\"السودان\\\",\\\"PS\\\":\\\"فلسطين\\\",\\\"YE\\\":\\\"اليمن\\\"};\\nconst NUM = [\\\"likes\\\",\\\"comments_count\\\"];\\nconst at = (o, path) => { let v = o; for (const k of path) { if (v === null || v === undefined || typeof v !== 'object') return undefined; v = v[k]; } return v; };\\nconst iso = (v) => { if (v === null || v === undefined || v === '') return null; if (typeof v === 'number' || /^\\\\d{9,13}$/.test(String(v))) { const n = Number(v); const d = new Date(n < 1e12 ? n * 1000 : n); return Number.isNaN(d.getTime()) ? null : d.toISOString(); } const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? String(v) : d.toISOString(); };\\nlet list = at(P, LIST);\\nif (list && typeof list === 'object' && !Array.isArray(list)) list = [list];\\nif (!Array.isArray(list)) return [];\\nreturn list.map((w) => {\\n  const it = ITEM.length > 0 ? at(w, ITEM) : w;\\n  if (!it || typeof it !== 'object') return null;\\n  const out = {};\\n  for (const k of Object.keys(F)) {\\n    let v = at(it, F[k]);\\n    if (v === undefined) v = null;\\n    if (k === 'posted_at') v = iso(v);\\n    else if (k === 'link' && typeof v === 'string') v = v.split('?')[0];\\n    else if (k === 'country' && typeof v === 'string' && v !== '') v = AR[v.toUpperCase()] || v;\\n    if (NUM.includes(k)) { const n = typeof v === 'string' && /^\\\\d+$/.test(v) ? Number(v) : typeof v === 'number' ? v : null; v = n; }\\n    out[k] = v;\\n  }\\n  if (out.id === null || out.id === undefined || out.id === '') return null;\\n  out.id = String(out.id);\\n  return out;\\n}).filter((r) => r !== null);\",\"map_file_id\":\"page\",\"mapped_keys\":[\"id\",\"text\",\"title\",\"author\",\"posted_at\",\"link\",\"likes\",\"comments_count\",\"c_id\",\"c_url\",\"c_permalink\",\"x_subreddit\"],\"parent_binding\":null,\"built_by\":\"code\"}},{\"key\":\"comments\",\"title_ar\":\"التعليقات\",\"endpoint_id\":\"crawl4ai.reddit.post.comments\",\"capability\":\"reddit.post.comments\",\"expected_rows\":6,\"planned_rows\":6,\"parent_key\":\"posts\",\"per_parent_rows\":2,\"deliver\":true,\"columns\":[{\"key\":\"text\",\"title_ar\":\"النص\"},{\"key\":\"author\",\"title_ar\":\"الاسم\"},{\"key\":\"posted_at\",\"title_ar\":\"تاريخ النشر\"},{\"key\":\"likes\",\"title_ar\":\"الإعجابات\"},{\"key\":\"x_post_url\",\"title_ar\":\"post\"}],\"sample_rows\":[{\"id\":\"c0\",\"text\":\"تعليق 0 على 0\",\"author\":\"u0\",\"posted_at\":\"2026-08-31T09:51:27.000Z\",\"likes\":0,\"c_id\":\"c0\",\"x_post_url\":\"https://www.reddit.com/r/egypt/comments/p0/x/\"},{\"id\":\"c1\",\"text\":\"تعليق 1 على 1\",\"author\":\"u1\",\"posted_at\":\"2026-08-31T09:51:27.000Z\",\"likes\":1,\"c_id\":\"c1\",\"x_post_url\":\"https://www.reddit.com/r/egypt/comments/p1/x/\"},{\"id\":\"c2\",\"text\":\"تعليق 2 على 2\",\"author\":\"u2\",\"posted_at\":\"2026-08-31T09:51:27.000Z\",\"likes\":2,\"c_id\":\"c2\",\"x_post_url\":\"https://www.reddit.com/r/egypt/comments/p2/x/\"}],\"measured_by\":[\"call_2\"],\"measured_from_calls\":[\"call_2\"],\"measured_cost_per_row_usd\":0.000234,\"yield_share\":1,\"review_share\":0,\"carry_keys\":[\"c_id\"],\"engine\":{\"endpoint_id\":\"crawl4ai.reddit.post.comments\",\"params\":{},\"cursor_param\":\"limit\",\"map_code\":\"const P = Object.values(inputs)[0];\\nconst LIST = [\\\"rows\\\"];\\nconst ITEM = [];\\nconst F = {\\\"id\\\":[\\\"id\\\"],\\\"text\\\":[\\\"text\\\"],\\\"author\\\":[\\\"author\\\"],\\\"posted_at\\\":[\\\"created\\\"],\\\"likes\\\":[\\\"score\\\"],\\\"c_id\\\":[\\\"id\\\"],\\\"x_post_url\\\":[\\\"parent_ref\\\"]};\\nconst AR = {\\\"EG\\\":\\\"مصر\\\",\\\"SA\\\":\\\"السعودية\\\",\\\"AE\\\":\\\"الإمارات\\\",\\\"KW\\\":\\\"الكويت\\\",\\\"QA\\\":\\\"قطر\\\",\\\"BH\\\":\\\"البحرين\\\",\\\"OM\\\":\\\"عمان\\\",\\\"JO\\\":\\\"الأردن\\\",\\\"LB\\\":\\\"لبنان\\\",\\\"IQ\\\":\\\"العراق\\\",\\\"SY\\\":\\\"سوريا\\\",\\\"LY\\\":\\\"ليبيا\\\",\\\"TN\\\":\\\"تونس\\\",\\\"DZ\\\":\\\"الجزائر\\\",\\\"MA\\\":\\\"المغرب\\\",\\\"SD\\\":\\\"السودان\\\",\\\"PS\\\":\\\"فلسطين\\\",\\\"YE\\\":\\\"اليمن\\\"};\\nconst NUM = [\\\"likes\\\"];\\nconst at = (o, path) => { let v = o; for (const k of path) { if (v === null || v === undefined || typeof v !== 'object') return undefined; v = v[k]; } return v; };\\nconst iso = (v) => { if (v === null || v === undefined || v === '') return null; if (typeof v === 'number' || /^\\\\d{9,13}$/.test(String(v))) { const n = Number(v); const d = new Date(n < 1e12 ? n * 1000 : n); return Number.isNaN(d.getTime()) ? null : d.toISOString(); } const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? String(v) : d.toISOString(); };\\nlet list = at(P, LIST);\\nif (list && typeof list === 'object' && !Array.isArray(list)) list = [list];\\nif (!Array.isArray(list)) return [];\\nreturn list.map((w) => {\\n  const it = ITEM.length > 0 ? at(w, ITEM) : w;\\n  if (!it || typeof it !== 'object') return null;\\n  const out = {};\\n  for (const k of Object.keys(F)) {\\n    let v = at(it, F[k]);\\n    if (v === undefined) v = null;\\n    if (k === 'posted_at') v = iso(v);\\n    else if (k === 'link' && typeof v === 'string') v = v.split('?')[0];\\n    else if (k === 'country' && typeof v === 'string' && v !== '') v = AR[v.toUpperCase()] || v;\\n    if (NUM.includes(k)) { const n = typeof v === 'string' && /^\\\\d+$/.test(v) ? Number(v) : typeof v === 'number' ? v : null; v = n; }\\n    out[k] = v;\\n  }\\n  if (out.id === null || out.id === undefined || out.id === '') return null;\\n  out.id = String(out.id);\\n  return out;\\n}).filter((r) => r !== null);\",\"map_file_id\":\"page\",\"mapped_keys\":[\"id\",\"text\",\"author\",\"posted_at\",\"likes\",\"c_id\",\"x_post_url\"],\"parent_binding\":{\"param\":\"url\",\"from\":\"link\"},\"built_by\":\"code\"}}]";

const catalog = loadTregCatalog();
const LONG = "هذا نص طويل يكفي ليكون عنصرا مكتوبا في الملف التجريبي";
const filled = (n: number, cell: (i: number) => Record<string, unknown>) => Array.from({ length: n }, (_, i) => cell(i));
const rows5 = (cell: (i: number) => Record<string, unknown>) => filled(5, cell);

type BindResult = { binds: Array<{ key: string; parent_field: string }>; carryAdded: Record<string, string[]> };
type BindCtx = {
  items: readonly Record<string, unknown>[];
  columnKeys: readonly string[];
  ownIdentityPaths: readonly string[][];
  carry: Readonly<Record<string, string[]>>;
  parentColumnKeys: readonly string[];
  parentCarryKeys: readonly string[];
  parentSampleRows: readonly Record<string, unknown>[];
  parentSingleMapping: boolean;
};

function parentBindsOf(answer: unknown, ctx: BindCtx): BindResult {
  const fn = (planner as unknown as { parentBindsOf?: (a: unknown, c: BindCtx) => BindResult }).parentBindsOf;
  if (typeof fn !== "function") throw new Error("no producer: parentBindsOf");
  return fn(answer, ctx);
}
function parentIdentifiersOf(parent: { carryKeys: readonly string[]; sampleRows: readonly Record<string, unknown>[] } | null | undefined) {
  const fn = (planner as unknown as { parentIdentifiersOf?: (p: typeof parent) => Array<{ key: string; example: string }> }).parentIdentifiersOf;
  if (typeof fn !== "function") throw new Error("no producer: parentIdentifiersOf");
  return fn(parent);
}
function parentRecipesAgree(parent: {
  mapCode: string;
  option: { endpoint: { id: string } };
  second?: { mapCode: string; option: { endpoint: { id: string } } };
  alternates?: Array<{ mapCode: string; option: { endpoint: { id: string } } }>;
  webFallbacks?: Array<{ mapCode: string; option: { endpoint: { id: string } } }>;
}): boolean {
  const fn = (planner as unknown as { parentRecipesAgree?: (p: typeof parent) => boolean }).parentRecipesAgree;
  if (typeof fn !== "function") throw new Error("no producer: parentRecipesAgree");
  return fn(parent);
}

const baseCtx = (over: Partial<BindCtx> = {}): BindCtx => ({
  items: rows5((i) => ({ place_ref: `k${i + 1}`, body: `note ${i}` })),
  columnKeys: ["text"],
  ownIdentityPaths: [["id"], ["link"]],
  carry: {},
  parentColumnKeys: ["title"],
  parentCarryKeys: ["c_place_id"],
  parentSampleRows: rows5((i) => ({ title: `Place ${i}`, c_place_id: `k${i + 1}` })),
  parentSingleMapping: true,
  ...over,
});
const pair = (column: string, parentColumn: string) => ({ parent_columns: [{ column, parent_column: parentColumn }] });
const emptyBind: BindResult = { binds: [], carryAdded: {} };

function scriptedModel(answers: Record<string, unknown[]>): { model: PlannerModel; seen: Array<{ tool: string; user: string }> } {
  const seen: Array<{ tool: string; user: string }> = [];
  const call: ReviewCall = async (input) => {
    const name = input.tool?.name ?? "none";
    seen.push({ tool: name, user: input.user });
    const next = (answers[name] ?? []).shift();
    if (next === undefined) return null;
    return { text: JSON.stringify(next), usage: { input_tokens: 1000, output_tokens: 200 } };
  };
  const model: PlannerModel = async ({ system, user, tool, maxTokens }) => {
    const got = await call({ model: "claude-sonnet-5-5", system, user, tool, maxTokens });
    return got ? { input: JSON.parse(got.text), costUsd: 0.01 } : null;
  };
  return { model, seen };
}

const post = (i: number) => ({ id: `p${i}`, title: `منشور عن الذكاء الاصطناعي ${i}`, selftext: "نص المنشور", author: `user${i}`, subreddit: "egypt", created_utc: 1785167578 + i, url: `https://www.reddit.com/r/egypt/comments/p${i}/x/`, permalink: `/r/egypt/comments/p${i}/x/`, score: 10 + i, num_comments: 5 });
const comment = (i: number) => ({ id: `c${i}`, text: `تعليق ${i} على ${i % 5}`, author: `u${i}`, created: "2026-08-31T09:51:27Z", score: i, parent_ref: post(i % 5).url, post_ref: post(i % 5).id });
const understood = {
  decision: "plan", understanding_ar: "ثلاثة منشورات من ريديت عن الذكاء الاصطناعي مع تعليقين على كل منشور.", assumptions_ar: [],
  steps: [
    { key: "posts", title_ar: "المنشورات", platform: "reddit", capability: "reddit.search.posts", parent: null, deliver: true, count: { total: 3, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي", "AI"], period: null },
    { key: "comments", title_ar: "التعليقات", platform: "reddit", capability: "reddit.post.comments", parent: "posts", deliver: true, count: { total: null, per_parent: 2, all: false }, source: null, topic: null, search_terms: [], period: null },
  ],
};
const choicePosts = { options: [{ endpoint_id: "scrapecreators.reddit.search.posts", params: { query: "الذكاء الاصطناعي", sort: "relevance" }, cursor_input: "after", parent_input: null, more_params: [] }] };
const choiceComments = { options: [{ endpoint_id: "crawl4ai.reddit.post.comments", params: { limit: 100 }, cursor_input: null, parent_input: { param: "url", from_field: "link" }, more_params: [] }] };
const mapPosts = { fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"], comments_count: ["num_comments"] }, extra: [{ key: "subreddit", title_ar: "المجتمع", path: ["subreddit"] }] };
const mapCommentsBase = { fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] }, extra: [{ key: "post_url", title_ar: "post", path: ["parent_ref"] }] };
const WORDS = ["هات ٣ منشورات من ريديت عن الذكاء الاصطناعي مع تعليقين على كل منشور"];

async function planComments(mapComments: Record<string, unknown>, pageComment: (i: number) => Record<string, unknown> = (i) => comment(i) as Record<string, unknown>) {
  const seenIds: string[] = [];
  const m = scriptedModel({
    request_plan: [understood], tool_choice: [choicePosts, choiceComments], field_map: [mapPosts, mapComments],
    judge_sample: [{ matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
  });
  const deps: LlmPlannerDeps = {
    model: m.model, catalog, access: null, today: "2026-11-15",
    probe: async (id) => { seenIds.push(id); return { ok: true, call_id: `call_${seenIds.length}`, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: `call_${seenIds.length}` }; },
    readPage: async () => (String(seenIds[seenIds.length - 1]).includes("comments") ? { meta: { partial: false }, rows: filled(5, pageComment) } : { success: true, posts: filled(10, post), after: null }),
  };
  const r = await planner.planWithLlm({ words: WORDS, request: "", scoutAllowed: false }, deps);
  return { r, seen: m.seen };
}

const bindsOf = (stage: { parent_binds?: Array<{ key: string; parent_field: string }> } | undefined) => stage?.parent_binds;

const NOW = Date.parse("2026-06-15T12:00:00Z");
function planOf(stages: any[]): PricedPlan {
  return { summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
}
function stage(extra: Record<string, unknown>, parent: string | null = null, planned = 10): any {
  return {
    key: extra.key ?? "s", parent_key: parent, title_ar: "منتجات", endpoint_id: "synthetic.local", planned_rows: planned, expected_rows: planned,
    measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0,
    columns: [{ key: "text", title_ar: "النص" }], sample_rows: [], filters: [], ...extra,
  };
}
async function run(stages: any[], target: string, batches: Array<{ stage: any; rows: unknown[]; raw?: boolean }>) {
  const items = await ItemStore.open(createMemoryStore(), `msn_a2d2_${Math.random().toString(16).slice(2)}`);
  const plan = planOf(stages);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined };
  const tallies: any[] = [];
  for (const batch of batches) tallies.push(await ingestRows(deps, batch.stage, batch.rows, { now: NOW, ...(batch.raw ? { raw: true } : {}) }));
  const accepted = items.acceptedRows(target) as Array<Record<string, unknown>>;
  const excluded = new Map(items.excludedItems(target).map((i) => [i.id, i.reason]));
  const unbilled = peopleWithoutRequestedContact(plan, { [target]: accepted }).total;
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: unbilled, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
  return { ids: accepted.map((r) => String(r.id)), excluded, billed, tallies };
}

const venue = () => stage({ key: "venue", title_ar: "منتجات", deliver: false, carry_keys: ["c_place_id"], columns: [{ key: "text", title_ar: "النص" }] }, null, 1);
const childOf = (extra: Record<string, unknown> = {}) => stage({
  key: "items", title_ar: "منتجات تابعة", carry_keys: ["c_bind_1"],
  columns: [{ key: "text", title_ar: "النص", required: true }],
  parent_binds: [{ key: "c_bind_1", parent_field: "c_place_id" }],
  ...extra,
}, "venue", 5);

describe("A2d-2 parent binds", () => {
  it("B1 a raw place_ref binds onto c_bind_1", () => {
    const got = parentBindsOf(pair("place_ref", "c_place_id"), baseCtx());
    expect(got.binds).toEqual([{ key: "c_bind_1", parent_field: "c_place_id" }]);
    expect(got.carryAdded).toEqual({ c_bind_1: ["place_ref"] });
  });

  it.each(["place_id", "c_place_id", '["place_id"]'])("B2 a carried id spelled %s adds nothing", (column) => {
    const got = parentBindsOf(pair(column, "c_place_id"), baseCtx({
      items: rows5((i) => ({ place_id: `k${i + 1}` })),
      carry: { c_place_id: ["place_id"] },
    }));
    expect(got.binds).toEqual([{ key: "c_place_id", parent_field: "c_place_id" }]);
    expect(got.carryAdded).toEqual({});
  });

  it.each(["place.slot", '["place","slot"]'])("B3 nested place.slot as %s is c_bind_1", (column) => {
    const got = parentBindsOf(pair(column, "c_place_id"), baseCtx({
      items: rows5((i) => ({ place: { slot: `k${i + 1}` } })),
    }));
    expect(got.binds).toEqual([{ key: "c_bind_1", parent_field: "c_place_id" }]);
    expect(got.carryAdded).toEqual({ c_bind_1: ["place", "slot"] });
  });

  it("B4 a parent column key binds", () => {
    const got = parentBindsOf(pair("place_ref", "link"), baseCtx({
      parentColumnKeys: ["link"], parentCarryKeys: [],
      parentSampleRows: rows5((i) => ({ link: `k${i + 1}` })),
    }));
    expect(got.binds).toEqual([{ key: "c_bind_1", parent_field: "link" }]);
  });

  it("B5 an unlisted parent key and id are dropped", () => {
    expect(parentBindsOf(pair("place_ref", "nope"), baseCtx())).toEqual(emptyBind);
    expect(parentBindsOf(pair("place_ref", "id"), baseCtx())).toEqual(emptyBind);
  });

  it.each([
    [5, true],
    [4, true],
    [3, false],
    [0, false],
  ])("B6 %i of 5 overlapping values kept=%s", (hits, keep) => {
    const got = parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      items: rows5((i) => ({ place_ref: i < hits ? `k${i + 1}` : `z${i}` })),
    }));
    expect(got).toEqual(keep ? { binds: [{ key: "c_bind_1", parent_field: "c_place_id" }], carryAdded: { c_bind_1: ["place_ref"] } } : emptyBind);
  });

  it("B7 too few present child values are dropped", () => {
    const two = parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      items: rows5((i) => (i < 2 ? { place_ref: `k${i + 1}` } : { body: "x" })),
    }));
    const sixty = parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      items: rows5((i) => (i < 3 ? { place_ref: `k${i + 1}` } : { body: "x" })),
    }));
    expect(two).toEqual(emptyBind);
    expect(sixty).toEqual(emptyBind);
  });

  it("B8 an index, a long path, and the child's own id or link are dropped", () => {
    const own = baseCtx();
    expect(parentBindsOf(pair("items.0.id", "c_place_id"), own)).toEqual(emptyBind);
    expect(parentBindsOf(pair("a.b.c.d", "c_place_id"), own)).toEqual(emptyBind);
    expect(parentBindsOf(pair("id", "c_place_id"), baseCtx({ items: rows5((i) => ({ id: `k${i + 1}` })) }))).toEqual(emptyBind);
    expect(parentBindsOf(pair("link", "c_place_id"), baseCtx({ items: rows5((i) => ({ link: `k${i + 1}` })) }))).toEqual(emptyBind);
    expect(parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({ ownIdentityPaths: [["place_ref"]] }))).toEqual(emptyBind);
    expect(parentBindsOf(pair("ref.code", "c_place_id"), baseCtx({
      items: rows5((i) => ({ ref: { code: `k${i + 1}` } })),
      ownIdentityPaths: [["ref", "code"]],
    }))).toEqual(emptyBind);
  });

  it("B9 a constant parent value is not a link", () => {
    const got = parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      items: rows5(() => ({ place_ref: "zone-a" })),
      parentSampleRows: rows5(() => ({ c_place_id: "zone-a" })),
    }));
    expect(got).toEqual(emptyBind);
  });

  it.each([
    ["column", "link", false],
    ["carry", "c_place_id", true],
  ])("B9b one parent row on a %s key binds=%s", (_label, parentKey, keep) => {
    const column = parentKey === "link";
    const got = parentBindsOf(pair("place_ref", parentKey), baseCtx({
      items: rows5(() => ({ place_ref: "k1" })),
      parentColumnKeys: column ? ["link"] : ["title"],
      parentCarryKeys: column ? [] : ["c_place_id"],
      parentSampleRows: [column ? { link: "k1" } : { c_place_id: "k1" }],
    }));
    expect(got.binds).toEqual(keep ? [{ key: "c_bind_1", parent_field: "c_place_id" }] : []);
  });

  it("B10 column entries spend the three slots", () => {
    const keys = ["link", "x_post_url", "text"];
    const full = parentBindsOf({
      parent_columns: [
        { column: "link", parent_column: "c_place_id" },
        { column: "post_url", parent_column: "c_place_id" },
        { column: "text", parent_column: "c_place_id" },
        { column: "place_ref", parent_column: "c_place_id" },
      ],
    }, baseCtx({ columnKeys: keys }));
    expect(full).toEqual(emptyBind);
    const two = parentBindsOf({
      parent_columns: [
        { column: "link", parent_column: "c_place_id" },
        { column: "text", parent_column: "c_place_id" },
        { column: "place_ref", parent_column: "c_place_id" },
        { column: "slot_ref", parent_column: "c_place_id" },
      ],
    }, baseCtx({
      columnKeys: keys,
      items: rows5((i) => ({ place_ref: `k${i + 1}`, slot_ref: `k${i + 1}`, link: `k${i + 1}`, text: `k${i + 1}` })),
    }));
    expect(two.binds).toEqual([{ key: "c_bind_1", parent_field: "c_place_id" }]);
  });

  it("B11 five entries keep the first three keys", () => {
    const names = ["a_ref", "b_ref", "c_ref", "d_ref", "e_ref"];
    const got = parentBindsOf({
      parent_columns: names.map((column) => ({ column, parent_column: "c_place_id" })),
    }, baseCtx({
      items: rows5((i) => Object.fromEntries(names.map((n) => [n, `k${i + 1}`]))),
    }));
    expect(got.binds.map((b) => b.key)).toEqual(["c_bind_1", "c_bind_2", "c_bind_3"]);
    expect(Object.keys(got.carryAdded)).toEqual(["c_bind_1", "c_bind_2", "c_bind_3"]);
  });

  it("B12 a name clash with another path is dropped", () => {
    const got = parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      carry: { c_bind_1: ["other"], c_bind_2: ["other_b"], c_bind_3: ["other_c"] },
    }));
    expect(got).toEqual(emptyBind);
  });

  it("B13 an object or a string over 300 characters is dropped", () => {
    expect(parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      items: rows5((i) => ({ place_ref: { id: `k${i + 1}` } })),
    }))).toEqual(emptyBind);
    const long = "k".repeat(301);
    expect(parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({
      items: rows5(() => ({ place_ref: long })),
      parentSampleRows: rows5(() => ({ c_place_id: long })),
    }))).toEqual(emptyBind);
  });

  it.each([
    ["null", null, baseCtx()],
    ["string", "nope", baseCtx()],
    ["not-array", { parent_columns: "nope" }, baseCtx()],
    ["entry-string", { parent_columns: ["x"] }, baseCtx()],
    ["entry-number", { parent_columns: [1] }, baseCtx()],
    ["no-parent", pair("place_ref", "c_place_id"), baseCtx({ parentColumnKeys: [], parentCarryKeys: [] })],
    ["empty-sample", pair("place_ref", "c_place_id"), baseCtx({ parentSampleRows: [] })],
  ])("B14 a bad answer %s returns an empty result", (_label, answer, ctx) => {
    expect(parentBindsOf(answer, ctx as BindCtx)).toEqual(emptyBind);
  });

  it("P1 a prompt without identifiers stays the parent-commit text", () => {
    const step = { key: "comments", title_ar: "التعليقات", platform: "reddit", capability: "reddit.post.comments", parent: "posts", deliver: true, count: { total: null, per_parent: 2, all: false }, source: null, topic: null, search_terms: [], period: null };
    const endpoint = catalog.byId.get("crawl4ai.reddit.post.comments");
    const items = filled(5, comment);
    const prompt3 = planner.fieldMapPrompt(step as never, endpoint as never, items);
    const prompt4 = planner.fieldMapPrompt(step as never, endpoint as never, items, ["title", "link"]);
    const prompt5 = planner.fieldMapPrompt(step as never, endpoint as never, items, ["title", "link"], []);
    expect(prompt3).toBe(PARENT_PROMPT_3);
    expect(prompt4).toBe(PARENT_PROMPT_4);
    expect(prompt5).toBe(PARENT_PROMPT_4);
  });

  it("P2 the identifier line is added after Parent columns", () => {
    const step = { key: "comments", title_ar: "التعليقات", platform: "reddit", capability: "reddit.post.comments", parent: "posts", deliver: true, count: { total: null, per_parent: 2, all: false }, source: null, topic: null, search_terms: [], period: null };
    const endpoint = catalog.byId.get("crawl4ai.reddit.post.comments");
    const prompt = planner.fieldMapPrompt(step as never, endpoint as never, filled(2, comment), ["title"], [{ key: "c_place_id", example: "k1" }]);
    const at = prompt.indexOf("Parent columns:");
    const id = prompt.indexOf('Parent identifiers: c_place_id (e.g. "k1")');
    expect(at).toBeGreaterThan(-1);
    expect(id).toBeGreaterThan(at);
    expect(prompt.split("Parent identifiers:").length).toBe(2);
  });

  it("P3 parentIdentifiersOf keeps six examples and cuts a long one", () => {
    expect(parentIdentifiersOf(null)).toEqual([]);
    const long = "x".repeat(60);
    const carryKeys = ["a", "b", "c", "d", "e", "f", "g", "h", "missing"];
    const got = parentIdentifiersOf({
      carryKeys,
      sampleRows: [{ a: long, b: 2, c: "c", d: "d", e: "e", f: "f", g: "g", h: "h" }],
    });
    expect(got.map((x) => x.key)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(got[0].example).toBe("x".repeat(40));
    expect(got.some((x) => x.key === "missing" || x.key === "g")).toBe(false);
  });

  it("P4 the field-map rule is the new sentence and the schema still has 27 properties", () => {
    const countProps = (n: unknown): number => {
      if (!n || typeof n !== "object") return 0;
      const o = n as Record<string, unknown>;
      const own = o.properties && typeof o.properties === "object" ? Object.keys(o.properties as object).length : 0;
      return own + Object.values(o).reduce<number>((t, v) => t + countProps(v), 0);
    };
    expect(FIELD_MAP_SYSTEM).toContain("parent_columns: only for a step whose items belong to a parent item. For each field of an item that must equal a field of its parent, give the item's field (one of your column keys, or the item's own field name exactly as it appears in the sample items) and the parent key. The parent key comes from the parent's column list or from the parent's identifier list. An identifier that links the item to its parent is named here even though it is not mapped as a column. Use only keys from those two lists. Otherwise leave it empty.");
    expect(FIELD_MAP_SYSTEM).toContain("Never add a column that says whether an e-mail address is verified, valid, deliverable or confirmed (sources carry such fields): leave it out.");
    expect(countProps(FIELD_MAP_SCHEMA)).toBe(27);
  });

  it("I1 a raw post_ref binds the comments stage and only that prompt lists parent identifiers", async () => {
    const { r, seen } = await planComments({ ...mapCommentsBase, parent_columns: [{ column: "post_ref", parent_column: "c_id" }] });
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const child = r.plan.stages.find((s) => s.key === "comments");
    expect(bindsOf(child as never)).toEqual([{ key: "c_bind_1", parent_field: "c_id" }]);
    expect(child?.carry_keys).toContain("c_bind_1");
    expect((child?.engine as { mapped_keys?: string[] } | undefined)?.mapped_keys).toContain("c_bind_1");
    const maps = seen.filter((s) => s.tool === "field_map");
    expect(maps[1]?.user).toContain("Parent identifiers: c_id");
    expect(maps[0]?.user).not.toContain("Parent identifiers:");
    const src = readFileSync(new URL("../agent/src/llmPlanner/planner.ts", import.meta.url), "utf8");
    const calls = src.split("parentIdentifiersOf(").length - 1;
    expect(calls).toBe(2);
  });

  it("I2 no pair and a pair that fails a guard stay the parent-commit stages", async () => {
    const plain = await planComments(mapCommentsBase);
    const miss = await planComments(
      { ...mapCommentsBase, parent_columns: [{ column: "post_ref", parent_column: "c_id" }] },
      (i) => ({ ...comment(i), post_ref: `m${i}` }),
    );
    expect(plain.r.kind).toBe("plan");
    expect(miss.r.kind).toBe("plan");
    if (plain.r.kind !== "plan" || miss.r.kind !== "plan") return;
    expect(JSON.stringify(plain.r.plan.stages)).toBe(PARENT_STAGES);
    expect(JSON.stringify(miss.r.plan.stages)).toBe(PARENT_STAGES);
  });

  it("I3b a column pair stays on the column and adds no parent bind", async () => {
    const { r } = await planComments({ ...mapCommentsBase, parent_columns: [{ column: "post_url", parent_column: "link" }] });
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const child = r.plan.stages.find((s) => s.key === "comments");
    expect(child?.columns.find((c) => c.key === "x_post_url")).toMatchObject({ parent_field: "link" });
    expect(bindsOf(child as never)).toBeUndefined();
  });

  it("I4 the customer view does not show a bind or c_bind_1", async () => {
    const { r } = await planComments({ ...mapCommentsBase, parent_columns: [{ column: "post_ref", parent_column: "c_id" }] });
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const view = JSON.stringify(customerPlanView(r.plan));
    expect(view).not.toContain("parent_binds");
    expect(view).not.toContain("c_bind_1");
  });

  it("G0 a bind does not change the price", async () => {
    const bound = await planComments({ ...mapCommentsBase, parent_columns: [{ column: "post_ref", parent_column: "c_id" }] });
    const plain = await planComments(mapCommentsBase);
    expect(bound.r.kind).toBe("plan");
    expect(plain.r.kind).toBe("plan");
    if (bound.r.kind !== "plan" || plain.r.kind !== "plan") return;
    expect(bound.r.plan.price).toEqual(plain.r.plan.price);
    expect(stagePriceInputs(bound.r.plan.stages)).toEqual(stagePriceInputs(plain.r.plan.stages));
  });

  it("E1 a foreign carried id is unknown_parent and is not billed", async () => {
    const parent = venue();
    const child = childOf();
    const got = await run([parent, child], "items", [
      { stage: parent, rows: [{ id: "v1", text: LONG, c_place_id: "k1" }] },
      { stage: child, rows: [
        { id: "r1", parent_id: "v1", text: `${LONG} واحد`, c_bind_1: "k1" },
        { id: "r2", parent_id: "v1", text: `${LONG} اثنان`, c_bind_1: "k2" },
      ] },
    ]);
    expect(got.ids).toEqual(["r1"]);
    expect(got.excluded.get("r2")).toBe("unknown_parent");
    expect(got.tallies[1].rejected_unknown_parent).toBe(1);
    expect(got.billed).toBe(1);
  });

  it("E2 the same rows without a bind are both kept", async () => {
    const parent = venue();
    const child = childOf();
    delete child.parent_binds;
    const got = await run([parent, child], "items", [
      { stage: parent, rows: [{ id: "v1", text: LONG, c_place_id: "k1" }] },
      { stage: child, rows: [
        { id: "r1", parent_id: "v1", text: `${LONG} واحد`, c_bind_1: "k1" },
        { id: "r2", parent_id: "v1", text: `${LONG} اثنان`, c_bind_1: "k2" },
      ] },
    ]);
    expect(got.ids).toEqual(["r1", "r2"]);
  });

  it.each([
    ["blank-child", "", "k1", "k1"],
    ["blank-parent", "k1", "", "k1"],
    ["url-form", "http://www.example.com/a", "https://example.com/a/", "https://example.com/a/"],
    ["number", 123, "123", "123"],
  ])("E3 %s does not exclude the row", async (_label, childVal, parentStored, parentRaw) => {
    const parent = venue();
    const child = childOf();
    const got = await run([parent, child], "items", [
      { stage: parent, rows: [{ id: "v1", text: LONG, c_place_id: parentRaw }] },
      { stage: child, rows: [{ id: "r1", parent_id: "v1", text: LONG, c_bind_1: childVal }] },
    ]);
    expect(got.ids).toEqual(["r1"]);
    expect(got.tallies[1].rejected_unknown_parent).toBe(0);
    expect(childVal === 123 || parentStored === parentRaw || parentStored === "").toBe(true);
  });

  it("E4 a column mismatch and a bind mismatch each exclude the row", async () => {
    const parent = stage({ key: "venue", deliver: false, carry_keys: ["c_place_id"], columns: [{ key: "text", title_ar: "النص" }, { key: "city", title_ar: "المدينة" }] }, null, 1);
    const byBind = childOf({
      columns: [{ key: "text", title_ar: "النص", required: true }, { key: "city", title_ar: "المدينة", parent_field: "city" }],
    });
    const bindMiss = await run([parent, byBind], "items", [
      { stage: parent, rows: [{ id: "v1", text: LONG, city: "Cairo", c_place_id: "k1" }] },
      { stage: byBind, rows: [{ id: "r2", parent_id: "v1", text: LONG, city: "Cairo", c_bind_1: "k2" }] },
    ]);
    expect(bindMiss.excluded.get("r2")).toBe("unknown_parent");
    const byColumn = await run([parent, byBind], "items", [
      { stage: parent, rows: [{ id: "v1", text: LONG, city: "Cairo", c_place_id: "k1" }] },
      { stage: byBind, rows: [{ id: "r2", parent_id: "v1", text: LONG, city: "Giza", c_bind_1: "k1" }] },
    ]);
    expect(byColumn.excluded.get("r2")).toBe("unknown_parent");
  });

  it("E5 a raw batch still excludes the foreign id and does not bill it", async () => {
    const parent = venue();
    const child = childOf();
    const got = await run([parent, child], "items", [
      { stage: parent, raw: true, rows: [{ id: "v1", text: LONG, c_place_id: "k1" }] },
      { stage: child, raw: true, rows: [
        { id: "r1", parent_id: "v1", text: `${LONG} واحد`, c_bind_1: "k1" },
        { id: "r2", parent_id: "v1", text: `${LONG} اثنان`, c_bind_1: "k2" },
      ] },
    ]);
    expect(got.ids).toEqual(["r1"]);
    expect(got.excluded.get("r2")).toBe("unknown_parent");
    expect(got.billed).toBe(1);
  });

  it("R1 a carry key binds only when every parent recipe shares the map and the endpoint", () => {
    const recipe = (mapCode: string, id: string) => ({ mapCode, option: { endpoint: { id } } });
    const parent = { mapCode: "A", option: { endpoint: { id: "ep.a" } } };
    expect(parentRecipesAgree({ ...parent, alternates: [recipe("B", "ep.b")] })).toBe(false);
    expect(parentRecipesAgree({ ...parent, second: recipe("B", "ep.b") })).toBe(false);
    expect(parentRecipesAgree({ ...parent, webFallbacks: [recipe("B", "ep.web")] })).toBe(false);
    expect(parentRecipesAgree({ ...parent, alternates: [recipe("A", "ep.a")] })).toBe(true);
    expect(parentRecipesAgree({ ...parent, alternates: [recipe("A", "ep.other")] })).toBe(false);
    expect(parentBindsOf(pair("place_ref", "c_place_id"), baseCtx({ parentSingleMapping: false }))).toEqual(emptyBind);
    const column = parentBindsOf(pair("place_ref", "link"), baseCtx({
      parentSingleMapping: false, parentColumnKeys: ["link"], parentCarryKeys: [],
      parentSampleRows: rows5((i) => ({ link: `k${i + 1}` })),
    }));
    expect(column.binds).toEqual([{ key: "c_bind_1", parent_field: "link" }]);
    const src = readFileSync(new URL("../agent/src/llmPlanner/planner.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/parentSingleMapping:\s*true\b/);
    expect(src).toContain("parentRecipesAgree(");
  });

  it("R2 a stored second map code or endpoint id skips a carry bind and still checks a column", async () => {
    const parent = (codes: string[], endpoints: string[]) => stage({
      key: "venue", deliver: false, carry_keys: ["c_place_id"],
      columns: [{ key: "text", title_ar: "النص" }, { key: "city", title_ar: "المدينة" }],
      engine: {
        endpoint_id: endpoints[0], map_code: codes[0],
        alternatives: codes.slice(1).map((map_code, i) => ({ endpoint_id: endpoints[i + 1], map_code, params: {}, cursor_param: null, map_file_id: "page" })),
      },
    }, null, 1);
    const carryChild = childOf();
    const columnChild = childOf({
      parent_binds: [{ key: "c_bind_1", parent_field: "city" }],
      carry_keys: ["c_bind_1"],
    });
    const mixed = await run([parent(["A", "B"], ["ep.a", "ep.a"]), carryChild], "items", [
      { stage: parent(["A", "B"], ["ep.a", "ep.a"]), rows: [{ id: "v1", text: LONG, city: "Cairo", c_place_id: "k1" }] },
      { stage: carryChild, rows: [{ id: "r2", parent_id: "v1", text: LONG, c_bind_1: "k2" }] },
    ]);
    expect(mixed.ids).toEqual(["r2"]);
    const same = await run([parent(["A", "A"], ["ep.a", "ep.a"]), carryChild], "items", [
      { stage: parent(["A", "A"], ["ep.a", "ep.a"]), rows: [{ id: "v1", text: LONG, city: "Cairo", c_place_id: "k1" }] },
      { stage: carryChild, rows: [{ id: "r2", parent_id: "v1", text: LONG, c_bind_1: "k2" }] },
    ]);
    expect(same.excluded.get("r2")).toBe("unknown_parent");
    const otherEndpoint = await run([parent(["A", "A"], ["ep.a", "ep.b"]), carryChild], "items", [
      { stage: parent(["A", "A"], ["ep.a", "ep.b"]), rows: [{ id: "v1", text: LONG, city: "Cairo", c_place_id: "k1" }] },
      { stage: carryChild, rows: [{ id: "r2", parent_id: "v1", text: LONG, c_bind_1: "k2" }] },
    ]);
    expect(otherEndpoint.ids).toEqual(["r2"]);
    for (const codes of [["A", "B"], ["A", "A"]]) {
      const p = parent(codes, ["ep.a", "ep.a"]);
      const got = await run([p, columnChild], "items", [
        { stage: p, rows: [{ id: "v1", text: LONG, city: "Cairo", c_place_id: "k1" }] },
        { stage: columnChild, rows: [{ id: "r2", parent_id: "v1", text: LONG, city: "Giza", c_bind_1: "k2" }] },
      ]);
      expect(got.excluded.get("r2"), codes.join("+")).toBe("unknown_parent");
    }
    const storedParent = venue();
    const orphan = childOf();
    const held = await ItemStore.open(createMemoryStore(), `msn_a2d2_${Math.random().toString(16).slice(2)}`);
    const deps: IngestDeps = { items: held, plan: planOf([storedParent, orphan]), addEvent: async () => undefined };
    await ingestRows(deps, storedParent, [{ id: "v1", text: LONG, c_place_id: "k1" }], { now: NOW });
    deps.plan = planOf([orphan]);
    await ingestRows(deps, orphan, [{ id: "r2", parent_id: "v1", text: LONG, c_bind_1: "k2" }], { now: NOW });
    expect((held.acceptedRows("items") as Array<Record<string, unknown>>).map((row) => String(row.id))).toEqual(["r2"]);
  });

  it.each(["owner", "user", "page", "place", "text", "website"])("F1 a field named %s is stored as c_bind_1 and the finders ignore c_bind_n", (field) => {
    const got = parentBindsOf(pair(field, "c_id"), baseCtx({
      items: rows5((i) => ({ [field]: `k${i + 1}` })),
      columnKeys: [],
      ownIdentityPaths: [],
      parentColumnKeys: ["title"],
      parentCarryKeys: ["c_id"],
      parentSampleRows: rows5((i) => ({ c_id: `k${i + 1}` })),
    }));
    expect(got.binds).toEqual([{ key: "c_bind_1", parent_field: "c_id" }]);
    const plain = ["title", "text", field];
    const withBind = [...plain, "c_bind_1", "c_bind_2", "c_bind_3"];
    const finder = (keys: string[]) => ({
      filters: findFilterFields({ mappedKeys: keys, columnKeys: ["text"] }),
      video: mediaFieldsOf(keys, "video"),
      image: mediaFieldsOf(keys, "image"),
      place: keys.filter((k) => isPlaceEvidenceKey(k)),
      text: textKeyOf({ columns: [{ key: "text" }] }, keys),
      id: chooseIdField(keys.map((k, i) => ({ id: String(i), text: "body", [k]: "v" }))),
    });
    expect(finder(withBind)).toEqual(finder(plain));
  });

  it("F2 a bind does not change filters, constraints or gap notes", async () => {
    const bound = await planComments({ ...mapCommentsBase, parent_columns: [{ column: "owner", parent_column: "c_id" }] }, (i) => {
      const { post_ref: _gone, ...rest } = comment(i);
      return { ...rest, owner: post(i % 5).id };
    });
    const plain = await planComments(mapCommentsBase);
    expect(bound.r.kind).toBe("plan");
    expect(plain.r.kind).toBe("plan");
    if (bound.r.kind !== "plan" || plain.r.kind !== "plan") return;
    const filters = (plan: PricedPlan) => plan.stages.map((s) => ({ key: s.key, filters: s.filters ?? [] }));
    expect(JSON.stringify(filters(bound.r.plan))).toBe(JSON.stringify(filters(plain.r.plan)));
    expect(JSON.stringify(bound.r.plan.compiled?.constraints)).toBe(JSON.stringify(plain.r.plan.compiled?.constraints));
    expect(JSON.stringify(bound.r.plan.notes_ar)).toBe(JSON.stringify(plain.r.plan.notes_ar));
  });

  it("C1 parent_binds survives the paid-side copy, the job seal and the cheaper default", async () => {
    const { r } = await planComments({ ...mapCommentsBase, parent_columns: [{ column: "post_ref", parent_column: "c_id" }] });
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const plan = JSON.parse(JSON.stringify(r.plan)) as PricedPlan;
    const child = plan.stages.find((s) => s.key === "comments");
    if (!child) throw new Error("missing comments");
    const original = bindsOf(child as never);
    expect(original).toEqual([{ key: "c_bind_1", parent_field: "c_id" }]);
    child.paid_sources = { on: false, free_only: { alternatives: [] }, with_paid: { alternatives: [] } } as never;
    const sided = applyPaidSourcesSide(plan, "comments", { alternatives: [] } as never);
    expect(bindsOf(sided.stages.find((s) => s.key === "comments") as never)).toEqual(original);
    const sealed = sealJobCopies(plan.stages, catalog);
    expect(bindsOf(sealed.find((s) => s.key === "comments") as never)).toEqual(original);
    const cheaper = cheaperPaidSourcesDefault(plan, (st) => priceMissionByCode(stagePriceInputs(st)));
    expect(bindsOf(cheaper.stages.find((s) => s.key === "comments") as never)).toEqual(original);
  });

  it("X1 a model key x_venue_name stays one prefix and the parent pair stays on the column", async () => {
    const { r } = await planComments(
      {
        fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] },
        extra: [{ key: "x_venue_name", title_ar: "المكان", path: ["venue_name"] }],
        parent_columns: [{ column: "x_venue_name", parent_column: "link" }],
      },
      (i) => ({ ...comment(i), venue_name: post(i % 5).url }),
    );
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const child = r.plan.stages.find((s) => s.key === "comments");
    expect(child?.columns.find((c) => c.key === "x_venue_name")).toMatchObject({ parent_field: "link" });
    expect(child?.columns.some((c) => c.key === "x_x_venue_name")).toBe(false);
    expect(bindsOf(child as never)).toBeUndefined();
  });

  it("X2 a model key venue_name still becomes x_venue_name", async () => {
    const { r } = await planComments(
      {
        fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] },
        extra: [{ key: "venue_name", title_ar: "المكان", path: ["venue_name"] }],
        parent_columns: [{ column: "venue_name", parent_column: "link" }],
      },
      (i) => ({ ...comment(i), venue_name: post(i % 5).url }),
    );
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const child = r.plan.stages.find((s) => s.key === "comments");
    expect(child?.columns.find((c) => c.key === "x_venue_name")).toMatchObject({ parent_field: "link" });
    expect(bindsOf(child as never)).toBeUndefined();
  });

  it("X3 x_x_a strips one leading prefix only", () => {
    const map = planner.checkFieldMap(
      { fields: { id: ["id"] }, extra: [{ key: "x_x_a", title_ar: "حقل", path: ["a"] }] },
      [{ id: "1", a: "v" }],
    );
    expect(map?.extra.map((e) => e.key)).toEqual(["x_x_a"]);
  });

  it("X4 required_columns x_phone resolves to x_phone", () => {
    const items = rows5((i) => ({ id: `r${i}`, phone: `010000000${i}` }));
    const map = planner.checkFieldMap(
      { fields: { id: ["id"] }, extra: [{ key: "x_phone", title_ar: "هاتف", path: ["phone"] }] },
      items,
    );
    expect(map?.extra[0]?.key).toBe("x_phone");
    const key = map?.extra[0]?.key ?? "";
    const ask = planner.columnAskOf(
      { required_columns: ["x_phone"] },
      {
        columns: [{ key, title_ar: "هاتف" }],
        fieldsWanted: ["هاتف"],
        sampleRows: rows5((i) => ({ [key]: `010000000${i}` })),
      },
    );
    expect([...ask.required]).toEqual(["x_phone"]);
  });

  it("X5 two extras with the same stem and different paths make ONE column", () => {
    const map = planner.checkFieldMap(
      { fields: { id: ["id"] }, extra: [
        { key: "venue_name", title_ar: "المكان", path: ["venue_name"] },
        { key: "x_venue_name", title_ar: "المكان", path: ["place_name"] },
      ] },
      [{ id: "1", venue_name: "v", place_name: "w" }],
    );
    expect(map?.extra.map((e) => e.key)).toEqual(["x_venue_name"]);
    expect(map?.extra.map((e) => e.path)).toEqual([["venue_name"]]);
  });

  it("X6 two extras with different stems stay two columns", () => {
    const map = planner.checkFieldMap(
      { fields: { id: ["id"] }, extra: [
        { key: "venue_name", title_ar: "المكان", path: ["venue_name"] },
        { key: "venue_city", title_ar: "المكان", path: ["venue_city"] },
      ] },
      [{ id: "1", venue_name: "v", venue_city: "w" }],
    );
    expect(map?.extra.map((e) => e.key)).toEqual(["x_venue_name", "x_venue_city"]);
  });

  // CHANGED (LEFTOVERS-1, D-0924): CR G2-973 P1-1. The first extra repeats the title path, so it cannot claim the key: the second extra (a different path) keeps the column.
  it("CR case: an extra whose path repeats the title path does not claim the key, so the next extra keeps the column", () => {
    const map = planner.checkFieldMap(
      { fields: { id: ["id"], title: ["label"] }, extra: [
        { key: "venue", title_ar: "المكان", path: ["label"] },
        { key: "x_venue", title_ar: "المكان", path: ["city"] },
      ] },
      [{ id: "1", label: "first", city: "second" }],
    );
    expect(map?.fields.title).toEqual(["label"]);
    expect(map?.extra.map((e) => e.key)).toEqual(["x_venue"]);
    expect(map?.extra.map((e) => e.path)).toEqual([["city"]]);
  });

  // CHANGED (LEFTOVERS-1, D-0924): CR G2-973 P2-1. Two distinct stems with no title collision stay two columns.
  it("P2-1 pin: two extras with distinct stems and no title collision stay two columns", () => {
    const map = planner.checkFieldMap(
      { fields: { id: ["id"] }, extra: [
        { key: "a", title_ar: "حقل", path: ["label"] },
        { key: "x_x_a", title_ar: "حقل", path: ["city"] },
      ] },
      [{ id: "1", label: "first", city: "second" }],
    );
    expect(map?.extra.map((e) => e.key)).toEqual(["x_a", "x_x_a"]);
  });

  // CHANGED (LEFTOVERS-1, D-0924): CR G2-973. A counter yields to an extra reading the same path (unchanged from main).
  it("counter priority unchanged: a standard counter and an extra on the same path keep the extra and drop the counter", () => {
    const map = planner.checkFieldMap(
      { fields: { id: ["id"], likes: ["score"] }, extra: [{ key: "rating", title_ar: "التقييم", path: ["score"] }] },
      [{ id: "1", score: 5 }],
    );
    expect(map?.fields.likes).toBeUndefined();
    expect(map?.extra.map((e) => e.key)).toEqual(["x_rating"]);
  });
});
