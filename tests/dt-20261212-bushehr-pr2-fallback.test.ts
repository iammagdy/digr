import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import {
  planWithLlm,
  priceStageForOption,
  ZERO_MATCH_STEP_AR,
  type LlmPlannerDeps,
} from "../agent/src/llmPlanner/planner";

const catalog = loadTregCatalog();
const X_ENDPOINT = "anyapi.x.search.posts";
const STEM_AR = "سلّمني الموجود فقط";

type ScenarioCase =
  | "mixed-weak"
  | "mixed-healthy"
  | "unjudged-variant"
  | "duplicate"
  | "cap-readable"
  | "not-scarce-12"
  | "not-scarce-50"
  | "all-zero";

interface ScenarioOpts {
  priorScout?: any;
  renamed?: boolean;
  stampModelStem?: boolean;
  exhaustedScouting?: boolean;
}

const makeRow = (id = "1", text = "الأحداث في الكويت اليوم") => ({
  id,
  text,
  url: `https://x.com/example/status/${id}`,
});

async function runScenario(kind: ScenarioCase, opts: ScenarioOpts = {}) {
  const { priorScout, renamed = false, stampModelStem = false } = opts;
  const pages = new Map<string, unknown>();
  const isMixed = kind === "mixed-weak" || kind === "mixed-healthy";
  const isWeakA = kind === "mixed-weak";
  const probes: Array<Record<string, unknown>> = [];
  let currentQuery = "";
  let scoutFacts: any = null;
  let judgeCalls = 0;

  const baseStep = {
    key: renamed ? "posts" : "tweets",
    title_ar: "التغريدات",
    platform: "x",
    capability: "x.search.posts",
    parent: null,
    deliver: true,
    count: { total: 30 },
    topic: "بوشهر",
    search_terms: ["بوشهر"],
  };

  const words = isMixed
    ? "هات ٣ تغريدات عن بوشهر و٣٠ تغريدة عن قشم من إكس"
    : "هات ٣٠ تغريدة من إكس عن بوشهر";

  const requestPlan = isMixed
    ? {
        decision: "plan",
        understanding_ar: "تغريدات عن بوشهر وقشم.",
        ...(priorScout ? { accepts_available: true } : {}),
        steps: [
          { ...baseStep, count: { total: isWeakA ? 30 : 3 } },
          {
            ...baseStep,
            key: "qeshm",
            title_ar: "تغريدات عن قشم",
            topic: "قشم",
            search_terms: ["قشم"],
            count: { total: 30 },
          },
        ],
      }
    : {
        decision: "plan",
        understanding_ar: "تغريدات عن بوشهر.",
        ...(priorScout ? { accepts_available: true } : {}),
        steps: [
          {
            ...baseStep,
            count: {
              total:
                kind === "not-scarce-12" || kind === "not-scarce-50" ? 30 : 30,
            },
          },
        ],
      };

  const deps: LlmPlannerDeps = {
    catalog,
    access: null,
    today: "2026-12-12",
    model: async ({ tool, user }) => {
      if (tool.name === "scout_report") {
        scoutFacts = JSON.parse(user);
        if (stampModelStem) {
          return {
            input: {
              message_ar: "وجدنا جزءًا من المطلوب. كيف تحب نكمل؟",
              options: [
                { kind: "take_found", stem_ar: "سلّمني التغريدة الواحدة" },
                { kind: "platform_search", stem_ar: "وسّع البحث" },
              ],
            },
            costUsd: 0,
          };
        }
      }
      const answers: Record<string, unknown> = {
        request_plan: requestPlan,
        tool_choice: {
          options: [
            {
              endpoint_id: X_ENDPOINT,
              params: {
                query:
                  isMixed && user.includes('"key":"qeshm"') ? "قشم" : "بوشهر",
              },
              cursor_input: "cursor",
              more_params:
                kind === "unjudged-variant" ? [{ query: "مدينة بوشهر" }] : [],
            },
          ],
        },
        field_map: {
          fields: { id: ["id"], text: ["text"], link: ["url"] },
          extra: [],
        },
        judge_sample: {
          matching_indices: (() => {
            if (isMixed) {
              if (currentQuery === "قشم") return [];
              return isWeakA ? [0] : [0, 1, 2];
            }
            if (kind === "duplicate") return judgeCalls < 2 ? [0] : [];
            if (kind === "unjudged-variant") return judgeCalls === 0 ? [0] : [];
            if (kind === "cap-readable") return judgeCalls === 0 ? [0] : [];
            if (kind === "not-scarce-12") return judgeCalls === 0 ? [0, 1, 2] : []; // 3/20 = 0.15 >= 0.1 across 2 pages (20+20, 10 judged each)
            if (kind === "not-scarce-50") return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]; // 10/20 = 0.5 >= 0.1
            return [];
          })(),
        },
      };
      if (tool.name === "judge_sample") judgeCalls++;
      return tool.name in answers
        ? { input: answers[tool.name], costUsd: 0 }
        : null;
    },
    probe: async (_id, params) => {
      probes.push(params as Record<string, unknown>);
      currentQuery = String((params as Record<string, unknown>).query ?? "");
      const cursor = Number((params as Record<string, unknown>).cursor ?? 0);
      if (kind === "cap-readable" && cursor >= 5) {
        return { ok: false, refused: "over_budget" } as never;
      }
      const count =
        kind === "cap-readable"
          ? 1
          : kind === "not-scarce-12"
            ? 20
            : kind === "not-scarce-50"
              ? 20
              : isMixed || kind === "duplicate"
                ? 10
                : 1;
      const rows = Array.from({ length: count }, (_, i) => {
        const id = isMixed
          ? String(i + 1)
          : kind === "unjudged-variant" && currentQuery === "مدينة بوشهر"
            ? "2"
            : i === 0
              ? "1"
              : String(cursor * 10 + i + 1);
        return makeRow(id);
      });
      const body =
        kind === "cap-readable"
          ? { output: { data: { items: rows } } }
          : { data: rows };
      const callId = `call_${probes.length}`;
      pages.set(callId, body);
      const hasMore =
        kind === "cap-readable" ||
        kind === "not-scarce-12" ||
        kind === "not-scarce-50"
          ? true
          : kind === "duplicate"
            ? cursor < 3
            : false;
      const result = {
        ok: true,
        http_status: 200,
        call_id: callId,
        rows_in_page: count,
        has_more: hasMore,
        next_cursor: hasMore ? String(cursor + 1) : null,
        shape: null,
        first_rows: [],
        warnings: [],
        saved: callId,
      };
      Object.defineProperty(result, "charge_usd", { value: 0.0004 });
      return result as never;
    },
    readPage: async (id) => pages.get(id) ?? null,
  };

  const result = await planWithLlm(
    { words: [words], request: words, scoutAllowed: !priorScout && !opts.exhaustedScouting, priorScout },
    deps,
  );
  return { result, probes, facts: scoutFacts };
}

describe("DT-20261212 Bushehr PR-2 (D-0574 fallback)", () => {
  it("FB-1 (R3-MX-2): mixed weak A + zero B -> stem-only turn 1, turn 2 restores A only (77/89) and re-probes + discloses B", async () => {
    const t1 = await runScenario("mixed-weak");
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;

    const takeOpt = t1.facts?.widening_options?.find(
      (o: any) => o.kind === "take_found",
    );
    expect(t1.result.options_ar[0]).toBe(STEM_AR);
    expect(t1.result.options_ar[0]).not.toContain("نقطة");
    expect(takeOpt?.max_price_points).toBeNull();

    const t2 = await runScenario("mixed-weak", {
      priorScout: t1.result.scoutSnapshot,
    });
    expect(t2.result.kind).toBe("plan");
    if (t2.result.kind !== "plan") return;

    expect(t2.probes).toEqual([{ query: "قشم" }]);
    expect(
      t2.result.plan.stages.map((s) => [s.key, s.planned_rows]),
    ).toEqual([["tweets", 1]]);
    expect(t2.result.plan.price.maxChargePoints).toBe(77);
    expect(t2.result.plan.price.reservePoints).toBe(89);
    expect(t2.result.plan.unserved_steps).toEqual([
      expect.objectContaining({
        key: "qeshm",
        reason_ar: ZERO_MATCH_STEP_AR,
      }),
    ]);
  });

  it("FB-2 single part: unjudged alternate row excluded; stem-only option -> turn-2 card 1 row 77/89 with 0 probes", async () => {
    const t1 = await runScenario("unjudged-variant");
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;

    const takeOpt = t1.facts?.widening_options?.find(
      (o: any) => o.kind === "take_found",
    );
    expect(t1.result.options_ar[0]).toBe(STEM_AR);
    expect(takeOpt).toMatchObject({
      max_price_points: null,
      suffix_ar: "",
      label_ar: STEM_AR,
    });

    const t2 = await runScenario("unjudged-variant", {
      priorScout: t1.result.scoutSnapshot,
    });
    expect(t2.probes).toHaveLength(0);
    expect(t2.result).toMatchObject({
      kind: "plan",
      plan: {
        stages: [{ key: "tweets", planned_rows: 1 }],
        price: { maxChargePoints: 77, reservePoints: 89 },
      },
    });
  });

  it("FB-3 renamed key: step key posts instead of tweets does not restore -> >=1 fresh probe", async () => {
    const t1 = await runScenario("unjudged-variant");
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;

    const t2 = await runScenario("unjudged-variant", {
      priorScout: t1.result.scoutSnapshot,
      renamed: true,
    });
    expect(t2.probes.length).toBeGreaterThan(0);
    expect(t2.result).toMatchObject({
      kind: "plan",
      plan: { stages: [{ key: "posts" }] },
    });
  });

  it("FB-4 open cursor at cap (reachable fixture): take_found option is stem-only with no count or price", async () => {
    const cap = await runScenario("cap-readable");
    expect(cap.probes.map((p) => p.cursor ?? 0)).toEqual([
      0,
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
    expect(cap.result.kind).toBe("question");
    if (cap.result.kind !== "question") return;

    const takeOpt = cap.facts?.widening_options?.find(
      (o: any) => o.kind === "take_found",
    );
    expect(cap.result.options_ar[0]).toBe(STEM_AR);
    expect(cap.result.options_ar[0]).not.toContain("نقطة");
    expect(cap.result.options_ar[0]).not.toMatch(/[0-9٠-٩]/);
    expect(takeOpt).toMatchObject({
      max_price_points: null,
      suffix_ar: "",
      label_ar: STEM_AR,
    });
  });

  it("FB-5 model stem ignored: model take_found stem_ar is replaced by exact code stem", async () => {
    const t1 = await runScenario("unjudged-variant", {
      stampModelStem: true,
    });
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;
    expect(t1.result.options_ar[0]).toBe(STEM_AR);
  });

  it("FB-6 loops untouched: no diff hunk in :2120-2230 or :2285-2380 and :2453 unchanged vs origin/main", () => {
    const diff = execFileSync(
      "git",
      ["diff", "-U0", "origin/main", "--", "agent/src/llmPlanner/planner.ts"],
      { encoding: "utf8" },
    );
    const hunkStarts = [...diff.matchAll(/^@@ -(\d+)(?:,\d+)? \+/gm)].map((m) =>
      Number(m[1]),
    );
    for (const line of hunkStarts) {
      expect(line < 2120 || line > 2230).toBe(true);
      expect(line < 2285 || line > 2380).toBe(true);
      expect(line).not.toBe(2453);
    }
  });

  it("kept controls: duplicate 4x10 -> 1 row 83/95; mixed healthy -> A only; yield 0.12 & 0.5 -> card (no F4 question)", async () => {
    const dup = await runScenario("duplicate");
    expect(dup.result.kind).toBe("question");
    if (dup.result.kind === "question") {
      expect(dup.result.options_ar[0]).toBe(STEM_AR);
      const dup2 = await runScenario("duplicate", {
        priorScout: dup.result.scoutSnapshot,
      });
      expect(dup2.result).toMatchObject({
        kind: "plan",
        plan: {
          stages: [{ planned_rows: 1 }],
          price: { maxChargePoints: 83, reservePoints: 95 },
        },
      });
    }

    const healthy = await runScenario("mixed-healthy");
    expect(healthy.result.kind).toBe("plan");
    if (healthy.result.kind === "plan") {
      expect(
        healthy.result.plan.stages.map((s) => [s.key, s.planned_rows]),
      ).toEqual([["tweets", 3]]);
      expect(healthy.result.plan.unserved_steps).toEqual([
        expect.objectContaining({
          key: "qeshm",
          reason_ar: ZERO_MATCH_STEP_AR,
        }),
      ]);
    }

    const y12 = priceStageForOption({
      builtStep: {
        step: {
          key: "tweets",
          title_ar: "التغريدات",
          platform: "x",
          capability: "x.search.posts",
          parent: null,
          deliver: true,
          count: { total: 30, per_parent: null, all: false },
          topic: "بوشهر",
        source: null,
        search_terms: ["بوشهر"],
        period: null,
        },
        option: {
          endpoint: catalog.byId.get(X_ENDPOINT)!,
          params: { query: "بوشهر" },
          cursor: "cursor",
          parent: null,
          more: [],
          notCarried: [],
        },
        mapCode: "",
        columns: [],
        carryKeys: [],
        sampleRows: [],
        rowsPerPage: 20,
        callIds: ["c1"],
        hasMore: true,
        sampleExamined: 25,
        sampleMatching: 3,
      } as any,
      step: {
        key: "tweets",
        title_ar: "التغريدات",
        platform: "x",
        capability: "x.search.posts",
        parent: null,
        deliver: true,
        count: { total: 30, per_parent: null, all: false },
        topic: "بوشهر",
        source: null,
        search_terms: ["بوشهر"],
        period: null,
      },
      rows: 30,
      rowsPerPage: 20,
      catalog,
    });
    expect(y12).toMatchObject({ maxChargePoints: 139, reservePoints: 160 });

    const y50 = await runScenario("not-scarce-50");
    expect(y50.result).toMatchObject({ kind: "plan" });
    const y50Price = priceStageForOption({
      builtStep: {
        step: {
          key: "tweets",
          title_ar: "التغريدات",
          platform: "x",
          capability: "x.search.posts",
          parent: null,
          deliver: true,
          count: { total: 30, per_parent: null, all: false },
          topic: "بوشهر",
        source: null,
        search_terms: ["بوشهر"],
        period: null,
        },
        option: {
          endpoint: catalog.byId.get(X_ENDPOINT)!,
          params: { query: "بوشهر" },
          cursor: "cursor",
          parent: null,
          more: [],
          notCarried: [],
        },
        mapCode: "",
        columns: [],
        carryKeys: [],
        sampleRows: [],
        rowsPerPage: 20,
        callIds: ["c1"],
        hasMore: true,
        sampleExamined: 20,
        sampleMatching: 10,
      } as any,
      step: {
        key: "tweets",
        title_ar: "التغريدات",
        platform: "x",
        capability: "x.search.posts",
        parent: null,
        deliver: true,
        count: { total: 30, per_parent: null, all: false },
        topic: "بوشهر",
        source: null,
        search_terms: ["بوشهر"],
        period: null,
      },
      rows: 30,
      rowsPerPage: 20,
      catalog,
    });
    expect(y50Price).toMatchObject({ maxChargePoints: 88, reservePoints: 101 });
  });

  it("FB-8 (HoCR 827 P0-1): definite-zero request after scouting is exhausted -> cannot/no_step_served, no price, no hold", async () => {
    const first = await runScenario("all-zero");
    expect(first.result.kind).toBe("question");
    const next = await runScenario("all-zero", { exhaustedScouting: true });
    expect(next.result).toMatchObject({ kind: "cannot", detail: "no_step_served" });
    expect(next.result).not.toHaveProperty("plan");
  });
});
