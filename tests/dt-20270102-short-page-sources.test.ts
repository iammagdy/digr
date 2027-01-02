// DT-20270102-short-page-sources: a tool asked for more rows than it gives on a page is not finished after page 1.
// Fake model and fake provider only: the catalog is real, every answer is built here.
import { describe, expect, it, vi } from "vitest";
import { filterVerdict } from "../src/lib/agentMission/filters";
import { COPY } from "../src/lib/agentMission/gapLines";
import { loadTregCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { pagingAdvanceKey } from "../src/lib/treg/pagingRole";
import { countedPage } from "../agent/src/llmPlanner/countedPage";
import { planWithLlm, scoutYield } from "../agent/src/llmPlanner/planner";
import { acceptOf } from "../agent/src/llmPlanner/run";

vi.stubGlobal("fetch", () => { throw new Error("network"); });
const catalog = loadTregCatalog();
const ep = (id: string): CatalogEndpoint => catalog.byId.get(id)!;
const NEWS = "serper.google.serp.news";
const SAYS_THAT_IS_ALL = "لا يعرض المصدر أكثر من ذلك";
const NOTE_THAT_IS_ALL = "المصدر لا يعرض أكثر من ذلك";
const READ_IN_PART = "قرأنا جزءًا من المصدر فقط";

type Rows = (query: string, page: number) => string[];
/** Ten rows a page, whatever was asked, for `pages` pages. */
const tenFor = (pages: number): Rows => (q, p) => (p > pages ? [] : Array.from({ length: 10 }, (_, i) => `${q}@p${p}#${i}`));

type Ask = {
  count: number; rows: Rows; wordings?: number; matching?: (title: string) => boolean; scout?: boolean; tools?: typeof catalog;
  steps?: number; step?: Record<string, unknown>; toolId?: string; says?: string; date?: (page: number) => string | undefined;
  probeTimeoutMs?: number; slowPage2Ms?: number; accept?: (u: any) => boolean;
  stepAt?: (index: number, baseStep: Record<string, unknown>) => Record<string, unknown>;
  toolAt?: (index: number, defaultId: string) => string;
  /** An answer in place of the page: the gateway refusing or the provider failing. */
  refuse?: (params: any, sampled: number) => Record<string, unknown> | null;
};
async function ask(o: Ask) {
  const n = o.wordings ?? 1;
  // each step has its own search words, so the steps do not share rows
  const steps = Array.from({ length: o.steps ?? 1 }, (_, s) => {
    const baseStep = { key: s === 0 ? "news" : `news${s}`, platform: "google", capability: "google.serp.news", topic: `ذكاء اصطناعي${s ? ` ${s}` : ""}`, source: null, count: { total: o.count, per_parent: null, all: false }, parent: null, deliver: true, title_ar: `أخبار${s ? ` ${s}` : ""}`, search_terms: Array.from({ length: n }, (_, i) => `w${s * n + i}`), period: null, ...o.step };
    return o.stepAt ? o.stepAt(s, baseStep) : baseStep;
  });
  const sent: string[] = [];
  let sampled = 0;
  let refused = 0;
  let chosen = 0;
  const pages = new Map<string, unknown>();
  const probe = vi.fn(async (id: string, p: any) => {
    sent.push(`${p.q ?? "w0"}:${p.page ?? 1}`);
    if (o.slowPage2Ms && p.page === 2) await new Promise((r) => setTimeout(r, o.slowPage2Ms));
    const other = o.refuse?.(p, sampled);
    if (other) { refused += 1; return other; }
    const titles = o.rows(p.q ?? "w0", p.page ?? 1);
    if (titles.length > 0) sampled += 1;
    const call_id = `c${sent.length}`;
    const d = o.date?.(p.page ?? 1);
    const listKey = id.includes("images") ? "images" : "news";
    pages.set(call_id, { [listKey]: titles.map((t) => ({ title: t, link: `https://a.example/${encodeURIComponent(t)}`, snippet: t, source: "x", ...(d ? { published_at: d } : {}) })) });
    return { ok: true, http_status: 200, rows_in_page: titles.length, call_id, has_more: null, next_cursor: null, charge_usd: 0.001 };
  });
  const model = vi.fn(async ({ tool, user }: any) => {
    if (tool.name === "request_plan") return { input: { decision: "plan", understanding_ar: "أخبار", steps } };
    if (tool.name === "tool_choice") {
      const idx = Math.min(chosen++, steps.length - 1);
      const words = steps[idx].search_terms as string[];
      const params = o.toolId ? [{ profile: "someone" }] : words.map((q) => ({ q, num: 100 }));
      const endpointId = o.toolAt ? o.toolAt(idx, o.toolId ?? NEWS) : (o.toolId ?? NEWS);
      return { input: { options: [{ endpoint_id: endpointId, params_json: JSON.stringify(params[0]), more_params_json: params.slice(1).map((x) => JSON.stringify(x)) }] } };
    }
    if (o.says && String(tool.description).startsWith("What the real search found")) return { input: { message_ar: o.says, options: [] } };
    if (tool.name === "field_map") return { input: { fields: { id: ["link"], title: ["title"], link: ["link"], ...(o.date ? { posted_at: ["published_at"] } : {}) }, extra: [] } };
    if (tool.name === "judge_sample") {
      const titles = [...new Set([...String(user).matchAll(/w\d+@p\d+#\d+/g)].map((m) => m[0]))].slice(0, 20);
      return { input: { matching_indices: titles.flatMap((t, i) => ((o.matching ?? (() => true))(t) ? [i] : [])) } };
    }
    return null;
  });
  const res: any = await planWithLlm({ words: ["أخبار الذكاء الاصطناعي"], request: "", scoutAllowed: o.scout ?? true }, { model, catalog: o.tools ?? catalog, access: null, today: "2027-01-02", ...(o.accept ? { accept: o.accept } : {}), ...(o.probeTimeoutMs !== undefined ? { probeTimeoutMs: o.probeTimeoutMs } : {}), log: () => undefined, probe, readPage: async (id: string) => pages.get(id) } as any);
  const text = JSON.stringify([res.plan?.notes_ar ?? null, res.question_ar ?? null]);
  return { res, sent, refused, text, planned: res.plan?.stages[0]?.planned_rows as number | undefined, price: res.plan?.price };
}

describe("a tool that gives fewer rows a page than it was asked for", () => {
  it("is read past page 1 and the card keeps the asked count", async () => {
    const r = await ask({ count: 50, wordings: 5, rows: tenFor(10), matching: (t) => /#[012]$/.test(t) });
    expect(r.sent).toContain("w0:2");
    expect(r.res.kind).toBe("plan");
    expect(r.planned).toBe(50);
    expect(r.text).not.toContain(SAYS_THAT_IS_ALL);
    expect(r.text).not.toContain(NOTE_THAT_IS_ALL);
  });

  it.each([
    { source: "is finished on page 1", rows: tenFor(1) },
    { source: "repeats page 1 for every page number", rows: ((q: string) => tenFor(1)(q, 1)) as Rows },
  ])("costs one extra call and stops when the source $source", async ({ rows }) => {
    const r = await ask({ count: 50, rows });
    expect(r.sent).toEqual(["w0:1", "w0:2"]);
    expect(r.res.kind).toBe("question");
    expect(r.text).toContain(SAYS_THAT_IS_ALL);
  });

  it("reads nothing more once the asked count is reached", async () => {
    const r = await ask({ count: 10, rows: tenFor(10) });
    expect(r.sent).toEqual(["w0:1"]);
  });

  it("is not called finished while another wording still has a further page", async () => {
    const r = await ask({ count: 100, wordings: 5, rows: (q, p) => (q === "w0" ? tenFor(1)(q, p) : tenFor(10)(q, p)) });
    expect(r.sent).toContain("w1:2");
    expect(r.res.kind).toBe("plan");
    expect(r.planned).toBe(100);
  });

  it("keeps the card note that the source shows no more only when the next page gave nothing", async () => {
    const open = await ask({ count: 50, rows: tenFor(10), scout: false });
    const finished = await ask({ count: 50, rows: tenFor(1), scout: false });
    expect(open.text).not.toContain(NOTE_THAT_IS_ALL);
    expect(finished.text).toContain(NOTE_THAT_IS_ALL);
    // same asked count and same first page: the further page changes no price
    expect({ unit: open.price.unitPricePoints, reserve: open.price.reservePoints }).toEqual({ unit: finished.price.unitPricePoints, reserve: finished.price.reservePoints });
  });
});

describe("a source whose next page costs more than its rows can pay", () => {
  const dear = (): typeof catalog => {
    const tool: CatalogEndpoint = { ...ep(NEWS), cost: { ...ep(NEWS).cost!, usd: 0.05 } };
    return { ...catalog, endpoints: catalog.endpoints.map((e) => (e.id === NEWS ? tool : e)), byId: new Map(catalog.byId).set(NEWS, tool) };
  };
  it.each([
    { asked: 50, says: "says before approval that only part was read", lines: 1 },
    { asked: 10, says: "says nothing when the rows seen cover the count", lines: 0 },
  ])("asks no further page and $says", async ({ asked, lines }) => {
    const r = await ask({ count: asked, rows: tenFor(10), tools: dear() });
    expect(r.sent).toEqual(["w0:1"]);
    expect(r.planned).toBe(asked);
    expect(r.text.split(READ_IN_PART)).toHaveLength(lines + 1);
    expect(r.text).not.toContain(NOTE_THAT_IS_ALL);
  });
});

describe("the next page the planner counts", () => {
  const ten = { rows_in_page: 10, has_more: null, next_cursor: null };
  const of = (id: string, result: Record<string, unknown> = {}) => countedPage(ep(id), pagingAdvanceKey(ep(id)), {}, { ...ten, ...result } as never, catalog);
  it.each([
    { when: "a page-numbered tool gave rows", id: NEWS, result: {}, next: "2", unread: false },
    { when: "the answer names its own cursor", id: NEWS, result: { next_cursor: "abc" }, next: null, unread: false },
    { when: "the answer says there is no more", id: NEWS, result: { has_more: false }, next: null, unread: false },
    { when: "the page was empty", id: NEWS, result: { rows_in_page: 0 }, next: null, unread: false },
    { when: "the tool takes no position", id: "crawl4ai.google.serp.news", result: {}, next: null, unread: false },
    { when: "the tool pages by a token it did not send", id: "serper.google.serp.reviews", result: {}, next: null, unread: false },
    { when: "one more call costs more than its rows can pay", id: "contactout.people.decision-makers.reveal", result: {}, next: null, unread: true },
  ])("$when", ({ id, result, next, unread }) => {
    expect(of(id, result)).toEqual({ next, unread });
  });
});

const times = (text: string, part: string) => text.split(part).length - 1;
/** `size` rows a page, whatever was asked, for `pages` pages. */
const pagesOf = (size: number, pages: number): Rows => (q, p) => (p > pages ? [] : Array.from({ length: size }, (_, i) => `${q}@p${p}#${i}`));
const TIMELINE = { toolId: "harvestapi.linkedin.user.posts", step: { platform: "linkedin", capability: "linkedin.user.posts", source: { kind: "account", value: "someone" } } };
const withPrice = (id: string, usd: number): typeof catalog => {
  const tool: CatalogEndpoint = { ...ep(id), cost: { ...ep(id).cost!, usd } };
  return { ...catalog, endpoints: catalog.endpoints.map((e) => (e.id === id ? tool : e)), byId: new Map(catalog.byId).set(id, tool) };
};

describe("DT-20270102 Gate 1: pages left open are never \"this is all\" and never a silent promise", () => {
  const OPEN = "وقرأنا جزءًا من المصدر فقط";
  const ONE = (t: string) => t === "w0@p1#0";
  it.each([
    { by: "the sentence of the code", says: undefined },
    { by: "a model that writes its own \"no more\" sentence", says: `وجدنا القليل، و${SAYS_THAT_IS_ALL}.` },
  ])("the low-match question says only part was read, with $by", async ({ says }) => {
    const open = await ask({ count: 50, rows: pagesOf(20, 10), matching: ONE, says });
    expect(open.res.kind).toBe("question");
    expect(open.text).toContain(OPEN);
    expect(open.text).not.toContain(SAYS_THAT_IS_ALL);
    const ended = await ask({ count: 50, rows: pagesOf(20, 1), matching: ONE, says });
    expect(ended.text).toContain(SAYS_THAT_IS_ALL);
    expect(ended.text).not.toContain(OPEN);
  });

  it("an account timeline too dear to read on is not called finished", async () => {
    const r = await ask({ count: 50, rows: pagesOf(10, 10), ...TIMELINE, tools: withPrice(TIMELINE.toolId, 0.05) });
    expect(r.sent).toEqual(["w0:1"]);
    expect(r.res.kind).toBe("plan");
    expect(r.planned).toBe(50);
    expect(times(r.text, READ_IN_PART)).toBe(1);
  });

  it.each([
    { page: "was refused", answer: { ok: false, reason: "repeat_sample" } },
    { page: "failed", answer: { ok: false, http_status: 400 } },
  ])("the card says only part was read when page 2 $page", async ({ answer }) => {
    const r = await ask({ count: 100, rows: pagesOf(10, 10), refuse: (p) => (p.page === 2 ? answer : null) });
    expect(r.res.kind).toBe("plan");
    expect(r.planned).toBe(100);
    expect(times(r.text, READ_IN_PART)).toBe(1);
  });

  it("a step with no topic says it when page 2 was never asked, and says nothing once the rows seen cover the count", async () => {
    const few = await ask({ count: 50, rows: pagesOf(15, 10), step: { topic: null } });
    expect(few.sent).toEqual(["w0:1"]);
    expect(times(few.text, READ_IN_PART)).toBe(1);
    const enough = await ask({ count: 50, rows: pagesOf(50, 10), step: { topic: null } });
    expect(enough.planned).toBe(50);
    expect(times(enough.text, READ_IN_PART)).toBe(0);
  });

  it("an account timeline stopped at its 4 calls says it, and says nothing once the count is reached", async () => {
    const few = await ask({ count: 50, rows: pagesOf(10, 10), ...TIMELINE, matching: (t) => t.endsWith("#0") });
    expect(few.sent).toEqual(["w0:1", "w0:2", "w0:3", "w0:4"]);
    expect(few.res.kind).toBe("plan");
    expect(times(few.text, READ_IN_PART)).toBe(1);
    const enough = await ask({ count: 50, rows: pagesOf(20, 10), ...TIMELINE });
    expect(enough.planned).toBe(50);
    expect(times(enough.text, READ_IN_PART)).toBe(0);
  });

  it.each([3, 4])("%i steps on one tool: every step is planned and no call is refused", async (steps) => {
    const r = await ask({ count: 50, wordings: 3, steps, rows: pagesOf(20, 10), matching: (t) => t.includes("@p1#"), refuse: (_p, sampled) => (sampled >= 12 ? { ok: false, reason: "repeat_sample" } : null) });
    expect(r.res.kind).toBe("plan");
    expect(r.res.plan.stages).toHaveLength(steps);
    expect(r.refused).toBe(0);
  });
});

describe("DT-20270102 Point 5 edge case 1: period promise follows the on-topic page that replaced an off-topic sample", () => {
  const PERIOD = { from: "2026-12-01", to: "2027-01-01" };
  const NOW_MS = Date.parse("2027-01-02T21:59:59.000Z");

  it("drops the period filter and emits GAP_NONE_DATE when page 1 was dated off-topic and page 2 is on-topic with no readable date", async () => {
    const r = await ask({
      count: 10,
      rows: tenFor(5),
      step: { period: PERIOD },
      matching: (t) => t.includes("@p2#"),
      date: (page) => (page === 1 ? "2026-12-15T10:00:00Z" : "غير معروف"),
    });
    expect(r.sent).toEqual(["w0:1", "w0:2"]);
    expect(r.res.kind).toBe("plan");
    const stage = r.res.plan.stages[0];
    expect(r.res.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
    expect((stage.filters ?? []).some((f: { kind: string }) => f.kind === "period")).toBe(false);
    expect(stage.sample_rows.length).toBeGreaterThan(0);
    expect(filterVerdict(stage.filters, { id: "https://a.example/w0%40p2%230", title: "w0@p2#0", link: "https://a.example/w0%40p2%230" }, { textKey: "title", now: NOW_MS, cairoDays: true })).toBeNull();
  });

  it("keeps the period filter when page 2 on-topic rows have readable dates", async () => {
    const r = await ask({
      count: 10,
      rows: tenFor(5),
      step: { period: PERIOD },
      matching: (t) => t.includes("@p2#"),
      date: (page) => (page === 1 ? "2026-12-15T10:00:00Z" : "2026-12-20T10:00:00Z"),
    });
    expect(r.sent).toEqual(["w0:1", "w0:2"]);
    expect(r.res.kind).toBe("plan");
    const stage = r.res.plan.stages[0];
    expect(r.res.plan.notes_ar).not.toContain(COPY.GAP_NONE_DATE);
    expect((stage.filters ?? []).some((f: { kind: string }) => f.kind === "period")).toBe(true);
  });
});

describe("DT-20270102 PR 1001 fix: per-endpoint laterSteps, failed counted-page stop, and scoutYield timeout", () => {
  const IMAGES = "serper.google.serp.images";
  const accept = acceptOf(catalog, null);

  it.each([
    { id: "F1", steps: 4, wordings: 3, count: 30 },
    { id: "F2", steps: 5, wordings: 2, count: 20 },
  ])("$id: $steps cross-platform image steps ($wordings wordings, $count asked) share one image tool without refusals or unserved steps", async ({ steps, wordings, count }) => {
    const r = await ask({
      count,
      steps,
      wordings,
      rows: tenFor(12),
      matching: (t) => t.includes("@p1#"),
      accept,
      stepAt: (i, st) => ({
        ...st,
        platform: i === 0 ? "google" : "bing",
        capability: i === 0 ? "google.serp.images" : "bing.serp.images",
        title_ar: `صور${i ? ` ${i}` : ""}`,
      }),
      toolAt: () => IMAGES,
      refuse: (_p, sampled) => (sampled >= 12 ? { ok: false, refused: "repeat_sample" } : null),
    });
    expect(r.res.kind).toBe("plan");
    expect(r.res.plan.stages).toHaveLength(steps);
    expect(r.res.plan.unserved_steps ?? []).toHaveLength(0);
    expect(r.refused).toBe(0);
  });

  it("F3: page 2 answers 400 -> page 2 is asked once, card says only part was read once, plan keeps asked count", async () => {
    const r = await ask({
      count: 100,
      rows: tenFor(2),
      refuse: (p) => (p.page === 2 ? { ok: false, http_status: 400 } : null),
    });
    expect(r.sent).toEqual(["w0:1", "w0:2"]);
    expect(r.res.kind).toBe("plan");
    expect(r.planned).toBe(100);
    expect(times(r.text, READ_IN_PART)).toBe(1);
  });

  it("F4: page 2 slower than probeTimeoutMs (20 ms vs 180 ms) -> calls are exactly w0:1, w0:2", async () => {
    const r = await ask({
      count: 100,
      rows: tenFor(2),
      probeTimeoutMs: 20,
      slowPage2Ms: 180,
    });
    expect(r.sent).toEqual(["w0:1", "w0:2"]);
    expect(r.res.kind).toBe("plan");
    expect(r.planned).toBe(100);
    expect(times(r.text, READ_IN_PART)).toBe(1);
  });

  it("F6: scoutYield called directly on a counted page that hangs respects probeTimeoutMs (20 ms)", async () => {
    vi.useFakeTimers();
    try {
      let returned = false;
      let called = 0;
      const endpoint = ep(NEWS);
      const outcome = scoutYield(
        {
          option: { endpoint, params: { q: "abc" }, cursor: "page", more: [], parent: null, notCarried: [] },
          mapCode: "return [];",
          firstRows: [{ id: "1" }],
          hasMore: true,
          nextCursor: "2",
          counted: true,
          requested: 100,
        },
        {
          catalog,
          probeTimeoutMs: 20,
          probe: async () => {
            called += 1;
            await new Promise((r) => setTimeout(r, 180));
            return { ok: false, http_status: 400 } as never;
          },
          readPage: async () => null,
        } as never,
      ).then((res) => {
        returned = true;
        return res;
      });

      await vi.advanceTimersByTimeAsync(25);
      const metTimeout = returned;
      await vi.advanceTimersByTimeAsync(180);
      const out = await outcome;
      expect([metTimeout, called, out.exhausted]).toEqual([true, 1, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Stays: later steps on tools this step does not use do not stop its counted pages (w0:2 is still asked)", async () => {
    const r = await ask({
      count: 30,
      steps: 4,
      wordings: 1,
      rows: tenFor(12),
      matching: (t) => t.includes("@p1#"),
      accept,
      stepAt: (i, st) => ({
        ...st,
        platform: i === 0 ? "bing" : "google",
        capability: i === 0 ? "bing.serp.images" : "google.serp.news",
      }),
      toolAt: (i) => (i === 0 ? IMAGES : NEWS),
    });
    expect(r.sent).toContain("w0:2");
    expect(r.res.kind).toBe("plan");
    expect(r.res.plan.stages).toHaveLength(4);
  });
});
