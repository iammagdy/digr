import { effectiveJobPointsCap } from "../src/lib/jobPointsCap";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { affordableVersionOf } from "../src/lib/agentMission/overLimit";
import { planCompaniesByCodeIfOn } from "../src/lib/agentMission/stage3/b2bPlanning";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN } from "./helpers/agentHarness";
import { LIVE_7539 } from "./helpers/stage3World";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approveForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { customerPlanView, stagePriceInputs, validateAndPricePlan, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

const owner = "overcap-owner";
const id = "msn_overcapfixture";
const timestamp = "2026-11-21T06:00:00.000Z";

function companyPlan() {
  const endpointId = "treg.aiark.company.search";
  const checked = validateAndPricePlan({
    summary_ar: "ستحصل على شركات المقاولات.",
    stages: [{
      key: "companies", title_ar: "الشركات", endpoint_id: endpointId, expected_rows: 20,
      parent_key: null, deliver: true,
      columns: [{ key: "name", title_ar: "الاسم" }, { key: "created_at", title_ar: "التاريخ" }],
      sample_rows: [{ name: "شركة مثال", created_at: timestamp }], measured_by: ["call_0001"],
      filters: [{ kind: "period", days: 30 }],
    }],
  }, {
    call: () => ({ id: "call_0001", endpointId, ok: true, costUsd: 0.05, rows: 10 }),
    evidenceText: () => `شركة مثال ${timestamp}`,
    endpointAllowed: () => true,
    holdCapPoints: effectiveJobPointsCap(),
  });
  return checked;
}

function world(balance: number, brokenWallet = false, seedPlan?: PricedPlan) {
  const checked = companyPlan();
  if (!checked.ok && !seedPlan) throw new Error(checked.issues.join("; "));
  const plan = seedPlan ?? (checked.ok ? checked.plan : checked.overCapPlan!);
  const db = createMemoryDb({ missing: brokenWallet ? ["credit_ledger"] : [] });
  db.seed("missions", [{
    id, user_id: owner, status: "plan_ready", request_text: "هات ٢٠ شركة مقاولات",
    plan, plan_public: customerPlanView(plan), created_at: timestamp, updated_at: timestamp,
    reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints,
  }]);
  db.seed("credit_ledger", [{ id: "topup_fixture", user_id: owner, delta: balance }]);
  const money = fakeMoneyClient({ balance });
  const client = { ...db, rpc: withAtomicMissionApproval(db, money).rpc };
  const read = async () => {
    const result = await loadCustomerMission(client, { id, userId: owner });
    if (!result.ok) throw new Error(result.error);
    return result.view;
  };
  const approve = (approvalVersion: unknown) => approveForCustomer(client, {
    id, userId: owner, isGuest: false, emailVerified: true, approvalVersion,
  });
  const holds = () => money.ledger.filter((entry) => entry.type === "reserve").map((entry) => -entry.delta);
  return { read, approve, holds, money, db, client };
}

describe("the owned plan's affordability and approval", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());

  it.each([715, 3000])("shows the original 715-point plan with a %i-point wallet", async (balance) => {
    const fixture = world(balance);
    expect(await fixture.read()).toMatchObject({
      affordability: { mode: "ready", availablePoints: balance, reservePoints: 715 },
    });
  });

  it.each([
    // D-0404: no minimum, so only an empty wallet is sent to top up (a wallet of 199 is offered a smaller count, below)
    { balance: 0, brokenWallet: false, mode: "top_up", availablePoints: 0 },
    { balance: 3000, brokenWallet: true, mode: "unavailable", availablePoints: null },
  ])("shows $mode without offering another count", async ({ balance, brokenWallet, mode, availablePoints }) => {
    const card = await world(balance, brokenWallet).read();
    expect(card).toHaveProperty("affordability", expect.objectContaining({ mode, availablePoints }));
    expect(card).not.toHaveProperty("affordability.offer");
  });

  it("D-0404: a wallet of 199 (below the old 200 minimum) is offered a smaller count that fits it, never more than it holds", async () => {
    const card = await world(199).read() as any;
    expect(card.affordability).toMatchObject({ mode: "offer", availablePoints: 199, limitedBy: "wallet" });
    expect(card.affordability.offer.reservePoints).toBeGreaterThan(0);
    expect(card.affordability.offer.reservePoints).toBeLessThanOrEqual(199);
  });

  it.each([715, 714])("applies the same wallet boundary with %i points after an active hold", async (remaining) => {
    const fixture = world(remaining + 715);
    const prior = "msn_earlieractive";
    fixture.db.seed("missions", [{ ...fixture.db.rows("missions")[0], id: prior }]);
    const priorCard = await loadCustomerMission(fixture.client, { id: prior, userId: owner });
    if (!priorCard.ok) throw new Error(priorCard.error);
    expect(await approveForCustomer(fixture.client, {
      id: prior, userId: owner, isGuest: false, emailVerified: true, approvalVersion: priorCard.view.approvalVersion,
    })).toMatchObject({ ok: true, reservePoints: 715 });

    fixture.db.tables.set("credit_ledger", [
      ...fixture.money.ledger.map((row) => ({ ...row, user_id: owner })),
      { id: "other_wallet", user_id: "other-owner", delta: 100_000 },
    ]);
    const card = await fixture.read();
    expect(card.affordability?.availablePoints).toBe(remaining);
    expect(fixture.money.balance()).toBe(remaining);
    const result = await fixture.approve(card.approvalVersion);

    if (remaining === 715) {
      expect(result).toMatchObject({ ok: true, reservePoints: 715 });
      expect(await fixture.approve(card.approvalVersion)).toMatchObject({ ok: false, status: 409 });
      expect(fixture.money.quotes.size).toBe(2);
      expect(fixture.money.jobs.size).toBe(2);
      expect(fixture.holds()).toEqual([715, 715]);
    } else {
      expect(result).toMatchObject({ ok: false, status: 402, code: "affordability_changed" });
      expect(fixture.money.quotes.size).toBe(1);
      expect(fixture.money.jobs.size).toBe(1);
      expect(fixture.holds()).toEqual([715]);
    }
  });

  it("one approval of an unchanged plan holds 715 once", async () => {
    const fixture = world(3000);
    const card = await fixture.read();
    expect(await fixture.approve(card.approvalVersion)).toMatchObject({ ok: true, reservePoints: 715 });
    expect(fixture.holds()).toEqual([715]);
  });

  it.each([
    { remaining: 715.5, earlierHold: 214.5, topup: 930, expectApprove: true, label: "D-0175 (a) 715.5 approve" },
    { remaining: 714.5, earlierHold: 214.5, topup: 929, expectApprove: false, label: "D-0175 (b) 714.5 402" },
  ])("handles fractional ledger balances per D-0175 with $remaining points ($label)", async ({ remaining, earlierHold, topup, expectApprove }) => {
    const fixture = world(topup);
    fixture.money.ledger.push({ id: "res_prior_frac", delta: -earlierHold, type: "reserve" });
    fixture.money.quotes.set("quote_prior", { id: "quote_prior", user_id: owner, hash: "h", items: [], total: earlierHold, status: "accepted", expires: Date.now() + 3600_000, formats: ["xlsx"] });
    fixture.money.jobs.set("job_prior", { id: "job_prior", user_id: owner, status: "running", reserved_credits: earlierHold, unit_price: 1, delivered_units: 0, target_volume_max: 10, step: 0, lease_until: null, charged_credits: null, result_file_id: null, accumulated_cost_usd: 0, current_cursor: null, endpoint_id: "test", target_volume_min: 1, error_message: null });
    fixture.db.tables.set("credit_ledger", [
      { id: "topup_1", user_id: owner, delta: topup },
      { id: "res_prior_frac", user_id: owner, delta: -earlierHold },
      { id: "other_wallet", user_id: "other-owner", delta: 100_000 },
    ]);
    const card = await fixture.read();
    expect(card.affordability?.availablePoints).toBe(remaining);
    if (expectApprove) {
      expect(card.affordability?.mode).toBe("ready");
      const app = await fixture.approve(card.approvalVersion);
      expect(app).toMatchObject({ ok: true, reservePoints: 715 });
      expect(await fixture.approve(card.approvalVersion)).toMatchObject({ ok: false, status: 409 });
      expect(fixture.holds()).toEqual([earlierHold, 715]);
    } else {
      expect(card.affordability?.mode).toBe("offer");
      expect(card.affordability?.limitedBy).toBe("wallet");
      const app = await fixture.approve(card.approvalVersion);
      expect(app).toMatchObject({ ok: false, status: 402, code: "affordability_changed" });
      expect(fixture.holds()).toEqual([earlierHold]);
    }
  });

  it("prevents float drift from rejecting an exact boundary balance (D-0175 case d)", async () => {
    // In IEEE 754: 715.3 - 0.1 - 0.2 = 714.9999999999999.
    // If readVerifiedWallet used binary float summation, available points would be < 715,
    // causing mode to become "offer" and approve to be rejected with 402.
    // With exact decimal arithmetic, the sum is exactly 715.000, mode is "ready", and approve succeeds.
    const fixture = world(715);
    fixture.db.tables.set("credit_ledger", [
      { id: "topup_float", user_id: owner, delta: 715.3 },
      { id: "debit_1", user_id: owner, delta: -0.1 },
      { id: "debit_2", user_id: owner, delta: -0.2 },
    ]);
    const card = await fixture.read();
    expect(card.affordability?.availablePoints).toBe(715);
    expect(card.affordability?.mode).toBe("ready");
    const app = await fixture.approve(card.approvalVersion);
    expect(app).toMatchObject({ ok: true, reservePoints: 715 });
    expect(fixture.holds()).toEqual([715]);
  });

  it("refuses malformed row deltas with 409 and zero writes (D-0175 case e)", async () => {
    const fixture = world(1000);
    fixture.db.tables.set("credit_ledger", [
      { id: "topup_1", user_id: owner, delta: 1000 },
      { id: "corrupt_row", user_id: owner, delta: "invalid_numeric_delta" },
    ]);
    const card = await fixture.read();
    expect(card.affordability).toMatchObject({ mode: "unavailable", availablePoints: null });
    const app = await fixture.approve(card.approvalVersion);
    expect(app).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(fixture.holds()).toEqual([]);
    expect(fixture.money.quotes.size).toBe(0);
    expect(fixture.money.jobs.size).toBe(0);
  });

  it("SDK transport: credit 716 and fractional holds summing to exact 715 approve once (D-0176 case a)", async () => {
    const fixture = world(715);
    fixture.db.tables.set("credit_ledger", [
      { id: "top_716", user_id: owner, delta: "716" },
      { id: "hold_1", user_id: owner, delta: "-0.12345678901234572" },
      { id: "hold_2", user_id: owner, delta: "-0.87654321098765428" },
    ]);
    const card = await fixture.read();
    expect(card.affordability?.availablePoints).toBe(715);
    expect(card.affordability?.mode).toBe("ready");
    const app = await fixture.approve(card.approvalVersion);
    expect(app).toMatchObject({ ok: true, reservePoints: 715 });
    expect(await fixture.approve(card.approvalVersion)).toMatchObject({ ok: false, status: 409 });
    expect(fixture.holds()).toEqual([715]);
  });

  it("wallet 683.99999999999999 offers 652 and approves, 684 never offered (D-0176 case b)", async () => {
    const fixture = world(0);
    fixture.db.tables.set("credit_ledger", [
      { id: "top_sub684", user_id: owner, delta: "683.99999999999999" },
    ]);
    const card = await fixture.read();
    expect(card.affordability?.mode).toBe("offer");
    expect(card.affordability?.limitedBy).toBe("wallet");
    expect(card.affordability?.offer).toMatchObject({ kind: "count", count: 18, reservePoints: 652 });
    expect(card.affordability?.offer?.reservePoints).not.toBe(684);

    const selected = await smallerVersionForCustomer(fixture.client, {
      id, userId: owner, approvalVersion: card.approvalVersion, offer: card.affordability?.offer,
    });
    expect(selected).toMatchObject({ ok: true, status: "plan_ready" });

    const ready = await fixture.read();
    expect(ready.affordability).toMatchObject({ mode: "ready", reservePoints: 652 });
    fixture.money.ledger.push({ id: "top_money", delta: 683, type: "topup" });
    const app = await fixture.approve(ready.approvalVersion);
    expect(app).toMatchObject({ ok: true, reservePoints: 652 });
    expect(fixture.holds()).toEqual([652]);
  });

  it("wallet 684.000000000000000000000 offers 684 and approves (D-0176 case c)", async () => {
    const fixture = world(0);
    fixture.db.tables.set("credit_ledger", [
      { id: "top_exact684", user_id: owner, delta: "684.000000000000000000000" },
    ]);
    const card = await fixture.read();
    expect(card.affordability?.mode).toBe("offer");
    expect(card.affordability?.limitedBy).toBe("wallet");
    expect(card.affordability?.offer).toMatchObject({ kind: "count", count: 19, reservePoints: 684 });

    const selected = await smallerVersionForCustomer(fixture.client, {
      id, userId: owner, approvalVersion: card.approvalVersion, offer: card.affordability?.offer,
    });
    expect(selected).toMatchObject({ ok: true, status: "plan_ready" });

    const ready = await fixture.read();
    expect(ready.affordability).toMatchObject({ mode: "ready", reservePoints: 684 });
    fixture.money.ledger.push({ id: "top_money", delta: 684, type: "topup" });
    const app = await fixture.approve(ready.approvalVersion);
    expect(app).toMatchObject({ ok: true, reservePoints: 684 });
    expect(fixture.holds()).toEqual([684]);
  });

  it("delta returned as a JSON number returns 409 unavailable with zero writes (D-0176 case e)", async () => {
    const fixture = world(1000);
    const customClient = {
      ...fixture.client,
      from: (table: string) => {
        const builder = fixture.db.from(table);
        if (table !== "credit_ledger") return builder;
        return {
          select: (cols: string, opts?: any) => {
            if (opts?.count) return builder.select(cols, opts);
            return {
              eq: () => ({
                order: () => ({
                  range: () => Promise.resolve({
                    data: [{ id: "top_raw_number", delta: 1000 }],
                    error: null,
                  }),
                }),
              }),
            };
          },
        };
      },
    };
    const cardResult = await loadCustomerMission(customClient, { id, userId: owner });
    expect(cardResult.ok).toBe(true);
    if (!cardResult.ok) throw new Error("expected cardResult.ok to be true");
    expect(cardResult.view.affordability).toMatchObject({ mode: "unavailable", availablePoints: null });
    const app = await approveForCustomer(customClient, {
      id, userId: owner, isGuest: false, emailVerified: true, approvalVersion: cardResult.view.approvalVersion,
    });
    expect(app).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(fixture.holds()).toEqual([]);
    expect(fixture.money.quotes.size).toBe(0);
    expect(fixture.money.jobs.size).toBe(0);
  });
});

describe("a cap-limited proposal is a priced preview", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([714, 715])("preserves the full 715-point price with cap %i", (cap) => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", String(cap));
    const checked = companyPlan();
    if (cap === 714) {
      expect(checked).toMatchObject({ ok: false, overCapPlan: { hold_cap_preview: true, price: { reservePoints: 715 } } });
    } else {
      expect(checked).toMatchObject({ ok: true, plan: { price: { reservePoints: 715 } } });
      expect(checked).not.toHaveProperty("plan.hold_cap_preview");
    }
  });
});

function pricedBasket(count: number): PricedPlan {
  const checked = companyPlan();
  if (!checked.ok) throw new Error(checked.issues.join("; "));
  const root = { ...checked.plan.stages[0], planned_rows: count, expected_rows: count, measured_cost_per_row_usd: 0.018 };
  const people: PricedStage = { ...root,
    key: "people", title_ar: "المسؤولون", parent_key: root.key, per_parent_rows: 1,
    role_preference: { role: "manager" }, measured_cost_per_row_usd: 0.01643,
  };
  const stages = [root, people];
  const contact_steps: NonNullable<PricedPlan["contact_steps"]> = [
    { stage_key: people.key, kind: "email", column_key: "email", status_key: "email_status", per_person_usd: 0.004, finders: [] },
    { stage_key: people.key, kind: "phone", column_key: "phone", status_key: "phone_status", per_person_usd: 0.006, finders: [] },
  ];
  return {
    ...checked.plan, stages, contact_steps,
    quantity: { source: "request", target: count, requested: count, stage_key: root.key },
    price: priceMissionByCode(stagePriceInputs(stages, contact_steps)),
  };
}

describe("the 2,668-point wallet and the 2,980-point original request", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("offers only eight, refuses a forged offer and holds the prepared price only on a fresh click", async () => {
    const original = pricedBasket(10);
    expect(original.price).toMatchObject({ maxChargePoints: 2591, reservePoints: 2980 });
    expect(original.price.modelCostUsd).toBeCloseTo(0.026);
    expect(pricedBasket(9).price.reservePoints).toBe(2698);
    const fixture = world(2668, false, original);
    const preview = await fixture.read();
    expect(preview.affordability).toMatchObject({
      mode: "offer", limitedBy: "wallet", offer: { kind: "count", count: 8, reservePoints: 2417 },
    });
    const markup = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: preview, isGuest: false, authoritative: true }));
    expect(markup).toContain('data-testid="agent-smaller"');
    expect(markup).toContain("/dashboard/topup");
    expect(markup).not.toContain('data-testid="agent-approve"');
    expect(preview).not.toHaveProperty("plan");
    const offer = preview.affordability?.offer;
    if (!offer) throw new Error("expected a smaller offer");
    const selection = { id, userId: owner, approvalVersion: preview.approvalVersion, offer };
    expect(await smallerVersionForCustomer(fixture.client, { ...selection, offer: { ...offer, count: 9 } }))
      .toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(fixture.db.rows("missions")[0].plan).toEqual(original);
    expect(await smallerVersionForCustomer(fixture.client, selection)).toMatchObject({ ok: true });
    const saved = fixture.db.rows("missions")[0].plan as PricedPlan;
    expect(saved.stages.map((stage) => stage.planned_rows)).toEqual([8, 8]);
    expect(saved.contact_steps).toEqual(original.contact_steps);
    expect(fixture.holds()).toEqual([]);
    expect(fixture.money.quotes.size).toBe(0);
    expect(fixture.money.jobs.size).toBe(0);
    expect(await fixture.approve(preview.approvalVersion)).toMatchObject({ ok: false, status: 409, code: "stale_plan" });
    const ready = await fixture.read();
    expect(ready.affordability).toMatchObject({ mode: "ready", reservePoints: 2417 });
    expect(await fixture.approve(ready.approvalVersion)).toMatchObject({ ok: true, reservePoints: 2417 });
    expect(fixture.holds()).toEqual([2417]);
  });

  it("offers the same 8+8 basket when the cap is stricter than the wallet", () => {
    expect(affordableVersionOf(pricedBasket(10), 2668)).toMatchObject({ count: 8, plan: { price: { reservePoints: 2417 } } });
  });
});

describe("approval crosses the same owner, wallet and cap boundaries", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a wallet whose ledger changes between pages", async () => {
    const fixture = world(3000);
    fixture.db.tables.set("credit_ledger", Array.from({ length: 1001 }, (_, index) => ({
      id: index + 1, user_id: owner, delta: index === 0 ? 3000 : 0,
    })));
    fixture.client.from = (table) => {
      const builder = fixture.db.from(table);
      if (table !== "credit_ledger") return builder;
      const originalRange = builder.range;
      const count = fixture.db.rows(table).length;
      builder.range = (start: number, end: number) => {
        if (start === 1000 && count === 1001) fixture.db.rows(table).push({ id: 1002, user_id: owner, delta: -800 });
        return originalRange(start, end);
      };
      return builder;
    };
    expect((await fixture.read()).affordability).toMatchObject({ mode: "unavailable", availablePoints: null });
    expect(fixture.holds()).toEqual([]);
  });

  it("the atomic balance check catches a debit after the card read", async () => {
    const fixture = world(715);
    const card = await fixture.read();
    fixture.money.ledger.push({ id: "other_hold_fixture", delta: -50, type: "reserve" });
    const response = await fixture.approve(card.approvalVersion);
    expect(response).toMatchObject({ ok: false, status: 402, code: "affordability_changed" });
    expect(fixture.money.quotes.size).toBe(0);
    expect(fixture.money.jobs.size).toBe(0);
    expect(fixture.holds()).toEqual([50]);
  });

  it("the Stage 3 flag-on dispatcher locks the same verified basket under a smaller cap", () => {
    const input = { requestText: LIVE_7539, isTestAccount: false, catalog: loadTregCatalog(),
      access: NOT_ADMIN, stats: new Map(), now: Date.parse(timestamp) };
    const off = planCompaniesByCodeIfOn({ ...input, env: { DIGER_STAGE3_COMPANIES: "" } });
    expect(off).toBeNull();
    const initial = planCompaniesByCodeIfOn({ ...input, env: { DIGER_STAGE3_COMPANIES: "on" } });
    if (!initial?.ok) throw new Error("expected a valid code-built plan");
    const originalReserve = initial.plan.price.reservePoints;
    const locked = planCompaniesByCodeIfOn({ ...input, env: { DIGER_STAGE3_COMPANIES: "on", JOB_MAX_POINTS_CAP: String(originalReserve - 1) } });
    expect(locked).toMatchObject({ ok: true, plan: { hold_cap_preview: true, price: { reservePoints: originalReserve } } });
    expect(locked?.ok ? locked.plan.stages : null).toEqual(initial.plan.stages);
  });
});
