import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { affordableVersionOf, publicPlanOf } from "../src/lib/agentMission/overLimit";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { ZERO_MATCH_REPLAN_AR } from "../src/lib/agentMission/zeroMatch";
import { USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

const bushehr = (): PricedPlan =>
  JSON.parse(readFileSync(new URL("./fixtures/bushehr-zero-match-card.json", import.meta.url), "utf8")) as PricedPlan;

const withMatch = (): PricedPlan => {
  const p = bushehr();
  p.stages[0].sample_matching = 1;
  return p;
};

function world(plan: PricedPlan, balance = 10_000) {
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{
    id: "msn_bsh_pr3",
    user_id: USER_ID,
    status: "plan_ready",
    request_text: "طلب تجريبي",
    plan,
    plan_public: publicPlanOf(plan),
    unit_price_points: plan.price.unitPricePoints,
    reserved_points: plan.price.reservePoints,
    updated_at: "2026-12-12T10:00:00.000Z",
    created_at: "2026-12-12T09:00:00.000Z",
  }]);
  const read: string[] = [];
  const client: any = {
    from: (t: string) => {
      read.push(t);
      if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID })));
      return db.from(t);
    },
    rpc: atomic.rpc,
  };
  return { money, client, read };
}

const renderCard = (view: any) =>
  renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, authoritative: true }));

const F5_COPY_AR = "رصيدك الحالي لا يكفي لحجز حتى أصغر نسخة من هذه الخطة؛ اشحن رصيدك لتنفيذها أو عدّل الطلب.";

beforeEach(() => { vi.stubEnv("JOB_MAX_POINTS_CAP", ""); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("DT-20261212 Bushehr PR-3: zero-match card + F5 top_up", () => {
  it("P3-1: Bushehr zero-match fixture (wallet 328 & 10,000) sets zeroMatch:true, 0 credit_ledger reads, 0 money calls", async () => {
    for (const balance of [328, 10_000]) {
      const w = world(bushehr(), balance);
      const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
      expect(r.ok).toBe(true);
      expect(r.view.affordability).toMatchObject({
        mode: "edit",
        reservePoints: null,
        limitedBy: null,
        zeroMatch: true,
      });
      expect(w.read).not.toContain("credit_ledger");
      expect(w.money.calls).toEqual([]);
    }
  });

  it("P3-2: render of P3-1 view shows ZERO_MATCH_REPLAN_AR + replan/cancel and hides price, hold, approve, and generic edit line", async () => {
    const w = world(bushehr(), 328);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    const html = renderCard(r.view);
    expect(html).toContain(ZERO_MATCH_REPLAN_AR);
    expect(html).toContain('data-testid="agent-zero-match"');
    expect(html).toContain('data-testid="agent-replan"');
    expect(html).toContain('data-testid="agent-cancel"');
    for (const forbidden of ["٨٬١١٦", "٩٬٣٣٣", "تُحجز", "أقصى سعر", "لا توجد نسخة محسوبة", 'data-testid="agent-approve"']) {
      expect(html).not.toContain(forbidden);
    }
  });

  it("P3-3 control: with sample_matching=1 and wallet 10,000, zeroMatch is absent and price + approve render", async () => {
    const w = world(withMatch(), 10_000);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    expect(r.view.affordability.zeroMatch).toBeUndefined();
    const html = renderCard(r.view);
    expect(html).toContain('data-testid="agent-facts"');
    expect(html).toContain('data-testid="agent-approve"');
    expect(html).not.toContain('data-testid="agent-zero-match"');
  });

  it("P3-4 F5: wallet-limited with no smaller candidate returns mode:top_up, limitedBy:wallet and renders F5 copy + topup/edit/cancel", async () => {
    const plan = withMatch();
    const wallet = 10;
    expect(affordableVersionOf(plan, wallet)).toBeNull();
    const w = world(plan, wallet);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    expect(r.view.affordability).toMatchObject({ mode: "top_up", limitedBy: "wallet" });
    const html = renderCard(r.view);
    expect(html).toContain(F5_COPY_AR);
    expect(html).toContain('data-testid="agent-topup"');
    expect(html).toContain('href="/dashboard/topup"');
    expect(html).toContain('data-testid="agent-edit"');
    expect(html).toContain('data-testid="agent-cancel"');
    expect(html).not.toContain("لا توجد نسخة محسوبة");
  });

  it("P3-5 F5 control: cap-limited with no smaller candidate keeps mode:edit and the old line", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "10");
    const plan = withMatch();
    expect(affordableVersionOf(plan, 10)).toBeNull();
    const w = world(plan, 10_000);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    expect(r.view.affordability).toMatchObject({ mode: "edit", limitedBy: "cap" });
    const html = renderCard(r.view);
    expect(html).toContain("لا توجد نسخة محسوبة تناسب الحد المتاح لهذه الخطة");
  });

  it("P3-6: wallet 0 (below minimum) returns mode:top_up and renders F5 copy + all three actions", async () => {
    const w = world(withMatch(), 0);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    expect(r.view.affordability).toMatchObject({ mode: "top_up", limitedBy: "wallet" });
    const html = renderCard(r.view);
    expect(html).toContain(F5_COPY_AR);
    expect(html).toContain('data-testid="agent-topup"');
    expect(html).toContain('data-testid="agent-edit"');
    expect(html).toContain('data-testid="agent-cancel"');
  });

  it("HoCR-828-G2 P1: cap 11 + wallet 10 (no version fits cap) returns mode:edit, limitedBy:cap, no topup link, zero money calls", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "11");
    const plan = withMatch();
    expect(affordableVersionOf(plan, 11)).toBeNull();
    const w = world(plan, 10);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    expect(r.view.affordability).toMatchObject({ mode: "edit", limitedBy: "cap" });
    expect(w.money.calls).toEqual([]);
    const html = renderCard(r.view);
    expect(html).not.toContain('href="/dashboard/topup"');
    expect(html).not.toContain("اشحن رصيدك");
  });

  it("HoCR-828-G2 P1 control: cap 11 + wallet 10,000 returns mode:edit, limitedBy:cap", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "11");
    const plan = withMatch();
    expect(affordableVersionOf(plan, 11)).toBeNull();
    const w = world(plan, 10_000);
    const r: any = await loadCustomerMission(w.client, { id: "msn_bsh_pr3", userId: USER_ID });
    expect(r.view.affordability).toMatchObject({ mode: "edit", limitedBy: "cap" });
    expect(w.money.calls).toEqual([]);
  });
});
