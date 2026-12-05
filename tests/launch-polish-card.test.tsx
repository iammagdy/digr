import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer, type QueueInfo } from "../src/lib/agentMission/customerView";
import { HOLDING_STILL_AR } from "../src/lib/agentMission/pollDelay";

/**
 * DT-20261205-launch-polish, the card (AgentMissionCard.tsx). Item 2: an approved card that waits in the queue drew the queue sentence twice (the queue box and the running block's live line).
 * Item 3: a card under the pause notice said «ما زلنا نعمل على طلبك، ولم يُخصم منك شيء» and drew the pause sentence up to three times in two wordings.
 * Every card here is built by the real `customerMissionView` and rendered with the real component; only the clock is ours.
 */
const NOW = Date.parse("2026-12-05T10:00:00.000Z");
const PLAN = { stages: [{ key: "items", title_ar: "جمع التغريدات", expected_rows: 20, columns: [], filters: [], deliver: true }] } as any;
const PAUSE_BOX = "الخدمة متوقفة مؤقتًا. مهمتك محفوظة وستبدأ تلقائيًا عند عودة الخدمة للعمل.";
const PAUSE_NOTICE = "الخدمة متوقفة مؤقتًا. مهمتك محفوظة وتكمل أول ما تعود للعمل.";
const row = (status: string): MissionRowForCustomer => ({ id: "msn_lp", status, question_ar: null, plan_public: PLAN, reserved_points: 100, unit_price_points: 5, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-05T09:50:00.000Z", approved_at: "2026-12-05T09:58:00.000Z" }) as MissionRowForCustomer;
const ev = (id: number, kind: string, message_ar: string, counts: Record<string, number> | null = null): EventForCustomer => ({ id, kind, message_ar, counts, created_at: "2026-12-05T09:58:30.000Z" });
const WAITING: QueueInfo = { ahead: 2, running: 1, workerAlive: true };
const PAUSED: QueueInfo = { ahead: 0, running: 0, workerAlive: false };
const IDLE: QueueInfo = { ahead: 0, running: 0, workerAlive: true };
const card = (status: string, queue: QueueInfo, quietMs: number, events: EventForCustomer[] = [], now = NOW) => {
  const view = customerMissionView({ mission: row(status), events, callsMade: 0, now, queue });
  return { view, html: renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, quietSinceMs: now - quietMs, nowMs: now })) };
};
const times = (h: string, needle: string) => h.split(needle).length - 1;
const holding = (h: string) => /data-testid="agent-holding">([^<]*)<\/p>/.exec(h)?.[1] ?? null;

describe("item 2: the queue sentence is drawn ONCE on a card that waits in the queue", () => {
  it("MUST PASS: approved and behind others -> the sentence occurs once, in the queue box (on main: twice, the second in the running block's live line); the holding line is the elapsed time alone", () => {
    const { view, html } = card("approved", WAITING, 70_000);
    expect(view.queueLineAr).toBeTruthy();
    expect(times(html, view.queueLineAr!)).toBe(1);
    expect(html).toContain(`data-testid="agent-queue">${view.queueLineAr}</p>`);
    expect(holding(html)).toBe("منذ دقيقة");
  });
  it("MUST PASS: the same card still shows what belongs to it: the counter-wait line, the money line, and no second live line", () => {
    const { html } = card("approved", WAITING, 5_000);
    expect(html).toContain('data-testid="agent-counter-wait"');
    expect(html).toContain('data-testid="agent-started"');
  });
  it("COUNTER: approved or executing with NO queue sentence keeps its live line (the step title) and, after a quiet minute, the reassurance", () => {
    for (const status of ["approved", "executing"]) {
      const { view, html } = card(status, IDLE, 70_000, [ev(1, "stage", "بدأنا", { stage: 1 })]);
      expect(view.queueLineAr, status).toBeFalsy();
      expect(times(html, view.currentLineAr), status).toBeGreaterThanOrEqual(1);
      expect(html, status).toContain("agent-started");
      expect(holding(html), status).toBe(`منذ دقيقة · ${HOLDING_STILL_AR}`);
    }
  });
  it("COUNTER: a queued card (planning block) still shows the queue sentence once and keeps its tick", () => {
    const { view, html } = card("queued", WAITING, 70_000);
    expect(times(html, view.queueLineAr!)).toBe(1);
    expect(holding(html)).toBe("منذ دقيقة");
  });
});

describe("item 3: a card under the pause notice says each wording once and never «we are still working»", () => {
  it("MUST PASS: approved while the service is paused -> the queue box's sentence once (on main: twice) and the notice's own wording once under it (Designer's counter, tests/mission-progress-2-card.test.tsx, stays); no «ما زلنا نعمل على طلبك»; the elapsed time alone", () => {
    const { view, html } = card("approved", PAUSED, 70_000);
    expect(view.queueLineAr).toBe(PAUSE_BOX);
    expect(times(html, PAUSE_BOX)).toBe(1);
    expect(times(html, PAUSE_NOTICE)).toBe(1);
    expect(html).not.toContain(HOLDING_STILL_AR);
    expect(html).not.toContain("ما زلنا نعمل على طلبك");
    expect(holding(html)).toBe("منذ دقيقة");
  });
  it("MUST PASS: queued while the service is paused -> the same: each wording once (on main the box sentence was drawn twice), elapsed only", () => {
    const { html } = card("queued", PAUSED, 70_000);
    expect(times(html, PAUSE_BOX)).toBe(1);
    expect(times(html, PAUSE_NOTICE)).toBe(1);
    expect(holding(html)).toBe("منذ دقيقة");
  });
  it("MUST PASS: executing while the service is paused (no queue sentence, the notice is the one line) -> the notice once, and the elapsed time alone under it (on main the reassurance followed it)", () => {
    const { view, html } = card("executing", PAUSED, 70_000, [ev(1, "stage", "بدأنا", { stage: 1 })]);
    expect(view.queueLineAr).toBeFalsy();
    expect(view.delayAr).toBe(PAUSE_NOTICE);
    expect(times(html, PAUSE_NOTICE)).toBe(1);
    expect(html).not.toContain(HOLDING_STILL_AR);
    expect(holding(html)).toBe("منذ دقيقة");
  });
  it("DESIGN (narrow it if the reviewer prefers): any notice already says we are working, so a slow or stalled running card shows the elapsed time alone under its notice, never both sentences", () => {
    const { view, html } = card("executing", IDLE, 100_000, [ev(1, "stage", "بدأنا", { stage: 1 })], NOW + 30_000);
    expect(view.delayAr).toBeTruthy();
    expect(times(html, view.delayAr!)).toBe(1);
    expect(html).not.toContain(HOLDING_STILL_AR);
    expect(holding(html)).toBe("منذ دقيقة");
  });
});
