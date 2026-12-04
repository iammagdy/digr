import { describe, expect, it } from "vitest";
import { RAW_PATH } from "../agent/src/gateway";
import { runEngine } from "../agent/src/engine/run";
import { createSourceGateway, stageScopeOf } from "../agent/src/engine/sourceGateway";
import { ItemStore } from "../agent/src/items/itemStore";
import { runMap } from "../agent/src/llmPlanner/planner";
import { runLlmPlanning } from "../agent/src/llmPlanner/run";
import { createMemoryStore } from "../agent/src/memoryStore";
import { PARSERS } from "../src/lib/agentMission/sources";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { approvingResearchReviewer } from "./helpers/researchReviewer";

const catalog = loadTregCatalog();
const NOW = Date.parse("2026-12-03T12:00:00Z");
const flagged = () => Object.values(PARSERS).filter((p) => p.plannable === true);
const noWeb = () => { throw new Error("not used"); };

/** N2 (Code Reviewer, catalog-all G1r2): the parser tests stop at the plan. This pins the next hop: the plan the model writes for a flagged parser is run by the real engine and delivers rows. */
describe("DT-20261204 N2: an approved parser plan executes through the engine", () => {
  it.each(flagged().map((p) => [p.id, p] as const))("%s: plan, then runEngine delivers rows through the parser", async (_id, target) => {
    const files = new Map<string, string>();
    const planStore = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); }, addEvent: async () => undefined } as never;
    const step = { key: "s1", title_ar: "العناصر", platform: target.platform, capability: target.capability, parent: null, deliver: true, count: { total: 5, all: false }, topic: "x", search_terms: [] };
    const plan1 = { decision: "plan", understanding_ar: "طلب", assumptions_ar: [], steps: [step] };
    const answers: Record<string, unknown[]> = {
      request_plan: [plan1, plan1],
      tool_choice: [{ options: [{ endpoint_id: target.id, params_json: JSON.stringify({ url: "https://acme.example/contact" }) }] }],
      field_map: [{ fields: { id: ["email"], title: ["email"], link: ["email"], text: ["email"] }, extra: [] }],
    };
    const rows = (tag: string) => Array.from({ length: 5 }, (_, k) => ({ email: `${tag}${k}@acme.example` }));
    let sampleCalls = 0;
    const planningWeb = {
      async parsePage() { sampleCalls += 1; const id = `call_${sampleCalls}`; files.set(RAW_PATH(id), JSON.stringify({ rows: rows("p") })); return { ok: true as const, call_id: id, rows_in_page: 5, shape: null, first_rows: [], saved: id }; },
      webSearch: noWeb, webScrape: noWeb, peopleSearch: noWeb,
    };
    const planned = await runLlmPlanning({
      mission: { id: "msn_n2", request_text: "هات إيميلات شركة من صفحة التواصل", answer_text: null } as never, store: planStore,
      gateway: { tregCall: async () => { throw new Error("no catalog call expected"); } } as never,
      catalog, access: null, words: { current: ["هات إيميلات شركة من صفحة التواصل"], earlier: [] } as never, now: NOW,
      web: planningWeb as never, webAvailable: { contextdev: true },
      model: async ({ tool }) => { const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next, costUsd: 0.001 }; },
    });
    expect(planned.kind, `${target.id} planned`).toBe("plan");
    if (planned.kind !== "plan") return;
    const plan = planned.plan;
    const stageKey = plan.stages[0]!.key;
    expect(plan.stages[0]!.endpoint_id).toBe(target.id);

    const store = createMemoryStore();
    const missionId = "msn_n2_exec";
    const items = await ItemStore.open(store, missionId);
    const parseCalls: Array<Record<string, unknown>> = [];
    const web = {
      async parsePage(args: Record<string, unknown>) {
        parseCalls.push(args);
        const id = `ex_${parseCalls.length}`;
        await store.putFile(missionId, RAW_PATH(id), JSON.stringify({ rows: rows(`e${parseCalls.length}_`) }), "application/json");
        return { ok: true as const, call_id: id, rows_in_page: 5, next_cursor: null };
      },
      webSearch: noWeb, webScrape: noWeb, peopleSearch: noWeb,
    };
    const gateway = { async tregCall() { return { ok: false as const, failed: true, http_status: 500, message: "no catalog call expected" }; } };
    const sources = createSourceGateway({ gateway: gateway as never, web: web as never, scope: stageScopeOf(plan), budget: { spentUsd: () => 0 } });
    await runEngine({
      reviewer: approvingResearchReviewer(), items, store, plan, missionId, gateway: gateway as never, sources,
      sandbox: async (code: string, inputs: Record<string, unknown>) => ({ ok: true, resultJson: JSON.stringify(runMap(code, Object.values(inputs)[0] as never)), logs: [] }),
      addEvent: async () => undefined, now: () => NOW, deadlineMs: NOW + 3_600_000, sleep: async () => undefined, redesignStages: new Set([stageKey]),
    } as never);

    expect(parseCalls.length, "the engine called the chosen parser").toBeGreaterThan(0);
    expect(parseCalls.every((c) => c.parser === target.name), "only the chosen parser was called").toBe(true);
    expect(items.acceptedRows(stageKey).length, "rows were accepted").toBeGreaterThan(0);
  });

  it("COUNTER: the data is not empty (an empty loop would pass for nothing)", () => {
    expect(flagged().length).toBeGreaterThanOrEqual(4);
  });
});
