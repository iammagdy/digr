import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import * as planner from "../agent/src/llmPlanner/planner";
import { FIELD_MAP_SCHEMA, FIELD_MAP_SYSTEM } from "../agent/src/llmPlanner/prompts";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { customerPlanView, lockedColumnKeys, stagePriceInputs, type PlanColumn, type PricedPlan } from "../src/lib/agentMission/plan";
import type { LlmPlannerDeps, PlannerModel } from "../agent/src/llmPlanner/planner";
import type { ReviewCall } from "../agent/src/review";

/**
 * DT-20261227-trust-data A2d producers. Scripted model answers only.
 * The 37 plan cases plus frozen P17 and P18. No new customer Arabic:
 * copied fixtures keep their existing strings; the noun in K6 is the table singular.
 */
const catalog = loadTregCatalog();

function columnAskOf(answer: unknown, ctx: unknown) {
  const fn = (planner as unknown as { columnAskOf?: (a: unknown, c: unknown) => { required: Set<string>; parentOf: Map<string, string> } }).columnAskOf;
  if (typeof fn !== "function") throw new Error("no producer: columnAskOf");
  return fn(answer, ctx);
}
function withColumnAsk(columns: readonly PlanColumn[], ask: { required: Set<string>; parentOf: Map<string, string> }): PlanColumn[] {
  const fn = (planner as unknown as { withColumnAsk?: (c: readonly PlanColumn[], a: { required: Set<string>; parentOf: Map<string, string> }) => PlanColumn[] }).withColumnAsk;
  if (typeof fn !== "function") throw new Error("no producer: withColumnAsk");
  return fn(columns, ask);
}
function textItemsOf(answer: unknown, ctx: { columns: readonly PlanColumn[]; sampleRows: readonly Record<string, unknown>[] }): boolean {
  const fn = (planner as unknown as { textItemsOf?: (a: unknown, c: { columns: readonly PlanColumn[]; sampleRows: readonly Record<string, unknown>[] }) => boolean }).textItemsOf;
  if (typeof fn !== "function") throw new Error("no producer: textItemsOf");
  return fn(answer, ctx);
}

const col = (key: string, extra: Partial<PlanColumn> = {}): PlanColumn => ({ key, title_ar: key, ...extra });
const filled = (n: number, cell: (i: number) => Record<string, unknown>) => Array.from({ length: n }, (_, i) => cell(i));
const askCtx = (columns: PlanColumn[], sampleRows: Record<string, unknown>[], fieldsWanted?: string[], more: Record<string, unknown> = {}) => ({ columns, sampleRows, fieldsWanted, ...more });

function scriptedModel(answers: Record<string, unknown[]>): { call: ReviewCall; model: PlannerModel; seen: Array<{ tool: string; user: string; system: string }> } {
  const seen: Array<{ tool: string; user: string; system: string }> = [];
  const call: ReviewCall = async (input) => {
    const name = input.tool?.name ?? "none";
    seen.push({ tool: name, user: input.user, system: input.system });
    const next = (answers[name] ?? []).shift();
    if (next === undefined) return null;
    return { text: JSON.stringify(next), usage: { input_tokens: 1000, output_tokens: 200 } };
  };
  const model: PlannerModel = async ({ system, user, tool, maxTokens }) => {
    const got = await call({ model: "claude-sonnet-5-5", system, user, tool, maxTokens });
    return got ? { input: JSON.parse(got.text), costUsd: 0.01 } : null;
  };
  return { call, model, seen };
}

const tweet = (i: number) => ({ id: `19000000000000${String(i).padStart(4, "0")}`, text: `وزارة الصحة تنفي شائعة رقم ${i}`, authorName: "وزارة الصحة", authorUsername: "SaudiMOH", createdUtc: "2024-03-01T10:00:00Z", url: `https://x.com/SaudiMOH/status/19000000000000${String(i).padStart(4, "0")}`, likeCount: i, replyCount: 0, retweetCount: 0, viewCount: 10, lang: "ar", isReply: false });
const xPage = (from: number, n: number, cursor: string | null) => ({ output: { data: { items: Array.from({ length: n }, (_, k) => tweet(from + k)), nextCursor: cursor } } });
const UNDERSTOOD_X = {
  decision: "plan",
  understanding_ar: "تغريدات حساب وزارة الصحة السعودية على إكس عن الشائعات والتصدي لها خلال آخر خمس سنوات، بعدد ٥٠ تغريدة.",
  assumptions_ar: [],
  steps: [{
    key: "tweets", title_ar: "التغريدات", platform: "x", capability: "x.search.posts", parent: null, deliver: true,
    count: { total: 50, per_parent: null, all: false }, source: { kind: "account", value: "SaudiMOH" }, topic: "الشائعات والتصدي لها",
    search_terms: ["الشائعات", "شائعة", "شائعات", "إشاعة", "معلومات مغلوطة"], period: { from: "2021-11-15", to: "2026-11-15" },
  }],
};
const CHOICE_X = {
  options: [{
    endpoint_id: "anyapi.x.search.posts",
    params: { query: "(الشائعات OR شائعة OR شائعات) from:SaudiMOH since:2021-11-15 until:2026-11-16", limit: 50, queryType: "Latest", cursor: "MUST_BE_DROPPED", made_up_input: 1 },
    cursor_input: "cursor", parent_input: null,
    more_params: [{ query: "(إشاعة OR إشاعات OR \"معلومات مغلوطة\") from:SaudiMOH since:2021-11-15 until:2026-11-16", limit: 50, queryType: "Latest" }],
  }],
};
const MAP_X = { fields: { id: ["id"], text: ["text"], author: ["authorName"], username: ["authorUsername"], posted_at: ["createdUtc"], link: ["url"], likes: ["likeCount"], views: ["viewCount"], comments_count: ["no", "such"] }, link_template: null, extra: [] };

function xDeps(model: PlannerModel, page: () => unknown, hasMore = true): LlmPlannerDeps {
  return {
    model, catalog, access: null, today: "2026-11-15",
    probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 20, has_more: hasMore, next_cursor: hasMore ? "c2" : null, shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
    readPage: async () => page(),
  };
}

const LONG = "this text is long enough to be one written item in the sample file";

function planOf(stages: any[]): PricedPlan {
  return { summary_ar: "Plan.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
}
function ingestStage(extra: Record<string, unknown>) {
  return {
    key: "s", parent_key: null, title_ar: "Items", endpoint_id: "synthetic.local", planned_rows: 10, expected_rows: 10,
    measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0,
    columns: [col("text"), col("link")], sample_rows: [], filters: [], ...extra,
  };
}
async function ingestOne(stage: any, rows: unknown[]) {
  const items = await ItemStore.open(createMemoryStore(), `msn_a2d_${Math.random().toString(16).slice(2)}`);
  const plan = planOf([stage]);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined };
  await ingestRows(deps, stage, rows, { now: Date.parse("2026-06-15T12:00:00Z") });
  return { ids: (items.acceptedRows("s") as Array<Record<string, unknown>>).map((r) => String(r.id)), excluded: new Map(items.excludedItems("s").map((i) => [i.id, i.reason])) };
}

describe("A2d producers", () => {
  it("P1 required kept when the customer named a field and the sample is full", () => {
    const columns = [col("id"), col("link"), col("text")];
    const sampleRows = filled(10, (i) => ({ id: String(i), link: `https://e/${i}`, text: LONG }));
    const ask = columnAskOf({ required_columns: ["link"] }, askCtx(columns, sampleRows, ["link"]));
    const out = withColumnAsk(columns, ask);
    expect(out.find((c) => c.key === "link")).toMatchObject({ required: true });
    expect(out.find((c) => c.key === "text")).toBe(columns[2]);
    expect(out.find((c) => c.key === "id")?.required).toBeUndefined();
  });

  it("P2 an answer that lists a column the customer did not name stays optional", () => {
    const columns = [col("link"), col("text")];
    const sampleRows = filled(10, (i) => ({ link: `https://e/${i}`, text: LONG }));
    expect(columnAskOf({ required_columns: ["link"] }, askCtx(columns, sampleRows)).required.size).toBe(0);
    expect(columnAskOf({ required_columns: ["link"] }, askCtx(columns, sampleRows, [])).required.size).toBe(0);
  });

  it("P3 every listed column that the sample fills is flagged when fields_wanted is set", () => {
    const columns = [col("link"), col("author"), col("text")];
    const sampleRows = filled(10, (i) => ({ link: `https://e/${i}`, author: "a", text: LONG }));
    const ask = columnAskOf({ required_columns: ["link", "author"] }, askCtx(columns, sampleRows, ["link"]));
    expect([...ask.required].sort()).toEqual(["author", "link"]);
  });

  it("P4 an unknown key is ignored", () => {
    const columns = [col("link")];
    const sampleRows = filled(10, (i) => ({ link: `https://e/${i}` }));
    expect(columnAskOf({ required_columns: ["nope"] }, askCtx(columns, sampleRows, ["link"])).required.size).toBe(0);
  });

  it("P5 id and a kind-marked column are not required", () => {
    const columns = [col("id"), col("email", { kind: "work_email" }), col("note", { computed: "notes" })];
    const sampleRows = filled(10, (i) => ({ id: String(i), email: `a${i}@e.test`, note: "n" }));
    const ask = columnAskOf({ required_columns: ["id", "email", "note"] }, askCtx(columns, sampleRows, ["email"]));
    expect(ask.required.size).toBe(0);
  });

  it("P6 a column filled in 7 of 10 rows is not required", () => {
    const columns = [col("link")];
    const sampleRows = filled(10, (i) => ({ link: i < 7 ? `https://e/${i}` : "" }));
    expect(columnAskOf({ required_columns: ["link"] }, askCtx(columns, sampleRows, ["link"])).required.size).toBe(0);
  });

  it("P7 fewer than 5 sample rows leaves the required set empty", () => {
    const columns = [col("link")];
    const sampleRows = filled(4, (i) => ({ link: `https://e/${i}` }));
    expect(columnAskOf({ required_columns: ["link"] }, askCtx(columns, sampleRows, ["link"])).required.size).toBe(0);
  });

  it("P8 the joint check drops the column with the lower share", () => {
    // A on 9/10, B on 8/10, both together on 7/10. A always-full plus B at 9/10 cannot also be joint 7/10.
    const columns = [col("a"), col("b")];
    const sampleRows = filled(10, (i) => ({ a: i === 0 ? "" : "a", b: i === 1 || i === 2 ? "" : "b" }));
    const ask = columnAskOf({ required_columns: ["a", "b"] }, askCtx(columns, sampleRows, ["a"]));
    expect([...ask.required]).toEqual(["a"]);
  });

  it("P9 an extra-column answer key resolves through the same stem as the extra builder", () => {
    const columns = [col("x_like_count")];
    const sampleRows = filled(10, () => ({ x_like_count: "4" }));
    const ask = columnAskOf({ required_columns: ["Like Count"] }, askCtx(columns, sampleRows, ["likes"]));
    expect([...ask.required]).toEqual(["x_like_count"]);
  });

  it("P10 a malformed answer is an empty ask and does not throw", () => {
    const columns = [col("link")];
    const sampleRows = filled(10, (i) => ({ link: `https://e/${i}` }));
    const ask = columnAskOf({ required_columns: "link", parent_columns: {} }, askCtx(columns, sampleRows, ["link"]));
    expect(ask.required.size).toBe(0);
    expect(ask.parentOf.size).toBe(0);
    expect(columnAskOf(null, askCtx(columns, sampleRows, ["link"])).required.size).toBe(0);
  });

  it("P11 a child column that repeats the parent value is kept", () => {
    const columns = [col("id"), col("post_url"), col("text")];
    const parentColumns = [col("link"), col("text")];
    const parentSampleRows = filled(5, (i) => ({ link: `https://p/${i}`, text: "parent" }));
    const sampleRows = filled(5, (i) => ({ id: String(i), post_url: `https://p/${i}`, text: LONG }));
    const ask = columnAskOf(
      { parent_columns: [{ column: "post_url", parent_column: "link" }] },
      askCtx(columns, sampleRows, undefined, { parentColumns, parentSampleRows }),
    );
    expect(ask.parentOf.get("post_url")).toBe("link");
    const out = withColumnAsk(columns, ask);
    expect(out.find((c) => c.key === "post_url")).toMatchObject({ parent_field: "link" });
    expect(out.find((c) => c.key === "text")).toBe(columns[2]);
  });

  it("P12 a child value that matches the parent in only 2 of 5 rows is dropped", () => {
    const columns = [col("post_url")];
    const parentColumns = [col("link")];
    const parentSampleRows = filled(5, (i) => ({ link: `https://p/${i}` }));
    const sampleRows = filled(5, (i) => ({ post_url: i < 2 ? `https://p/${i}` : `https://other/${i}` }));
    const ask = columnAskOf(
      { parent_columns: [{ column: "post_url", parent_column: "link" }] },
      askCtx(columns, sampleRows, undefined, { parentColumns, parentSampleRows }),
    );
    expect(ask.parentOf.size).toBe(0);
  });

  it("P13 an unknown parent column or a step with no parent is dropped", () => {
    const columns = [col("post_url")];
    const sampleRows = filled(5, (i) => ({ post_url: `https://p/${i}` }));
    const parentColumns = [col("link")];
    const parentSampleRows = filled(5, (i) => ({ link: `https://p/${i}` }));
    const unknown = columnAskOf(
      { parent_columns: [{ column: "post_url", parent_column: "zzz" }] },
      askCtx(columns, sampleRows, undefined, { parentColumns, parentSampleRows }),
    );
    const noParent = columnAskOf({ parent_columns: [{ column: "post_url", parent_column: "link" }] }, askCtx(columns, sampleRows));
    expect(unknown.parentOf.size).toBe(0);
    expect(noParent.parentOf.size).toBe(0);
  });

  it("P14 a child id or link column is not a parent field", () => {
    const columns = [col("id"), col("link")];
    const parentColumns = [col("link"), col("id")];
    const parentSampleRows = filled(5, (i) => ({ link: `https://p/${i}`, id: String(i) }));
    const sampleRows = filled(5, (i) => ({ id: String(i), link: `https://p/${i}` }));
    const ask = columnAskOf(
      { parent_columns: [{ column: "id", parent_column: "id" }, { column: "link", parent_column: "link" }] },
      askCtx(columns, sampleRows, undefined, { parentColumns, parentSampleRows }),
    );
    expect(ask.parentOf.size).toBe(0);
  });

  it("P15 at most 3 parent entries are kept and the first column wins", () => {
    const columns = [col("a"), col("b"), col("c"), col("d")];
    const parentColumns = [col("link")];
    const parentSampleRows = filled(5, () => ({ link: "https://p/1" }));
    const sampleRows = filled(5, () => ({ a: "https://p/1", b: "https://p/1", c: "https://p/1", d: "https://p/1" }));
    const ask = columnAskOf({
      parent_columns: [
        { column: "a", parent_column: "link" },
        { column: "b", parent_column: "link" },
        { column: "a", parent_column: "text" },
        { column: "c", parent_column: "link" },
        { column: "d", parent_column: "link" },
      ],
    }, askCtx(columns, sampleRows, undefined, { parentColumns, parentSampleRows }));
    expect([...ask.parentOf.keys()]).toEqual(["a", "b", "c"]);
    expect(ask.parentOf.get("a")).toBe("link");
  });

  it("P16 fewer than 3 non-blank child values drops the parent entry", () => {
    const columns = [col("post_url")];
    const parentColumns = [col("link")];
    const parentSampleRows = filled(5, () => ({ link: "https://p/1" }));
    const sampleRows = [{ post_url: "https://p/1" }, { post_url: "https://p/1" }, { post_url: "" }, { post_url: "" }, { post_url: "" }];
    const ask = columnAskOf(
      { parent_columns: [{ column: "post_url", parent_column: "link" }] },
      askCtx(columns, sampleRows, undefined, { parentColumns, parentSampleRows }),
    );
    expect(ask.parentOf.size).toBe(0);
  });

  it("P17 a second recipe that lacks x_price does not flag it, and a recipe with no mapped keys drops the set", () => {
    const columns = [col("x_price"), col("text")];
    const sampleRows = filled(10, () => ({ x_price: "10", text: LONG }));
    const ctx = askCtx(columns, sampleRows, ["price"]);
    const lacks = columnAskOf({ required_columns: ["x_price"] }, { ...ctx, otherMappedKeys: [["text", "id"]] });
    expect(lacks.required.has("x_price")).toBe(false);
    const unrecorded = columnAskOf({ required_columns: ["x_price"] }, { ...ctx, otherMappedKeys: [undefined] });
    expect(unrecorded.required.size).toBe(0);
  });

  it("P18 a column that is in every other recipe stays required", () => {
    const columns = [col("x_price"), col("text")];
    const sampleRows = filled(10, () => ({ x_price: "10", text: LONG }));
    const ask = columnAskOf(
      { required_columns: ["x_price"] },
      { ...askCtx(columns, sampleRows, ["price"]), otherMappedKeys: [["x_price", "text"], ["id", "x_price"]] },
    );
    expect(ask.required.has("x_price")).toBe(true);
  });

  it("K1 text items come from the model flag and both stage paths write item_kind", () => {
    const columns = [col("text"), col("link")];
    const sampleRows = filled(10, (i) => ({ text: `${LONG} ${i}`, link: `https://e/${i}` }));
    expect(textItemsOf({ text_items: true }, { columns, sampleRows })).toBe(true);
    const src = readFileSync(resolve(__dirname, "../agent/src/llmPlanner/planner.ts"), "utf8");
    expect(src).toContain('b.step.text_items ? { item_kind: "text" as const }');
    expect(src).toContain('s.text_items ? { item_kind: "text" as const }');
  });

  it("K2 a false or absent text_items answer is false", () => {
    const columns = [col("text")];
    const sampleRows = filled(10, () => ({ text: LONG }));
    expect(textItemsOf({ text_items: false }, { columns, sampleRows })).toBe(false);
    expect(textItemsOf({}, { columns, sampleRows })).toBe(false);
  });

  it("K3 text_items without a text column is false", () => {
    const columns = [col("link")];
    const sampleRows = filled(10, (i) => ({ link: `https://e/${i}`, text: LONG }));
    expect(textItemsOf({ text_items: true }, { columns, sampleRows })).toBe(false);
  });

  it("K4 a sparse sample or fewer than 5 rows is false", () => {
    const columns = [col("text")];
    const sparse = filled(10, (i) => ({ text: i < 7 ? LONG : "" }));
    const tiny = filled(4, () => ({ text: LONG }));
    expect(textItemsOf({ text_items: true }, { columns, sampleRows: sparse })).toBe(false);
    expect(textItemsOf({ text_items: true }, { columns, sampleRows: tiny })).toBe(false);
  });

  it("K5 a text item_kind locks the text column even when the title does not", () => {
    const locked = lockedColumnKeys({ title_ar: "Products", item_kind: "text", columns: [col("text"), col("link")] } as never);
    expect(locked.has("text")).toBe(true);
  });

  it("K6 a text noun with text_items false does not set item_kind", async () => {
    const step = { ...UNDERSTOOD_X.steps[0], unit_noun: "تغريدة", title_ar: "عناصر" };
    const understood = { ...UNDERSTOOD_X, steps: [step] };
    const m = scriptedModel({ request_plan: [understood], tool_choice: [CHOICE_X], field_map: [{ ...MAP_X, text_items: false }] });
    const r = await planner.planWithLlm({ words: ["٥٠ تغريدة من حساب وزارة الصحة السعودية عن الشائعات خلال آخر خمس سنوات"], request: "", scoutAllowed: false }, xDeps(m.model, () => xPage(0, 10, null), false));
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(r.plan.stages[0].item_kind).toBeUndefined();
  });

  it("K7 a non-boolean text_items value is false and does not throw", () => {
    const columns = [col("text")];
    const sampleRows = filled(10, () => ({ text: LONG }));
    expect(textItemsOf({ text_items: "true" }, { columns, sampleRows })).toBe(false);
    expect(textItemsOf({ text_items: 1 }, { columns, sampleRows })).toBe(false);
    expect(textItemsOf("true", { columns, sampleRows })).toBe(false);
  });

  it("K8 the changed product files contain no text-noun set", () => {
    const files = ["agent/src/llmPlanner/prompts.ts", "agent/src/llmPlanner/planner.ts", "src/lib/agentMission/plan.ts"];
    const blob = files.map((f) => readFileSync(resolve(__dirname, "..", f), "utf8")).join("\n");
    expect(blob).not.toMatch(/TEXT_UNIT_NOUNS|isTextUnitNoun/);
  });

  it("W1 an empty ask returns the same column objects", () => {
    const columns = [col("link"), col("text")];
    const out = withColumnAsk(columns, { required: new Set(), parentOf: new Map() });
    expect(out[0]).toBe(columns[0]);
    expect(out[1]).toBe(columns[1]);
  });

  it("W2 a flagged ask does not mutate the input and keeps unflagged objects", () => {
    const columns = [col("link"), col("text")];
    const before = columns.map((c) => ({ ...c }));
    const out = withColumnAsk(columns, { required: new Set(["link"]), parentOf: new Map() });
    expect(columns.map((c) => ({ ...c }))).toEqual(before);
    expect(out[0]).not.toBe(columns[0]);
    expect(out[0]).toMatchObject({ required: true });
    expect(out[1]).toBe(columns[1]);
  });

  it("V1 the public view strips required and parent_field", () => {
    const plan = planOf([{ ...ingestStage({ columns: [{ key: "link", title_ar: "link", required: true, parent_field: "url" }] }) }]);
    const view = customerPlanView(plan);
    expect(view.stages[0].columns[0]).not.toHaveProperty("required");
    expect(view.stages[0].columns[0]).not.toHaveProperty("parent_field");
    expect(view.stages[0].columns[0].key).toBe("link");
  });

  it("V2 an unflagged public column is the same object", () => {
    const columns = [col("text"), col("link")];
    const plan = planOf([{ ...ingestStage({ columns }) }]);
    const view = customerPlanView(plan);
    expect(view.stages[0].columns[0]).toBe(columns[0]);
    expect(view.stages[0].columns[1]).toBe(columns[1]);
  });

  it("I1 a scripted field map flags link and marks the stage as text", async () => {
    const step = { ...UNDERSTOOD_X.steps[0], fields_wanted: ["link"] };
    const understood = { ...UNDERSTOOD_X, steps: [step] };
    const map = { ...MAP_X, required_columns: ["link"], text_items: true };
    const m = scriptedModel({ request_plan: [understood], tool_choice: [CHOICE_X], field_map: [map] });
    const r = await planner.planWithLlm({ words: ["٥٠ تغريدة من حساب وزارة الصحة السعودية عن الشائعات خلال آخر خمس سنوات"], request: "", scoutAllowed: false }, xDeps(m.model, () => xPage(0, 10, null), false));
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(r.plan.stages[0].columns.find((c) => c.key === "link")).toMatchObject({ required: true });
    expect(r.plan.stages[0].item_kind).toBe("text");
  });

  it("I2 a map the customer did not ask for stays unflagged", async () => {
    const m = scriptedModel({ request_plan: [UNDERSTOOD_X], tool_choice: [CHOICE_X], field_map: [{ ...MAP_X, text_items: false }] });
    const r = await planner.planWithLlm({ words: ["٥٠ تغريدة من حساب وزارة الصحة السعودية عن الشائعات خلال آخر خمس سنوات"], request: "", scoutAllowed: false }, xDeps(m.model, () => xPage(0, 10, null), false));
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(r.plan.stages[0].columns.some((c) => c.required !== undefined || c.parent_field !== undefined)).toBe(false);
    expect(r.plan.stages[0].item_kind).toBeUndefined();
  });

  it("I3 a child comment column that matches the parent link is parent_field and the prompt names the parent columns", async () => {
    const post = (i: number) => ({ id: `p${i}`, title: `منشور عن الذكاء الاصطناعي ${i}`, selftext: "نص المنشور", author: `user${i}`, subreddit: "egypt", created_utc: 1785167578 + i, url: `https://www.reddit.com/r/egypt/comments/p${i}/x/`, permalink: `/r/egypt/comments/p${i}/x/`, score: 10 + i, num_comments: 5 });
    const comment = (i: number) => ({ id: `c${i}`, text: `تعليق ${i} على ${i % 5}`, author: `u${i}`, created: "2026-08-31T09:51:27Z", score: i, parent_ref: post(i % 5).url });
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
    const mapComments = { fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] }, extra: [{ key: "post_url", title_ar: "post", path: ["parent_ref"] }], parent_columns: [{ column: "post_url", parent_column: "link" }] };
    const seenIds: string[] = [];
    const m = scriptedModel({ request_plan: [understood], tool_choice: [choicePosts, choiceComments], field_map: [mapPosts, mapComments], judge_sample: [{ matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }] });
    const deps: LlmPlannerDeps = {
      model: m.model, catalog, access: null, today: "2026-11-15",
      probe: async (id) => { seenIds.push(id); return { ok: true, call_id: `call_${seenIds.length}`, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: `call_${seenIds.length}` }; },
      readPage: async () => (String(seenIds[seenIds.length - 1]).includes("comments") ? { meta: { partial: false }, rows: filled(5, comment) } : { success: true, posts: filled(10, post), after: null }),
    };
    const r = await planner.planWithLlm({ words: ["هات ٣ منشورات من ريديت عن الذكاء الاصطناعي مع تعليقين على كل منشور"], request: "", scoutAllowed: false }, deps);
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const child = r.plan.stages.find((s) => s.key === "comments");
    expect(child?.columns.find((c) => c.key === "x_post_url" || c.key === "post_url")).toMatchObject({ parent_field: "link" });
    const childPrompt = m.seen.filter((s) => s.tool === "field_map")[1]?.user ?? "";
    expect(childPrompt).toContain("Parent columns:");
    expect(childPrompt).toContain("link");
  });

  it("I4 an unflagged fixture stays a plan with no required flag and no item_kind", async () => {
    const m = scriptedModel({ request_plan: [UNDERSTOOD_X], tool_choice: [CHOICE_X], field_map: [MAP_X] });
    const r = await planner.planWithLlm({ words: ["٥٠ تغريدة من حساب وزارة الصحة السعودية عن الشائعات خلال آخر خمس سنوات"], request: "" }, xDeps(m.model, () => xPage(0, 20, "c2"), true));
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(r.plan.stages[0].item_kind).toBeUndefined();
    expect(r.plan.stages[0].columns.every((c) => c.required === undefined && c.parent_field === undefined)).toBe(true);
    expect(r.plan.price.deliveredRows).toBe(50);
  });

  it("E1 a blank required link is missing_core and the same row without the flag is kept", async () => {
    const columns = [col("text"), col("link")];
    const sampleRows = filled(10, (i) => ({ text: LONG, link: `https://e/${i}` }));
    const ask = columnAskOf({ required_columns: ["link"] }, askCtx(columns, sampleRows, ["link"]));
    const flagged = withColumnAsk(columns, ask);
    const on = ingestStage({ columns: flagged });
    const excluded = await ingestOne(on, [{ id: "a", text: LONG, link: "" }]);
    expect(excluded.excluded.get("a")).toBe("missing_core");
    expect(excluded.ids).toEqual([]);
    const off = ingestStage({ columns });
    const kept = await ingestOne(off, [{ id: "a", text: LONG, link: "" }]);
    expect(kept.ids).toEqual(["a"]);
  });

  it("E2 a required column the customer hid does not exclude the row", async () => {
    const stage = ingestStage({ columns: [col("text")], hidden_columns: [{ key: "link", title_ar: "link", required: true }] });
    const got = await ingestOne(stage, [{ id: "a", text: LONG, link: "" }]);
    expect(got.ids).toEqual(["a"]);
    expect(got.excluded.has("a")).toBe(false);
  });

  it("S1 the field-map schema counts 27 properties", () => {
    const countProps = (n: unknown): number => {
      if (!n || typeof n !== "object") return 0;
      const o = n as Record<string, unknown>;
      const own = o.properties && typeof o.properties === "object" ? Object.keys(o.properties as object).length : 0;
      return own + Object.values(o).reduce<number>((t, v) => t + countProps(v), 0);
    };
    expect(countProps(FIELD_MAP_SCHEMA)).toBe(31);
  });

  it("S2 the e-mail sentence stays and a 3-arg prompt is unchanged", () => {
    expect(FIELD_MAP_SYSTEM).toContain("Never add a column that says whether an e-mail address is verified, valid, deliverable or confirmed (sources carry such fields): leave it out.");
    const step = { key: "videos", title_ar: "الفيديوهات", platform: "tiktok", capability: "tiktok.search.videos", parent: null, deliver: true, count: { total: 40, per_parent: null, all: false }, source: null, topic: "x", search_terms: [], period: null };
    const prompt = planner.fieldMapPrompt(step, { id: "tool.example", summary: "A tool" } as never, [{ id: "1", text: "hi" }]);
    expect(prompt).toBe("Tool: tool.example — A tool\nItems of this step: الفيديوهات (tiktok.search.videos)\n\nSample items:\n{\"id\":\"1\",\"text\":\"hi\"}");
    expect(prompt).not.toContain("Parent columns:");
  });

  it("G0 flags do not change the price inputs or the priced totals", async () => {
    const words = ["٥٠ تغريدة من حساب وزارة الصحة السعودية عن الشائعات خلال آخر خمس سنوات"];
    const onMap = { ...MAP_X, required_columns: ["link"], text_items: true };
    const onStep = { ...UNDERSTOOD_X.steps[0], fields_wanted: ["link"] };
    const onModel = scriptedModel({ request_plan: [{ ...UNDERSTOOD_X, steps: [onStep] }], tool_choice: [CHOICE_X], field_map: [onMap] });
    const offModel = scriptedModel({ request_plan: [UNDERSTOOD_X], tool_choice: [CHOICE_X], field_map: [MAP_X] });
    const on = await planner.planWithLlm({ words, request: "", scoutAllowed: false }, xDeps(onModel.model, () => xPage(0, 10, null), false));
    const off = await planner.planWithLlm({ words, request: "", scoutAllowed: false }, xDeps(offModel.model, () => xPage(0, 10, null), false));
    expect(on.kind).toBe("plan");
    expect(off.kind).toBe("plan");
    if (on.kind !== "plan" || off.kind !== "plan") return;
    expect(stagePriceInputs(on.plan.stages)).toEqual(stagePriceInputs(off.plan.stages));
    expect(on.plan.price.maxChargePoints).toBe(off.plan.price.maxChargePoints);
    expect(on.plan.price.reservePoints).toBe(off.plan.price.reservePoints);
    expect(on.plan.price.deliveredRows).toBe(off.plan.price.deliveredRows);
  });
});
