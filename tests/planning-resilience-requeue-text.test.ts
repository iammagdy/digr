import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import type { ModelDriver } from "../agent/src/driver";
import { REQUEUE_MESSAGE_AR, runMissionSafely, type RequeueCause, type RunnerDeps } from "../agent/src/runMission";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261205-planning-resilience B. Live msn_c2f1b17caccf998cba2f: a planning run stopped at the dyno's memory limit was requeued with «وستُستأنف تلقائيًا من حيث وصلت», but the next worker planned again from the first step
 * («الفحص ١» again, the model paid twice). The sentence of a PLANNING requeue must be true; an EXECUTION requeue continues from its saved rows and keeps its sentence.
 */
afterEach(() => { vi.unstubAllGlobals(); });
const MODELS = { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" };
const FROM_WHERE = "من حيث وصلت";
const CAUSES: RequeueCause[] = ["memory", "error", "restart"];

function setup(driver: ModelDriver, over: Partial<RunnerDeps> = {}) {
  const store = createMemoryStore();
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const call = vi.fn(async () => { throw new Error("no provider call in this test"); });
  const deps: RunnerDeps = { store, client: money.client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: call as any, models: MODELS, resolveAccess: async () => NOT_ADMIN, ...over };
  store.missions.set("msn_b1", newMission({ id: "msn_b1", user_id: USER_ID, request_text: "عايز المقر الرئيسي والموقع لثلاث شركات", status: "planning", worker_id: "w1", lease_until: new Date(Date.now() + 60_000).toISOString() }));
  return { store, deps };
}
const driverEnding = (out: { stop: string; error?: string }): ModelDriver => ({ run: async () => ({ llmCostUsd: 0.0075, turns: 3, stop: out.stop, ...(out.error ? { error: out.error } : {}) }) });
const lastEvent = (store: ReturnType<typeof createMemoryStore>) => store.events[store.events.length - 1];

describe("B — the text of a requeue is true for the phase that goes back", () => {
  it("must-pass: the planning sentence of every cause says the planning starts again from the beginning, with no charge, and none says it resumes from where it reached (exact texts)", () => {
    for (const cause of CAUSES) expect(REQUEUE_MESSAGE_AR[cause].queued).toBe("سنعيد التخطيط لطلبك من البداية دون خصم."); // the Designer's exact sentence (COPY.md)
    for (const cause of CAUSES) {
      expect(REQUEUE_MESSAGE_AR[cause].queued).not.toContain(FROM_WHERE);
      expect(REQUEUE_MESSAGE_AR[cause].queued).toContain("سنعيد التخطيط لطلبك من البداية");
    }
  });

  it("counter: the EXECUTION sentence of every cause is exactly what it was (it continues from the rows it saved)", () => {
    expect(REQUEUE_MESSAGE_AR.memory.approved).toBe("تأجّلت مهمتك قليلًا بسبب ضغط على الخدمة، وستُستأنف تلقائيًا من حيث وصلت.");
    expect(REQUEUE_MESSAGE_AR.error.approved).toBe("تعثّرت الخطوة الأخيرة مؤقتًا، وستُستأنف مهمتك تلقائيًا من حيث وصلت.");
    expect(REQUEUE_MESSAGE_AR.restart.approved).toBe("أُعيد تشغيل الخدمة أثناء العمل على مهمتك، وستُستأنف تلقائيًا من حيث وصلت.");
  });

  it("every sentence passes the customer-text check (no Latin word, no failure word, no money claim)", () => {
    for (const cause of CAUSES) for (const status of ["queued", "approved"] as const) expect(checkCustomerText(REQUEUE_MESSAGE_AR[cause][status]).issues).toEqual([]);
  });

  it.each([
    ["memory", () => driverEnding({ stop: "memory" }), {}],
    ["restart", () => driverEnding({ stop: "error", error: "Claude Code process exited with code 143" }), {}],
    ["error", () => driverEnding({ stop: "end" }), { resolveAccess: async () => { throw new Error("the account service is down"); } }],
  ] as Array<[RequeueCause, () => ModelDriver, Partial<RunnerDeps>]>)("must-pass: a planning run requeued for «%s» writes the planning sentence on the mission, not the execution one", async (cause, driver, over) => {
    const t = setup(driver(), over);
    await runMissionSafely(t.deps, t.store.missions.get("msn_b1")!);
    expect(t.store.missions.get("msn_b1")).toMatchObject({ status: "queued", worker_id: null });
    expect(lastEvent(t.store)).toMatchObject({ kind: "system", message_ar: REQUEUE_MESSAGE_AR[cause].queued, counts: { requeued: 1 } });
  });
});
