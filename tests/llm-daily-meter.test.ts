import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LLM_CAP_REFUSAL_FILE,
  bodiesBoundUsd,
  createLlmDailyMeter,
  llmMeterStateForTesting,
  resetLlmMeterStateForTesting,
  sdkRunEnvelopeUsd,
  withLlmDailyMeter,
  type LlmCapRun,
} from "../agent/src/llmDailyMeter";
import { jsonRequestBodies, reviewRequestBodies } from "../agent/src/review";
import { chatRequestBodies } from "../src/lib/agentMission/chatModel";
import { MODEL_HAIKU, MODEL_SONNET } from "../src/lib/agentMission/constants";
import { createMemoryStore } from "../agent/src/memoryStore";
import { PROVIDER_LIMITS_KEY, flushProviderLimitsCache } from "../src/lib/server/providerLimits";
import { resetSpendReadCacheForTesting } from "../src/functions/shared/rateLimits";
import { modelRequestBound } from "../src/lib/server/spendGate/modelBound";

/**
 * DT-20261206-unified-llm-cap (D-0494): C5, C8, C9, C10a–c, C11, C12, C17, C18.
 */
function makeMeterClient(opts: {
  initialUsd?: number;
  capUsd?: number;
  day?: string;
} = {}) {
  const day = opts.day ?? "2026-12-06";
  const rows: Array<{ id: number; cost_usd: number; created_at: string; reason?: string; model?: string; user_id?: string }> =
    opts.initialUsd && opts.initialUsd > 0
      ? [{ id: 1, cost_usd: opts.initialUsd, created_at: `${day}T01:00:00.000Z`, reason: "seed" }]
      : [];
  const capUsd = opts.capUsd ?? 20;

  let failNextInsert = false;
  /** the next N inserts COMMIT but their acknowledgement is lost (the caller sees an error) */
  let loseAcks = 0;
  let inserts = 0;
  const holdInsertQueue: Array<{ resolve: (v: { error: null } | { error: { message: string } }) => void; promise: Promise<{ error: null } | { error: { message: string } }> }> = [];
  let holdNextRead: { resolve: () => void; promise: Promise<void> } | null = null;
  let onReadStarted: (() => void) | null = null;

  const client = {
    from(table: string) {
      if (table === "settings_private") {
        let key: string | null = null;
        const chain: any = {
          select: () => chain,
          eq: (_c: string, v: string) => { key = v; return chain; },
          maybeSingle: async () => {
            if (key === PROVIDER_LIMITS_KEY) return { data: { value: { llmDailyUsd: capUsd } }, error: null };
            return { data: null, error: null };
          },
        };
        return chain;
      }
      if (table === "llm_usage") {
        let sinceIso: string | null = null;
        let gtId = 0;
        const chain: any = {
          select: () => chain,
          gte: (_c: string, v: string) => { sinceIso = v; return chain; },
          gt: (_c: string, v: number) => { gtId = v; return chain; },
          order: () => chain,
          range: () => chain,
          insert: async (row: Record<string, unknown>) => {
            inserts += 1;
            if (loseAcks > 0) {
              loseAcks -= 1;
              rows.push({ id: rows.length + 1, ...(row as any) });
              return { error: { message: "connection reset (ack lost)" } };
            }
            if (holdInsertQueue.length > 0) {
              const h = holdInsertQueue.shift()!;
              const res = await h.promise;
              if (!res.error) rows.push({ id: rows.length + 1, ...(row as any) });
              return res;
            }
            if (failNextInsert) {
              failNextInsert = false;
              return { error: { message: "insert failed" } };
            }
            rows.push({ id: rows.length + 1, ...(row as any) });
            return { error: null };
          },
          then: async (resolve: any, reject: any) => {
            try {
              const snapshot = rows.filter((r) => (!sinceIso || r.created_at >= sinceIso) && r.id > gtId).map((r) => ({ ...r }));
              if (onReadStarted) {
                const cb = onReadStarted;
                onReadStarted = null;
                cb();
              }
              if (holdNextRead) {
                const h = holdNextRead;
                holdNextRead = null;
                await h.promise;
              }
              return resolve({ data: snapshot, error: null });
            } catch (e) {
              return reject ? reject(e) : undefined;
            }
          },
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };

  return {
    client,
    rows,
    failNextInsert: () => { failNextInsert = true; },
    loseNextAcks: (n: number) => { loseAcks = n; },
    inserts: () => inserts,
    recordedUsd: () => Number(rows.reduce((a, r) => a + Number(r.cost_usd), 0).toFixed(6)),
    holdNextInsert: () => {
      let resolve!: (v: { error: null } | { error: { message: string } }) => void;
      const promise = new Promise<{ error: null } | { error: { message: string } }>((r) => { resolve = r; });
      holdInsertQueue.push({ resolve, promise });
      return resolve;
    },
    holdNextRead: () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      holdNextRead = { resolve, promise };
      let startedResolve!: () => void;
      const started = new Promise<void>((r) => { startedResolve = r; });
      onReadStarted = startedResolve;
      return { release: resolve, started };
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  delete process.env.LLM_DAILY_SPEND_CAP_USD;
  resetSpendReadCacheForTesting();
  flushProviderLimitsCache();
  resetLlmMeterStateForTesting();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("DT-20261206-unified-llm-cap: C5, C8, C9, C10a–c, C11, C12, C17, C18", () => {
  it("C5: headroom — committed 19.90, bound 0.12 refused (marker written), bound 0.05 admitted", async () => {
    const db = makeMeterClient({ initialUsd: 19.9, capUsd: 20 });
    const store = createMemoryStore();
    const run: LlmCapRun = { refused: false };
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c5", userId: "u1", phase: "planning", run });

    expect(await meter.admit(0.12)).toBeNull();
    expect(run.refused).toBe(true);
    expect(await store.getFile("msn_c5", LLM_CAP_REFUSAL_FILE)).not.toBeNull();

    const run2: LlmCapRun = { refused: false };
    const meter2 = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c5_ok", userId: "u1", phase: "planning", run: run2 });
    const tok = await meter2.admit(0.05);
    expect(tok).not.toBeNull();
    expect(run2.refused).toBe(false);
  });

  it("C8: race — (a) concurrent 0.25 call ACKs during blocked 19.70 read -> 0.20 refused (counter without call admitted); (b) two concurrent admit(0.30) at 19.50 -> exactly one admitted", async () => {
    // (a) with concurrent ACK during blocked read
    const dbA = makeMeterClient({ initialUsd: 19.7, capUsd: 20 });
    const storeA = createMemoryStore();
    const meterA = createLlmDailyMeter({ client: dbA.client, store: storeA, missionId: "msn_c8a", userId: "u1", phase: "planning", run: { refused: false } });
    const meterOther = createLlmDailyMeter({ client: dbA.client, store: storeA, missionId: "msn_c8a_other", userId: "u1", phase: "execution", run: { refused: false } });

    const readGate = dbA.holdNextRead();
    const pendingAdmit = meterA.admit(0.2);
    await readGate.started;
    await meterOther.end(null, 0.25, { model: MODEL_HAIKU });
    readGate.release();
    expect(await pendingAdmit).toBeNull();

    // (a) counter without the 0.25 call -> admitted
    resetLlmMeterStateForTesting();
    const dbCounter = makeMeterClient({ initialUsd: 19.7, capUsd: 20 });
    const meterCounter = createLlmDailyMeter({ client: dbCounter.client, store: createMemoryStore(), missionId: "msn_c8a_c", userId: "u1", phase: "planning", run: { refused: false } });
    expect(await meterCounter.admit(0.2)).not.toBeNull();

    // (b) two concurrent admit(0.30) at 19.50 -> serialized, exactly one admitted
    resetLlmMeterStateForTesting();
    const dbB = makeMeterClient({ initialUsd: 19.5, capUsd: 20 });
    const storeB = createMemoryStore();
    const m1 = createLlmDailyMeter({ client: dbB.client, store: storeB, missionId: "msn_c8b1", userId: "u1", phase: "planning", run: { refused: false } });
    const m2 = createLlmDailyMeter({ client: dbB.client, store: storeB, missionId: "msn_c8b2", userId: "u1", phase: "planning", run: { refused: false } });
    const gateB = dbB.holdNextRead();
    const p1 = m1.admit(0.3);
    const p2 = m2.admit(0.3);
    await gateB.started;
    await new Promise((r) => setTimeout(r, 0));
    gateB.release();
    const [t1, t2] = await Promise.all([p1, p2]);
    expect([t1 !== null, t2 !== null].filter(Boolean)).toHaveLength(1);

    // Concurrent admit while another admit is awaiting DB read + concurrent ACK must not wipe confirmedLog
    resetLlmMeterStateForTesting();
    const dbB2 = makeMeterClient({ initialUsd: 19.7, capUsd: 20 });
    const mB1 = createLlmDailyMeter({ client: dbB2.client, store: storeB, missionId: "msn_c8b_s1", userId: "u1", phase: "planning", run: { refused: false } });
    const mB2 = createLlmDailyMeter({ client: dbB2.client, store: storeB, missionId: "msn_c8b_s2", userId: "u1", phase: "planning", run: { refused: false } });
    const mBExec = createLlmDailyMeter({ client: dbB2.client, store: storeB, missionId: "msn_c8b_ex", userId: "u1", phase: "execution", run: { refused: false } });
    const gateB2 = dbB2.holdNextRead();
    const admit1 = mB1.admit(0.2);
    await gateB2.started;
    await mBExec.end(null, 0.25, { model: MODEL_HAIKU });
    const admit2 = mB2.admit(0.01);
    await new Promise((r) => setTimeout(r, 0));
    gateB2.release();
    expect(await admit1).toBeNull();
    await admit2;
  });

  it("C9: failed insert — 19.75 + failed 0.50 refuses next 4 admissions; retry ACKs on next record, moves to confirmedLog once, DB 20.25 still refused; counter immediate ACK leaves pending empty", async () => {
    const db = makeMeterClient({ initialUsd: 19.75, capUsd: 20 });
    const store = createMemoryStore();
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c9", userId: "u1", phase: "planning", run: { refused: false } });

    db.failNextInsert();
    await meter.end(null, 0.5, { model: MODEL_HAIKU });
    expect(llmMeterStateForTesting().failedUsd).toBeCloseTo(0.5, 6);

    for (let i = 0; i < 4; i += 1) {
      expect(await meter.admit(0.01)).toBeNull();
    }

    // Next record retries the failed 0.50 and ACKs both
    await meter.end(null, 0.01, { model: MODEL_HAIKU });
    expect(llmMeterStateForTesting().pendingUsd).toBe(0);
    expect(llmMeterStateForTesting().failedUsd).toBe(0);
    expect(db.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(20.26, 6);
    expect(await meter.admit(0.01)).toBeNull();

    // Counter: immediate ACK -> pending empty after it
    resetLlmMeterStateForTesting();
    const db2 = makeMeterClient({ initialUsd: 0, capUsd: 20 });
    const meter2 = createLlmDailyMeter({ client: db2.client, store, missionId: "msn_c9_c", userId: "u1", phase: "planning", run: { refused: false } });
    await meter2.end(null, 0.25, { model: MODEL_HAIKU });
    expect(llmMeterStateForTesting().pendingUsd).toBe(0);
    expect(llmMeterStateForTesting().failedUsd).toBe(0);
  });

  it("C10a–c: midnight — (a) SDK splits across UTC days; (b) endedAt stamps created_at; (c) yesterday pending not counted today", async () => {
    // (a) SDK 0.015 at 23:59:59.900Z + +0.015 (cum 0.030) at 00:00:00.100Z -> two rows on two days
    const db = makeMeterClient({ initialUsd: 0, capUsd: 20 });
    const store = createMemoryStore();
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c10a", userId: "u1", phase: "planning", run: { refused: false } });
    const sdk = meter.sdk(null, MODEL_SONNET);
    await sdk.observe(0.015, Date.parse("2026-12-06T23:59:59.900Z"));
    await sdk.observe(0.03, Date.parse("2026-12-07T00:00:00.100Z"));
    await sdk.finish(0.03, Date.parse("2026-12-07T00:00:00.200Z"));

    expect(db.rows).toHaveLength(2);
    expect(db.rows[0].created_at.slice(0, 10)).toBe("2026-12-06");
    expect(db.rows[0].cost_usd).toBeCloseTo(0.015, 6);
    expect(db.rows[1].created_at.slice(0, 10)).toBe("2026-12-07");
    expect(db.rows[1].cost_usd).toBeCloseTo(0.015, 6);

    // (b) call ending 23:59:59.999Z, inserted at 00:00:00.300Z -> day one
    vi.setSystemTime(new Date("2026-12-07T00:00:00.300Z"));
    await meter.end(null, 0.12, { model: MODEL_HAIKU, endedAt: Date.parse("2026-12-06T23:59:59.999Z") });
    expect(db.rows[2].created_at).toBe("2026-12-06T23:59:59.999Z");

    // (c) yesterday pending entry is not counted today
    resetLlmMeterStateForTesting();
    const dbC = makeMeterClient({ initialUsd: 19.9, capUsd: 20, day: "2026-12-07" });
    const meterC = createLlmDailyMeter({ client: dbC.client, store, missionId: "msn_c10c", userId: "u1", phase: "planning", run: { refused: false } });
    const release = dbC.holdNextInsert();
    const endP = meterC.end(null, 0.5, { model: MODEL_HAIKU, endedAt: Date.parse("2026-12-06T23:59:59.000Z") });
    expect(await meterC.admit(0.05)).not.toBeNull();
    release({ error: null });
    await endP;
  });

  it("C11: SDK precedence — max(est, final) and abnormal end uses last est", async () => {
    const db = makeMeterClient({ initialUsd: 0, capUsd: 20 });
    const store = createMemoryStore();
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c11", userId: "u1", phase: "planning", run: { refused: false } });

    const s1 = meter.sdk(null, MODEL_SONNET);
    await s1.observe(0.06, Date.parse("2026-12-06T10:00:00.000Z"));
    await s1.finish(0.052, Date.parse("2026-12-06T10:00:01.000Z"));
    expect(db.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(0.06, 6);

    db.rows.length = 0;
    const s2 = meter.sdk(null, MODEL_SONNET);
    await s2.observe(0.05, Date.parse("2026-12-06T10:01:00.000Z"));
    await s2.finish(0.07, Date.parse("2026-12-06T10:01:01.000Z"));
    expect(db.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(0.07, 6);

    db.rows.length = 0;
    const s3 = meter.sdk(null, MODEL_SONNET);
    await s3.observe(0.03, Date.parse("2026-12-06T10:02:00.000Z"));
    await s3.finish(null, Date.parse("2026-12-06T10:02:01.000Z"));
    expect(db.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(0.03, 6);

    db.rows.length = 0;
    const s4 = meter.sdk(null, MODEL_SONNET);
    await s4.observe(0.015, Date.parse("2026-12-06T10:03:00.000Z"));
    await s4.finish(0.01, Date.parse("2026-12-06T10:03:01.000Z"));
    expect(db.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(0.015, 6);
  });

  it("C12: bounds — (a–c) sum over all attempts; (d) no clamp at 32k; (e) ok:false refuses; (f) failed records bound, pre-send records 0; (g) Sonnet SDK envelope ≈ 5.60", async () => {
    const sumDirect = (bodies: Array<Record<string, unknown>>) =>
      bodies.reduce((s, b) => {
        const r = modelRequestBound(b, Buffer.byteLength(JSON.stringify(b), "utf8"), { maxOutputTokens: Number(b.max_tokens) || undefined });
        if (!r.ok) throw new Error("unexpected");
        return s + r.usd;
      }, 0);

    const jBodies = jsonRequestBodies({ model: MODEL_SONNET, system: "sys", user: "usr", tool: { name: "t", description: "d", schema: { type: "object", properties: {} } }, maxTokens: 16000 });
    expect(jBodies.length).toBe(2);
    expect(bodiesBoundUsd(jBodies)).toBeCloseTo(sumDirect(jBodies), 9);

    const rBodies = reviewRequestBodies({ model: MODEL_HAIKU, system: "sys", user: "usr", maxTokens: 32000, rows: 5, tool: { name: "pick", description: "d", schema: { type: "object", properties: {} } } });
    expect(rBodies.length).toBeGreaterThan(1);
    expect(bodiesBoundUsd(rBodies)).toBeCloseTo(sumDirect(rBodies), 9);

    const cBodies = chatRequestBodies({ system: "sys", messages: [{ role: "user", content: "hi" }], maxTokens: 500, timeoutMs: 5000 }, MODEL_HAIKU);
    expect(cBodies.length).toBe(3);
    expect(bodiesBoundUsd(cBodies)).toBeCloseTo(sumDirect(cBodies), 9);

    // (d) no clamp at 32,000
    const b32 = bodiesBoundUsd([{ model: MODEL_SONNET, messages: [{ role: "user", content: "hi" }], max_tokens: 32_000 }])!;
    const b64 = bodiesBoundUsd([{ model: MODEL_SONNET, messages: [{ role: "user", content: "hi" }], max_tokens: 64_000 }])!;
    expect(b64).toBeGreaterThan(b32);

    // (e) ok: false -> null -> refused
    expect(bodiesBoundUsd([{ model: "unknown-model-xyz", messages: [{ role: "user", content: "hi" }], max_tokens: 100 }])).toBeNull();
    const db = makeMeterClient({ initialUsd: 0, capUsd: 20 });
    const store = createMemoryStore();
    const run: LlmCapRun = { refused: false };
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c12e", userId: "u1", phase: "planning", run });
    const wrapped: any = withLlmDailyMeter(
      {
        store,
        driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" }) },
        reviewCall: async () => null,
        chatModel: async () => ({ ok: false as const, failure: "disabled_in_tests" as const }),
      },
      meter,
      { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }) },
    );
    expect(await wrapped.reviewCall!({ model: "unknown-model-xyz", system: "s", user: "u", maxTokens: 100 })).toBeNull();
    expect(run.refused).toBe(true);

    // (f) failed review call records bound; pre-send chat failure records 0
    resetLlmMeterStateForTesting();
    const dbF = makeMeterClient({ initialUsd: 0, capUsd: 50 });
    const meterF = createLlmDailyMeter({ client: dbF.client, store, missionId: "msn_c12f", userId: "u1", phase: "execution", run: { refused: false } });
    const wrappedF: any = withLlmDailyMeter(
      {
        store,
        driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" }) },
        reviewCall: async () => null,
        chatModel: async () => ({ ok: false as const, failure: "disabled_in_tests" as const }),
      },
      meterF,
      { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }) },
    );
    await wrappedF.reviewCall!({ model: MODEL_HAIKU, system: "s", user: "u", maxTokens: 200 });
    const expectedReviewBound = bodiesBoundUsd(reviewRequestBodies({ model: MODEL_HAIKU, system: "s", user: "u", maxTokens: 200 }))!;
    expect(dbF.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(expectedReviewBound, 5);

    const beforeChat = dbF.rows.length;
    await wrappedF.chatModel!({ system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 200 });
    expect(dbF.rows.length).toBe(beforeChat);

    // (g) Sonnet planning SDK bound ≈ 5.60
    expect(sdkRunEnvelopeUsd({ model: MODEL_SONNET, maxBudgetUsd: 0.3 })).toBeCloseTo(5.6, 2);
  });

  it("C17 (P0 1): pending insert counts during deferred insert, moves to confirmedLog on ACK, pruned on next read; SDK delta counts immediately in pending", async () => {
    const db = makeMeterClient({ initialUsd: 19.7, capUsd: 20 });
    const store = createMemoryStore();
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c17", userId: "u1", phase: "planning", run: { refused: false } });

    const tok = await meter.admit(0.25);
    expect(tok).not.toBeNull();
    const release = db.holdNextInsert();
    const endPromise = meter.end(tok, 0.25, { model: MODEL_HAIKU });

    // In-flight left, pending holds 0.25 -> 19.70 + 0.25 + 0.20 = 20.15 >= 20 -> refused
    expect(llmMeterStateForTesting().inFlightUsd).toBe(0);
    expect(llmMeterStateForTesting().pendingUsd).toBeCloseTo(0.25, 6);
    expect(await meter.admit(0.2)).toBeNull();

    // Release insert -> pending empty, confirmedLog has 1
    release({ error: null });
    await endPromise;
    expect(llmMeterStateForTesting().pendingUsd).toBe(0);
    expect(llmMeterStateForTesting().confirmedLog).toBe(1);

    // Next read sees DB 19.95, prunes confirmedLog -> admit(0.04) = 19.99 < 20 -> admitted (on another run: the refused one is latched, #787 P0 1)
    const meterNext = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c17_next", userId: "u1", phase: "planning", run: { refused: false } });
    expect(await meterNext.admit(0.04)).not.toBeNull();
    expect(llmMeterStateForTesting().confirmedLog).toBe(0);

    // Counter (SDK form): observed 0.015 (< 0.02, unflushed) counts in pending immediately
    resetLlmMeterStateForTesting();
    const dbSdk = makeMeterClient({ initialUsd: 19.7, capUsd: 20 });
    const meterSdk = createLlmDailyMeter({ client: dbSdk.client, store, missionId: "msn_c17_sdk", userId: "u1", phase: "planning", run: { refused: false } });
    const sdk = meterSdk.sdk(null, MODEL_SONNET);
    await sdk.observe(0.015);
    expect(llmMeterStateForTesting().pendingUsd).toBeCloseTo(0.015, 6);
    expect(await meterSdk.admit(0.29)).toBeNull();
  });

  it("C18 (P0 2 + Erratum E1): held SDK envelope ($5.60) at DB 14.30 refuses 0.20; S=4 slots & second process B", async () => {
    // E1: held planning SDK envelope ($5.60) at DB 14.30 -> A's admit(0.20) refused; counter with no run -> admitted
    const dbE1 = makeMeterClient({ initialUsd: 14.3, capUsd: 20 });
    const storeE1 = createMemoryStore();
    const meterE1 = createLlmDailyMeter({ client: dbE1.client, store: storeE1, missionId: "msn_c18_e1", userId: "u1", phase: "planning", run: { refused: false } });
    let resolveRun!: () => void;
    const runGate = new Promise<void>((r) => { resolveRun = r; });
    const wrapped: any = withLlmDailyMeter(
      {
        store: storeE1,
        driver: {
          run: async () => {
            await runGate;
            return { llmCostUsd: 0.1, turns: 1, stop: "end" as const };
          },
        },
      },
      meterE1,
      { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }) },
    );
    const sdkP = wrapped.driver.run({ model: MODEL_SONNET, maxBudgetUsd: 0.3, prompt: "p", systemPrompt: "s", tools: [] } as any);
    // Give admit() inside meteredDriver a tick to acquire inFlight
    await new Promise((r) => setTimeout(r, 0));
    expect(llmMeterStateForTesting().inFlightUsd).toBeCloseTo(5.6, 2);
    expect(await meterE1.admit(0.2)).toBeNull();
    resolveRun();
    await sdkP;

    resetLlmMeterStateForTesting();
    const meterNoRun = createLlmDailyMeter({ client: makeMeterClient({ initialUsd: 14.3, capUsd: 20 }).client, store: storeE1, missionId: "msn_c18_no_run", userId: "u1", phase: "planning", run: { refused: false } });
    expect(await meterNoRun.admit(0.2)).not.toBeNull();

    // S = 4 slots in process A, each holding 0.125 pending -> 0.50; separate process B reads DB 19.50
    resetLlmMeterStateForTesting();
    const sharedDb = makeMeterClient({ initialUsd: 19.5, capUsd: 20 });
    const meterA = createLlmDailyMeter({ client: sharedDb.client, store: storeE1, missionId: "msn_c18_a", userId: "u1", phase: "planning", run: { refused: false } });
    const releases: Array<(v: { error: null } | { error: { message: string } }) => void> = [];
    const endPs: Promise<void>[] = [];
    for (let i = 0; i < 4; i += 1) {
      releases.push(sharedDb.holdNextInsert());
      endPs.push(meterA.end(null, 0.125, { model: MODEL_HAIKU }));
    }
    // (a) A's own admit(0.20) -> refused (19.50 + 0.50 + 0.20)
    expect(await meterA.admit(0.2)).toBeNull();

    // (b) Separate process B (fresh module instance) reads DB 19.50 -> admits 0.20; hidden exposure = 0.50
    vi.resetModules();
    const modB = await import("../agent/src/llmDailyMeter");
    const meterB = modB.createLlmDailyMeter({ client: sharedDb.client, store: storeE1, missionId: "msn_c18_b", userId: "u1", phase: "planning", run: { refused: false } });
    expect(await meterB.admit(0.2)).not.toBeNull();
    const hiddenExposure = 0.5;
    const maxSingleUnit = sdkRunEnvelopeUsd({ model: MODEL_SONNET, maxBudgetUsd: 0.3 });
    expect(hiddenExposure).toBeLessThanOrEqual(4 * maxSingleUnit);

    // (c) A crashes (inserts fail/dropped) -> DB stays 19.50 while 20.00 was spent (lost = 0.50 <= 4 * U)
    for (const rel of releases) rel({ error: { message: "process crashed" } });
    await Promise.all(endPs);
    expect(sharedDb.rows.reduce((s, r) => s + r.cost_usd, 0)).toBeCloseTo(19.5, 6);

    // (d) Failed 0.30 insert in A is hidden from B until A's retry ACKs, after which B refuses
    resetLlmMeterStateForTesting();
    const dbD = makeMeterClient({ initialUsd: 19.5, capUsd: 20 });
    const meterAD = createLlmDailyMeter({ client: dbD.client, store: storeE1, missionId: "msn_c18_ad", userId: "u1", phase: "planning", run: { refused: false } });
    const meterBD = modB.createLlmDailyMeter({ client: dbD.client, store: storeE1, missionId: "msn_c18_bd", userId: "u1", phase: "planning", run: { refused: false } });
    dbD.failNextInsert();
    await meterAD.end(null, 0.3, { model: MODEL_HAIKU });
    const tBD = await meterBD.admit(0.25); // B sees 19.50 + 0.20 (from earlier B inFlight) + 0.25 = 19.95 < 20
    expect(tBD).not.toBeNull();
    await meterBD.end(tBD, 0, { model: MODEL_HAIKU });
    await meterAD.end(null, 0.01, { model: MODEL_HAIKU }); // retries 0.30 -> DB 19.81
    expect(await meterBD.admit(0.25)).toBeNull(); // 19.81 + 0.25 >= 20 -> refused

    // Counter: S = 1 -> A holds at most one unit (0.125)
    resetLlmMeterStateForTesting();
    const dbS1 = makeMeterClient({ initialUsd: 19.5, capUsd: 20 });
    const meterS1 = createLlmDailyMeter({ client: dbS1.client, store: storeE1, missionId: "msn_c18_s1", userId: "u1", phase: "planning", run: { refused: false } });
    const relS1 = dbS1.holdNextInsert();
    const endS1 = meterS1.end(null, 0.125, { model: MODEL_HAIKU });
    expect(llmMeterStateForTesting().pendingUsd).toBeCloseTo(0.125, 6);
    relS1({ error: null });
    await endS1;
  });
});

describe("DT-20261206-unified-llm-cap #787 P0 fix: the refusal latch (C23) and one retry per usage row (C24)", () => {
  it("C23 (P0 1): refuse 0.12 at 19.90, then 0.05 on the SAME run is denied (no read, no second marker), also after a read recovers; counter: a different run the same day is admitted 0.05", async () => {
    const db = makeMeterClient({ initialUsd: 19.9, capUsd: 20 });
    const store = createMemoryStore();
    const run: LlmCapRun = { refused: false };
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c23", userId: "u1", phase: "planning", run });
    expect(await meter.admit(0.12)).toBeNull();
    expect(run.refused).toBe(true);
    expect(await meter.admit(0.05)).toBeNull();
    expect(await meter.admit(0)).toBeNull();
    expect(await meter.allows()).toBe(false);
    // the day's total drops far below the cap (a recovered read): the refused run still sends nothing
    db.rows.splice(0, db.rows.length);
    expect(await meter.admit(0.01)).toBeNull();
    expect(llmMeterStateForTesting().inFlightUsd).toBe(0);

    // counter: another run on the same day (19.90 again) is not latched; it is judged on the real total only
    db.rows.push({ id: 1, cost_usd: 19.9, created_at: "2026-12-06T01:00:00.000Z", reason: "seed" });
    const other: LlmCapRun = { refused: false };
    const meterOther = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c23_other", userId: "u1", phase: "planning", run: other });
    expect(await meterOther.admit(0.05)).not.toBeNull();
    expect(other.refused).toBe(false);
    // and a wrapped planning model call of the refused run is never sent
    const inner = vi.fn(async (_input: unknown) => ({ text: "x", usage: { input_tokens: 10, output_tokens: 10 } }));
    const wrapped = withLlmDailyMeter({ store, driver: { run: async () => ({ llmCostUsd: 0, turns: 0, stop: "end" as const }) }, reviewCall: inner }, meter, { plannerModelName: MODEL_SONNET, defaultChatModel: () => async () => ({ ok: false, failure: "disabled" }) });
    expect(await wrapped.reviewCall!({ model: MODEL_HAIKU, system: "s", user: "u", maxTokens: 10 })).toBeNull();
    expect(inner).not.toHaveBeenCalled();
  });

  it("C24 (P0 2): commits with 2+ lost acks -> a row is inserted at most twice; HoCR seed 19.45 + 0.20/0.02/0.02 -> recorded 19.89 (not 20.09), local admission still counts the unresolved 0.20", async () => {
    const db = makeMeterClient({ initialUsd: 19.45, capUsd: 20 });
    const store = createMemoryStore();
    const meter = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c24", userId: "u1", phase: "execution", run: { refused: false } });
    db.loseNextAcks(5);
    await meter.end(null, 0.2, { model: MODEL_HAIKU });
    db.loseNextAcks(1); // the 0.20 retry commits and loses its ack again
    await meter.end(null, 0.02, { model: MODEL_HAIKU });
    await meter.end(null, 0.02, { model: MODEL_HAIKU });
    expect(db.rows.filter((r) => Number(r.cost_usd) === 0.2).length).toBe(2);
    expect(db.recordedUsd()).toBe(19.89);
    // the 0.20 left the retry queue but is still counted here
    expect(llmMeterStateForTesting().retryQueue).toBe(0);
    expect(llmMeterStateForTesting().failedUsd).toBeCloseTo(0.2, 6);
    // more records never replay it
    await meter.end(null, 0.01, { model: MODEL_HAIKU });
    expect(db.rows.filter((r) => Number(r.cost_usd) === 0.2).length).toBe(2);
    // admission counts at least the real spend 19.69 + 0.01: DB 19.90 + unresolved 0.20 -> a 0.05 call is refused
    const planning = createLlmDailyMeter({ client: db.client, store, missionId: "msn_c24_p", userId: "u1", phase: "planning", run: { refused: false } });
    expect(await planning.admit(0.05)).toBeNull();
  });

  it("C24 counters: clean ack -> one insert; one real failure then success -> one stored row; an unresolved row still counts locally after it leaves the retry queue", async () => {
    const clean = makeMeterClient({ initialUsd: 10, capUsd: 20 });
    const m1 = createLlmDailyMeter({ client: clean.client, store: createMemoryStore(), missionId: "msn_c24_c1", userId: "u1", phase: "execution", run: { refused: false } });
    await m1.end(null, 0.2, { model: MODEL_HAIKU });
    expect(clean.inserts()).toBe(1);
    expect(clean.rows.length).toBe(2);

    resetLlmMeterStateForTesting();
    const once = makeMeterClient({ initialUsd: 10, capUsd: 20 });
    const m2 = createLlmDailyMeter({ client: once.client, store: createMemoryStore(), missionId: "msn_c24_c2", userId: "u1", phase: "execution", run: { refused: false } });
    once.failNextInsert();
    await m2.end(null, 0.2, { model: MODEL_HAIKU });
    await m2.end(null, 0.03, { model: MODEL_HAIKU });
    expect(once.rows.filter((r) => Number(r.cost_usd) === 0.2).length).toBe(1);
    expect(llmMeterStateForTesting().failedUsd).toBe(0);

    // two real failures (nothing committed): out of the retry queue, never in the DB, still counted for admission
    resetLlmMeterStateForTesting();
    const lost = makeMeterClient({ initialUsd: 19.45, capUsd: 20 });
    const store = createMemoryStore();
    const m3 = createLlmDailyMeter({ client: lost.client, store, missionId: "msn_c24_c3", userId: "u1", phase: "execution", run: { refused: false } });
    lost.failNextInsert();
    await m3.end(null, 0.2, { model: MODEL_HAIKU });
    lost.failNextInsert();
    await m3.end(null, 0.0, { model: MODEL_HAIKU }); // a zero-cost end writes nothing and retries nothing
    expect(llmMeterStateForTesting().retryQueue).toBe(1);
    lost.failNextInsert();
    await m3.end(null, 0.01, { model: MODEL_HAIKU }); // the retry of 0.20 fails: no try left
    expect(llmMeterStateForTesting().retryQueue).toBe(0);
    expect(lost.rows.filter((r) => Number(r.cost_usd) === 0.2).length).toBe(0);
    expect(llmMeterStateForTesting().failedUsd).toBeCloseTo(0.2, 6);
    const p = createLlmDailyMeter({ client: lost.client, store, missionId: "msn_c24_c3p", userId: "u1", phase: "planning", run: { refused: false } });
    // DB 19.46 + unresolved 0.20 + 0.40 >= 20 -> refused; without the local amount it would pass (19.86)
    expect(await p.admit(0.4)).toBeNull();
    expect(await createLlmDailyMeter({ client: lost.client, store, missionId: "msn_c24_c3q", userId: "u1", phase: "planning", run: { refused: false } }).admit(0.3)).not.toBeNull();
  });
});
