import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { StepTrack } from "../src/components/mission/cardParts";
import { NOT_PICKED_UP_LINE_AR } from "../src/lib/agentMission/pickupLine";
import { customerMissionView, queueLine, type EventForCustomer, type MissionRowForCustomer, type QueueInfo } from "../src/lib/agentMission/customerView";
import { HOLDING_LINE_AFTER_MS } from "../src/lib/agentMission/pollDelay";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * DT-20261204-mission-progress-2, items 2 and 3 (live msn_4f19af904c8636de36e9: 59 s «queued» with nothing on the card; «عينة N من M» existed only in the view data).
 * 2. The running step of the planning track shows its count: «العينة · عينة ١ من ٢». 3. A mission that is still `queued` says so, from its stored status. 4. The «منذ N ثانية» line starts after 10 s.
 */
const NOW = Date.parse("2026-12-04T14:23:00.000Z");
const row = (status: string): MissionRowForCustomer => ({ id: "msn_q", status, question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-04T14:22:10.000Z" }) as MissionRowForCustomer;
const ev = (id: number, counts: Record<string, number> | null, message_ar = "نجرّب قراءة عينة من المصدر · القراءة ١"): EventForCustomer => ({ id, kind: "progress", message_ar, counts, created_at: "2026-12-04T14:22:50.000Z" });
const IDLE: QueueInfo = { ahead: 0, running: 0, workerAlive: true };

describe("item 2: the planning track shows the sample count in the running step", () => {
  it("«عينة ١ من ٢» is on the card (the step label), not only in the view data", () => {
    const v = customerMissionView({ mission: row("planning"), events: [ev(1, { samples: 1, stages: 2 })], callsMade: 1, now: NOW });
    expect(v.steps[2].state).toBe("running");
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false }));
    expect(html).toContain("العينة");
    expect(html).toContain("عينة ١ من ٢");
  });
  it("StepTrack: the count is in the RUNNING step only (a done or waiting step with a count shows none)", () => {
    const steps = [
      { id: "a", titleAr: "أ", state: "done", countAr: "عينة ٢ من ٢" }, { id: "b", titleAr: "ب", state: "done" },
      { id: "c", titleAr: "ج", state: "running", countAr: "عينة ١ من ٢" }, { id: "d", titleAr: "د", state: "waiting", countAr: "عينة ٣ من ٣" },
    ] as any;
    const html = renderToStaticMarkup(createElement(StepTrack, { steps }));
    expect(html.match(/agent-track-count/g)).toHaveLength(1);
    expect(html).toContain("عينة ١ من ٢");
    expect(html).not.toContain("عينة ٢ من ٢");
    expect(html).not.toContain("عينة ٣ من ٣");
  });
  it("COUNTER: with no count (number of stages unknown) the track is exactly as before (no count element)", () => {
    const v = customerMissionView({ mission: row("planning"), events: [ev(1, { samples: 1 })], callsMade: 1, now: NOW });
    const html = renderToStaticMarkup(createElement(StepTrack, { steps: v.steps }));
    expect(html).not.toContain("agent-track-count");
  });
});

describe("item 3: an honest line while the mission is not picked up", () => {
  it("a `queued` mission with an idle, alive worker says it is stored and will start by itself (FD-3: this was null for 59 s)", () => {
    const v = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: IDLE });
    expect(v.queueLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    expect(v.currentLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    expect(renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false }))).toContain(NOT_PICKED_UP_LINE_AR);
  });
  it("the sentence passes the customer-text check, gives no time and no number, and says nothing was charged", () => {
    expect(checkCustomerText(NOT_PICKED_UP_LINE_AR).issues).toEqual([]);
    expect(NOT_PICKED_UP_LINE_AR).not.toMatch(/[0-9٠-٩]|ثانية|ثواني|دقيقة|دقائق/);
    expect(NOT_PICKED_UP_LINE_AR).toContain("لم يُخصم منك شيء");
  });
  it("flag on (stage 3 queue line): the same line for a `queued` mission; an `approved` one still says nothing (starting now)", () => {
    const on = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: IDLE, stage3Queue: { approvedAtMs: null } });
    expect(on.queueLineAr).toBe(NOT_PICKED_UP_LINE_AR);
    const approved = customerMissionView({ mission: row("approved"), events: [], callsMade: 0, now: NOW, queue: IDLE, stage3Queue: { approvedAtMs: NOW - 5_000 } });
    expect(approved.queueLineAr).toBeNull();
  });
  it("COUNTER: with no queue information at all the view says nothing new (the worker's state is unknown, so nothing is claimed)", () => {
    expect(customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW }).queueLineAr).toBeNull();
  });
  it("COUNTER: a line the queue already has is kept (worker away; waiting behind others)", () => {
    const away = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: { ahead: 0, running: 0, workerAlive: false } });
    expect(away.queueLineAr).toContain("الخدمة متوقفة مؤقتًا");
    const behind = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: { ahead: 2, running: 1, workerAlive: true } });
    expect(behind.queueLineAr).toContain("طلبك ينتظر");
    expect(behind.queueLineAr).not.toBe(NOT_PICKED_UP_LINE_AR);
  });
  it("COUNTER: once the worker took it (planning), and for every later status, no pickup line", () => {
    for (const status of ["planning", "plan_ready", "needs_input", "executing", "done", "failed", "cancelled", "approved"]) {
      const v = customerMissionView({ mission: row(status), events: [], callsMade: 0, now: NOW, queue: IDLE });
      expect(v.queueLineAr, status).not.toBe(NOT_PICKED_UP_LINE_AR);
    }
  });
  it("COUNTER: `queueLine` — an `approved` mission with an idle worker is unchanged (null, position 1)", () => {
    expect(queueLine("approved", IDLE)).toEqual({ lineAr: null, position: 1 });
    expect(queueLine("queued", IDLE)).toEqual({ lineAr: NOT_PICKED_UP_LINE_AR, position: 1 });
  });
});

describe("the holding line starts after 10 seconds", () => {
  const v = customerMissionView({ mission: row("planning"), events: [ev(1, { samples: 1, stages: 2 })], callsMade: 1, now: NOW });
  const html = (quiet: number) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false, quietSinceMs: NOW - quiet, nowMs: NOW }));
  it("the constant is 10 s; at 10 s the line is there, at 9 s it is not", () => {
    expect(HOLDING_LINE_AFTER_MS).toBe(10_000);
    expect(html(10_000)).toContain("منذ ١٠ ثوانٍ");   // Designer copy: «منذ ١٠ ثوانٍ» at 10 s, «منذ N ثانية» from 11 s
    expect(html(11_000)).toContain("منذ ١١ ثانية");
    expect(html(10_000)).not.toContain("منذ ١٠ ثانية");
    expect(html(9_000)).not.toContain("agent-holding");
  });
  it("COUNTER: at one minute the elapsed part follows (the honest sentence is only for a running card with no live headline: mission-progress-3 amendment 1)", () => {
    expect(html(70_000)).toContain("منذ دقيقة");
    expect(html(70_000)).not.toContain("ما زلنا نعمل على طلبك");
  });
});

describe("Designer risk 2: the queue line is shown and announced in ONE slot", () => {
  const queued = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: IDLE });
  const html = (quiet?: number) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view: queued, isGuest: false, ...(quiet !== undefined ? { quietSinceMs: NOW - quiet, nowMs: NOW } : {}) }));
  const count = (h: string, needle: string) => h.split(needle).length - 1;
  it("MUST PASS: the sentence appears once in the card markup, in the queue box, and the live line does not repeat it; since mission-progress-3 (item 5) the holding line after 30 s is the elapsed time ALONE (a tick, not the sentence)", () => {
    for (const h of [html(), html(30_000)]) {
      expect(count(h, NOT_PICKED_UP_LINE_AR)).toBe(1);
      expect(h).toContain('data-testid="agent-queue"');
      expect(h).not.toContain('data-testid="agent-live-line"');
    }
    expect(html()).not.toContain('data-testid="agent-holding"');
    expect(html(30_000)).toMatch(/data-testid="agent-holding">منذ ٣٠ ثانية<\/p>/);
  });
  it("the exact Designer sentence", () => {
    expect(NOT_PICKED_UP_LINE_AR).toBe("طلبك في الانتظار وسيبدأ تلقائيًا. لم يُخصم منك شيء.");
  });
  it("COUNTER: a card with no queue line still shows its live line (planning), and the holding line still comes at 10 s", () => {
    const v = customerMissionView({ mission: row("planning"), events: [ev(1, { samples: 1, stages: 2 })], callsMade: 1, now: NOW });
    const h = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false, quietSinceMs: NOW - 12_000, nowMs: NOW }));
    expect(h).toContain('data-testid="agent-live-line"');
    expect(h).toContain('data-testid="agent-holding"');
    expect(h).not.toContain('data-testid="agent-queue"');
  });
  it("COUNTER: when the service is away its own detail (delayAr) is still shown", () => {
    const away = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: { ahead: 0, running: 0, workerAlive: false } });
    expect(renderToStaticMarkup(createElement(AgentMissionCardBody, { view: away, isGuest: false }))).toContain("تكمل أول ما تعود للعمل");
  });
});
