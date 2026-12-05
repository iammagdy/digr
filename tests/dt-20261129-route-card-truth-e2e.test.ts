import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay } from "./helpers/agentReplay";
import { CLAIM, QUOTE, REQUEST, answers, planFlow } from "./helpers/routeCardFlow";
import { FALLBACK_STAGE_TITLE_AR, OUTAGE_LINE_AR } from "../agent/src/cardAudit";
import { newestCustomerWords } from "../src/lib/agentMission/customerWords";
import { CAPABILITY_DISCOVERY_FLAG_KEY, verifyApprovedScope } from "../src/lib/agentMission/capabilities";
import { capabilityAnchorOf, runPlanning } from "../agent/src/runMission";
import { COMPANIES } from "./helpers/a1World";
import { fakeRecorder, NOT_ADMIN } from "./helpers/agentHarness";
import type { FakeStep } from "../agent/src/fakeDriver";
import type { Results } from "./helpers/agentFakeWorld";
import type { PlannerModel } from "../agent/src/llmPlanner/planner";
import { createMemoryStore } from "../agent/src/memoryStore";
import { LLM_PLANNER_SETTING_KEY } from "../src/lib/agentMission/llmPlannerFlag";

/**
 * THE WORKER'S OWN PATH (runPlanning → the stored plan, the customer's card): the model-planned company card says the companies outside the size range are excluded while the plan does not back it. The audit model is wired through `auditModel` ALONE
 * (the planner is not wired), so the old planning path runs as on main and only the audit differs.
 */
const auditModel = (seen: string[]): PlannerModel => async ({ user }) => {
  seen.push(user);
  const lines = user.split("\n").filter((l) => /^\d+: /.test(l));
  const claim = lines.findIndex((l) => l.includes("تُستبعد"));
  return { input: { conditions: [{ quote: QUOTE, column: "revenue", kind: "between", min: 10, max: 50 }], claim_lines: claim >= 0 ? [claim] : [] }, costUsd: 0.004 };
};

const planOff = () => { const store = createMemoryStore(); const read = store.readSettings.bind(store); store.readSettings = async () => ({ ...(await read()), [LLM_PLANNER_SETTING_KEY]: false }); return store; };
const wordsFromClient = (client: any) => async (missionId: string, userId: string) => {
  const { data } = await client.from("messages").select("plan,created_at").eq("user_id", userId).eq("role", "assistant").order("created_at", { ascending: false }).limit(20);
  return newestCustomerWords(Array.isArray(data) ? data.filter((r: any) => r?.plan?.agentMissionId === missionId) : []);
};
const base = () => replay({ request: REQUEST, planning: planFlow(), execution: () => [], answers: answers() as any, stopAfterPlan: true } as any);

describe("the worker's old path: the stored company card", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-29T10:00:00Z"), shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it("E1 with the audit wired: the claim line is not on the stored plan, the honest line is, and the audit's cost (and only it) is added to the planning cost", async () => {
    const seen: string[] = [];
    const without = await base();
    const r = await replay({ request: REQUEST, planning: planFlow(), execution: () => [], answers: answers() as any, deps: (b: any) => ({ ...b, readMissionWords: wordsFromClient(b.client), auditModel: auditModel(seen) }), stopAfterPlan: true } as any);
    const plan = r.mission.plan as any;
    expect(plan.stages[0].endpoint_id).toBe(COMPANIES);
    expect(seen).toHaveLength(1);
    expect(plan.assumptions_ar ?? []).not.toContain(CLAIM);
    expect(plan.notes_ar).toContain(`شرط «${QUOTE}»: مش متأكدين منه ولا نقدر نضمنه.`);
    expect(Number((r.mission as any).planning_llm_usd) - Number((without.mission as any).planning_llm_usd)).toBeCloseTo(0.004, 6);
  });

  it("E2 counter, no model wired (planner off = main): the stored plan is exactly what the model proposed (the claim line stays) and no honest line is added", async () => {
    const plan = (await base()).mission.plan as any;
    expect(plan.assumptions_ar).toContain(CLAIM);
    expect((plan.notes_ar ?? []).some((l: string) => l.includes("مش متأكدين منه"))).toBe(false);
  });

  it("E6 OUTAGE (D-0348 R5 pin): the audit model gives no usable answer (twice) + the real card → no «تُستبعد» line, the generic honest line present, code's own lines intact, and the admin event counts «card_audit_unverified»", async () => {
    const r = await replay({ request: REQUEST, planning: planFlow(), execution: () => [], answers: answers() as any, deps: (b: any) => ({ ...b, auditModel: (async () => ({ input: "not an answer", costUsd: 0.004 })) as PlannerModel }), stopAfterPlan: true } as any);
    const plan = r.mission.plan as any;
    expect(plan.assumptions_ar ?? []).not.toContain(CLAIM);
    expect((plan.assumptions_ar ?? []).some((l: string) => l.includes("تُستبعد"))).toBe(false);
    expect(plan.notes_ar).toContain(OUTAGE_LINE_AR);
    expect(plan.model_assumptions_ar).toContain(CLAIM);
    expect((r.store as any).events.some((e: any) => e.counts?.card_audit_unverified === 1)).toBe(true);
  });

  it("E3 counter, the planning model is wired but the owner switched the planner off (llm_planner_v1 false) and no audit model is set: the audit does not run", async () => {
    const seen: string[] = [];
    const r = await replay({ request: REQUEST, planning: planFlow(), execution: () => [], answers: answers() as any, makeStore: planOff, deps: (b: any) => ({ ...b, plannerModel: auditModel(seen) }), stopAfterPlan: true } as any);
    expect(seen).toHaveLength(0);
    expect((r.mission.plan as any).assumptions_ar).toContain(CLAIM);
  });
});

// ─────────────────────────── THE LLM PLANNER'S OWN PATH (route check → the funded company route → the stored card), through the production replay harness ───────────────────────────
import { readFileSync } from "node:fs";
import { anthropicPlannerModel } from "../agent/src/llmPlanner/model";
import { LLM_PLANNER_MODEL } from "../agent/src/llmPlanner/run";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { validateCatalogAdditions, setValidatedAdditionsForTest } from "../src/lib/treg/blockList";
import { createMemoryStore as createAgentStore, newMission as newAgentMission } from "../agent/src/memoryStore";
import { executeTregCall } from "../src/functions/shared/tregClient";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { seedCountConfirmation } from "./helpers/countSeed";
import { ORACLE, PROVIDER_BASE, REPLAY_MANIFEST, SYNTHETIC_PROVIDER_TOKEN, admittedModelFetch, fakeProvider, newLedger, replayOne, startRun } from "../scripts/capabilities/replay-funded-planning";
import { countProofFromWords } from "./helpers/countSeed";
/** DT-20261205-size-one-pr (D-0468): the run starts from the count its own words state, confirmed by the customer (2 people per company when people are asked). */
const confirmedRun = <T extends { request: string }>(run: T): T & { countProof?: { companies: number; per_company?: number } } => { const p = countProofFromWords(run.request); return p ? { ...run, countProof: { per_company: 2, ...p } } : run; };


const MAPS_UNDERSTANDING = JSON.parse(readFileSync(new URL("./fixtures/route-card/r1-understanding-maps.json", import.meta.url), "utf8"));
const FUNDED_R1 = confirmedRun(ORACLE.find((run) => run.id === "R1")!);
// D-0364 R1: the request (FUNDED_R1, «عايز ٢٥ شركة برمجيات في مصر») states no size, so no size is in the funded filters or the conditions answer (a paid search never sends a size the customer never wrote, D-0330)
const FILTERS = { headquarters_countries: ["Egypt"], industries: ["Software Development"] };
const TERMS = { kind: ["company", "business", "organization"], conditions: [{ name: "industry", synonyms: ["sector", "category"] }, { name: "country", synonyms: ["location", "region"] }] };
const MODEL_LINE = "النطاق الجغرافي هو مصر كلها دون تحديد مدينة";
const routeAnswer = (choice: "current" | "offered") => ({ choice: choice === "offered" ? "A" : "current", why: "test", understanding_ar: choice === "offered" ? "قائمة بخمس وعشرين شركة برمجيات في مصر." : "", assumptions_ar: choice === "offered" ? [MODEL_LINE] : [] });

/** A fake model API: the answer follows the schema the production adapter was asked for (the real adapter, the real admission seam; nothing leaves the process). */
function fakeApi(script: { route: "current" | "offered"; audit?: unknown; outage?: boolean }) {
  const UNBACKED = { conditions: [{ quote: "٢٥ شركة", column: "", kind: "at_least", min: 25, max: 0 }], claim_lines: [] };
  const asked: string[][] = [];
  const realFetch = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } } };
    const keys = Object.keys(body.output_config?.format?.schema?.properties ?? {});
    if (url.endsWith("/count_tokens")) return new Response(JSON.stringify({ input_tokens: 1000 }));
    asked.push(keys);
    const answer: unknown = keys.includes("decision") ? MAPS_UNDERSTANDING
      : keys.includes("kind") ? TERMS
      : keys.includes("choice") ? routeAnswer(script.route)
        : keys.length === 1 && keys[0] === "conditions" ? { conditions: [{ key: "headquarters_countries", values: ["Egypt"], said: "مصر" }, { key: "industries", values: ["Software Development"], said: "برمجيات" } ] } // (only a branch that has the conditions call, #735's; unused on main)
        : keys.includes("claim_lines") ? (script.outage ? "not an answer" : (script.audit ?? UNBACKED))
          : keys.includes("options") ? { options: [{ endpoint_id: "getleadsio.companies.search", params_json: JSON.stringify({ filters: FILTERS, limit: 5000 }), cursor_input: "offset" }] }
            : { fields: { id: ["org_domain"], name: ["co_name"] }, extra: [] };
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 100 } }), { status: 200 });
  };
  return { asked, realFetch };
}

describe("the planner's path: a company request the understanding put on the map route", () => {
  it("E4 route «offered» → the request reaches the funded company route with the oracle's filters (the live must-pass), the audit runs on that card; route «current» → it does not (counter)", async () => {
    const ledger = newLedger();
    const api = fakeApi({ route: "offered" });
    const model = anthropicPlannerModel("sk-test-NEVER-WRITTEN", LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(api.realFetch as never, ledger) as never });
    const rec = await replayOne(FUNDED_R1, model, ledger);
    expect(rec.logs.filter((l) => l.startsWith("llm_planner_route"))).toEqual([expect.stringMatching(/^llm_planner_route step=companies from=google\.serp\.maps offers=3 choice=offered to=/)]);
    // the funded route was ENTERED (a map step cannot enter it: planner.ts «no_serving_row»); on main it then ends in the oracle's plan, on a branch with stricter funded checks (#735) in that branch's own verdict
    expect(rec.fundedSkip).not.toBe("no_serving_row");
    if (rec.fundedSkip === null) {
      expect(rec.verdict).toEqual({ pass: true, failures: [] });
      expect(rec.plan.fundedRecipe).toBe(1);
      expect(api.asked.some((k) => k.includes("claim_lines"))).toBe(true);
      expect(rec.logs.some((l) => l.startsWith("card_audit "))).toBe(true);
      // the llm-planner-path hook STORES the audited card (D-0348: the gap of v1): an unbacked condition → the honest line is on the stored plan
      const notesOf = (logs: string[]) => Number(logs.find((l) => l.startsWith("card_audit_stored "))?.match(/notes=(\d+)/)?.[1] ?? NaN);
      const ledgerClean = newLedger();
      const apiClean = fakeApi({ route: "offered", audit: { conditions: [], claim_lines: [] } });
      const recClean = await replayOne(FUNDED_R1, anthropicPlannerModel("sk-test-NEVER-WRITTEN", LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(apiClean.realFetch as never, ledgerClean) as never }), ledgerClean);
      expect(notesOf(rec.logs)).toBe(notesOf(recClean.logs) + 1);
    }

    const ledger2 = newLedger();
    const api2 = fakeApi({ route: "current" });
    const model2 = anthropicPlannerModel("sk-test-NEVER-WRITTEN", LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(api2.realFetch as never, ledger2) as never });
    const rec2 = await replayOne(FUNDED_R1, model2, ledger2);
    expect(rec2.logs).toContain("llm_planner_route step=companies from=google.serp.maps offers=3 choice=current");
    expect(rec2.fundedSkip).toBeNull(); // a map step never enters the funded route (campaign 2 R1: «fundedSkip none»)
    expect(rec2.verdict.pass).toBe(false);
    expect(rec2.plan.fundedRecipe).toBeNull();
  });
});

describe("the planner's path under an audit OUTAGE (D-0348 R5): the funded card keeps code's lines and loses the model's", () => {
  it("E4b outage: the model-written assumption line leaves the stored card, the generic honest line is added, code's own lines stay (compared with a clean audit of the same plan)", async () => {
    const run = async (script: Parameters<typeof fakeApi>[0]) => {
      const ledger = newLedger();
      const api = fakeApi(script);
      return replayOne(FUNDED_R1, anthropicPlannerModel("sk-test-NEVER-WRITTEN", LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(api.realFetch as never, ledger) as never }), ledger);
    };
    const num = (logs: string[], k: string) => Number(logs.find((l) => l.startsWith("card_audit_stored "))?.match(new RegExp(`${k}=(\\d+)`))?.[1] ?? NaN);
    const clean = await run({ route: "offered", audit: { conditions: [], claim_lines: [] } });
    if (clean.fundedSkip !== null) return; // a branch with stricter funded checks (#735): its own verdict
    const outage = await run({ route: "offered", outage: true });
    expect(num(outage.logs, "assumptions")).toBe(num(clean.logs, "assumptions") - 1);
    expect(num(outage.logs, "notes")).toBe(num(clean.logs, "notes") + 1);
    expect(outage.logs.some((l) => l === "card_audit unverified")).toBe(true);
  });

  it("S-3 harness B: run.eval.ts wires plannerModel alongside auditModel for OP1 and OP3", () => {
    const src = readFileSync(new URL("../evals/live-intelligence/run.eval.ts", import.meta.url), "utf8");
    expect(src).toContain('wirePlanner: c.id === "OP1" || c.id === "OP3"');
    expect(src).toContain("real?.wirePlanner ? { plannerModel:");
  });

  it("H2 llm-path accounting: audit cost is added to planning_llm_usd when storing the LLM-planned card", async () => {
    const additions = validateCatalogAdditions(JSON.parse(readFileSync(REPLAY_MANIFEST, "utf8")));
    if (!additions.valid) throw new Error("replay manifest invalid");
    const runWithAuditCost = async (auditCostUsd: number) => {
      const ledger = newLedger();
      startRun(ledger, `H2_${auditCostUsd}`);
      const api = fakeApi({ route: "offered" });
      const plannerModel = anthropicPlannerModel("sk-test-NEVER-WRITTEN", LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(api.realFetch as never, ledger) as never });
      const provider = fakeProvider(FUNDED_R1);
      const prevFetch = globalThis.fetch;
      const prevBase = process.env.TREG_BASE_URL;
      process.env.TREG_BASE_URL = PROVIDER_BASE;
      globalThis.fetch = provider.fetch as typeof fetch;
      setValidatedAdditionsForTest(additions);
      let costSeq = 0;
      const m = newAgentMission({ id: `msn_h2_${String(auditCostUsd).replace(".", "_")}`, user_id: "00000000-0000-0000-0000-0000000000aa", status: "planning", request_text: FUNDED_R1.request });
      const store = createAgentStore([m]);
      // DT-20261205-size-one-pr (D-0468): the count is confirmed before this world (its subject is the audit cost)
      await seedCountConfirmation(store, m.id, FUNDED_R1.request, { companies: 25 });
      try {
        const money = fakeMoneyClient();
        const logs: string[] = [];
        await runPlanning({
          store,
          catalog: loadTregCatalog({ additions }),
          driver: createFakeDriver([]),
          token: SYNTHETIC_PROVIDER_TOKEN,
          call: executeTregCall,
          resolveAccess: async () => ({ isAdmin: false, verifiedBusiness: false }),
          client: { ...money.client, from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: money.ledger }) }) }) } as never,
          recorder: { async reserve() { costSeq += 1; return { allowed: true, costId: costSeq }; }, async commit() {} } as never,
          commit: (async () => undefined) as never,
          models: { planning: LLM_PLANNER_MODEL, execution: LLM_PLANNER_MODEL },
          log: (l) => logs.push(l),
          plannerModel,
          auditModel: (async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: auditCostUsd })) as PlannerModel,
        }, m);
        const calls = await store.listCalls(m.id);
        return { m: store.missions.get(m.id)!, logs, calls };
      } finally {
        globalThis.fetch = prevFetch;
        setValidatedAdditionsForTest(null);
        if (prevBase === undefined) delete process.env.TREG_BASE_URL; else process.env.TREG_BASE_URL = prevBase;
      }
    };
    const rZero = await runWithAuditCost(0);
    const rWithAudit = await runWithAuditCost(0.011);
    expect(rWithAudit.m.status, `${rWithAudit.logs.join(" | ")} || calls=${JSON.stringify(rWithAudit.calls.map((c) => [c.endpoint_id, c.status, c.refused_reason]))}`).toBe("plan_ready");
    expect(Number(rWithAudit.m.planning_llm_usd) - Number(rZero.m.planning_llm_usd)).toBeCloseTo(0.011, 6);
  });

  it("E7 (D-0356 FX3): runPlanning with mission.request_text brief paraphrase and no stored customerWords keeps said=[] so audit never trusts request_text and adds OUTAGE_LINE_AR", async () => {
    const briefParaphrase = "بإيرادات بين ٥١ و٢٠٠ مليون";
    const flow: FakeStep[] = planFlow().map((s) =>
      s.tool !== "propose_plan"
        ? s
        : { ...s, args: (res: Results) => ({ ...(s.args as (r: Results) => any)(res), summary_ar: "قائمة شركات كهروميكانيكا بإيرادات من ٥١ لـ٢٠٠ مليون." }) });
    const r = await replay({
      request: `عايز ٣ شركات كهروميكانيكا في مصر ${briefParaphrase}`,
      planning: flow,
      execution: () => [],
      answers: answers() as any,
      deps: (b: any) => ({
        ...b,
        readMissionWords: async () => null,
        auditModel: (async ({ user }: { user: string }) => {
          const claim = user.split("\n").filter((l) => /^\d+: /.test(l)).findIndex((l) => l.includes("تُستبعد"));
          return { input: { conditions: [{ quote: briefParaphrase, column: "revenue", kind: "between", min: 51, max: 200 }], claim_lines: claim >= 0 ? [claim] : [] }, costUsd: 0.004 };
        }) as PlannerModel,
      }),
      stopAfterPlan: true,
    } as any);
    const plan = r.mission.plan as any;
    expect(plan).toBeTruthy();
    expect(plan.summary_ar).toBe("قائمة شركات الكهروميكانيكا في مصر.");
    expect(plan.assumptions_ar ?? []).not.toContain(CLAIM);
    expect(plan.notes_ar).toContain(OUTAGE_LINE_AR);
    expect(plan.notes_ar!.join(" ")).not.toContain(briefParaphrase);
  });

  it("E8 (D-0359 P0): FX2 deliver-stage title fallback with capability_discovery_v1 ON reseals capability_selection so verifyApprovedScope passes (and counter-cases)", async () => {
    const limitsFlow = (titleAr: string, summaryAr: string): FakeStep[] =>
      planFlow().map((s) =>
        s.tool !== "propose_plan"
          ? s
          : {
              ...s,
              args: (res: Results) => {
                const a = (s.args as (r: Results) => any)(res);
                return { ...a, summary_ar: summaryAr, stages: a.stages.map((st: any) => ({ ...st, title_ar: titleAr })) };
              },
            });
    const catalog = loadTregCatalog();
    const withDiscovery = () => { const s = createMemoryStore(); Object.assign(s.settings, { [CAPABILITY_DISCOVERY_FLAG_KEY]: true }); return s; };
    const withoutDiscovery = () => { const s = createMemoryStore(); Object.assign(s.settings, { [CAPABILITY_DISCOVERY_FLAG_KEY]: false }); return s; };

    // Pin: capability record exists + unbacked condition + deliver-stage title writes all limits -> fallback title + resealed params_digest -> verifyApprovedScope ok
    const rPin = await replay({
      request: REQUEST,
      planning: limitsFlow("شركات كهروميكانيكا إيراداتها بين ١٠ و٥٠ مليون", "ستحصل على الشركات."),
      execution: () => [],
      answers: answers() as any,
      makeStore: withDiscovery,
      deps: (b: any) => ({ ...b, readMissionWords: wordsFromClient(b.client), auditModel: auditModel([]) }),
      stopAfterPlan: true,
    } as any);
    const planPin = rPin.mission.plan as any;
    expect(planPin.capability_selection).toBeTruthy();
    expect(planPin.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
    expect(verifyApprovedScope(planPin, catalog, await capabilityAnchorOf(rPin.store, rPin.missionId))).toEqual({ ok: true, checked: true });

    // Counter (a): plan WITHOUT a capability record behaves identically as before
    const rNoRec = await replay({
      request: REQUEST,
      planning: limitsFlow("شركات كهروميكانيكا إيراداتها بين ١٠ و٥٠ مليون", "ستحصل على الشركات."),
      execution: () => [],
      answers: answers() as any,
      makeStore: withoutDiscovery,
      deps: (b: any) => ({ ...b, readMissionWords: wordsFromClient(b.client), auditModel: auditModel([]) }),
      stopAfterPlan: true,
    } as any);
    const planNoRec = rNoRec.mission.plan as any;
    expect(planNoRec.capability_selection).toBeUndefined();
    expect(planNoRec.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
    expect(verifyApprovedScope(planNoRec, catalog, await capabilityAnchorOf(rNoRec.store, rNoRec.missionId))).toEqual({ ok: true, checked: false });

    // Counter (b): clean title with discovery ON stays unchanged and verifies
    const rClean = await replay({
      request: REQUEST,
      planning: limitsFlow("شركات الكهروميكانيكا في مصر", "ستحصل على الشركات."),
      execution: () => [],
      answers: answers() as any,
      makeStore: withDiscovery,
      deps: (b: any) => ({ ...b, readMissionWords: wordsFromClient(b.client), auditModel: auditModel([]) }),
      stopAfterPlan: true,
    } as any);
    const planClean = rClean.mission.plan as any;
    expect(planClean.capability_selection).toBeTruthy();
    expect(planClean.stages[0].title_ar).toBe("شركات الكهروميكانيكا في مصر");
    expect(verifyApprovedScope(planClean, catalog, await capabilityAnchorOf(rClean.store, rClean.missionId))).toEqual({ ok: true, checked: true });

    // Counter (c): flags-off (discovery OFF, llm_planner OFF, no auditModel) stays unchanged & byte-identical
    const rFlagsOff = await replay({
      request: REQUEST,
      planning: planFlow(),
      execution: () => [],
      answers: answers() as any,
      makeStore: () => { const s = createMemoryStore(); Object.assign(s.settings, { [CAPABILITY_DISCOVERY_FLAG_KEY]: false, [LLM_PLANNER_SETTING_KEY]: false }); return s; },
      stopAfterPlan: true,
    } as any);
    expect((rFlagsOff.mission.plan as any).capability_selection).toBeUndefined();
    expect((rFlagsOff.mission.plan as any).model_assumptions_ar).toBeUndefined();
    expect((rFlagsOff.mission.plan as any).assumptions_ar).toContain(CLAIM);
  });
});
