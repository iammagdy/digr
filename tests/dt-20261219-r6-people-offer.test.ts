/**
 * DT-20261219-r6-partial-rest PR-1 (D-0658, item 1, MONEY): a people-of-companies card over the balance or the cap offers the largest company count N that fits
 * («جهّز هذه النسخة»), cut by the SAME code as today's company-count offer (`applyPlanEdits({count})` + `repriceStoredPlan`), the people per company kept.
 * The full card is untouched: `fixedCountBasket` (plan.ts price, `sampleBasketOf`, the `hold_cap_preview` root) is byte-identical to origin/main 1bcfe84f (A-T6 golden).
 * Offline only: fixed planning calls, a memory db and the fake money client; no provider, no model, no key.
 *
 * The golden file `fixtures/dt-20261219-r6-people-offer.golden.json` was generated on origin/main 1bcfe84f with THIS file copied into a clean worktree of that commit and
 * `R6_GOLDEN_WRITE=1 npx vitest run tests/dt-20261219-r6-people-offer.test.ts -t "A-T6"` (the other tests fail there by design: main has no `reducibleCountBasket`; the
 * A-T6 block imports only what main exports).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as planModule from "../src/lib/agentMission/plan";
import { customerPlanView, fixedCountBasket, validateAndPricePlan, type PlanCheck, type PlanLookup, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { affordableVersionOf } from "../src/lib/agentMission/overLimit";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { stageUnitsOf } from "../src/lib/agentMission/stageUnits";
import { approveForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

// OPS-TREG-price-rev12 CHANGED (revision 12): the golden moves by the stamp pricedUnder 11 -> 12 only (19 places); every number in it is byte-identical to the revision-11 golden.
// OPS-TREG-price-rev13 CHANGED (revision 13, D-0781): the golden moves by the stamp pricedUnder 12 -> 13 only (19 places); every other number in it is byte-identical (the test deep-equals everything else).
// OPS-TREG-price-rev16 CHANGED (revision 16, D-0810): the golden moves by the stamp pricedUnder 15 -> 16 only (19 places); every other number in it is byte-identical (the test deep-equals everything else).
// OPS-TREG-price-rev17 CHANGED (revision 17, D-0838): the golden moves by the stamp pricedUnder 16 -> 17 only (19 places); every other number in it is byte-identical (the test deep-equals everything else).
// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the price stamp pricedUnder 17 -> 18 was re-pinned in the golden; every other number is byte-identical.
const GOLDEN = join(__dirname, "fixtures", "dt-20261219-r6-people-offer.golden.json");

// ---- fixtures: a company list and two people per company (the live Case B shape), priced by the planner's own code ----
const PARENT_CALL = { id: "call_0001", endpointId: "src.parents", ok: true, costUsd: 0.0005, rows: 20, params: { q: "x" } };
const peopleCall = (costUsd: number) => ({ id: "call_0002", endpointId: "src.people", ok: true, costUsd, rows: 10, params: { q: "x" } });
const requestOf = (n: number) => `أريد ${n} شركات مقاولات في السعودية، ومن كل شركة مديرين`;

function lookupOf(n: number, opts: { peopleCost?: number; estimated?: boolean; cap?: number }): PlanLookup {
  const calls = new Map<string, unknown>([["call_0001", PARENT_CALL], ["call_0002", peopleCall(opts.peopleCost ?? 0.002)]]);
  return {
    call: (id: string) => (calls.get(id) ?? null) as never,
    evidenceText: () => "orascom.com https://orascom.com p1 Ahmed Ali",
    endpointAllowed: () => true,
    requestText: requestOf(n),
    ...(opts.estimated ? { peopleEstimate: { endpointIds: ["src.people"], costPerPersonUsd: 0.002 } as never } : {}),
    ...(opts.cap !== undefined ? { holdCapPoints: opts.cap } : {}),
  } as PlanLookup;
}

function check(n: number, opts: { peopleCost?: number; estimated?: boolean; cap?: number } = {}): PlanCheck {
  const companies = { key: "companies", title_ar: "شركات المقاولات في السعودية", endpoint_id: "src.parents", expected_rows: n, parent_key: null, deliver: true,
    columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع" }],
    sample_rows: [{ id: "orascom.com", name: "Orascom Construction", website: "https://orascom.com" }], measured_by: ["call_0001"] };
  const people = { key: "people", title_ar: "مديرين في كل شركة", endpoint_id: "src.people", expected_rows: n * 2, per_parent_rows: 2, parent_key: "companies", deliver: true,
    columns: [{ key: "full_name", title_ar: "الاسم" }, { key: "job_title", title_ar: "المسمى الوظيفي" }],
    ...(opts.estimated ? { sample_rows: [], measured_by: [] } : { sample_rows: [{ id: "p1", full_name: "Ahmed Ali", job_title: "Director" }], measured_by: ["call_0002"] }) };
  return validateAndPricePlan({ summary_ar: "شركات مقاولات سعودية مع مديريها.", stages: [companies, people] }, lookupOf(n, opts));
}

function priced(n: number, opts: { peopleCost?: number; estimated?: boolean } = {}): PricedPlan {
  const r = check(n, opts);
  if (!r.ok) throw new Error(`fixture did not price: ${r.issues.join("; ")}`);
  return r.plan;
}

/** Other parent fields the child source can take: attached AFTER pricing (agent/src/tools.ts finalizeAcceptedPlan), so they exist on STORED plans only. */
const FALLBACKS = [{ param: "domain", from: "website", domain: true as const }];
function withFlag(plan: PricedPlan, where: "child" | "root", flag: "fallbacks" | "estimated"): PricedPlan {
  const copy = structuredClone(plan);
  const stage = copy.stages.find((s) => (where === "child" ? s.parent_key !== null : s.parent_key === null)) as PricedStage & Record<string, unknown>;
  if (flag === "estimated") stage.estimated = true;
  else stage.engine = { ...(stage.engine ?? {}), parent_binding: { ...(stage.engine?.parent_binding ?? { param: "company", from: "name" }), fallbacks: FALLBACKS } } as PricedStage["engine"];
  return copy;
}

const reducible = (planModule as unknown as { reducibleCountBasket?: (p: PricedPlan) => unknown }).reducibleCountBasket;

/** The reference the offer must equal: today's count edit, re-priced by today's repricer (same price math, D-0658 add.1). */
function editedAt(plan: PricedPlan, count: number) {
  const edited = applyPlanEdits(plan, { count });
  if (!edited.ok) throw new Error("edit failed");
  return { plan: edited.plan, price: repriceStoredPlan(edited.plan) };
}

// ---- the card harness (as tests/dt-20261120-overcap.test.tsx) ----
const owner = "r6-people-owner";
const id = "msn_r6peopleoffer";
const timestamp = "2026-12-19T13:00:00.000Z";
function world(balance: number, plan: PricedPlan, n: number) {
  const db = createMemoryDb();
  db.seed("missions", [{
    id, user_id: owner, status: "plan_ready", request_text: requestOf(n),
    plan, plan_public: customerPlanView(plan), created_at: timestamp, updated_at: timestamp,
    reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints,
  }]);
  db.seed("credit_ledger", [{ id: "topup_fixture", user_id: owner, delta: balance }]);
  const money = fakeMoneyClient({ balance });
  const client = { ...db, rpc: withAtomicMissionApproval(db, money).rpc };
  const read = async () => {
    const result = await loadCustomerMission(client, { id, userId: owner });
    if (!result.ok) throw new Error(result.error);
    return result.view as any;
  };
  const approve = (approvalVersion: unknown) => approveForCustomer(client, { id, userId: owner, isGuest: false, emailVerified: true, approvalVersion });
  const holds = () => money.ledger.filter((entry) => entry.type === "reserve").map((entry) => -entry.delta);
  return { read, approve, holds, money, db, client };
}

describe("DT-20261219-r6-partial-rest PR-1: the people-of-companies smaller offer", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());

  // A-T1 / A-T2: the offer is the largest N whose hold fits, at today's price math for N; people per company stay 2
  it.each([
    { label: "fallback child, 30 companies", n: 30, flag: "fallbacks" as const, count: 12, reserve: 633 },
    { label: "fallback child, 200 companies", n: 200, flag: "fallbacks" as const, count: 97, reserve: 3947 },
    { label: "estimated child (sample stamped), 30 companies", n: 30, flag: "estimated" as const, count: 12, reserve: 633 },
  ])("A-T1/A-T2 must-pass: $label → offer «$count» at hold $reserve, = applyPlanEdits + repriceStoredPlan", ({ n, flag, count, reserve }) => {
    const plan = withFlag(priced(n), "child", flag);
    expect(fixedCountBasket(plan)).toBeNull();
    const limit = Math.floor(plan.price.reservePoints / 2);
    const offer = affordableVersionOf(plan, limit);
    expect(offer).not.toBeNull();
    expect(offer!.kind).toBe("count");
    expect(offer!.count).toBe(count);
    const ref = editedAt(plan, count);
    expect(offer!.plan.price.reservePoints).toBe(reserve);
    expect(offer!.plan.price).toEqual(ref.plan.price);
    expect([offer!.plan.price.reservePoints, offer!.plan.price.maxChargePoints, offer!.plan.price.unitPricePoints]).toEqual([ref.price.reservePoints, ref.price.maxChargePoints, ref.price.unitPricePoints]);
    expect(offer!.plan.price.reservePoints).toBeLessThanOrEqual(limit);
    expect(editedAt(plan, count + 1).price.reservePoints).toBeGreaterThan(limit);
    const child = offer!.plan.stages.find((s) => s.parent_key !== null)!;
    expect(offer!.plan.stages.map((s) => s.planned_rows)).toEqual([count, count * 2]);
    expect(child.per_parent_rows).toBe(2);
    if (flag === "fallbacks") expect(child.engine?.parent_binding?.fallbacks).toEqual(FALLBACKS);
    else expect(child.estimated).toBe(true);
  });

  it("A-T2 must-pass: an estimated child priced by the people estimate (planner path) is offered N at today's math, and the cut card settles per stage (stageUnitsOf)", () => {
    const plan = priced(30, { estimated: true });
    const child = plan.stages.find((s) => s.parent_key !== null)!;
    expect(child.estimated).toBe(true);
    expect(fixedCountBasket(plan)).toBeNull();
    const limit = Math.floor(plan.price.reservePoints / 2);
    const offer = affordableVersionOf(plan, limit)!;
    expect(offer).not.toBeNull();
    const ref = editedAt(plan, offer.count);
    expect(offer.plan.price).toEqual(ref.plan.price);
    expect(offer.plan.price.reservePoints).toBe(ref.price.reservePoints);
    expect(offer.plan.price.reservePoints).toBeLessThanOrEqual(limit);
    expect(editedAt(plan, offer.count + 1).price.reservePoints).toBeGreaterThan(limit);
    expect(offer.plan.stages.map((s) => s.planned_rows)).toEqual([offer.count, offer.count * 2]);
    expect(stageUnitsOf(offer.plan)).not.toBeNull();
  });

  // A-T3: approval = consent; only the server's own cut is accepted
  it("A-T3 must-pass: the card offers «جهّز هذه النسخة»; a wrong count is refused (409, plan unchanged); the server's cut is saved with no hold; approving it holds exactly the offer once", async () => {
    const original = withFlag(priced(30), "child", "fallbacks");
    const fixture = world(667, original, 30);
    const preview = await fixture.read();
    expect(preview.affordability).toMatchObject({ mode: "offer", limitedBy: "wallet", offer: { kind: "count", count: 12, reservePoints: 633 } });
    const offer = preview.affordability.offer;
    const selection = { id, userId: owner, approvalVersion: preview.approvalVersion, offer };
    expect(await smallerVersionForCustomer(fixture.client, { ...selection, offer: { ...offer, count: 13 } })).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(fixture.db.rows("missions")[0].plan).toEqual(original);
    expect(await smallerVersionForCustomer(fixture.client, selection)).toMatchObject({ ok: true, status: "plan_ready" });
    const saved = fixture.db.rows("missions")[0].plan as PricedPlan;
    expect(saved.stages.map((s) => s.planned_rows)).toEqual([12, 24]);
    expect(saved.stages.find((s) => s.parent_key !== null)?.per_parent_rows).toBe(2);
    expect(saved.price.reservePoints).toBe(633);
    expect(fixture.holds()).toEqual([]);
    expect(fixture.money.quotes.size).toBe(0);
    expect(fixture.money.jobs.size).toBe(0);
    const ready = await fixture.read();
    expect(ready.affordability).toMatchObject({ mode: "ready", reservePoints: 633 });
    expect(await fixture.approve(ready.approvalVersion)).toMatchObject({ ok: true, reservePoints: 633 });
    expect(fixture.holds()).toEqual([633]);
  });

  // A-T4: Case B — nothing fits the wallet: honest top-up, 0 hold, 0 charge (D-0523 counter-case)
  describe("A-T4 Case B: 3 companies × 2 managers, wallet 150", () => {
    const caseB = () => withFlag(priced(3, { peopleCost: 0.01 }), "child", "fallbacks");
    it("fixture: hold(3) > 600 and hold(2) <= 600 (HoCR G1 P2-3)", () => {
      const plan = caseB();
      expect(plan.price.reservePoints).toBe(737);
      expect(editedAt(plan, 2).price.reservePoints).toBe(547);
      expect(editedAt(plan, 1).price.reservePoints).toBeGreaterThan(150);
    });
    it("(a) default cap: top_up, no offer, 0 hold", async () => {
      const fixture = world(150, caseB(), 3);
      const card = await fixture.read();
      expect(card.affordability).toMatchObject({ mode: "top_up", limitedBy: "wallet", availablePoints: 150 });
      expect(card.affordability).not.toHaveProperty("offer");
      expect(fixture.holds()).toEqual([]);
      expect(fixture.money.quotes.size).toBe(0);
    });
    it("(b) job cap 600 (below the full hold): top_up, no offer, 0 hold — main showed the locked «edit» text here because no smaller count could be cut under the cap", async () => {
      vi.stubEnv("JOB_MAX_POINTS_CAP", "600");
      const plan = caseB();
      expect(affordableVersionOf(plan, 600)).toMatchObject({ kind: "count", count: 2 });
      const fixture = world(150, plan, 3);
      const card = await fixture.read();
      expect(card.affordability).toMatchObject({ mode: "top_up", limitedBy: "wallet", availablePoints: 150 });
      expect(card.affordability).not.toHaveProperty("offer");
      expect(fixture.holds()).toEqual([]);
    });
  });

  // A-T5: the relaxation is for the child only
  it.each(["fallbacks", "estimated"] as const)("A-T5 counter: a root with %s gets no smaller count", (flag) => {
    for (const n of [30, 200]) {
      const plan = withFlag(priced(n), "root", flag);
      expect(fixedCountBasket(plan)).toBeNull();
      expect(reducible?.(plan)).toBeNull();
      expect(affordableVersionOf(plan, Math.floor(plan.price.reservePoints / 2))).toBeNull();
    }
  });

  // A-T7: counters
  it("A-T7 counter: a plan that fits is ready with no offer; a clean child plan's offer is unchanged (fixedCountBasket and reducibleCountBasket agree)", async () => {
    const plan = priced(30);
    expect(reducible?.(plan)).toEqual(fixedCountBasket(plan));
    const fixture = world(plan.price.reservePoints, plan, 30);
    const card = await fixture.read();
    expect(card.affordability).toMatchObject({ mode: "ready", reservePoints: plan.price.reservePoints });
    expect(card.affordability).not.toHaveProperty("offer");
    expect(affordableVersionOf(plan, 667)).toMatchObject({ count: 12, plan: { price: { reservePoints: 633 } } });
  });

  it("A-T7 pin (HoCR G1 P2-2): the hold_cap_preview root stays on fixedCountBasket (customerActions.ts:325 unchanged); a stored preview whose child has fallbacks and that fits after the cap rose is offered the largest count below the full one (smaller, never more), not the full card", async () => {
    // planned under a 600-point job cap (clean child → overCapPlan with hold_cap_preview), the fallbacks attached after pricing, then viewed under the default cap
    const r = check(30, { cap: 600 });
    expect(r.ok).toBe(false);
    const preview = !r.ok ? r.overCapPlan : undefined;
    expect(preview?.hold_cap_preview).toBe(true);
    const stored = withFlag(preview!, "child", "fallbacks");
    expect(fixedCountBasket(stored)).toBeNull();
    const fixture = world(100_000, stored, 30);
    const card = await fixture.read();
    // today's rule for a preview with no fixed basket root: no full-count candidate; the smaller cut below the full count is offered (money-safe: smaller hold, consent first)
    expect(card.affordability.mode).toBe("offer");
    expect(card.affordability.offer.count).toBeLessThan(30);
    expect(card.affordability.offer.reservePoints).toBeLessThanOrEqual(stored.price.reservePoints);
    expect(fixture.holds()).toEqual([]);
  });

  // A-T6: the full card is byte-identical to origin/main 1bcfe84f (whole PlanCheck), and fixedCountBasket answers as on main (HoCR G1 P2-1)
  describe("A-T6 counter: full cards and fixedCountBasket byte-identical to main", () => {
    const cases: Array<{ key: string; run: () => PlanCheck }> = [];
    for (const n of [3, 30, 200]) {
      for (const cap of [undefined, 25_000, 600]) {
        cases.push({ key: `clean:${n}:${cap ?? "none"}`, run: () => check(n, { cap }) });
        cases.push({ key: `estimated:${n}:${cap ?? "none"}`, run: () => check(n, { estimated: true, cap }) });
      }
    }
    cases.push({ key: "caseB:3:none", run: () => check(3, { peopleCost: 0.01 }) });
    const baskets = (): Record<string, boolean> => {
      const out: Record<string, boolean> = {};
      for (const n of [3, 30, 200]) {
        const base = priced(n);
        out[`clean:${n}`] = fixedCountBasket(base) !== null;
        for (const where of ["child", "root"] as const) for (const flag of ["fallbacks", "estimated"] as const) out[`${where}-${flag}:${n}`] = fixedCountBasket(withFlag(base, where, flag)) !== null;
        out[`planned-estimated:${n}`] = fixedCountBasket(priced(n, { estimated: true })) !== null;
      }
      return out;
    };
    const snapshot = () => ({ checks: Object.fromEntries(cases.map((c) => [c.key, JSON.parse(JSON.stringify(c.run()))])), baskets: baskets() });

    it("A-T6: whole PlanCheck (ok, issues, plan / overCapPlan with hold_cap_preview) and fixedCountBasket equal the golden copy made on 1bcfe84f", () => {
      const now = snapshot();
      if (process.env.R6_GOLDEN_WRITE === "1") {
        writeFileSync(GOLDEN, JSON.stringify(now, null, 1) + "\n");
        return;
      }
      expect(existsSync(GOLDEN)).toBe(true);
      const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
      expect(Object.keys(now.checks)).toEqual(Object.keys(golden.checks));
      for (const key of Object.keys(golden.checks)) expect(now.checks[key], key).toEqual(golden.checks[key]);
      expect(now.baskets).toEqual(golden.baskets);
    });

    it("A-T6: fixedCountBasket refuses a stored child with fallbacks and an estimated child (direct)", () => {
      for (const n of [3, 30, 200]) {
        expect(fixedCountBasket(withFlag(priced(n), "child", "fallbacks"))).toBeNull();
        expect(fixedCountBasket(withFlag(priced(n), "child", "estimated"))).toBeNull();
        expect(fixedCountBasket(priced(n, { estimated: true }))).toBeNull();
      }
    });

    it("A-T6: an estimated child under a 600-point hold cap keeps main's full card (hold 955, no cap retry)", () => {
      const r = check(30, { estimated: true, cap: 600 });
      expect(r.ok).toBe(true);
      expect(r.ok && r.plan.price.reservePoints).toBe(955);
    });
  });
});
