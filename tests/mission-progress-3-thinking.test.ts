import { afterEach, describe, expect, it, vi } from "vitest";
import { checkCustomerText } from "../src/lib/agentMission/text";
import type { ToolSpec } from "../agent/src/tools";
import type { MissionEventInput } from "../agent/src/types";
import { LIVE_LINE_COUNT_KEY, THINKING_COUNT_KEY, customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { LIVE_LINE_KEY, READING_KEY, STILL_READING_AFTER_MS, THINKING_GAP_MS, THINKING_KEY, THINKING_MAX_LINES, changesHeadline, createThinkingWatch, newSourceProgressState, observeVisibleLines, readingLineAr, thinkingLineAr, withSourceProgress } from "../agent/src/discoveryProgress";

/**
 * DT-20261205-thinking-line-fix (replaces the first thinking-line tests of mission-progress-3). Live gate of #776 FAILED on item 1: in two real runs the model's closing turns (every 1-9 s, tools that are
 * not source reads) cancelled the old timer for good, so the customer saw no new line for 40 s and 33 s. The clock is now the CUSTOMER's: the time since the last customer-visible line, whatever the tools did.
 */
const LINE_1 = "نراجع ما وصلنا إليه ونحدد الخطوة التالية";
const LINE_2 = "ما زلنا نراجع ما وصلنا إليه قبل الخطوة التالية";
const LINE_3 = "نرتّب تفاصيل طلبك لنجهّز ردّنا عليك";
const LINE_4 = "نراجع شروط طلبك";
const LINE_5 = "ندرس خيارات جمع البيانات";
const LINE_6 = "نرتّب خطوات الخطة";
const LINE_7 = "نحدّد ما يحتاج إلى توضيح في الخطة";
const READING_1 = "نستكشف ما تتيحه المصادر";
const READING_2 = "ننتظر ردّ المصدر";
const READING_3 = "تساعدنا هذه الخطوة في معرفة البيانات المتاحة";
const READING_4 = "لم تكتمل خطوة المصادر بعد";
const READING_5 = "لا يلزمك اتخاذ أي إجراء الآن";
const READING_6 = "ما زلنا في مرحلة إعداد الخطة";
const READING_7 = "استغرقت هذه الخطوة بعض الوقت وما زالت جارية";
const READINGS = [READING_1, READING_2, READING_3, READING_4, READING_5, READING_6, READING_7];
const READ_1 = "نجرّب قراءة عينة من المصدر · القراءة ١";
const S = 1000;

/** A scheduler of our own: nothing runs until the test says how much time passed (the production watch uses the same two functions with setTimeout). */
function manualClock() {
  let now = 0; let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  const clock = {
    setTimer: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (h: unknown) => { timers.delete(h as number); },
    pending: () => timers.size,
    now: () => now,
    advance: async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        now = due[1].at; timers.delete(due[0]); due[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
    advanceTo: async (t: number) => { await clock.advance(t - now); },
  };
  return clock;
}
type Clock = ReturnType<typeof manualClock>;
const tool = (name: string, result: Record<string, unknown> = { ok: true }): ToolSpec => ({ name, description: "", params: {}, phases: ["planning"], handler: async () => result });
const thinkingOf = (events: MissionEventInput[]) => events.filter((e) => e.counts?.thinking !== undefined).map((e) => e.message_ar);

describe("the thinking watch (unit)", () => {
  const make = () => {
    const clock = manualClock(); const events: Array<MissionEventInput & { at: number }> = [];
    const watch = createThinkingWatch({ addEvent: async (e) => { events.push({ ...e, at: clock.now() }); }, ...clock });
    return { clock, events, watch };
  };
  it("MUST PASS: 12 s after the last visible line, line 1 {thinking:1, live_line:1}; then one new sentence every 12 s up to the 7th (84 s, D3: it was 3 and the card went quiet after 36 s); then nothing more, however long", async () => {
    const { clock, events, watch } = make();
    watch.noteVisible();
    await clock.advance(THINKING_GAP_MS - 1);
    expect(events).toEqual([]);
    await clock.advance(1);
    expect(events.map((e) => [e.message_ar, e.counts, e.at])).toEqual([[LINE_1, { thinking: 1, live_line: 1 }, 12 * S]]);
    for (let i = 0; i < 6; i++) await clock.advance(THINKING_GAP_MS);
    expect(events.map((e) => e.message_ar)).toEqual([LINE_1, LINE_2, LINE_3, LINE_4, LINE_5, LINE_6, LINE_7]);
    expect(events.map((e) => e.at)).toEqual([12, 24, 36, 48, 60, 72, 84].map((n) => n * S));
    expect(events[2].counts).toEqual({ thinking: 3, live_line: 1 });
    expect(THINKING_MAX_LINES).toBe(7);
    await clock.advance(10 * 60 * S);
    expect(events).toHaveLength(THINKING_MAX_LINES);
    expect(clock.pending()).toBe(0);
  });
  it("COUNTER: a real line starts the clock AND the ladder again (the next quiet begins with sentence 1, not 4); one timer only, never two", async () => {
    const { clock, events, watch } = make();
    watch.noteVisible(); await clock.advance(24 * S);
    expect(thinkingOf(events)).toEqual([LINE_1, LINE_2]);
    watch.noteVisible();
    expect(clock.pending()).toBe(1);
    await clock.advance(11 * S);
    expect(thinkingOf(events)).toEqual([LINE_1, LINE_2]);
    await clock.advance(1 * S);
    expect(thinkingOf(events)).toEqual([LINE_1, LINE_2, LINE_1]);
  });
  it("COUNTER: nothing is written before the first visible line is noted, and a disposed watch writes nothing, even from a line already due, and cannot be started again", async () => {
    const { clock, events, watch } = make();
    await clock.advance(5 * 60 * S);
    expect(events).toEqual([]);
    watch.noteVisible(); await clock.advance(11 * S); watch.dispose(); await clock.advance(5 * 60 * S);
    expect(events).toEqual([]);
    watch.noteVisible();
    expect(clock.pending()).toBe(0);
  });
  it("COUNTER: a write that throws is swallowed (the run never fails on a line) and the ladder still goes on to the next sentence", async () => {
    const clock = manualClock(); let tries = 0;
    const watch = createThinkingWatch({ addEvent: async () => { tries += 1; throw new Error("db down"); }, ...clock });
    watch.noteVisible();
    await expect(clock.advance(100 * S)).resolves.toBeUndefined();
    expect(tries).toBe(THINKING_MAX_LINES);
  });
  it("the seven thinking sentences and the seven reading sentences (the Designer's final text) pass the customer-text check, are all fourteen different, and carry no digit, no Latin letter, no time word, no source NAME and no promise; both ladders have the same length", () => {
    const lines = [1, 2, 3, 4, 5, 6, 7].map((n) => thinkingLineAr(n));
    const reading = [1, 2, 3, 4, 5, 6, 7].map((n) => readingLineAr(n));
    expect(new Set([...lines, ...reading]).size).toBe(14);
    for (const line of [...lines, ...reading]) {
      expect(checkCustomerText(line).issues).toEqual([]);
      expect(line).not.toMatch(/[A-Za-z0-9٠-٩]|ثانية|ثوان|دقيق|لحظ|قريب|سريع|بعد قليل|سنُ|سوف|فور/);
    }
    expect(lines).toEqual([LINE_1, LINE_2, LINE_3, LINE_4, LINE_5, LINE_6, LINE_7]);
    expect(reading).toEqual(READINGS);
    expect(THINKING_MAX_LINES).toBe(7);
    expect(readingLineAr(8)).toBeUndefined();
  });
  it("the marks the watch writes are the words customerView reads (`thinking` = THINKING_COUNT_KEY), and the reading mark is its own", () => {
    expect(THINKING_KEY).toBe(THINKING_COUNT_KEY);
    expect(READING_KEY).toBe("reading");
  });
});

/** The world of one planning run: the watch, the wrapped tools, the observed store, and a log that stamps every customer-visible line with the clock. */
function world(clock: Clock) {
  // `log` = what changes the card's headline (the marked lines, by the customerView rule); `all` = every event written
  const log: Array<{ at: number; text: string; thinking: boolean }> = []; const all: Array<{ at: number; kind: string }> = [];
  const raw = { addEvent: async (_id: string, e: MissionEventInput) => { all.push({ at: clock.now(), kind: e.kind }); if (changesHeadline(e)) log.push({ at: clock.now(), text: e.message_ar ?? "", thinking: e.counts?.thinking !== undefined }); } };
  const watch = createThinkingWatch({ addEvent: (e) => raw.addEvent("m", e), ...clock });
  const observed = observeVisibleLines(raw, () => watch.noteVisible());
  const sleepTool = (name: string, ms: number, result: Record<string, unknown> = { ok: true }): ToolSpec => ({ name, description: "", params: {}, phases: ["planning"], handler: () => new Promise((resolve) => { clock.setTimer(() => resolve(result), ms); }) });
  const tools = (extra: ToolSpec[] = []) => withSourceProgress([tool("catalog_search"), tool("treg_call"), tool("run_code"), tool("propose_plan"), ...extra], { addEvent: (e) => raw.addEvent("m", e), state: newSourceProgressState(), watch });
  return { log, all, raw, watch, observed, tools, sleepTool };
}

describe("N1: no thinking line while a SOURCE call is in flight", () => {
  const deferred = () => { let resolve!: (v: Record<string, unknown>) => void; const promise = new Promise<Record<string, unknown>>((r) => { resolve = r; }); return { promise, resolve }; };
  const setup = () => {
    const clock = manualClock(); const w = world(clock); const slow = deferred();
    const wrapped = w.tools([{ name: "people_search", description: "", params: {}, phases: ["planning"], handler: () => slow.promise }, { name: "web_search", description: "", params: {}, phases: ["planning"], handler: async () => { throw new Error("boom"); } }]);
    const call = (name: string) => wrapped.find((t) => t.name === name)!.handler({});
    const thinking = () => w.log.filter((l) => l.thinking).map((l) => l.text);
    return { clock, w, slow, call, thinking };
  };
  it("MUST PASS (launch-polish item 1, N1 of Gate 1): a fast call returns while a slow read runs -> the slow read's age counts: a new «still reading» sentence every 12 s from the last line, SEVEN of them, each {thinking:n, reading:1, live_line:1}; nothing after the 7th (the design rule), 0 timers; when the read returns ok its own line is the new line and the ladder starts again", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    const slowCall = t.call("people_search");
    await t.clock.advance(3 * S);
    await t.call("catalog_search");
    await t.clock.advance(5 * 60 * S);
    expect(t.thinking()).toEqual(READINGS);
    // the fast `catalog_search` at 3 s wrote its own line, so the clock runs from 3 s: 15, 27 … 87 s
    expect(t.w.log.filter((l) => l.thinking).map((l) => l.at)).toEqual([15, 27, 39, 51, 63, 75, 87].map((n) => n * S));
    expect(t.clock.pending()).toBe(0);
    t.slow.resolve({ ok: true });
    await slowCall;
    await t.clock.advance(THINKING_GAP_MS - 1);
    expect(t.thinking()).toEqual(READINGS);
    await t.clock.advance(1);
    expect(t.thinking()).toEqual([...READINGS, LINE_1]);
  });
  it("MUST PASS (N1): a read that runs 200 s from 2 s after the last line gets reading lines at 12, 24 … 84 s (no quiet over 12 s until the 7th), then NOTHING (no 8th line, no repeat), 0 timers; the same read's end releases nothing (the ladder is spent)", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    await t.clock.advance(2 * S);
    const slowCall = t.call("people_search");
    await t.clock.advance(198 * S);
    const lines = t.w.log.filter((l) => l.thinking);
    expect(lines.map((l) => l.text)).toEqual(READINGS);
    expect(lines.map((l) => l.at)).toEqual([12, 24, 36, 48, 60, 72, 84].map((n) => n * S));
    const times = [0, ...lines.map((l) => l.at)];
    expect(Math.max(...times.slice(1).map((x, i) => x - times[i]))).toBeLessThanOrEqual(15 * S);
    expect(t.clock.pending()).toBe(0);
    t.slow.resolve({ ok: false }); await slowCall;
    await t.clock.advance(60 * S);
    expect(t.w.log.filter((l) => l.thinking)).toHaveLength(7);
  });
  it("COUNTER (N1): the plan card (dispose) ends it: a read in flight at the 4th line's time writes nothing after dispose, and no timer is left, even if the read ends later", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    const slowCall = t.call("people_search");
    await t.clock.advance(40 * S);
    expect(t.thinking()).toEqual([READING_1, READING_2, READING_3]);
    t.w.watch.dispose();
    expect(t.clock.pending()).toBe(0);
    await t.clock.advance(5 * 60 * S);
    t.slow.resolve({ ok: false }); await slowCall;
    await t.clock.advance(5 * 60 * S);
    expect(t.thinking()).toEqual([READING_1, READING_2, READING_3]);
  });
  it("MUST PASS: the written line carries the marks: {thinking: position, reading: 1, live_line: 1}; a thinking line has no `reading` mark", async () => {
    const clock = manualClock(); const events: MissionEventInput[] = [];
    const watch = createThinkingWatch({ addEvent: async (e) => { events.push(e); }, ...clock });
    const wrapped = withSourceProgress([{ name: "treg_call", description: "", params: {}, phases: ["planning"], handler: () => new Promise((resolve) => { clock.setTimer(() => resolve({ ok: false }), 20 * S); }) }], { addEvent: async () => undefined, state: newSourceProgressState(), watch });
    watch.noteVisible();
    void wrapped[0].handler({});
    await clock.advance(13 * S);
    expect(events.map((e) => e.counts)).toEqual([{ [THINKING_KEY]: 1, [READING_KEY]: 1, [LIVE_LINE_KEY]: 1 }]);
    await clock.advance(20 * S);
    expect(events.at(-1)?.counts).toEqual({ [THINKING_KEY]: 2, [LIVE_LINE_KEY]: 1 });
  });
  it("MUST PASS: the slow read ENDS WITHOUT a line of its own (it failed) after the third reading line: the ladder goes on with the next THINKING sentence of its position (4th at 48 s), not a reading sentence", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    const slowCall = t.call("people_search");
    await t.clock.advance(40 * S);
    expect(t.thinking()).toEqual([READING_1, READING_2, READING_3]);
    t.slow.resolve({ ok: false, error: "refused" });
    await slowCall;
    await t.clock.advance(7 * S);
    expect(t.thinking()).toEqual([READING_1, READING_2, READING_3]);
    await t.clock.advance(1 * S);
    expect(t.thinking()).toEqual([READING_1, READING_2, READING_3, LINE_4]);
  });
  it("MUST PASS (the 15 s bound): a read that starts just before the line is due waits until it has run 3 s: the line comes at 12 s + the rest of those 3 s, so the longest silence is exactly 15 s and never more", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    await t.clock.advance(11_999);
    const slowCall = t.call("people_search");
    await t.clock.advance(1);
    expect(t.thinking()).toEqual([]);
    await t.clock.advance(STILL_READING_AFTER_MS - 2);
    expect(t.thinking()).toEqual([]);
    await t.clock.advance(1);
    expect(t.thinking()).toEqual([READING_1]);
    expect(t.w.log.filter((l) => l.thinking)[0].at).toBe(THINKING_GAP_MS + STILL_READING_AFTER_MS - 1);
    t.slow.resolve({ ok: true }); await slowCall;
  });
  it("COUNTER: a read that ENDS before it has run 3 s, after the line fell due, releases the due line at once as a THINKING sentence (never «still reading» for a read that was not slow)", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    await t.clock.advance(11 * S);
    const slowCall = t.call("people_search");
    await t.clock.advance(1_500);
    expect(t.thinking()).toEqual([]);
    t.slow.resolve({ ok: false, error: "refused" });
    await slowCall;
    await t.clock.advance(0);
    expect(t.thinking()).toEqual([LINE_1]);
  });
  it("COUNTER: two reads in flight, the older one ends: the age is the remaining read's, never the older one's (a young read is not called slow); a read that started and ended before the due time changes nothing", async () => {
    const clock = manualClock(); const w = world(clock);
    const a = (() => { let resolve!: (v: Record<string, unknown>) => void; const promise = new Promise<Record<string, unknown>>((r) => { resolve = r; }); return { promise, resolve }; })();
    const b = (() => { let resolve!: (v: Record<string, unknown>) => void; const promise = new Promise<Record<string, unknown>>((r) => { resolve = r; }); return { promise, resolve }; })();
    const wrapped = w.tools([{ name: "people_search", description: "", params: {}, phases: ["planning"], handler: () => a.promise }, { name: "web_scrape", description: "", params: {}, phases: ["planning"], handler: () => b.promise }]);
    w.watch.noteVisible();
    const callA = wrapped.find((x) => x.name === "people_search")!.handler({});
    await clock.advance(10 * S);
    const callB = wrapped.find((x) => x.name === "web_scrape")!.handler({});
    await clock.advance(1 * S);
    a.resolve({ ok: false }); await callA;
    await clock.advance(1 * S + 500);
    expect(w.log.filter((l) => l.thinking)).toEqual([]);
    await clock.advance(1 * S + 500);
    expect(w.log.filter((l) => l.thinking).map((l) => [l.text, l.at])).toEqual([[READING_1, 13 * S]]);
    b.resolve({ ok: false }); await callB;
  });
  const twoReads = () => {
    const clock = manualClock(); const w = world(clock);
    const slot = () => { let resolve!: (v: Record<string, unknown>) => void; const promise = new Promise<Record<string, unknown>>((r) => { resolve = r; }); return { promise, resolve }; };
    const a = slot(); const b = slot();
    const wrapped = w.tools([{ name: "people_search", description: "", params: {}, phases: ["planning"], handler: () => a.promise }, { name: "web_scrape", description: "", params: {}, phases: ["planning"], handler: () => b.promise }]);
    const call = (name: string) => wrapped.find((x) => x.name === name)!.handler({});
    return { clock, w, a, b, call };
  };
  it("MUST PASS (N3, O4 of Gate 1): a read that ENDS while another read is still in flight does NOT release the due line early: the line stays deferred until the remaining read has run 3 s, then it is a READING line (never a thinking sentence for a read still going)", async () => {
    const t = twoReads();
    t.w.watch.noteVisible();
    await t.clock.advance(11 * S);
    const callA = t.call("people_search");
    await t.clock.advance(500);
    const callB = t.call("web_scrape");
    await t.clock.advance(500);
    expect(t.w.log.filter((l) => l.thinking)).toEqual([]);
    await t.clock.advance(500);
    t.a.resolve({ ok: false }); await callA;
    await t.clock.advance(0);
    expect(t.w.log.filter((l) => l.thinking), "A ended at 12.5 s, B still reads: nothing is released").toEqual([]);
    await t.clock.advance(1_999);
    expect(t.w.log.filter((l) => l.thinking)).toEqual([]);
    await t.clock.advance(1);
    expect(t.w.log.filter((l) => l.thinking).map((l) => [l.text, l.at])).toEqual([[READING_1, 14_500]]);
    t.b.resolve({ ok: false }); await callB;
  });
  it("MUST PASS (found by the sweep, same bound): overlapping reads cannot keep postponing the line: due at 12 s with read A 2 s old, read B starts at 12.2 s, A ends at 12.5 s -> the line comes at 15 s (12 + 3 from the moment it fell due), not at 15.2 s when B has run 3 s", async () => {
    const t = twoReads();
    t.w.watch.noteVisible();
    await t.clock.advanceTo(10 * S);
    const callA = t.call("people_search");
    await t.clock.advanceTo(12_200);
    const callB = t.call("web_scrape");
    await t.clock.advanceTo(12_500);
    t.a.resolve({ ok: false }); await callA;
    await t.clock.advanceTo(14_999);
    expect(t.w.log.filter((l) => l.thinking)).toEqual([]);
    await t.clock.advanceTo(15_000);
    expect(t.w.log.filter((l) => l.thinking).map((l) => [l.text, l.at])).toEqual([[READING_1, 15 * S]]);
    t.b.resolve({ ok: false }); await callB;
  });
  it("MUST PASS (N3, O6 of Gate 1): a silent deferral does NOT advance the ladder: S1 at 12 s, a read starts at 23.5 s and ends at 25 s before it ran 3 s -> the released line is position 2 (not 3), then position 3 12 s later", async () => {
    const t = twoReads();
    t.w.watch.noteVisible();
    await t.clock.advanceTo(12 * S);
    expect(t.w.log.map((l) => l.text)).toEqual([LINE_1]);
    await t.clock.advanceTo(23_500);
    const callA = t.call("people_search");
    await t.clock.advanceTo(24 * S);
    expect(t.w.log.map((l) => l.text), "due at 24 s, the read is 0.5 s old: deferred, silent").toEqual([LINE_1]);
    await t.clock.advanceTo(25 * S);
    t.a.resolve({ ok: false }); await callA;
    await t.clock.advance(0);
    expect(t.w.log.map((l) => [l.text, l.at])).toEqual([[LINE_1, 12 * S], [LINE_2, 25 * S]]);
    await t.clock.advance(THINKING_GAP_MS);
    expect(t.w.log.map((l) => l.text)).toEqual([LINE_1, LINE_2, LINE_3]);
  });
  it("MUST PASS (sweep, replaces the reviewer's probe): 300 seeded runs with 1-4 source reads of 0-70 s (ok or failed, own line or not) never leave a quiet over 15 s, except after the 7th watch line of a stretch (the design rule); no watch line after the plan; 0 timers", async () => {
    let seed = 20261206;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let n = 0; n < 300; n++) {
      const clock = manualClock(); const w = world(clock);
      const names = ["people_search", "web_scrape", "treg_call", "catalog_search"];
      const reads = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({ at: Math.floor(rnd() * 90_000), ms: Math.floor(rnd() * 70_000), ok: rnd() < 0.6, name: names[Math.floor(rnd() * 4)] })).sort((x, y) => x.at - y.at);
      let toolMs = 0; let toolOk = true;
      const wrapped = w.tools(["people_search", "web_scrape"].map((name) => ({ name, description: "", params: {}, phases: ["planning"] as ToolSpec["phases"], handler: () => new Promise<Record<string, unknown>>((resolve) => { clock.setTimer(() => resolve({ ok: toolOk }), toolMs); }) })));
      w.watch.noteVisible();
      for (const r of reads) {
        await clock.advanceTo(r.at);
        toolMs = r.ms; toolOk = r.ok;
        void wrapped.find((x) => x.name === (r.name === "people_search" ? "people_search" : "web_scrape"))!.handler({});
      }
      const endAt = 100_000 + Math.floor(rnd() * 100_000);
      await clock.advanceTo(endAt);
      w.watch.dispose();
      const written = w.log.filter((l) => l.thinking).length;
      await clock.advance(10 * 60 * S);
      expect(w.log.filter((l) => l.thinking).length, `sweep ${n}: no watch line after the plan`).toBe(written);
      expect(clock.pending(), `sweep ${n}`).toBe(0);
      const lines = w.log.filter((l) => l.at <= endAt);
      const marks = [{ at: 0, last: false }, ...lines.map((l) => ({ at: l.at, last: l.thinking && (l.text === LINE_7 || l.text === READING_7) })), { at: endAt, last: false }];
      for (let i = 1; i < marks.length; i++) if (!marks[i - 1].last) expect(marks[i].at - marks[i - 1].at, `sweep ${n} gap ${i}`).toBeLessThanOrEqual(15 * S);
    }
  });
  it("MUST PASS (real shape: a read that lasts 40 s from 2 s after the last line, then returns ok with its own line): by the visible headline the longest quiet is 12 s, never more than 15 s, 0 timers at the end", async () => {
    const t = setup();
    t.w.watch.noteVisible();
    await t.clock.advance(2 * S);
    const slowCall = t.call("people_search");
    await t.clock.advance(38 * S);
    t.slow.resolve({ ok: true }); await slowCall;
    await t.clock.advance(30 * S);
    const times = [0, ...t.w.log.map((l) => l.at), 70 * S];
    const gaps = times.slice(1).map((x, i) => x - times[i]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(15 * S);
    expect(t.w.log.map((l) => l.text)).toEqual([READING_1, READING_2, READING_3, "نجرّب قراءة عينة من المصدر · القراءة ١", LINE_1, LINE_2]);
    t.w.watch.dispose();
    expect(t.clock.pending()).toBe(0);
  });
  it("COUNTERS: a non-source tool that is still running does NOT block it; a source call that THROWS does not leave the count stuck", async () => {
    const clock = manualClock(); const w = world(clock);
    const wrapped = w.tools([w.sleepTool("save_rows", 60 * S)]);
    w.watch.noteVisible();
    void wrapped.find((t) => t.name === "save_rows")!.handler({});
    await clock.advance(13 * S);
    expect(w.log.filter((l) => l.thinking).map((l) => l.text)).toEqual([LINE_1]);
    const t = setup();
    t.w.watch.noteVisible();
    await expect(t.call("web_search")).rejects.toThrow("boom");
    await t.clock.advance(12 * S);
    expect(t.thinking()).toEqual([LINE_1]);
  });
  it("COUNTER: only the source tools are wrapped (a tool that is not a source read is returned untouched), and with no watch given the source line is written exactly as before", async () => {
    const t = tool("run_code");
    expect(withSourceProgress([t], { addEvent: async () => undefined, state: newSourceProgressState() })[0]).toBe(t);
    const events: MissionEventInput[] = [];
    const wrapped = withSourceProgress([tool("treg_call")], { addEvent: async (e) => { events.push(e); }, state: newSourceProgressState() });
    await wrapped[0].handler({});
    expect(events.map((e) => e.message_ar)).toEqual([READ_1]);
  });
});

describe("the store seen through the card's headline (observeVisibleLines + changesHeadline)", () => {
  it("MUST PASS: an UNMARKED progress event 8 s after S1 does not restart the clock: S2 still comes at S1 + 12 s, S3 at S1 + 24 s (the order's case)", async () => {
    const clock = manualClock(); const w = world(clock);
    w.watch.noteVisible();
    await clock.advanceTo(12 * S);
    expect(w.log.map((l) => [l.text, l.at])).toEqual([[LINE_1, 12 * S]]);
    await clock.advanceTo(20 * S);
    await w.observed.addEvent("m", { kind: "progress", message_ar: "نحفظ ما جمعناه", counts: { pages: 3 } });
    await w.observed.addEvent("m", { kind: "progress", message_ar: "نحفظ ما جمعناه", counts: {} });
    await clock.advanceTo(23 * S + 999);
    expect(w.log.map((l) => l.text)).toEqual([LINE_1]);
    await clock.advanceTo(24 * S);
    expect(w.log.map((l) => [l.text, l.at])).toEqual([[LINE_1, 12 * S], [LINE_2, 24 * S]]);
    await clock.advanceTo(36 * S);
    expect(w.log.map((l) => l.text)).toEqual([LINE_1, LINE_2, LINE_3]);
  });
  it("COUNTERS: a system event, a call event, a result and an unmarked progress event never restart the clock; a progress event WITH the live_line mark does (clock and ladder: S1 again 12 s later)", async () => {
    const clock = manualClock(); const w = world(clock);
    w.watch.noteVisible();
    await clock.advance(10 * S);
    for (const e of [{ kind: "system", message_ar: "س" }, { kind: "call", message_ar: "x", counts: { turn_n: 1 } }, { kind: "result", message_ar: "ن" }, { kind: "progress", message_ar: "ص" }] as MissionEventInput[]) await w.observed.addEvent("m", e);
    await clock.advance(2 * S);
    expect(w.log.map((l) => l.text)).toEqual([LINE_1]);
    await clock.advance(10 * S);
    await w.observed.addEvent("m", { kind: "progress", message_ar: "نجرّب قراءة عينة من المصدر · القراءة ٢", counts: { samples: 2, [LIVE_LINE_KEY]: 1 } });
    await clock.advance(11 * S);
    expect(w.log.map((l) => l.text)).toEqual([LINE_1, "نجرّب قراءة عينة من المصدر · القراءة ٢"]);
    await clock.advance(1 * S);
    expect(w.log.map((l) => l.text)).toEqual([LINE_1, "نجرّب قراءة عينة من المصدر · القراءة ٢", LINE_1]);
  });
  it("the rule is customerView's own: the mark is the same word on both sides, `changesHeadline` agrees with what the card shows (a marked line is the headline, an unmarked one is not promoted), and the thinking lines the watch writes ARE shown", () => {
    expect(LIVE_LINE_KEY).toBe(LIVE_LINE_COUNT_KEY);
    expect(changesHeadline({ kind: "progress", message_ar: "س", counts: { [LIVE_LINE_KEY]: 1 } })).toBe(true);
    for (const e of [{ kind: "progress", message_ar: "س" }, { kind: "progress", message_ar: "س", counts: { [LIVE_LINE_KEY]: 0 } }, { kind: "system", message_ar: "س", counts: { [LIVE_LINE_KEY]: 1 } }] as MissionEventInput[]) expect(changesHeadline(e)).toBe(false);
    const NOW = Date.parse("2026-12-05T10:00:20.000Z"); // DT-20261205-sample-silence: 10 s after the events (was 20 s)
    const row = { id: "msn_v", status: "planning", question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-05T09:59:00.000Z" } as unknown as MissionRowForCustomer;
    const ev = (id: number, message_ar: string, counts: Record<string, number> | null): EventForCustomer => ({ id, kind: "progress", message_ar, counts, created_at: "2026-12-05T10:00:10.000Z" });
    const view = (events: EventForCustomer[]) => customerMissionView({ mission: row, events, callsMade: 1, now: NOW }).currentLineAr;
    expect(view([ev(1, READ_1, { samples: 1, [LIVE_LINE_KEY]: 1 }), ev(2, LINE_1, { thinking: 1, [LIVE_LINE_KEY]: 1 })])).toBe(LINE_1);
    expect(view([ev(1, READ_1, { samples: 1, [LIVE_LINE_KEY]: 1 }), ev(2, LINE_3, { thinking: 3, [LIVE_LINE_KEY]: 1 })])).toBe(LINE_3);
    expect(view([ev(1, "ص", { pages: 1 })])).not.toBe("ص");
  });
  it("COUNTER: the store keeps its own `this` (a class with a private field still works through it), and a failed write does not tell the watch", async () => {
    class Store { #n = 0; async addEvent(_id: string, _e: MissionEventInput) { this.#n += 1; } count() { return this.#n; } }
    let noted = 0; const inner = new Store();
    const seen = observeVisibleLines(inner, () => { noted += 1; });
    await seen.addEvent("m", { kind: "progress", message_ar: "س", counts: { [LIVE_LINE_KEY]: 1 } });
    expect(seen.count()).toBe(1);
    expect(noted).toBe(1);
    const broken = observeVisibleLines({ addEvent: async (_id: string, _e: MissionEventInput): Promise<void> => { throw new Error("db down"); } }, () => { noted += 1; });
    await expect(broken.addEvent("m", { kind: "progress", message_ar: "س", counts: { [LIVE_LINE_KEY]: 1 } })).rejects.toThrow("db down");
    expect(noted).toBe(1);
  });
});

/**
 * THE REPLAY. Timings only, from the two live runs of the gate (read from the production events by the CTO; no customer text in them). t is milliseconds from the start of the run's events.
 * msn_1f07a3aaf4b946ae8e93 (B): last live line «القراءة ٤» at 49.3 s, model turns 23-36 every 1-9 s until 87.6 s, the plan at 89.9 s.
 * msn_bf7b5f1b06948b1fd807 (A): «القراءة ٥» at 47.9 s, the old thinking line at 57.9 s, then model turns 20-29 from 67.5 s to 87.7 s, the plan at 90.8 s.
 * The turn times are rebuilt inside the stated ranges (the real list is not needed: the rule must hold for ANY list in the range, and the sweep below tries 300 of them).
 */
const RUN_B = { lastRealLine: 49_300, endAt: 89_900, turns: (() => { const gaps = [9000, 1000, 3000, 2000, 4000, 1000, 2000, 3000, 1000, 2000, 5000, 1000, 3000, 1300]; let t = 49_300; return gaps.map((g) => (t += g)); })() };
const RUN_A = { lastRealLine: 47_900, endAt: 90_800, turns: [67_500, 70_000, 72_500, 75_000, 77_500, 80_000, 82_500, 85_000, 86_500, 87_700] };
type TurnKind = "none" | "instant" | "long" | "failed-source" | "mixed" | "unmarked-noise";

async function replay(run: { lastRealLine: number; endAt: number; turns: number[] }, kind: TurnKind) {
  const clock = manualClock(); const w = world(clock);
  w.watch.noteVisible();
  // a model turn starts only after the previous tool returned, so a tool lasts at most until the next turn (never an overlap of calls in the replay; the parallel case has its own tests above)
  let toolMs = 0;
  const wrapped = w.tools([{ name: "save_rows", description: "", params: {}, phases: ["planning"], handler: () => new Promise((resolve) => { clock.setTimer(() => resolve({ ok: true }), toolMs); }) }, { name: "web_scrape", description: "", params: {}, phases: ["planning"], handler: () => new Promise((resolve) => { clock.setTimer(() => resolve({ ok: false, error: "refused" }), toolMs); }) }]);
  const call = (name: string) => void wrapped.find((t) => t.name === name)!.handler({});
  await clock.advanceTo(run.lastRealLine);
  await wrapped.find((t) => t.name === "treg_call")!.handler({});
  const kinds: Array<"instant" | "long" | "failed-source"> = ["instant", "long", "failed-source"];
  let i = 0;
  for (const [j, turnAt] of run.turns.entries()) {
    await clock.advanceTo(turnAt);
    if (kind === "none") continue;
    if (kind === "unmarked-noise") { await w.observed.addEvent("m", { kind: "progress", message_ar: "ص", counts: { pages: j } }); await w.observed.addEvent("m", { kind: "system", message_ar: "س" }); continue; }
    const k = kind === "mixed" ? kinds[i++ % 3] : kind;
    // a non-source tool may last up to 6 s; a source read that fails up to 3 s (a read in flight postpones the due line until it returns, N1: so the quiet is at most 12 s + that read)
    toolMs = Math.max(0, Math.min(k === "failed-source" ? 3 * S : 6 * S, (run.turns[j + 1] ?? run.endAt) - turnAt - 100));
    call(k === "instant" ? "run_code" : k === "long" ? "save_rows" : "web_scrape");
  }
  await clock.advanceTo(run.endAt);
  await wrapped.find((t) => t.name === "propose_plan")!.handler({});
  w.watch.dispose();
  const written = w.all.length;
  await clock.advance(10 * 60 * S);
  expect(w.all.length, "nothing is written after the plan").toBe(written);
  const lines = w.log.filter((l) => l.at >= run.lastRealLine);
  const times = [...lines.map((l) => l.at), run.endAt];
  const gaps = times.slice(1).map((t, j) => t - times[j]);
  return { lines, gaps, maxGap: Math.max(...gaps), pending: clock.pending() };
}

describe("MUST PASS: the replay of the two real timelines (the gate's failure)", () => {
  for (const [name, run] of [["B (msn_1f07…: 49.3 -> plan 89.9)", RUN_B], ["A (msn_bf7b…: 47.9 -> plan 90.8)", RUN_A]] as const) {
    for (const kind of ["none", "instant", "long", "failed-source", "mixed", "unmarked-noise"] as const) {
      it(`${name}, closing turns of kind «${kind}»: a new customer line at least every 15 s (the longest quiet BY THE VISIBLE HEADLINE (marked lines) is 12 s, plus a source read still running at that moment), the three sentences in order, nothing after the plan`, async () => {
        const r = await replay(run, kind);
        expect(r.maxGap).toBeLessThanOrEqual(15 * S);
        expect(r.lines.map((l) => l.text)).toEqual([READ_1, LINE_1, LINE_2, LINE_3]);
        if (kind === "none" || kind === "instant" || kind === "long" || kind === "unmarked-noise") expect(r.lines.map((l) => l.at)).toEqual([run.lastRealLine, run.lastRealLine + 12 * S, run.lastRealLine + 24 * S, run.lastRealLine + 36 * S]);
        expect(r.pending).toBe(0);
      });
    }
  }
  it("MUST PASS (sweep): 300 seeded turn lists inside the stated range (gaps 1-9 s, any mix of tools, a stretch of 38-45 s) never leave a quiet longer than 15 s", async () => {
    let seed = 20261205;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let n = 0; n < 300; n++) {
      const last = 40_000 + Math.floor(rnd() * 20_000); const turns: number[] = []; let t = last;
      const end = last + 38_000 + Math.floor(rnd() * 7_000);
      for (;;) { t += 1000 + Math.floor(rnd() * 8000); if (t >= end) break; turns.push(t); }
      const r = await replay({ lastRealLine: last, endAt: end, turns }, (["none", "instant", "long", "failed-source", "mixed", "unmarked-noise"] as const)[n % 6]);
      expect(r.maxGap, `sweep ${n}`).toBeLessThanOrEqual(15 * S);
    }
  });
  it("the stretches of the two real runs are 40.6 s and 42.9 s: both are longer than 15 s, so the gate was right to fail them", () => {
    expect(RUN_B.endAt - RUN_B.lastRealLine).toBe(40_600);
    expect(RUN_A.endAt - RUN_A.lastRealLine).toBe(42_900);
  });
});

describe("through the real planning run", () => {
  afterEach(() => { vi.useRealTimers(); });
  const boot = async (id: string, script: (input: any) => Promise<void>) => {
    const { loadTregCatalog } = await import("../src/lib/treg/catalog");
    const { createMemoryStore, newMission } = await import("../agent/src/memoryStore");
    const { runPlanning } = await import("../agent/src/runMission");
    const { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, postsPage, tregResult } = await import("./helpers/agentHarness");
    const { fakeMoneyClient } = await import("./helpers/agentMoney");
    const { PLANNING_NUDGE, NO_CALLS_NUDGE } = await import("../agent/src/nudge");
    vi.useFakeTimers();
    const store = createMemoryStore(); const money = fakeMoneyClient(); const rec = fakeRecorder();
    store.missions.set(id, newMission({ id, user_id: USER_ID, request_text: "أريد منشورات عن القهوة", status: "planning" }));
    const queue = [tregResult(postsPage(5), 0.025)];
    // INTENDED change (STEPS-PR1 Step 2, MP5): a script with no sent call ends silently and gets ONE NO_CALLS run; like the rows nudge run, it returns at once here (replaying the script would sleep on a fake clock this test no longer advances)
    const driver = { run: async (input: any) => { if (String(input.userPrompt).includes(PLANNING_NUDGE) || String(input.userPrompt).includes(NO_CALLS_NUDGE)) return { llmCostUsd: 0, turns: 0, stop: "end" }; await script({ ...input, POSTS_ENDPOINT }); return { llmCostUsd: 0, turns: 1, stop: "end" }; } };
    const deps: any = { store, client: money.client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: async () => queue.shift()!, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN };
    const done = runPlanning(deps, store.missions.get(id)!);
    const lines = () => store.events.filter((e) => e.kind === "progress").map((e) => e.message_ar);
    return { store, done, lines };
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const toolOf = (input: any, name: string): ToolSpec => input.tools.find((t: ToolSpec) => t.name === name)!;

  it("the model thinks 40 s after the first read with only non-source tool calls every 5 s: the customer gets the three sentences at +12, +24, +36 s, and a run that ended leaves no timer", async () => {
    const r = await boot("msn_p3", async (input) => {
      await toolOf(input, "treg_call").handler({ endpoint_id: input.POSTS_ENDPOINT, params: { query: "قهوة", max_results: 5 }, why: "the fixture source is the one under test" });
      for (let i = 0; i < 8; i++) { await sleep(5_000); await toolOf(input, "propose_plan").handler({}); }
    });
    await vi.advanceTimersByTimeAsync(41_000);
    await r.done;
    const lines = r.lines();
    expect(lines.slice(lines.indexOf(READ_1))).toEqual([READ_1, LINE_1, LINE_2, LINE_3]);
    const before = r.store.events.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(r.store.events.length).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("MUST PASS: the clock starts WITH the run (no source line yet): 12 s of the model reading the request -> sentence 1", async () => {
    const r = await boot("msn_p3c", async () => { await sleep(13_000); });
    await vi.advanceTimersByTimeAsync(14_000);
    await r.done;
    expect(r.lines()).toContain(LINE_1);
  });

  it("MUST PASS: a line the MODEL writes through report_progress (the real tool, through the run's store; it has no live_line mark) does NOT restart the clock: S1 still comes 12 s after the run began", async () => {
    const r = await boot("msn_p3d", async (input) => {
      await sleep(8_000);
      await toolOf(input, "report_progress").handler({ message_ar: "نجمع العينات من المصدر" });
      await sleep(5_000);
    });
    await vi.advanceTimersByTimeAsync(14_000);
    await r.done;
    expect(r.lines()).toEqual(["نجمع العينات من المصدر", LINE_1]);
  });

  it("MUST PASS: a line written through the real report_progress that DOES carry the live_line mark (it is the headline) restarts the clock through the run's store: S1 comes 12 s after IT, not 12 s after the start (proves the store wiring, mutant M11)", async () => {
    const r = await boot("msn_p3f", async (input) => {
      await sleep(8_000);
      await toolOf(input, "report_progress").handler({ message_ar: "نجمع العينات من المصدر", counts: { [LIVE_LINE_KEY]: 1 } });
      await sleep(11_000);
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await r.done;
    expect(r.lines()).toEqual(["نجمع العينات من المصدر"]);
    const again = await boot("msn_p3g", async (input) => {
      await sleep(8_000);
      await toolOf(input, "report_progress").handler({ message_ar: "نجمع العينات من المصدر", counts: { [LIVE_LINE_KEY]: 1 } });
      await sleep(13_000);
    });
    await vi.advanceTimersByTimeAsync(22_000);
    await again.done;
    expect(again.lines()).toEqual(["نجمع العينات من المصدر", LINE_1]);
  });

  it("COUNTER: the run ENDS 3 s after the last read: nothing is written after it, and no timer is left (dispose in runOnce's finally)", async () => {
    const r = await boot("msn_p3b", async (input) => {
      await toolOf(input, "treg_call").handler({ endpoint_id: input.POSTS_ENDPOINT, params: { query: "قهوة", max_results: 5 }, why: "the fixture source is the one under test" });
      await sleep(3_000);
    });
    await vi.advanceTimersByTimeAsync(4_000);
    await r.done;
    const before = r.store.events.length;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(r.store.events.length).toBe(before);
    expect(r.lines()).not.toContain(LINE_1);
  });

  it("MUST PASS (B1): bucket-file failure + two Proxies of the same raw store record the conflict question once and emit one «question» event; normal path unchanged", async () => {
    const { createMemoryStore, newMission } = await import("../agent/src/memoryStore");
    const { recordQuestionOnce } = await import("../agent/src/companyPeopleRecovery");
    const { USER_ID } = await import("./helpers/agentHarness");

    const failBucket = () => { throw new Error("bucket unavailable"); };
    const mkStore = () => {
      const s = createMemoryStore();
      s.getFile = failBucket;
      s.putFile = failBucket;
      return s;
    };

    // 1) Raw store twice -> [true, false], 1 question event
    const s1 = mkStore();
    s1.missions.set("msn_b1_raw", newMission({ id: "msn_b1_raw", user_id: USER_ID, request_text: "أريد شركات تقنية", status: "planning" }));
    expect(await recordQuestionOnce({ store: s1, missionId: "msn_b1_raw", question_ar: "سؤال تجريبي؟", options_ar: ["خيار ١", "خيار ٢"] })).toBe(true);
    expect(await recordQuestionOnce({ store: s1, missionId: "msn_b1_raw", question_ar: "سؤال تجريبي؟", options_ar: ["خيار ١", "خيار ٢"] })).toBe(false);
    expect(s1.events.filter((e) => e.kind === "question")).toHaveLength(1);

    // 2) Two Proxies over the same raw store (simulating two runPlanning calls) -> [true, false], 1 question event
    const s2 = mkStore();
    s2.missions.set("msn_b1_proxy", newMission({ id: "msn_b1_proxy", user_id: USER_ID, request_text: "أريد شركات تقنية", status: "planning" }));
    const p1 = observeVisibleLines(s2, () => {});
    const p2 = observeVisibleLines(s2, () => {});
    expect(await recordQuestionOnce({ store: p1, missionId: "msn_b1_proxy", question_ar: "سؤال تجريبي؟", options_ar: ["خيار ١", "خيار ٢"] })).toBe(true);
    expect(await recordQuestionOnce({ store: p2, missionId: "msn_b1_proxy", question_ar: "سؤال تجريبي؟", options_ar: ["خيار ١", "خيار ٢"] })).toBe(false);
    expect(s2.events.filter((e) => e.kind === "question")).toHaveLength(1);

    // 3) Normal path: two distinct raw stores do not share in-process runState
    const s3 = mkStore();
    s3.missions.set("msn_b1_proxy", newMission({ id: "msn_b1_proxy", user_id: USER_ID, request_text: "أريد شركات تقنية", status: "planning" }));
    expect(await recordQuestionOnce({ store: observeVisibleLines(s3, () => {}), missionId: "msn_b1_proxy", question_ar: "سؤال تجريبي؟", options_ar: ["خيار ١", "خيار ٢"] })).toBe(true);
  });
});
