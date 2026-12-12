import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RAW_PATH } from "../agent/src/gateway";
import { runLlmPlanning } from "../agent/src/llmPlanner/run";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { PARSERS } from "../src/lib/agentMission/sources";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { createReadWatch, readFailureCode, startMissionPolling } from "../src/lib/missionPoller";

/**
 * DT-20261204-mission-progress (D-0447, S5 + S2). Live test #8: the card stayed on «بنجرب عينة صغيرة» for the 60–90 s the worker spent on the price.
 * S5: the planner marks the progress line that starts the price step with a count ({planning_price: 1}); the card view reads THAT (no text match) and shows «بنجهز السعر» as running.
 */
const CREATED = "2026-12-04T10:00:00.000Z";
const NOW = Date.parse("2026-12-04T10:02:00.000Z");
const PRICE_LINE = "بنجهز العدد والسعر من العينة الحقيقية.";
const row = (status: string, plan_public: unknown = null): MissionRowForCustomer => ({ id: "msn_t", status, question_ar: null, plan_public, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: CREATED });
const ev = (id: number, kind: string, counts: Record<string, number> | null, message_ar = "نص"): EventForCustomer => ({ id, kind, message_ar, counts, created_at: "2026-12-04T10:00:30.000Z" });
const states = (v: { steps: Array<{ state: string }> }) => v.steps.slice(0, 4).map((s) => s.state);
const PLAN = { stages: [{ key: "s", title_ar: "الصفحات", deliver: true, rows: 5, planned_rows: 5, sample_rows: [], columns: [] }], price: { max_charge_points: 200, reserve_points: 200 } };

describe("S5 (view): the price step is the running step once the planner says the price has started", () => {
  const priced = [ev(1, "progress", null, "فهمنا طلبك"), ev(2, "progress", { planning_price: 1 }, PRICE_LINE)];
  it("MP1 sample read + price line: [done, done, done, running] (fails on main: step 3 stays running)", () => {
    expect(states(customerMissionView({ mission: row("planning"), events: priced, callsMade: 2, now: NOW }))).toEqual(["done", "done", "done", "running"]);
  });
  it("MP2 counter: sample read, no price line yet: [done, done, running, waiting] as on main", () => {
    expect(states(customerMissionView({ mission: row("planning"), events: [priced[0]!], callsMade: 1, now: NOW }))).toEqual(["done", "done", "running", "waiting"]);
  });
  it("MP3 counter: the SAME words without the count do not start the step (no text matching)", () => {
    expect(states(customerMissionView({ mission: row("planning"), events: [ev(1, "progress", null, PRICE_LINE)], callsMade: 2, now: NOW }))).toEqual(["done", "done", "running", "waiting"]);
  });
  it("MP4 counter: «عينة ١ من ٢» is still shown while samples run (counts.samples / counts.stages, no price line)", () => {
    const v = customerMissionView({ mission: row("planning"), events: [ev(1, "call", { samples: 1, stages: 2 })], callsMade: 1, now: NOW });
    expect(v.steps[2]).toMatchObject({ state: "running", countAr: "عينة ١ من ٢" });
  });
  it("MP5 the plan is stored: every step is done", () => {
    const v = customerMissionView({ mission: row("plan_ready", PLAN), events: [...priced, ev(3, "plan", { stages: 1 })], callsMade: 2, now: NOW });
    expect(states(v)).toEqual(["done", "done", "done", "done"]);
  });
  it.each(["unserved", "failed", "cancelled"])("MP6 counter: a mission that ENDS (%s) after the price line shows no running step", (status) => {
    const v = customerMissionView({ mission: row(status), events: priced, callsMade: 2, now: NOW });
    expect(v.steps.slice(0, 4).map((s) => s.state)).not.toContain("running");
    expect(v.steps[3].state).not.toBe("done");
  });
  it("MP7 counter: a question after the price line shows no running step", () => {
    const v = customerMissionView({ mission: row("needs_input", { question_options: ["١٠"] }), events: [...priced, ev(3, "question", null)], callsMade: 2, now: NOW });
    expect(states(v)).not.toContain("running");
  });
  it("MP8 the steps are always checked in order (price line without a counted call is still in order)", () => {
    const v = customerMissionView({ mission: row("planning"), events: priced, callsMade: 0, now: NOW });
    let open = false;
    for (const s of v.steps.slice(0, 4)) { if (s.state !== "done") open = true; else expect(open).toBe(false); }
    expect(states(v)).toEqual(["done", "done", "done", "running"]);
  });
  it("MP13 (B1) question -> answer -> re-plan resets the price step until a new price line arrives", () => {
    const replan = [...priced, ev(3, "question", null), ev(4, "answer", null), ev(5, "progress", null, "فهمنا طلبك"), ev(6, "call", { samples: 1, stages: 2 })];
    const duringReplan = customerMissionView({ mission: row("planning"), events: replan, callsMade: 1, now: NOW });
    expect(states(duringReplan)).toEqual(["done", "done", "running", "waiting"]);
    expect(duringReplan.steps[2]).toMatchObject({ countAr: "عينة ١ من ٢" });
    const rePriced = customerMissionView({ mission: row("planning"), events: [...replan, ev(7, "progress", { planning_price: 1 }, PRICE_LINE)], callsMade: 2, now: NOW });
    expect(states(rePriced)).toEqual(["done", "done", "done", "running"]);
  });
  it("MP13b (launch-next 4b) question -> answer as the LAST event: the price step is not shown (the customer's answer came after the price line)", () => {
    const v = customerMissionView({ mission: row("planning"), events: [...priced, ev(3, "question", null), ev(4, "answer", null)], callsMade: 2, now: NOW });
    expect(states(v)).toEqual(["done", "done", "running", "waiting"]);
  });
  it("MP13c (launch-next 4b) counter: a flagged line followed by a later plain progress line (no answer) is no longer the price step; only the LATEST progress line counts", () => {
    const v = customerMissionView({ mission: row("planning"), events: [...priced, ev(3, "progress", null, "فهمنا طلبك")], callsMade: 2, now: NOW });
    expect(states(v)).toEqual(["done", "done", "running", "waiting"]);
  });
});

describe("S5 (worker): the planner writes the count on the price line only, after the samples", () => {
  const catalog = loadTregCatalog();
  const target = Object.values(PARSERS).find((p) => p.plannable === true)!;
  it("MP9 exactly one progress event carries {planning_price:1}; it is the last progress event and comes after the sample read; the others carry no counts", async () => {
    const files = new Map<string, string>();
    const events: Array<{ kind: string; message_ar: string; counts?: Record<string, number> }> = [];
    let sampleCalls = 0;
    let samplesAtPriceLine = -1;
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); },
      addEvent: async (_m: string, e: { kind: string; message_ar: string; counts?: Record<string, number> }) => { events.push(e); if (e.counts?.planning_price === 1) samplesAtPriceLine = sampleCalls; } } as never;
    const step = { key: "s1", title_ar: "العناصر", platform: target.platform, capability: target.capability, parent: null, deliver: true, count: { total: 5, all: false }, topic: "x", search_terms: [] };
    const plan1 = { decision: "plan", understanding_ar: "طلب", assumptions_ar: [], steps: [step] };
    const answers: Record<string, unknown[]> = {
      request_plan: [plan1, plan1],
      tool_choice: [{ options: [{ endpoint_id: target.id, params_json: JSON.stringify({ url: "https://acme.example/contact" }) }] }],
      field_map: [{ fields: { id: ["email"], title: ["email"], link: ["email"], text: ["email"] }, extra: [] }],
    };
    const noWeb = () => { throw new Error("not used"); };
    const web = { async parsePage() { sampleCalls += 1; const id = `call_${sampleCalls}`; files.set(RAW_PATH(id), JSON.stringify({ rows: Array.from({ length: 5 }, (_, k) => ({ email: `p${k}@acme.example` })) })); return { ok: true as const, call_id: id, rows_in_page: 5, shape: null, first_rows: [], saved: id }; }, webSearch: noWeb, webScrape: noWeb, peopleSearch: noWeb };
    const planned = await runLlmPlanning({
      mission: { id: "msn_mp9", request_text: "هات إيميلات شركة من صفحة التواصل", answer_text: null } as never, store,
      gateway: { tregCall: async () => { throw new Error("no catalog call expected"); } } as never,
      catalog, access: null, words: { current: ["هات إيميلات شركة من صفحة التواصل"], earlier: [] } as never, now: Date.parse("2026-12-04T10:00:00Z"),
      web: web as never, webAvailable: { contextdev: true },
      model: async ({ tool }) => { const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next, costUsd: 0.001 }; },
    });
    expect(planned.kind).toBe("plan");
    const progress = events.filter((e) => e.kind === "progress");
    const marked = progress.filter((e) => e.counts?.planning_price === 1);
    expect(marked).toHaveLength(1);
    expect(marked[0]!.message_ar).toBe(PRICE_LINE);
    expect(progress[progress.length - 1]).toBe(marked[0]);
    expect(samplesAtPriceLine).toBeGreaterThan(0);
    // DT-20261212-iran-split-p0 (B): the only other counts are the part marks of the sample line (typed numbers, exactly these two keys); every other line carries none
    const others = progress.filter((e) => e !== marked[0]);
    expect(others.every((e) => e.counts === undefined || Object.keys(e.counts).sort().join() === "plan_part,plan_parts")).toBe(true);
    expect(others.filter((e) => e.counts !== undefined).map((e) => [e.counts!.plan_part, e.counts!.plan_parts])).toEqual([[1, 1]]);
  });
});

describe("S2: failed card reads are named, counted and logged without changing the poll rate", () => {
  it.each([
    [{ status: 401, success: false, hasView: false }, "http_401"],
    [{ status: 503, success: false, hasView: false }, "http_503"],
    [{ status: 200, success: false, hasView: false }, "bad_answer"],
    [{ status: 200, success: true, hasView: false }, "bad_answer"],
    [{ status: 200, success: true, hasView: true }, null],
    [{ threw: Object.assign(new Error("x"), { name: "AbortError" }) }, "aborted"],
    [{ threw: new TypeError("fetch failed") }, "network"],
  ] as const)("MP10 %j -> %s", (input, code) => { expect(readFailureCode(input as never)).toBe(code); });

  it("MP11 a streak logs the 1st, the 3rd and every 10th failure only; an applied read resets it; the line holds a code, never an id or a token", () => {
    const lines: string[] = [];
    const w = createReadWatch((l) => lines.push(l));
    for (let i = 0; i < 25; i += 1) w.failed("http_503");
    expect(lines).toEqual(["[mission:card_read_failed] code=http_503 streak=1", "[mission:card_read_failed] code=http_503 streak=3", "[mission:card_read_failed] code=http_503 streak=10", "[mission:card_read_failed] code=http_503 streak=20"]);
    w.ok();
    expect(w.streak).toBe(0);
    w.failed("network");
    expect(lines).toHaveLength(5);
    expect(lines.join("\n")).not.toMatch(/msn_|Bearer|eyJ/);
  });

  it("MP11b (launch-next 4c) the rule has no end: 1st, 3rd, then every 10th (10, 20 ... 100) and nothing between; 105 failures write 12 lines", () => {
    const lines: string[] = [];
    const w = createReadWatch((l) => lines.push(l));
    for (let i = 0; i < 105; i += 1) w.failed("network");
    const streaks = lines.map((l) => Number(/streak=(\d+)/.exec(l)![1]));
    expect(streaks).toEqual([1, 3, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  describe("poll rate", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    it("MP12 counter: a loop whose reads all fail keeps the same pace as one whose reads work (a read every 2.5 s, none extra)", async () => {
      const countReads = async (fail: boolean) => {
        let n = 0;
        const w = createReadWatch(() => undefined);
        const stop = startMissionPolling({ read: async () => { n += 1; if (fail) w.failed("http_503"); else w.ok(); }, nextDelayMs: () => 2_500 });
        await vi.advanceTimersByTimeAsync(10_010);
        stop();
        return n;
      };
      expect(await countReads(true)).toBe(await countReads(false));
      expect(await countReads(true)).toBe(5);
    });
  });

  it("B3 source-contract: AgentMissionCard wires readFailureCode and readWatch.ok/failed", () => {
    const src = readFileSync(resolve(process.cwd(), "src/components/mission/AgentMissionCard.tsx"), "utf8");
    const count = (needle: string) => src.split(needle).length - 1;
    // launch-next 4b: the card reads in two places (a response that arrived, and a read that threw); each must name its failure and feed the watch
    expect(count("readFailureCode(")).toBeGreaterThanOrEqual(2);
    expect(count("readWatch.current.failed(")).toBeGreaterThanOrEqual(2);
    expect(count("readWatch.current.ok()")).toBeGreaterThanOrEqual(1);
  });
});
