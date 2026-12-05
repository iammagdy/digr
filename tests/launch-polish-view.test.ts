import { describe, expect, it } from "vitest";
import { LIVE_LINE_COUNT_KEY, SLOW_PLANNING_AR, STALLED_PLANNING_AR, THINKING_COUNT_KEY, customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { AGENT_SLOW_AFTER_MS, AGENT_STALL_AFTER_MS } from "../src/lib/agentMission/constants";
import { LIVE_LINE_KEY, THINKING_KEY, thinkingLineAr } from "../agent/src/discoveryProgress";

/**
 * DT-20261205-launch-polish, the card's VIEW side (customerView.ts). Item 4: an unmarked progress event (the model's own note, a page line) no longer swaps the marked headline for the step title.
 * D5: the slow / stalled notice measures from the last event that is not a line the quiet watch wrote, so a ladder of «we are still working» lines cannot postpone it.
 * Timings only; no customer text beyond the fixed sentences of the product.
 */
const T0 = Date.parse("2026-12-05T10:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const row = (status = "planning"): MissionRowForCustomer => ({ id: "msn_lp", status, question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: at(-30) }) as MissionRowForCustomer;
const ev = (id: number, sec: number, kind: string, message_ar: string, counts: Record<string, number> | null = null): EventForCustomer => ({ id, kind, message_ar, counts, created_at: at(sec) });
const READ_1 = "نجرّب قراءة عينة من المصدر · القراءة ١";
const MARKED = (id: number, sec: number, text = READ_1) => ev(id, sec, "progress", text, { samples: 1, [LIVE_LINE_KEY]: 1 });
const THINK = (id: number, sec: number, n: number) => ev(id, sec, "progress", thinkingLineAr(n), { [THINKING_KEY]: n, [LIVE_LINE_KEY]: 1 });
const view = (events: EventForCustomer[], nowSec: number, status = "planning") => customerMissionView({ mission: row(status), events, callsMade: 1, now: T0 + nowSec * 1000 });
const stepTitle = (events: EventForCustomer[]) => view(events, 20).steps.find((s) => s.state === "running")!.titleAr;

describe("the keys: what the watch writes is what the view reads", () => {
  it("`thinking` and `live_line` are the same words on both sides", () => {
    expect(THINKING_KEY).toBe(THINKING_COUNT_KEY);
    expect(LIVE_LINE_KEY).toBe(LIVE_LINE_COUNT_KEY);
  });
});

describe("item 4: the headline is the newest MARKED line; an unmarked progress event does not swap it for the step title", () => {
  it("MUST PASS: marked read line, then the model's own note without a mark -> the headline stays the read line (on main it became the step title)", () => {
    const events = [MARKED(1, 10), ev(2, 12, "progress", "نحفظ ما جمعناه", { pages: 3 })];
    expect(view(events, 20).currentLineAr).toBe(READ_1);
    expect(view(events, 20).currentLineAr).not.toBe(stepTitle(events));
  });
  it("MUST PASS: S1 written by the watch, then an unmarked page line 1 s later -> S1 stays on screen (the case of the review: S1 lasted ~1 s)", () => {
    const events = [MARKED(1, 10), THINK(2, 22, 1), ev(3, 23, "progress", "ص", { pages: 1 }), ev(4, 23, "progress", "ص", {})];
    expect(view(events, 24).currentLineAr).toBe(thinkingLineAr(1));
  });
  it("COUNTER: the line that starts the price step ({planning_price: 1}) STILL swaps the headline for the step title, as before", () => {
    const events = [MARKED(1, 10), ev(2, 12, "progress", "بنجهز السعر", { planning_price: 1 })];
    expect(view(events, 20).currentLineAr).not.toBe(READ_1);
    expect(view(events, 20).currentLineAr).toBe(stepTitle(events));
  });
  it("COUNTER: a marked line written AFTER an unmarked one is the headline; with no marked line at all an unmarked one is not promoted (the step title stays)", () => {
    expect(view([ev(1, 10, "progress", "ص", { pages: 1 }), MARKED(2, 12)], 20).currentLineAr).toBe(READ_1);
    const only = [ev(1, 10, "progress", READ_1, { samples: 1 })];
    expect(view(only, 20).currentLineAr).toBe(stepTitle(only));
  });
  it("COUNTER: a customer answer after the marked line, a plan, or a mission that is not planning -> the marked line is not the headline (unchanged)", () => {
    expect(view([MARKED(1, 10), ev(2, 12, "answer", "نعم", null), ev(3, 13, "progress", "ص", {})], 20).currentLineAr).not.toBe(READ_1);
    expect(view([MARKED(1, 10), ev(2, 12, "progress", "ص", {})], 20, "approved").currentLineAr).not.toBe(READ_1);
  });
});

describe("D5: the slow / stalled notice is not postponed by the lines the quiet watch wrote", () => {
  const ladder = (n: number, from = 10) => Array.from({ length: n }, (_, i) => THINK(10 + i, from + 12 * (i + 1), i + 1));
  it("MUST PASS: a real line at 10 s, seven watch lines up to 94 s -> the slow notice shows at 101 s (90 s after the real line); on main it waited until 94 + 90 s", () => {
    const events = [MARKED(1, 10), ...ladder(7)];
    expect(view(events, 10 + AGENT_SLOW_AFTER_MS / 1000 - 1).delayAr).toBeNull();
    expect(view(events, 10 + AGENT_SLOW_AFTER_MS / 1000 + 1).delayAr).toBe(SLOW_PLANNING_AR);
  });
  it("MUST PASS: the stalled notice comes 180 s after the last real line, not after the last watch line", () => {
    const events = [MARKED(1, 10), ...ladder(7)];
    expect(view(events, 10 + AGENT_STALL_AFTER_MS / 1000 - 1).delayAr).toBe(SLOW_PLANNING_AR);
    expect(view(events, 10 + AGENT_STALL_AFTER_MS / 1000 + 1).delayAr).toBe(STALLED_PLANNING_AR);
  });
  it("COUNTER: a real event (a marked line, an unmarked progress event) after the watch lines restarts the notice clock", () => {
    for (const real of [MARKED(20, 80), ev(20, 80, "progress", "ص", { pages: 1 })]) {
      const events = [MARKED(1, 10), ...ladder(5), real];
      expect(view(events, 80 + AGENT_SLOW_AFTER_MS / 1000 - 1).delayAr, real.kind).toBeNull();
      expect(view(events, 80 + AGENT_SLOW_AFTER_MS / 1000 + 1).delayAr, real.kind).toBe(SLOW_PLANNING_AR);
    }
  });
  it("COUNTER: only a numeric `thinking` mark counts as a watch line (a text value or the same words without the mark do not); a mission with ONLY watch lines measures from its creation", () => {
    const odd = ev(5, 80, "progress", "س", { x: 1 }); (odd.counts as any).thinking = "1";
    expect(view([MARKED(1, 10), odd], 80 + AGENT_SLOW_AFTER_MS / 1000 + 1).delayAr).toBe(SLOW_PLANNING_AR);
    expect(view([MARKED(1, 10), odd], 80 + AGENT_SLOW_AFTER_MS / 1000 - 1).delayAr).toBeNull();
    const only = [THINK(1, 5, 1)];
    expect(view(only, 60).delayAr).toBeNull();
    expect(view(only, 65).delayAr).toBe(SLOW_PLANNING_AR);
  });
  it("COUNTER: the card's own tick still follows the newest event, watch line included (lastEventAt), and a mission that is not planning/executing shows no notice", () => {
    const events = [MARKED(1, 10), THINK(2, 22, 1)];
    expect(view(events, 30).lastEventAt).toBe(T0 + 22_000);
    expect(view(events, 400, "completed").delayAr).toBeNull();
  });
});
