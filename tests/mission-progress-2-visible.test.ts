import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { LIVE_LINE_COUNT_KEY, customerMissionView, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { LIVE_LINE_KEY, readLineAr, searchLineAr } from "../agent/src/discoveryProgress";

/**
 * DT-20261204-mission-progress-2, Designer risk 1: the discovery lines must be SEEN. While a planning step was running its title won over the event text (customerView.ts `currentLineAr`), so the
 * customer would have kept reading «بنجرب عينة صغيرة للتأكد من الجودة» while the lines were written. Needs both patches (the SD key and the SE view).
 */
// DT-20261205-sample-silence: 10 s after the events (the sample step says a new sentence after 15 s of quiet, sampleWait.ts); it was 20 s
const NOW = Date.parse("2026-12-04T14:20:20.000Z");
const row = (status: string, plan_public: any = null): MissionRowForCustomer => ({ id: "msn_v", status, question_ar: null, plan_public, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-04T14:19:00.000Z" }) as MissionRowForCustomer;
const ev = (id: number, kind: string, message_ar: string, counts: Record<string, number> | null): EventForCustomer => ({ id, kind, message_ar, counts, created_at: "2026-12-04T14:20:10.000Z" });
const live = (events: EventForCustomer[], status = "planning", calls = 1) => customerMissionView({ mission: row(status), events, callsMade: calls, now: NOW });
const SEARCH = (n: number) => ev(n, "progress", searchLineAr(n), { sources: n, [LIVE_LINE_KEY]: 1 });
const READ = (id: number, n: number) => ev(id, "progress", readLineAr(n), { samples: n, stages: 2, [LIVE_LINE_KEY]: 1 });

describe("the newest discovery line is the live line the customer reads", () => {
  it("the mark is the same word on both sides", () => { expect(LIVE_LINE_KEY).toBe(LIVE_LINE_COUNT_KEY); });
  it("MUST PASS: one search line, then one read line -> the card's visible text shows each as the newest (a step is running in both)", () => {
    const afterSearch = live([SEARCH(1)]);
    expect(afterSearch.steps.some((s) => s.state === "running")).toBe(true);
    expect(afterSearch.currentLineAr).toBe("نفحص المصادر المتاحة لطلبك · الفحص ١");
    const afterRead = live([SEARCH(1), READ(2, 1)]);
    expect(afterRead.steps.some((s) => s.state === "running")).toBe(true);
    expect(afterRead.currentLineAr).toBe("نجرّب قراءة عينة من المصدر · القراءة ١");
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: afterRead, isGuest: false }));
    expect(html).toContain("نجرّب قراءة عينة من المصدر · القراءة ١");
    expect(html).toContain("عينة ١ من ٢");
  });
  it("the discovery line is the live line, and the holding line under it says only the elapsed time (mission-progress-3 item 4: the sentence is not said twice)", () => {
    const v = live([SEARCH(1)]);
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false, quietSinceMs: NOW - 10_000, nowMs: NOW }));
    expect(html.split("نفحص المصادر المتاحة لطلبك · الفحص ١").length - 1).toBe(1);
    expect(html).toMatch(/data-testid="agent-holding">منذ ١٠ ثوانٍ<\/p>/);
  });
  it("COUNTER: the line that starts the price step ({planning_price: 1}) replaces it, as before (DT-20261205-launch-polish item 4: a model's own unmarked note no longer does; tests/launch-polish-view.test.ts)", () => {
    const v = live([SEARCH(1), ev(2, "progress", "بنجهز السعر", { planning_price: 1 })]);
    expect(v.currentLineAr).not.toBe("نفحص المصادر المتاحة لطلبك · الفحص ١");
  });
  it("COUNTER: the same words WITHOUT the mark are not promoted (no text matching): the step title stays", () => {
    const v = live([ev(1, "progress", searchLineAr(1), { sources: 1 })]);
    expect(v.currentLineAr).toBe(v.steps.find((s) => s.state === "running")!.titleAr);
  });
  it("COUNTER: once the plan exists, after a customer answer, or when the mission is not planning, the mark changes nothing (same view as with the same event unmarked)", () => {
    const plan = { summary_ar: "خطة", stages: [{ key: "s1", title_ar: "التغريدات", expected_rows: 10, deliver: true, columns: [], sample_rows: [] }], price: { max_charge_points: 10, reserve_points: 10 } };
    const unmarked = ev(1, "progress", searchLineAr(1), { sources: 1 });
    const viewOf = (events: EventForCustomer[], status: string, p: any = null) => customerMissionView({ mission: row(status, p), events, callsMade: 1, now: NOW }).currentLineAr;
    expect(viewOf([SEARCH(1)], "plan_ready", plan)).toBe(viewOf([unmarked], "plan_ready", plan));
    expect(viewOf([SEARCH(1)], "executing")).toBe(viewOf([unmarked], "executing"));
    expect(viewOf([SEARCH(1), ev(2, "answer", "نعم", null)], "planning")).toBe(viewOf([unmarked, ev(2, "answer", "نعم", null)], "planning"));
    // and while planning WITH the answer after it, the title (not the stale line) is shown
    expect(viewOf([SEARCH(1), ev(2, "answer", "نعم", null)], "planning")).not.toBe(searchLineAr(1));
  });
  it("COUNTER: an old mission (no marked events) has exactly the view it had", () => {
    const events = [ev(1, "system", "بدأ الوكيل دراسة طلبك.", null), ev(2, "progress", "يجمع الوكيل الصفحات", { pages: 2 })];
    const v = live(events);
    expect(v.currentLineAr).toBe(v.steps.find((s) => s.state === "running")?.titleAr ?? "بدأ الوكيل دراسة طلبك.");
  });
  it("the mark has no customer wording: it is not printed in the view data", () => {
    expect(JSON.stringify(live([SEARCH(1)]))).not.toContain(LIVE_LINE_KEY);
  });
});
