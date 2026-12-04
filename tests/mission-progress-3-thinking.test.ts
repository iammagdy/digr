import { afterEach, describe, expect, it, vi } from "vitest";
import { checkCustomerText } from "../src/lib/agentMission/text";
import type { ToolSpec } from "../agent/src/tools";
import type { MissionEventInput } from "../agent/src/types";
import { THINKING_FIRST_AFTER_MS, THINKING_SECOND_AFTER_MS, createThinkingWatch, newSourceProgressState, thinkingLineAr, withSourceProgress } from "../agent/src/discoveryProgress";

/**
 * DT-20261204-mission-progress-3, item 1. Live 5/5 run 3: 35 s on «القراءة ٣» with only the «منذ N ثانية» tick, because the model was thinking between two tool calls. Now code writes
 * an honest line after 10 s of that quiet, and a second, different one 15 s later; the next tool call or the end of the run cancels them.
 */
const LINE_1 = "نراجع ما وصلنا إليه ونحدد الخطوة التالية";
const LINE_2 = "ما زلنا نراجع ما وصلنا إليه قبل الخطوة التالية";

/** A scheduler of our own: nothing runs until the test says how much time passed (the production watch uses the same two functions with setTimeout). */
function manualClock() {
  let now = 0; let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (h: unknown) => { timers.delete(h as number); },
    pending: () => timers.size,
    advance: async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at; timers.delete(due[0]); due[1].fn();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      }
      now = end;
    },
  };
}
const tool = (name: string, result: Record<string, unknown> = { ok: true }): ToolSpec => ({ name, description: "", params: {}, phases: ["planning"], handler: async () => result });

describe("the thinking watch (unit)", () => {
  it("a source call that returned and then 10 s of quiet writes line 1 with {thinking:1, live_line:1}; 15 s later line 2; then nothing more", async () => {
    const clock = manualClock(); const events: MissionEventInput[] = [];
    const watch = createThinkingWatch({ addEvent: async (e) => { events.push(e); }, ...clock });
    watch.arm();
    await clock.advance(THINKING_FIRST_AFTER_MS - 1);
    expect(events).toEqual([]);
    await clock.advance(1);
    expect(events).toEqual([{ kind: "progress", message_ar: LINE_1, counts: { thinking: 1, live_line: 1 } }]);
    await clock.advance(THINKING_SECOND_AFTER_MS);
    expect(events.map((e) => e.message_ar)).toEqual([LINE_1, LINE_2]);
    expect(events[1].counts).toEqual({ thinking: 2, live_line: 1 });
    await clock.advance(10 * 60_000);
    expect(events).toHaveLength(2);
    expect(clock.pending()).toBe(0);
  });
  it("COUNTER: the next tool call cancels it (a gap that ended writes nothing), also between line 1 and line 2", async () => {
    const clock = manualClock(); const events: MissionEventInput[] = [];
    const watch = createThinkingWatch({ addEvent: async (e) => { events.push(e); }, ...clock });
    watch.arm(); await clock.advance(9_000); watch.disarm(); await clock.advance(60_000);
    expect(events).toEqual([]);
    watch.arm(); await clock.advance(THINKING_FIRST_AFTER_MS); watch.disarm(); await clock.advance(60_000);
    expect(events.map((e) => e.message_ar)).toEqual([LINE_1]);
    expect(clock.pending()).toBe(0);
  });
  it("COUNTER: arming again restarts the count (one timer, never two), and a disposed watch writes nothing and cannot be armed", async () => {
    const clock = manualClock(); const events: MissionEventInput[] = [];
    const watch = createThinkingWatch({ addEvent: async (e) => { events.push(e); }, ...clock });
    watch.arm(); await clock.advance(6_000); watch.arm();
    expect(clock.pending()).toBe(1);
    await clock.advance(6_000);
    expect(events).toEqual([]);
    watch.dispose(); await clock.advance(120_000);
    expect(events).toEqual([]);
    watch.arm();
    expect(clock.pending()).toBe(0);
  });
  it("COUNTER: a write that throws is swallowed (the run never fails on a line)", async () => {
    const clock = manualClock();
    const watch = createThinkingWatch({ addEvent: async () => { throw new Error("db down"); }, ...clock });
    watch.arm();
    await expect(clock.advance(60_000)).resolves.toBeUndefined();
  });
  it("the two sentences pass the customer-text check, carry no digit, no Latin letter, no time word and no source name", () => {
    for (const line of [thinkingLineAr(1), thinkingLineAr(2)]) {
      expect(checkCustomerText(line).issues).toEqual([]);
      expect(line).not.toMatch(/[A-Za-z0-9٠-٩]|ثانية|ثوان|دقيق|لحظ/);
    }
    expect(thinkingLineAr(1)).toBe(LINE_1);
    expect(thinkingLineAr(2)).toBe(LINE_2);
  });
});

describe("the wrapper arms and disarms the watch", () => {
  const run = async (calls: Array<[string, Record<string, unknown>?]>, advanceAfter: number) => {
    const clock = manualClock(); const events: MissionEventInput[] = [];
    const addEvent = async (e: MissionEventInput) => { events.push(e); };
    const tools = ["catalog_search", "treg_call", "web_scrape", "run_code", "report_progress", "propose_plan"].map((n) => tool(n, calls.find((c) => c[0] === n)?.[1] ?? { ok: true }));
    const wrapped = withSourceProgress(tools, { addEvent, state: newSourceProgressState(), watch: createThinkingWatch({ addEvent, ...clock }) });
    for (const [name] of calls) await wrapped.find((t) => t.name === name)!.handler({});
    await clock.advance(advanceAfter);
    return { events: events.map((e) => e.message_ar), pending: clock.pending() };
  };
  it("after a source call that worked: its own line, then 10 s later the thinking line", async () => {
    const r = await run([["treg_call"]], 10_000);
    expect(r.events).toEqual(["نجرّب قراءة عينة من المصدر · القراءة ١", LINE_1]);
  });
  it("after a source call that FAILED the model also thinks: no source line, but the thinking line comes", async () => {
    const r = await run([["web_scrape", { ok: false, error: "refused" }]], 10_000);
    expect(r.events).toEqual([LINE_1]);
  });
  it("COUNTER: a tool call that starts inside the gap (any tool, source or not) cancels it, and a non-source tool does not arm it", async () => {
    expect((await run([["treg_call"], ["run_code"]], 60_000)).events).toEqual(["نجرّب قراءة عينة من المصدر · القراءة ١"]);
    expect((await run([["run_code"]], 60_000)).events).toEqual([]);
    expect((await run([["treg_call"], ["propose_plan"]], 60_000)).pending).toBe(0);
  });
  it("COUNTER: with no watch given the wrapper behaves exactly as before (non-source tools are returned untouched)", async () => {
    const t = tool("run_code");
    const wrapped = withSourceProgress([t], { addEvent: async () => undefined, state: newSourceProgressState() });
    expect(wrapped[0]).toBe(t);
  });
});

describe("N1: the timer is armed only when NO call is in flight (parallel calls)", () => {
  const deferred = () => { let resolve!: (v: Record<string, unknown>) => void; const promise = new Promise<Record<string, unknown>>((r) => { resolve = r; }); return { promise, resolve }; };
  const setup = () => {
    const clock = manualClock(); const events: MissionEventInput[] = [];
    const addEvent = async (e: MissionEventInput) => { events.push(e); };
    const slow = deferred();
    const tools: ToolSpec[] = [
      { name: "treg_call", description: "", params: {}, phases: ["planning"], handler: () => slow.promise },
      tool("catalog_search"), tool("run_code"),
      { name: "web_scrape", description: "", params: {}, phases: ["planning"], handler: async () => { throw new Error("boom"); } },
    ];
    const wrapped = withSourceProgress(tools, { addEvent, state: newSourceProgressState(), watch: createThinkingWatch({ addEvent, ...clock }) });
    const call = (name: string) => wrapped.find((t) => t.name === name)!.handler({});
    return { clock, events, slow, call, thinking: () => events.filter((e) => e.counts?.thinking !== undefined).map((e) => e.message_ar) };
  };
  it("MUST PASS: a fast call returns while a slow read is still running -> NO thinking line, however long the slow one takes; it comes 10 s after the slow one returns", async () => {
    const t = setup();
    const slowCall = t.call("treg_call");
    await t.call("catalog_search");
    await t.clock.advance(5 * 60_000);
    expect(t.thinking()).toEqual([]);
    expect(t.clock.pending()).toBe(0);
    t.slow.resolve({ ok: true });
    await slowCall;
    await t.clock.advance(9_999);
    expect(t.thinking()).toEqual([]);
    await t.clock.advance(1);
    expect(t.thinking()).toEqual([LINE_1]);
  });
  it("COUNTERS: a non-source tool still running also blocks it; a call that THROWS does not leave the count stuck (the next call arms again); sequential calls arm as before", async () => {
    const t = setup();
    const slowCall = t.call("treg_call");
    await t.call("run_code");
    await t.clock.advance(60_000);
    expect(t.thinking()).toEqual([]);
    t.slow.resolve({ ok: true }); await slowCall;
    await t.clock.advance(10_000);
    expect(t.thinking()).toEqual([LINE_1]);
    const u = setup();
    await expect(u.call("web_scrape")).rejects.toThrow("boom");
    await u.call("catalog_search");
    await u.clock.advance(10_000);
    expect(u.thinking()).toEqual([LINE_1]);
  });
});

describe("through the real planning run", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("the model thinks for 35 s after the third read: the customer gets «نراجع…» at +10 s and «ما زلنا…» at +25 s (live run 3 had nothing), and a run that ended leaves no timer", async () => {
    const { loadTregCatalog } = await import("../src/lib/treg/catalog");
    const { createMemoryStore, newMission } = await import("../agent/src/memoryStore");
    const { runPlanning } = await import("../agent/src/runMission");
    const { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, postsPage, tregResult } = await import("./helpers/agentHarness");
    const { fakeMoneyClient } = await import("./helpers/agentMoney");
    const { PLANNING_NUDGE } = await import("../agent/src/nudge");
    vi.useFakeTimers();
    const store = createMemoryStore(); const money = fakeMoneyClient(); const rec = fakeRecorder();
    store.missions.set("msn_p3", newMission({ id: "msn_p3", user_id: USER_ID, request_text: "أريد منشورات عن القهوة", status: "planning" }));
    const queue = [tregResult(postsPage(5), 0.025)];
    const driver = {
      run: async (input: any) => {
        if (String(input.userPrompt).includes(PLANNING_NUDGE)) return { llmCostUsd: 0, turns: 0, stop: "end" };
        await input.tools.find((t: ToolSpec) => t.name === "treg_call")!.handler({ endpoint_id: POSTS_ENDPOINT, params: { query: "قهوة", max_results: 5 }, why: "the fixture source is the one under test" });
        await new Promise((r) => setTimeout(r, 35_000)); // the model thinks
        return { llmCostUsd: 0, turns: 1, stop: "end" };
      },
    };
    const deps: any = { store, client: money.client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: async () => queue.shift()!, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN };
    const done = runPlanning(deps, store.missions.get("msn_p3")!);
    await vi.advanceTimersByTimeAsync(36_000);
    await done;
    const lines = store.events.filter((e) => e.kind === "progress").map((e) => e.message_ar);
    expect(lines).toContain(LINE_1);
    expect(lines).toContain(LINE_2);
    expect(lines.indexOf(LINE_1)).toBeGreaterThan(lines.indexOf("نجرّب قراءة عينة من المصدر · القراءة ١"));
    const before = store.events.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(store.events.length).toBe(before); // nothing is written after the run
    expect(vi.getTimerCount()).toBe(0);
  });

  it("COUNTER: the run ENDS 3 s after the last read (the watch is still armed): nothing is written after it, and no timer is left (dispose in runOnce's finally)", async () => {
    const { loadTregCatalog } = await import("../src/lib/treg/catalog");
    const { createMemoryStore, newMission } = await import("../agent/src/memoryStore");
    const { runPlanning } = await import("../agent/src/runMission");
    const { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, postsPage, tregResult } = await import("./helpers/agentHarness");
    const { fakeMoneyClient } = await import("./helpers/agentMoney");
    const { PLANNING_NUDGE } = await import("../agent/src/nudge");
    vi.useFakeTimers();
    const store = createMemoryStore(); const money = fakeMoneyClient(); const rec = fakeRecorder();
    store.missions.set("msn_p3b", newMission({ id: "msn_p3b", user_id: USER_ID, request_text: "أريد منشورات عن القهوة", status: "planning" }));
    const queue = [tregResult(postsPage(5), 0.025)];
    const driver = {
      run: async (input: any) => {
        if (String(input.userPrompt).includes(PLANNING_NUDGE)) return { llmCostUsd: 0, turns: 0, stop: "end" };
        await input.tools.find((t: ToolSpec) => t.name === "treg_call")!.handler({ endpoint_id: POSTS_ENDPOINT, params: { query: "قهوة", max_results: 5 }, why: "the fixture source is the one under test" });
        await new Promise((r) => setTimeout(r, 3_000));
        return { llmCostUsd: 0, turns: 1, stop: "end" };
      },
    };
    const deps: any = { store, client: money.client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: async () => queue.shift()!, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN };
    const done = runPlanning(deps, store.missions.get("msn_p3b")!);
    await vi.advanceTimersByTimeAsync(4_000);
    await done;
    const before = store.events.length;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(store.events.length).toBe(before);
    expect(store.events.map((e) => e.message_ar)).not.toContain(LINE_1);
  });
});
