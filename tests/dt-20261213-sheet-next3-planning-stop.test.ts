import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { PLAN_STOP_COUNT_KEY, STOPPED_PLAN_STEP_TITLES_AR, customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { planStopCounts, planningStopOf } from "../agent/src/llmPlanner/planningStop";
import { runLlmPlanning } from "../agent/src/llmPlanner/run";
import { runPlanning } from "../agent/src/runMission";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

/** DT-20261213-sheet-next PR-6: the WRITER of counts.planning_stop. Only a terminal `cannot` whose stopped step is proven carries it. */
const inject = vi.hoisted(() => ({
  plan: null as null | ((deps: { probe: (id: string, p: Record<string, unknown>) => Promise<unknown>; onProgress?: (l: string, c?: Record<string, number>) => Promise<void> }) => Promise<unknown>),
  run: null as null | ((...a: unknown[]) => unknown),
}));
vi.mock("../agent/src/llmPlanner/planner", async (orig) => {
  const m = await orig<Record<string, unknown>>();
  const real = m.planWithLlm as (...a: unknown[]) => unknown;
  return { ...m, planWithLlm: (input: unknown, deps: never) => (inject.plan ? inject.plan(deps) : real(input, deps)) };
});
vi.mock("../agent/src/llmPlanner/run", async (orig) => {
  const m = await orig<Record<string, unknown>>();
  const real = m.runLlmPlanning as (...a: unknown[]) => unknown;
  return { ...m, runLlmPlanning: (...a: unknown[]) => (inject.run ? inject.run(...a) : real(...a)) };
});
afterEach(() => { inject.plan = null; inject.run = null; });

const catalog = loadTregCatalog();
const UNDERSTANDING = { decision: "plan", understanding_ar: "طلب", steps: [], unavailable: [] };
const cannot = (detail: string) => ({ kind: "cannot" as const, reason_ar: "السبب.", understanding: UNDERSTANDING, costUsd: 0.001, detail });
const PRICE_LINE = "بنجهز العدد والسعر من العينة الحقيقية.";

const runWith = async (script: Parameters<NonNullable<typeof inject.plan>>[0] extends infer D ? (deps: D) => Promise<unknown> : never) => {
  inject.plan = script as never;
  const events: Array<{ kind: string; message_ar: string; counts?: Record<string, number> }> = [];
  const store = { getFile: async () => null, putFile: async () => undefined, addEvent: async (_m: string, e: never) => { events.push(e); } } as never;
  const out = await runLlmPlanning({
    mission: { id: "msn_ps", request_text: "طلب", answer_text: null } as never, store,
    gateway: { tregCall: async () => { throw new Error("none"); } } as never,
    catalog, access: null, words: { current: ["طلب"], earlier: [] } as never, now: Date.parse("2026-12-13T10:00:00Z"),
    model: async () => null,
  }) as { kind: string; stopStep?: number };
  return { out, events };
};

describe("PR-6 A: planningStopOf (pure): the stopped step, only when proven", () => {
  it.each([
    [{ detail: "understand_failed: no answer", priceMarked: false, probes: 0 }, 1],
    [{ detail: "understand_failed: خطأ", priceMarked: true, probes: 3 }, 1],
    [{ detail: "no_step_served", priceMarked: false, probes: 0 }, 2],
    [{ detail: "no_step_served", priceMarked: false, probes: 2 }, 3],
    [{ detail: "no_step_served", priceMarked: true, probes: 2 }, 4],
    [{ detail: "no_step_served", priceMarked: true, probes: 0 }, 4],
    // COUNTERS: not known for sure => null (the card keeps its old generic end)
    [{ detail: "understand_failed: refused", priceMarked: false, probes: 0 }, null],
    [{ detail: "model_cannot", priceMarked: false, probes: 0 }, null],
    [{ detail: "ask_refused", priceMarked: false, probes: 1 }, null],
    [{ detail: "handed_over", priceMarked: true, probes: 1 }, null],
    [{ detail: "funded_no_rows", priceMarked: true, probes: 1 }, null],
    [{ detail: "too_many_questions", priceMarked: false, probes: 0 }, null],
    [{ detail: "count_unconfirmed", priceMarked: false, probes: 0 }, null],
    [{ detail: "", priceMarked: true, probes: 5 }, null],
    // COUNTER (CR P2, mutant M11): an unknown "no_*" word is NOT "no_step_served" => null, generic line byte for byte
    [{ detail: "no_something_new", priceMarked: true, probes: 3 }, null],
    [{ detail: "no_step_served_later", priceMarked: false, probes: 2 }, null],
    [{ detail: "no_", priceMarked: false, probes: 0 }, null],
  ])("%j -> %s", (facts, want) => { expect(planningStopOf(facts)).toBe(want); });

  it("the stored key is the reader's key, and each step 1..4 shows its own stopped title on the card (writer + reader contract)", () => {
    expect(PLAN_STOP_COUNT_KEY).toBe("planning_stop");
    expect(planStopCounts(2)).toEqual({ planning_stop: 2 });
    const row: MissionRowForCustomer = { id: "m", status: "unserved", question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, summary_ar: null } as never;
    for (const step of [1, 2, 3, 4] as const) {
      const ev: EventForCustomer = { id: 9, kind: "result", message_ar: "تعذّر.", counts: planStopCounts(step), created_at: "2026-12-13T10:00:30.000Z" };
      const v = customerMissionView({ mission: row, events: [ev], callsMade: 1, now: Date.parse("2026-12-13T10:02:00Z") });
      expect(v.steps[step - 1]?.titleAr).toBe(STOPPED_PLAN_STEP_TITLES_AR[step - 1]);
    }
  });
});

describe("PR-6 B: runLlmPlanning proves the step from what the planner really did", () => {
  it("no source tried, no price line => stop 2; one probe => 3; the price line => 4", async () => {
    expect((await runWith(async () => cannot("no_step_served"))).out.stopStep).toBe(2);
    expect((await runWith(async (d) => { await d.probe("e1", {}).catch(() => undefined); return cannot("no_step_served"); })).out.stopStep).toBe(3);
    expect((await runWith(async (d) => { await d.onProgress?.(PRICE_LINE, { planning_price: 1 }); return cannot("no_step_served"); })).out.stopStep).toBe(4);
  });
  it("COUNTER: a plain progress line (no planning_price count) does not mark the price step; two probes count as 'sampled' only", async () => {
    const r = await runWith(async (d) => { await d.onProgress?.("فهمنا طلبك"); await d.onProgress?.("x", { plan_part: 1 }); return cannot("no_step_served"); });
    expect(r.out.stopStep).toBe(2);
  });
  it("COUNTER: model_cannot, ask_refused, handed_over, understand_failed: refused => no stopStep at all (key absent)", async () => {
    for (const d of ["model_cannot", "ask_refused", "handed_over", "understand_failed: refused"]) {
      const r = await runWith(async (x) => { await x.onProgress?.(PRICE_LINE, { planning_price: 1 }); return cannot(d); });
      expect("stopStep" in r.out, d).toBe(false);
    }
  });
  it("COUNTER (M11): an unknown no_* failure code (no_something_new) carries no stopStep through runLlmPlanning", async () => {
    const r = await runWith(async (x) => { await x.probe("e1", {}).catch(() => undefined); await x.onProgress?.(PRICE_LINE, { planning_price: 1 }); return cannot("no_something_new"); });
    expect(r.out.kind).toBe("cannot");
    expect("stopStep" in r.out).toBe(false);
  });
  it("COUNTER: a plan and a question never carry a stopStep", async () => {
    expect("stopStep" in (await runWith(async () => ({ kind: "plan", plan: {}, understanding: UNDERSTANDING, costUsd: 0 }))).out).toBe(false);
    expect("stopStep" in (await runWith(async () => ({ kind: "question", question_ar: "؟", options_ar: [], understanding: UNDERSTANDING, costUsd: 0 }))).out).toBe(false);
  });
  it("the planner's own progress events keep their counts: run.ts adds NO planning_stop event of its own", async () => {
    const r = await runWith(async (d) => { await d.onProgress?.(PRICE_LINE, { planning_price: 1 }); return cannot("no_step_served"); });
    const progress = r.events.filter((e) => e.kind === "progress");
    expect(progress).toHaveLength(1);
    expect(progress[0]!.counts).toEqual({ planning_price: 1 });
    expect(JSON.stringify(r.events)).not.toContain("planning_stop");
  });
  it("END TO END with the real planner (no stub): the model gives no answer => understand_failed => stop 1", async () => {
    inject.plan = null;
    const store = { getFile: async () => null, putFile: async () => undefined, addEvent: async () => undefined } as never;
    const out = await runLlmPlanning({
      mission: { id: "msn_e2e", request_text: "طلب", answer_text: null } as never, store, gateway: { tregCall: async () => { throw new Error("none"); } } as never,
      catalog, access: null, words: { current: ["طلب"], earlier: [] } as never, now: Date.parse("2026-12-13T10:00:00Z"), model: async () => null,
    }) as { kind: string; detail?: string; stopStep?: number };
    expect(out.kind).toBe("cannot");
    expect(out.detail).toMatch(/^understand_failed: /);
    expect(out.stopStep).toBe(1);
  });
});

describe("PR-6 C: runMission writes the mark on the terminal result event only", () => {
  const plan = async (injected: unknown) => {
    const store = createMemoryStore();
    const m = newMission({ id: "msn_ps_c", user_id: USER_ID, status: "planning", request_text: "طلب" });
    store.missions.set(m.id, m);
    inject.run = async () => injected;
    await runPlanning({
      store, client: fakeMoneyClient().client, catalog, driver: createFakeDriver([]), recorder: fakeRecorder().recorder, commit: fakeRecorder().commit,
      call: async () => { throw new Error("no call expected"); }, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, plannerModel: async () => ({ input: null, costUsd: 0 }),
    }, m);
    return { store, mission: store.missions.get(m.id)! };
  };
  const SENTENCE = "السبب. لم يُخصم منك شيء.";
  it.each([1, 2, 3, 4] as const)("a cannot with stopStep %s => the ONE result event carries its planning_stop; status and summary are as before", async (step) => {
    const { store, mission } = await plan({ ...cannot("no_step_served"), asked: 0, stopStep: step });
    const results = store.events.filter((e) => e.kind === "result");
    expect(results).toHaveLength(1);
    expect(results[0]!.counts).toEqual({ planning_stop: step });
    expect(mission.status).toBe("unserved");
    expect(mission.summary_ar).toBe(SENTENCE);
    expect(results[0]!.message_ar).toBe(SENTENCE);
    expect(store.events.filter((e) => e.counts && "planning_stop" in e.counts)).toHaveLength(1);
  });
  it("COUNTER: a cannot without stopStep => the result event has no planning_stop (as before)", async () => {
    const { store } = await plan({ ...cannot("model_cannot"), asked: 0 });
    const results = store.events.filter((e) => e.kind === "result");
    expect(results).toHaveLength(1);
    expect(results[0]!.counts).toEqual({});
  });
  it("COUNTER (M11): an unknown no_* code with no stopStep => no planning_stop and the sentence is byte for byte today's", async () => {
    const { store, mission } = await plan({ ...cannot("no_something_new"), asked: 0 });
    const results = store.events.filter((e) => e.kind === "result");
    expect(results).toHaveLength(1);
    expect(results[0]!.counts).toEqual({});
    expect(results[0]!.message_ar).toBe(SENTENCE);
    expect(mission.summary_ar).toBe(SENTENCE);
  });
  it("COUNTER: the planner throwing (no result at all) writes no mark", async () => {
    const store = createMemoryStore();
    const m = newMission({ id: "msn_ps_t", user_id: USER_ID, status: "planning", request_text: "طلب" });
    store.missions.set(m.id, m);
    inject.run = async () => { throw new Error("boom"); };
    await runPlanning({ store, client: fakeMoneyClient().client, catalog, driver: createFakeDriver([]), recorder: fakeRecorder().recorder, commit: fakeRecorder().commit, call: async () => { throw new Error("x"); }, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, plannerModel: async () => ({ input: null, costUsd: 0 }) }, m);
    expect(store.events.filter((e) => e.counts && "planning_stop" in e.counts)).toHaveLength(0);
  });
  it("the writer sits in ONE place in runMission.ts (the cannot branch) and nothing else in agent/src writes the key", () => {
    const run = readFileSync("agent/src/runMission.ts", "utf8");
    expect(run.match(/planStopCounts\(/g)).toHaveLength(1);
    expect(run.match(/planning_stop/g)).toBeNull();
  });
});
