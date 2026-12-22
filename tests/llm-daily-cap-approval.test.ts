import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approveForCustomer, loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { approveFreeRerun, approvePlan } from "../src/lib/agentMission/adminActions";
import { llmCapAllowsApproval } from "../src/lib/agentMission/llmCapGate";
import { FREE_RERUN_MARK } from "../src/lib/agentMission/freeRerunMark";
import { AGENT_TEST_ACCOUNT_EMAIL } from "../src/lib/agentMission/constants";
import { SPEND_CAP_REASON_AR } from "../src/functions/shared/rateLimits";
import { PROVIDER_LIMITS_KEY, flushProviderLimitsCache } from "../src/lib/server/providerLimits";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

/**
 * DT-20261206-unified-llm-cap (D-0494): C14 (a–e + counter) and C20 (approval part).
 */
const oneStagePlan = (): PricedPlan => {
  const stages = [
    {
      key: "places",
      parent_key: null,
      title_ar: "الأماكن",
      endpoint_id: "synthetic.places",
      planned_rows: 10,
      expected_rows: 10,
      measured_cost_per_row_usd: 0.0195,
      deliver: true,
      yield_share: 1,
      review_share: 0,
      columns: [{ key: "text", title_ar: "النص" }],
      sample_rows: [],
    },
  ] as any;
  return { summary_ar: "خطة.", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
};

function approvalWorld(opts: {
  balance?: number;
  usageUsd?: number;
  capUsd?: number | null;
  usageError?: boolean;
  settingsError?: boolean;
  settingsThrow?: boolean;
  freeRerun?: boolean;
} = {}) {
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance: opts.balance ?? 100_000 });
  const atomic = withAtomicMissionApproval(db, money);
  const plan = oneStagePlan();
  db.seed("profiles", [{ id: USER_ID, email: AGENT_TEST_ACCOUNT_EMAIL }]);
  db.seed("missions", [
    {
      id: "msn_app01",
      user_id: USER_ID,
      created_by: opts.freeRerun ? "admin_1" : USER_ID,
      status: "plan_ready",
      request_text: "طلب",
      plan,
      plan_public: publicPlanOf(plan),
      unit_price_points: plan.price.unitPricePoints,
      reserved_points: plan.price.reservePoints,
      updated_at: "2026-12-06T10:00:00.000Z",
      created_at: "2026-12-06T09:00:00.000Z",
    },
  ]);
  if (opts.freeRerun) {
    db.seed("mission_events", [{ id: 1, mission_id: "msn_app01", kind: "call", message_ar: "free", counts: { [FREE_RERUN_MARK]: 1 } }]);
  }
  if (opts.capUsd !== null && opts.capUsd !== undefined) {
    db.seed("settings_private", [{ key: PROVIDER_LIMITS_KEY, value: { llmDailyUsd: opts.capUsd } }]);
  }
  if (opts.usageUsd && opts.usageUsd > 0) {
    db.seed("llm_usage", [{ id: 1, user_id: USER_ID, cost_usd: opts.usageUsd, created_at: "2026-12-06T08:00:00.000Z" }]);
  } else {
    db.seed("llm_usage", []);
  }

  const reads: string[] = [];
  const grants: Array<Record<string, unknown>> = [];
  const client: any = {
    from(table: string) {
      reads.push(table);
      if (table === "settings_private" && (opts.settingsError || opts.settingsThrow)) {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => {
            if (opts.settingsThrow) throw new Error("settings_private connection dropped");
            return { data: null, error: { message: "settings_private read error" } };
          },
        };
        return chain;
      }
      if (table === "llm_usage" && opts.usageError) {
        const chain: any = {
          select: () => chain,
          gte: () => chain,
          then: (res: any) => Promise.resolve({ data: null, error: { message: "llm_usage read error" } }).then(res),
        };
        return chain;
      }
      if (table === "credit_ledger") {
        db.tables.set(table, money.ledger.map((row) => ({ ...row, user_id: USER_ID })));
      }
      return db.from(table);
    },
    rpc: async (name: string, args: any) => {
      if (name === "admin_grant_credit_atomic") {
        const pts = Number(args.p_points ?? 0);
        grants.push({ name, args });
        money.ledger.push({ id: `grant_${grants.length}`, delta: pts, type: "admin_grant", user_id: USER_ID });
        const balance = money.ledger.reduce((s, r) => s + r.delta, 0);
        return { data: { success: true, already_granted: false, points: pts, balance }, error: null };
      }
      return atomic.rpc(name, args);
    },
  };
  return { db, money, client, reads, grants };
}

async function versionOf(client: any): Promise<unknown> {
  const loaded: any = await loadCustomerMission(client, { id: "msn_app01", userId: USER_ID });
  const find = (v: any): unknown =>
    v && typeof v === "object"
      ? "approvalVersion" in v
        ? v.approvalVersion
        : Object.values(v).map(find).find((x) => x !== undefined)
      : undefined;
  return find(loaded);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  delete process.env.LLM_DAILY_SPEND_CAP_USD;
  vi.stubEnv("JOB_MAX_POINTS_CAP", "");
  flushProviderLimitsCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("DT-20261206-unified-llm-cap: C14 and C20 (approval)", () => {
  it("C14a (fail-first): customer approveForCustomer at cap -> 503 SPEND_CAP_REASON_AR, 0 approveMission/RPC; with route precheck 0 wallet reads too", async () => {
    const w = approvalWorld({ usageUsd: 20, capUsd: 20 });
    const v = await versionOf(w.client);
    w.reads.length = 0;

    // Direct approveForCustomer -> refuses at approveMissionOnce before any RPC
    const rDirect: any = await approveForCustomer(w.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: v,
    });
    expect(rDirect).toMatchObject({ ok: false, status: 503, error: SPEND_CAP_REASON_AR });
    expect(w.money.calls).toEqual([]);
    expect(w.money.ledger.filter((l) => l.type === "reserve")).toEqual([]);

    // With route precheck -> refuses before credit_ledger (wallet) read too
    w.reads.length = 0;
    const rRoute: any = await approveForCustomer(w.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: v,
      precheck: async () => {
        if (!(await llmCapAllowsApproval(w.client))) return { ok: false, status: 503, error: SPEND_CAP_REASON_AR };
        return { ok: true };
      },
    });
    expect(rRoute).toMatchObject({ ok: false, status: 503, error: SPEND_CAP_REASON_AR });
    expect(w.reads).not.toContain("credit_ledger");
    expect(w.money.calls).toEqual([]);
  });

  it("C14b: low balance + at cap with route precheck -> busy line (SPEND_CAP_REASON_AR), never top-up line", async () => {
    const w = approvalWorld({ balance: 1, usageUsd: 20, capUsd: 20 });
    const v = await versionOf(w.client);
    w.reads.length = 0;
    // DT-20261213 PR-C2: the VIEW of a wallet-limited card reads the trial standing (read-only; this world has no such rpc, so it is
    // "blocked" and the card is today's). That read is the view's, not the approval's: the approval below must still call nothing
    expect(w.money.calls.map((c: { name: string }) => c.name)).toEqual(["trial_account"]);
    w.money.calls.length = 0;

    const r: any = await approveForCustomer(w.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: v,
      precheck: async () => {
        if (!(await llmCapAllowsApproval(w.client))) return { ok: false, status: 503, error: SPEND_CAP_REASON_AR };
        return { ok: true };
      },
    });
    expect(r).toMatchObject({ ok: false, status: 503, error: SPEND_CAP_REASON_AR });
    expect(w.reads).not.toContain("credit_ledger");
    expect(w.money.calls).toEqual([]);
  });

  it("C14c (fail-first): admin test account (approvePlan) at cap -> 503, 0 approveMission/RPC", async () => {
    const w = approvalWorld({ usageUsd: 20, capUsd: 20 });
    const r: any = await approvePlan(w.client, { id: "msn_app01", adminId: "admin_1" });
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(w.money.calls).toEqual([]);
  });

  it("C14d (fail-first): admin free rerun (approveFreeRerun) at cap -> 503, 0 grant, 0 approveMission/RPC", async () => {
    const w = approvalWorld({ balance: 0, usageUsd: 20, capUsd: 20, freeRerun: true });
    const r: any = await approveFreeRerun(w.client, { id: "msn_app01", adminId: "admin_1" });
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(w.grants).toEqual([]);
    expect(w.money.calls).toEqual([]);
  });

  it("C14e: usage read throws -> refused (503), 0 RPC", async () => {
    const w = approvalWorld({ usageError: true, capUsd: 20 });
    const v = await versionOf(w.client);
    const r: any = await approveForCustomer(w.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: v,
    });
    expect(r).toMatchObject({ ok: false, status: 503, error: SPEND_CAP_REASON_AR });
    expect(w.money.calls).toEqual([]);
  });

  it("C14 counter: under cap customer approves; free rerun with short balance grants once, approves, and reads llm_usage once (no re-read)", async () => {
    const w = approvalWorld({ usageUsd: 5, capUsd: 20 });
    const v = await versionOf(w.client);
    const r: any = await approveForCustomer(w.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: v,
    });
    expect(r.ok).toBe(true);
    expect(w.money.calls.some((c) => c.name === "create_quote_atomic")).toBe(true);

    const wFree = approvalWorld({ balance: 1, usageUsd: 5, capUsd: 20, freeRerun: true });
    wFree.reads.length = 0;
    const rFree: any = await approveFreeRerun(wFree.client, { id: "msn_app01", adminId: "admin_1" });
    expect(rFree.ok).toBe(true);
    expect(rFree.holdGranted).toBeGreaterThan(0);
    expect(wFree.grants).toHaveLength(1);
    expect(wFree.reads.filter((t) => t === "llm_usage")).toHaveLength(1);
    expect(wFree.money.calls.some((c) => c.name === "accept_quote_atomic")).toBe(true);
  });

  it("C20 (approval): settings error or client throw -> 503, 0 RPC/grant; counter missing settings uses fallback 20 and proceeds at 19.99", async () => {
    // (a) settings read returns error
    const wErr = approvalWorld({ usageUsd: 20, capUsd: 20, settingsError: true, freeRerun: true });
    const rFreeErr: any = await approveFreeRerun(wErr.client, { id: "msn_app01", adminId: "admin_1" });
    expect(rFreeErr).toMatchObject({ ok: false, status: 503 });
    expect(wErr.grants).toEqual([]);
    expect(wErr.money.calls).toEqual([]);

    // (b) settings client throws
    const wThrow = approvalWorld({ usageUsd: 20, capUsd: 20, settingsThrow: true });
    const vThrow = await versionOf(wThrow.client);
    const rCustThrow: any = await approveForCustomer(wThrow.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: vThrow,
    });
    expect(rCustThrow).toMatchObject({ ok: false, status: 503, error: SPEND_CAP_REASON_AR });
    expect(wThrow.money.calls).toEqual([]);

    // Counter (missing): absent settings & legacy -> fallback 20 (S4 A1) -> at 19.99 approval proceeds
    const wMissing = approvalWorld({ usageUsd: 19.99, capUsd: null });
    const vMissing = await versionOf(wMissing.client);
    const rMissing: any = await approveForCustomer(wMissing.client, {
      id: "msn_app01",
      userId: USER_ID,
      isGuest: false,
      emailVerified: true,
      approvalVersion: vMissing,
    });
    expect(rMissing.ok).toBe(true);
  });
});
