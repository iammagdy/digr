import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { NOT_PICKED_UP_LINE_AR } from "../src/lib/agentMission/pickupLine";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer, type QueueInfo } from "../src/lib/agentMission/customerView";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { HOLDING_STILL_AR, holdingActiveAr, holdingLineAr, holdingSinceAr } from "../src/lib/agentMission/pollDelay";
import { freeShortDraftAr } from "../src/lib/agentMission/freeShortDraft";
import { itemNounOf } from "../src/lib/agentMission/itemNoun";

/**
 * DT-20261204-mission-progress-3, the card side: item 3 (the count is shown only while true), item 4 (the holding line does not repeat the live line), item 5 (a queued card keeps its tick),
 * item 7 (a discovery line does not outlive planning), C3 (the draft is built from stored counts).
 */
const NOW = Date.parse("2026-12-04T14:23:00.000Z");
const row = (status: string, extra: Partial<MissionRowForCustomer> = {}): MissionRowForCustomer => ({ id: "msn_p3", status, question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-04T14:22:10.000Z", ...extra } as MissionRowForCustomer);
const ev = (id: number, kind: string, message_ar: string, counts: Record<string, number> | null = null): EventForCustomer => ({ id, kind, message_ar, counts, created_at: "2026-12-04T14:22:50.000Z" });
const READ = (n: number, stages?: number): EventForCustomer => ev(n, "progress", `نجرّب قراءة عينة من المصدر · القراءة ${n}`, { samples: n, ...(stages ? { stages } : {}), live_line: 1 });
const IDLE: QueueInfo = { ahead: 0, running: 0, workerAlive: true };
const html = (view: ReturnType<typeof customerMissionView>, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, ...extra }));
const count = (h: string, needle: string) => h.split(needle).length - 1;

describe("item 3: «عينة N من M» is shown only while it is true", () => {
  const countOf = (reads: number, stages?: number) => customerMissionView({ mission: row("planning"), events: Array.from({ length: reads }, (_, i) => READ(i + 1, stages)), callsMade: reads, now: NOW }).steps[2].countAr;
  it("reads <= stages: «عينة N من M» (one read of two, two of two)", () => {
    expect(countOf(1, 2)).toBe("عينة ١ من ٢");
    expect(countOf(2, 2)).toBe("عينة ٢ من ٢");
  });
  it("MUST PASS: MORE reads than stages (a retry) shows NO count (before: it was clamped to «٢ من ٢» while a read was still going on)", () => {
    expect(countOf(3, 2)).toBeUndefined();
    expect(countOf(5, 2)).toBeUndefined();
  });
  it("COUNTER: stages unknown -> no count (as before); the step is still running and the bar ratio is not set from a false count", () => {
    expect(countOf(2)).toBeUndefined();
    const v = customerMissionView({ mission: row("planning"), events: [READ(1, 2), READ(2, 2), READ(3, 2)], callsMade: 3, now: NOW });
    expect(v.steps[2].state).toBe("running");
    expect(v.steps[2].ratio).toBeUndefined();
  });
});

describe("item 4: the holding line says only the elapsed time where the live line is drawn", () => {
  const v = customerMissionView({ mission: row("planning"), events: [READ(1, 2)], callsMade: 1, now: NOW });
  it("MUST PASS: the live sentence occurs ONCE in the markup, and the holding line is «منذ ١٢ ثانية» alone (it used to repeat the sentence)", () => {
    const h = html(v, { quietSinceMs: NOW - 12_000, nowMs: NOW });
    expect(count(h, "نجرّب قراءة عينة من المصدر · القراءة ١")).toBe(1);
    expect(h).toMatch(/data-testid="agent-holding">منذ ١٢ ثانية<\/p>/);
  });
  it("the elapsed part (Designer COPY.md): «منذ ١٠ ثوانٍ» at 10 s, «ثانية» from 11 s, «منذ دقيقة», «منذ دقيقتين», 3-10 minutes «دقائق», 11+ «دقيقة»; holdingSinceAr carries NO reassurance at 60 s or later; holdingActiveAr (a running card) adds it; holdingLineAr (no live line at all) = step + that", () => {
    expect(holdingSinceAr(10_000)).toBe("منذ ١٠ ثوانٍ");
    expect(holdingSinceAr(11_000)).toBe("منذ ١١ ثانية");
    expect(holdingSinceAr(59_000)).toBe("منذ ٥٩ ثانية");
    expect(holdingSinceAr(70_000)).toBe("منذ دقيقة");
    expect(holdingSinceAr(125_000)).toBe("منذ دقيقتين");
    expect(holdingSinceAr(3 * 60_000)).toBe("منذ ٣ دقائق".replace("3", "٣"));
    expect(holdingSinceAr(10 * 60_000)).toBe("منذ ١٠ دقائق");
    expect(holdingSinceAr(11 * 60_000)).toBe("منذ ١١ دقيقة");
    expect(holdingSinceAr(120 * 60_000)).toBe("منذ ١٢٠ دقيقة");
    expect(holdingActiveAr(20_000)).toBe("منذ ٢٠ ثانية");
    expect(holdingActiveAr(70_000)).toBe(`منذ دقيقة · ${HOLDING_STILL_AR}`);
    expect(holdingLineAr("نجهّز السعر", 20_000)).toBe("نجهّز السعر · منذ ٢٠ ثانية");
    expect(holdingLineAr("نجهّز السعر", 70_000)).toBe(`نجهّز السعر · منذ دقيقة · ${HOLDING_STILL_AR}`);
  });
  it("MUST PASS: at 70 s a planning card (live headline) and a queued card show the elapsed time ALONE, no reassurance", () => {
    const planning = customerMissionView({ mission: row("planning"), events: [READ(1, 2)], callsMade: 1, now: NOW });
    const hp = html(planning, { quietSinceMs: NOW - 70_000, nowMs: NOW });
    expect(hp).toMatch(/data-testid="agent-holding">منذ دقيقة<\/p>/);
    expect(hp).not.toContain(HOLDING_STILL_AR);
    const queuedV = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: IDLE });
    const hq = html(queuedV, { quietSinceMs: NOW - 70_000, nowMs: NOW });
    expect(hq).toMatch(/data-testid="agent-holding">منذ دقيقة<\/p>/);
    expect(hq).not.toContain(HOLDING_STILL_AR);
  });
  it("COUNTER: a RUNNING card draws its own live line (the step), so its holding line is the elapsed time too (not the step twice); from a minute it adds the one sentence for active work", () => {
    const running = customerMissionView({ mission: row("executing", { plan_public: { stages: [{ key: "items", title_ar: "جمع التغريدات", expected_rows: 20, columns: [], filters: [], deliver: true }] } as any, approved_at: "2026-12-04T14:22:30.000Z" } as any), events: [ev(1, "stage", "بدأنا", { stage: 1 })], callsMade: 0, now: NOW, queue: { ahead: 0, running: 1, workerAlive: true } });
    const h = html(running, { quietSinceMs: NOW - 12_000, nowMs: NOW });
    expect(h).toMatch(/data-testid="agent-holding">منذ ١٢ ثانية<\/p>/);
    expect(count(h, "جمع التغريدات")).toBeGreaterThanOrEqual(1);
    expect(h).not.toContain("جمع التغريدات · منذ");
    expect(html(running, { quietSinceMs: NOW - 70_000, nowMs: NOW })).toContain(`data-testid="agent-holding">منذ دقيقة · ${HOLDING_STILL_AR}</p>`);
  });
});

describe("item 5: a queued card keeps its tick; the queue sentence is still shown once", () => {
  const queued = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: IDLE });
  it("MUST PASS: after 12 s on a queued card the tick «منذ ١٢ ثانية» is there AND the queue sentence appears once (in the queue box), no live line", () => {
    const h = html(queued, { quietSinceMs: NOW - 12_000, nowMs: NOW });
    expect(count(h, NOT_PICKED_UP_LINE_AR)).toBe(1);
    expect(h).toContain('data-testid="agent-queue"');
    expect(h).not.toContain('data-testid="agent-live-line"');
    expect(h).toMatch(/data-testid="agent-holding">منذ ١٢ ثانية<\/p>/);
  });
  it("COUNTER: before 10 s there is no tick; a non-live card (a plan waiting for the customer) has none at any time", () => {
    expect(html(queued, { quietSinceMs: NOW - 9_000, nowMs: NOW })).not.toContain("agent-holding");
    const plan = customerMissionView({ mission: row("plan_ready", { plan_public: { stages: [{ key: "items", title_ar: "تغريدات", expected_rows: 20, columns: [], filters: [], deliver: true }] } as any }), events: [], callsMade: 0, now: NOW });
    expect(html(plan, { quietSinceMs: NOW - 120_000, nowMs: NOW })).not.toContain("agent-holding");
  });
});

describe("PR #776 fix (Gate 2 r1): the reassurance is for active running work only; a queued/approved card still in the queue shows elapsed time alone", () => {
  const PLAN = { stages: [{ key: "items", title_ar: "جمع التغريدات", expected_rows: 20, columns: [], filters: [], deliver: true }] } as any;
  const approved = (queue: QueueInfo) => customerMissionView({ mission: row("approved", { plan_public: PLAN, approved_at: "2026-12-04T14:22:30.000Z" } as any), events: [], callsMade: 0, now: NOW, queue });
  it("MUST PASS: status approved with the queue sentence live, at 60+ s -> elapsed only, the queue box shows the sentence, no reassurance", () => {
    const v = approved({ ahead: 2, running: 1, workerAlive: true });
    expect(v.queueLineAr).toBeTruthy();
    expect(v.currentLineAr).toBe(v.queueLineAr);
    const h = html(v, { quietSinceMs: NOW - 70_000, nowMs: NOW });
    expect(h).toContain('data-testid="agent-holding">منذ دقيقة</p>');
    expect(h).not.toContain(HOLDING_STILL_AR);
    expect(h).toContain(`data-testid="agent-queue">${v.queueLineAr}</p>`);
  });
  it("MUST PASS: approved or executing with NO queue sentence at 60+ s -> the reassurance is shown", () => {
    for (const status of ["approved", "executing"]) {
      const v = customerMissionView({ mission: row(status, { plan_public: PLAN, approved_at: "2026-12-04T14:22:30.000Z" } as any), events: [ev(1, "stage", "بدأنا", { stage: 1 })], callsMade: 0, now: NOW, queue: { ahead: 0, running: 0, workerAlive: true } });
      expect(v.queueLineAr).toBeFalsy();
      expect(html(v, { quietSinceMs: NOW - 70_000, nowMs: NOW })).toContain(`data-testid="agent-holding">منذ دقيقة · ${HOLDING_STILL_AR}</p>`);
    }
  });
  it("COUNTER: a queued card is unchanged (elapsed only at 70 s)", () => {
    const q = customerMissionView({ mission: row("queued"), events: [], callsMade: 0, now: NOW, queue: IDLE });
    expect(html(q, { quietSinceMs: NOW - 70_000, nowMs: NOW })).toContain('data-testid="agent-holding">منذ دقيقة</p>');
  });
});

describe("item 7 (pin): a discovery line does not outlive planning (the view already prefers the running step; no code change)", () => {
  const plan = { stages: [{ key: "items", title_ar: "جمع التغريدات", expected_rows: 20, columns: [], filters: [], deliver: true }, { key: "more", title_ar: "جمع الردود", expected_rows: 10, columns: [], filters: [], deliver: true }] } as any;
  const events = [ev(1, "progress", "نفحص المصادر المتاحة لطلبك · الفحص ١", { sources: 1, live_line: 1 }), READ(2, 2), ev(3, "plan", "خطة")];
  it("an APPROVED mission shows the step title, never «القراءة ٢»; an EXECUTING one too, also when its own line came after the discovery lines", () => {
    for (const status of ["approved", "executing"]) {
      const v = customerMissionView({ mission: row(status, { plan_public: plan }), events, callsMade: 2, now: NOW });
      expect(v.currentLineAr, status).toBe("جمع التغريدات");
    }
  });
  it("COUNTER: while PLANNING the newest marked line IS the live line", () => {
    expect(customerMissionView({ mission: row("planning"), events: events.slice(0, 2), callsMade: 2, now: NOW }).currentLineAr).toBe("نجرّب قراءة عينة من المصدر · القراءة ٢");
  });
});

describe("C3: the «complete the rest» draft is built from the stored counts and parts, never from the customer's text; no safe draft -> no paid-sources button", () => {
  const noun = itemNounOf("تغريدات");
  it("MUST PASS: exact COPY.md shape; a date before the count and a longer number that contains the count are NOT touched (the old replace hit them); the whole draft passes the customer-text check", () => {
    const d = freeShortDraftAr({ requested: 30, delivered: 10, noun, partsAr: ["لقاح الإنفلونزا", "من ٢٠ نوفمبر إلى ٣٠ ديسمبر ٢٠٢٦"] });
    expect(d).toBe("أريد جمع ٢٠ تغريدة من المتبقي في طلبي، بمصادر مدفوعة. التفاصيل: لقاح الإنفلونزا · من ٢٠ نوفمبر إلى ٣٠ ديسمبر ٢٠٢٦.");
    const longer = freeShortDraftAr({ requested: 30, delivered: 0, noun, partsAr: ["إكس", "بعد ٣٠٠ إعجاب"] });
    expect(longer).toBe("أريد جمع ٣٠ تغريدة من المتبقي في طلبي، بمصادر مدفوعة. التفاصيل: إكس · بعد ٣٠٠ إعجاب.");
    for (const t of [d, longer]) expect(checkCustomerText(t as string, { maxChars: 600 }).issues).toEqual([]);
  });
  it("MUST PASS: NO fallback that quotes the original request (amendment 1): with no stored part there is no draft, whatever else is known; nothing left or no count -> none", () => {
    expect(freeShortDraftAr({ requested: 100, delivered: 40, noun, partsAr: [] })).toBeNull();
    expect(freeShortDraftAr({ requested: 100, delivered: 40, noun, partsAr: ["", "  "] })).toBeNull();
    expect(freeShortDraftAr({ requested: 100, delivered: 100, noun, partsAr: ["إكس"] })).toBeNull();
    expect(freeShortDraftAr({ requested: 0, delivered: 0, noun, partsAr: ["إكس"] })).toBeNull();
  });
  const planPublic = (extra: Record<string, unknown> = {}) => ({ stages: [{ key: "tweets", title_ar: "تغريدات", expected_rows: 120, columns: [], filters: [], deliver: true }], quantity: { requested: 300, target: 120, stage_key: "tweets" }, free_only: true, ...extra });
  const partialOf = (plan: Record<string, unknown>, requestText?: string) => customerMissionView({ mission: row("completed", { plan_public: plan as any, delivered_units: 60, charged_points: 330, reserved_points: 700 } as any), events: [], now: NOW, ...(requestText ? { requestText } : {}) });
  it("MUST PASS: 300 asked / 60 delivered with stored parts -> the view carries the draft with ٢٤٠; a free-only partial of an OLD plan (no parts) has no draft even when the request text is given; a non-free-only partial has no field", () => {
    const v = partialOf(planPublic({ request_parts_ar: ["إكس", "٢٠ نوفمبر"] }), "اجمع ٣٠٠ تغريدة من ٢٠ نوفمبر");
    expect(v.freeOnlyShort).toBe(true);
    expect(v.freeShortDraftAr).toBe("أريد جمع ٢٤٠ تغريدة من المتبقي في طلبي، بمصادر مدفوعة. التفاصيل: إكس · ٢٠ نوفمبر.");
    const old = partialOf(planPublic(), "اجمع ٣٠٠ تغريدة من ٢٠ نوفمبر");
    expect(old.freeOnlyShort).toBe(true);
    expect(old.freeShortDraftAr).toBeUndefined();
    expect(partialOf(planPublic({ free_only: undefined, request_parts_ar: ["إكس"] })).freeShortDraftAr).toBeUndefined();
  });
  it("MUST PASS: the card shows the paid-sources BUTTON only with a draft (onFreeShortRetry); an old plan keeps the line and the generic «عدّل الطلب» link but has no paid-sources button, even with onRetry given", () => {
    const v = partialOf(planPublic({ request_parts_ar: ["إكس"] }));
    const withDraft = html(v, { onRetry: () => undefined, onFreeShortRetry: () => undefined });
    expect(withDraft).toContain('data-testid="agent-free-short-retry"');
    const old = partialOf(planPublic());
    const without = html(old, { onRetry: () => undefined });
    expect(without).toContain('data-testid="agent-free-short"');
    expect(without).not.toContain('data-testid="agent-free-short-retry"');
    expect(without).toContain('data-testid="agent-retry-partial"');
  });
});
