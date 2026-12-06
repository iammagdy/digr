import { describe, expect, it, vi } from "vitest";
const mockRun = vi.hoisted(() => ({ plan: null as any }));
vi.mock("../agent/src/llmPlanner/run", async (orig) => {
  const real = await orig<typeof import("../agent/src/llmPlanner/run")>();
  return { ...real, llmPlannerOn: () => true, runLlmPlanning: async () => ({ kind: "plan", plan: mockRun.plan, understanding: null, costUsd: 0.001, asked: 0 }) };
});
import { readFileSync } from "node:fs";
import path from "node:path";
import { cardParityIssues, neutralModelFirstCard, sealCardParity } from "../src/lib/agentMission/cardParity";
import { COPY } from "../src/lib/agentMission/gapLines";
import { assumptionLinesOf, customerPlanView, type PricedPlan } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs } from "../src/lib/agentMission/plan";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runPlanning } from "../agent/src/runMission";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

const stage = (key: string, parent_key: string | null, filters: any[] = [], extra: Record<string, unknown> = {}): any => ({
  key,
  parent_key,
  title_ar: "تغريدات",
  unit_noun_ar: "تغريدة",
  endpoint_id: "synthetic.posts",
  planned_rows: 10,
  expected_rows: 10,
  measured_cost_per_row_usd: 0.01,
  deliver: true,
  yield_share: 1,
  review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }],
  sample_rows: [],
  filters,
  ...extra,
});

const llmPlan = (stages: any[], extra: Record<string, unknown> = {}): PricedPlan =>
  ({
    summary_ar: "ملخص النموذج",
    stages,
    price: priceMissionByCode(stagePriceInputs(stages)),
    compiled: {
      by: "compiler",
      platform: "x",
      platform_ar: "إكس",
      promises: {},
      conditions: { named: false, period: false, language: false, country: false, topic: false },
      llm: {
        understanding_ar: "فهم النموذج",
        steps: [
          {
            key: stages[0].key,
            platform: "x",
            capability: "x.posts.search",
            source: null,
            topic: "العقارات",
            period: null,
            terms: ["عقارات"],
          },
        ],
      },
      ...((extra.compiled as any) ?? {}),
    },
    ...extra,
  }) as PricedPlan;

describe("D-8: cardParity gate, 3 publish sites, static guard, C1, C3, M1d", () => {
  it("T1d: matching filter on wrong stage or wrong value triggers (b) issue; fix pass removes unbacked English line", () => {
    const s1 = stage("s1", null, [{ kind: "language", lang: "ar", level: "full" }]);
    const s2 = stage("s2", null, []);
    const pWrongStage = llmPlan([s1, s2], {
      compiled: {
        by: "compiler",
        platform: "x",
        promises: {},
        constraints: { s2: [{ kind: "language", value: "ar", level: "full", recipes: 1 }] },
        llm: { understanding_ar: "u", steps: [{ key: "s1", platform: "x", capability: "x.s", source: null, topic: null, period: null, terms: [] }] },
      },
    });
    expect(cardParityIssues(pWrongStage)).toContain("missing_or_mismatched_filter:s2:language");

    const pWrongVal = llmPlan([s1], {
      compiled: {
        by: "compiler",
        platform: "x",
        promises: {},
        constraints: { s1: [{ kind: "language", value: "en", level: "full", recipes: 1 }] },
        llm: { understanding_ar: "u", steps: [{ key: "s1", platform: "x", capability: "x.s", source: null, topic: null, period: null, terms: [], language: "en" }] },
      },
    });
    expect(cardParityIssues(pWrongVal)).toContain("missing_or_mismatched_filter:s1:language");
    expect(assumptionLinesOf(pWrongVal).some((l) => l.includes("الإنجليزية"))).toBe(false);
  });

  it("T1e & C3: mixed full + none constraints keep full condition line, add gap line, keep price/count", () => {
    const s1 = stage("s1", null, [{ kind: "exclude_replies", field: "is_reply", level: "full" }]);
    const plan = llmPlan([s1], {
      compiled: {
        by: "compiler",
        platform: "x",
        platform_ar: "إكس",
        promises: {},
        conditions: { named: false, period: false, language: false, country: false, topic: false },
        constraints: {
          s1: [
            { kind: "exclude_replies", value: true, level: "full", recipes: 1 },
            { kind: "place", value: ["EG"], level: "none", recipes: 1 },
          ],
        },
        llm: {
          understanding_ar: "u",
          steps: [{ key: "s1", platform: "x", capability: "x.s", source: null, topic: "العقارات", period: null, terms: [], exclude: ["replies"], country: "EG" }],
        },
      },
    });
    const sealed = sealCardParity(plan);
    expect(sealed.issues).toEqual([]);
    expect(sealed.plan.summary_ar).toBe("جمع ١٠ تغريدة عن العقارات");
    expect(sealed.plan.stages[0].title_ar).toBe("تغريدات");
    expect(customerPlanView(sealed.plan).stages[0].title_ar).toBe("جمع ١٠ تغريدة");
    expect(assumptionLinesOf(sealed.plan)).toContain("دون الردود.");
    expect(sealed.plan.notes_ar).toContain(COPY.GAP_NONE_COUNTRY);
    expect(sealed.plan.notes_ar?.some((n) => n === COPY.GAP_NONE_REPLIES)).toBe(false);
    expect(sealed.plan.price.reservePoints).toBe(plan.price.reservePoints);
  });

  it("C1: compiler-built plan (no compiled.llm) is byte-identical", () => {
    const s1 = stage("s1", null, [{ kind: "exclude_replies", field: "is_reply" }]);
    const compilerPlan: PricedPlan = {
      summary_ar: "خطة المترجم كما هي",
      stages: [s1],
      price: priceMissionByCode(stagePriceInputs([s1])),
      compiled: { by: "compiler", platform: "x", promises: {} },
    };
    const before = JSON.stringify(compilerPlan);
    expect(neutralModelFirstCard(compilerPlan)).toBe(compilerPlan);
    const sealed = sealCardParity(compilerPlan);
    expect(JSON.stringify(sealed.plan)).toBe(before);
    expect(sealed.issues).toEqual([]);
  });

  it("M1d: card_audit skipped/unverified removes model_assumptions_ar lines from assumptions_ar", () => {
    const s1 = stage("s1", null, []);
    const plan = llmPlan([s1], {
      assumptions_ar: ["افتراض كود", "افتراض نموذج غير مدقق"],
      model_assumptions_ar: ["افتراض نموذج غير مدقق"],
      card_audit: "skipped",
      compiled: {
        by: "compiler",
        platform: "x",
        promises: {},
        constraints: { s1: [] },
        llm: { understanding_ar: "u", steps: [{ key: "s1", platform: "x", capability: "x.s", source: null, topic: "العقارات", period: null, terms: [] }] },
      },
    });
    const sealed = sealCardParity(plan);
    expect(sealed.plan.assumptions_ar).toEqual(["افتراض كود"]);
  });

  it("T1g: static guard — every status: plan_ready write in runMission.ts is preceded by sealCardParity(plan)", () => {
    const src = readFileSync(path.join(process.cwd(), "agent/src/runMission.ts"), "utf8");
    const matches = [...src.matchAll(/status:\s*"plan_ready"/g)];
    expect(matches).toHaveLength(3);
    for (const m of matches) {
      const idx = m.index!;
      const window = src.slice(Math.max(0, idx - 1000), idx);
      expect(window).toContain("sealCardParity(plan)");
    }
  });

  it("T1f: unfixable model-first plan fails closed in runPlanning (unserved, card_parity_blocked, no plan_ready)", async () => {
    const catalog = loadTregCatalog();
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({ id: "msn_t1f", user_id: USER_ID, status: "planning", request_text: "اجمع لي ١٠ تغريدات" });
    store.missions.set(m.id, m);

    const s1 = stage("s1", null, []);
    const badPlan = llmPlan([s1], {
      compiled: {
        by: "compiler",
        platform: "x",
        promises: {},
        constraints: { s1: [{ kind: "exclude_replies", value: true, level: "full", recipes: 1 }] }, // no matching filter on s1!
        llm: { understanding_ar: "u", steps: [{ key: "s1", platform: "x", capability: "x.s", source: null, topic: "العقارات", period: null, terms: [], exclude: ["replies"] }] },
      },
    });

    mockRun.plan = badPlan;

    await runPlanning(
      {
        store,
        client: money.client,
        catalog,
        driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
        plannerModel: (async () => null) as never,
        recorder: rec.recorder,
        commit: rec.commit,
        call: (async () => ({ rows: [] })) as never,
        models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
        resolveAccess: async () => NOT_ADMIN,
        notify: async () => undefined,
        log: () => undefined,
      } as never,
      m,
    );
    const after = store.missions.get(m.id)!;
    expect(after.status, String(after.error)).toBe("unserved");
    expect(store.events.some((e) => ((e.counts as Record<string, number> | null)?.card_parity_blocked ?? 0) > 0)).toBe(true);
  });
});
