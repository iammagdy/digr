import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTRA_KEY_PREFIX, filterVerdict, findFilterFields, resolveFilters } from "../src/lib/agentMission/filters";
import { mappedFieldsOf, runnableRecipesOf, stageLevel } from "../src/lib/agentMission/enforcement";
import { validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";

// DT-20261209-x-replies: live msn_7b00a3c7 («عشرة منشورات ... بدون الردود») mapped the source's `isReply` as an EXTRA column; the mapper mints extra keys as `x_<key>` (planner.ts checkFieldMap), so the reply flag arrived as
// `x_is_reply`, which the fixed-name reply-flag pattern (anchored at the start) did not recognise → «exclude replies» stayed PARTIAL (text starts with «@» only) and the card said «نصفّي الردود بقدر ما يتيحه المصدر».
const STORED_PLAN = JSON.parse(readFileSync(resolve(__dirname, "fixtures/dt-20261207-place-filter-bind/live-plan.json"), "utf8")) as PricedPlan;
const LIVE_KEYS = ["id", "text", "author", "username", "posted_at", "link", "likes", "replies_count", "shares", "views", "language", "c_id", "c_url", "c_authorId", "c_authorName", "c_conversationId", "x_author_followers", "x_author_verified", "x_quote_count", "x_bookmark_count", "x_is_reply"];
// the model-first recipe mapper opts in (`mappedFieldsOf` → prefixedReplyFlag); every other caller of findFilterFields keeps the old default
const flagOf = (keys: string[], titles: Record<string, string> = {}) => findFilterFields({ mappedKeys: keys, columnKeys: [], textColumns: ["text"], columnTitles: titles, prefixedReplyFlag: true }).replyFlag;
const flagOfDefault = (keys: string[]) => findFilterFields({ mappedKeys: keys, columnKeys: [], textColumns: ["text"] }).replyFlag;

describe("X-REPLIES: the reply flag the mapper mints as an extra column is recognised", () => {
  it("MUST-PASS 1 (the live keys): `x_is_reply` is the reply flag even when its column title says nothing about replies", () => {
    expect(flagOf(LIVE_KEYS, { x_is_reply: "حالة التغريدة" })).toBe("x_is_reply");
    expect(flagOf(LIVE_KEYS)).toBe("x_is_reply");
  });
  it("the prefix is the mapper's own: planner.ts still mints `x_${key}` (source pin)", () => {
    expect(EXTRA_KEY_PREFIX).toBe("x_");
    expect(readFileSync(resolve(__dirname, "../agent/src/llmPlanner/planner.ts"), "utf8")).toContain("extra.push({ key: `x_${key}`");
  });
  it("P0-2: the prefixed form is read ONLY for the boolean-shaped flags (`is_reply`, `isReply`, `is_comment_reply`), and the exact keys the pattern knew keep working unprefixed", () => {
    for (const k of ["is_reply", "isReply", "is_comment_reply"]) expect(flagOf(["id", "text", `x_${k}`])).toBe(`x_${k}`);
    for (const k of ["is_reply", "isReply", "in_reply_to_status_id", "reply_to_user", "replying_to", "is_comment_reply"]) expect(flagOf(["id", "text", k])).toBe(k);
  });
  it("P0-2 COUNTER-CASES: a prefixed id or counter is NOT a flag (a root's id is null, a reply's is set: reading it as a flag drops the whole thread); neither are counters and look-alikes", () => {
    for (const k of ["x_in_reply_to_id", "x_in_reply_to_status_id", "x_inReplyToId", "x_reply_to_user", "x_replying_to", "x_parent_comment_id", "x_reply_to_count", "x_reply_total_cnt", "x_parent_comment_count",
      "replies_count", "x_replies_count", "reply_count", "x_reply_count", "x_is_reply_count", "x_replied", "x_author_followers", "xis_reply", "x_x_is_reply_count", "y_is_reply", "ab_is_reply", "_is_reply"]) expect(flagOf(["id", "text", k]), k).toBeNull();
  });
  it("the exact key wins over the prefixed one (other platforms and older plans unchanged)", () => {
    expect(flagOf(["id", "text", "x_is_reply", "is_reply"])).toBe("is_reply");
    expect(flagOf(["id", "text", "is_reply"])).toBe("is_reply");
  });
  it("MUST-PASS (no reply flag → identical): the fields of a key list with no reply flag are exactly what main gave (pinned from main 2ab6da7c; the place and media fields are not asserted: another change owns them)", () => {
    const keys = ["id", "text", "author", "username", "posted_at", "link", "likes", "replies_count", "language", "x_quote_count"];
    const f = findFilterFields({ mappedKeys: keys, columnKeys: [], textColumns: ["text"] });
    expect(f).toMatchObject({ text: "text", date: "posted_at", account: "username", accountFields: ["author", "username"], replyFlag: null, repostFlag: null, lang: "language", entityFields: [] });
  });
  it("P0-1: WITHOUT the opt-in findFilterFields is exactly what main gave: `x_is_reply` is not found (the legacy validator and the engine refit keep their price)", () => {
    expect(flagOfDefault(LIVE_KEYS)).toBeNull();
    expect(flagOfDefault(["id", "text", "x_is_reply"])).toBeNull();
    expect(flagOfDefault(["id", "text", "is_reply"])).toBe("is_reply");
    // the recipe mapper is the one that opts in
    expect(mappedFieldsOf(LIVE_KEYS, { columns: [], textColumns: ["text"] }).replyFlag).toBe("x_is_reply");
  });
  it("the reposts flag is NOT widened (its pattern also holds «is_post» / «is_tweet»: a prefixed key like that would exclude every row)", () => {
    expect(findFilterFields({ mappedKeys: ["id", "text", "x_is_retweet"], columnKeys: [] }).repostFlag).toBeNull();
    expect(findFilterFields({ mappedKeys: ["id", "text", "is_retweet"], columnKeys: [] }).repostFlag).toBe("is_retweet");
  });
});

describe("X-REPLIES: on the live plan the condition is FULL and the rows are classified by the source's own flag", () => {
  const stage = STORED_PLAN.stages[0];
  const recipes = runnableRecipesOf(stage);
  const shapeWith = (title: string) => ({ columns: stage.columns.map((c) => (c.key === "x_is_reply" ? { ...c, title_ar: title } : c)), textColumns: ["text"], isChild: false, unitAr: "تغريدات" });
  it("MUST-PASS 1: the stage level of «exclude replies» is full (it was partial: the card said «بقدر ما يتيحه المصدر»), every runnable recipe maps the flag", () => {
    expect(recipes.length).toBeGreaterThan(0);
    expect(stageLevel("exclude_replies", "ar", recipes, shapeWith("حالة التغريدة"))).toBe("full");
  });
  it("P0-2 mixed thread page (control): a recipe that maps a prefixed parent id / reply counter stays PARTIAL, binds no flag, and a root post (null parent id) is not dropped", () => {
    const threadRecipe = [{ mappedKeys: ["id", "text", "x_in_reply_to_id", "x_reply_total_cnt", "x_reply_to_count", "x_parent_comment_count"] }];
    expect(stageLevel("exclude_replies", "ar", threadRecipe, shapeWith("حالة التغريدة"))).toBe("partial");
    const fields = mappedFieldsOf(threadRecipe[0].mappedKeys, { columns: [], textColumns: ["text"] });
    expect(fields.replyFlag).toBeNull();
    const { filters } = resolveFilters([{ kind: "exclude_replies", level: "partial" }], fields, "posts");
    expect(filters[0].field).toBeUndefined();
    const ctx = { now: Date.parse("2026-12-07T02:00:00Z"), textKey: "text" };
    expect(filterVerdict(filters, { text: "منشور أصلي", x_in_reply_to_id: null }, ctx)).toBeNull();
    expect(filterVerdict(filters, { text: "@فلان رد", x_in_reply_to_id: "123" }, ctx)).toBe("filter_reply");
  });
  it("COUNTER: a recipe that does not map the flag keeps the stage at partial (the text check only), and one without text at none", () => {
    const noFlag = recipes.map((r) => ({ mappedKeys: (r.mappedKeys ?? []).filter((k) => k !== "x_is_reply") }));
    expect(stageLevel("exclude_replies", "ar", noFlag, shapeWith("حالة التغريدة"))).toBe("partial");
    expect(stageLevel("exclude_replies", "ar", noFlag.map((r) => ({ mappedKeys: r.mappedKeys.filter((k) => k !== "text") })), shapeWith("حالة التغريدة"))).toBe("none");
  });
  it("the filter binds the flag, a reply row is excluded, a non-reply passes, a row without the flag is not delivered as compliant (D-0502)", () => {
    const fields = mappedFieldsOf(LIVE_KEYS, { columns: [], textColumns: ["text"] });
    const { filters, issues } = resolveFilters([{ kind: "exclude_replies", level: "full" }], fields, "posts");
    expect(issues).toEqual([]);
    expect(filters[0]).toMatchObject({ kind: "exclude_replies", field: "x_is_reply" });
    const ctx = { now: Date.parse("2026-12-07T02:00:00Z"), textKey: "text" };
    expect(filterVerdict(filters, { text: "تغريدة", x_is_reply: true }, ctx)).toBe("filter_reply");
    expect(filterVerdict(filters, { text: "تغريدة", x_is_reply: false }, ctx)).toBeNull();
    expect(filterVerdict(filters, { text: "تغريدة" }, ctx)).toBe("filter_reply");
    // the source's flag AND the text: a reply the source did not flag still starts with the handle it answers
    expect(filterVerdict(filters, { text: "@someone شكرا", x_is_reply: false }, ctx)).toBe("filter_reply");
  });
});

// pinned from main 2ab6da7c (HoCR's case: before the opt-in the patch gave yield 0.5, reserve 225, max 196)
// DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): only the `pricedUnder` stamp moved 4 -> 5 (CATALOG_PRICE_REV 5; no corrected row here); every other field, every price included, is byte-identical.
// DT-20261216-treg-repricing (revision 6): only the `pricedUnder` stamp moved 5 -> 6 (no revision-6 row here); every other field is byte-identical.
// DT-20261218-treg-price-holds (revision 7, D-0649): only the `pricedUnder` stamp moved 6 -> 7 (no revision-7 row here); every other field is byte-identical.
// DT-20261218-treg-rev8-holds (revision 8): only the `pricedUnder` stamp moved 7 -> 8 (no revision-8 row here); every other field is byte-identical.
// DT-20261219-diffbot-facet-cap (revision 9): only the `pricedUnder` stamp moved 8 -> 9 (no diffbot search row here); every other field is byte-identical.
// DT-20261219-treg-undercharge-sweep (revision 10, D-0651): only the `pricedUnder` stamp moved 9 -> 10 (no revision-10 row and no cap-only row here); every other field is byte-identical.
// OPS-TREG-cloro-reprice CHANGED (revision 11): only the price stamp pricedUnder 10 -> 11 was re-pinned; the run where ONLY the stamps were 11 (no Cloro price moved) gives the same pins byte for byte, so rows, prices, holds and money are unchanged.
// OPS-TREG-price-rev12 CHANGED (revision 12): only the price stamp pricedUnder 11 -> 12 was re-pinned (no revision-12 id is used here); every other field, every price included, is byte-identical.
// OPS-TREG-price-rev13 CHANGED (revision 13, D-0781): only the price stamp pricedUnder 12 -> 13 was re-pinned (no Findymail id is used here); every other field is byte-identical.
// OPS-TREG-price-rev14 CHANGED (revision 14, PART 2, D-0788): only the price stamp pricedUnder 13 -> 14 was re-pinned (no Akta, DFS serp or leadsforge id is used here); every other field is byte-identical.
// OPS-TREG-price-rev15 CHANGED (revision 15, D-0796): only the price stamp pricedUnder 14 -> 15 was re-pinned (no DFS per_result id is used here); every other field, every price included, is byte-identical.
// OPS-TREG-price-rev16 CHANGED (revision 16, D-0810): only the price stamp pricedUnder 15 -> 16 was re-pinned (none of the 7 revision-16 ids is used here); every other field, every price included, is byte-identical (the run with ONLY the stamps at 16 gives the same pins, proved in docs/diger-team/OPS-TREG-price-rev16.md).
// OPS-TREG-price-rev17 CHANGED (revision 17, D-0838): only the price stamp pricedUnder 16 -> 17 was re-pinned; every other field, every price included, is byte-identical.
// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the price stamp pricedUnder 17 -> 18 was re-pinned; every other number is byte-identical.
// DT-20261230-TREG-DRIFT CHANGED (revision 19): only the price stamp pricedUnder 18 -> 19 was re-pinned; every other number is byte-identical.
// DT-20270101-PRICE-REV20 CHANGED (revision 20): only the price stamp pricedUnder 19 -> 20 was re-pinned; every other number is byte-identical.
const MAIN_LEGACY_PIN = JSON.stringify(JSON.parse('{"field":null,"yield":1,"planned":300,"price":{"rule":2,"pricedUnder":20,"totalCostUsd":0.011250000000000001,"providerCostUsd":0.011250000000000001,"modelCostUsd":0.013000000000000001,"deliveredRows":300,"costPerFinalRowUsd":0.00008083333333333334,"ruleUnitPoints":0.444584,"unitPricePoints":0.444584,"reservePoints":154,"maxChargePoints":134,"minChargePoints":0,"minApplied":false,"settings":{"markup":10,"minChargePoints":0},"overCap":false,"freeSourceUnitPoints":5.5,"reviewBudgetUsd":0.04872727272727273}}'));

describe("X-REPLIES P0-1: the legacy proposal validator keeps its price (the opt-in is only the model-first recipe mapper's)", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-29T12:00:00Z"), shouldAdvanceTime: false }); });
  afterEach(() => { vi.useRealTimers(); });
  const row = (n: number, reply: boolean) => ({ id: `s${n}`, text: `محمد صلاح يسجل هدفًا رقم ${n} مع ليفربول`, url: `https://x.example/s/${n}`, author: `fan${n}`, created_at: "2026-10-20T10:00:00Z", x_is_reply: reply });
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row(n, n % 2 === 0));
  const lookup = (): PlanLookup => ({
    call: (id) => (id === "call_0001" ? { id, endpointId: "anyapi.x.search.posts", ok: true, costUsd: 0.00075, rows: 20, params: { query: "محمد صلاح" } } : null),
    evidenceText: (id) => (id === "out_0001" ? JSON.stringify(rows) : JSON.stringify(rows) + " https://x.example/s/1 https://x.example/s/2 s1 s2 s3 s4 s5 s6 s7 s8"),
    endpointAllowed: () => true, requestText: "هات ٣٠٠ تغريدة عن محمد صلاح دون الردود",
  });
  const stage = () => ({
    key: "tweets", title_ar: "التغريدات", endpoint_id: "anyapi.x.search.posts", expected_rows: 300, parent_key: null, deliver: true,
    columns: [{ key: "text", title_ar: "نص التغريدة" }, { key: "url", title_ar: "رابط التغريدة" }, { key: "author", title_ar: "الحساب" }, { key: "created_at", title_ar: "التاريخ والوقت" }],
    sample_rows: rows.filter((r) => !r.x_is_reply).slice(0, 2), measured_by: ["call_0001", "out_0001"], relevance: { subject_ar: "لاعب كرة القدم محمد صلاح", terms: ["محمد صلاح"], text_columns: ["text"], min_own_words: 0 }, yield_from: "out_0001", filters: [{ kind: "exclude_replies" }],
  });
  it("MUST-PASS (legacy quote byte-identical to main): the same measured page with an `x_is_reply` key gives the same yield, price and filter as main (the flag is NOT bound by the legacy finder)", () => {
    const r = validateAndPricePlan({ summary_ar: "ستحصل على تغريدات عن لاعب كرة القدم محمد صلاح دون الردود مع نص كل تغريدة ورابطها.", stages: [stage()] }, lookup());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.plan.stages[0];
    const f = s.filters!.find((x) => x.kind === "exclude_replies")!;
    expect(JSON.stringify({ field: f.field ?? null, yield: s.yield_share ?? null, planned: s.planned_rows, price: r.plan.price })).toBe(MAIN_LEGACY_PIN);
  });
});
