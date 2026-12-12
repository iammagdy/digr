import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import {
  judgedEvidenceOf,
  normalizeJudgeIndices,
  planWithLlm,
  type PlannerModel,
  type PriorScoutStepSnapshot,
} from "../agent/src/llmPlanner/planner";
import { ingestRows } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { createMemoryStore } from "../agent/src/memoryStore";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { tregResult } from "./helpers/agentHarness";

const catalog = loadTregCatalog();

const OFF_SUBJECT_LINE_AR =
  "جزء كبير من نتائج البحث ده خارج الموضوع؛ بنفحص كل نتيجة ونسلّم المطابق بس، وبتدفع على اللي يتسلّم فقط. راجع العينة أو عدّل الطلب قبل ما توافق.";
const NON_TIMELINE_JUDGE_FAILED_AR =
  "ما قدرناش نراجع عينة النتائج دي قبل عرض الخطة؛ لو نفّذت الطلب هنفحص النتائج ونسلّم المطابق لموضوعك فقط، وتقدر تراجع العينة أو تعدّل الطلب قبل ما توافق.";

function scriptedModel(
  answers: Record<string, unknown[]>,
  opts?: { onAsk?: (toolName: string, callIndex: number) => void | Promise<void> },
): { model: PlannerModel; judgeCalls: number; calls: string[] } {
  const calls: string[] = [];
  let judgeCalls = 0;
  return {
    model: (async ({ tool }) => {
      calls.push(tool.name);
      if (tool.name === "judge_sample") judgeCalls += 1;
      await opts?.onAsk?.(tool.name, calls.length);
      const next = (answers[tool.name] ?? []).shift();
      if (next === undefined) return null;
      return { input: JSON.parse(JSON.stringify(next)), costUsd: 0.001 };
    }) as PlannerModel,
    get judgeCalls() {
      return judgeCalls;
    },
    calls,
  };
}

const post = (prefix: string, i: number) => ({
  id: `${prefix}_${i}`,
  title: `منشور ${prefix} ${i}`,
  selftext: `نص ${prefix} ${i}`,
  author: `user_${prefix}_${i}`,
  subreddit: "egypt",
  created_utc: 1785167578 + i,
  url: `https://www.reddit.com/r/egypt/comments/${prefix}_${i}/x/`,
  score: 10 + i,
  num_comments: 5,
});

const MAP_POSTS = {
  fields: {
    id: ["id"],
    text: ["selftext"],
    title: ["title"],
    author: ["author"],
    posted_at: ["created_utc"],
    link: ["url"],
    likes: ["score"],
    comments_count: ["num_comments"],
  },
  extra: [],
};

const CHOICE_TWO_ROUTES = {
  options: [
    {
      endpoint_id: "scrapecreators.reddit.search.posts",
      params: { query: "الذكاء الاصطناعي", sort: "relevance" },
      cursor_input: "after",
      parent_input: null,
      more_params: [],
    },
    {
      endpoint_id: "crawl4ai.reddit.search.posts",
      params: { query: "ذكاء اصطناعي", sort: "new" },
      cursor_input: null,
      parent_input: null,
      more_params: [],
    },
  ],
};

const CHOICE_ONE_ROUTE = {
  options: [CHOICE_TWO_ROUTES.options[0]],
};

function makeUnderstood(total: number, acceptsAvailable = false) {
  return {
    decision: "plan",
    understanding_ar: `${total} منشورات عن الذكاء الاصطناعي.`,
    assumptions_ar: [],
    ...(acceptsAvailable ? { accepts_available: true } : {}),
    steps: [
      {
        key: "posts",
        title_ar: "المنشورات",
        platform: "reddit",
        capability: "reddit.search.posts",
        parent: null,
        deliver: true,
        count: { total, per_parent: null, all: false },
        source: null,
        topic: "الذكاء الاصطناعي",
        search_terms: ["الذكاء الاصطناعي", "AI"],
        period: null,
      },
    ],
  };
}

async function runKeywordScenario(opts: {
  total: number;
  judgeAnswers: unknown[];
  scoutAnswers?: unknown[];
  twoRoutes?: boolean;
  scoutAllowed?: boolean;
  primaryPages: Array<{ rows: Array<Record<string, unknown>>; after: string | null }>;
  secondPages?: Array<{ rows: Array<Record<string, unknown>>; after: string | null }>;
  priorScout?: PriorScoutStepSnapshot[];
  acceptsAvailable?: boolean;
  onAsk?: (toolName: string, callIndex: number) => void | Promise<void>;
  probeOverride?: (endpointId: string, params: Record<string, unknown>, callSeq: number) => Promise<{ ok: boolean; reason?: string }>;
}) {
  const m = scriptedModel(
    {
      request_plan: [makeUnderstood(opts.total, opts.acceptsAvailable)],
      tool_choice: [opts.twoRoutes ? CHOICE_TWO_ROUTES : CHOICE_ONE_ROUTE],
      field_map: [MAP_POSTS, MAP_POSTS],
      judge_sample: [...opts.judgeAnswers],
      ...(opts.scoutAnswers ? { scout_report: [...opts.scoutAnswers] } : {}),
    },
    { onAsk: opts.onAsk },
  );

  const primaryQueue = [...opts.primaryPages];
  const secondQueue = [...(opts.secondPages ?? [])];
  const pages = new Map<string, unknown>();
  const probeCalls: Array<{ endpointId: string; params: Record<string, unknown> }> = [];
  let callSeq = 0;

  const res = await planWithLlm(
    {
      request: "هات منشورات عن الذكاء الاصطناعي",
      words: ["هات منشورات عن الذكاء الاصطناعي"],
      scoutAllowed: opts.scoutAllowed ?? false,
      ...(opts.priorScout ? { priorScout: opts.priorScout } : {}),
    },
    {
      catalog,
      model: m.model,
      access: null,
      today: "2026-11-15",
      probe: async (endpointId: string, params: Record<string, unknown>) => {
        callSeq += 1;
        probeCalls.push({ endpointId, params });
        if (opts.probeOverride) {
          const over = await opts.probeOverride(endpointId, params, callSeq);
          if (!over.ok) return { ok: false, reason: over.reason ?? "budget_refused" } as never;
        }
        const callId = `c_${callSeq}`;
        const page =
          endpointId === "crawl4ai.reddit.search.posts"
            ? (secondQueue.shift() ?? { rows: [], after: null })
            : (primaryQueue.shift() ?? { rows: [], after: null });
        const hasMore = Boolean(page.after);
        pages.set(callId, { success: true, posts: page.rows, after: page.after });
        return {
          ok: true,
          call_id: callId,
          http_status: 200,
          rows_in_page: page.rows.length,
          has_more: hasMore,
          next_cursor: page.after,
          shape: null,
          first_rows: [],
          warnings: [],
          saved: callId,
        } as never;
      },
      readPage: async (callId: string) => pages.get(callId) ?? null,
    },
  );

  return { res, m, probeCalls };
}

describe("DT-20261212 D4: judge keyword samples honestly, real yield, try another route", () => {
  it("1. Off-subject sample [1] on first page + [] on second route: filters sample_rows, sets yield_share & evidence, adds off-subject line, zero extra probes", async () => {
    const primary10 = Array.from({ length: 10 }, (_, i) => post("p1", i));
    const second10 = Array.from({ length: 10 }, (_, i) => post("p2", i));
    const onSub = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [{ matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
      primaryPages: [{ rows: primary10, after: null }],
      secondPages: [{ rows: second10, after: null }],
    });
    const offSub = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [{ matching_indices: [1] }, { matching_indices: [] }],
      primaryPages: [{ rows: primary10, after: null }],
      secondPages: [{ rows: second10, after: null }],
    });

    expect(offSub.res.kind).toBe("plan");
    if (offSub.res.kind !== "plan") return;
    const stage = offSub.res.plan.stages[0] as any;
    expect(stage.sample_rows.map((r: any) => r.id)).toEqual(["p1_1"]);
    expect(stage.sample_examined).toBe(20);
    expect(stage.sample_matching).toBe(1);
    expect(stage.yield_share).toBeCloseTo(1 / 20, 6);
    expect(offSub.res.plan.assumptions_ar).toContain(OFF_SUBJECT_LINE_AR);
    expect((offSub.res.plan.assumptions_ar ?? []).filter((x) => x === OFF_SUBJECT_LINE_AR)).toHaveLength(1);
    expect(offSub.probeCalls.length).toBe(onSub.probeCalls.length);
  });

  it("2. On-subject sample: all 10 indices -> yield_share === 1, no off-subject line", async () => {
    const primary10 = Array.from({ length: 10 }, (_, i) => post("on", i));
    const { res } = await runKeywordScenario({
      total: 3,
      twoRoutes: false,
      judgeAnswers: [{ matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
      primaryPages: [{ rows: primary10, after: null }],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const stage = res.plan.stages[0] as any;
    expect(stage.yield_share).toBe(1);
    expect(res.plan.assumptions_ar ?? []).not.toContain(OFF_SUBJECT_LINE_AR);
  });

  it("3. Account-timeline scan: yield_share === 1, no sample_examined, accepted_ids as on main", async () => {
    const timelineEp = catalog.endpoints.find(
      (e) => e.platform === "x" && e.capability === "x.user.posts" && e.inputs.some((i) => i.name === "handle"),
    )!;
    const timelineRows = Array.from({ length: 5 }, (_, i) => ({
      id: `tw_${i}`,
      text: `تغريدة عن الذكاء الاصطناعي ${i}`,
      published_at: new Date(Date.now() - i * 3600 * 1000).toISOString(),
    }));
    const understood = {
      decision: "plan",
      understanding_ar: "تغريدات من حساب AccountA عن الذكاء الاصطناعي.",
      assumptions_ar: [],
      steps: [
        {
          key: "tweets",
          title_ar: "التغريدات",
          platform: "x",
          capability: "x.user.posts",
          parent: null,
          deliver: true,
          count: { total: 5, per_parent: null, all: false },
          source: { kind: "account", value: "AccountA" },
          topic: "الذكاء الاصطناعي",
          search_terms: ["الذكاء الاصطناعي"],
          period: null,
        },
      ],
    };
    const m = scriptedModel({
      request_plan: [understood],
      tool_choice: [{
        options: [{
          endpoint_id: timelineEp.id,
          params: { handle: "AccountA" },
          cursor_input: "cursor",
          parent_input: null,
          more_params: [],
        }],
      }],
      field_map: [{
        fields: { id: ["id"], text: ["text"], posted_at: ["published_at"] },
        extra: [],
      }],
      judge_sample: [{ matching_indices: [0, 2] }],
    });
    const pages = new Map<string, unknown>();
    const res = await planWithLlm(
      { request: "هات ٥ تغريدات من @AccountA عن الذكاء الاصطناعي", words: ["هات ٥ تغريدات من @AccountA عن الذكاء الاصطناعي"], scoutAllowed: false },
      {
        catalog,
        model: m.model,
        access: null,
        today: "2026-11-15",
        probe: async () => {
          pages.set("c1", { output: { data: { tweets: timelineRows } } });
          return {
            ok: true,
            call_id: "c1",
            http_status: 200,
            rows_in_page: 5,
            items: timelineRows,
            has_more: false,
            next_cursor: null,
            shape: null,
            first_rows: [],
            warnings: [],
            saved: "c1",
          } as never;
        },
        readPage: async (id: string) => pages.get(id) ?? null,
      },
    );
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const stage = res.plan.stages[0] as any;
    expect(stage.yield_share).toBe(1);
    expect(stage.sample_examined).toBeUndefined();
    expect(stage.relevance?.accepted_ids).toEqual(["tw_0", "tw_2"]);
  });

  it("4. Judge fails twice (null, null): raw rows kept, yield 1, S9 null line present, 2 judge calls (S5 retry)", async () => {
    const primary10 = Array.from({ length: 10 }, (_, i) => post("nf", i));
    const { res, m } = await runKeywordScenario({
      total: 3,
      twoRoutes: false,
      judgeAnswers: [null, null],
      primaryPages: [{ rows: primary10, after: null }],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const stage = res.plan.stages[0] as any;
    expect(m.judgeCalls).toBe(2);
    expect(stage.yield_share).toBe(1);
    expect(stage.sample_examined).toBeUndefined();
    expect(stage.sample_rows).toHaveLength(3);
    expect(res.plan.assumptions_ar).toContain(NON_TIMELINE_JUDGE_FAILED_AR);
  });

  it("5. (P0-2) normalizeJudgeIndices unit cases", () => {
    expect(normalizeJudgeIndices({ matching_indices: [10, 0, 0] }, 10)).toEqual([0]);
    expect(normalizeJudgeIndices({ matching_indices: [1, 1, 2] }, 10)).toEqual([1, 2]);
    expect(normalizeJudgeIndices({ matching_indices: [2, 1] }, 10)).toEqual([2, 1]);
    expect(normalizeJudgeIndices({ matching_indices: [] }, 10)).toEqual([]);
    expect(normalizeJudgeIndices({ matching_indices: [10] }, 10)).toBeNull();
    expect(normalizeJudgeIndices({ matching_indices: [-1, 1.5, "1", null] }, 10)).toBeNull();
    expect(normalizeJudgeIndices({ matching_indices: [3, "2"] }, 10)).toEqual([3]);
    expect(normalizeJudgeIndices({}, 10)).toBeNull();
    expect(normalizeJudgeIndices(null, 10)).toBeNull();
    expect(normalizeJudgeIndices("x", 10)).toBeNull();
    expect(normalizeJudgeIndices({ matching_indices: "0" }, 10)).toBeNull();
    expect(normalizeJudgeIndices({ matching_indices: [19] }, 20)).toEqual([19]);
    expect(normalizeJudgeIndices({ matching_indices: [20] }, 20)).toBeNull();
  });

  it("6. (P0-2) Out-of-batch index [10,0,0] on 11-row second route: only row 0 accepted, sample_examined 20, sample_matching 4, and execution rejects row 10", async () => {
    const primary10 = Array.from({ length: 10 }, (_, i) => post("p1", i));
    const second11 = Array.from({ length: 11 }, (_, i) => post("p2", i));
    const { res } = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [
        { matching_indices: [0, 1, 2] },
        { matching_indices: [10, 0, 0] },
      ],
      primaryPages: [{ rows: primary10, after: null }],
      secondPages: [{ rows: second11, after: null }],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const stage = res.plan.stages[0] as any;
    expect(stage.relevance.accepted_ids).toEqual(["p1_0", "p1_1", "p1_2", "p2_0"]);
    expect(stage.relevance.accepted_ids).not.toContain("p2_10");
    expect(stage.sample_examined).toBe(20);
    expect(stage.sample_matching).toBe(4);

    // Execution leg: rejecting reviewer accepts pre-accepted row 0, excludes unaccepted row 10
    const store = createMemoryStore();
    const items = await ItemStore.open(store, "msn_d4_t6", { legacyStages: [stage.key] });
    const rejectingReviewer = {
      budgetUsd: 10,
      state: async () => ({ totalCalls: 0, failedCalls: 0, spentUsd: 0, stop: null }),
      review: async () => new Map<string, boolean>(),
    };
    await ingestRows(
      { items, plan: res.plan as any, reviewer: rejectingReviewer as any, addEvent: async () => {} },
      stage,
      second11,
      { idField: "id" },
    );
    const acceptedIds = items.acceptedRows(stage.key).map((r: any) => r.id);
    expect(acceptedIds).toContain("p2_0");
    expect(acceptedIds).not.toContain("p2_10");
  });

  it("7. (P0-2) Malformed-only [10] retries once then adds nothing (10/3); valid [] does 1 call and adds to examined (20/3)", async () => {
    const primary10 = Array.from({ length: 10 }, (_, i) => post("m1", i));
    const second10 = Array.from({ length: 10 }, (_, i) => post("m2", i));

    const malformed = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [
        { matching_indices: [0, 1, 2] },
        { matching_indices: [10] },
        { matching_indices: [10] },
      ],
      primaryPages: [{ rows: primary10, after: null }],
      secondPages: [{ rows: second10, after: null }],
    });
    expect(malformed.res.kind).toBe("plan");
    if (malformed.res.kind === "plan") {
      const stage = malformed.res.plan.stages[0] as any;
      expect(malformed.m.judgeCalls).toBe(3); // 1 primary + 2 second (retry)
      expect(stage.sample_examined).toBe(10);
      expect(stage.sample_matching).toBe(3);
    }

    const validEmpty = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [
        { matching_indices: [0, 1, 2] },
        { matching_indices: [] },
      ],
      primaryPages: [{ rows: primary10, after: null }],
      secondPages: [{ rows: second10, after: null }],
    });
    expect(validEmpty.res.kind).toBe("plan");
    if (validEmpty.res.kind === "plan") {
      const stage = validEmpty.res.plan.stages[0] as any;
      expect(validEmpty.m.judgeCalls).toBe(2); // 1 primary + 1 second (no retry)
      expect(stage.sample_examined).toBe(20);
      expect(stage.sample_matching).toBe(3);
    }
  });

  it("8. (P0-1) Two-turn keyword replay: 3-of-30 snapshot survives JSON round-trip, turn 2 does 0 probes and matches fresh 3-of-30 price; pricing witness 402/462 vs 105/121", async () => {
    const p1 = Array.from({ length: 10 }, (_, i) => post("t8a", i));
    const p2 = Array.from({ length: 10 }, (_, i) => post("t8b", i));
    const p3 = Array.from({ length: 10 }, (_, i) => post("t8c", i));

    // Turn 1: total 20, 3 of 30 across 3 pages -> scout question
    const turn1 = await runKeywordScenario({
      total: 20,
      twoRoutes: false,
      scoutAllowed: true,
      judgeAnswers: [
        { matching_indices: [0] },
        { matching_indices: [4] },
        { matching_indices: [7] },
      ],
      scoutAnswers: [{ message_ar: "لقيت ٣ منشورات بس.", options_ar: ["سلّمني الموجود فقط", "وسّع البحث"] }],
      primaryPages: [
        { rows: p1, after: "cur_2" },
        { rows: p2, after: "cur_3" },
        { rows: p3, after: null },
      ],
    });
    expect(turn1.res.kind).toBe("question");
    if (turn1.res.kind !== "question") return;
    expect(turn1.res.scoutSnapshot?.[0].sampleExamined).toBe(30);
    expect(turn1.res.scoutSnapshot?.[0].sampleMatching).toBe(3);

    const persistedSnapshot = JSON.parse(JSON.stringify(turn1.res.scoutSnapshot)) as PriorScoutStepSnapshot[];

    // Turn 2: accepts_available with persisted snapshot -> 0 probes, yield 0.1, off-subject line
    const turn2 = await runKeywordScenario({
      total: 20,
      twoRoutes: false,
      judgeAnswers: [],
      primaryPages: [],
      priorScout: persistedSnapshot,
      acceptsAvailable: true,
    });
    expect(turn2.res.kind).toBe("plan");
    if (turn2.res.kind !== "plan") return;
    expect(turn2.probeCalls).toHaveLength(0);
    const s2 = turn2.res.plan.stages[0] as any;
    expect(s2.yield_share).toBeCloseTo(0.1, 6);
    expect(s2.sample_examined).toBe(30);
    expect(s2.sample_matching).toBe(3);
    expect(turn2.res.plan.assumptions_ar).toContain(OFF_SUBJECT_LINE_AR);

    // Fresh 1-turn at count.total 3 with the same 3-of-30 pages -> identical price
    const fresh3 = await runKeywordScenario({
      total: 3,
      twoRoutes: false,
      judgeAnswers: [
        { matching_indices: [0] },
        { matching_indices: [4] },
        { matching_indices: [7] },
      ],
      primaryPages: [
        { rows: p1, after: "cur_2" },
        { rows: p2, after: "cur_3" },
        { rows: p3, after: null },
      ],
    });
    expect(fresh3.res.kind).toBe("plan");
    if (fresh3.res.kind === "plan") {
      expect(turn2.res.plan.price.unitPricePoints).toBe(fresh3.res.plan.price.unitPricePoints);
      expect(turn2.res.plan.price.maxChargePoints).toBe(fresh3.res.plan.price.maxChargePoints);
      expect(turn2.res.plan.price.reservePoints).toBe(fresh3.res.plan.price.reservePoints);
    }

    // HoCR pricing witness through checked-in priceMissionByCode (3 delivered, $0.002/raw row, reviewShare 0)
    const pYield30 = priceMissionByCode([{
      rows: 3,
      costPerRowUsd: 0.002,
      deliver: true,
      yield: 3 / 30,
      reviewShare: 0,
    }]);
    expect(pYield30.unitPricePoints).toBeCloseTo(133.833334, 5);
    expect(pYield30.maxChargePoints).toBe(402);
    expect(pYield30.reservePoints).toBe(462);

    const pYield1 = priceMissionByCode([{
      rows: 3,
      costPerRowUsd: 0.002,
      deliver: true,
      yield: 1,
      reviewShare: 0,
    }]);
    expect(pYield1.unitPricePoints).toBeCloseTo(34.833334, 5);
    expect(pYield1.maxChargePoints).toBe(105);
    expect(pYield1.reservePoints).toBe(121);
  });

  it("9. (P0-1) Defaults kept: missing evidence, invalid values, timeline snapshot, and failed judge all yield 1", () => {
    expect(judgedEvidenceOf(undefined)).toBeNull();
    expect(judgedEvidenceOf({})).toBeNull();
    expect(judgedEvidenceOf({ sampleExamined: 0, sampleMatching: 0 })).toBeNull();
    expect(judgedEvidenceOf({ sampleExamined: 30, sampleMatching: 31 })).toBeNull();
    expect(judgedEvidenceOf({ sampleExamined: 30.5, sampleMatching: 3 })).toBeNull();
    expect(judgedEvidenceOf({ sampleExamined: "30" as any, sampleMatching: 3 })).toBeNull();
    expect(judgedEvidenceOf({ sampleExamined: 30, sampleMatching: 3 })).toEqual({ examined: 30, matching: 3 });
  });

  it("10. (Should-fix, S7) Paging pins: (a) 3/10 at target 3 judges second page 1 with 0 extra probes; (b) 1/10 at target 3 follows primary cursor then second", async () => {
    const p1 = Array.from({ length: 10 }, (_, i) => post("pg1", i));
    const p2 = Array.from({ length: 10 }, (_, i) => post("pg2", i));
    const s1 = Array.from({ length: 10 }, (_, i) => post("sec1", i));
    const s2 = Array.from({ length: 10 }, (_, i) => post("sec2", i));

    // (a) primary 3/10 at target 3 (off-subject, >= target): second page 1 judged, second cursor NOT followed
    const a = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [
        { matching_indices: [0, 1, 2] },
        { matching_indices: [0] },
      ],
      primaryPages: [{ rows: p1, after: "p_next" }, { rows: p2, after: null }],
      secondPages: [{ rows: s1, after: "s_next" }, { rows: s2, after: null }],
    });
    expect(a.res.kind).toBe("plan");
    expect(a.m.judgeCalls).toBe(2);
    expect(a.probeCalls.map((c) => c.endpointId)).toEqual([
      "scrapecreators.reddit.search.posts",
      "crawl4ai.reddit.search.posts",
    ]);

    // (b) primary 1/10 at target 3 (thin): cursor loop runs, second-route judge runs if still short
    const b = await runKeywordScenario({
      total: 3,
      twoRoutes: true,
      judgeAnswers: [
        { matching_indices: [0] },
        { matching_indices: [1] },
        { matching_indices: [2] },
      ],
      primaryPages: [{ rows: p1, after: "p_next" }, { rows: p2, after: null }],
      secondPages: [{ rows: s1, after: null }],
    });
    expect(b.res.kind).toBe("plan");
    if (b.res.kind === "plan") {
      const stage = b.res.plan.stages[0] as any;
      expect(b.m.judgeCalls).toBe(3);
      expect(stage.sample_examined).toBe(30);
      expect(stage.sample_matching).toBe(3);
    }
  });

  it("11. (Should-fix) Refusals: (a) meter refuses S7 second-page judge -> unserved, 0 probes after; (b) gateway refuses next primary cursor page -> loop stops, no hold", async () => {
    const p1 = Array.from({ length: 10 }, (_, i) => post("r1", i));
    const p2 = Array.from({ length: 10 }, (_, i) => post("r2", i));
    const s1 = Array.from({ length: 10 }, (_, i) => post("rs1", i));

    let probeCountAfterRefusal = 0;
    let judgeSeen = 0;
    let refusedNow = false;
    await expect(
      runKeywordScenario({
        total: 3,
        twoRoutes: true,
        judgeAnswers: [{ matching_indices: [0, 1, 2] }],
        primaryPages: [{ rows: p1, after: null }],
        secondPages: [{ rows: s1, after: null }],
        onAsk: (toolName) => {
          if (toolName === "judge_sample") {
            judgeSeen += 1;
            if (judgeSeen === 2) {
              refusedNow = true;
              throw new Error("llm_daily_cap_reached");
            }
          }
        },
        probeOverride: async () => {
          if (refusedNow) probeCountAfterRefusal += 1;
          return { ok: true };
        },
      }),
    ).rejects.toThrow("llm_daily_cap_reached");
    expect(probeCountAfterRefusal).toBe(0);

    // (b) Gateway refuses next primary cursor page -> cursor loop stops with no further cursor send
    const b = await runKeywordScenario({
      total: 20,
      twoRoutes: false,
      scoutAllowed: true,
      judgeAnswers: [{ matching_indices: [0] }],
      scoutAnswers: [{ message_ar: "لقيت منشور واحد.", options_ar: ["سلّمني الموجود فقط", "وسّع البحث"] }],
      primaryPages: [{ rows: p1, after: "cur_2" }, { rows: p2, after: "cur_3" }],
      probeOverride: async (_ep, _params, callSeq) => {
        if (callSeq >= 2) return { ok: false, reason: "planning_budget_exceeded" };
        return { ok: true };
      },
    });
    expect(b.probeCalls.some((c) => c.params.after === "cur_2")).toBe(true);
    expect(b.probeCalls.some((c) => c.params.after === "cur_3")).toBe(false);
  });
});
