import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { SAMPLE_WAIT_GAP_MS, SAMPLE_WAIT_LINES_AR, sampleWaitLineAr } from "../src/lib/agentMission/sampleWait";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { PLANNING_STEP_TITLES } from "../src/lib/missionView";

/**
 * DT-20261205-sample-silence. Live: during «بنجرب عينة صغيرة للتأكد من الجودة» the card showed no new line for 31.5 s on a news request, and for 23 s again after a confirmation. The view now says a new true sentence
 * at +15 s, +30 s and +45 s since the last update of the card, while the SAMPLE step is the running one of a live planning; a real update always wins and starts the ladder again. The events below have the shapes
 * the model-planned path really writes (agent/src/llmPlanner/planner.ts: the unmarked «فهمنا طلبك» and «نختار المصدر … ونجرب عينة حقيقية منه» lines, no count, no mark). No wall-clock wait: the view takes `now`, and the
 * fake-timer test moves the clock with `vi.setSystemTime`.
 */
afterEach(() => { vi.useRealTimers(); });
const T0 = Date.parse("2026-12-05T09:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const row = (status: string, plan_public: any = null): MissionRowForCustomer => ({ id: "msn_s1", status, question_ar: null, plan_public, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: at(0), error: null } as any);
const ev = (id: number, kind: string, message_ar: string, counts: Record<string, number> | null, s: number): EventForCustomer => ({ id, kind, message_ar, counts, created_at: at(s) });
const SAMPLE_TITLE = PLANNING_STEP_TITLES[2];
const [L1, L2, L3] = SAMPLE_WAIT_LINES_AR;
const LADDER: readonly string[] = SAMPLE_WAIT_LINES_AR;

/** The run's real opening: understood (unmarked), the sample starts (unmarked) at 10 s. */
const opening = (): EventForCustomer[] => [
  ev(1, "system", "بدأ الوكيل دراسة طلبك.", {}, 0),
  ev(2, "progress", "فهمنا طلبك: أخبار الذكاء الاصطناعي.", null, 4),
  ev(3, "progress", "نختار المصدر المناسب لجمع الأخبار من الويب ونجرب عينة حقيقية منه.", null, 10),
];
const SAMPLE_STARTED = 10;
/** The card at `s` seconds after the sample started; only the events that exist at that time are given. */
const view = (afterS: number, over: { status?: string; events?: EventForCustomer[]; callsMade?: number; plan?: any } = {}) => {
  const now = T0 + (SAMPLE_STARTED + afterS) * 1000;
  const events = (over.events ?? opening()).filter((e) => Date.parse(e.created_at) <= now);
  return customerMissionView({ mission: row(over.status ?? "planning", over.plan ?? null), events, queue: { ahead: 0, running: 0, workerAlive: true }, now, callsMade: over.callsMade ?? 1 });
};
const html = (v: ReturnType<typeof view>, quietS = 0) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false, quietSinceMs: T0, nowMs: T0 + quietS * 1000 }));
const count = (text: string, part: string) => text.split(part).length - 1;

describe("the approved copy and the pure ladder", () => {
  it("the three sentences are the approved ones, word for word, and pass the customer-text check unchanged", () => {
    expect([...SAMPLE_WAIT_LINES_AR]).toEqual([
      "بنشوف إيه المتاح من البيانات اللي طلبتها.",
      "بنقيّم أي بيانات تظهر حسب شروط طلبك.",
      "اختبار العينة بيساعدنا نقيّم طريقة الجمع.",
    ]);
    for (const line of SAMPLE_WAIT_LINES_AR) expect(checkCustomerText(line, { maxChars: 200 })).toMatchObject({ text: line, issues: [] });
    expect(SAMPLE_WAIT_GAP_MS).toBe(15_000);
  });
  it("must-pass: nothing before 15 s, line 1 from 15 s, line 2 from 30 s, line 3 from 45 s, and line 3 stays", () => {
    const at_ = (ms: number) => sampleWaitLineAr(ms);
    expect([0, 14_999].map(at_)).toEqual([null, null]);
    expect([15_000, 29_999].map(at_)).toEqual([L1, L1]);
    expect([30_000, 44_999].map(at_)).toEqual([L2, L2]);
    expect([45_000, 120_000, 3_600_000].map(at_)).toEqual([L3, L3, L3]);
    expect([Number.NaN, -5, Number.POSITIVE_INFINITY].map(at_)).toEqual([null, null, null]);
  });
});

describe("must-pass (1): the card of a quiet sample step says line 1, line 2, line 3, and keeps line 3", () => {
  it("quiet 16 s → line 1; 31 s → line 2; 46 s → line 3; 120 s → still line 3", () => {
    expect(view(5).currentLineAr).toBe(SAMPLE_TITLE);
    expect(view(16).currentLineAr).toBe(L1);
    expect(view(31).currentLineAr).toBe(L2);
    expect(view(46).currentLineAr).toBe(L3);
    expect(view(120).currentLineAr).toBe(L3);
  });
  it("never blank, never repeated: swept every 0.5 s over 5 minutes the headline is the step title, then L1, L2, L3, each in one block, in that order", () => {
    const seen: string[] = [];
    for (let s = 0; s <= 300; s += 0.5) {
      const line = view(s).currentLineAr;
      expect(line).not.toBe("");
      if (seen[seen.length - 1] !== line) seen.push(line);
    }
    expect(seen).toEqual([SAMPLE_TITLE, L1, L2, L3]);
  });
  it("the longest the headline stays the same from the sample's start to +45 s is 15 s", () => {
    let last = view(0).currentLineAr;
    let since = 0;
    let longest = 0;
    for (let s = 0.5; s <= 45; s += 0.5) {
      const now = view(s).currentLineAr;
      if (now !== last) { longest = Math.max(longest, s - since); since = s; last = now; }
    }
    expect(longest).toBeLessThanOrEqual(15);
  });
  it("the card draws each sentence once, in its live line", () => {
    for (const [s, line] of [[16, L1], [31, L2], [46, L3]] as const) expect(count(html(view(s), s), line)).toBe(1);
  });
  it("with the fake clock: the same card, asked again after the time moved, moves up the ladder (no wall-clock wait)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + SAMPLE_STARTED * 1000);
    const ask = () => customerMissionView({ mission: row("planning"), events: opening(), queue: null, now: Date.now(), callsMade: 1 }).currentLineAr;
    expect(ask()).toBe(SAMPLE_TITLE);
    vi.advanceTimersByTime(16_000);
    expect(ask()).toBe(L1);
    vi.advanceTimersByTime(15_000);
    expect(ask()).toBe(L2);
    vi.advanceTimersByTime(15_000);
    expect(ask()).toBe(L3);
    vi.advanceTimersByTime(600_000);
    expect(ask()).toBe(L3);
  });
});

describe("must-pass (2): a real update replaces the ladder line and the clock restarts", () => {
  const marked = (s: number, id = 4) => ev(id, "progress", "نجرّب قراءة عينة من المصدر · القراءة ١", { samples: 1, live_line: 1 }, SAMPLE_STARTED + s);
  it("a real sample line at 20 s: it is the headline at once; the ladder starts again from it (line 1 at 20+16, line 2 at 20+31)", () => {
    const events = [...opening(), marked(20)];
    expect(view(16, { events }).currentLineAr).toBe(L1);
    expect(view(19.9, { events }).currentLineAr).toBe(L1);
    expect(view(20, { events }).currentLineAr).toBe("نجرّب قراءة عينة من المصدر · القراءة ١");
    expect(view(20 + 14.9, { events }).currentLineAr).toBe("نجرّب قراءة عينة من المصدر · القراءة ١");
    expect(view(20 + 16, { events }).currentLineAr).toBe(L1);
    expect(view(20 + 31, { events }).currentLineAr).toBe(L2);
    expect(view(20 + 46, { events }).currentLineAr).toBe(L3);
  });
  it("a sample counter update (counts.samples, no live-line mark) is a real update too", () => {
    const events = [...opening(), ev(4, "progress", "قراءة.", { samples: 1 }, SAMPLE_STARTED + 20)];
    expect(view(20 + 14, { events }).currentLineAr).toBe(SAMPLE_TITLE);
    expect(view(20 + 16, { events }).currentLineAr).toBe(L1);
  });
  it("a second real update at 40 s (while line 2 is up) takes line 2 away and the ladder restarts", () => {
    const events = [...opening(), marked(40)];
    expect(view(39, { events }).currentLineAr).toBe(L2);
    expect(view(41, { events }).currentLineAr).toBe("نجرّب قراءة عينة من المصدر · القراءة ١");
    expect(view(40 + 16, { events }).currentLineAr).toBe(L1);
  });
});

describe("must-pass (3): the same rule after a count or plan confirmation (the 23 s case)", () => {
  it("the customer answered at 30 s; the run planned again: line 1 at 16 s after the answer, line 2 at 31 s, line 3 at 46 s", () => {
    const events = [...opening(), ev(4, "question", "عدد الشركات؟", null, SAMPLE_STARTED + 25), ev(5, "answer", "٢٥ شركة", null, SAMPLE_STARTED + 30)];
    expect(view(30 + 5, { events }).currentLineAr).toBe(SAMPLE_TITLE);
    expect(view(30 + 16, { events }).currentLineAr).toBe(L1);
    expect(view(30 + 31, { events }).currentLineAr).toBe(L2);
    expect(view(30 + 46, { events }).currentLineAr).toBe(L3);
    expect(view(30 + 600, { events }).currentLineAr).toBe(L3);
  });
  it("the system line the run writes when it starts again after the answer is a real update too: the ladder counts from it", () => {
    const events = [...opening(), ev(5, "answer", "٢٥ شركة", null, SAMPLE_STARTED + 30), ev(6, "system", "بدأ الوكيل دراسة طلبك.", {}, SAMPLE_STARTED + 40)];
    expect(view(40 + 10, { events }).currentLineAr).toBe(SAMPLE_TITLE);
    expect(view(40 + 16, { events }).currentLineAr).toBe(L1);
  });
  it("the sample line the run writes after the answer starts the ladder again from that line", () => {
    const events = [...opening(), ev(5, "answer", "٢٥ شركة", null, SAMPLE_STARTED + 30), ev(6, "progress", "نجرّب قراءة عينة من المصدر · القراءة ٢", { samples: 2, live_line: 1 }, SAMPLE_STARTED + 38)];
    expect(view(38 + 10, { events }).currentLineAr).toBe("نجرّب قراءة عينة من المصدر · القراءة ٢");
    expect(view(38 + 16, { events }).currentLineAr).toBe(L1);
  });
});

describe("counter-cases: everything else is exactly what it was", () => {
  it("the other planning steps keep their text: the first step (no line yet), the sources step (no call yet), the price step", () => {
    const first = customerMissionView({ mission: row("planning"), events: [], queue: null, now: T0 + 200_000, callsMade: 0 });
    expect(first.currentLineAr).not.toSatisfy((t: string) => LADDER.includes(t));
    const sources = customerMissionView({ mission: row("planning"), events: opening(), queue: null, now: T0 + 200_000, callsMade: 0 });
    expect(sources.steps.find((s) => s.state === "running")?.titleAr).toBe(PLANNING_STEP_TITLES[1]);
    expect(sources.currentLineAr).toBe(PLANNING_STEP_TITLES[1]);
    const pricing = customerMissionView({ mission: row("planning"), events: [...opening(), ev(4, "progress", "بنجهز العدد والسعر من العينة الحقيقية.", { planning_price: 1 }, 20)], queue: null, now: T0 + 200_000, callsMade: 2 });
    expect(pricing.steps.find((s) => s.state === "running")?.titleAr).toBe(PLANNING_STEP_TITLES[3]);
    expect(pricing.currentLineAr).toBe(PLANNING_STEP_TITLES[3]);
  });
  it("a sample step that updates every 10 s shows no ladder line, over two minutes", () => {
    const events = [...opening(), ...Array.from({ length: 12 }, (_, i) => ev(10 + i, "progress", `نجرّب قراءة عينة من المصدر · القراءة ${i + 1}`, { samples: i + 1, live_line: 1 }, SAMPLE_STARTED + 10 * (i + 1)))];
    for (let s = 0; s <= 120; s += 0.5) expect(LADDER).not.toContain(view(s, { events }).currentLineAr);
  });
  it("a finished, failed, cancelled, unserved or waiting mission shows no ladder line, however long it was quiet", () => {
    for (const status of ["completed", "failed", "cancelled", "unserved", "needs_input", "plan_ready", "queued"]) {
      expect(LADDER).not.toContain(view(300, { status }).currentLineAr);
    }
  });
  it("a running mission (delivery step) shows its own line, never the ladder", () => {
    const plan = { stages: [{ key: "n", title_ar: "الأخبار", expected_rows: 50, parent_key: null, deliver: true, columns: [] }] };
    const v = view(300, { status: "executing", plan });
    expect(LADDER).not.toContain(v.currentLineAr);
    expect(v.steps.find((s) => s.state === "running")?.titleAr).toBe("الأخبار");
  });
  it("a plan on screen (the plan card) shows no ladder line", () => {
    const plan = { stages: [{ key: "n", title_ar: "الأخبار", expected_rows: 50, parent_key: null, deliver: true, columns: [] }] };
    expect(LADDER).not.toContain(view(300, { status: "planning", plan }).currentLineAr);
  });
  it("no event yet to count from: no ladder (nothing is claimed)", () => {
    const v = customerMissionView({ mission: row("planning"), events: [], queue: null, now: T0 + 300_000, callsMade: 3 });
    expect(LADDER).not.toContain(v.currentLineAr);
  });
  it("the slow-planning notice is unchanged: it is still said under the headline after 90 s of quiet", () => {
    const quiet = view(100);
    expect(quiet.currentLineAr).toBe(L3);
    expect(quiet.delayAr).toBeTruthy();
    expect(view(20).delayAr).toBeFalsy();
  });
});

describe("addition (Code Reviewer N1/N2): paused service stands down; a question is not a clock origin", () => {
  const paused = (afterS: number, workerAlive: boolean | null) => {
    const now = T0 + (SAMPLE_STARTED + afterS) * 1000;
    const events = opening().filter((e) => Date.parse(e.created_at) <= now);
    return customerMissionView({ mission: row("planning"), events, ...(workerAlive === null ? {} : { queue: { ahead: 0, running: 0, workerAlive } }), now, callsMade: 1 });
  };
  it("MUST PASS: workerAlive=false while the sample step runs and 20 s pass with no event -> no ladder line (the bare step title, as on base)", () => {
    const v = paused(20, false);
    expect(v.currentLineAr).toBe(SAMPLE_TITLE);
    expect(LADDER).not.toContain(v.currentLineAr);
    expect(v.delayAr).toBeTruthy();
    for (const s of [16, 31, 46, 120]) expect(LADDER).not.toContain(paused(s, false).currentLineAr);
  });
  it("COUNTER: workerAlive=true, or no queue info -> L1 at 16 s, as before", () => {
    expect(paused(16, true).currentLineAr).toBe(L1);
    expect(paused(16, null).currentLineAr).toBe(L1);
  });
  it("COUNTER (N2): a `question` event is not a clock origin: the ladder still counts from the sample start (code today)", () => {
    const events = [...opening(), ev(4, "question", "عدد الشركات؟", null, SAMPLE_STARTED + 20)];
    expect(view(34, { events }).currentLineAr).toBe(L2);
    expect(view(50, { events }).currentLineAr).toBe(L3);
  });
});
