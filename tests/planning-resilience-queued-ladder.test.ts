import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer, type QueueInfo } from "../src/lib/agentMission/customerView";
import { NOT_PICKED_UP_LINE_AR } from "../src/lib/agentMission/pickupLine";
import { REQUEUED_COUNT_KEY, REQUEUE_WAIT_GAP_MS, REQUEUE_WAIT_LINES_AR, requeueWaitLineAr } from "../src/lib/agentMission/requeueWait";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import type { ModelDriver } from "../agent/src/driver";
import { runMissionSafely, type RunnerDeps } from "../agent/src/runMission";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261205-planning-resilience C. After a planning requeue the card showed only the queue sentence and the tick (live msn_c2f1b17caccf998cba2f: ~24 s). The view now says a new true sentence every 12 s since the
 * requeue, only while the mission is `queued`, and never after a plan, a question, or the run taking the mission again.
 */
afterEach(() => { vi.unstubAllGlobals(); });
const T0 = Date.parse("2026-12-05T09:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const REQUEUE_AT = 58;
const row = (status: string, plan_public: any = null): MissionRowForCustomer => ({ id: "msn_c1", status, question_ar: null, plan_public, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: at(0), error: null } as any);
const ev = (id: number, kind: string, message_ar: string, counts: Record<string, number> | null, s: number): EventForCustomer => ({ id, kind, message_ar, counts, created_at: at(s) });
const REQUEUE_TEXT = "سنعيد التخطيط لطلبك من البداية دون خصم.";
const events = (): EventForCustomer[] => [ev(1, "system", "بدأ الوكيل دراسة طلبك.", {}, 0), ev(2, "progress", "نفحص المصادر المتاحة لطلبك · الفحص ١", { sources: 1, live_line: 1 }, 20), ev(3, "system", REQUEUE_TEXT, { [REQUEUED_COUNT_KEY]: 1 }, REQUEUE_AT)];
const ALIVE: QueueInfo = { ahead: 0, running: 0, workerAlive: true };
const BUSY: QueueInfo = { ahead: 1, running: 0, workerAlive: true };
const view = (status: string, afterRequeueS: number, over: { queue?: QueueInfo | null; events?: EventForCustomer[]; plan?: any } = {}) =>
  customerMissionView({ mission: row(status, over.plan ?? null), events: over.events ?? events(), queue: over.queue === undefined ? ALIVE : over.queue, now: T0 + (REQUEUE_AT + afterRequeueS) * 1000, callsMade: 3 });
const html = (v: ReturnType<typeof view>, quietS = 0) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false, quietSinceMs: T0, nowMs: T0 + quietS * 1000 }));
const count = (text: string, part: string) => text.split(part).length - 1;
const [W1, W2, W3] = REQUEUE_WAIT_LINES_AR;

describe("C — a new honest line every 12 s while queued after a requeue", () => {
  it("must-pass: the queue sentence for the first 12 s (as today), then W1 at +12, W2 at +24, W3 at +36, and W3 stays after that", () => {
    expect(view("queued", 0).currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    expect(view("queued", 11.9).currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    expect(view("queued", 12).currentLineAr).toBe(W1);
    expect(view("queued", 23.9).currentLineAr).toBe(W1);
    expect(view("queued", 24).currentLineAr).toBe(W2);
    expect(view("queued", 36).currentLineAr).toBe(W3);
    expect(view("queued", 600).currentLineAr).toBe(W3);
  });

  it("must-pass: the longest the headline stays the same from the requeue to +36 s is 12 s (sampled every 0.5 s); it was 24 s and more", () => {
    let last = view("queued", 0).currentLineAr;
    let since = 0;
    let longest = 0;
    for (let s = 0.5; s <= 36; s += 0.5) {
      const now = view("queued", s).currentLineAr;
      if (now !== last) { longest = Math.max(longest, s - since); since = s; last = now; }
    }
    longest = Math.max(longest, 36 - since);
    expect(longest).toBeLessThanOrEqual(12);
    expect(new Set([NOT_PICKED_UP_LINE_AR, W1, W2, W3]).size).toBe(4);
  });

  it("must-pass: the card draws each sentence once (the queue box says the queue sentence, the live line says the ladder sentence; never the same sentence twice)", () => {
    for (const [s, line] of [[13, W1], [25, W2], [40, W3]] as const) {
      const out = html(view("queued", s), s);
      expect(count(out, line)).toBe(1);
      expect(count(out, NOT_PICKED_UP_LINE_AR)).toBe(1);
    }
    const busy = html(view("queued", 13, { queue: BUSY }), 13);
    expect(count(busy, W1)).toBe(1);
    expect(count(busy, "طلبك ينتظر دوره")).toBe(1);
  });

  it("must-pass: with no queue reading the ladder still speaks (the requeue sentence is the headline for the first 12 s, as today)", () => {
    expect(view("queued", 3, { queue: null }).currentLineAr).toBe(REQUEUE_TEXT);
    expect(view("queued", 13, { queue: null }).currentLineAr).toBe(W1);
  });

  it("must-pass: the real requeue event the worker writes is the one the view reads (planning stopped by a restart → W1 12 s later)", async () => {
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const driver: ModelDriver = { run: async () => ({ llmCostUsd: 0.0075, turns: 3, stop: "error", error: "Claude Code process exited with code 143" }) };
    const deps: RunnerDeps = { store, client: money.client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: (async () => { throw new Error("no provider call in this test"); }) as any, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN };
    store.missions.set("msn_c1", newMission({ id: "msn_c1", user_id: USER_ID, request_text: "عايز المقر الرئيسي والموقع لثلاث شركات", status: "planning", worker_id: "w1", lease_until: new Date(Date.now() + 60_000).toISOString() }));
    await runMissionSafely(deps, store.missions.get("msn_c1")!);
    const written = store.events.filter((e) => e.mission_id === "msn_c1").map((e, i) => ({ id: i + 1, kind: e.kind, message_ar: e.message_ar, counts: (e.counts ?? null) as Record<string, number> | null, created_at: new Date(Date.now() - 20_000).toISOString() }));
    const v = customerMissionView({ mission: { ...row("queued"), created_at: new Date(Date.now() - 60_000).toISOString() }, events: written, queue: ALIVE, now: Date.now(), callsMade: 0 });
    expect(store.missions.get("msn_c1")!.status).toBe("queued");
    expect(v.currentLineAr).toBe(W1);
  });

  it("every sentence passes the customer-text check, is different, and carries no digit, source name or time", () => {
    for (const line of REQUEUE_WAIT_LINES_AR) {
      expect(checkCustomerText(line).issues).toEqual([]);
      expect(line).not.toMatch(/[0-9٠-٩]/);
    }
    expect(new Set(REQUEUE_WAIT_LINES_AR).size).toBe(3);
    expect([...REQUEUE_WAIT_LINES_AR]).toEqual(["طلبك ما زال محفوظًا.", "إعادة التخطيط لم تبدأ بعد.", "لا تحتاج إلى إعادة إرسال طلبك."]); // the Designer's exact sentences C1, C2, C3 (COPY.md)
  });

  it("the helper: none before the first gap, none for a bad number, the ladder after it", () => {
    expect(REQUEUE_WAIT_GAP_MS).toBe(12_000);
    expect(requeueWaitLineAr(0)).toBeNull();
    expect(requeueWaitLineAr(-5_000)).toBeNull();
    expect(requeueWaitLineAr(Number.NaN)).toBeNull();
    expect(requeueWaitLineAr(11_999)).toBeNull();
    expect(requeueWaitLineAr(12_000)).toBe(W1);
    expect(requeueWaitLineAr(24_000)).toBe(W2);
    expect(requeueWaitLineAr(36_000)).toBe(W3);
    expect(requeueWaitLineAr(3_600_000)).toBe(W3);
  });

  it("counter: a queued mission that was never requeued has exactly the view it had, at any time", () => {
    const plain = events().slice(0, 2);
    for (const s of [0, 12, 30, 90]) {
      expect(view("queued", s, { events: plain }).currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    }
  });

  it("must-pass (N1): requeue → question → answer → queued again: the queue sentence speaks alone at every time, never a ladder sentence", () => {
    const answered = [...events(), ev(4, "question", "أي دولة؟", null, 70), ev(5, "answer", "مصر", null, 80)];
    for (const s of [0, 12, 13, 25, 40, 300]) {
      const v = view("queued", s, { events: answered });
      expect(v.currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
      expect(REQUEUE_WAIT_LINES_AR as readonly string[]).not.toContain(v.currentLineAr);
    }
  });

  it("counter (N1): a requeue AFTER the answer still gets the ladder, counted from that newer requeue", () => {
    const again = [...events(), ev(4, "question", "أي دولة؟", null, 70), ev(5, "answer", "مصر", null, 80), ev(6, "system", REQUEUE_TEXT, { [REQUEUED_COUNT_KEY]: 2 }, 100)];
    const at100 = (s: number) => customerMissionView({ mission: row("queued"), events: again, queue: ALIVE, now: T0 + (100 + s) * 1000, callsMade: 3 });
    expect(at100(5).currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    expect(at100(12).currentLineAr).toBe(W1);
    expect(at100(24).currentLineAr).toBe(W2);
  });

  it("counter (N1): a later event that is not an answer (a note, a question not yet answered) does not cancel the ladder", () => {
    const later = [...events(), ev(4, "system", "ملاحظة", { something: 1 }, 60), ev(5, "question", "أي دولة؟", null, 62)];
    expect(view("queued", 13, { events: later }).currentLineAr).toBe(W1);
    expect(view("queued", 25, { events: later }).currentLineAr).toBe(W2);
  });

  it("must-pass (N3): two requeues: the ladder follows the NEWEST one (it restarts at the new requeue, it does not stay on the old one's last rung)", () => {
    const two = [...events(), ev(4, "system", REQUEUE_TEXT, { [REQUEUED_COUNT_KEY]: 2 }, 200)];
    const at = (s: number) => customerMissionView({ mission: row("queued"), events: two, queue: ALIVE, now: T0 + (200 + s) * 1000, callsMade: 3 });
    expect(at(5).currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    expect(at(12).currentLineAr).toBe(W1);
    expect(at(24).currentLineAr).toBe(W2);
    expect(at(36).currentLineAr).toBe(W3);
  });

  it("counter: another system event (not the requeue mark) starts no ladder", () => {
    const other = [...events().slice(0, 2), ev(3, "system", "حدث آخر", { something: 1 }, REQUEUE_AT)];
    expect(view("queued", 30, { events: other }).currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
  });

  it("counter: once the run takes the mission again (planning), a plan is ready, a question is asked, or it ended, no ladder sentence is ever the headline", () => {
    const plan = { summary_ar: "خطة", stages: [{ key: "s1", title_ar: "الشركات", expected_rows: 3, deliver: true, columns: [], sample_rows: [] }], price: { max_charge_points: 10, reserve_points: 10 } };
    for (const [status, over] of [["planning", {}], ["plan_ready", { plan }], ["needs_input", {}], ["unserved", {}], ["failed", {}], ["cancelled", {}], ["approved", {}], ["executing", {}]] as Array<[string, { plan?: any }]>) {
      for (const s of [13, 25, 40, 300]) expect(REQUEUE_WAIT_LINES_AR as readonly string[]).not.toContain(view(status, s, over).currentLineAr);
    }
  });

  it("counter: while the service is paused (no worker alive) the pause notice speaks alone, as today: the ladder adds no second pause sentence", () => {
    const paused: QueueInfo = { ahead: 0, running: 0, workerAlive: false };
    const v = view("queued", 30, { queue: paused });
    expect(v.currentLineAr).toBe(v.queueLineAr);
    expect(REQUEUE_WAIT_LINES_AR as readonly string[]).not.toContain(v.currentLineAr);
    expect(count(html(v, 30), "الخدمة متوقفة مؤقتًا")).toBeGreaterThanOrEqual(1);
    expect(count(html(v, 30), "مهمتك محفوظة وتكمل أول ما تعود للعمل")).toBe(1);
  });

  it("counter: the pause notice, the queue sentence and every other field of the view are unchanged by the ladder (only the headline differs)", () => {
    const withLadder = view("queued", 30);
    const without = view("queued", 30, { events: events().slice(0, 2) });
    const { currentLineAr: _a, ...restA } = withLadder as any;
    const { currentLineAr: _b, ...restB } = without as any;
    expect(restA.queueLineAr).toBe(restB.queueLineAr);
    expect(restA.delayAr).toBe(restB.delayAr);
    expect(restA.phase).toBe(restB.phase);
  });
});
