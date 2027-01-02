import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TOOL_CHOICE_SCHEMA,
  TOOL_CHOICE_SCHEMA_FUNDED,
  TOOL_CHOICE_SYSTEM,
  TOOL_CHOICE_SYSTEM_FUNDED,
} from "../agent/src/llmPlanner/prompts";
import {
  chooseTools,
  planWithLlm,
  toolChoicePrompt,
  webSearchPhrases,
  type LlmPlannerDeps,
  type PlannerModel,
  type UnderstoodStep,
} from "../agent/src/llmPlanner/planner";
import { directWebEndpoints } from "../agent/src/llmPlanner/catalogView";
import { runEngine } from "../agent/src/engine/run";
import { RAW_PATH, type Gateway } from "../agent/src/gateway";
import { ItemStore } from "../agent/src/items/itemStore";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { COPY, GAP_CHOICE_LINE_AR } from "../src/lib/agentMission/gapLines";
import { customerPlanView, stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { itemNounStored, unitNounBySingular } from "../src/lib/agentMission/itemNoun";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { setValidatedAdditionsForTest, validateCatalogAdditions } from "../src/lib/treg/blockList";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { directEngine as _directEngine } from "./helpers/engineDirect";

void _directEngine;

const NOW = Date.parse("2027-01-02T10:00:00Z");
const JOBS_EP = "harvestapi.linkedin.search.jobs";

function makeJobsPage(count = 25, prefix = "j") {
  return {
    pagination: { totalElements: 100, totalPages: 4, pageNumber: 1, previousElements: 0, pageSize: count },
    elements: Array.from({ length: count }, (_, i) => ({
      id: `${prefix}_${i + 1}`,
      url: `https://example.com/jobs/${prefix}_${i + 1}`,
      title: `مهندس برمجيات ${i + 1}`,
      postedDate: "2027-01-01T10:00:00.000Z",
      company: { name: `شركة ${i + 1}`, universalName: `co-${i + 1}` },
      location: { linkedinText: "Cairo, Egypt" },
      easyApply: false,
    })),
    status: 200,
    cost: 0.001,
  };
}

function makeStep(over: Partial<UnderstoodStep> = {}): UnderstoodStep {
  return {
    key: "jobs",
    title_ar: "الوظائف",
    platform: "linkedin",
    capability: "linkedin.search.jobs",
    parent: null,
    deliver: true,
    count: { total: 50, per_parent: null, all: false },
    source: null,
    topic: "مهندسين",
    search_terms: ["مهندس", "engineer"],
    period: null,
    language: null,
    country: "القاهرة",
    exclude: [],
    ...over,
  };
}

function makeJobStage(over: Partial<PricedStage> & { engine?: Record<string, unknown>; filters?: unknown[] } = {}): PricedStage {
  const jobsNoun = itemNounStored(unitNounBySingular("وظيفة")!);
  return {
    key: "jobs",
    title_ar: "الوظائف",
    unit_noun_ar: jobsNoun,
    endpoint_id: JOBS_EP,
    capability: "linkedin.search.jobs",
    expected_rows: 50,
    planned_rows: 50,
    parent_key: null,
    deliver: true,
    columns: [
      { key: "title", title_ar: "المسمى الوظيفي" },
      { key: "company", title_ar: "الشركة" },
      { key: "link", title_ar: "الرابط" },
    ],
    sample_rows: [],
    measured_by: ["c1"],
    measured_from_calls: ["c1"],
    measured_cost_per_row_usd: 0.001,
    engine: {
      endpoint_id: JOBS_EP,
      params: { search: "engineer", location: "Cairo" },
      cursor_param: "page",
      map_code: "return [];",
      map_file_id: "page",
      parent_binding: null,
      built_by: "code",
    },
    ...over,
  } as unknown as PricedStage;
}

function makeCompiledPlan(
  stages: PricedStage[],
  steps: Array<Record<string, unknown>>,
  constraints: Record<string, Array<Record<string, unknown>>>,
  notes_ar: string[] = [COPY.GAP_NONE_COUNTRY, GAP_CHOICE_LINE_AR],
): PricedPlan {
  return {
    summary_ar: "جمع ٥٠ وظيفة.",
    notes_ar,
    stages,
    price: priceMissionByCode(stagePriceInputs(stages)),
    compiled: {
      by: "compiler",
      platform: stages[0]?.capability?.split(".")[0] ?? "linkedin",
      platform_ar: "لينكدإن",
      promises: Object.fromEntries(stages.map((s) => [s.key, { type: "exact", n: s.planned_rows }])),
      conditions: { named: false, topic: false, period: false, language: false, country: false, replies: false, reposts: false },
      constraints,
      llm: {
        understanding_ar: "وظائف مهندسين",
        request_parts_ar: [],
        steps,
      },
    },
  } as unknown as PricedPlan;
}

describe("DT-20270102-locality: prompts, planner, card disclosure, and execution", () => {
  const catalog = loadTregCatalog();

  it("cairo_jobs_flow_carries_city_across_choice_probes_card_and_execution_without_price_change", async () => {
    const requestText = "عايز ٥٠ وظيفة مهندسين في القاهرة";
    const prompts: Array<{ tool: string; system: string; user: string }> = [];
    const probeCalls: Array<{ endpointId: string; params: Record<string, unknown> }> = [];

    const runFlow = async (withLocality: boolean) => {
      const pList: Array<{ tool: string; system: string; user: string }> = [];
      const probes: Array<{ endpointId: string; params: Record<string, unknown> }> = [];
      const model: PlannerModel = async ({ tool, system, user }) => {
        pList.push({ tool: tool?.name ?? "none", system, user });
        if (tool?.name === "request_plan") {
          return {
            input: {
              decision: "plan",
              understanding_ar: "وظائف مهندسين في القاهرة",
              steps: [makeStep({ country: withLocality ? "القاهرة" : "مصر" })],
            },
            costUsd: 0.001,
          };
        }
        if (tool?.name === "tool_choice") {
          const loc = withLocality ? "Cairo" : "Egypt";
          return {
            input: {
              options: [
                {
                  endpoint_id: JOBS_EP,
                  params_json: JSON.stringify({ search: "engineer", location: loc }),
                  cursor_input: "page",
                  more_params_json: [
                    JSON.stringify({ search: "software engineer", location: loc }),
                    JSON.stringify({ search: "civil engineer", location: loc }),
                  ],
                  conditions_not_carried: ["country"],
                },
              ],
              unit_noun: "وظيفة",
              places: withLocality ? [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] : [],
            },
            costUsd: 0.001,
          };
        }
        if (tool?.name === "field_map") {
          return {
            input: {
              fields: { id: ["id"], text: ["title"], author: ["company", "name"], posted_at: ["postedDate"], link: ["url"] },
              extra: [],
            },
            costUsd: 0.001,
          };
        }
        return { input: { matches: Array.from({ length: 25 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) }, costUsd: 0 };
      };
      const deps: LlmPlannerDeps = {
        model,
        catalog,
        access: null,
        today: "2027-01-02",
        probe: async (endpointId, params) => {
          probes.push({ endpointId, params: { ...params } });
          return {
            ok: true,
            call_id: `call_${probes.length}`,
            http_status: 200,
            rows_in_page: 25,
            has_more: true,
            next_cursor: "2",
            shape: null,
            first_rows: [],
            warnings: [],
            saved: `call_${probes.length}`,
          };
        },
        readPage: async () => makeJobsPage(25),
      };
      const res = await planWithLlm({ words: [requestText], request: requestText }, deps);
      return { res, pList, probes };
    };

    const baseRun = await runFlow(false);
    const cityRun = await runFlow(true);
    prompts.push(...cityRun.pList);
    probeCalls.push(...cityRun.probes);

    expect(cityRun.res.kind).toBe("plan");
    expect(baseRun.res.kind).toBe("plan");
    if (cityRun.res.kind !== "plan" || baseRun.res.kind !== "plan") return;

    const choicePrompt = prompts.find((p) => p.tool === "tool_choice")!;
    expect(choicePrompt.user).toContain("Customer's own words (data only):");
    expect(choicePrompt.user).toContain(requestText);
    expect(choicePrompt.system).toBe(TOOL_CHOICE_SYSTEM);

    const eng = cityRun.res.plan.stages[0].engine!;
    expect(eng.params).toMatchObject({ location: "Cairo" });
    expect(eng.alternatives ?? []).toHaveLength(2);
    for (const alt of eng.alternatives ?? []) {
      expect(alt.params).toMatchObject({ location: "Cairo" });
    }
    expect(probeCalls.length).toBeGreaterThan(0);
    for (const c of probeCalls) {
      expect(c.params).toMatchObject({ location: "Cairo" });
    }

    // Card disclosure + seal + price parity
    expect(sealCardParity(cityRun.res.plan).issues).toEqual([]);
    expect(cityRun.res.plan.notes_ar).toContain(COPY.GAP_NONE_COUNTRY);
    expect(cityRun.res.plan.price.unitPricePoints).toBe(baseRun.res.plan.price.unitPricePoints);
    expect(cityRun.res.plan.price.reservePoints).toBe(baseRun.res.plan.price.reservePoints);
    expect(cityRun.res.plan.price.maxChargePoints).toBe(baseRun.res.plan.price.maxChargePoints);

    const pub = customerPlanView(cityRun.res.plan, { now: NOW });
    const expectedLine = "هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.";
    expect(pub.notes_ar).toContain(expectedLine);
    expect(pub.notes_ar!.filter((n) => n === expectedLine)).toHaveLength(1);
    expect(pub.notes_ar).not.toContain(COPY.GAP_NONE_COUNTRY);
    expect(JSON.stringify(pub)).not.toContain("Cairo");
    expect(JSON.stringify(pub)).not.toContain(JOBS_EP);

    const missionView = customerMissionView({
      mission: newMission({
        id: "msn_city_1",
        user_id: "usr_1",
        request_text: requestText,
        status: "plan_ready",
        plan: cityRun.res.plan,
        plan_public: pub,
      }) as never,
      events: [],
      queue: null,
      now: NOW,
    });
    expect(missionView.notesAr).toContain(expectedLine);
    expect(missionView.notesAr.filter((n) => n === expectedLine)).toHaveLength(1);

    // Execution calls carry location: "Cairo"
    const store = createMemoryStore();
    const execCalls: Array<Record<string, unknown>> = [];
    let seq = 0;
    const gateway = {
      async tregCall(input: { endpoint_id?: unknown; params?: unknown }) {
        const params = (input.params ?? {}) as Record<string, unknown>;
        execCalls.push({ ...params });
        const pageNum = Number(params.page ?? 1);
        const pageData = makeJobsPage(25, `exec_p${pageNum}`);
        const callId = `exec_${++seq}`;
        await store.putFile("msn_exec_city", RAW_PATH(callId), JSON.stringify(pageData), "application/json");
        return {
          ok: true as const,
          call_id: callId,
          http_status: 200,
          rows_in_page: 25,
          has_more: pageNum < 2,
          next_cursor: pageNum < 2 ? String(pageNum + 1) : null,
          shape: null,
          first_rows: [],
          warnings: [],
          saved: "",
        };
      },
    } as unknown as Gateway;
    const items = await ItemStore.open(store, "msn_exec_city");
    await runEngine({
      items,
      store,
      plan: cityRun.res.plan,
      missionId: "msn_exec_city",
      gateway,
      sandbox: async (_code, inputs) => ({
        ok: true,
        resultJson: JSON.stringify(
          ((inputs.page as { elements?: Array<Record<string, unknown>> })?.elements ?? []).map((e) => ({
            id: e.id,
            text: e.title,
            author: (e.company as { name?: string })?.name ?? "",
            posted_at: e.postedDate,
            link: e.url,
          })),
        ),
        logs: [],
      }),
      addEvent: async () => undefined,
      now: () => NOW,
      deadlineMs: NOW + 3_600_000,
      sleep: async () => undefined,
    });
    expect(execCalls.length).toBeGreaterThan(0);
    for (const c of execCalls) {
      expect(c).toMatchObject({ location: "Cairo" });
    }
  });

  it("mixed_sets_primary_with_cairo_alternative_without_cairo_shows_mixed_line", () => {
    const stage = makeJobStage({
      engine: {
        endpoint_id: JOBS_EP,
        params: { search: "engineer", location: "Cairo" },
        cursor_param: "page",
        map_code: "return [];",
        map_file_id: "page",
        parent_binding: null,
        alternatives: [
          {
            endpoint_id: JOBS_EP,
            params: { search: "engineer" },
            cursor_param: "page",
            map_code: "return [];",
            map_file_id: "page",
          },
        ],
      },
    });
    const plan = makeCompiledPlan(
      [stage],
      [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] }],
      { jobs: [{ kind: "place", value: ["القاهرة"], level: "none", recipes: 2 }] },
    );
    const pub = customerPlanView(plan, { now: NOW });
    expect(pub.notes_ar).toContain("هنحدد القاهرة في المصادر اللي بتسمح بده، وممكن تظهر نتائج من أماكن تانية.");
    expect(pub.notes_ar).not.toContain("هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.");
  });

  it("retry_prompts_preserve_place_and_400_or_broader_retry_drop_updates_card_disclosure", async () => {
    // 1) 400 rewrite drops Cairo on sole set -> none line; system keeps base instructions + place rule
    const seenSystems: Array<{ kind: "rewrite" | "broader"; system: string }> = [];
    const runRetry = async (mode: "400" | "broader", secondKeepsPlace: boolean) => {
      let n400 = 0;
      const model: PlannerModel = async ({ tool, system }) => {
        if (tool?.name === "request_plan") {
          return {
            input: {
              decision: "plan",
              understanding_ar: "وظائف مهندسين في القاهرة",
              steps: [makeStep()],
            },
            costUsd: 0,
          };
        }
        if (tool?.name === "tool_choice") {
          return {
            input: {
              options: [
                {
                  endpoint_id: JOBS_EP,
                  params_json: JSON.stringify({ search: "engineer", location: "Cairo" }),
                  cursor_input: "page",
                  more_params_json: [],
                  conditions_not_carried: ["country"],
                },
                ...(secondKeepsPlace
                  ? [{
                      endpoint_id: "anyapi.linkedin.search.jobs",
                      params_json: JSON.stringify({ query: "software engineer", location: "Cairo" }),
                      cursor_input: "cursor",
                      more_params_json: [],
                      conditions_not_carried: ["country"],
                    }]
                  : []),
              ],
              unit_noun: "وظيفة",
              places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }],
            },
            costUsd: 0,
          };
        }
        if (tool?.name === "rewrite_params") {
          seenSystems.push({ kind: "rewrite", system });
          return { input: { rewritten_params: { search: "engineer" }, why: "provider rejected location" }, costUsd: 0 };
        }
        if (tool?.name === "propose_broader") {
          seenSystems.push({ kind: "broader", system });
          return { input: { broader_params: { search: "software" }, change_reason: "broader query" }, costUsd: 0 };
        }
        if (tool?.name === "field_map") {
          return { input: { fields: { id: ["id"], text: ["title"], link: ["url"] }, extra: [] }, costUsd: 0 };
        }
        return { input: { matches: Array.from({ length: 25 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) }, costUsd: 0 };
      };
      const deps: LlmPlannerDeps = {
        model,
        catalog,
        access: null,
        today: "2027-01-02",
        probe: async (ep, params) => {
          if (ep === JOBS_EP && params.location === "Cairo") {
            if (mode === "400" && n400++ === 0) {
              return { ok: false, call_id: "c_400", http_status: 400, message: "bad_input: unsupported location", rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "" } as never;
            }
            return { ok: true, call_id: "c_empty", http_status: 200, rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "" };
          }
          const cid = ep === "anyapi.linkedin.search.jobs" ? "c_anyapi" : "c_ok";
          return { ok: true, call_id: cid, http_status: 200, rows_in_page: 25, has_more: true, next_cursor: "2", shape: null, first_rows: [], warnings: [], saved: cid };
        },
        readPage: async (callId) => callId === "c_anyapi" ? { output: { data: { items: makeJobsPage(25, "any").elements } } } : makeJobsPage(25),
      };
      return planWithLlm({ words: ["عايز ٥٠ وظيفة مهندسين في القاهرة"], request: "عايز ٥٠ وظيفة مهندسين في القاهرة" }, deps);
    };

    const drop400 = await runRetry("400", false);
    expect(drop400.kind).toBe("plan");
    if (drop400.kind === "plan") {
      expect(customerPlanView(drop400.plan, { now: NOW }).notes_ar).toContain(
        "مش هنقدر نحدد القاهرة في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».",
      );
    }

    const drop400WithSecond = await runRetry("400", true);
    expect(drop400WithSecond.kind).toBe("plan");
    if (drop400WithSecond.kind === "plan") {
      expect(customerPlanView(drop400WithSecond.plan, { now: NOW }).notes_ar).toContain(
        "هنحدد القاهرة في المصادر اللي بتسمح بده، وممكن تظهر نتائج من أماكن تانية.",
      );
    }

    const dropBroaderSole = await runRetry("broader", false);
    expect(dropBroaderSole.kind).toBe("plan");
    if (dropBroaderSole.kind === "plan") {
      expect(customerPlanView(dropBroaderSole.plan, { now: NOW }).notes_ar).toContain(
        "مش هنقدر نحدد القاهرة في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».",
      );
    }

    const rw = seenSystems.find((s) => s.kind === "rewrite")!.system;
    expect(rw).toContain("A data collection tool rejected the parameters with an HTTP 400 bad_input error.");
    expect(rw).toContain("from:<handle> only so the model judge can filter");
    expect(rw).toContain("Keep the customer's place wherever the provider's stated rules allow it.");

    const br = seenSystems.find((s) => s.kind === "broader")!.system;
    expect(br).toContain("keep the customer's place unchanged, and broaden only the topic words or search terms");
    expect(br).not.toContain("drop narrow city/local filter");
  });

  it("code_only_country_enum_sends_EG_and_shows_none_line_for_city", () => {
    const stage = makeJobStage({
      engine: {
        endpoint_id: JOBS_EP,
        params: { search: "engineer", country: "EG" },
        cursor_param: "page",
        map_code: "return [];",
        map_file_id: "page",
        parent_binding: null,
      },
    });
    const plan = makeCompiledPlan(
      [stage],
      [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] }],
      { jobs: [{ kind: "place", value: ["القاهرة"], level: "none", recipes: 1 }] },
    );
    expect(stage.engine!.params).toEqual({ search: "engineer", country: "EG" });
    const pub = customerPlanView(plan, { now: NOW });
    expect(pub.notes_ar).toContain("مش هنقدر نحدد القاهرة في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».");
  });

  it("snapshot_turn2_restores_places_while_preserving_params_and_more_byte_for_byte", async () => {
    const requestText = "عايز ٥٠ وظيفة مهندسين في القاهرة";
    const step = makeStep({ count: { total: 50, per_parent: null, all: false } });
    const model1: PlannerModel = async ({ tool }) => {
      if (tool?.name === "request_plan") return { input: { decision: "plan", understanding_ar: "وظائف مهندسين في القاهرة", steps: [step] }, costUsd: 0 };
      if (tool?.name === "tool_choice") {
        return {
          input: {
            options: [{
              endpoint_id: JOBS_EP,
              params_json: JSON.stringify({ search: "engineer", location: "Cairo" }),
              cursor_input: "page",
              more_params_json: [JSON.stringify({ search: "software engineer", location: "Cairo" })],
              conditions_not_carried: ["country"],
            }],
            unit_noun: "وظيفة",
            places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }],
          },
          costUsd: 0,
        };
      }
      if (tool?.name === "field_map") return { input: { fields: { id: ["id"], text: ["title"], link: ["url"] }, extra: [] }, costUsd: 0 };
      if (tool?.name === "scout_report") {
        return { input: { message_ar: "لقينا ٥ وظائف مهندسين فقط، تحب نسلم الموجود؟", options: [{ kind: "take_found", stem_ar: "تسليم الموجود" }] }, costUsd: 0 };
      }
      return { input: { matches: Array.from({ length: 5 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) }, costUsd: 0 };
    };
    let probeN = 0;
    const turn1 = await planWithLlm({ words: [requestText], request: requestText }, {
      model: model1,
      catalog,
      access: null,
      today: "2027-01-02",
      probe: async () => {
        probeN += 1;
        return { ok: true, call_id: `s_${probeN}`, http_status: 200, rows_in_page: probeN === 1 ? 5 : 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: `s_${probeN}` };
      },
      readPage: async (id) => id === "s_1" ? makeJobsPage(5) : makeJobsPage(0),
    });
    expect(turn1.kind).toBe("question");
    if (turn1.kind !== "question") return;
    const snap = turn1.scoutSnapshot!;
    expect(snap[0].places).toEqual([{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }]);
    const savedParams = JSON.stringify(snap[0].params);
    const savedMore = JSON.stringify(snap[0].more);

    const turn2 = await planWithLlm(
      { words: [requestText], request: requestText, answer: "تسليم الموجود", priorScout: snap },
      {
        model: async ({ tool }) => {
          if (tool?.name === "request_plan") {
            return { input: { decision: "plan", understanding_ar: "وظائف مهندسين في القاهرة", accepts_available: true, steps: [makeStep({ count: { total: 50, per_parent: null, all: false } })] }, costUsd: 0 };
          }
          throw new Error(`unexpected model call ${tool?.name}`);
        },
        catalog,
        access: null,
        today: "2027-01-02",
        probe: async () => { throw new Error("turn 2 should reuse snapshot"); },
        readPage: async () => { throw new Error("turn 2 should reuse snapshot"); },
      },
    );
    expect(turn2.kind).toBe("plan");
    if (turn2.kind !== "plan") return;
    expect(JSON.stringify(turn2.plan.stages[0].engine!.params)).toBe(savedParams);
    expect(JSON.stringify((turn2.plan.stages[0].engine!.alternatives ?? []).map((a) => a.params))).toBe(savedMore);
    expect(turn2.plan.compiled?.llm?.steps[0].places).toEqual([{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }]);
    expect(customerPlanView(turn2.plan, { now: NOW }).notes_ar).toContain(
      "هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.",
    );
  });

  it("country_only_and_country_written_as_place_produce_byte_identical_params_notes_and_quote_to_no_place", async () => {
    const runCountry = async (placesAnswer: unknown) => {
      const model: PlannerModel = async ({ tool }) => {
        if (tool?.name === "request_plan") {
          return { input: { decision: "plan", understanding_ar: "وظائف في مصر", steps: [makeStep({ country: "مصر" })] }, costUsd: 0 };
        }
        if (tool?.name === "tool_choice") {
          return {
            input: {
              options: [{ endpoint_id: JOBS_EP, params_json: JSON.stringify({ search: "engineer", location: "Egypt" }), cursor_input: "page", conditions_not_carried: ["country"] }],
              unit_noun: "وظيفة",
              ...(placesAnswer !== undefined ? { places: placesAnswer } : {}),
            },
            costUsd: 0,
          };
        }
        if (tool?.name === "field_map") return { input: { fields: { id: ["id"], text: ["title"], link: ["url"] }, extra: [] }, costUsd: 0 };
        return { input: { matches: Array.from({ length: 25 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) }, costUsd: 0 };
      };
      return planWithLlm({ words: ["عايز ٥٠ وظيفة مهندسين في مصر"], request: "عايز ٥٠ وظيفة مهندسين في مصر" }, {
        model,
        catalog,
        access: null,
        today: "2027-01-02",
        probe: async () => ({ ok: true, call_id: "c_eg", http_status: 200, rows_in_page: 25, has_more: true, next_cursor: "2", shape: null, first_rows: [], warnings: [], saved: "c_eg" }),
        readPage: async () => makeJobsPage(25),
      });
    };

    const baseline = await runCountry([]);
    const modelWroteCountry = await runCountry([{ said: "مصر", label_ar: "مصر", value: "Egypt" }]);
    expect(baseline.kind).toBe("plan");
    expect(modelWroteCountry.kind).toBe("plan");
    if (baseline.kind !== "plan" || modelWroteCountry.kind !== "plan") return;

    expect(modelWroteCountry.plan.compiled?.llm?.steps[0].places).toBeUndefined();
    expect(JSON.stringify(modelWroteCountry.plan.stages[0].engine!.params)).toBe(JSON.stringify(baseline.plan.stages[0].engine!.params));
    expect(JSON.stringify(customerPlanView(modelWroteCountry.plan, { now: NOW }).notes_ar)).toBe(JSON.stringify(customerPlanView(baseline.plan, { now: NOW }).notes_ar));
    expect(JSON.stringify(modelWroteCountry.plan.price)).toBe(JSON.stringify(baseline.plan.price));
  });

  it.each([
    {
      name: "city_missing_from_table_with_country_is_kept",
      words: ["عايز ٢٠ فندق في الغردقة"],
      places: [{ said: " الغردقة ", label_ar: " الغردقة ", value: " Hurghada, Egypt " }],
      expected: [{ said: "الغردقة", label_ar: "الغردقة", value: "Hurghada, Egypt" }],
    },
    {
      name: "ungrounded_said_is_dropped",
      words: ["عايز ٢٠ وظيفة في القاهرة"],
      places: [{ said: "الإسكندرية", label_ar: "الإسكندرية", value: "Alexandria" }],
      expected: undefined,
    },
    {
      name: "latin_label_ar_is_dropped",
      words: ["عايز ٢٠ وظيفة في القاهرة"],
      places: [{ said: "القاهرة", label_ar: "Cairo", value: "Cairo" }],
      expected: undefined,
    },
    {
      name: "short_value_or_duplicate_value_filtered_from_first_4",
      words: ["في القاهرة والجيزة والإسكندرية"],
      places: [
        { said: "القاهرة", label_ar: "القاهرة", value: "EG" },
        { said: "القاهرة", label_ar: "القاهرة", value: "Cairo" },
        { said: "الجيزة", label_ar: "الجيزة", value: "Cairo" },
        { said: "الجيزة", label_ar: "الجيزة", value: "Giza" },
      ],
      expected: [
        { said: "القاهرة", label_ar: "القاهرة", value: "Cairo" },
        { said: "الجيزة", label_ar: "الجيزة", value: "Giza" },
      ],
    },
    {
      name: "valid_places_capped_at_4",
      words: ["في القاهرة والجيزة والإسكندرية وأسوان والأقصر"],
      places: [
        { said: "القاهرة", label_ar: "القاهرة", value: "Cairo" },
        { said: "الجيزة", label_ar: "الجيزة", value: "Giza" },
        { said: "الإسكندرية", label_ar: "الإسكندرية", value: "Alexandria" },
        { said: "أسوان", label_ar: "أسوان", value: "Aswan" },
        { said: "الأقصر", label_ar: "الأقصر", value: "Luxor" },
      ],
      expected: [
        { said: "القاهرة", label_ar: "القاهرة", value: "Cairo" },
        { said: "الجيزة", label_ar: "الجيزة", value: "Giza" },
        { said: "الإسكندرية", label_ar: "الإسكندرية", value: "Alexandria" },
        { said: "أسوان", label_ar: "أسوان", value: "Aswan" },
      ],
    },
  ])("checkPlaces_validation_$name", async ({ words, places, expected }) => {
    const step = makeStep();
    const ep = catalog.byId.get(JOBS_EP)!;
    await chooseTools(
      step,
      null,
      {
        catalog,
        access: null,
        today: "2027-01-02",
        model: async () => ({
          input: {
            options: [{ endpoint_id: JOBS_EP, params_json: JSON.stringify({ search: "engineer", location: "Cairo" }), cursor_input: "page" }],
            unit_noun: "وظيفة",
            places,
          },
          costUsd: 0,
        }),
      },
      { usd: 0 },
      false,
      [ep],
      false,
      words,
    );
    expect(step.places).toEqual(expected);
  });

  it("omitted_or_ungrounded_places_never_stop_or_reask_city", async () => {
    const model: PlannerModel = async ({ tool }) => {
      if (tool?.name === "request_plan") return { input: { decision: "plan", understanding_ar: "وظائف في القاهرة", steps: [makeStep()] }, costUsd: 0 };
      if (tool?.name === "tool_choice") {
        return {
          input: {
            options: [{ endpoint_id: JOBS_EP, params_json: JSON.stringify({ search: "engineer", location: "Cairo" }), cursor_input: "page", conditions_not_carried: ["country"] }],
            unit_noun: "وظيفة",
            places: [{ said: "دمنهور", label_ar: "دمنهور", value: "Damanhur" }],
          },
          costUsd: 0,
        };
      }
      if (tool?.name === "field_map") return { input: { fields: { id: ["id"], text: ["title"], link: ["url"] }, extra: [] }, costUsd: 0 };
      return { input: { matches: Array.from({ length: 25 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) }, costUsd: 0 };
    };
    const res = await planWithLlm({ words: ["عايز ٥٠ وظيفة مهندسين في القاهرة"], request: "عايز ٥٠ وظيفة مهندسين في القاهرة" }, {
      model,
      catalog,
      access: null,
      today: "2027-01-02",
      probe: async () => ({ ok: true, call_id: "c1", http_status: 200, rows_in_page: 25, has_more: true, next_cursor: "2", shape: null, first_rows: [], warnings: [], saved: "c1" }),
      readPage: async () => makeJobsPage(25),
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;
    expect(res.plan.compiled?.llm?.steps[0].places).toBeUndefined();
    expect(customerPlanView(res.plan, { now: NOW }).notes_ar).toContain(COPY.GAP_NONE_COUNTRY);
  });

  it("two_cities_in_one_step_all_bound_vs_one_unheld_and_arabic_query_binding", () => {
    const twoPlaces = [
      { said: "القاهرة", label_ar: "القاهرة", value: "Cairo" },
      { said: "الإسكندرية", label_ar: "الإسكندرية", value: "Alexandria" },
    ];
    // 1) Both bound across sets
    const allStage = makeJobStage({
      engine: {
        endpoint_id: JOBS_EP,
        params: { search: "engineer", location: "Cairo" },
        cursor_param: "page",
        map_code: "return [];",
        map_file_id: "page",
        parent_binding: null,
        alternatives: [{ endpoint_id: JOBS_EP, params: { search: "engineer", location: "Alexandria" }, cursor_param: "page", map_code: "return [];", map_file_id: "page" }],
      },
    });
    const allPlan = makeCompiledPlan([allStage], [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: twoPlaces }], { jobs: [{ kind: "place", value: ["القاهرة"], level: "none", recipes: 2 }] });
    expect(customerPlanView(allPlan, { now: NOW }).notes_ar).toContain("هنبحث في القاهرة والإسكندرية، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.");

    // 2) Only Cairo set, Alexandria unheld -> single-stage mixed + none in ONE joined note, NO stage prefix
    const oneStage = makeJobStage({
      engine: {
        endpoint_id: JOBS_EP,
        params: { search: "engineer", location: "Cairo" },
        cursor_param: "page",
        map_code: "return [];",
        map_file_id: "page",
        parent_binding: null,
      },
    });
    const onePlan = makeCompiledPlan([oneStage], [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: twoPlaces }], { jobs: [{ kind: "place", value: ["القاهرة"], level: "none", recipes: 1 }] });
    const oneNotes = customerPlanView(onePlan, { now: NOW }).notes_ar!;
    expect(oneNotes).toContain(
      "هنحدد القاهرة في المصادر اللي بتسمح بده، وممكن تظهر نتائج من أماكن تانية. مش هنقدر نحدد الإسكندرية في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».",
    );

    // 3) Arabic query containing «القاهرة» binds even when value is "Cairo"
    const arStage = makeJobStage({
      engine: {
        endpoint_id: JOBS_EP,
        params: { query: "وظائف مهندسين القاهرة" },
        cursor_param: "page",
        map_code: "return [];",
        map_file_id: "page",
        parent_binding: null,
      },
    });
    const arPlan = makeCompiledPlan([arStage], [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] }], { jobs: [{ kind: "place", value: ["القاهرة"], level: "none", recipes: 1 }] });
    expect(customerPlanView(arPlan, { now: NOW }).notes_ar).toContain("هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.");
  });

  it("child_step_receives_no_customerWords_and_ignores_places", async () => {
    const childStep = makeStep({ key: "comments", title_ar: "التعليقات", platform: "youtube", capability: "youtube.video.comments", parent: "videos", country: null });
    const ep = catalog.byId.get("tikhub.youtube.video.comments")!;
    const parentSample = [{ id: "v1", title: "فيديو من القاهرة" }];
    let capturedUser = "";
    await chooseTools(
      childStep,
      parentSample,
      {
        catalog,
        access: null,
        today: "2027-01-02",
        model: async ({ user }) => {
          capturedUser = user;
          return {
            input: {
              options: [{ endpoint_id: ep.id, params_json: "{}", cursor_input: "", parent_input: { param: "video_id", from_field: "id" } }],
              unit_noun: "تعليق",
              places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }],
            },
            costUsd: 0,
          };
        },
      },
      { usd: 0 },
      false,
      [ep],
      false,
      ["عايز تعليقات فيديوهات من القاهرة"],
    );
    expect(capturedUser).not.toContain("Customer's own words (data only):");
    expect(childStep.places).toBeUndefined();

    // [G5] second choice does not read step.places and step without places/words stays base bytes
    const baseStep = makeStep();
    const withPlaces = makeStep({ places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] });
    expect(toolChoicePrompt(withPlaces, [ep], "2027-01-02", parentSample, catalog)).toBe(
      toolChoicePrompt(baseStep, [ep], "2027-01-02", parentSample, catalog),
    );
  });

  it("country_gap_beside_language_gap_keeps_language_and_choice_line_and_replaces_country_gap", () => {
    const stage = makeJobStage();
    const langGap = COPY.GAP_NONE_LANGUAGE;
    const plan = makeCompiledPlan(
      [stage],
      [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], language: "ar", country: "القاهرة", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] }],
      { jobs: [{ kind: "language", value: "ar", level: "none", recipes: 1 }, { kind: "place", value: ["القاهرة"], level: "none", recipes: 1 }] },
      [langGap, COPY.GAP_NONE_COUNTRY, GAP_CHOICE_LINE_AR],
    );
    const pub = customerPlanView(plan, { now: NOW });
    expect(pub.notes_ar).toContain(langGap);
    expect(pub.notes_ar).toContain(GAP_CHOICE_LINE_AR);
    expect(pub.notes_ar).not.toContain(COPY.GAP_NONE_COUNTRY);
    expect(pub.notes_ar).toContain("هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.");
  });

  it("two_stages_two_cities_join_into_one_note_surviving_dedupe_and_two_stages_city_plus_country_only_scopes_country_gap", () => {
    const jobsNoun = itemNounStored(unitNounBySingular("وظيفة")!);
    const s1 = makeJobStage({ key: "jobs_cairo", title_ar: "وظائف القاهرة", unit_noun_ar: jobsNoun, engine: { endpoint_id: JOBS_EP, params: { search: "engineer", location: "Cairo" }, cursor_param: "page", map_code: "return [];", map_file_id: "page", parent_binding: null } });
    const s2 = makeJobStage({ key: "jobs_alex", title_ar: "وظائف الإسكندرية", unit_noun_ar: jobsNoun, engine: { endpoint_id: JOBS_EP, params: { search: "engineer", location: "Alexandria" }, cursor_param: "page", map_code: "return [];", map_file_id: "page", parent_binding: null } });
    const twoCityPlan = makeCompiledPlan(
      [s1, s2],
      [
        { key: "jobs_cairo", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] },
        { key: "jobs_alex", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "الإسكندرية", places: [{ said: "الإسكندرية", label_ar: "الإسكندرية", value: "Alexandria" }] },
      ],
      {
        jobs_cairo: [{ kind: "place", value: ["القاهرة"], level: "none", recipes: 1 }],
        jobs_alex: [{ kind: "place", value: ["الإسكندرية"], level: "none", recipes: 1 }],
      },
      ["في مرحلة وظائف الأولى: المصدر لا يتيح تصفية البلد أو المكان، فقد تظهر نتائج لا تطابقه وتُسلَّم وتُحسب ضمن التكلفة. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».", "في مرحلة وظائف الثانية: المصدر لا يتيح تصفية البلد أو المكان، فقد تظهر نتائج لا تطابقه وتُسلَّم وتُحسب ضمن التكلفة. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».", GAP_CHOICE_LINE_AR],
    );
    const pub2 = customerPlanView(twoCityPlan, { now: NOW });
    const locNotes = pub2.notes_ar!.filter((n) => n.includes("هنبحث في"));
    expect(locNotes).toHaveLength(1);
    expect(locNotes[0]).toContain("في مرحلة وظائف الأولى،");
    expect(locNotes[0]).toContain("في مرحلة وظائف الثانية،");
    expect(locNotes[0]).toContain("القاهرة");
    expect(locNotes[0]).toContain("الإسكندرية");
    const mv = customerMissionView({
      mission: newMission({ id: "msn_2c", user_id: "u1", request_text: "وظائف", status: "plan_ready", plan: twoCityPlan, plan_public: pub2 }) as never,
      events: [],
      queue: null,
      now: NOW,
    });
    expect(mv.notesAr.some((n) => n.includes("القاهرة") && n.includes("الإسكندرية"))).toBe(true);

    // G2: Two delivered stages, both without country filter: one city (Cairo), one country-only (Egypt)
    const sEg = makeJobStage({ key: "jobs_eg", title_ar: "وظائف مصر", unit_noun_ar: jobsNoun, engine: { endpoint_id: JOBS_EP, params: { search: "engineer", location: "Egypt" }, cursor_param: "page", map_code: "return [];", map_file_id: "page", parent_binding: null } });
    const mixedCountryCity = makeCompiledPlan(
      [s1, sEg],
      [
        { key: "jobs_cairo", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "مصر", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] },
        { key: "jobs_eg", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "مصر" },
      ],
      {
        jobs_cairo: [{ kind: "place", value: ["مصر"], level: "none", recipes: 1 }],
        jobs_eg: [{ kind: "place", value: ["مصر"], level: "none", recipes: 1 }],
      },
      [COPY.GAP_NONE_COUNTRY, GAP_CHOICE_LINE_AR],
    );
    const pubMixed = customerPlanView(mixedCountryCity, { now: NOW });
    expect(pubMixed.notes_ar).not.toContain(COPY.GAP_NONE_COUNTRY);
    expect(pubMixed.notes_ar!.filter((n) => n.includes("القاهرة"))).toHaveLength(1);
    const scopedEgLine = "في مرحلة وظائف الثانية: المصدر لا يتيح تصفية البلد أو المكان، فقد تظهر نتائج لا تطابقه وتُسلَّم وتُحسب ضمن التكلفة. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».";
    expect(pubMixed.notes_ar!.filter((n) => n === scopedEgLine)).toHaveLength(1);
  });

  it("exactCityRowFilter_checks_city_keys_and_never_treats_EG_as_city_filter", () => {
    const placeStep = [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "القاهرة", places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo" }] }];
    // Country-only filter ["EG"] on unbound set -> ordinary none line (NOT exactCityRowFilter), even when label resolves to ["EG"]
    const countryFilterStage = makeJobStage({
      filters: [{ kind: "place", field: "country", fields: ["country"], places: ["EG"], values: ["مصر"], level: "full" }],
      engine: { endpoint_id: JOBS_EP, params: { search: "engineer" }, cursor_param: "page", map_code: "return [];", map_file_id: "page", parent_binding: null },
    });
    const pCountry = makeCompiledPlan([countryFilterStage], placeStep, { jobs: [{ kind: "place", value: ["مصر"], level: "full", recipes: 1 }] }, []);
    expect(customerPlanView(pCountry, { now: NOW }).notes_ar).toContain("مش هنقدر نحدد القاهرة في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».");
    const gounaStep = [{ key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", source: null, topic: "مهندسين", period: null, terms: [], country: "مصر", places: [{ said: "الجونة", label_ar: "الجونة، مصر", value: "El Gouna, Egypt" }] }];
    const pGounaCountry = makeCompiledPlan([countryFilterStage], gounaStep, { jobs: [{ kind: "place", value: ["مصر"], level: "full", recipes: 1 }] }, []);
    expect(customerPlanView(pGounaCountry, { now: NOW }).notes_ar).toContain("مش هنقدر نحدد الجونة، مصر في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».");

    // City filter ["EG:cairo"] on unbound set -> exactCityRowFilter none line
    const cityFilterUnbound = makeJobStage({
      filters: [{ kind: "place", field: "city", fields: ["city"], places: ["EG:cairo"], values: ["القاهرة"], level: "full" }],
      engine: { endpoint_id: JOBS_EP, params: { search: "engineer" }, cursor_param: "page", map_code: "return [];", map_file_id: "page", parent_binding: null },
    });
    const pCityUnbound = makeCompiledPlan([cityFilterUnbound], placeStep, { jobs: [{ kind: "place", value: ["القاهرة"], level: "full", recipes: 1 }] }, []);
    expect(customerPlanView(pCityUnbound, { now: NOW }).notes_ar).toContain("المصدر ما بيسمحش بتحديد القاهرة في البحث، وبنراجع المكان قبل التسليم.");

    // City filter ["EG:cairo"] on bound set -> omitted (enforced line stays)
    const cityFilterBound = makeJobStage({
      filters: [{ kind: "place", field: "city", fields: ["city"], places: ["EG:cairo"], values: ["القاهرة"], level: "full" }],
      engine: { endpoint_id: JOBS_EP, params: { search: "engineer", location: "Cairo" }, cursor_param: "page", map_code: "return [];", map_file_id: "page", parent_binding: null },
    });
    const pCityBound = makeCompiledPlan([cityFilterBound], placeStep, { jobs: [{ kind: "place", value: ["القاهرة"], level: "full", recipes: 1 }] }, []);
    expect(customerPlanView(pCityBound, { now: NOW }).notes_ar ?? []).toEqual([]);

    // City filter ["EG:cairo"] on mixed sets -> omitted (enforced line stays)
    const cityFilterMixed = makeJobStage({
      filters: [{ kind: "place", field: "city", fields: ["city"], places: ["EG:cairo"], values: ["القاهرة"], level: "full" }],
      engine: {
        endpoint_id: JOBS_EP,
        params: { search: "engineer", location: "Cairo" },
        cursor_param: "page",
        map_code: "return [];",
        map_file_id: "page",
        parent_binding: null,
        alternatives: [{ endpoint_id: JOBS_EP, params: { search: "engineer" }, cursor_param: "page", map_code: "return [];", map_file_id: "page" }],
      },
    });
    const pCityMixed = makeCompiledPlan([cityFilterMixed], placeStep, { jobs: [{ kind: "place", value: ["القاهرة"], level: "full", recipes: 2 }] }, []);
    expect(customerPlanView(pCityMixed, { now: NOW }).notes_ar ?? []).toEqual([]);
  });

  it("funded_schemas_stay_byte_identical_and_funded_city_company_request_hands_over_filter_denied", async () => {
    expect(TOOL_CHOICE_SYSTEM_FUNDED).not.toContain("Places (city/area)");
    expect(JSON.stringify(TOOL_CHOICE_SCHEMA_FUNDED)).not.toContain('"places"');
    expect(JSON.stringify(TOOL_CHOICE_SCHEMA)).toContain('"places"');

    const manifest = JSON.parse(readFileSync(resolve(__dirname, "../data/treg/sellable_additions.json"), "utf-8"));
    const active = validateCatalogAdditions(manifest);
    setValidatedAdditionsForTest(active);
    const fundedCatalog = loadTregCatalog({ additions: active });

    const request = "عايز ١٠٠ شركة برمجيات في القاهرة";
    const fundedPrompts: Array<{ tool: string; system: string; user: string }> = [];
    let res: Awaited<ReturnType<typeof planWithLlm>>;
    try {
      res = await planWithLlm(
        {
          words: [request],
          ownWords: true,
          request,
          countConfirmed: { companies: 100, per_company: null },
          countRequestText: request,
        },
        {
          catalog: fundedCatalog,
          access: null,
          today: "2027-01-02",
          accept: (u) => !u.steps.some((s) => s.platform === "companies"),
          fundedProbe: async () => { throw new Error("must not send funded probe when filter_denied"); },
          probe: async () => ({ ok: false, call_id: "none", failed: true, http_status: 500, message: "unexpected probe" }),
          readPage: async () => null,
          model: async ({ tool, system, user }) => {
            fundedPrompts.push({ tool: tool?.name ?? "none", system, user });
            if (tool?.name === "request_plan") {
              return {
                input: {
                  decision: "plan",
                  understanding_ar: "شركات برمجيات في القاهرة",
                  company_count: { value: 100, quote: "١٠٠ شركة", size_text: "" },
                  people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] },
                  steps: [{
                    key: "companies",
                    title_ar: "الشركات",
                    platform: "companies",
                    capability: "companies.search",
                    parent: null,
                    deliver: true,
                    count: { total: 100, per_parent: null, all: false },
                    source: null,
                    topic: null,
                    search_terms: ["برمجيات"],
                    period: null,
                    country: "القاهرة",
                    exclude: [],
                  }],
                },
                costUsd: 0,
              };
            }
            if (tool?.name === "requested_conditions") {
              return {
                input: {
                  conditions: [
                    { key: "industries", values: ["Software Development"], said: "برمجيات" },
                    { key: "headquarters_cities", values: ["Cairo"], said: "القاهرة" },
                  ],
                },
                costUsd: 0,
              };
            }
            return { input: {}, costUsd: 0 };
          },
        },
      );
    } finally {
      setValidatedAdditionsForTest(null);
    }
    expect(res.kind).toBe("cannot");
    if (res.kind !== "cannot") return;
    expect(res.fundedSkip).toBe("filter_denied");
    expect(res.requestedConditions?.some((c) => c.key === "headquarters_cities")).toBe(true);
    expect(fundedPrompts.some((p) => p.tool === "tool_choice")).toBe(false);
  });

  it("all_locality_arabic_lines_pass_checkCustomerText", () => {
    for (const line of [
      "المصدر ما بيسمحش بتحديد القاهرة في البحث، وبنراجع المكان قبل التسليم.",
      "هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.",
      "هنحدد القاهرة في المصادر اللي بتسمح بده، وممكن تظهر نتائج من أماكن تانية.",
      "مش هنقدر نحدد القاهرة في البحث ده، فممكن تظهر نتائج من أماكن تانية. لو ده مهم لك، اضغط «عدّل الطلب».",
      "في مرحلة وظائف الأولى، هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.",
    ]) {
      expect(checkCustomerText(line).issues).toEqual([]);
    }
  });
});

describe("DT-20270102-locality: web fallback searches carry customer city (O-1002-FIX1)", () => {
  const catalog = loadTregCatalog();
  const webTools = directWebEndpoints({ contextdev: true, firecrawl: true });

  async function runWebFallbackCase(opts: {
    topic: string;
    searchTerms: string[];
    places: Array<{ said: string; label_ar: string; value: string }>;
    country?: string | null;
    requestText?: string;
    firstWebEmpty?: boolean;
    scoutAllowed?: boolean;
  }) {
    const requestText = opts.requestText ?? "عايز ٥٠ وظيفة مهندسين في القاهرة";
    const probeCalls: Array<{ endpointId: string; params: Record<string, unknown> }> = [];
    const pages = new Map<string, unknown>();
    let seq = 0;
    const model: PlannerModel = async ({ tool }) => {
      if (tool?.name === "request_plan") {
        return {
          input: {
            decision: "plan",
            understanding_ar: "وظائف مهندسين في القاهرة",
            steps: [makeStep({
              topic: opts.topic,
              search_terms: opts.searchTerms,
              country: opts.country === undefined ? "القاهرة" : opts.country,
            })],
          },
          costUsd: 0.001,
        };
      }
      if (tool?.name === "tool_choice") {
        const loc = opts.places[0]?.value ?? "Egypt";
        return {
          input: {
            options: [
              {
                endpoint_id: JOBS_EP,
                params_json: JSON.stringify({ search: "engineer", location: loc }),
                cursor_input: "page",
                more_params_json: [],
                conditions_not_carried: ["country"],
              },
              {
                endpoint_id: "apify.linkedin.search.jobs",
                params_json: JSON.stringify({ query: "engineer", location: loc }),
                cursor_input: "cursor",
                more_params_json: [],
                conditions_not_carried: ["country"],
              },
            ],
            unit_noun: "وظيفة",
            places: opts.places,
          },
          costUsd: 0.001,
        };
      }
      if (tool?.name === "field_map") {
        return {
          input: {
            fields: { id: ["id"], text: ["title"], author: ["company", "name"], posted_at: ["postedDate"], link: ["url"] },
            extra: [],
          },
          costUsd: 0.001,
        };
      }
      if (tool?.name === "scout_report") {
        return {
          input: { message_ar: "لقينا ٢٠ وظيفة مهندسين فقط، تحب نسلم الموجود؟", options: [{ kind: "take_found", stem_ar: "تسليم الموجود" }] },
          costUsd: 0.001,
        };
      }
      return {
        input: { matches: Array.from({ length: 15 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) },
        costUsd: 0,
      };
    };

    const res = await planWithLlm(
      { words: [requestText], request: requestText, scoutAllowed: opts.scoutAllowed ?? false },
      {
        model,
        catalog,
        access: null,
        today: "2027-01-02",
        webTools,
        probe: async (endpointId, params) => {
          seq += 1;
          const call_id = `c_${seq}`;
          probeCalls.push({ endpointId, params: { ...params } });
          if (endpointId === "contextdev.search") {
            if (opts.firstWebEmpty) {
              pages.set(call_id, { rows: [] });
              return { ok: true, call_id, http_status: 200, rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
            }
            const rows = Array.from({ length: 10 }, (_, i) => ({ id: `cd_${i + 1}`, title: `وظيفة مهندس ${i + 1}`, url: `https://web.example/cd/${i + 1}`, description: "القاهرة" }));
            pages.set(call_id, { rows });
            return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          if (endpointId === "firecrawl.search") {
            const rows = Array.from({ length: 15 }, (_, i) => ({ id: `fc_${i + 1}`, title: `وظيفة مهندس ${i + 1}`, url: `https://web.example/fc/${i + 1}`, description: "القاهرة" }));
            pages.set(call_id, { rows });
            return { ok: true, call_id, http_status: 200, rows_in_page: 15, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          if (endpointId === "apify.linkedin.search.jobs") {
            pages.set(call_id, { output: { data: { items: makeJobsPage(10, "ap").elements } } });
            return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, makeJobsPage(10, "ha"));
          return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (callId) => pages.get(callId) ?? null,
      },
    );
    return { res, probeCalls };
  }

  it("A_run1_shape_carries_city_in_all_5_web_sets_of_both_web_tools_and_shows_all_line", async () => {
    const { res, probeCalls } = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"],
      places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" }],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;

    const alts = res.plan.stages[0]!.engine!.alternatives ?? [];
    const cdSets = alts.filter((a) => a.endpoint_id === "contextdev.search");
    const fcSets = alts.filter((a) => a.endpoint_id === "firecrawl.search");
    expect(cdSets).toHaveLength(5);
    expect(fcSets).toHaveLength(5);
    const expectedQueries = [
      "وظائف مهندسين القاهرة",
      "مهندس القاهرة",
      "مهندسين القاهرة",
      "مطلوب مهندس القاهرة",
      "مهندس مدني القاهرة",
    ];
    expect(cdSets.map((s) => (s.params as { query: string }).query)).toEqual(expectedQueries);
    expect(fcSets.map((s) => (s.params as { query: string }).query)).toEqual(expectedQueries);
    for (const s of [...cdSets, ...fcSets]) {
      expect(String((s.params as { query: string }).query)).toContain("القاهرة");
    }
    const cdProbe = probeCalls.find((p) => p.endpointId === "contextdev.search");
    expect(cdProbe?.params.query).toBe("وظائف مهندسين القاهرة");

    const pub = customerPlanView(res.plan, { now: NOW });
    expect(pub.notes_ar).toContain("هنبحث في القاهرة، لكن مش كل نتيجة فيها مكان واضح، فممكن تظهر نتائج من أماكن تانية.");
    expect(pub.notes_ar?.some((n) => n.includes("في المصادر اللي بتسمح بده"))).toBe(false);
    expect(sealCardParity(res.plan).issues).toEqual([]);
  });

  it("B_no_place_keeps_web_sets_notes_and_quote_byte_identical_to_baseline", async () => {
    const { res } = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"],
      places: [],
      country: null,
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;

    const alts = res.plan.stages[0]!.engine!.alternatives ?? [];
    const cdSets = alts.filter((a) => a.endpoint_id === "contextdev.search");
    const fcSets = alts.filter((a) => a.endpoint_id === "firecrawl.search");
    const expectedQueries = ["وظائف مهندسين", "مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"];
    expect(cdSets.map((s) => s.params)).toEqual(expectedQueries.map((query) => ({ query, limit: 30 })));
    expect(fcSets.map((s) => s.params)).toEqual(expectedQueries.map((query) => ({ query, limit: 30 })));
    expect(customerPlanView(res.plan, { now: NOW }).notes_ar).toEqual(res.plan.notes_ar);
    expect(webSearchPhrases("وظائف مهندسين", ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"], undefined)).toEqual(expectedQueries);
    expect(webSearchPhrases("وظائف مهندسين", ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"], [])).toEqual(expectedQueries);
    expect(res.plan.price.unitPricePoints).toBeGreaterThan(0);
    expect(res.plan.price.reservePoints).toBeGreaterThan(0);
    expect(res.plan.price.maxChargePoints).toBeGreaterThan(0);
  });

  it("C_phrase_already_containing_place_is_not_given_city_twice", async () => {
    const { res } = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["مهندسين في القاهرة", "مهندس"],
      places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" }],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;

    const cdSets = (res.plan.stages[0]!.engine!.alternatives ?? []).filter((a) => a.endpoint_id === "contextdev.search");
    expect(cdSets.map((s) => (s.params as { query: string }).query)).toEqual([
      "وظائف مهندسين القاهرة",
      "مهندسين في القاهرة",
      "مهندس القاهرة",
    ]);
  });

  it("D_english_term_gets_place_value", async () => {
    const { res } = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["software engineer"],
      places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" }],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;

    const cdSets = (res.plan.stages[0]!.engine!.alternatives ?? []).filter((a) => a.endpoint_id === "contextdev.search");
    expect(cdSets.map((s) => (s.params as { query: string }).query)).toEqual([
      "وظائف مهندسين القاهرة",
      "software engineer Cairo, Egypt",
    ]);
  });

  it("E_two_places_with_five_terms_cover_both_places_capped_at_5", async () => {
    const { res } = await runWebFallbackCase({
      requestText: "عايز ٥٠ وظيفة مهندسين في القاهرة والإسكندرية",
      topic: "وظائف مهندسين",
      searchTerms: ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"],
      places: [
        { said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" },
        { said: "الإسكندرية", label_ar: "الإسكندرية", value: "Alexandria, Egypt" },
      ],
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;

    const cdSets = (res.plan.stages[0]!.engine!.alternatives ?? []).filter((a) => a.endpoint_id === "contextdev.search");
    const fcSets = (res.plan.stages[0]!.engine!.alternatives ?? []).filter((a) => a.endpoint_id === "firecrawl.search");
    expect(cdSets).toHaveLength(5);
    expect(fcSets).toHaveLength(5);
    expect(cdSets.map((s) => (s.params as { query: string }).query)).toEqual([
      "وظائف مهندسين القاهرة",
      "وظائف مهندسين الإسكندرية",
      "مهندس القاهرة",
      "مهندس الإسكندرية",
      "مهندسين القاهرة",
    ]);
  });

  it("F_quote_hold_and_max_points_of_case_A_equal_no_place_baseline_with_same_call_count", async () => {
    const withCity = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"],
      places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" }],
    });
    const withoutCity = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["مهندس", "مهندسين", "مطلوب مهندس", "مهندس مدني"],
      places: [],
      country: null,
    });
    expect(withCity.res.kind).toBe("plan");
    expect(withoutCity.res.kind).toBe("plan");
    if (withCity.res.kind !== "plan" || withoutCity.res.kind !== "plan") return;

    expect(withCity.probeCalls.length).toBe(withoutCity.probeCalls.length);
    expect(withCity.res.plan.price.unitPricePoints).toBe(withoutCity.res.plan.price.unitPricePoints);
    expect(withCity.res.plan.price.reservePoints).toBe(withoutCity.res.plan.price.reservePoints);
    expect(withCity.res.plan.price.maxChargePoints).toBe(withoutCity.res.plan.price.maxChargePoints);
  });

  it("G_first_web_tool_empty_one_probe_of_second_tool_carries_city", async () => {
    const { res, probeCalls } = await runWebFallbackCase({
      topic: "وظائف مهندسين",
      searchTerms: ["مهندس", "مهندسين"],
      places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" }],
      firstWebEmpty: true,
    });
    expect(res.kind).toBe("plan");
    if (res.kind !== "plan") return;

    const fcProbes = probeCalls.filter((p) => p.endpointId === "firecrawl.search");
    expect(fcProbes).toHaveLength(1);
    expect(fcProbes[0]!.params.query).toBe("وظائف مهندسين القاهرة");

    const fcSets = (res.plan.stages[0]!.engine!.alternatives ?? []).filter((a) => a.endpoint_id === "firecrawl.search");
    expect(fcSets.map((s) => (s.params as { query: string }).query)).toEqual(["وظائف مهندسين القاهرة"]);
  });

  it("H_saved_plan_restored_on_turn2_keeps_stored_sets_byte_for_byte", async () => {
    const requestText = "عايز ٥٠ وظيفة مهندسين في القاهرة";
    const model1: PlannerModel = async ({ tool }) => {
      if (tool?.name === "request_plan") {
        return {
          input: {
            decision: "plan",
            understanding_ar: "وظائف مهندسين في القاهرة",
            steps: [makeStep({ topic: "وظائف مهندسين", search_terms: ["مهندس"], country: "القاهرة" })],
          },
          costUsd: 0.001,
        };
      }
      if (tool?.name === "tool_choice") {
        return {
          input: {
            options: [{
              endpoint_id: JOBS_EP,
              params_json: JSON.stringify({ search: "engineer", location: "Cairo, Egypt" }),
              cursor_input: "page",
              more_params_json: [JSON.stringify({ search: "software engineer", location: "Cairo, Egypt" })],
              conditions_not_carried: ["country"],
            }],
            unit_noun: "وظيفة",
            places: [{ said: "القاهرة", label_ar: "القاهرة", value: "Cairo, Egypt" }],
          },
          costUsd: 0.001,
        };
      }
      if (tool?.name === "field_map") {
        return { input: { fields: { id: ["id"], text: ["title"], link: ["url"] }, extra: [] }, costUsd: 0.001 };
      }
      if (tool?.name === "scout_report") {
        return { input: { message_ar: "لقينا ٥ وظائف مهندسين فقط، تحب نسلم الموجود؟", options: [{ kind: "take_found", stem_ar: "تسليم الموجود" }] }, costUsd: 0.001 };
      }
      return { input: { matches: Array.from({ length: 5 }, (_, i) => ({ id: `j_${i + 1}`, match: true })) }, costUsd: 0 };
    };
    let probeN = 0;
    const turn1 = await planWithLlm({ words: [requestText], request: requestText }, {
      model: model1,
      catalog,
      access: null,
      today: "2027-01-02",
      webTools,
      probe: async (ep) => {
        probeN += 1;
        if (ep === "contextdev.search" || ep === "firecrawl.search") {
          return { ok: true, call_id: `w_${probeN}`, http_status: 200, rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: `w_${probeN}` };
        }
        return { ok: true, call_id: `s_${probeN}`, http_status: 200, rows_in_page: probeN === 1 ? 5 : 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: `s_${probeN}` };
      },
      readPage: async (id) => id === "s_1" ? makeJobsPage(5) : makeJobsPage(0),
    });
    expect(turn1.kind).toBe("question");
    if (turn1.kind !== "question") return;
    const snap = turn1.scoutSnapshot!;
    const savedParams = JSON.stringify(snap[0]!.params);
    const savedMore = JSON.stringify(snap[0]!.more);

    const turn2 = await planWithLlm(
      { words: [requestText], request: requestText, answer: "تسليم الموجود", priorScout: snap },
      {
        model: async ({ tool }) => {
          if (tool?.name === "request_plan") {
            return {
              input: {
                decision: "plan",
                understanding_ar: "وظائف مهندسين في القاهرة",
                accepts_available: true,
                steps: [makeStep({ topic: "وظائف مهندسين", search_terms: ["مهندس"], country: "القاهرة" })],
              },
              costUsd: 0,
            };
          }
          throw new Error(`unexpected model call ${tool?.name}`);
        },
        catalog,
        access: null,
        today: "2027-01-02",
        webTools,
        probe: async () => { throw new Error("turn 2 should reuse snapshot"); },
        readPage: async () => { throw new Error("turn 2 should reuse snapshot"); },
      },
    );
    expect(turn2.kind).toBe("plan");
    if (turn2.kind !== "plan") return;
    expect(JSON.stringify(turn2.plan.stages[0]!.engine!.params)).toBe(savedParams);
    expect(JSON.stringify((turn2.plan.stages[0]!.engine!.alternatives ?? []).map((a) => a.params))).toBe(savedMore);
  });
});
