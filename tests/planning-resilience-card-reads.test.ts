import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { AUTH_STEP_LIMIT_MS, READ_SILENCE_AR, READ_SILENCE_MS, boundedAuthHeaders, createReadWatch } from "../src/lib/missionPoller";
import { READ_UNAVAILABLE_AR, loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { AGENT_HEARTBEAT_TABLE } from "../src/lib/agentMission/constants";
import { createMemoryDb } from "./helpers/memoryDb";

/**
 * DT-20261205-planning-resilience D. A live mission ended «unserved» at 7.9 s and the customer saw it ~150 s later while the card showed step 1. The card asks every 2.5 s and the server answers from a plain read, so for
 * 150 s the reads were not applied: the cause is NOT proven offline (STUDY-stream-stuck-v1 §3: H1 token step hung, H2 reads refused). What is fixed: a hung token step no longer eats the read's limit, a failed database read is a 503 (never a
 * «not found»), a window that comes back or a network that returns reads at once, and a live card with no good read for 15 s SAYS so instead of showing step 1 for ever.
 */
const CARD = readFileSync("src/components/mission/AgentMissionCard.tsx", "utf8");
const row = (status: string): MissionRowForCustomer => ({ id: "msn_d1", status, question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-05T09:00:00.000Z", error: null } as any);
const planning = () => customerMissionView({ mission: row("planning"), events: [], callsMade: 0, now: Date.parse("2026-12-05T09:00:20.000Z") });
const unserved = () => customerMissionView({ mission: { ...row("unserved"), summary_ar: "لم نتمكن من تجهيز طلبك، ولم يُخصم منك شيء." }, events: [], callsMade: 0, now: Date.parse("2026-12-05T09:00:20.000Z") });
const html = (view: ReturnType<typeof planning>, connectionLostAr: string | null) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, connectionLostAr }));

describe("D1 — the token step of a read has its own short limit", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("must-pass: a token step that NEVER answers gives no header after the limit (the read goes on); it used to hold the whole read", async () => {
    let result: Record<string, string> | null = null;
    void boundedAuthHeaders(() => new Promise(() => undefined)).then((h) => { result = h; });
    await vi.advanceTimersByTimeAsync(AUTH_STEP_LIMIT_MS - 10);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(20);
    expect(result).toEqual({});
    expect(AUTH_STEP_LIMIT_MS).toBeLessThanOrEqual(5_000);
  });

  it("counter: a token step that answers in time gives its header; one that throws gives none; no timer is left behind", async () => {
    expect(await boundedAuthHeaders(async () => ({ Authorization: "Bearer t" }))).toEqual({ Authorization: "Bearer t" });
    expect(await boundedAuthHeaders(async () => { throw new Error("no session"); })).toEqual({});
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the card uses it, and starts the read's own 20 s limit only AFTER it", () => {
    const body = CARD.slice(CARD.indexOf("const read = useCallback"), CARD.indexOf("const currentVersion"));
    expect(body).toContain("await boundedAuthHeaders(authHeaders)");
    expect(body.indexOf("await boundedAuthHeaders(authHeaders)")).toBeLessThan(body.indexOf("setTimeout(() => cut.abort(), MISSION_READ_LIMIT_MS)"));
    expect(body).not.toContain("headers: await authHeaders()");
  });
});

describe("D2 — a live card with no good read says so; the first good read clears it", () => {
  it("must-pass: silent after 15 s without a good read, not before; a failed read does not reset it; a good read does", () => {
    let t = 1_000_000;
    const watch = createReadWatch(() => undefined, () => t);
    expect(READ_SILENCE_MS).toBe(15_000); // the order says 15 s: pin the number itself
    t += 14_999;
    expect(watch.silent()).toBe(false);
    watch.failed("http_503"); watch.failed("aborted");
    t += 2;
    expect(watch.silent()).toBe(true);
    watch.ok();
    expect(watch.silent()).toBe(false);
    expect(watch.silentMs()).toBe(0);
    t += READ_SILENCE_MS;
    expect(watch.silent()).toBe(true);
  });

  it("must-pass: touch() (the tab came back, the network came back) counts the silence from there, so the line never flashes for time the customer could not see", () => {
    let t = 0;
    const watch = createReadWatch(() => undefined, () => t);
    t = 10 * 60_000;
    expect(watch.silent()).toBe(true);
    watch.touch();
    expect(watch.silent()).toBe(false);
    t += READ_SILENCE_MS;
    expect(watch.silent()).toBe(true);
  });

  it("counter: the streak and its log lines are unchanged (1st, 3rd, then every 10th)", () => {
    const lines: string[] = [];
    const watch = createReadWatch((l) => lines.push(l), () => 0);
    for (let i = 0; i < 12; i += 1) watch.failed("http_500");
    expect(lines).toHaveLength(3);
    expect(watch.streak).toBe(12);
  });

  it("must-pass: the card draws the line once while the mission is live (the step track stays), and draws nothing when none is passed", () => {
    const out = html(planning(), READ_SILENCE_AR);
    expect(out.split(READ_SILENCE_AR).length - 1).toBe(1);
    expect(out).toContain('data-testid="agent-connection"');
    expect(html(planning(), null)).not.toContain("agent-connection");
  });

  it("counter: an ended mission (unserved) never draws it, even if one is passed", () => {
    expect(unserved().live).toBe(false);
    expect(html(unserved(), READ_SILENCE_AR)).not.toContain("agent-connection");
  });

  it("the sentence passes the customer-text check, says no cause and no money claim, and the card shows it only for a live, not ended card", () => {
    expect(READ_SILENCE_AR).toBe("تعذّر تحديث الحالة من الخادم الآن. طلبك لا يتوقف بسبب ذلك."); // the Designer's exact sentence (COPY.md)
    expect(checkCustomerText(READ_SILENCE_AR).issues).toEqual([]);
    expect(READ_SILENCE_AR).not.toMatch(/[0-9٠-٩]/);
    expect(CARD).toContain("live && !ended && nowMs > 0 && readWatch.current.silent(nowMs) ? READ_SILENCE_AR : null");
  });
});

describe("D3 — a window that comes back, or a network that returns, reads at once", () => {
  it("the card listens to online and focus next to visibilitychange, touches the watch, and removes them on stop", () => {
    expect(CARD).toContain('window.addEventListener("online", onBack)');
    expect(CARD).toContain('window.addEventListener("focus", onBack)');
    expect(CARD).toContain('window.removeEventListener("online", onBack)');
    expect(CARD).toContain('window.removeEventListener("focus", onBack)');
    expect(CARD).toContain("const onBack = () => { if (hidden()) return; readWatch.current.touch(); if (!loopRef.current?.wake()) void read(); };");
    expect(CARD).toContain('document.visibilityState === "visible") { readWatch.current.touch(); if (!loopRef.current?.wake()) void read(); }');
  });
});

describe("D4 — a database read that FAILED is a 503, never «not found»", () => {
  const NOW = Date.parse("2026-12-05T09:00:20.000Z");
  const seeded = () => {
    const db = createMemoryDb();
    db.seed("missions", [{ id: "msn_d1", user_id: "u-1", status: "unserved", question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: "x", files: null, created_at: "2026-12-05T09:00:00Z", request_text: "x" }]);
    db.seed(AGENT_HEARTBEAT_TABLE, [{ beat_at: new Date(NOW - 5_000).toISOString() }]);
    return db;
  };
  const failingChain = (result: unknown) => { const chain: any = { eq: () => chain, order: () => chain, limit: () => Promise.resolve(result), maybeSingle: () => Promise.resolve(result) }; return chain; };
  const clientOf = (fail: "none" | "mission" | "events" | "missing") => {
    const db = seeded();
    return { from: (t: string) => {
      const b = db.from(t);
      const s = b.select;
      b.select = (cols?: string, o?: unknown) => {
        if (fail === "mission" && t === "missions" && String(cols).includes("quote_id")) return failingChain({ data: null, error: { message: "connection reset" } });
        if (fail === "events" && t === "mission_events") return failingChain({ data: null, error: { message: "timeout" } });
        return s(cols, o);
      };
      return b;
    }, auth: { admin: { getUserById: async () => ({ data: { user: { email: "a@example.test" } } }) } } };
  };

  it("must-pass: the mission read fails → 503 with the retry sentence (the card counts http_503), not 404", async () => {
    const r = await loadCustomerMission(clientOf("mission"), { id: "msn_d1", userId: "u-1", now: NOW });
    expect(r).toMatchObject({ ok: false, status: 503, error: READ_UNAVAILABLE_AR });
  });

  it("must-pass: the events read fails → 503 (no view is drawn from half of a mission)", async () => {
    const r = await loadCustomerMission(clientOf("events"), { id: "msn_d1", userId: "u-1", now: NOW });
    expect(r).toMatchObject({ ok: false, status: 503, error: READ_UNAVAILABLE_AR });
  });

  it("counter: a healthy read still answers the view; a mission that is not there (or another customer's) is still 404", async () => {
    const ok = await loadCustomerMission(clientOf("none"), { id: "msn_d1", userId: "u-1", now: NOW });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.view.phase).toBe("unserved");
    expect(await loadCustomerMission(clientOf("none"), { id: "msn_zz", userId: "u-1", now: NOW })).toMatchObject({ ok: false, status: 404 });
    expect(await loadCustomerMission(clientOf("none"), { id: "msn_d1", userId: "u-2", now: NOW })).toMatchObject({ ok: false, status: 404 });
  });

  it("the retry sentence passes the customer-text check", () => { expect(checkCustomerText(READ_UNAVAILABLE_AR).issues).toEqual([]); });
});
