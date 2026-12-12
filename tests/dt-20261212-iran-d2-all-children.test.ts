import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { allChildrenPerParentOf, planWithLlm, type PlannerModel } from "../agent/src/llmPlanner/planner";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { tregResult } from "./helpers/agentHarness";

const catalog = loadTregCatalog();

function scriptedModel(answers: Record<string, unknown[]>): { model: PlannerModel } {
  const model: PlannerModel = async ({ tool }) => {
    const next = (answers[tool.name] ?? []).shift();
    if (next === undefined) return null;
    return { input: next, costUsd: 0.001 };
  };
  return { model };
}

const CHOICE_POSTS = {
  options: [{ endpoint_id: "scrapecreators.reddit.search.posts", params: { query: "الذكاء الاصطناعي", sort: "relevance" }, cursor_input: "after", parent_input: null, more_params: [] }],
};
const CHOICE_COMMENTS = {
  options: [{ endpoint_id: "crawl4ai.reddit.post.comments", params: { limit: 100 }, cursor_input: null, parent_input: { param: "url", from_field: "link" }, more_params: [] }],
};
const MAP_POSTS = {
  fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"], comments_count: ["num_comments"] },
  extra: [],
};
const MAP_POSTS_NO_COUNTER = {
  fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"] },
  extra: [],
};
const MAP_COMMENTS = {
  fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] },
  extra: [],
};

const post = (i: number, numComments?: number) => ({
  id: `p${i}`,
  title: `منشور عن الذكاء الاصطناعي ${i}`,
  selftext: "نص المنشور",
  author: `user${i}`,
  subreddit: "egypt",
  created_utc: 1785167578 + i,
  url: `https://www.reddit.com/r/egypt/comments/p${i}/x/`,
  score: 10 + i,
  ...(numComments !== undefined ? { num_comments: numComments } : {}),
});

const commentsPage = (p: number, n: number) => ({
  meta: { partial: false },
  rows: Array.from({ length: n }, (_, k) => ({
    id: `p${p}c${k}`,
    text: `تعليق ${k} على ${p}`,
    author: `u${k}`,
    created: "2026-08-31T09:51:27Z",
    score: k,
  })),
});

async function runPlan(opts: { mapPosts: typeof MAP_POSTS | typeof MAP_POSTS_NO_COUNTER; withCounters?: boolean; childCount: { total: number | null; per_parent: number | null; all: boolean } }) {
  const withCounters = opts.withCounters ?? true;
  const posts = withCounters
    ? [post(0, 5), post(1, 7), post(2, 2), post(3, 400)]
    : [post(0), post(1), post(2), post(3)];
  const understood = {
    decision: "plan",
    understanding_ar: "ثلاثة منشورات من ريديت عن الذكاء الاصطناعي مع التعليقات على كل منشور.",
    assumptions_ar: [],
    steps: [
      { key: "posts", title_ar: "المنشورات", platform: "reddit", capability: "reddit.search.posts", parent: null, deliver: true, count: { total: 3, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي", "AI"], period: null },
      { key: "comments", title_ar: "التعليقات", platform: "reddit", capability: "reddit.post.comments", parent: "posts", deliver: true, count: opts.childCount, source: null, topic: null, search_terms: [], period: null },
    ],
  };
  const m = scriptedModel({
    request_plan: [understood],
    tool_choice: [CHOICE_POSTS, CHOICE_COMMENTS],
    field_map: [opts.mapPosts, MAP_COMMENTS],
    judge_sample: [{ matching_indices: [0, 1, 2, 3] }],
  });
  const pages = new Map<string, unknown>();
  let callSeq = 0;
  return planWithLlm(
    {
      request: "هات ٣ منشورات من ريديت عن الذكاء الاصطناعي مع كل التعليقات",
      words: ["هات ٣ منشورات من ريديت عن الذكاء الاصطناعي مع كل التعليقات"],
    },
    {
      catalog,
      model: m.model,
      access: null,
      today: "2026-11-15",
      probe: async (endpointId: string, params: Record<string, unknown>) => {
        callSeq += 1;
        const callId = `c_${callSeq}`;
        if (endpointId === "scrapecreators.reddit.search.posts") {
          pages.set(callId, tregResult({ success: true, posts, after: null }, 0.00188).data);
          return { ok: true, call_id: callId, costUsd: 0.00188 } as never;
        }
        const u = String((params as TregCallOptions["params"] & Record<string, unknown>).url ?? "");
        const p = Number(/\/p(\d+)\//.exec(u)?.[1] ?? 0);
        pages.set(callId, tregResult(commentsPage(p, 4), 0.0009).data);
        return { ok: true, call_id: callId, costUsd: 0.0009 } as never;
      },
      readPage: async (callId: string) => pages.get(callId) ?? null,
    },
  );
}

describe("DT-20261212 D2: size all children from parent counters", () => {
  it("1. Live case: counters 5, 7, 2 yield per_parent_rows 11, children_cap_per_parent 11, planned_rows 33, note «بحد أقصى ١١»", async () => {
    const res = await runPlan({ mapPosts: MAP_POSTS, childCount: { total: null, per_parent: null, all: true } });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const comments = res.plan.stages.find((s) => s.key === "comments")!;
    expect(comments.per_parent_rows).toBe(11);
    expect(comments.children_cap_per_parent).toBe(11);
    expect(comments.planned_rows).toBe(33);
    expect((res.plan.notes_ar ?? []).some((n) => n.includes("بحد أقصى ١١"))).toBe(true);
  });

  it("2. No counter: dropping comments_count from MAP_POSTS keeps per_parent_rows 500, planned_rows 1500, note «بحد أقصى ٥٠٠»", async () => {
    const res = await runPlan({ mapPosts: MAP_POSTS_NO_COUNTER, withCounters: false, childCount: { total: null, per_parent: null, all: true } });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const comments = res.plan.stages.find((s) => s.key === "comments")!;
    expect(comments.per_parent_rows).toBe(500);
    expect(comments.planned_rows).toBe(1500);
    expect((res.plan.notes_ar ?? []).some((n) => n.includes("بحد أقصى ٥٠٠"))).toBe(true);
  });

  it("3. Customer number wins: per_parent 2 with all:true and counters 5/7/2 keeps per_parent_rows 2 and planned_rows 6", async () => {
    const res = await runPlan({ mapPosts: MAP_POSTS, childCount: { total: null, per_parent: 2, all: true } });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    const comments = res.plan.stages.find((s) => s.key === "comments")!;
    expect(comments.per_parent_rows).toBe(2);
    expect(comments.planned_rows).toBe(6);
  });

  it("4. Unit allChildrenPerParentOf: headroom, floor 10, cap 500, null without counters, and slice to parentRows", () => {
    expect(allChildrenPerParentOf([{ comments_count: 5 }, { comments_count: 7 }, { comments_count: 2 }], 3)).toBe(11);
    expect(allChildrenPerParentOf([{}], 3)).toBeNull();
    expect(allChildrenPerParentOf([{ comments_count: 900 }], 1)).toBe(500);
    expect(allChildrenPerParentOf([{ comments_count: 0 }], 1)).toBe(10);
    expect(allChildrenPerParentOf([{ comments_count: 5 }, { comments_count: 7 }, { comments_count: 2 }, { comments_count: 400 }], 3)).toBe(11);
  });
});
