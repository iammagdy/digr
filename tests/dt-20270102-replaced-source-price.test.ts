/**
 * DT-20270102-replaced-source-price. When the planner's first source has no matching row and the second source takes its
 * place, the stored match evidence (rows judged / rows matching) must be the second source's own. Which calls are sent
 * does not change.
 */
import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { planWithLlm } from "../agent/src/llmPlanner/planner";

const catalog = loadTregCatalog();

/** One page of a fake source: how many rows it holds, how many of them are on the topic, and whether judging it fails. */
type Page = { fit: number; rows?: number; unjudged?: boolean };
type Name = "first" | "second";
type Sources = Partial<Record<Name, Page[]>>;

const pages = (count: number, fit: number): Page[] => Array.from({ length: count }, () => ({ fit }));

/** The wordings the model offers. The first one pages; each other one answers with the source's first page again, in new rows. */
const WORDS = ["مهندس", "مهندس مدني", "مهندس موقع", "مهندس تصميم", "مهندس إنشائي"];
const JOB_SOURCE: Record<Name, { id: string; params: (word: string) => Record<string, unknown> }> = {
  first: { id: "anyapi.linkedin.search.jobs", params: (word) => ({ query: word }) },
  second: { id: "apify.linkedin.search.jobs", params: (word) => ({ jobTitles: [word], maxItems: 50 }) },
};
const COMMENT_SOURCE: Record<Name, Record<string, unknown>> = {
  first: { endpoint_id: "tikhub.youtube.video.comments", params: {}, params_json: "{}", cursor_input: "continuation_token", parent_input: { param: "video_id", from_field: "id" } },
  second: { endpoint_id: "scrapecreators.youtube.video.comments", params: {}, params_json: "{}", cursor_input: null, parent_input: { param: "url", from_field: "link" } },
};

const step = (over: Record<string, unknown>) => ({
  key: "jobs", title_ar: "الوظائف", platform: "linkedin", capability: "linkedin.search.jobs", parent: null, deliver: true,
  count: { total: 50, per_parent: null, all: false }, source: null, topic: "هندسة مدنية", search_terms: WORDS,
  period: null, filters: [], fields: [], widen: [], ...over,
});
const COMMENT_STEPS = [
  step({ key: "videos", title_ar: "الفيديوهات", platform: "youtube", capability: "youtube.search.videos", count: { total: 4, per_parent: null, all: false }, topic: null, search_terms: ["الفلك"] }),
  step({ key: "comments", title_ar: "التعليقات", platform: "youtube", capability: "youtube.video.comments", parent: "videos", count: { total: null, per_parent: 10, all: false }, topic: "شكوى", search_terms: [] }),
];

/** Every row says in its own text whether it is on the topic, and which source and page it came from. */
const rowsOf = (name: Name, page: number, spec: Page, word = 0) =>
  Array.from({ length: spec.rows ?? 10 }, (_, i) => `${i < spec.fit ? "fit" : "off"}-${name}-${page}-${word}-${i}`);
const TOKEN = /(?:fit|off)-(first|second)-(\d+)-\d+-\d+/g;

function fakeModel(sources: Sources, steps: unknown[], optionsFor: (user: string) => unknown[]) {
  return async ({ tool, user }: { tool: { name: string }; user: unknown }) => {
    if (tool.name === "request_plan") return { input: { decision: "plan", understanding_ar: "طلب", steps: JSON.parse(JSON.stringify(steps)) } };
    if (tool.name === "tool_choice") return { input: { unit_noun: "job", places: [], options: optionsFor(String(user)) } };
    if (tool.name === "field_map") return { input: { fields: { id: ["video_id", "id"], title: ["title"], text: ["title"], link: ["url"] }, extra: [] } };
    if (tool.name === "judge_sample") {
      const shown = [...new Set([...String(user).matchAll(TOKEN)].map((m) => m[0]))];
      const [, name, page] = [...(shown[0] ?? "").matchAll(TOKEN)][0] ?? [];
      if (!name || sources[name as Name]?.[Number(page) - 1]?.unjudged) return null;
      return { input: { matching_indices: shown.flatMap((token, i) => (token.startsWith("fit") ? [i] : [])) } };
    }
    return null;
  };
}

/** A keyword search for jobs with the listed sources, in order. `calls` is every request sent, as source:wording:page. */
async function planJobs(sources: Sources, opts: { steps?: unknown[]; total?: number } = {}) {
  const steps = opts.steps ?? [step({ count: { total: opts.total ?? 50, per_parent: null, all: false } })];
  const calls: string[] = [], stored = new Map<string, unknown>();
  const names = Object.keys(sources) as Name[];
  const probe = async (id: string, params: Record<string, unknown>) => {
    const name = names.find((n) => JOB_SOURCE[n].id === id)!;
    const word = WORDS.indexOf(String(params.query ?? (params.jobTitles as string[])[0]));
    const page = Number(params.cursor ?? params.page ?? 1), spec = sources[name]![word === 0 ? page - 1 : 0];
    calls.push(`${name}:${word}:${page}`);
    const call_id = `c${calls.length}`;
    if (!spec) return { ok: false, http_status: 404, rows_in_page: 0, call_id, has_more: false, next_cursor: null, charge_usd: 0 };
    const rows = rowsOf(name, page, spec, word).map((title) => ({ id: title, title, company: "x", url: `https://a.example/${title}`, created_at: "2026-12-30T00:00:00Z" }));
    stored.set(call_id, { jobs: rows });
    const more = word === 0 && page < sources[name]!.length;
    return { ok: true, http_status: 200, rows_in_page: rows.length, call_id, has_more: more, next_cursor: more ? String(page + 1) : null, charge_usd: 0.003 };
  };
  const options = () => names.map((n) => ({ endpoint_id: JOB_SOURCE[n].id, params_json: JSON.stringify(JOB_SOURCE[n].params(WORDS[0]!)), more_params_json: WORDS.slice(1).map((w) => JSON.stringify(JOB_SOURCE[n].params(w))) }));
  const res: any = await planWithLlm(
    { words: ["٥٠ وظيفة مهندس"], request: "", scoutAllowed: true } as any,
    { model: fakeModel(sources, steps, options), catalog, access: null, today: "2027-01-02", probe, readPage: async (id: string) => stored.get(id), log: () => {} } as any,
  );
  return { res, calls: calls.join(" ") };
}

/** Comments of each video: a parent search, then a comments step whose first and second sources each hold one page. */
async function planComments(sources: Sources) {
  const calls: string[] = [];
  const names = Object.keys(sources) as Name[];
  const probe = async (id: string) => {
    const name = names.find((n) => COMMENT_SOURCE[n].endpoint_id === id) ?? "videos";
    calls.push(name);
    return { ok: true, call_id: name, http_status: 200, rows_in_page: name === "videos" ? 4 : 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: name, charge_usd: 0.002 };
  };
  const readPage = async (key: string) => {
    if (key === "videos") return { data: { videos: [1, 2, 3, 4].map((i) => ({ video_id: `v${i}`, title: `video ${i}`, url: `https://youtube.com/watch?v=v${i}` })) } };
    const rows = rowsOf(key as Name, 1, sources[key as Name]![0]!).map((title) => ({ id: title, comment_id: title, title, text: title, content: title, url: `https://youtube.com/c/${title}` }));
    return key === "first" ? { code: 200, data: { comments: rows, continuation_token: null } } : rows;
  };
  const options = (user: string) => (user.includes('"key":"videos"')
    ? [{ endpoint_id: "tikhub.youtube.search.videos", params: { keyword: "الفلك" }, params_json: '{"keyword":"الفلك"}', cursor_input: null, parent_input: null }]
    : names.map((n) => COMMENT_SOURCE[n]));
  const res: any = await planWithLlm(
    { words: ["تعليقات فيديوهات الفلك"], request: "", scoutAllowed: true } as any,
    { model: fakeModel(sources, COMMENT_STEPS, options), catalog, access: null, today: "2027-01-02", probe, readPage, log: () => {} } as any,
  );
  return { res, calls: calls.join(" ") };
}

/** [rows judged, rows matching] as stored for the step the customer is planned or asked about. */
function evidence(res: any, key = "jobs"): [number, number] {
  const stage = res.plan?.stages?.find((s: any) => s.key === key);
  if (stage) return [stage.sample_examined, stage.sample_matching];
  const scouted = res.scoutSnapshot?.find((s: any) => s.stepKey === key);
  return [scouted?.sampleExamined, scouted?.sampleMatching];
}
const offTopicLine = (res: any): boolean => (res.plan?.assumptions_ar ?? []).some((line: string) => line.includes("خارج الموضوع"));

/** Requests both listed sources get when the first one still has pages: the planner reads on in it, then tries its other wordings. */
const ONE_PAGE_EACH = "first:0:1 second:0:1 first:1:1 first:2:1 first:3:1 first:4:1";
const SIX_PAGES_THEN_FOUR = "first:0:1 second:0:1 first:0:2 first:0:3 first:0:4 first:0:5 second:0:2 second:0:3 second:0:4 first:0:6 first:1:1 first:2:1 first:3:1 first:4:1";

describe("a second source that replaces the first brings its own evidence and price", () => {
  it.each([
    ["no match in five pages of the first, all of the second on topic", pages(6, 0), 10, 50, "first:0:1 second:0:1 first:0:2 first:0:3 first:0:4 first:0:5 first:0:6 first:1:1 first:2:1 first:3:1", false],
    ["no match in one page of the first, most of the second on topic", pages(1, 0), 8, 20, "first:0:1 second:0:1 first:1:1 first:2:1", false],
    ["no match in one page of the first, under half of the second on topic", pages(1, 0), 4, 20, "first:0:1 second:0:1 first:1:1 first:2:1", true],
  ])("%s", async (_name, first, fit, total, sent, offTopic) => {
    const both = await planJobs({ first, second: [{ fit }] }, { total });
    const alone = await planJobs({ second: [{ fit }] }, { total });
    expect(both.calls).toBe(sent);
    expect(evidence(both.res)).toEqual([10, fit]);
    expect(both.res.plan?.price).toBeDefined();
    expect(both.res.plan.price).toEqual(alone.res.plan.price);
    expect(offTopicLine(both.res)).toBe(offTopic);
  });

  it("counts every page read from the second source and none of the first's", async () => {
    const second = [{ fit: 4 }, { fit: 5 }, { fit: 6 }, ...pages(3, 5)];
    const both = await planJobs({ first: pages(1, 0), second });
    const alone = await planJobs({ second });
    expect(both.calls).toBe("first:0:1 second:0:1 second:0:2 second:0:3 first:1:1 first:2:1 first:3:1 first:4:1");
    expect(evidence(both.res)).toEqual([30, 15]);
    expect(both.res.plan.price).toEqual(alone.res.plan.price);
  });

  it("counts only the judged page when judging the second source's first page fails", async () => {
    const second = [{ fit: 10, unjudged: true }, { fit: 3, rows: 3 }];
    const both = await planJobs({ first: pages(1, 0), second });
    const alone = await planJobs({ second });
    expect(both.calls).toBe("first:0:1 second:0:1 second:0:2 first:1:1 first:2:1 first:3:1 first:4:1");
    expect(evidence(alone.res)).toEqual([3, 3]);
    expect(evidence(both.res)).toEqual([3, 3]);
  });

  it("gives the card the second source alone gets when only the dropped rows made the matches look scarce", async () => {
    const second = pages(8, 2);
    const both = await planJobs({ first: pages(6, 0), second });
    const alone = await planJobs({ second });
    expect(both.calls).toBe(SIX_PAGES_THEN_FOUR);
    expect(both.res.kind).toBe("plan");
    expect(evidence(both.res)).toEqual([40, 8]);
    expect(both.res.plan.price).toEqual(alone.res.plan.price);
  });

  it("does the same for a step read per parent item", async () => {
    const both = await planComments({ first: [{ fit: 0 }], second: [{ fit: 10 }] });
    const alone = await planComments({ second: [{ fit: 10 }] });
    expect(both.calls).toBe("videos first second");
    expect(evidence(both.res, "comments")).toEqual([10, 10]);
    expect(both.res.plan.price).toEqual(alone.res.plan.price);
  });
});

describe("where nothing is replaced, or the second source has no judged row of its own, nothing changes", () => {
  it("keeps the counts as they were when judging the second source fails on every page", async () => {
    const both = await planJobs({ first: pages(1, 0), second: [{ fit: 10, unjudged: true }] });
    expect(both.calls).toBe("first:0:1 second:0:1");
    expect(both.res.kind).toBe("question");
    expect(evidence(both.res)).toEqual([10, 0]);
  });

  it("still serves the other part of a two-part request when judging the second source fails", async () => {
    const steps = [step({}), step({ key: "other", title_ar: "وظائف أخرى", topic: null })];
    const both = await planJobs({ first: pages(1, 0), second: [{ fit: 10, unjudged: true }] }, { steps });
    expect(both.calls).toBe("first:0:1 second:0:1 first:0:1 first:1:1 first:2:1 first:3:1 first:4:1");
    expect(both.res.kind).toBe("plan");
    expect(both.res.plan.stages.map((s: any) => s.key)).toEqual(["other"]);
  });

  it("asks the same question when the second source matches nothing either", async () => {
    const both = await planJobs({ first: pages(1, 0), second: [{ fit: 0 }] });
    expect(both.calls).toBe("first:0:1 second:0:1");
    expect(both.res.kind).toBe("question");
    expect(both.res.question_ar).toContain("٢٠ وظيفة"); // the question still counts everything that was read
    expect(evidence(both.res)).toEqual([10, 0]);
  });

  it("still asks when the second source's own matches are scarce", async () => {
    const both = await planJobs({ first: pages(6, 0), second: [{ fit: 2 }, ...pages(7, 0)] });
    expect(both.calls).toBe(SIX_PAGES_THEN_FOUR);
    expect(both.res.kind).toBe("question");
    expect(evidence(both.res)).toEqual([40, 2]);
  });

  it("keeps both sources' counts when the first source matched some rows", async () => {
    const both = await planJobs({ first: [{ fit: 4 }], second: [{ fit: 10 }] });
    expect(both.calls).toBe(ONE_PAGE_EACH);
    expect(evidence(both.res)).toEqual([20, 14]);
  });

  it("keeps both comment sources' counts when the first matched some rows", async () => {
    const both = await planComments({ first: [{ fit: 4 }], second: [{ fit: 10 }] });
    expect(both.calls).toBe("videos first second");
    expect(evidence(both.res, "comments")).toEqual([20, 14]);
  });
});
