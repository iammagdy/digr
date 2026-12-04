import { describe, expect, it } from "vitest";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runPlanning, type RunnerDeps } from "../agent/src/runMission";
import { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, postsPage, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

/** DT-20261204-mission-progress-2, item 1, through the real planning run: the fake model drives the real tools, the customer's events are read back (literal Arabic, no import of the new module). */
const MODELS = { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" };
const SEARCH_1 = "نفحص المصادر المتاحة لطلبك · الفحص ١";
const SEARCH_2 = "نفحص المصادر المتاحة لطلبك · الفحص ٢";
const READ_1 = "نجرّب قراءة عينة من المصدر · القراءة ١";
describe("through the real planning run (the fake model drives the real tools)", () => {
  function setup() {
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const deps = (driver: RunnerDeps["driver"], call: unknown): RunnerDeps => ({ store, client: money.client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: call as any, models: MODELS, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined });
    return { store, deps };
  }
  const script: FakeStep[] = [
    { tool: "catalog_search", args: { words: ["posts", "search"], platform: "x", limit: 5 } },
    { tool: "describe_endpoint", args: { id: POSTS_ENDPOINT } },
    { tool: "treg_call", args: { endpoint_id: POSTS_ENDPOINT, params: { query: "قهوة", max_results: 5 }, why: "the fixture source is the one under test" } },
    { tool: "describe_endpoint", args: { id: "no.such.endpoint" } },
  ];

  it("the customer sees a line after each tool that worked, in order, and the card's sample step reads them (msn_c84f5e02b02d9c52484d wrote none)", async () => {
    const t = setup();
    t.store.missions.set("msn_p2", newMission({ id: "msn_p2", user_id: USER_ID, request_text: "أريد منشورات عن القهوة", status: "planning" }));
    const queue = [tregResult(postsPage(5), 0.025)];
    await runPlanning(t.deps(createFakeDriver(script), async () => queue.shift()!), t.store.missions.get("msn_p2")!);
    const progress = t.store.events.filter((e) => e.kind === "progress" && (e.counts?.sources !== undefined || e.counts?.samples !== undefined));
    expect(progress.map((e) => e.message_ar)).toEqual([SEARCH_1, SEARCH_2, READ_1]); // the unknown endpoint wrote nothing
    expect(progress.map((e) => e.counts)).toEqual([{ sources: 1, live_line: 1 }, { sources: 2, live_line: 1 }, { samples: 1, live_line: 1 }]);
  });

  it("the customer view reads the count of the event («عينة ١ من ٢»; these events are not internal)", () => {
    const ev = (id: number, message_ar: string, counts: Record<string, number>): EventForCustomer => ({ id, kind: "progress", message_ar, counts, created_at: "2026-12-04T14:20:00.000Z" });
    const row: MissionRowForCustomer = { id: "msn_v", status: "planning", question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-04T14:19:00.000Z" } as any;
    const v = customerMissionView({ mission: row, events: [ev(1, SEARCH_1, { sources: 1 }), ev(2, READ_1, { samples: 1, stages: 2 })], callsMade: 1, now: Date.parse("2026-12-04T14:20:05.000Z") });
    expect(v.steps[2].countAr).toBe("عينة ١ من ٢");
  });
});
