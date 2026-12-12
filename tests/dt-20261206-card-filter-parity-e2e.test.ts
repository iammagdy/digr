import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ItemStore } from "../agent/src/items/itemStore";
import { ingestRows } from "../agent/src/items/ingest";
import { requestPartsAr } from "../agent/src/llmPlanner/planner";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { buildMissionFiles } from "../agent/src/workbook";
import { cardParityIssues, gapsOfConstraints, neutralModelFirstCard, sealCardParity } from "../src/lib/agentMission/cardParity";
import { runnableRecipesOf } from "../src/lib/agentMission/enforcement";
import { stageLabelOf } from "../src/lib/agentMission/gapLines";
import { type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { settlementCharge } from "../src/lib/agentMission/price";
import { compileStageConstraints } from "../src/lib/agentMission/stageConstraints";
import { fakeMoneyClient } from "./helpers/agentMoney";

const FIXTURE = JSON.parse(readFileSync("tests/fixtures/dt-20261206-card-filter-parity/plan.json", "utf8")) as {
  id: string;
  request_text: string;
  plan: PricedPlan;
  unit_price_points: number;
  reserved_points: number;
};

const START = Date.parse("2026-12-06T22:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});

function buildReplayPlan(excludeReplies: boolean): PricedPlan {
  const baseStage = FIXTURE.plan.stages[0];
  const sampleRows = baseStage.sample_rows ?? [];
  const primaryKeys = [...new Set(sampleRows.flatMap((r) => Object.keys(r)))];
  const stageObj = {
    ...baseStage,
    relevance: undefined,
    engine: {
      ...(baseStage.engine as unknown as Record<string, unknown>),
      mapped_keys: primaryKeys,
      alternatives: ((baseStage.engine as { alternatives?: Array<Record<string, unknown>> })?.alternatives ?? []).map((alt) => ({
        ...alt,
        mapped_keys: primaryKeys,
      })),
    },
  };
  const recipes = runnableRecipesOf(stageObj as unknown as Parameters<typeof runnableRecipesOf>[0]);
  const cc = compileStageConstraints(
    { period: { from: "2026-12-01", to: "2026-12-06" }, language: "ar", country: null, exclude: excludeReplies ? ["replies"] : [] },
    recipes,
    { columns: baseStage.columns, textColumns: ["text"], isChild: false, unitAr: "تغريدات" },
    primaryKeys,
  );
  const plan: PricedPlan = {
    ...FIXTURE.plan,
    stages: [{ ...stageObj, ...(cc.filters.length > 0 ? { filters: cc.filters } : {}) } as unknown as PricedStage],
    compiled: {
      by: "compiler",
      platform: "x",
      platform_ar: "إكس",
      promises: { [baseStage.key]: { type: "exact", n: 10 } },
      conditions: { named: false, topic: false, period: true, language: true, country: false, replies: excludeReplies, reposts: false },
      constraints: { [baseStage.key]: cc.constraints },
      llm: {
        understanding_ar: "جمع ١٠ تغريدات",
        request_parts_ar: ["إكس"],
        steps: [{
          key: baseStage.key,
          platform: "x",
          capability: "x.search.posts",
          source: null,
          topic: "شائعة",
          period: { from: "2026-12-01", to: "2026-12-06" },
          terms: ["شائعة"],
          language: "ar",
          country: null,
          exclude: excludeReplies ? ["replies"] : [],
        }],
      },
    } as PricedPlan["compiled"],
  };
  const sealed = sealCardParity(plan);
  expect(sealed.issues).toEqual([]);
  return sealed.plan;
}

function makeRows(prefix: string, total: number, replyIndices: number[]) {
  return Array.from({ length: total }, (_, i) => {
    const isReply = replyIndices.includes(i);
    // One reply with leading '@', one without '@'
    const text = isReply && i === replyIndices[0] ? `@user${i} رد تجريبي عربي ${prefix}${i}` : `منشور تجريبي عربي ${prefix}${i}`;
    return {
      id: `${prefix}_${i}`,
      text,
      author: `كاتب ${i}`,
      username: `user_${i}`,
      posted_at: "2026-12-04T10:00:00Z",
      link: `https://x.com/user_${i}/status/${prefix}_${i}`,
      likes: 10 + i,
      replies_count: 1,
      shares: 2,
      views: 100,
      language: "ar",
      x_author_followers: 500,
      x_quote_count: 0,
      x_bookmark_count: 0,
      x_is_reply: isReply,
      x_author_verified: false,
    };
  });
}

describe("DT-20261206-card-filter-parity replay from real mission plan.json (msn_9f1b1e1772e24a36ee1e)", () => {
  it("source exhausted: 10 page-1 rows (2 replies: one with @, one without @) -> 8 rows, 0 replies, 60 charged, 26 released", async () => {
    const plan = buildReplayPlan(true);
    const stage = plan.stages[0];
    const store = createMemoryStore();
    const m = newMission({ id: "msn_replay_exhausted", user_id: "u1", status: "executing", plan });
    store.missions.set(m.id, m);
    const itemStore = await ItemStore.open(store, m.id);
    const page1 = makeRows("p1", 10, [2, 7]);
    const res = await ingestRows({ items: itemStore, plan, addEvent: async () => undefined }, stage, page1, { raw: true, now: START, targetRows: 10 });
    const accepted = itemStore.acceptedRows(stage.key);
    expect(res.counts.accepted).toBe(8);
    expect(accepted).toHaveLength(8);
    expect(accepted.some((r) => r.x_is_reply === true)).toBe(false);

    const built = await buildMissionFiles(plan, { [stage.key]: accepted }, undefined, undefined, { now: START });
    expect(built.xlsx.byteLength).toBeGreaterThan(0);

    const money = fakeMoneyClient({ balance: 100 });
    const settle = settlementCharge({ deliveredUnits: accepted.length, unitPricePoints: FIXTURE.unit_price_points, reservedPoints: FIXTURE.reserved_points });
    expect(settle).toEqual({ chargedPoints: 60, releasedPoints: 26 });
    void money;
  });

  it("next page available: page 1 (8 normal + 2 replies) + page 2 (2 normal) -> 10 rows, 0 replies, 75 charged, 11 released", async () => {
    const plan = buildReplayPlan(true);
    const stage = plan.stages[0];
    const store = createMemoryStore();
    const m = newMission({ id: "msn_replay_page2", user_id: "u1", status: "executing", plan });
    store.missions.set(m.id, m);
    const itemStore = await ItemStore.open(store, m.id);

    const r1 = await ingestRows({ items: itemStore, plan, addEvent: async () => undefined }, stage, makeRows("p1", 10, [1, 5]), { raw: true, now: START, targetRows: 10 });
    expect(r1.counts.accepted).toBe(8);
    const r2 = await ingestRows({ items: itemStore, plan, addEvent: async () => undefined }, stage, makeRows("p2", 2, []), { raw: true, now: START, targetRows: 10 });
    expect(r2.counts.accepted).toBe(10);

    const allRows = itemStore.acceptedRows(stage.key);
    expect(allRows).toHaveLength(10);
    expect(allRows.some((r) => r.x_is_reply === true)).toBe(false);
    expect(settlementCharge({ deliveredUnits: allRows.length, unitPricePoints: FIXTURE.unit_price_points, reservedPoints: FIXTURE.reserved_points })).toEqual({ chargedPoints: 75, releasedPoints: 11 });
  });

  it("same request without «من غير ردود» -> 10 rows delivered, 2 replies kept, 75 charged", async () => {
    const plan = buildReplayPlan(false);
    const stage = plan.stages[0];
    const store = createMemoryStore();
    const m = newMission({ id: "msn_replay_with_replies", user_id: "u1", status: "executing", plan });
    store.missions.set(m.id, m);
    const itemStore = await ItemStore.open(store, m.id);

    const r1 = await ingestRows({ items: itemStore, plan, addEvent: async () => undefined }, stage, makeRows("p1", 10, [2, 7]), { raw: true, now: START, targetRows: 10 });
    const accepted = itemStore.acceptedRows(stage.key);
    expect(r1.counts.accepted).toBe(10);
    expect(accepted.filter((r) => r.x_is_reply === true)).toHaveLength(2);
    expect(settlementCharge({ deliveredUnits: accepted.length, unitPricePoints: FIXTURE.unit_price_points, reservedPoints: FIXTURE.reserved_points })).toEqual({ chargedPoints: 75, releasedPoints: 11 });
  });
});

describe("HoCR fix 2 (D-0502): public card uses code-owned fields only, never model assumptions or model topic prose", () => {
  it("strips model_assumptions_ar on clean, fixed, and skipped audit outcomes; keeps verified code-owned assumptions", () => {
    for (const outcome of ["clean", "fixed", "skipped", "unverified", undefined] as const) {
      const plan: PricedPlan = {
        ...buildReplayPlan(true),
        card_audit: outcome,
        assumptions_ar: ["النتائج باللغة الإنجليزية فقط", "دون الردود."],
        model_assumptions_ar: ["النتائج باللغة الإنجليزية فقط"],
      };
      const sealed = sealCardParity(plan);
      expect(sealed.issues).toEqual([]);
      expect(sealed.plan.assumptions_ar).not.toContain("النتائج باللغة الإنجليزية فقط");
      expect(sealed.plan.assumptions_ar).toContain("دون الردود.");
      expect(sealed.plan.model_assumptions_ar).toEqual([]);
    }
  });

  it("neutralModelFirstCard uses proper Arabic count agreement and does not mutate stage objects; requestPartsAr keeps platform, topic, and period", async () => {
    const { customerPlanView } = await import("../src/lib/agentMission/plan");
    const base = buildReplayPlan(true);
    const plan = neutralModelFirstCard(base);
    expect(plan.summary_ar).toBe("جمع ١٠ منشورات");
    expect(plan.summary_ar).not.toContain("شائعة");
    expect(plan.stages[0].card_title_ar).toBeUndefined();
    expect(customerPlanView(plan).stages[0].title_ar).toBe("جمع ١٠ منشورات");

    // 14 news items -> «جمع ١٤ خبرًا» (never «١٤ عناصر»)
    const newsPlan: PricedPlan = {
      ...plan,
      stages: [{ ...plan.stages[0], planned_rows: 14, unit_noun_ar: { singular: "خبر", dual: "خبران", dualGen: "خبرين", plural: "أخبار", tamyiz: "خبرًا", feminine: false } as unknown as PricedStage["unit_noun_ar"] }],
    };
    expect(customerPlanView(newsPlan).stages[0].title_ar).toBe("جمع ١٤ خبرًا");

    const parts = requestPartsAr([
      {
        key: "posts",
        title_ar: "تغريدات",
        platform: "x",
        capability: "x.search.posts",
        parent: null,
        deliver: true,
        count: { total: 10, per_parent: null, all: false },
        source: null,
        topic: "لقاح الإنفلونزا",
        search_terms: [],
        period: { from: "2026-12-01", to: "2026-12-06" },
      },
    ], ["لقاح الإنفلونزا"]);
    expect(parts[0]).toBe("إكس");
    expect(parts[1]).toBe("لقاح الإنفلونزا");
  });

  it("D-0506 P0-1 MUST-PASS: model writes «بدون ردود» into topic and title with exclude: [] -> claim appears NOWHERE in plan_public, edit.stages, or request_parts_ar", async () => {
    const { customerPlanView } = await import("../src/lib/agentMission/plan");
    const base = buildReplayPlan(false);
    const poisoned: PricedPlan = {
      ...base,
      stages: [
        {
          ...base.stages[0],
          title_ar: "تغريدات بدون ردود",
          card_title_ar: "تغريدات بدون ردود",
        } as unknown as PricedStage,
      ],
      compiled: {
        ...base.compiled!,
        llm: {
          ...base.compiled!.llm!,
          request_parts_ar: ["إكس", "موضوع بدون ردود"],
          steps: [
            {
              ...base.compiled!.llm!.steps[0],
              topic: "موضوع بدون ردود",
              exclude: [],
            },
          ],
        },
      } as PricedPlan["compiled"],
    };
    const sealed = sealCardParity(poisoned);
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain("بدون ردود");
    expect(serialized).not.toContain("دون الردود");
    expect(pub.request_parts_ar).toEqual(["إكس", "العربية", "١ ديسمبر ٢٠٢٦ – ٦ ديسمبر ٢٠٢٦"]);
    expect(pub.stages[0].title_ar).toBe("جمع ١٠ منشورات");
    expect(pub.edit.stages[0].title_ar).toBe("جمع ١٠ منشورات");
  });
});

describe("HoCR fix 3 (D-0502): per-stage scoped condition and gap lines when stages differ", () => {
  it("two-stage plan where posts is full and comments is partial for exclude_replies publishes with scoped lines, not unserved", () => {
    const base = buildReplayPlan(true);
    const postsStage = { ...base.stages[0], key: "posts", unit_noun_ar: "تغريدات", parent_key: null, filters: [{ kind: "exclude_replies", field: "x_is_reply", level: "full" }] } as unknown as PricedStage;
    const commentsStage: PricedStage = {
      ...base.stages[0],
      key: "comments",
      title_ar: "تعليقات",
      unit_noun_ar: "تعليقات",
      parent_key: "posts",
      filters: [{ kind: "exclude_replies", field: "text", level: "partial" }],
    } as unknown as PricedStage;

    const twoStage: PricedPlan = {
      ...base,
      assumptions_ar: ["دون الردود."],
      stages: [postsStage, commentsStage],
      compiled: {
        ...base.compiled!,
        promises: { posts: { type: "exact", n: 10 }, comments: { type: "exact", n: 10 } },
        constraints: {
          posts: [{ kind: "exclude_replies", value: true, level: "full", recipes: 1 }],
          comments: [{ kind: "exclude_replies", value: true, level: "partial", recipes: 1 }],
        },
        llm: {
          understanding_ar: "جمع تغريدات وتعليقات",
          request_parts_ar: ["إكس"],
          steps: [
            { key: "posts", platform: "x", capability: "x.search.posts", source: null, topic: null, period: null, terms: [], language: null, country: null, exclude: ["replies"] },
            { key: "comments", platform: "x", capability: "x.post.comments", source: null, topic: null, period: null, terms: [], language: null, country: null, exclude: ["replies"] },
          ],
        },
      } as PricedPlan["compiled"],
    };

    const gaps = gapsOfConstraints(twoStage.compiled!.constraints, twoStage.stages);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].stage_ar).toBe("مرحلة تعليقات");

    const sealed = sealCardParity(twoStage);
    expect(sealed.issues).toEqual([]);
    expect(cardParityIssues(sealed.plan)).toEqual([]);
    expect(sealed.plan.notes_ar?.some((l) => l.includes("في مرحلة تغريدات: نستبعد ما لا يطابق الردود"))).toBe(true);
    expect(sealed.plan.notes_ar?.some((l) => l.includes("في مرحلة تعليقات: نصفّي الردود"))).toBe(true);
  });

  it("stageLabelOf appends Arabic ordinals when two stages share the same unit", () => {
    const units = [
      { key: "s1", unit: "منشورات" },
      { key: "s2", unit: "منشورات" },
      { key: "s3", unit: "تعليقات" },
    ];
    expect(stageLabelOf("s1", units)).toBe("مرحلة منشورات الأولى");
    expect(stageLabelOf("s2", units)).toBe("مرحلة منشورات الثانية");
    expect(stageLabelOf("s3", units)).toBe("مرحلة تعليقات");
  });
});
