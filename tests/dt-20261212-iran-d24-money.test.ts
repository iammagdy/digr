import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { planWithLlm, type LlmPlannerDeps } from "../agent/src/llmPlanner/planner";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedStage } from "../src/lib/agentMission/plan";

/**
 * DT-20261212-iran-split-p0 — D2/D4 MONEY ASSERTIONS (Lead Architect, Tier A-adjacent; plan D2-D4-PLAN v2 sha 97120530314d).
 * D2 test 1 (money), D4 test 1 (money), D4 test 8 (two-turn restore + pricing witness).
 * Scripted model and replayed pages only: no provider, no paid call. The literals are this fixture's own catalog costs.
 * Assertions that are red on origin/main b5eab5c0 use expect.soft so one red run shows every one of them; they still fail the test.
 * Origin/main b5eab5c0 values are written next to each literal. Money assertions are never loosened (stop rule: list, do not edit).
 */
const catalog = loadTregCatalog();

function scripted(answers: Record<string, unknown[]>) {
  const seen: string[] = [];
  const model: LlmPlannerDeps["model"] = async ({ tool }) => {
    const name = tool?.name ?? "none";
    seen.push(name);
    const next = (answers[name] ?? []).shift();
    return next === undefined ? null : { input: JSON.parse(JSON.stringify(next)), costUsd: 0.001 };
  };
  return { model, seen };
}
const repriced = (stages: PricedStage[], settings: unknown, yieldShare?: number) =>
  priceMissionByCode(stagePriceInputs(yieldShare === undefined ? stages : stages.map((s) => ({ ...s, yield_share: yieldShare }))), { settings: settings as never });

// ---------------------------------------------------------------- D2: reddit posts -> all comments
const COUNTS = [5, 7, 2, 40, 90, 1, 3, 8, 4, 6];
const redditPost = (i: number, counters: boolean) => ({
  id: `p${i}`, title: `منشور عن الذكاء الاصطناعي ${i}`, selftext: "نص المنشور", author: `user${i}`, subreddit: "egypt", created_utc: 1785167578 + i,
  url: `https://www.reddit.com/r/egypt/comments/p${i}/x/`, permalink: `/r/egypt/comments/p${i}/x/`, score: 10 + i, ...(counters ? { num_comments: COUNTS[i] } : {}),
});
const redditComment = (p: number, c: number) => ({ id: `p${p}c${c}`, text: `تعليق ${c} على ${p}`, author: `u${c}`, created: "2026-08-31T09:51:27Z", score: c, parent: `p${p}` });
const UNDERSTOOD_D2 = (child: Record<string, unknown>) => ({
  decision: "plan", understanding_ar: "ثلاثة منشورات من ريديت عن الذكاء الاصطناعي مع كل تعليقاتها.", assumptions_ar: [],
  steps: [
    { key: "posts", title_ar: "المنشورات", platform: "reddit", capability: "reddit.search.posts", parent: null, deliver: true, count: { total: 3, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي"], period: null },
    { key: "comments", title_ar: "التعليقات", platform: "reddit", capability: "reddit.post.comments", parent: "posts", deliver: true, count: child, source: null, topic: null, search_terms: [], period: null },
  ],
});
const CHOICE_POSTS = { options: [{ endpoint_id: "scrapecreators.reddit.search.posts", params: { query: "الذكاء الاصطناعي", sort: "relevance" }, cursor_input: "after", parent_input: null, more_params: [] }] };
const CHOICE_COMMENTS = { options: [{ endpoint_id: "crawl4ai.reddit.post.comments", params: { limit: 100 }, cursor_input: null, parent_input: { param: "url", from_field: "link" }, more_params: [] }] };
const MAP_POSTS = { fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"], comments_count: ["num_comments"] }, extra: [] };
const MAP_POSTS_NO_COUNTER = { fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"] }, extra: [] };
const MAP_COMMENTS = { fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] }, extra: [] };

async function planD2(counters: boolean, child: Record<string, unknown>) {
  const m = scripted({ request_plan: [UNDERSTOOD_D2(child)], tool_choice: [CHOICE_POSTS, CHOICE_COMMENTS], field_map: [counters ? MAP_POSTS : MAP_POSTS_NO_COUNTER, MAP_COMMENTS], judge_sample: [{ matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }] });
  const pages = new Map<string, unknown>();
  let n = 0;
  const deps: LlmPlannerDeps = {
    model: m.model, catalog, access: null, today: "2026-11-15",
    probe: async (id, params) => {
      n += 1;
      const call_id = `call_${n}`;
      const isComments = id.includes("comments");
      pages.set(call_id, isComments
        ? { meta: { partial: false }, rows: Array.from({ length: 4 }, (_, k) => redditComment(Number(/\/p(\d+)\//.exec(String(params.url))?.[1] ?? 0), k)) }
        : { success: true, posts: Array.from({ length: 10 }, (_, k) => redditPost(k, counters)), after: null });
      return { ok: true, call_id, http_status: 200, rows_in_page: isComments ? 4 : 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id } as never;
    },
    readPage: async (c) => pages.get(c) ?? null,
  };
  const r = await planWithLlm({ words: ["هات ٣ منشورات من ريديت عن الذكاء الاصطناعي مع كل التعليقات"], request: "", scoutAllowed: false }, deps);
  if (r.kind !== "plan") throw new Error(`expected a plan, got ${r.kind}`);
  return r.plan;
}

describe("D2 test 1 — money: live child counters size the hold, not the 500 cap", () => {
  it("live 5/7/2 reserve is below 1/10 of the no-counter reserve (main: both 2945)", async () => {
    const live = await planD2(true, { total: null, per_parent: null, all: true });
    const noCounter = await planD2(false, { total: null, per_parent: null, all: true });
    const comments = (live.stages as PricedStage[]).find((s) => s.key === "comments")!;
    expect.soft(comments.planned_rows).toBe(33); // main: 1500
    // The hold is the checked-in price of the plan's own stages (no side path).
    expect(live.price).toEqual(repriced(live.stages as PricedStage[], live.price.settings));
    expect.soft(live.price.reservePoints).toBeLessThan(noCounter.price.reservePoints / 10);
    expect.soft(noCounter.price.reservePoints).toBeGreaterThanOrEqual(10 * live.price.reservePoints);
    // Fixture literals (main b5eab5c0: live = no-counter = unit 1.703366 / max 2561 / reserve 2945, 1503 rows).
    expect.soft([live.price.unitPricePoints, live.price.maxChargePoints, live.price.reservePoints, live.price.deliveredRows]).toEqual([5.558927, 201, 231, 36]);
    expect([noCounter.price.maxChargePoints, noCounter.price.reservePoints, noCounter.price.deliveredRows]).toEqual([2561, 2945, 1503]); // unchanged from main
  });

  it("a customer per_parent number keeps today's price (main: unit 17.409456 / max 157 / reserve 181)", async () => {
    const cust = await planD2(true, { total: null, per_parent: 2, all: true });
    expect([cust.price.unitPricePoints, cust.price.maxChargePoints, cust.price.reservePoints, cust.price.deliveredRows]).toEqual([17.409456, 157, 181, 9]);
  });
});

// ---------------------------------------------------------------- D4: keyword root step, judged sample
const kwPost = (route: string, pg: number, i: number) => ({
  id: `${route}${pg}p${i}`, title: `منشور ${route}${pg}-${i}`, selftext: "نص", author: `user${i}`, subreddit: "egypt", created_utc: 1785167578 + pg * 100 + i,
  url: `https://www.reddit.com/r/egypt/comments/${route}${pg}p${i}/x/`, score: i,
});
const UNDERSTOOD_KW = (total: number, acceptsAvailable = false) => ({
  decision: "plan", understanding_ar: "منشورات من ريديت عن الذكاء الاصطناعي.", assumptions_ar: [], ...(acceptsAvailable ? { accepts_available: true } : {}),
  steps: [{ key: "posts", title_ar: "المنشورات", platform: "reddit", capability: "reddit.search.posts", parent: null, deliver: true, count: { total, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي"], period: null }],
});
const KW_OPTION = { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: "الذكاء الاصطناعي", sort: "relevance" }, cursor_input: "after", parent_input: null, more_params: [] };
const KW_SECOND_OPTION = { endpoint_id: "crawl4ai.reddit.search.posts", params: { query: "ذكاء اصطناعي", sort: "new" }, cursor_input: null, parent_input: null, more_params: [] };
const MAP_KW = { fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"] }, extra: [] };

/** Pages: route "g" (the primary tool) has `primaryPages` cursor pages; route "n" (the second tool) has one page. 10 rows each, distinct ids. */
function kwDeps(model: LlmPlannerDeps["model"], primaryPages: number, probes: string[]): LlmPlannerDeps {
  const pages = new Map<string, unknown>();
  let n = 0;
  return {
    model, catalog, access: null, today: "2026-11-15",
    probe: async (id, params) => {
      const route = id === KW_SECOND_OPTION.endpoint_id ? "n" : "g";
      const pg = params.after ? Number(String(params.after).slice(1)) : 0;
      n += 1;
      const call_id = `call_${n}`;
      probes.push(`${route}#${pg}`);
      const more = route === "g" && pg + 1 < primaryPages;
      pages.set(call_id, { success: true, posts: Array.from({ length: 10 }, (_, k) => kwPost(route, pg, k)), after: more ? `c${pg + 1}` : null });
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: more, next_cursor: more ? `c${pg + 1}` : null, shape: null, first_rows: [], warnings: [], saved: call_id } as never;
    },
    readPage: async (c) => pages.get(c) ?? null,
  };
}
const KW_WORDS = ["هات منشورات من ريديت عن الذكاء الاصطناعي"];

describe("D4 test 1 — money: an off-subject sample raises the hold by the yield factor", () => {
  async function planKw(primaryJudge: number[]) {
    const m = scripted({
      request_plan: [UNDERSTOOD_KW(3)],
      tool_choice: [{ options: [KW_OPTION, KW_SECOND_OPTION] }],
      field_map: [MAP_KW, MAP_KW],
      judge_sample: [{ matching_indices: primaryJudge }, { matching_indices: [] }],
    });
    const probes: string[] = [];
    const r = await planWithLlm({ words: KW_WORDS, request: "", scoutAllowed: false }, kwDeps(m.model, 1, probes));
    if (r.kind !== "plan") throw new Error(`expected a plan, got ${r.kind}`);
    return { plan: r.plan, probes, seen: m.seen };
  }

  it("1/10 primary + [] second page: hold = checked-in price at the judged yield, above the all-on-subject hold", async () => {
    const off = await planKw([1]);
    const on = await planKw([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const offStage = (off.plan.stages as PricedStage[])[0];
    const onStage = (on.plan.stages as PricedStage[])[0];
    const y = offStage.yield_share;
    expect(onStage.yield_share).toBe(1);
    expect.soft(y).toBe(0.05); // max(0.02, 1/20); main: 1
    // The hold is the checked-in rule on the plan's own stages, at the judged yield.
    expect(off.plan.price).toEqual(repriced(off.plan.stages as PricedStage[], off.plan.price.settings));
    // Same stages at yield 1 = the old (main) hold; the judged hold is strictly higher.
    const atOne = repriced(off.plan.stages as PricedStage[], off.plan.price.settings, 1);
    expect.soft(off.plan.price.reservePoints).toBeGreaterThan(atOne.reservePoints);
    expect.soft(off.plan.price.maxChargePoints).toBeGreaterThan(atOne.maxChargePoints);
    expect.soft(off.plan.price.reservePoints).toBeGreaterThan(on.plan.price.reservePoints);
    // By the yield factor: provider cost per delivered row scales by 1/yield, nothing else moves the provider side.
    expect(off.plan.price.providerCostUsd).toBeCloseTo((atOne.providerCostUsd ?? NaN) / (y ?? NaN), 12);
    expect(off.plan.price.deliveredRows).toBe(atOne.deliveredRows);
    // Fixture literals (main b5eab5c0: off = on = unit 25.177534 / max 76 / reserve 87; probes g#0 and n#0 on both).
    expect.soft([off.plan.price.unitPricePoints, off.plan.price.maxChargePoints, off.plan.price.reservePoints]).toEqual([50.717334, 153, 175]);
    expect([on.plan.price.unitPricePoints, on.plan.price.maxChargePoints, on.plan.price.reservePoints]).toEqual([25.177534, 76, 87]);
    expect(off.probes).toEqual(["g#0", "n#0"]); // provider probe calls = main
  });
});

describe("D4 test 8 — money: a restored scout snapshot prices at the judged yield (P0-1)", () => {
  const JUDGE_3_OF_30 = () => [{ matching_indices: [0] }, { matching_indices: [4] }, { matching_indices: [7] }];

  it("turn 2 (accepts_available, JSON round trip) = a fresh count-3 card at yield 3/30, with zero probes", async () => {
    // Turn 1: 20 requested; three cursor pages judged [0], [4], [7] -> 3 of 30; scout question.
    const m1 = scripted({
      request_plan: [UNDERSTOOD_KW(20)], tool_choice: [{ options: [KW_OPTION] }], field_map: [MAP_KW], judge_sample: JUDGE_3_OF_30(),
      scout_report: [{ message_ar: "لقيت ٣ منشورات بس.", options_ar: ["سلّمني الموجود فقط", "وسّع البحث"] }],
    });
    const p1: string[] = [];
    const r1 = await planWithLlm({ words: KW_WORDS, request: "", scoutAllowed: true }, kwDeps(m1.model, 3, p1));
    expect(r1.kind).toBe("question");
    if (r1.kind !== "question") throw new Error("expected the scout question");
    expect(p1).toEqual(["g#0", "g#1", "g#2"]);
    expect.soft(r1.scoutSnapshot![0]).toMatchObject({ found: 3, examinedCount: 30, sampleExamined: 30, sampleMatching: 3 }); // main: no sampleExamined/sampleMatching

    // Turn 2: run.ts persistence round trip, then the customer takes what was found.
    const persisted = JSON.parse(JSON.stringify(r1.scoutSnapshot));
    const m2 = scripted({ request_plan: [UNDERSTOOD_KW(20, true)] });
    let turn2Probes = 0;
    const d2 = kwDeps(m2.model, 3, []);
    d2.probe = async () => { turn2Probes += 1; throw new Error("turn 2 must not probe the restored step"); };
    const r2 = await planWithLlm({ words: [...KW_WORDS, r1.options_ar[0]], request: "", exchanges: [{ question: r1.question_ar, answer: r1.options_ar[0] }], scoutAllowed: false, priorScout: persisted }, d2);
    expect(turn2Probes).toBe(0);
    expect(r2.kind).toBe("plan");
    if (r2.kind !== "plan") throw new Error("expected a plan in turn 2");
    const s2 = (r2.plan.stages as PricedStage[])[0] as PricedStage & { sample_examined?: number; sample_matching?: number };
    expect(s2.planned_rows).toBe(3);
    expect.soft(s2.yield_share).toBe(0.1); // main: 1
    expect.soft([s2.sample_examined, s2.sample_matching]).toEqual([30, 3]);

    // Fresh one-turn card: count 3, same three judged pages.
    const mf = scripted({ request_plan: [UNDERSTOOD_KW(3)], tool_choice: [{ options: [KW_OPTION] }], field_map: [MAP_KW], judge_sample: JUDGE_3_OF_30() });
    const pf: string[] = [];
    const rf = await planWithLlm({ words: KW_WORDS, request: "", scoutAllowed: false }, kwDeps(mf.model, 3, pf));
    if (rf.kind !== "plan") throw new Error("expected the fresh plan");
    const sf = (rf.plan.stages as PricedStage[])[0];
    const priceFields = (s: PricedStage) => stagePriceInputs([s])[0];
    expect(priceFields(s2)).toEqual(priceFields(sf));
    expect(r2.plan.price).toEqual(rf.plan.price);
    // Fixture literals (main b5eab5c0: turn 2 = fresh = unit 25.177534 / max 76 / reserve 87 at yield 1).
    expect.soft([r2.plan.price.unitPricePoints, r2.plan.price.maxChargePoints, r2.plan.price.reservePoints]).toEqual([37.275334, 112, 129]);
    // D-0570 amendment: the turn-1 «سلّمني الموجود فقط» option quotes the SAME max as the card that choosing it produces (judged yield), never the yield-1 max.
    const arabic = (n: number) => String(n).replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
    const take = r1.options_ar.find((o) => o.startsWith("سلّمني الموجود فقط"));
    expect(take).toBe(`سلّمني الموجود فقط (٣ منشورات، بحد أقصى ${arabic(r2.plan.price.maxChargePoints)} نقطة)`);
    expect.soft(take).toBe("سلّمني الموجود فقط (٣ منشورات، بحد أقصى ١١٢ نقطة)"); // before the amendment: ٧٦ (yield 1)
  });

  it("pricing witness through the checked-in rule: 3 delivered, USD 0.002 per raw row, review 0", () => {
    const at = (y: number) => priceMissionByCode([{ rows: 3, costPerRowUsd: 0.002, deliver: true, yield: y, reviewShare: 0 }]);
    const judged = at(3 / 30);
    const one = at(1);
    expect([judged.unitPricePoints, judged.maxChargePoints, judged.reservePoints]).toEqual([133.833334, 402, 462]);
    expect([one.unitPricePoints, one.maxChargePoints, one.reservePoints]).toEqual([34.833334, 105, 121]);
  });
});
