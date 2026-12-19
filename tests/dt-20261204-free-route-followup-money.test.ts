import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { pendingPaidStages, planEditorView, type PricedPlan } from "../src/lib/agentMission/plan";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261204-free-route-followup, Part A (Tier A; Megz D-0458, 2026-12-04): a PAID-ONLY stage (no proven free side) runs today's recipe at today's price and approves WITHOUT the paid-sources tap; consent stays
 * only for a SPLIT stage. Three SYNTHETIC paid-only plans carrying the same price inputs as the three plans seen on 0723a59f (tools, alternatives, counts, measured costs; no rows, queries, names or ids from
 * any real request) approve as stored, with no edit, at the price they show, and that price is the one the code re-computes. Fakes only (`fetch` throws).
 */
const fetchSpy = vi.fn(() => { throw new Error("a real call was attempted"); });
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockClear(); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const PLANS = JSON.parse(readFileSync(new URL("./fixtures/free-route-followup/paid-only-plans.json", import.meta.url), "utf8")) as Array<{ id: string; plan: PricedPlan }>;
const WHO = "00000000-0000-0000-0000-0000000000ff";

describe("D-0458: three paid-only plans (the price inputs seen on 0723a59f) approve with no tap at the price they show", () => {
  it.each([
    // DT-20261219-treg-undercharge-sweep: the two news plans run tinyfish's web news search, priced at revision 10 (TREG bills it, D-0651); a card priced before that is re-quoted (plan_changed, nothing held), never approved at the old price
    ["msn_test_news_13", "13 news, 8 alternatives, consent stored given", 81, 93, false],
    ["msn_test_news_14", "14 news, 8 alternatives, consent stored pending", 82, 94, false],
    ["msn_test_companies_25", "25 companies", 220, 253, true],
  ] as const)("%s (%s): %i max / %i held, approved as stored unless its prices changed since", async (id, _what, max, hold, approves) => {
    const stored = PLANS.find((m) => m.id === id)!.plan;
    expect(stored.stages.every((s) => s.paid_sources?.paid_only === true)).toBe(true);
    expect([stored.price.maxChargePoints, stored.price.reservePoints]).toEqual([max, hold]);
    expect(repriceStoredPlan(stored)).toMatchObject({ maxChargePoints: max, reservePoints: hold, unitPricePoints: stored.price.unitPricePoints });
    expect(pendingPaidStages(stored)).toEqual([]);
    // the card has no paid-sources switch for a paid-only stage, so it has nothing to keep the approve button off
    expect(planEditorView(stored).stages.some((s) => s.paid_sources !== undefined)).toBe(false);
    const money = fakeMoneyClient();
    const r = await approveMission(money.client, { id, user_id: WHO, plan: JSON.parse(JSON.stringify(stored)) });
    if (!approves) {
      expect(r).toMatchObject({ ok: false, code: "plan_changed" });
      expect(money.rpcCalls).toEqual([]);
      return;
    }
    expect(r).toMatchObject({ ok: true, reservePoints: hold });
    expect(money.rpcCalls.length).toBeGreaterThan(0);
  });
});
