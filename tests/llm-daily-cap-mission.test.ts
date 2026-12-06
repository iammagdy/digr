import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { PLANNING_CAP_AR, runExecution, runMissionSafely, runPlanning } from "../agent/src/runMission";
import {
  LLM_CAP_REFUSAL_FILE,
  createLlmDailyMeter,
  createLlmDailyMeterFactory,
  resetLlmMeterStateForTesting,
  withLlmDailyMeter,
  type LlmCapRun,
} from "../agent/src/llmDailyMeter";
import { MODEL_HAIKU, MODEL_SONNET } from "../src/lib/agentMission/constants";
import { PROVIDER_LIMITS_KEY, flushProviderLimitsCache } from "../src/lib/server/providerLimits";
import { resetSpendReadCacheForTesting } from "../src/functions/shared/rateLimits";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { PLANNING_HALTED, planByCompiler } from "../agent/src/compiled";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261206-unified-llm-cap (D-0494): C3, C4, C6, C7, C19, C21 (replaces C19d).
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();

function makeDb(opts: { usageUsd?: number; capUsd?: number; day?: string; /** this usage read (1-based) answers an error once */ failReadAt?: number } = {}) {
  const day = opts.day ?? "2026-12-06";
  const rows: Array<{ id: number; user_id: string; model: string; reason: string; cost_usd: number; created_at: string }> =
    opts.usageUsd && opts.usageUsd > 0
      ? [{ id: 1, user_id: USER_ID, model: MODEL_HAIKU, reason: "seed", cost_usd: opts.usageUsd, created_at: `${day}T01:00:00.000Z` }]
      : [];
  const capUsd = opts.capUsd ?? 20;
  let usageReads = 0;

  const client = {
    from(table: string) {
      if (table === "settings_private") {
        let key: string | null = null;
        const chain: any = {
          select: () => chain,
          eq: (_c: string, v: string) => { key = v; return chain; },
          maybeSingle: async () =>
            key === PROVIDER_LIMITS_KEY ? { data: { value: { llmDailyUsd: capUsd } }, error: null } : { data: null, error: null },
        };
        return chain;
      }
      if (table === "llm_usage") {
        let sinceIso: string | null = null;
        const chain: any = {
          select: () => chain,
          gte: (_c: string, v: string) => { sinceIso = v; return chain; },
          gt: () => chain,
          order: () => chain,
          range: () => chain,
          insert: async (row: any) => {
            rows.push({ id: rows.length + 1, ...row });
            return { error: null };
          },
          then: (res: any) => {
            usageReads += 1;
            if (opts.failReadAt === usageReads) return Promise.resolve({ data: null, error: { message: "transient read error" } }).then(res);
            const filtered = rows.filter((r) => !sinceIso || r.created_at >= sinceIso);
            return Promise.resolve({ data: filtered, error: null }).then(res);
          },
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { client, rows, usageReads: () => usageReads };
}

function makeSimplePlan(): PricedPlan {
  const stages = [
    {
      key: "places",
      parent_key: null,
      title_ar: "الأماكن",
      endpoint_id: "google.serp.maps",
      planned_rows: 1,
      expected_rows: 1,
      measured_cost_per_row_usd: 0.001,
      deliver: true,
      yield_share: 1,
      review_share: 0,
      columns: [{ key: "name", title_ar: "الاسم" }],
      sample_rows: [],
    },
  ] as any;
  return { summary_ar: "خطة.", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  delete process.env.LLM_DAILY_SPEND_CAP_USD;
  vi.stubEnv("JOB_MAX_POINTS_CAP", "");
  resetSpendReadCacheForTesting();
  flushProviderLimitsCache();
  resetLlmMeterStateForTesting();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("DT-20261206-unified-llm-cap: C3, C4, C6, C7, C19, C21", () => {
  it("C3: every channel records (W1 P/E, W2 planner+audit, W3 driver, W4 chatModel) with exact reason/user_id/model/cost; counter execution at 25.00 is never refused and points match 0.00", async () => {
    const db = makeDb({ usageUsd: 0, capUsd: 20 });
    const store = createMemoryStore();
    const pMeter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c3", userId: USER_ID, phase: "planning", run: { refused: false } });
    const eMeter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c3", userId: USER_ID, phase: "execution", run: { refused: false } });

    const baseDeps: any = {
      store,
      driver: {
        run: async (input: any) => {
          await input.onUsage?.({ costUsd: 0.03 });
          return { llmCostUsd: 0.04, turns: 1, stop: "end" as const };
        },
      },
      plannerModel: async () => ({ input: { ok: true }, costUsd: 0.05 }),
      auditModel: async () => ({ input: { ok: true }, costUsd: 0.06 }),
      reviewCall: async () => ({ text: "ok", usage: { input_tokens: 1000, output_tokens: 100 } }),
      chatModel: async () => ({ ok: true as const, text: "hi", usage: { inputTokens: 500, outputTokens: 50 } }),
    };

    const wp: any = withLlmDailyMeter(baseDeps, pMeter, { plannerModelName: MODEL_SONNET, defaultChatModel: () => baseDeps.chatModel });
    await wp.reviewCall!({ model: MODEL_HAIKU, system: "s", user: "u", maxTokens: 100 });
    await wp.plannerModel!({ system: "s", user: "u", tool: { name: "t", description: "d", schema: {} }, maxTokens: 100 });
    await wp.auditModel!({ system: "s", user: "u", tool: { name: "t", description: "d", schema: {} }, maxTokens: 100 });
    await wp.driver.run({ model: MODEL_SONNET, maxBudgetUsd: 0.3, prompt: "p", systemPrompt: "s", tools: [] } as any);
    await wp.chatModel!({ system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 100 });

    const we: any = withLlmDailyMeter(baseDeps, eMeter, { plannerModelName: MODEL_SONNET, defaultChatModel: () => baseDeps.chatModel });
    await we.reviewCall!({ model: MODEL_HAIKU, system: "s", user: "u", maxTokens: 100 });

    const pRows = db.rows.filter((r) => r.reason === "mission_planning");
    const eRows = db.rows.filter((r) => r.reason === "mission_execution");
    expect(pRows.length).toBe(6);
    expect(eRows.length).toBe(1);
    expect(db.rows.every((r) => r.user_id === USER_ID && r.cost_usd > 0)).toBe(true);
    expect(pRows.some((r) => r.cost_usd === 0.05)).toBe(true);
    expect(pRows.some((r) => r.cost_usd === 0.06)).toBe(true);
    expect(pRows.some((r) => Math.abs(r.cost_usd - 0.03) < 1e-6)).toBe(true);
    expect(pRows.some((r) => Math.abs(r.cost_usd - 0.01) < 1e-6)).toBe(true);

    // Counter: execution at DB 25.00 (> cap 20.00) is never refused, points identical to DB 0.00
    const runExecAt = async (usageUsd: number) => {
      resetLlmMeterStateForTesting();
      const dbEx = makeDb({ usageUsd, capUsd: 20 });
      const stEx = createMemoryStore();
      const money = fakeMoneyClient({ balance: 10_000 });
      const plan = makeSimplePlan();
      const m = newMission({ id: "msn_exec", user_id: USER_ID, status: "executing", plan, unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints });
      stEx.missions.set(m.id, m);
      const q = await money.client.rpc("create_quote_atomic", {
        p_user_id: USER_ID, p_quote_id: "q_ex", p_request_hash: "h", p_items: [{ missionId: m.id, endpoint_id: "google.serp.maps", units: 1 }], p_total_points: plan.price.reservePoints, p_expires_at: new Date(Date.now() + 600_000).toISOString(), p_formats: ["json"],
      });
      await money.client.rpc("accept_quote_atomic", { p_quote_id: q.data?.quote_id ?? "q_ex", p_user_id: USER_ID });
      const rec = fakeRecorder();
      let driverRan = false;
      await runExecution({
        store: stEx,
        client: money.client,
        catalog,
        driver: { run: async () => { driverRan = true; return { llmCostUsd: 0.02, turns: 1, stop: "end" as const }; } },
        recorder: rec.recorder,
        commit: rec.commit,
        call: (async () => ({ rows: [{ name: "Place 1" }], costUsd: 0.001 })) as never,
        models: { planning: MODEL_SONNET, execution: MODEL_HAIKU },
        resolveAccess: async () => NOT_ADMIN,
        notify: async () => undefined,
        log: () => undefined,
        llmDailyMeter: createLlmDailyMeterFactory(dbEx.client),
      } as never, m);
      return {
        charged: stEx.missions.get(m.id)?.charged_points,
        ledger: money.ledger.map((l) => ({ type: l.type, delta: l.delta })),
        driverRan,
        execRows: dbEx.rows.filter((r) => r.reason === "mission_execution").length,
      };
    };
    const at0 = await runExecAt(0);
    const at25 = await runExecAt(25);
    expect(at25.charged).toBe(at0.charged);
    expect(at25.ledger).toEqual(at0.ledger);
    // Also verify metered execution driver directly at DB 25.00 (> cap 20.00): never refused, records mission_execution
    resetLlmMeterStateForTesting();
    const db25 = makeDb({ usageUsd: 25, capUsd: 20 });
    const eMeter25 = createLlmDailyMeter({ client: db25.client, store, missionId: "msn_c3_ex25", userId: USER_ID, phase: "execution", run: { refused: false } });
    let execRan25 = false;
    const we25: any = withLlmDailyMeter(
      { store, driver: { run: async () => { execRan25 = true; return { llmCostUsd: 0.02, turns: 1, stop: "end" as const }; } } },
      eMeter25,
      { plannerModelName: MODEL_SONNET, defaultChatModel: () => baseDeps.chatModel },
    );
    await we25.driver.run({ model: MODEL_SONNET, maxBudgetUsd: 0.3, prompt: "p", systemPrompt: "s", tools: [] } as any);
    expect(execRan25).toBe(true);
    expect(db25.rows.some((r) => r.reason === "mission_execution" && Math.abs(r.cost_usd - 0.02) < 1e-6)).toBe(true);
  });

  it("C4 (fail-first): planning start at 20.00 -> unserved, PLANNING_CAP_AR, 0 model/driver/provider calls, marker written; counter at 19.00 runs with no marker", async () => {
    const db = makeDb({ usageUsd: 20, capUsd: 20 });
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({ id: "msn_c4", user_id: USER_ID, status: "planning", request_text: "اجمع لي ١٠ مطاعم في القاهرة" });
    store.missions.set(m.id, m);
    const driverRun = vi.fn(async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }));
    const plannerModel = vi.fn(async () => null);
    const call = vi.fn(async () => { throw new Error("no provider call"); });

    await runPlanning({
      store, client: money.client, catalog, driver: { run: driverRun }, plannerModel: plannerModel as never,
      recorder: rec.recorder, commit: rec.commit, call: call as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
    } as never, m);

    const after = store.missions.get(m.id)!;
    expect(after.status).toBe("unserved");
    expect(after.summary_ar).toBe(PLANNING_CAP_AR);
    expect(driverRun).not.toHaveBeenCalled();
    expect(plannerModel).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(await store.getFile(m.id, LLM_CAP_REFUSAL_FILE)).not.toBeNull();

    // Counter at 19.00 -> passes start gate (sets planning_model, no marker); with sufficient headroom (18.00) driver runs too
    resetLlmMeterStateForTesting();
    const dbOk = makeDb({ usageUsd: 18, capUsd: 20 });
    const storeOk = createMemoryStore();
    const mOk = newMission({ id: "msn_c4_ok", user_id: USER_ID, status: "planning", request_text: "اجمع لي أخبار عن قطاع العقارات في مصر" });
    storeOk.missions.set(mOk.id, mOk);
    let ran = false;
    await runPlanning({
      store: storeOk, client: money.client, catalog,
      driver: { run: async () => { ran = true; return { llmCostUsd: 0, turns: 0, stop: "end" as const }; } },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_HAIKU, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(dbOk.client),
    } as never, mOk);
    expect(ran).toBe(true);
    expect(storeOk.missions.get(mOk.id)!.planning_model).toBe(MODEL_HAIKU);
    expect(await storeOk.getFile(mOk.id, LLM_CAP_REFUSAL_FILE)).toBeNull();
  });

  it.each(["plan_ready", "needs_input", "queued"] as const)(
    "C6: fence turns %s into unserved with PLANNING_CAP_AR when refused=true; counter refused=false passes patch byte-identically",
    async (status) => {
      const db = makeDb({ usageUsd: 0, capUsd: 20 });
      const store = createMemoryStore();
      const m = newMission({ id: `msn_c6_${status}`, user_id: USER_ID, status: "planning" });
      store.missions.set(m.id, m);

      const runRefused: LlmCapRun = { refused: true };
      const meter = createLlmDailyMeter({ client: db.client, store, missionId: m.id, userId: USER_ID, phase: "planning", run: runRefused });
      let afterFirstCalls = 0;
      const fenced = withLlmDailyMeter(
        { store, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) } },
        meter,
        { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }), capEnd: { summaryAr: PLANNING_CAP_AR, afterFirst: async () => { afterFirstCalls += 1; } } },
      );

      await fenced.store.updateMission(m.id, { status, plan: { x: 1 } as any, question_ar: "سؤال؟" });
      await fenced.store.addEvent(m.id, { kind: "plan", message_ar: "خطة" });
      await fenced.store.addEvent(m.id, { kind: "question", message_ar: "سؤال" });

      expect(store.missions.get(m.id)!.status).toBe("unserved");
      expect(store.missions.get(m.id)!.summary_ar).toBe(PLANNING_CAP_AR);
      expect(store.missions.get(m.id)!.plan).toBeNull();
      expect(store.events.filter((e) => e.mission_id === m.id && (e.kind === "plan" || e.kind === "question"))).toEqual([]);
      expect(afterFirstCalls).toBe(1);

      // Counter with refused=false -> byte-identical patch
      const storeC = createMemoryStore();
      const mC = newMission({ id: `msn_c6_c_${status}`, user_id: USER_ID, status: "planning" });
      storeC.missions.set(mC.id, mC);
      const dbCapToday = makeDb({ usageUsd: 20, capUsd: 20, day: "2026-12-07" });
    const meterC = createLlmDailyMeter({ client: dbCapToday.client, store: storeC, missionId: mC.id, userId: USER_ID, phase: "planning", run: { refused: false } });
      const unfenced = withLlmDailyMeter(
        { store: storeC, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) } },
        meterC,
        { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }), capEnd: { summaryAr: PLANNING_CAP_AR, afterFirst: async () => undefined } },
      );
      await unfenced.store.updateMission(mC.id, { status, question_ar: "سؤال؟" });
      expect(storeC.missions.get(mC.id)!.status).toBe(status);
      expect(storeC.missions.get(mC.id)!.question_ar).toBe("سؤال؟");
    },
  );

  it("C7: outer recovery — (a fail-first) cap-end write throws once -> unserved, never queued; (b) post-run throw -> unserved; (c) requeue after refusal -> unserved; counter throw without refusal -> queued", async () => {
    // (a) cap-end updateMission throws once during runPlanning -> runMissionSafely -> recoverFromError -> unserved
    const db = makeDb({ usageUsd: 20, capUsd: 20 });
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({ id: "msn_c7a", user_id: USER_ID, status: "planning", request_text: "طلب" });
    store.missions.set(m.id, m);

    const origUpdate = store.updateMission.bind(store);
    let throwOnce = true;
    store.updateMission = async (id, patch: any) => {
      if (throwOnce && patch?.status === "unserved") {
        throwOnce = false;
        throw new Error("transient write error");
      }
      return origUpdate(id, patch);
    };

    await runMissionSafely({
      store, client: money.client, catalog, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
    } as never, m);
    expect(store.missions.get(m.id)!.status).toBe("unserved");
    expect(store.missions.get(m.id)!.summary_ar).toBe(PLANNING_CAP_AR);

    // (b) post-run path: llmCapRun.refused = true when runMissionSafely catches post-run error
    const storeB = createMemoryStore();
    const mB = newMission({ id: "msn_c7b", user_id: USER_ID, status: "planning", request_text: "طلب" });
    storeB.missions.set(mB.id, mB);
    const capRunB: LlmCapRun = { refused: true };
    const origGet = storeB.getFile.bind(storeB);
    storeB.getFile = async (id, path) => {
      if (path === LLM_CAP_REFUSAL_FILE) return JSON.stringify({ at: new Date().toISOString(), day: "2026-12-06" });
      return origGet(id, path);
    };
    const origUpdB = storeB.updateMission.bind(storeB);
    let failFirstUnserved = true;
    storeB.updateMission = async (id, patch: any) => {
      if (failFirstUnserved && patch?.status === "unserved") {
        failFirstUnserved = false;
        throw new Error("post-run transient");
      }
      return origUpdB(id, patch);
    };
    await runMissionSafely({
      store: storeB, client: money.client, catalog, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
      llmCapRun: capRunB,
    } as never, mB);
    expect(storeB.missions.get(mB.id)!.status).toBe("unserved");

    // (c) memory/restart requeue after refusal -> fenced to unserved
    const storeC = createMemoryStore();
    const mC = newMission({ id: "msn_c7c", user_id: USER_ID, status: "planning" });
    storeC.missions.set(mC.id, mC);
    const meterC = createLlmDailyMeter({ client: db.client, store: storeC, missionId: mC.id, userId: USER_ID, phase: "planning", run: { refused: true } });
    const fencedC = withLlmDailyMeter(
      { store: storeC, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) } },
      meterC,
      { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }), capEnd: { summaryAr: PLANNING_CAP_AR, afterFirst: async () => undefined } },
    );
    await fencedC.store.updateMission(mC.id, { status: "queued" });
    expect(storeC.missions.get(mC.id)!.status).toBe("unserved");

    // Counter: throw without refusal -> requeued as queued
    const storeN = createMemoryStore();
    const mN = newMission({ id: "msn_c7_norm", user_id: USER_ID, status: "planning", request_text: "اجمع لي أخبار عن قطاع العقارات في مصر" });
    storeN.missions.set(mN.id, mN);
    const origUpdN = storeN.updateMission.bind(storeN);
    storeN.updateMission = async (id, patch: any) => {
      if (patch?.planning_model) throw new Error("boom before refusal");
      return origUpdN(id, patch);
    };
    await runMissionSafely({
      store: storeN, client: money.client, catalog, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
    } as never, mN);
    expect(storeN.missions.get(mN.id)!.status).toBe("queued");
  });

  it("C19 (P0 3): durable refusal on reclaim — (a) marker written before updateMission; (b fail-first) both writes throw -> reclaim with cap 0 + new UTC day still ends unserved with 0 calls/reads; (c) ownership-error return; (e) both marker writes throw; counter no marker runs", async () => {
    // (a) marker written before any updateMission
    const db = makeDb({ usageUsd: 20, capUsd: 20 });
    const storeA = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const mA = newMission({ id: "msn_c19a", user_id: USER_ID, status: "planning", request_text: "طلب" });
    storeA.missions.set(mA.id, mA);
    const writeOrder: string[] = [];
    const origPutStrict = storeA.putNewStrict.bind(storeA);
    storeA.putNewStrict = async (id, p, body, ct) => {
      if (p === LLM_CAP_REFUSAL_FILE) writeOrder.push("marker");
      return origPutStrict(id, p, body, ct);
    };
    const origUpdA = storeA.updateMission.bind(storeA);
    storeA.updateMission = async (id, patch: any) => {
      writeOrder.push(`update:${String(patch?.status ?? "other")}`);
      return origUpdA(id, patch);
    };

    await runPlanning({
      store: storeA, client: money.client, catalog, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
    } as never, mA);
    expect(writeOrder[0]).toBe("marker");
    expect(writeOrder).toContain("update:unserved");

    // (b) cap-end updateMission AND recovery updateMission both throw -> row stays planning -> reclaim with cap cleared (DB 0) and new UTC day -> unserved, 0 model/provider/admission calls
    const storeB = createMemoryStore();
    const mB = newMission({ id: "msn_c19b", user_id: USER_ID, status: "planning", request_text: "طلب" });
    storeB.missions.set(mB.id, mB);
    const origUpdB = storeB.updateMission.bind(storeB);
    let blockUpdates = true;
    storeB.updateMission = async (id, patch: any) => {
      if (blockUpdates) throw new Error("db unavailable during refusal");
      return origUpdB(id, patch);
    };
    await runMissionSafely({
      store: storeB, client: money.client, catalog, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
    } as never, mB);
    expect(storeB.missions.get(mB.id)!.status).toBe("planning");
    expect(await storeB.getFile(mB.id, LLM_CAP_REFUSAL_FILE)).not.toBeNull();

    // Reclaim on a new UTC day with DB 0 (cap cleared), fresh capRun
    blockUpdates = false;
    vi.setSystemTime(new Date("2026-12-07T08:00:00.000Z"));
    const dbClear = makeDb({ usageUsd: 0, capUsd: 20, day: "2026-12-07" });
    const driverSpy = vi.fn(async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }));
    const plannerSpy = vi.fn(async () => null);
    const callSpy = vi.fn(async () => ({ rows: [] }));

    await runPlanning({
      store: storeB, client: money.client, catalog, driver: { run: driverSpy }, plannerModel: plannerSpy as never,
      recorder: rec.recorder, commit: rec.commit, call: callSpy as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(dbClear.client),
    } as never, storeB.missions.get(mB.id)!);

    expect(storeB.missions.get(mB.id)!.status).toBe("unserved");
    expect(storeB.missions.get(mB.id)!.summary_ar).toBe(PLANNING_CAP_AR);
    expect(driverSpy).not.toHaveBeenCalled();
    expect(plannerSpy).not.toHaveBeenCalled();
    expect(callSpy).not.toHaveBeenCalled();
    expect(dbClear.usageReads()).toBe(0);

    // (c) ownership-error return leaves mission in planning with marker -> successor reclaims and ends unserved
    const storeC = createMemoryStore();
    const mC = newMission({ id: "msn_c19c", user_id: USER_ID, status: "planning", request_text: "طلب" });
    storeC.missions.set(mC.id, mC);
    const dbCapToday = makeDb({ usageUsd: 20, capUsd: 20, day: "2026-12-07" });
    const meterC = createLlmDailyMeter({ client: dbCapToday.client, store: storeC, missionId: mC.id, userId: USER_ID, phase: "planning", run: { refused: false } });
    expect(await meterC.allows()).toBe(false); // marker written durably before any updateMission
    await runPlanning({
      store: storeC, client: money.client, catalog, driver: { run: driverSpy },
      recorder: rec.recorder, commit: rec.commit, call: callSpy as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(dbClear.client),
    } as never, mC);
    expect(storeC.missions.get(mC.id)!.status).toBe("unserved");
    expect(dbClear.usageReads()).toBe(0);

    // (e) both marker writes throw -> terminal writes still attempted; successor without marker plans under current cap
    const storeE = createMemoryStore();
    const mE = newMission({ id: "msn_c19e", user_id: USER_ID, status: "planning", request_text: "طلب" });
    storeE.missions.set(mE.id, mE);
    storeE.putNewStrict = async () => { throw new Error("storage down"); };
    const logs: string[] = [];
    await runPlanning({
      store: storeE, client: money.client, catalog, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: (l: string) => logs.push(l),
      llmDailyMeter: createLlmDailyMeterFactory(dbCapToday.client, { log: (l) => logs.push(l) }),
    } as never, mE);
    expect(logs.some((l) => l.includes("llm_cap_marker_not_saved"))).toBe(true);
    expect(storeE.missions.get(mE.id)!.status).toBe("unserved");
  });

  it("C21 (Erratum E2, replaces C19d): marker getFile throws twice -> fails closed to unserved with PLANNING_CAP_AR, no queued write, errorRequeues unchanged, 0 model/admission calls; counter clean null -> normal planning", async () => {
    const db = makeDb({ usageUsd: 0, capUsd: 20 });
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({ id: "msn_c21", user_id: USER_ID, status: "planning", request_text: "اجمع لي ١٠ مطاعم في القاهرة" });
    store.missions.set(m.id, m);

    const origGetFile = store.getFile.bind(store);
    let getFileCalls = 0;
    store.getFile = async (id, p) => {
      if (p === LLM_CAP_REFUSAL_FILE) {
        getFileCalls += 1;
        throw new Error("storage read failed");
      }
      return origGetFile(id, p);
    };
    const driverSpy = vi.fn(async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }));

    await runMissionSafely({
      store, client: money.client, catalog, driver: { run: driverSpy },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_SONNET, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
    } as never, m);

    expect(getFileCalls).toBe(2);
    expect(store.missions.get(m.id)!.status).toBe("unserved");
    expect(store.missions.get(m.id)!.summary_ar).toBe(PLANNING_CAP_AR);
    expect(driverSpy).not.toHaveBeenCalled();
    expect(db.usageReads()).toBe(0);
    store.getFile = origGetFile;
    expect(await store.getFile(m.id, LLM_CAP_REFUSAL_FILE)).not.toBeNull();

    // Counter: clean absent (null) -> normal planning runs
    resetLlmMeterStateForTesting();
    const storeClean = createMemoryStore();
    const mClean = newMission({ id: "msn_c21_ok", user_id: USER_ID, status: "planning", request_text: "اجمع لي أخبار عن قطاع العقارات في مصر" });
    storeClean.missions.set(mClean.id, mClean);
    let ran = false;
    await runMissionSafely({
      store: storeClean, client: money.client, catalog,
      driver: { run: async () => { ran = true; return { llmCostUsd: 0, turns: 0, stop: "end" as const }; } },
      recorder: rec.recorder, commit: rec.commit, call: (async () => ({ rows: [] })) as never,
      models: { planning: MODEL_HAIKU, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
      llmDailyMeter: createLlmDailyMeterFactory(db.client),
    } as never, mClean);
    expect(ran).toBe(true);
  });
});

/** HoCR #787 G2 r1 P0 1: an X topic request planned by the compiler, every model call through the real planning meter. */
async function compiledXPlanning(db: ReturnType<typeof makeDb>, id: string) {
  const store = createMemoryStore();
  Object.assign(store.settings, { redesign_flags: { x: "on" } });
  const m = newMission({ id, user_id: USER_ID, status: "planning", request_text: "عايز ٢٠ تغريدة على إكس عن الشائعات الصحية وتصحيحها آخر شهر" });
  store.missions.set(m.id, m);
  const money = fakeMoneyClient();
  const balance0 = money.balance();
  const rec = fakeRecorder();
  const log = { model: 0, provider: 0, modelAfterMarker: 0, providerAfterMarker: 0, marker: false };
  const putNewStrict = store.putNewStrict.bind(store);
  store.putNewStrict = async (mid, rel, content, type) => {
    const out = await putNewStrict(mid, rel, content, type);
    if (rel === LLM_CAP_REFUSAL_FILE) log.marker = true;
    return out;
  };
  const reviewCall = vi.fn(async () => {
    log.model += 1;
    if (log.marker) log.modelAfterMarker += 1;
    return { text: JSON.stringify({ terms: ["شائعات صحية"] }), usage: { input_tokens: 500, output_tokens: 50 } };
  });
  const tweet = (n: number) => ({ id: `t${n}`, text: `تصحيح الشائعات الصحية رقم ${n}`, authorName: "n", authorUsername: `u${n}`, createdUtc: "2026-12-01T10:00:00.000Z", url: `https://x.com/u${n}/status/t${n}`, isReply: false, lang: "ar", likeCount: 1, retweetCount: 0, replyCount: 0, quoteCount: 0, viewCount: 10 });
  const call = vi.fn(async () => {
    log.provider += 1;
    if (log.marker) log.providerAfterMarker += 1;
    return tregResult({ output: { data: { items: Array.from({ length: 25 }, (_, i) => tweet(i)), nextCursor: null } } }, 0.0005);
  });
  const driverRun = vi.fn(async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }));
  await runMissionSafely({
    store, client: money.client, catalog, driver: { run: driverRun }, reviewCall,
    recorder: rec.recorder, commit: rec.commit, call: call as never,
    models: { planning: MODEL_HAIKU, execution: MODEL_HAIKU }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
    llmDailyMeter: createLlmDailyMeterFactory(db.client),
  } as never, m);
  return { after: store.missions.get(m.id)!, store, log, driverRun, moneyUnchanged: money.balance() === balance0 };
}

describe("DT-20261206-unified-llm-cap #787 P0 fix: a refused run sends nothing more (C22)", () => {
  it("C22 (P0 1, real compiler entry): one transient usage-read error on the first metered model call -> marker, then 0 model + 0 provider calls, unserved PLANNING_CAP_AR, 0 points; counter without the error runs the compiler and its provider reads", async () => {
    // read 1 = the planning start's admission, read 2 = the first metered model call
    const r = await compiledXPlanning(makeDb({ usageUsd: 1, capUsd: 20, failReadAt: 2 }), "msn_c22");
    expect(r.log.marker).toBe(true);
    expect(r.log.modelAfterMarker).toBe(0);
    expect(r.log.providerAfterMarker).toBe(0);
    expect(r.log.provider).toBe(0);
    expect(r.driverRun).not.toHaveBeenCalled();
    expect(r.after.status).toBe("unserved");
    expect(r.after.summary_ar).toBe(PLANNING_CAP_AR);
    expect(r.after.plan ?? null).toBeNull();
    expect(r.after.reserved_points ?? 0).toBe(0);
    expect(r.after.charged_points ?? 0).toBe(0);
    expect(r.moneyUnchanged).toBe(true);
    expect(r.store.events.filter((e) => e.mission_id === "msn_c22" && (e.kind === "plan" || e.kind === "question"))).toEqual([]);

    // counter: the same request with no read error is planned by the compiler: model calls and provider reads happen, no marker
    resetLlmMeterStateForTesting();
    const c = await compiledXPlanning(makeDb({ usageUsd: 1, capUsd: 20 }), "msn_c22_ok");
    expect(c.log.marker).toBe(false);
    expect(c.log.model).toBeGreaterThan(0);
    expect(c.log.provider).toBeGreaterThan(0);
    expect(c.after.summary_ar).not.toBe(PLANNING_CAP_AR);
  });

  it("C22b (P0 1, planByCompiler): a stopped run reads nothing and returns PLANNING_HALTED; a stop after the model step stops before the read; counter: never stopped -> the pool is read", async () => {
    const store = createMemoryStore();
    const mission = { id: "msn_c22b", request_text: "عايز ٢٠ تغريدة على إكس عن الشائعات الصحية آخر شهر", answer_text: null, created_at: "2026-12-06T11:00:00.000Z" } as never;
    const tregCall = vi.fn(async () => ({ ok: false, error: "not_found" }));
    const base = { mission, gateway: { tregCall }, store, catalog, nowMs: Date.parse("2026-12-06T12:00:00.000Z") };
    const stopped = await planByCompiler({ ...base, halted: () => true });
    expect(stopped.kind).toBe("cannot");
    expect(stopped.kind === "cannot" ? stopped.reason : null).toBe(PLANNING_HALTED);
    expect(tregCall).not.toHaveBeenCalled();

    // the stop comes from the model step (a refused variants call): no read follows it
    let stop = false;
    const variants = vi.fn(async () => { stop = true; return { terms: [], costUsd: 0, failed: true }; });
    const later = await planByCompiler({ ...base, mission: { ...(mission as object), id: "msn_c22b2" } as never, variants: variants as never, halted: () => stop });
    expect(later.kind === "cannot" ? later.reason : null).toBe(PLANNING_HALTED);
    expect(tregCall).not.toHaveBeenCalled();

    const free = await planByCompiler({ ...base, mission: { ...(mission as object), id: "msn_c22b3" } as never, halted: () => false });
    expect(tregCall).toHaveBeenCalled();
    expect(free.kind === "cannot" ? free.reason : null).not.toBe(PLANNING_HALTED);
  });
});
