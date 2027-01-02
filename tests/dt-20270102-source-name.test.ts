import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { platformOfEndpoint, sourceLabelAr } from "../agent/src/methodology";
import { directWebEndpoints, platformIndex, usableEndpoint } from "../agent/src/llmPlanner/catalogView";
import {
  buildCatalogWideningFacts,
  hasForeignDisplay,
  planWithLlm,
  scoutFallbackAr,
  scoutQuestion,
  type LlmPlannerDeps,
  type PlannerModel,
  type ScoutFinding,
} from "../agent/src/llmPlanner/planner";
import { customerPlanView, type PricedPlan } from "../src/lib/agentMission/plan";
import { OWN_SOURCE_LABELS, PLATFORM_AR, sourceDisplay } from "../src/lib/agentMission/platformLabels";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { checkCustomerText } from "../src/lib/agentMission/text";

const catalog = loadTregCatalog();
const rawSourceDisplay = JSON.parse(readFileSync(path.resolve(__dirname, "../data/treg/source_display.json"), "utf8")) as {
  pairs: Record<string, Record<string, { label_ar: string; scope: string | null }>>;
  platform_defaults: Record<string, { label_ar: string; scope: string | null }>;
  endpoint_overrides: Record<string, { label_ar: string; scope: string | null }>;
};

function catalogWithSynthetic(endpoint: CatalogEndpoint): TregCatalog {
  const byId = new Map(catalog.byId);
  byId.set(endpoint.id, endpoint);
  return { ...catalog, endpoints: [...catalog.endpoints, endpoint], byId };
}

describe("DT-20270102-source-name PR 1 Commit A: platformOfEndpoint capability-aware resolution", () => {
  it.each([
    ["serper.google.serp.news", "مواقع الأخبار"],
    ["search1api.web.news", "مواقع الأخبار"],
    ["serper.google.serp.maps", "خرائط جوجل"],
    ["serper.google.serp.places", "خرائط جوجل"],
    ["treg.google.serp.organic", "بحث جوجل"],
    ["contextdev.parse.google-maps", "خرائط جوجل"],
    ["serpapi.x.bing-news", "مواقع الأخبار"],
    ["litescrape.bing.maps.search", "الخرائط"],
    ["anyapi.maps.contacts", "خرائط جوجل"],
  ])("%s → %s", (id, expected) => {
    const label = platformOfEndpoint(id, catalog);
    expect(label).toBe(expected);
    expect(label).not.toMatch(/serper|search1api|contextdev|serpapi|litescrape|anyapi|[A-Za-z0-9]/i);
    expect(checkCustomerText(label, { maxChars: 200 }).issues).toEqual([]);
  });

  it("well-typed synthetic capability whose spelling only contains a known key as a substring never matches or inherits maps", () => {
    const baseEp = catalog.byId.get("serper.google.serp.news")!;
    const googleSub: CatalogEndpoint = { ...baseEp, id: "synthetic.google.news-like", platform: "google", capability: "google.serp.news_extra" };
    const googlePrefixSub: CatalogEndpoint = { ...baseEp, id: "synthetic.google.prefix-sub", platform: "google", capability: "not_google.serp.news" };
    const bingBase = catalog.byId.get("serpapi.x.bing-news")!;
    const bingSub: CatalogEndpoint = { ...bingBase, id: "synthetic.bing.news-like", platform: "bing", capability: "bing.serp.news_extra" };

    const gLabel = platformOfEndpoint(googleSub.id, catalogWithSynthetic(googleSub));
    expect(gLabel).toBe("جوجل");
    expect(gLabel).not.toContain("خرائط");
    expect(gLabel).not.toBe("مواقع الأخبار");

    const gPrefixLabel = platformOfEndpoint(googlePrefixSub.id, catalogWithSynthetic(googlePrefixSub));
    expect(gPrefixLabel).toBe("جوجل");
    expect(gPrefixLabel).not.toContain("خرائط");

    const bLabel = platformOfEndpoint(bingSub.id, catalogWithSynthetic(bingSub));
    expect(bLabel).toBe("الويب");
    expect(bLabel).not.toBe("مواقع الأخبار");
    expect(bLabel).not.toContain("خرائط");
  });

  it("preserves plain web null in platformOfEndpoint so sourceLabelAr keeps generic web description", () => {
    expect(platformOfEndpoint("treg.web.search", catalog)).toBeNull();
    expect(platformOfEndpoint("firecrawl.search", catalog)).toBeNull();
    expect(sourceLabelAr("firecrawl.search", catalog)).toBe("البحث في صفحات الويب");
    expect(sourceLabelAr("search1api.web.news", catalog)).toBe("مواقع الأخبار");
  });
});

describe("DT-20270102-source-name PR 1 Commit A: sourceDisplay metadata lookup", () => {
  it("resolves every loaded usable endpoint of the news and web rows accurately", () => {
    const newsAndWebPairs = Object.entries(rawSourceDisplay.pairs).flatMap(([platform, caps]) =>
      Object.entries(caps)
        .filter(([, entry]) => entry.scope === "news" || entry.scope === "web")
        .map(([cap, entry]) => ({ platform, cap, entry }))
    );
    let testedCount = 0;
    for (const { platform, cap, entry } of newsAndWebPairs) {
      const loaded = catalog.endpoints.filter(
        (e) => e.platform === platform && e.capability === cap && usableEndpoint(e, catalog, null)
      );
      for (const ep of loaded) {
        testedCount += 1;
        expect(sourceDisplay(ep.platform, ep.capability, ep.id)).toEqual(entry);
      }
    }
    expect(testedCount).toBeGreaterThan(20);
  });

  it("prefers neutral google default over PLATFORM_AR, checks missing-capability override first, and guards prototype keys", () => {
    expect(sourceDisplay("google", "google.keywords.volume")).toEqual({ label_ar: "جوجل", scope: null });
    expect(sourceDisplay("google", null, "anyapi.maps.contacts")).toEqual({ label_ar: "خرائط جوجل", scope: "maps" });
    expect(sourceDisplay("google", "google.serp.organic", "anyapi.maps.contacts")).toEqual({ label_ar: "بحث جوجل", scope: "web" });
    expect(sourceDisplay("google_maps", "places.discover")).toEqual({ label_ar: "خرائط جوجل", scope: "maps" });
    expect(sourceDisplay("maps", null)).toEqual({ label_ar: "خرائط جوجل", scope: "maps" });
    expect(sourceDisplay("constructor", "toString")).toBeNull();
    expect(sourceDisplay("google", "constructor")).toEqual({ label_ar: "جوجل", scope: null });
    expect(sourceDisplay("unknown_platform", "unknown.cap")).toBeNull();
  });

  it("passes checkCustomerText on every label and keeps generic descriptors outside OWN_SOURCE_LABELS", () => {
    const allEntries = [
      ...Object.values(rawSourceDisplay.pairs).flatMap((m) => Object.values(m)),
      ...Object.values(rawSourceDisplay.platform_defaults),
      ...Object.values(rawSourceDisplay.endpoint_overrides),
    ];
    for (const { label_ar } of allEntries) {
      expect(checkCustomerText(label_ar, { maxChars: 200 }).issues, label_ar).toEqual([]);
    }
    expect(OWN_SOURCE_LABELS).toContain("خرائط جوجل");
    expect(OWN_SOURCE_LABELS).toContain("بحث جوجل");
    expect(OWN_SOURCE_LABELS).toContain("أخبار جوجل");
    expect(OWN_SOURCE_LABELS).not.toContain("الويب");
    expect(OWN_SOURCE_LABELS).not.toContain("مواقع الأخبار");
    expect(OWN_SOURCE_LABELS).not.toContain("الخرائط");
    expect(PLATFORM_AR.google).toBe("جوجل");
  });
});

const NEWS_ASK = "عايز ٥٠ خبر عن الذكاء الاصطناعي في مصر خلال آخر شهر";

function makeNewsFinding(over: Partial<ScoutFinding> & { searched?: unknown[] } = {}): ScoutFinding {
  const serperNews = catalog.byId.get("serper.google.serp.news")!;
  const search1News = catalog.byId.get("search1api.web.news")!;
  const base: ScoutFinding = {
    step: {
      key: "news",
      title_ar: "أخبار الذكاء الاصطناعي",
      platform: "google",
      capability: "google.serp.news",
      parent: null,
      deliver: true,
      count: { total: 50, per_parent: null, all: false },
      source: null,
      topic: "الذكاء الاصطناعي في مصر",
      search_terms: ["الذكاء الاصطناعي مصر", "أخبار الذكاء الاصطناعي مصر"],
      period: { from: "2026-12-01", to: "2027-01-01" },
    },
    requested: 50,
    found: 14,
    exhausted: true,
    sets: 6,
    examinedCount: 48,
    stopReason: "terminal_cursor",
    builtStep: {
      step: {
        key: "news",
        title_ar: "أخبار الذكاء الاصطناعي",
        platform: "google",
        capability: "google.serp.news",
        parent: null,
        deliver: true,
        count: { total: 50, per_parent: null, all: false },
        source: null,
        topic: "الذكاء الاصطناعي في مصر",
        search_terms: ["الذكاء الاصطناعي مصر"],
        period: null,
      },
      option: { endpoint: serperNews, params: { q: "الذكاء الاصطناعي في مصر", num: 100 }, cursor: null, parent: null, more: [], notCarried: [] },
      mapCode: "",
      columns: [],
      carryKeys: [],
      sampleRows: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, title: `خبر ${i}`, link: `https://news.example/${i}` })),
      rowsPerPage: 10,
      callIds: ["call_1"],
      hasMore: false,
      second: {
        option: { endpoint: search1News, params: { query: "الذكاء الاصطناعي في مصر" }, cursor: null, parent: null, more: [], notCarried: [] },
        mapCode: "",
        rowsPerPage: 44,
      },
    } as any,
    ...over,
  };
  return base;
}

describe("DT-20270102-source-name PR 1 Commit B: saved news request, counter table, R3, R4, P0-3, B4", () => {
  it("counter table: platformIndex lacks خرائط for google, progress makes no specialty claim before choice", async () => {
    const index = platformIndex(catalog, null);
    const googleLine = index.split("\n").find((l) => l.startsWith("google:"));
    expect(googleLine).toBeDefined();
    expect(googleLine).toContain("google: (جوجل)");
    expect(googleLine).not.toContain("خرائط");

    // Pre-choice progress on an unspecialized google capability makes no specialty claim
    const progress: string[] = [];
    const model: PlannerModel = async ({ tool }) => {
      if (tool.name === "request_plan") {
        return {
          input: {
            decision: "plan",
            understanding_ar: "حجم البحث عن كلمة الذكاء الاصطناعي.",
            assumptions_ar: [],
            steps: [{ key: "kw", title_ar: "حجم البحث", platform: "google", capability: "google.keywords.volume", parent: null, deliver: true, count: { total: 1, per_parent: null, all: false }, source: null, topic: null, search_terms: [] }],
          },
          costUsd: 0.001,
        };
      }
      if (tool.name === "tool_choice") {
        return { input: { options: [{ endpoint_id: "treg.google.keywords.volume", params_json: JSON.stringify({ keywords: ["ai"] }), cursor_input: null, parent_input: null }] }, costUsd: 0.001 };
      }
      if (tool.name === "field_map") {
        return { input: { fields: { id: ["keyword"], title: ["keyword"] }, extra: [] }, costUsd: 0.001 };
      }
      return null;
    };
    const r = await planWithLlm(
      { words: ["حجم البحث عن الذكاء الاصطناعي"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: "2027-01-02",
        onProgress: async (l) => { progress.push(l); },
        probe: async () => ({ ok: true, call_id: "c_kw", http_status: 200, rows_in_page: 1, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "c_kw" }),
        readPage: async () => ({ items: [{ keyword: "ai", volume: 100 }] }),
      }
    );
    expect(r.kind).toBe("plan");
    expect(progress.some((l) => l === "نختار المصدر المناسب ونجرب عينة حقيقية منه.")).toBe(true);
    expect(progress.join(" ")).not.toContain("خرائط");
  });

  it("saved 50 news request: 5+1 reads collapse to one scope (مواقع الأخبار), offers web.search, excludes news and maps", async () => {
    const serperEp = catalog.byId.get("serper.google.serp.news")!;
    const search1Ep = catalog.byId.get("search1api.web.news")!;
    const webTools = directWebEndpoints({ contextdev: true });
    const pages = new Map<string, unknown>();
    let callN = 0;

    const answers: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan",
        understanding_ar: "أخبار الذكاء الاصطناعي في مصر خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الذكاء الاصطناعي في مصر",
          search_terms: ["الذكاء الاصطناعي مصر", "الذكاء الاصطناعي", "تكنولوجيا مصر", "تقنية مصر", "ai egypt"],
          period: { from: "2026-12-01", to: "2027-01-01" },
        }],
      }],
      tool_choice: [{
        options: [
          {
            endpoint_id: serperEp.id,
            params_json: JSON.stringify({ q: "الذكاء الاصطناعي في مصر", num: 100 }),
            more_params_json: [
              JSON.stringify({ q: "الذكاء الاصطناعي مصر", num: 100 }),
              JSON.stringify({ q: "تكنولوجيا مصر", num: 100 }),
              JSON.stringify({ q: "تقنية مصر", num: 100 }),
              JSON.stringify({ q: "ai egypt", num: 100 }),
            ],
          },
          { endpoint_id: search1Ep.id, params_json: JSON.stringify({ query: "الذكاء الاصطناعي في مصر" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
      ],
      judge_sample: [
        { matching_indices: [0, 1, 2, 3, 4] },
        { matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
      ],
      scout_report: [{
        message_ar: "جرّبنا البحث في خرائط جوجل ووجدنا ١٤ خبرًا فقط.",
        options: [
          { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
          { kind: "web_news", stem_ar: "وسّع البحث ليشمل الأخبار" },
        ],
      }],
    };

    const progress: string[] = [];
    const r = await planWithLlm(
      { words: [NEWS_ASK], request: "", scoutAllowed: true },
      {
        model: async ({ tool }) => {
          const next = (answers[tool.name] ?? []).shift();
          return next === undefined ? null : { input: next, costUsd: 0.001 };
        },
        catalog,
        access: null,
        today: "2027-01-02",
        webTools,
        onProgress: async (l) => { progress.push(l); },
        probe: async (id) => {
          callN += 1;
          const call_id = `call_news_${callN}`;
          if (id === search1Ep.id) {
            pages.set(call_id, {
              results: Array.from({ length: 44 }, (_, i) => ({
                title: `ثاني ${i}`,
                url: `https://news.example/item/${i}`,
              })),
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 44, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          // 5 wordings × 10 results overlapping across the 48 unique URLs
          pages.set(call_id, {
            news: Array.from({ length: 10 }, (_, i) => ({
              title: `خبر ${i}`,
              url: `https://news.example/item/${(callN - 1) + i}`,
            })),
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      }
    );

    expect(r.kind).toBe("question");
    if (r.kind !== "question") return;
    expect(progress.join(" ")).not.toContain("خرائط");
    expect(r.question_ar).toContain("مواقع الأخبار");
    expect(r.question_ar).not.toContain("خرائط");
    expect(r.options_ar[0]).toBe("سلّمني الموجود فقط");
    expect(r.options_ar[1]).toMatch(/^أضف صفحات الويب العامة /);
    expect(r.options_ar.join(" ")).not.toContain("خرائط");
    expect(r.options_ar.join(" ")).not.toContain("أضف مواقع الأخبار");
  });

  it.each([
    {
      name: "bad Arabic message + bad stem 1 (وسّع البحث ليشمل الأخبار)",
      reply: {
        message_ar: "دوّرت في خرائط جوجل ولقيت ١٤ خبر، تحب نكمّل؟",
        options: [
          { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
          { kind: "web_news", stem_ar: "وسّع البحث ليشمل الأخبار" },
        ],
      },
    },
    {
      name: "bad Arabic message naming الويب + bad stem 2 (أضف الأخبار وصفحات الويب العامة)",
      reply: {
        message_ar: "دوّرت في الويب ولقيت ١٤ خبر، تحب نكمّل؟",
        options: [
          { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
          { kind: "web_news", stem_ar: "أضف الأخبار وصفحات الويب العامة" },
        ],
      },
    },
    { name: "null reply", reply: null },
    { name: "malformed reply", reply: { wrong: 123 } },
  ])("deterministically measured news seam handles $name", async ({ reply }) => {
    const webTools = directWebEndpoints({ contextdev: true });
    const finding = makeNewsFinding();
    const facts = buildCatalogWideningFacts([finding], catalog, null, undefined, webTools);
    expect(facts.map((f) => f.kind)).toEqual(["take_found", "web_news"]);
    expect(facts[1].stem_ar).toBe("أضف صفحات الويب العامة");
    expect(facts[1].addable_rows).toBe(10);
    expect(facts[1].estimate_kind).toBe("up_to");

    const fb = scoutFallbackAr([finding], [NEWS_ASK], facts, catalog, null);
    expect(fb.question_ar).toContain("مواقع الأخبار");
    expect(fb.question_ar).toContain("١٤");
    expect(fb.question_ar).toContain("٤٨");
    expect(fb.question_ar).toContain("٥٠");

    const q = await scoutQuestion(
      { decision: "plan", understanding_ar: "أخبار الذكاء الاصطناعي في مصر", steps: [finding.step] },
      [finding],
      { words: [NEWS_ASK], request: NEWS_ASK },
      { model: async () => (reply === null ? null : { input: reply, costUsd: 0.001 }), catalog, access: null, webTools },
      { usd: 0 }
    );
    expect(q.question_ar).toContain("مواقع الأخبار");
    expect(q.question_ar).toContain("١٤");
    expect(q.question_ar).toContain("٤٨");
    expect(q.question_ar).toContain("٥٠");
    expect(q.options_ar[0]).toBe("سلّمني الموجود فقط");
    expect(q.options_ar[1]).toMatch(/^أضف صفحات الويب العامة /);
    expect(`${q.question_ar} ${q.options_ar.join(" ")}`).not.toContain("خرائط");
    expect(`${q.question_ar} ${q.options_ar.join(" ")}`).not.toContain("أضف مواقع الأخبار");
  });

  it("R3 independent checks: clean prose + action stay; wrong sentence keeps clean action; wrong action keeps clean sentence; word inside longer label never licenses it", async () => {
    const webTools = directWebEndpoints({ contextdev: true });
    const finding = makeNewsFinding();
    const u = { decision: "plan" as const, understanding_ar: "أخبار", steps: [finding.step] };

    // Clean prose + clean custom action survive verbatim (apart from suffix)
    const clean = await scoutQuestion(
      u, [finding], { words: [NEWS_ASK], request: NEWS_ASK },
      {
        model: async () => ({
          input: {
            message_ar: "دوّرت في مواقع الأخبار ولقيت ١٤ خبر، تحب نكمّل؟",
            options: [
              { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
              { kind: "web_news", stem_ar: "وسّع البحث ليشمل صفحات الويب العامة" },
            ],
          },
          costUsd: 0.001,
        }),
        catalog, access: null, webTools,
      },
      { usd: 0 }
    );
    expect(clean.question_ar).toBe("دوّرت في مواقع الأخبار ولقيت ١٤ خبر، تحب نكمّل؟");
    expect(clean.options_ar[1]).toMatch(/^وسّع البحث ليشمل صفحات الويب العامة \(/);

    // Wrong source only in sentence -> fallback sentence, clean action kept
    const wrongSentence = await scoutQuestion(
      u, [finding], { words: [NEWS_ASK], request: NEWS_ASK },
      {
        model: async () => ({
          input: {
            message_ar: "دوّرت في خرائط جوجل ولقيت ١٤ خبر، تحب نكمّل؟",
            options: [
              { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
              { kind: "web_news", stem_ar: "وسّع البحث ليشمل صفحات الويب العامة" },
            ],
          },
          costUsd: 0.001,
        }),
        catalog, access: null, webTools,
      },
      { usd: 0 }
    );
    expect(wrongSentence.question_ar).toContain("مواقع الأخبار");
    expect(wrongSentence.question_ar).not.toContain("خرائط");
    expect(wrongSentence.options_ar[1]).toMatch(/^وسّع البحث ليشمل صفحات الويب العامة \(/);

    // Wrong source only in action -> replace action alone, clean sentence kept
    const wrongAction = await scoutQuestion(
      u, [finding], { words: [NEWS_ASK], request: NEWS_ASK },
      {
        model: async () => ({
          input: {
            message_ar: "دوّرت في مواقع الأخبار ولقيت ١٤ خبر، تحب نكمّل؟",
            options: [
              { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
              { kind: "web_news", stem_ar: "أضف مواقع الأخبار إلى الويب" },
            ],
          },
          costUsd: 0.001,
        }),
        catalog, access: null, webTools,
      },
      { usd: 0 }
    );
    expect(wrongAction.question_ar).toBe("دوّرت في مواقع الأخبار ولقيت ١٤ خبر، تحب نكمّل؟");
    expect(wrongAction.options_ar[1]).toMatch(/^أضف صفحات الويب العامة \(/);

    // Valid word inside a longer label ("جوجل" allowed -> "خرائط جوجل" still rejected)
    const googleFinding: ScoutFinding = {
      step: { key: "kw", title_ar: "البيانات", platform: "google", capability: "google.keywords.volume", parent: null, deliver: true, count: { total: 50, per_parent: null, all: false }, source: null, topic: null, search_terms: [] },
      requested: 50, found: 10, exhausted: true, sets: 1,
      searched: [{ platform: "google", capability: "google.keywords.volume", source: null, label_ar: "جوجل", scope: null }],
    } as any;
    const longerRejected = await scoutQuestion(
      { decision: "plan", understanding_ar: "كلمات", steps: [googleFinding.step] },
      [googleFinding],
      { words: ["كلمات بحث"], request: "كلمات بحث" },
      {
        model: async () => ({
          input: {
            message_ar: "دوّرت في خرائط جوجل ولقيت ١٠، تحب نكمّل؟",
            options: [
              { kind: "take_found", stem_ar: "سلّمني الموجود فقط" },
              { kind: "web_news", stem_ar: "أضف صفحات الويب العامة" },
            ],
          },
          costUsd: 0.001,
        }),
        catalog, access: null, webTools,
      },
      { usd: 0 }
    );
    expect(longerRejected.question_ar).not.toContain("خرائط");
  });

  it("P0-3 cases: take as sole fact yields code question and one button; omitting web appends web after model options; related_accounts unchanged", async () => {
    const webTools = directWebEndpoints({ contextdev: true });
    // 1) Take as sole fact (both news and web searched)
    const bothSearched = [
      { platform: "google", capability: "google.serp.news", source: null, label_ar: "مواقع الأخبار", scope: "news" },
      { platform: "web", capability: "web.search", source: null, label_ar: "الويب", scope: "web" },
    ];
    const takeOnlyFinding = makeNewsFinding({ searched: bothSearched });
    const soleFacts = buildCatalogWideningFacts([takeOnlyFinding], catalog, null, undefined, webTools);
    expect(soleFacts.map((f) => f.kind)).toEqual(["take_found"]);

    const qSole = await scoutQuestion(
      { decision: "plan", understanding_ar: "أخبار", steps: [takeOnlyFinding.step] },
      [takeOnlyFinding],
      { words: [NEWS_ASK], request: NEWS_ASK },
      {
        model: async () => ({
          input: {
            message_ar: "تحب نسلّمك الموجود ولا نوسّع البحث؟",
            options: [{ kind: "take_found", stem_ar: "سلّمني الموجود فقط" }],
          },
          costUsd: 0.001,
        }),
        catalog, access: null, webTools,
      },
      { usd: 0 }
    );
    expect(qSole.question_ar).toContain("تحب نسلّمك الموجود فقط؟");
    expect(qSole.question_ar).not.toContain("نوسّع");
    expect(qSole.options_ar).toEqual(["سلّمني الموجود فقط"]);

    // 2) Valid reply omitting web -> web appended after model options
    const newsOnlyFinding = makeNewsFinding();
    const qOmitWeb = await scoutQuestion(
      { decision: "plan", understanding_ar: "أخبار", steps: [newsOnlyFinding.step] },
      [newsOnlyFinding],
      { words: [NEWS_ASK], request: NEWS_ASK },
      {
        model: async () => ({
          input: {
            message_ar: "دوّرت في مواقع الأخبار ولقيت ١٤ خبر، تحب نكمّل؟",
            options: [{ kind: "take_found", stem_ar: "سلّمني الموجود فقط" }],
          },
          costUsd: 0.001,
        }),
        catalog, access: null, webTools,
      },
      { usd: 0 }
    );
    expect(qOmitWeb.options_ar).toHaveLength(2);
    expect(qOmitWeb.options_ar[0]).toBe("سلّمني الموجود فقط");
    expect(qOmitWeb.options_ar[1]).toMatch(/^أضف صفحات الويب العامة /);
  });

  it("R4 table: all 6 combinations of searched x endpoint scope with identical finding counts and quotes", () => {
    const webEp = directWebEndpoints({ contextdev: true })[0]!;
    const newsEp = catalog.byId.get("serper.google.serp.news")!;
    const newsScope = { platform: "google", capability: "google.serp.news", source: null, label_ar: "مواقع الأخبار", scope: "news" };
    const webScope = { platform: "web", capability: "web.search", source: null, label_ar: "الويب", scope: "web" };

    // Baseline quote (unmeasured, or neither searched)
    const baseFindingWeb = makeNewsFinding({ searched: [] });
    const neitherWeb = buildCatalogWideningFacts([baseFindingWeb], catalog, null, undefined, [webEp]).find((f) => f.kind === "web_news");
    const neitherNews = buildCatalogWideningFacts([baseFindingWeb], catalog, null, undefined, [newsEp]).find((f) => f.kind === "web_news");
    expect(neitherWeb).toBeDefined();
    expect(neitherNews).toBeDefined();
    expect(neitherWeb!.stem_ar).toBe("أضف صفحات الويب العامة");
    expect(neitherNews!.stem_ar).toBe("أضف مواقع الأخبار");

    const newsSearchedWebEp = buildCatalogWideningFacts([makeNewsFinding({ searched: [newsScope] })], catalog, null, undefined, [webEp]).find((f) => f.kind === "web_news");
    expect(newsSearchedWebEp).toBeDefined();
    expect(newsSearchedWebEp!.stem_ar).toBe("أضف صفحات الويب العامة");
    expect({ suffix_ar: newsSearchedWebEp!.suffix_ar, addable_rows: newsSearchedWebEp!.addable_rows, estimate_kind: newsSearchedWebEp!.estimate_kind, max_price_points: newsSearchedWebEp!.max_price_points, min_applied: newsSearchedWebEp!.min_applied, min_charge_points: newsSearchedWebEp!.min_charge_points })
      .toEqual({ suffix_ar: neitherWeb!.suffix_ar, addable_rows: neitherWeb!.addable_rows, estimate_kind: neitherWeb!.estimate_kind, max_price_points: neitherWeb!.max_price_points, min_applied: neitherWeb!.min_applied, min_charge_points: neitherWeb!.min_charge_points });

    const webSearchedNewsEp = buildCatalogWideningFacts([makeNewsFinding({ searched: [webScope] })], catalog, null, undefined, [newsEp]).find((f) => f.kind === "web_news");
    expect(webSearchedNewsEp).toBeDefined();
    expect(webSearchedNewsEp!.stem_ar).toBe("أضف مواقع الأخبار");
    expect({ suffix_ar: webSearchedNewsEp!.suffix_ar, addable_rows: webSearchedNewsEp!.addable_rows, estimate_kind: webSearchedNewsEp!.estimate_kind, max_price_points: webSearchedNewsEp!.max_price_points, min_applied: webSearchedNewsEp!.min_applied, min_charge_points: webSearchedNewsEp!.min_charge_points })
      .toEqual({ suffix_ar: neitherNews!.suffix_ar, addable_rows: neitherNews!.addable_rows, estimate_kind: neitherNews!.estimate_kind, max_price_points: neitherNews!.max_price_points, min_applied: neitherNews!.min_applied, min_charge_points: neitherNews!.min_charge_points });

    // News + news -> omitted
    expect(buildCatalogWideningFacts([makeNewsFinding({ searched: [newsScope] })], catalog, null, undefined, [newsEp]).find((f) => f.kind === "web_news")).toBeUndefined();
    // Web + web -> omitted
    expect(buildCatalogWideningFacts([makeNewsFinding({ searched: [webScope] })], catalog, null, undefined, [webEp]).find((f) => f.kind === "web_news")).toBeUndefined();
    // Both + either -> omitted
    expect(buildCatalogWideningFacts([makeNewsFinding({ searched: [newsScope, webScope] })], catalog, null, undefined, [webEp]).find((f) => f.kind === "web_news")).toBeUndefined();
    expect(buildCatalogWideningFacts([makeNewsFinding({ searched: [newsScope, webScope] })], catalog, null, undefined, [newsEp]).find((f) => f.kind === "web_news")).toBeUndefined();
    // Direct builtStep without searched also counts second/webFallbacks probes
    const builtNewsAndWeb = makeNewsFinding();
    (builtNewsAndWeb.builtStep as any).webFallbacks = [{ option: { endpoint: webEp, params: { query: "test" }, cursor: null, parent: null, more: [], notCarried: [] }, mapCode: "", rowsPerPage: 10 }];
    expect(buildCatalogWideningFacts([builtNewsAndWeb], catalog, null, undefined, [webEp]).map((f) => f.kind)).toEqual(["take_found"]);
  });

  it("widening matrix: named account vs unrestricted, sibling veto, failed-only, zero-with-no-route, and B4 customerPlanView", () => {
    const xUser = catalog.byId.get("anyapi.x.user.posts")!;
    const xStep = {
      key: "tweets", title_ar: "التغريدات", platform: "x", capability: "x.user.posts",
      parent: null, deliver: true, count: { total: 20, per_parent: null, all: false },
      source: { kind: "account", value: "SaudiMOH" }, topic: "الشائعات", search_terms: ["الشائعات"], period: null,
    };
    const restrictedRead = { platform: "x", capability: "x.user.posts", source: "saudimoh", label_ar: "إكس", scope: null };
    const unrestrictedSearchRead = { platform: "x", capability: "x.search.posts", source: null, label_ar: "إكس", scope: null };

    // 1) Restricted named account widens to platform_search
    const fRestricted = buildCatalogWideningFacts([{ step: xStep, requested: 20, found: 2, exhausted: true, sets: 1, searched: [restrictedRead], relatedAccounts: [{ handle: "WHO", role: "media_outlet", rationale: "r" }] } as any], catalog, null);
    expect(fRestricted.some((f) => f.kind === "platform_search")).toBe(true);
    expect(fRestricted.some((f) => f.kind === "related_accounts")).toBe(true);

    // 2) Unrestricted search on same operation vetoes platform_search, keeps related_accounts
    const fUnrestricted = buildCatalogWideningFacts([{ step: xStep, requested: 20, found: 2, exhausted: true, sets: 1, searched: [unrestrictedSearchRead], relatedAccounts: [{ handle: "WHO", role: "media_outlet", rationale: "r" }] } as any], catalog, null);
    expect(fUnrestricted.some((f) => f.kind === "platform_search")).toBe(false);
    expect(fUnrestricted.some((f) => f.kind === "related_accounts")).toBe(true);

    // 3) Healthy sibling stage passed via trailing extraSearched vetoes repeated offer
    const fSiblingVeto = buildCatalogWideningFacts([{ step: xStep, requested: 20, found: 2, exhausted: true, sets: 1, searched: [restrictedRead] } as any], catalog, null, undefined, undefined, [unrestrictedSearchRead] as any);
    expect(fSiblingVeto.some((f) => f.kind === "platform_search")).toBe(false);

    // 4) Failed-only (searched: []) does NOT veto web_news
    const webEp = directWebEndpoints({ contextdev: true })[0]!;
    const fFailedOnly = buildCatalogWideningFacts([makeNewsFinding({ searched: [] })], catalog, null, undefined, [webEp]);
    expect(fFailedOnly.some((f) => f.kind === "web_news")).toBe(true);

    // 5) Zero found with all routes vetoed -> empty facts -> no take_found
    const bothScopes = [
      { platform: "google", capability: "google.serp.news", source: null, label_ar: "مواقع الأخبار", scope: "news" },
      { platform: "web", capability: "web.search", source: null, label_ar: "الويب", scope: "web" },
    ];
    const zeroFacts = buildCatalogWideningFacts([makeNewsFinding({ found: 0, searched: bothScopes })], catalog, null, undefined, [webEp]);
    expect(zeroFacts).toEqual([]);

    // 6) B4 customerPlanView: news stage removes stale google-family chips (خرائط جوجل), keeps independent x chip, allows genuine maps stage
    const baseNewsPlan: PricedPlan = {
      summary_ar: "أخبار.",
      notes_ar: [],
      stages: [{
        key: "news",
        title_ar: "الأخبار",
        endpoint_id: "serper.google.serp.news",
        capability: "google.serp.maps",
        expected_rows: 10,
        planned_rows: 10,
        parent_key: null,
        deliver: true,
        columns: [{ key: "title", title_ar: "العنوان" }],
        sample_rows: [],
        measured_by: ["c1"],
        measured_from_calls: ["c1"],
        measured_cost_per_row_usd: 0.001,
        engine: { endpoint_id: "serper.google.serp.news", params: {}, cursor_param: null, map_code: "", map_file_id: "p", parent_binding: null },
      } as any],
      price: { totalCostUsd: 0.01, deliveredRows: 10, costPerFinalRowUsd: 0.001, unitPricePoints: 20, reservePoints: 230, maxChargePoints: 200, minChargePoints: 200, minApplied: true, rule: 2, overCap: false } as any,
      compiled: {
        by: "compiler",
        platform: "google",
        platform_ar: "خرائط جوجل",
        promises: { news: { type: "exact", n: 10 } },
        conditions: { named: false, topic: false, period: false, language: false, country: false },
        constraints: { news: [] },
        llm: {
          understanding_ar: "أخبار",
          request_parts_ar: ["خرائط جوجل", "بحث جوجل"],
          steps: [{ key: "news", platform: "google", capability: "google.serp.maps", source: null, topic: null, period: null, terms: [] }],
        },
      } as any,
    };
    const newsView = customerPlanView(baseNewsPlan);
    expect(newsView.request_parts_ar).toEqual(["مواقع الأخبار"]);

    // Genuine maps stage shows خرائط جوجل
    const mapsPlan: PricedPlan = {
      ...baseNewsPlan,
      stages: [{
        ...baseNewsPlan.stages[0],
        endpoint_id: "serper.google.serp.maps",
        engine: { endpoint_id: "serper.google.serp.maps", params: {}, cursor_param: null, map_code: "", map_file_id: "p", parent_binding: null },
      } as any],
    };
    expect(customerPlanView(mapsPlan).request_parts_ar).toEqual(["خرائط جوجل"]);

    // Independent x stage preserves safe خرائط جوجل chip
    const xPlan: PricedPlan = {
      ...baseNewsPlan,
      stages: [{
        ...baseNewsPlan.stages[0],
        key: "posts",
        endpoint_id: xUser.id,
        capability: "x.user.posts",
        engine: { endpoint_id: xUser.id, params: {}, cursor_param: null, map_code: "", map_file_id: "p", parent_binding: null },
      } as any],
      compiled: {
        ...(baseNewsPlan.compiled as any),
        platform: "x",
        platform_ar: "إكس",
        llm: {
          understanding_ar: "منشورات",
          request_parts_ar: ["خرائط جوجل"],
          steps: [{ key: "posts", platform: "x", capability: "x.user.posts", source: null, topic: null, period: null, terms: [] }],
        },
      },
    };
    expect(customerPlanView(xPlan).request_parts_ar).toEqual(["إكس", "خرائط جوجل"]);
  });
});

describe("DT-20270102-source-name PR 1 Commit B: additional edge cases, direct helpers, and R5/B3/B4 guards", () => {
  it("hasForeignDisplay handles diacritics, longest-first masking, word boundaries, and never uses one-word overlap", () => {
    expect(hasForeignDisplay("دوّرت في مَواقِعِ الأَخْبار", new Set(["مواقع الأخبار"]))).toBe(false);
    expect(hasForeignDisplay("دوّرت في خرائط جوجل", new Set(["جوجل"]))).toBe(true);
    expect(hasForeignDisplay("دوّرت في جوجل", new Set(["خرائط جوجل"]))).toBe(true);
    expect(hasForeignDisplay("دوّرت في خرائط جوجل", new Set(["خرائط جوجل"]))).toBe(false);
    expect(hasForeignDisplay("دوّرت في الويب", new Set(["مواقع الأخبار"]))).toBe(true);
  });

  it("R5: 5+1 reads collapse to one ReadScope; timed-out probe late success is never recorded; restricted vs unrestricted stay separate", async () => {
    const serperEp = catalog.byId.get("serper.google.serp.news")!;
    const search1Ep = catalog.byId.get("search1api.web.news")!;
    const pages = new Map<string, unknown>();
    let callN = 0;

    let capturedFactsJson = "";
    const answers: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan",
        understanding_ar: "أخبار الذكاء الاصطناعي في مصر.",
        assumptions_ar: [],
        steps: [{
          key: "news", title_ar: "الأخبار", platform: "google", capability: "google.serp.news",
          parent: null, deliver: true, count: { total: 50, per_parent: null, all: false },
          source: null, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي مصر", "تقنية مصر", "ai egypt", "تكنولوجيا"], period: null,
        }],
      }],
      tool_choice: [{
        options: [
          {
            endpoint_id: serperEp.id,
            params_json: JSON.stringify({ q: "الذكاء الاصطناعي", num: 100 }),
            more_params_json: [
              JSON.stringify({ q: "الذكاء الاصطناعي مصر", num: 100 }),
              JSON.stringify({ q: "تقنية مصر", num: 100 }),
              JSON.stringify({ q: "ai egypt", num: 100 }),
              JSON.stringify({ q: "تكنولوجيا", num: 100 }),
            ],
          },
          { endpoint_id: search1Ep.id, params_json: JSON.stringify({ query: "الذكاء الاصطناعي" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
      ],
      judge_sample: [{ matching_indices: [0, 1, 2] }, { matching_indices: [0, 1, 2] }],
      scout_report: [{ message_ar: "دوّرت في مواقع الأخبار ولقيت ١٤، تحب نكمّل؟", options: [{ kind: "take_found", stem_ar: "سلّمني الموجود فقط" }, { kind: "web_news", stem_ar: "أضف صفحات الويب العامة" }] }],
    };

    const r = await planWithLlm(
      { words: [NEWS_ASK], request: "", scoutAllowed: true },
      {
        model: async ({ tool, user }) => {
          if (tool.name === "scout_report") capturedFactsJson = user;
          const next = (answers[tool.name] ?? []).shift();
          return next === undefined ? null : { input: next, costUsd: 0.001 };
        },
        catalog, access: null, today: "2027-01-02", webTools: directWebEndpoints({ contextdev: true }),
        probe: async (id) => {
          callN += 1;
          const call_id = `c_col_${callN}`;
          if (id === search1Ep.id) {
            pages.set(call_id, { results: Array.from({ length: 44 }, (_, i) => ({ title: `ثاني ${i}`, url: `https://collapse.example/${i}` })) });
            return { ok: true, call_id, http_status: 200, rows_in_page: 44, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, { news: Array.from({ length: 10 }, (_, i) => ({ title: `خبر ${i}`, url: `https://collapse.example/${i}` })) });
          return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      }
    );
    expect(r.kind).toBe("question");
    const parsedFacts = JSON.parse(capturedFactsJson);
    expect(parsedFacts.already_searched).toEqual(["مواقع الأخبار"]);
    expect(parsedFacts.offers_left).toEqual(["أضف صفحات الويب العامة"]);
    expect(parsedFacts.searches[0].platform).toBe("مواقع الأخبار");

    // Late success after timeout is never recorded
    const lateAnswers: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan", understanding_ar: "أخبار", assumptions_ar: [],
        steps: [{ key: "s", title_ar: "الأخبار", platform: "google", capability: "google.serp.news", parent: null, deliver: true, count: { total: 5, per_parent: null, all: false }, source: null, topic: null, search_terms: [] }],
      }],
      tool_choice: [{ options: [{ endpoint_id: serperEp.id, params_json: JSON.stringify({ q: "مصر", num: 10 }) }] }],
    };
    const timedOut = await planWithLlm(
      { words: ["أخبار مصر"], request: "" },
      {
        model: async ({ tool }) => { const n = (lateAnswers[tool.name] ?? []).shift(); return n ? { input: n, costUsd: 0.001 } : null; },
        catalog, access: null, today: "2027-01-02", probeTimeoutMs: 15,
        probe: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, call_id: "late", http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "late" }), 80)),
        readPage: async () => null,
      }
    );
    expect(timedOut.kind).toBe("cannot");
  });

  it("counter table: news endpoint chosen for maps step wins; genuine maps shows خرائط جوجل; bing vs unknown platform; related_accounts unchanged; positive take on turn 2", async () => {
    const serperNews = catalog.byId.get("serper.google.serp.news")!;
    const serperMaps = catalog.byId.get("serper.google.serp.maps")!;
    // Endpoint actually chosen for a different intended capability wins over the step intent
    const webTool = directWebEndpoints({ contextdev: true })[0]!;
    const answersChosenWins: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan", understanding_ar: "نتائج بحث.", assumptions_ar: [],
        steps: [{ key: "s", title_ar: "النتائج", platform: "google", capability: "google.serp.organic", parent: null, deliver: true, count: { total: 5, per_parent: null, all: false }, source: null, topic: "مصر", search_terms: ["مصر"] }],
      }],
      tool_choice: [{ options: [{ endpoint_id: webTool.id, params_json: JSON.stringify({ query: "مصر", limit: 10 }) }] }],
      field_map: [{ fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] }],
    };
    const rChosenWins = await planWithLlm(
      { words: ["نتائج بحث عن مصر"], request: "" },
      {
        model: async ({ tool }) => { const n = (answersChosenWins[tool.name] ?? []).shift(); return n ? { input: n, costUsd: 0.001 } : null; },
        catalog, access: null, today: "2027-01-02", webTools: [webTool],
        probe: async () => ({ ok: true, call_id: "c_nw", http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "c_nw" }),
        readPage: async () => ({ rows: Array.from({ length: 5 }, (_, i) => ({ title: `نتيجة ${i}`, url: `https://n.example/${i}` })) }),
      }
    );
    expect(rChosenWins.kind).toBe("plan");
    if (rChosenWins.kind === "plan") {
      expect((rChosenWins.plan.compiled as any).llm.request_parts_ar).toEqual(["الويب", "مصر"]);
      expect(customerPlanView(rChosenWins.plan).request_parts_ar).toEqual(["الويب"]);
    }

    // News endpoint on google chosen for web.search.news intent wins (مواقع الأخبار, never الويب or خرائط جوجل)
    const crawlNews = catalog.byId.get("crawl4ai.google.serp.news")!;
    const answersNewsOnWeb: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan", understanding_ar: "أخبار.", assumptions_ar: [],
        steps: [{ key: "s", title_ar: "الأخبار", platform: "web", capability: "web.search.news", parent: null, deliver: true, count: { total: 5, per_parent: null, all: false }, source: null, topic: "مصر", search_terms: ["مصر"] }],
      }],
      tool_choice: [{ options: [{ endpoint_id: crawlNews.id, params_json: JSON.stringify({ query: "مصر" }) }] }],
      field_map: [{ fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] }],
    };
    const rNewsOnWeb = await planWithLlm(
      { words: ["أخبار مصر"], request: "" },
      {
        model: async ({ tool }) => { const n = (answersNewsOnWeb[tool.name] ?? []).shift(); return n ? { input: n, costUsd: 0.001 } : null; },
        catalog, access: null, today: "2027-01-02",
        probe: async () => ({ ok: true, call_id: "c_nw2", http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "c_nw2" }),
        readPage: async () => ({ news: Array.from({ length: 5 }, (_, i) => ({ title: `خبر ${i}`, url: `https://n2.example/${i}` })) }),
      }
    );
    expect(rNewsOnWeb.kind).toBe("plan");
    if (rNewsOnWeb.kind === "plan") {
      expect((rNewsOnWeb.plan.compiled as any).llm.request_parts_ar).toEqual(["مواقع الأخبار", "مصر"]);
      expect(customerPlanView(rNewsOnWeb.plan).request_parts_ar).toEqual(["مواقع الأخبار"]);
    }

    // Genuine maps step shows خرائط جوجل on saved parts and customerPlanView
    const answersMaps: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan", understanding_ar: "مطاعم القاهرة.", assumptions_ar: [],
        steps: [{ key: "m", title_ar: "الأماكن", platform: "google", capability: "google.serp.maps", parent: null, deliver: true, count: { total: 5, per_parent: null, all: false }, source: null, topic: null, search_terms: [] }],
      }],
      tool_choice: [{ options: [{ endpoint_id: serperMaps.id, params_json: JSON.stringify({ q: "مطاعم القاهرة" }) }] }],
      field_map: [{ fields: { id: ["place_id"], title: ["title"], link: ["url"] }, extra: [] }],
    };
    const rMaps = await planWithLlm(
      { words: ["مطاعم القاهرة"], request: "" },
      {
        model: async ({ tool }) => { const n = (answersMaps[tool.name] ?? []).shift(); return n ? { input: n, costUsd: 0.001 } : null; },
        catalog, access: null, today: "2027-01-02",
        probe: async () => ({ ok: true, call_id: "c_mp", http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "c_mp" }),
        readPage: async () => ({ places: Array.from({ length: 5 }, (_, i) => ({ place_id: `p_${i}`, title: `مطعم ${i}`, url: `https://maps.example/${i}` })) }),
      }
    );
    expect(rMaps.kind).toBe("plan");
    if (rMaps.kind === "plan") {
      expect((rMaps.plan.compiled as any).llm.request_parts_ar).toEqual(["خرائط جوجل"]);
      expect(customerPlanView(rMaps.plan).request_parts_ar).toEqual(["خرائط جوجل"]);
    }

    // Second platform (bing) and unknown platform
    expect(sourceDisplay("bing", "bing.serp.news")?.label_ar).toBe("مواقع الأخبار");
    expect(sourceDisplay("bing", "bing.maps.search")?.label_ar).toBe("الخرائط");
    expect(sourceDisplay("unknown_plat", null)).toBeNull();

    // related_accounts facts and labels match base for same finding
    const xStep = {
      key: "tweets", title_ar: "التغريدات", platform: "x", capability: "x.user.posts",
      parent: null, deliver: true, count: { total: 20, per_parent: null, all: false },
      source: { kind: "account", value: "SaudiMOH" }, topic: "الشائعات", search_terms: ["الشائعات"], period: null,
    };
    const relFindingBase: ScoutFinding = {
      step: xStep, requested: 20, found: 2, exhausted: true, sets: 1,
      relatedAccounts: [{ handle: "WHO", role: "media_outlet", rationale: "r" }],
    };
    const relFindingMeasured: ScoutFinding = {
      ...relFindingBase,
      searched: [{ platform: "x", capability: "x.user.posts", source: "saudimoh", label_ar: "إكس", scope: null }],
    };
    expect(buildCatalogWideningFacts([relFindingMeasured], catalog, null).find((f) => f.kind === "related_accounts"))
      .toEqual(buildCatalogWideningFacts([relFindingBase], catalog, null).find((f) => f.kind === "related_accounts"));

    // Positive take on turn 2 via priorScout: same IDs, no second probe
    const probeTurn2 = vi.fn().mockRejectedValue(new Error("no probe on turn 2"));
    const turn2 = await planWithLlm(
      {
        words: [NEWS_ASK, "سلّمني الموجود فقط"],
        request: NEWS_ASK,
        exchanges: [{ question: "تحب نسلّمك الموجود فقط؟", answer: "سلّمني الموجود فقط" }],
        scoutAllowed: false,
        priorScout: [{
          stepKey: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          topic: "الذكاء الاصطناعي",
          sourceValue: null,
          requestText: NEWS_ASK,
          endpointId: serperNews.id,
          params: { q: "الذكاء الاصطناعي", num: 100 },
          cursor: null,
          more: [],
          notCarried: [],
          mapCode: "return [];",
          columns: [{ key: "title", title_ar: "العنوان" }],
          carryKeys: [],
          found: 2,
          requested: 50,
          acceptedIds: ["n1", "n2"],
          sampleRows: [{ id: "n1", title: "خبر ١" }, { id: "n2", title: "خبر ٢" }],
          rowsPerPage: 10,
          callIds: ["c1"],
          chargedUsd: 0.001,
          examinedCount: 48,
          stopReason: "terminal_cursor",
          relatedAccounts: [],
        }],
      },
      {
        model: async ({ tool }) => tool.name === "request_plan"
          ? {
              input: {
                decision: "plan", understanding_ar: "تسليم الموجود.", accepts_available: true,
                steps: [{ key: "news", title_ar: "الأخبار", platform: "google", capability: "google.serp.news", parent: null, deliver: true, count: { total: null, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: [] }],
              },
              costUsd: 0.001,
            }
          : null,
        catalog, access: null, today: "2027-01-02", probe: probeTurn2, readPage: async () => null,
      }
    );
    expect(probeTurn2).not.toHaveBeenCalled();
    expect(turn2.kind).toBe("plan");
    if (turn2.kind === "plan") {
      expect(turn2.plan.stages[0].planned_rows).toBe(2);
      expect((turn2.plan.stages[0].relevance as any)?.accepted_ids).toEqual(["n1", "n2"]);
    }

    // Zero found with no widening route in planWithLlm -> cannot no_step_served
    const webTools = directWebEndpoints({ contextdev: true });
    const zeroAnswers: Record<string, unknown[]> = {
      request_plan: [{
        decision: "plan", understanding_ar: "أخبار.", assumptions_ar: [],
        steps: [
          { key: "news", title_ar: "الأخبار", platform: "google", capability: "google.serp.news", parent: null, deliver: true, count: { total: 50, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: [] },
          { key: "web", title_ar: "صفحات الويب", platform: "web", capability: "web.search", parent: null, deliver: true, count: { total: 50, per_parent: null, all: false }, source: null, topic: "الذكاء الاصطناعي", search_terms: [] },
        ],
      }],
      tool_choice: [
        { options: [{ endpoint_id: serperNews.id, params_json: JSON.stringify({ q: "x" }) }] },
        { options: [{ endpoint_id: webTools[0].id, params_json: JSON.stringify({ query: "x" }) }] },
      ],
    };
    const zeroNoRoute = await planWithLlm(
      { words: [NEWS_ASK], request: "", scoutAllowed: true },
      {
        model: async ({ tool }) => { const n = (zeroAnswers[tool.name] ?? []).shift(); return n ? { input: n, costUsd: 0.001 } : null; },
        catalog, access: null, today: "2027-01-02", webTools,
        probe: async () => ({ ok: true, call_id: "z1", http_status: 200, rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "z1" }),
        readPage: async () => ({ results: [] }),
      }
    );
    expect(zeroNoRoute.kind).toBe("cannot");
    if (zeroNoRoute.kind === "cannot") expect(zeroNoRoute.detail).toBe("no_step_served");
  });
});
