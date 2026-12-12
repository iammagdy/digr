import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { askedNotCarried, droppedStepsOf, STEP_UNREAD_REASON_AR, stepConditionsOf } from "../agent/src/llmPlanner/cardHonesty";
import { assemblePlan, bindLookups, planWithLlm } from "../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { customerPlanView, unservedStepLineAr } from "../src/lib/agentMission/plan";
import { sealCardParity } from "../src/lib/agentMission/cardParity";

// DT-20261209-card-honesty: (a) a delivered step that bindLookups leaves out is told on the card; (b) the «source does not filter by …» note names only the conditions the step carries.
const planner = readFileSync(resolve(__dirname, "../agent/src/llmPlanner/planner.ts"), "utf8");
const baseStep = (over: Record<string, unknown>) => ({ platform: "youtube", capability: "youtube.video", parent: null, deliver: true, source: null, topic: null, search_terms: [], period: null, count: { total: 10, per_parent: null, all: false }, ...over });
const built = (step: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  step,
  option: { endpoint: { id: "x.search", platform: "youtube", cost: { usd: 0.01 }, capability: step.capability }, params: { q: "a" }, cursor: null, parent: null, more: [], notCarried: [] },
  mapCode: "return []", columns: [{ key: "url", title_ar: "الرابط" }], carryKeys: [], sampleRows: [{ url: "https://a.example/1" }], rowsPerPage: 10, callIds: ["c1"], hasMore: false, ...over,
});
const lookupParent = (rows: Array<Record<string, unknown>>) => built(baseStep({ key: "vids", title_ar: "الفيديو", count: { total: 1, per_parent: null, all: false }, deliver: false }), { lookup: true as const, sampleRows: rows });
const childOf = (parentOption: { param: string; from: string } | null = { param: "video_id", from: "id" }) => built(
  baseStep({ key: "cmts", title_ar: "التعليقات", capability: "youtube.video.comments", parent: "vids" }),
  { option: { endpoint: { id: "tikhub.youtube.video.comments", platform: "youtube", cost: { usd: 0.01 }, capability: "youtube.video.comments" }, params: {}, cursor: "continuation_token", parent: parentOption, more: [], notCarried: [] }, sampleRows: [] },
);
const root = () => built(baseStep({ key: "other", title_ar: "التغريدات", capability: "x.search.posts", platform: "x", topic: "قهوة" }));
const u = (steps: Array<Record<string, unknown>>) => ({ understanding_ar: "فهم", assumptions_ar: [], steps }) as never;

describe("(a) a delivered step that bindLookups leaves out is told, once, with the card's own line", () => {
  // the lookup's row has no `id`: the child cannot be bound to the found thing, and its tool pages by a cursor of its own: bindLookups leaves it out
  const original = [lookupParent([{ link: "https://a.example/v" }]), childOf(), root()];
  const bound = bindLookups(original as never);
  it("the silent drop on main: the child is no stage and nothing tells it (the pre-fix state)", () => {
    expect(bound.map((b) => b.step.key)).toEqual(["other"]);
  });
  it("MUST-PASS (a): droppedStepsOf names exactly that step with the planner's own «could not read the step before it» words; the lookup that is folded on purpose is not named", () => {
    expect(droppedStepsOf(original as never, bound, [])).toEqual([{ key: "cmts", what_ar: "التعليقات", reason_ar: STEP_UNREAD_REASON_AR }]);
    expect(STEP_UNREAD_REASON_AR).toBe("لم نتمكن من قراءة الخطوة التي تسبقها، فلن تُضاف هذه الخطوة ولن تُحسب في السعر.");
  });
  it("MUST-PASS (a): on the assembled plan it is ONE «not added» line on the card, no stage and no price moves, and the card-parity seal accepts it", () => {
    const steps = [baseStep({ key: "vids", title_ar: "الفيديو", deliver: false }), baseStep({ key: "cmts", title_ar: "التعليقات", capability: "youtube.video.comments", parent: "vids" }), (root().step)];
    const plain = assemblePlan(u(steps), bound as never, []);
    const told = assemblePlan(u(steps), bound as never, droppedStepsOf(original as never, bound, []));
    expect(told.unserved_steps).toEqual([{ key: "cmts", what_ar: "التعليقات", reason_ar: STEP_UNREAD_REASON_AR }]);
    expect(plain.unserved_steps).toBeUndefined();
    expect(told.stages).toEqual(plain.stages);
    expect(told.price).toEqual(plain.price);
    const view = customerPlanView(told);
    expect(view.unserved_ar).toEqual([unservedStepLineAr(told.unserved_steps![0])]);
    expect(sealCardParity(told).issues.filter((i) => i.startsWith("missing_"))).toEqual([]);
  });
  it("COUNTER (nothing missing → identical): a child that binds is a stage and nothing is told", () => {
    const ok = [lookupParent([{ id: "vid_1" }]), childOf(), root()];
    const okBound = bindLookups(ok as never);
    expect(okBound.map((b) => b.step.key)).toEqual(["cmts", "other"]);
    expect(droppedStepsOf(ok as never, okBound, [])).toEqual([]);
    expect(droppedStepsOf([root()] as never, [root()] as never, [])).toEqual([]);
  });
  it("COUNTER: a step that already has an unserved entry is not told twice; a step that delivers nothing (a helper) is not told", () => {
    expect(droppedStepsOf(original as never, bound, [{ key: "cmts" }])).toEqual([]);
    const helper = built(baseStep({ key: "cmts", title_ar: "التعليقات", capability: "youtube.video.comments", parent: "vids", deliver: false }), { option: childOf().option, sampleRows: [] });
    expect(droppedStepsOf([lookupParent([{ link: "x" }]), helper] as never, [], [])).toEqual([]);
  });
  it("a lookup is folded on purpose and is never told, even if it were marked as delivering", () => {
    const lk = built(baseStep({ key: "vids", title_ar: "الفيديو", deliver: true }), { lookup: true as const });
    expect(droppedStepsOf([lk] as never, [], [])).toEqual([]);
  });
  it("source pins: the planner uses the one constant for its own reason and tells the dropped steps next to the unserved ones (the price path is not edited)", () => {
    expect(planner).toContain("reason_ar: STEP_UNREAD_REASON_AR }); continue; }");
    expect(planner).toContain("const disclosed = [...unserved, ...unavailableDisclosure(u, said)];");
    expect(planner).toContain("disclosed.push(...droppedStepsOf(original, bound, unserved));");
    expect(planner).toContain("const listed = unserved.length === 0 ? listedQuoteOf(original, deps.pricingSettings) : undefined;");
  });
});

describe("(b) the gap note names only the conditions the step carries", () => {
  const withNotCarried = (step: Record<string, unknown>, notCarried: string[]) => assemblePlan(u([step]), [built(step, { option: { ...built(step).option, notCarried } })] as never, []);
  const gapNote = (plan: { notes_ar?: string[] }) => (plan.notes_ar ?? []).find((n) => n.includes("المصدر لا يتيح التصفية حسب"));
  it("the conditions of a step are read from its structure (closed list, no word)", () => {
    expect([...stepConditionsOf({ source: null, topic: "قهوة", period: null, language: null, country: null })]).toEqual(["topic"]);
    expect([...stepConditionsOf({ source: { kind: "account", value: "@a" }, topic: "ب", period: { from: "2026-12-01", to: "2026-12-07" }, language: "ar", country: "مصر", order: "newest" })].sort()).toEqual(["country", "language", "order", "period", "source", "topic"]);
    expect([...stepConditionsOf({ source: { kind: "account", value: "  " }, topic: " ", period: null, language: null, country: "", order: null })]).toEqual([]);
  });
  it("MUST-PASS (b): the model said language and country are not carried, the step asked for neither → no note; for a topic + period step only «الفترة» is named", () => {
    const step = baseStep({ key: "p", title_ar: "التغريدات", capability: "x.search.posts", platform: "x", topic: "قهوة" });
    expect(gapNote(withNotCarried(step, ["language", "country"]))).toBeUndefined();
    const stepP = { ...step, period: { from: "2026-12-01", to: "2026-12-07" } };
    expect(gapNote(withNotCarried(stepP, ["language", "country", "period"]))).toContain("حسب الفترة،");
    expect(gapNote(withNotCarried(stepP, ["language", "country", "period"]))).not.toMatch(/اللغة|الدولة/);
  });
  it("COUNTER: an asked condition is still listed, in the model's order, with the same words as before", () => {
    const step = baseStep({ key: "p", title_ar: "التغريدات", capability: "x.search.posts", platform: "x", topic: "قهوة", language: "ar", country: "مصر" });
    expect(gapNote(withNotCarried(step, ["language", "country"]))).toBe("تغريدات: المصدر لا يتيح التصفية حسب اللغة ولا الدولة، فقد تصلك نتائج من خارجها. لو ده مهم لك، اضغط «عدّل الطلب».");
    expect(askedNotCarried(["country", "language", "period"], step)).toEqual(["country", "language"]);
  });
  it("COUNTER (no gap → identical): nothing not carried → the plan is exactly what it was", () => {
    const step = baseStep({ key: "p", title_ar: "التغريدات", capability: "x.search.posts", platform: "x", topic: "قهوة" });
    expect(gapNote(withNotCarried(step, []))).toBeUndefined();
    expect(JSON.stringify(withNotCarried(step, []))).toBe(JSON.stringify(withNotCarried(step, ["language", "country"])));
  });
  it("source pin: only the card note is filtered; the other readers of `notCarried` (the funded-route fit, the scout snapshot) are not edited", () => {
    expect(planner).toContain("const askedGap = askedNotCarried(b.option.notCarried, s);");
    expect(planner).toContain("if (selected.notCarried.length || step.count.all) return misfit();");
    expect(planner).toContain("notCarried: [...snap.notCarried],");
  });
});

describe("(a) through planWithLlm: the existing telling is kept and not doubled; a child that binds is unchanged", () => {
  const catalog = loadTregCatalog();
  const request = "هات فيديوهات وتعليقاتها";
  const step = (over: Record<string, unknown>) => ({ platform: "youtube", capability: "youtube.search.videos", parent: null, deliver: true, count: { total: 4, per_parent: null, all: false }, source: null, topic: "الفلك", search_terms: ["الفلك"], period: null, ...over });
  const run = async (lookupMapsId: boolean) => planWithLlm({ words: ["الفلك"], request }, {
    catalog, access: null, today: "2026-12-09",
    model: async ({ tool, user }: any) => {
      if (tool.name === "request_plan") return { input: { decision: "plan", understanding_ar: request, steps: [
        step({ key: "lk", title_ar: "الفيديوهات", deliver: false, count: { total: 1, per_parent: null, all: false } }),
        step({ key: "cm", title_ar: "التعليقات", capability: "youtube.video.comments", parent: "lk", topic: null, search_terms: [], count: { total: 8, per_parent: null, all: false } }),
        step({ key: "sh", title_ar: "المقاطع", count: { total: 3, per_parent: null, all: false } }),
      ] }, costUsd: 0 };
      if (tool.name === "tool_choice") {
        if (user.includes('"key":"cm"')) return { input: { options: [{ endpoint_id: "tikhub.youtube.video.comments", params: {}, cursor_input: "continuation_token", parent_input: { param: "video_id", from_field: lookupMapsId ? "id" : "channel_id" } }] }, costUsd: 0 };
        return { input: { options: [{ endpoint_id: "tikhub.youtube.search.videos", params: { keyword: "الفلك" }, cursor_input: null, parent_input: null }] }, costUsd: 0 };
      }
      if (tool.name === "field_map") {
        const lookup = user.includes('"key":"lk"');
        return { input: { fields: { id: ["video_id"], text: ["title"], link: ["url"] }, extra: [] }, costUsd: 0 };
      }
      if (tool.name === "pick_item") return { input: { index: 0 }, costUsd: 0 };
      return { input: {}, costUsd: 0 };
    },
    probe: async (id) => id === "tikhub.youtube.video.comments"
      ? { ok: true, call_id: "c_c", http_status: 200, rows_in_page: 8, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "c_c" }
      : { ok: true, call_id: "c_v", http_status: 200, rows_in_page: 4, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "c_v" },
    readPage: async (callId) => callId === "c_c"
      ? { code: 200, data: { comments: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `c${n}`, text: `تعليق ${n}`, url: `u${n}` })), continuation_token: null } }
      : { data: { videos: [1, 2, 3, 4].map((n) => ({ video_id: `v${n}`, title: `فيديو ${n}`, url: `https://youtube.com/watch?v=v${n}` })) } },
  });
  it("COUNTER (told once): a child the planner itself could not read is on the card ONCE, with the planner's own reason (the new telling never doubles it)", async () => {
    const res = await run(false);
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    expect(res.plan.stages.map((s) => s.key)).toEqual(["sh"]);
    expect(res.plan.unserved_steps).toHaveLength(1);
    expect(res.plan.unserved_steps![0]).toMatchObject({ key: "cm", what_ar: "التعليقات" });
    expect(customerPlanView(res.plan).unserved_ar).toHaveLength(1);
  });
  it("COUNTER (nothing missing → no line): the found video gives the value the comments tool reads → the comments step is a stage and nothing is told", async () => {
    const res = await run(true);
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    expect(res.plan.stages.map((s) => s.key)).toContain("cm");
    expect(res.plan.unserved_steps).toBeUndefined();
  });
});
