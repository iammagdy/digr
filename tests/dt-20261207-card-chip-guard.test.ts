import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { customerPlanView, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { neutralHeadlineAr, sealCardParity } from "../src/lib/agentMission/cardParity";

const fixturePath = resolve(__dirname, "fixtures/dt-20261206-card-filter-parity/plan.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as { plan: PricedPlan };

function baseLlmPlan(): PricedPlan {
  const p = structuredClone(fixture.plan);
  p.compiled = {
    by: "compiler",
    platform: "x",
    platform_ar: "إكس",
    promises: { posts: { type: "exact", n: 10 } },
    conditions: { named: false, topic: false, period: false, language: false, country: false, replies: false, reposts: false },
    constraints: { posts: [] },
    llm: {
      understanding_ar: "جمع منشورات",
      request_parts_ar: ["إكس"],
      steps: [
        {
          key: "posts",
          platform: "x",
          capability: "x.search.posts",
          source: null,
          topic: "موضوع تجريبي",
          period: null,
          terms: [],
          language: null,
          country: null,
          exclude: [],
        },
      ],
    },
  } as unknown as PricedPlan["compiled"];
  return p;
}

describe("D-0509 FIX A: named-source chip requires code-verified source_text + recipe proof + customer-text check", () => {
  it("omits fake model llm.steps[].source.value containing a condition («بدون ردود») with exclude: [], leaving rows and points unchanged", () => {
    const plan = baseLlmPlan();
    plan.compiled!.conditions = { named: false, topic: false, period: true, language: true, country: false, replies: false, reposts: false };
    delete plan.compiled!.source_text;
    plan.compiled!.llm!.steps = [
      {
        ...plan.compiled!.llm!.steps[0],
        source: { kind: "account", value: "عقارات القاهرة بدون ردود" },
        exclude: [],
      },
    ];
    delete plan.compiled!.constraints!.posts;
    plan.compiled!.constraints!.posts = [
      { kind: "language", value: "ar", level: "full", recipes: 1 },
      { kind: "period", value: { from: "2026-12-01", to: "2026-12-06" }, level: "full", recipes: 1 },
    ];
    plan.stages[0].filters = [
      { kind: "language", field: "lang", lang: "ar", level: "full" },
      { kind: "period", field: "posted_at", from: "2026-12-01", to: "2026-12-06", level: "full" },
    ];

    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain("عقارات القاهرة بدون ردود");
    expect(serialized).not.toContain("بدون ردود");
    expect(serialized).not.toContain("دون الردود");
    expect(pub.stages[0].expected_rows).toBe(plan.stages[0].planned_rows);
    expect(pub.price).toEqual(customerPlanView(baseLlmPlan()).price);
  });

  it("omits compiled.source_text when no stage recipe carries it", () => {
    const plan = baseLlmPlan();
    plan.compiled!.conditions = { ...plan.compiled!.conditions!, named: true };
    plan.compiled!.source_text = "وزارة الصحة السعودية";
    plan.stages[0].engine = {
      endpoint_id: "x.search",
      params: { query: "أخبار اليوم" },
      cursor_param: null,
      map_code: "return [];",
      map_file_id: "page",
      parent_binding: null,
    };

    const pub = customerPlanView(plan);
    expect(pub.request_parts_ar).not.toContain("وزارة الصحة السعودية");
  });

  it("omits compiled.source_text when it fails customer-text checks (e.g. Latin handle)", () => {
    const plan = baseLlmPlan();
    plan.compiled!.conditions = { ...plan.compiled!.conditions!, named: true };
    plan.compiled!.source_text = "nasa_official";
    plan.stages[0].engine = {
      endpoint_id: "x.user_tweets",
      params: { handle: "nasa_official" },
      cursor_param: null,
      map_code: "return [];",
      map_file_id: "page",
      parent_binding: null,
    };

    const pub = customerPlanView(plan);
    expect(pub.request_parts_ar).not.toContain("nasa_official");
  });

  it("shows named-source chip in positive known-source case (conditions.named + source_text + recipe proof + customer-text check)", () => {
    const plan = baseLlmPlan();
    plan.compiled!.conditions = { ...plan.compiled!.conditions!, named: true };
    plan.compiled!.source_text = "وزارة الصحة السعودية";
    plan.stages[0].engine = {
      endpoint_id: "x.search",
      params: { query: "وزارة الصحة السعودية" },
      cursor_param: null,
      map_code: "return [];",
      map_file_id: "page",
      parent_binding: null,
    };

    const pub = customerPlanView(plan);
    expect(pub.request_parts_ar).toContain("وزارة الصحة السعودية");
  });

  it("preserves safe OWN_SOURCE_LABELS from llm.request_parts_ar", () => {
    const plan = baseLlmPlan();
    (plan.compiled!.llm as unknown as { request_parts_ar?: string[] }).request_parts_ar = ["خرائط جوجل"];
    const pub = customerPlanView(plan);
    expect(pub.request_parts_ar).toContain("خرائط جوجل");
  });
});

describe("D-0509 FIX B: unscoped period/language/place chips come solely from conditionLayoutOf(plan).shared", () => {
  function twoStagePlan(opts: {
    postsFilters: PricedStage["filters"];
    commentsFilters: PricedStage["filters"];
    postsConstraints: NonNullable<NonNullable<PricedPlan["compiled"]>["constraints"]>[string];
    commentsConstraints: NonNullable<NonNullable<PricedPlan["compiled"]>["constraints"]>[string];
    commentsDeliver?: boolean;
  }): PricedPlan {
    const plan = baseLlmPlan();
    const posts: PricedStage = {
      ...plan.stages[0],
      key: "posts",
      unit_noun_ar: "منشورات",
      deliver: true,
      parent_key: null,
      filters: opts.postsFilters,
    } as unknown as PricedStage;
    const comments: PricedStage = {
      ...plan.stages[0],
      key: "comments",
      unit_noun_ar: "تعليقات",
      deliver: opts.commentsDeliver ?? true,
      parent_key: null,
      filters: opts.commentsFilters,
    } as unknown as PricedStage;
    plan.stages = [posts, comments];
    plan.compiled!.constraints = {
      posts: opts.postsConstraints,
      comments: opts.commentsConstraints,
    };
    plan.compiled!.llm!.steps = [
      { ...plan.compiled!.llm!.steps[0], key: "posts", exclude: [], period: null, language: null, country: null },
      { ...plan.compiled!.llm!.steps[0], key: "comments", exclude: [], period: null, language: null, country: null },
    ];
    return plan;
  }

  it("full/absent: full 7-day period on posts and absent on comments -> NO bare «آخر ٧ يومًا» chip; scoped note stays", () => {
    const plan = twoStagePlan({
      postsFilters: [{ kind: "period", field: "posted_at", days: 7, level: "full" }],
      commentsFilters: [],
      postsConstraints: [{ kind: "period", value: { days: 7 }, level: "full", recipes: 1 }],
      commentsConstraints: [],
    });
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    expect(pub.request_parts_ar).not.toContain("آخر ٧ يومًا");
    expect((pub.notes_ar ?? []).some((n) => n.includes("٧"))).toBe(true);
  });

  it("full/full differing values: Arabic on posts and English on comments -> NO bare language chip; scoped notes stay", () => {
    const plan = twoStagePlan({
      postsFilters: [{ kind: "language", field: "lang", lang: "ar", level: "full" }],
      commentsFilters: [{ kind: "language", field: "lang", lang: "en", level: "full" }],
      postsConstraints: [{ kind: "language", value: "ar", level: "full", recipes: 1 }],
      commentsConstraints: [{ kind: "language", value: "en", level: "full", recipes: 1 }],
    });
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    expect(pub.request_parts_ar).not.toContain("العربية");
    expect(pub.request_parts_ar).not.toContain("الإنجليزية");
    expect((pub.notes_ar ?? []).some((n) => n.includes("العربية"))).toBe(true);
    expect((pub.notes_ar ?? []).some((n) => n.includes("الإنجليزية"))).toBe(true);
  });

  it("helper-only restriction: place filter on undelivered helper stage only -> NO bare place chip", () => {
    const plan = twoStagePlan({
      postsFilters: [],
      commentsFilters: [{ kind: "place", field: "country", values: ["مصر"], level: "full" }],
      postsConstraints: [],
      commentsConstraints: [{ kind: "place", value: ["مصر"], level: "full", recipes: 1 }],
      commentsDeliver: false,
    });
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    expect(pub.request_parts_ar).not.toContain("مصر");
  });

  it("fully shared positive control: same period, language, and place on every delivered stage -> bare chips shown", () => {
    const plan = twoStagePlan({
      postsFilters: [
        { kind: "period", field: "posted_at", days: 7, level: "full" },
        { kind: "language", field: "lang", lang: "ar", level: "full" },
        { kind: "place", field: "country", values: ["مصر"], level: "full" },
      ],
      commentsFilters: [
        { kind: "period", field: "posted_at", days: 7, level: "full" },
        { kind: "language", field: "lang", lang: "ar", level: "full" },
        { kind: "place", field: "country", values: ["مصر"], level: "full" },
      ],
      postsConstraints: [
        { kind: "period", value: { days: 7 }, level: "full", recipes: 1 },
        { kind: "language", value: "ar", level: "full", recipes: 1 },
        { kind: "place", value: ["مصر"], level: "full", recipes: 1 },
      ],
      commentsConstraints: [
        { kind: "period", value: { days: 7 }, level: "full", recipes: 1 },
        { kind: "language", value: "ar", level: "full", recipes: 1 },
        { kind: "place", value: ["مصر"], level: "full", recipes: 1 },
      ],
    });
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    expect(pub.request_parts_ar).toContain("العربية");
    expect(pub.request_parts_ar).toContain("آخر ٧ يومًا");
    expect(pub.request_parts_ar).toContain("مصر");
  });
});

describe("D-0509 counter-cases: legacy cards and role/platform chips unchanged", () => {
  it("legacy non-llm plan preserves compiled.llm-less request_parts_ar fallback", () => {
    const legacy: PricedPlan = {
      summary_ar: "١٠ منشورات",
      notes_ar: [],
      stages: [
        {
          ...baseLlmPlan().stages[0],
          filters: [{ kind: "language", field: "lang", lang: "ar", level: "full" }],
        } as unknown as PricedStage,
      ],
      price: baseLlmPlan().price,
    };
    const pub = customerPlanView(legacy);
    expect(pub.request_parts_ar).toBeUndefined();
  });

  it("keeps platform and role chips on model-first cards", () => {
    const plan = baseLlmPlan();
    plan.stages[0].role_preference = { role: "manager" };
    const pub = customerPlanView(plan);
    expect(pub.request_parts_ar).toContain("إكس");
    expect(pub.request_parts_ar).toContain("مديرون");
  });
});

describe("D-0510 P0: neutralHeadlineAr per-noun counts and 1b scoped period noun", () => {
  function multiStageHeadlinePlan(stages: Array<{ key: string; noun: string; rows: number; deliver: boolean }>): PricedPlan {
    const plan = baseLlmPlan();
    plan.stages = stages.map((st, idx) => ({
      ...plan.stages[0],
      key: st.key,
      title_ar: st.noun,
      unit_noun_ar: st.noun,
      planned_rows: st.rows,
      expected_rows: st.rows,
      deliver: st.deliver,
      parent_key: idx === 0 ? null : stages[0].key,
      filters: [],
    })) as unknown as PricedStage[];
    plan.compiled!.constraints = Object.fromEntries(stages.map((st) => [st.key, []]));
    plan.compiled!.llm!.steps = stages.map((st) => ({
      ...plan.compiled!.llm!.steps[0],
      key: st.key,
      exclude: [],
      period: null,
      language: null,
      country: null,
    }));
    return plan;
  }

  it("10 tweets + 50 comments -> «جمع ١٠ تغريدات و٥٠ تعليقًا» and seal issues []", () => {
    const plan = multiStageHeadlinePlan([
      { key: "tweets", noun: "تغريدات", rows: 10, deliver: true },
      { key: "comments", noun: "تعليقات", rows: 50, deliver: true },
    ]);
    expect(neutralHeadlineAr(plan)).toBe("جمع ١٠ تغريدات و٥٠ تعليقًا");
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    expect(sealed.plan.summary_ar).toBe("جمع ١٠ تغريدات و٥٠ تعليقًا");
  });

  it("two delivered stages with the same noun -> summed, seal issues []", () => {
    const plan = multiStageHeadlinePlan([
      { key: "tweets_1", noun: "تغريدات", rows: 10, deliver: true },
      { key: "tweets_2", noun: "تغريدات", rows: 25, deliver: true },
    ]);
    expect(neutralHeadlineAr(plan)).toBe("جمع ٣٥ تغريدة");
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    expect(sealed.plan.summary_ar).toBe("جمع ٣٥ تغريدة");
  });

  it("one stage -> byte-identical to single-noun count, seal issues []", () => {
    const plan = multiStageHeadlinePlan([{ key: "tweets", noun: "تغريدات", rows: 10, deliver: true }]);
    expect(neutralHeadlineAr(plan)).toBe("جمع ١٠ تغريدات");
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    expect(sealed.plan.summary_ar).toBe("جمع ١٠ تغريدات");
  });

  it("helper (non-delivered) stages are not counted in headline, seal issues []", () => {
    const plan = multiStageHeadlinePlan([
      { key: "companies", noun: "شركات", rows: 5, deliver: false },
      { key: "tweets", noun: "تغريدات", rows: 10, deliver: true },
      { key: "comments", noun: "تعليقات", rows: 50, deliver: true },
    ]);
    expect(neutralHeadlineAr(plan)).toBe("جمع ١٠ تغريدات و٥٠ تعليقًا");
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
  });

  it("1b: scoped period line reads «…ما لا يطابق الفترة الزمنية من … إلى …» and not «هذا الشرط»", () => {
    const plan = baseLlmPlan();
    const posts: PricedStage = {
      ...plan.stages[0],
      key: "posts",
      unit_noun_ar: "تغريدات",
      deliver: true,
      parent_key: null,
      filters: [{ kind: "period", field: "posted_at", from: "2026-12-04", to: "2026-12-06", level: "full" }],
    } as unknown as PricedStage;
    const comments: PricedStage = {
      ...plan.stages[0],
      key: "comments",
      unit_noun_ar: "تعليقات",
      deliver: true,
      parent_key: "posts",
      filters: [],
    } as unknown as PricedStage;
    plan.stages = [posts, comments];
    plan.compiled!.constraints = {
      posts: [{ kind: "period", value: { from: "2026-12-04", to: "2026-12-06" }, level: "full", recipes: 1 }],
      comments: [],
    };
    plan.compiled!.llm!.steps = [
      { ...plan.compiled!.llm!.steps[0], key: "posts", exclude: [], period: { from: "2026-12-04", to: "2026-12-06" }, language: null, country: null },
      { ...plan.compiled!.llm!.steps[0], key: "comments", exclude: [], period: null, language: null, country: null },
    ];
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    const scopedNote = (sealed.plan.notes_ar ?? []).find((n) => n.includes("نستبعد ما لا يطابق"));
    expect(scopedNote).toBeDefined();
    expect(scopedNote).toContain("ما لا يطابق الفترة الزمنية من ٢٠٢٦-١٢-٠٤ إلى ٢٠٢٦-١٢-٠٦");
    expect(scopedNote).not.toContain("هذا الشرط");
  });
});
