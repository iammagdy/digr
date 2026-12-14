import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261213-trial-points PR-C4b (PLAN §C3-§C4, SPLIT row C4, C4-PLAN-NOTES items 1-2; test 10): THE CONTINUATION OF A TRIAL SAMPLE.
 * The worker plans the continuation by code from the SQL marker (no model), the sample's delivered items are excluded, a bad marker ends honestly, a sample pin
 * never carries a marker, and the customer's «continue» action maps every SQL answer. Synthetic stages, fake SQL answers; no provider, no model, no money.
 * The names in [brackets] are the invariants the mutants (GATES: S2 dup_rows, W1 model_calls, W2 invalid_marker_served, marker_identical, H6 pin_marker_refused) are matched on.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
vi.stubEnv("JOB_MAX_POINTS_CAP", "");

const state = vi.hoisted(() => ({ client: null as any, viewer: null as any }));
vi.mock("../src/lib/supabase/server", () => ({ createServerSideClient: vi.fn(async () => ({})), createAdminClient: vi.fn(() => state.client) }));
vi.mock("../src/lib/server/missionViewer", async (orig) => {
  const real = await orig<typeof import("../src/lib/server/missionViewer")>();
  return { ...real, resolveMissionViewer: vi.fn(async () => ({ ok: true, viewer: state.viewer })) };
});
vi.mock("../src/lib/agentMission/customerActions", async (orig) => {
  const real = await orig<typeof import("../src/lib/agentMission/customerActions")>();
  return { ...real, loadCustomerMission: vi.fn(async () => ({ ok: true, status: "completed", requestText: "طلب تجريبي", view: {} })) };
});
vi.mock("../src/lib/agentMission/methodology/missions", () => ({ methodologyMissionById: vi.fn(async () => null) }));
vi.mock("../src/lib/agentMission/stage2/askEditAction", async (orig) => {
  const real = await orig<typeof import("../src/lib/agentMission/stage2/askEditAction")>();
  return { ...real, stage2FlagForMission: vi.fn(async () => false) };
});

import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runMissionSafely, type RunnerDeps } from "../agent/src/runMission";
import { CONTINUATION_UNSERVED_AR, continuationIdOf } from "../agent/src/sampleContinuation";
import { loadApprovedPriorDelivery } from "../agent/src/priorDelivery";
import { chargeForDelivered, priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { PRIOR_DELIVERY_PATH, sampleProofOf } from "../src/lib/agentMission/priorDelivery";
import { CONTINUATION_CARD_AR, CONTINUE_NOTHING_LEFT_AR, CONTINUE_NOT_ELIGIBLE_AR, CONTINUE_NO_TOPUP_AR, CONTINUE_UNAVAILABLE_AR, continuationIdsOf, continueSampleForCustomer, sampleContinuationStatusFor } from "../src/lib/agentMission/sampleContinuation";
import { TRIAL_SAMPLE_PROOF_MISSING_AR } from "../src/lib/trialText";
import { GET as missionGet, POST as missionPost } from "../src/app/api/missions/[id]/route";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";

const OTHER_USER = "00000000-0000-0000-0000-0000000000bb";
const SRC = "msn_sample0001";
const JOB = "job_sample0001";
const F = 40;
const S = 12;
const stage = (rows: number) => ({
  key: "places", parent_key: null, title_ar: "الأماكن", endpoint_id: "synthetic.places", planned_rows: rows, expected_rows: rows, measured_cost_per_row_usd: 0.0195,
  deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [],
}) as any;

/** The source card at F rows, its sample at S rows pinned to the full card's terms, the rows the sample delivered and its marker (the SQL's shape and order). */
function sampleWorld() {
  const stages = [stage(F)];
  const base = { summary_ar: "خطة تجريبية.", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
  const full = repriceStoredPlan(base);
  const pin = { kind: "sample" as const, full_rows: F, full_price_points: full.maxChargePoints, unit_points: full.unitPricePoints };
  const edited = applyPlanEdits(base, { count: S });
  if (!edited.ok) throw new Error("fixture: the count edit refused");
  const sample = { ...edited.plan, price_pin: pin } as PricedPlan;
  sample.price = repriceStoredPlan(sample);
  const delivered = Array.from({ length: S }, (_, i) => ({ id: `place${i}`, url: `https://places.example.test/p/${i}`, text: `مكان ${i}` }));
  const proof = sampleProofOf(delivered)!;
  const charged = chargeForDelivered(S, pin.unit_points);
  const marker = {
    of: SRC, rows: F - S, unit_points: pin.unit_points, full_price_points: pin.full_price_points, prior_rows: S, prior_charged: charged,
    remainder_points: pin.full_price_points - charged, proof_sha: proof.sample_keys_sha,
  };
  return { base, full, pin, sample, delivered, proof, marker };
}

interface EngineOptions {
  marker?: Record<string, unknown>;
  missionId?: string;
  planExtra?: Record<string, unknown>;
  source?: Record<string, unknown>;
  sourcePlan?: (p: PricedPlan) => PricedPlan;
  terms?: (t: Record<string, unknown>) => Record<string, unknown> | "error";
  receipt?: (r: { job_id: string; binding: { sample_keys: string[][]; sample_keys_sha: string }; billable_units: number }) => unknown;
}

/** ONE claimed planning run of the continuation, offline: the SQL's sample_terms and the receipt are fakes of the C1/C3 answers; every model, driver and provider call is counted. */
async function runContinuation(o: EngineOptions = {}) {
  vi.stubEnv("LLM_PROVIDER", "");
  vi.stubEnv("LLM_ENABLED", "");
  vi.stubEnv("LLM_LIVE", "");
  const w = sampleWorld();
  const marker = o.marker ?? w.marker;
  const store = createMemoryStore();
  const source = newMission({ id: SRC, user_id: USER_ID, status: "completed", request_text: "طلب تجريبي", plan: o.sourcePlan ? o.sourcePlan(w.sample) : w.sample, job_id: JOB, ...(o.source ?? {}) } as never);
  store.missions.set(source.id, source);
  const id = o.missionId ?? continuationIdOf(SRC);
  const plan = { sampleContinuation: marker, ...(o.planExtra ?? {}) };
  const m = newMission({ id, user_id: USER_ID, status: "planning", request_text: "طلب تجريبي", plan } as never);
  store.missions.set(m.id, m);
  const before = JSON.stringify(m.plan);
  const sql: Array<{ fn: string; args: unknown }> = [];
  const { of: _of, ...rest } = w.marker;
  const terms = o.terms ? o.terms({ complete: true, user_id: USER_ID, at: "2026-12-13T10:00:00.000Z", ...rest }) : { complete: true, user_id: USER_ID, at: "2026-12-13T10:00:00.000Z", ...rest };
  const receipt = { job_id: JOB, binding: { sample_keys: w.proof.sample_keys, sample_keys_sha: w.proof.sample_keys_sha }, billable_units: S };
  const client = {
    rpc: async (fn: string, args: unknown) => {
      sql.push({ fn, args });
      if (fn === "sample_terms") return terms === "error" ? { data: null, error: { message: "down" } } : { data: terms, error: null };
      return { data: null, error: { message: `unexpected ${fn}` } };
    },
    from: (table: string) => {
      sql.push({ fn: `from:${table}`, args: null });
      const q: any = { select: () => q, eq: (k: string, v: unknown) => { sql.push({ fn: `eq:${k}`, args: v }); return q; }, maybeSingle: async () => ({ data: o.receipt ? o.receipt(receipt) : receipt, error: null }) };
      return q;
    },
  };
  const models: string[] = [];
  const rec = fakeRecorder();
  const logs: string[] = [];
  const deps = {
    store, client, catalog: null, recorder: rec.recorder, commit: rec.commit,
    driver: { run: async () => { models.push("driver"); return { llmCostUsd: 0, turns: 1, stop: "end" }; } },
    call: async () => { models.push("provider"); throw new Error("no provider in this test"); },
    plannerModel: async () => { models.push("planner"); throw new Error("no model in this test"); },
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
    resolveAccess: async () => { models.push("access"); return NOT_ADMIN; },
    notify: async () => undefined,
    log: (line: string) => { logs.push(line); },
  } as unknown as RunnerDeps;
  await runMissionSafely(deps, m);
  vi.unstubAllEnvs();
  vi.stubEnv("JOB_MAX_POINTS_CAP", "");
  const after = store.missions.get(id)!;
  return { ...w, marker, store, sql, models, logs, before, mission: after, events: store.events.filter((e) => e.mission_id === id) };
}

afterEach(() => { vi.restoreAllMocks(); state.client = null; state.viewer = null; });

describe("PR-C4b the continuation is planned by code (test 10)", () => {
  it("a valid marker: plan_ready at R = F − S rows, the sample's unit, hold = the remainder; the marker kept exactly; 0 model calls [marker_identical] [model_calls]", async () => {
    const r = await runContinuation();
    expect(r.mission.status).toBe("plan_ready");
    const plan = r.mission.plan as PricedPlan;
    // the SQL marker is published exactly as the SQL wrote it (the trigger refuses any other): same keys, same values, same bytes
    expect(plan.sampleContinuation).toStrictEqual(r.marker);
    expect(JSON.stringify(plan.sampleContinuation)).toBe(r.before.slice('{"sampleContinuation":'.length, -1));
    expect(plan.price_pin).toStrictEqual({ kind: "continuation", ...r.marker });
    expect(plan.stages).toHaveLength(1);
    expect(plan.stages[0].planned_rows).toBe(F - S);
    expect(plan.price.deliveredRows).toBe(F - S);
    expect(plan.price.unitPricePoints).toBe(r.pin.unit_points);
    expect(plan.price.reservePoints).toBe(r.marker.remainder_points);
    expect(plan.price.maxChargePoints).toBe(r.marker.remainder_points);
    expect(plan.price.overCap).toBeFalsy();
    // sample + continuation never above the full card's price
    expect((r.marker.prior_charged as number) + plan.price.maxChargePoints).toBeLessThanOrEqual(r.pin.full_price_points);
    // the stored plan is the price the approval recomputes (approveMission's own check)
    const again = repriceStoredPlan(plan);
    expect([again.unitPricePoints, again.reservePoints, again.deliveredRows, again.overCap]).toEqual([plan.price.unitPricePoints, plan.price.reservePoints, plan.price.deliveredRows, false]);
    expect(r.mission.unit_price_points).toBe(r.pin.unit_points);
    expect(r.mission.reserved_points).toBe(r.marker.remainder_points);
    expect(r.mission.plan_public).toBeTruthy();
    expect(r.events.map((e) => e.kind)).toEqual(["plan"]);
    // the SQL was asked about THIS sample: its pin and its job
    expect(r.sql.find((c) => c.fn === "sample_terms")?.args).toStrictEqual({ p_pin: r.pin, p_job_id: JOB });
    expect(r.sql.filter((c) => c.fn === "eq:job_id").map((c) => c.args)).toEqual([JOB]);
    // no model, no driver, no provider, not even the access read of the planner
    expect(r.models).toEqual([]);
  });

  it("the sample's delivered items are excluded: the prior-delivery file loads with its digest and matches each sample row, and no new row [dup_rows]", async () => {
    const r = await runContinuation();
    const plan = r.mission.plan as PricedPlan;
    expect(plan.prior_delivery).toMatchObject({ missions: 1, items: S });
    const matcher = await loadApprovedPriorDelivery(r.store, r.mission.id, plan.prior_delivery!);
    expect(matcher).not.toBeNull();
    for (const row of r.delivered) expect(matcher!(row)).toBe(true);
    // the same item under its link only, or its id only, is the same item
    expect(matcher!({ url: r.delivered[3].url })).toBe(true);
    expect(matcher!({ id: r.delivered[5].id })).toBe(true);
    const fresh = Array.from({ length: F - S }, (_, i) => ({ id: `new${i}`, url: `https://places.example.test/p/new${i}` }));
    expect(fresh.filter((row) => matcher!(row))).toEqual([]);
    expect(r.store.files.has(`${r.mission.id}/${PRIOR_DELIVERY_PATH}`)).toBe(true);
  });

  const w0 = sampleWorld();
  const BAD: Array<[string, EngineOptions]> = [
    ["an extra marker field", { marker: { ...w0.marker, at: "x" } }],
    ["a missing marker field", { marker: (({ proof_sha: _p, ...m }) => m)(w0.marker) }],
    ["remainder ≠ P − C", { marker: { ...w0.marker, remainder_points: w0.marker.remainder_points + 1 } }],
    ["a fractional row count", { marker: { ...w0.marker, rows: 27.5 } }],
    ["a plan with more than the marker", { planExtra: { stages: [] } }],
    ["another id than the SQL's", { missionId: "msn_notthehash0001" }],
    ["a source of another customer", { source: { user_id: OTHER_USER } }],
    ["a source still running", { source: { status: "executing" } }],
    ["a source without its job", { source: { job_id: null } }],
    ["a source without a sample pin", { sourcePlan: (p) => (({ price_pin: _x, ...rest }) => rest as PricedPlan)(p) }],
    ["a source that excluded earlier deliveries", { sourcePlan: (p) => ({ ...p, prior_delivery: { digest: "d", missions: 1, items: 1 } }) }],
    ["the SQL terms differ (prior charge)", { terms: (t) => ({ ...t, prior_charged: Number(t.prior_charged) + 1 }) }],
    ["the SQL terms of another customer", { terms: (t) => ({ ...t, user_id: OTHER_USER }) }],
    ["the SQL terms not complete", { terms: (t) => ({ ...t, complete: false }) }],
    ["the SQL terms fail", { terms: () => "error" }],
    ["a receipt whose keys hash elsewhere", { receipt: (r) => ({ ...r, binding: { ...r.binding, sample_keys: [["id:other"], ...r.binding.sample_keys.slice(1)] } }) }],
    ["a receipt with another sha", { receipt: (r) => ({ ...r, binding: { ...r.binding, sample_keys_sha: "0".repeat(64) } }) }],
    ["a receipt with another billable count", { receipt: (r) => ({ ...r, billable_units: S - 1 }) }],
    ["no receipt", { receipt: () => null }],
  ];
  it.each(BAD)("%s: the honest end (unserved, nothing held, the marker kept), 0 model calls [invalid_marker_served]", async (_name, o) => {
    const r = await runContinuation(o);
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.summary_ar).toBe(CONTINUATION_UNSERVED_AR);
    expect(JSON.stringify(r.mission.plan)).toBe(r.before);
    expect(r.mission.reserved_points ?? 0).toBe(0);
    expect(r.events.map((e) => e.kind)).toEqual(["result"]);
    expect([...r.store.files.keys()].filter((k) => k.startsWith(`${r.mission.id}/`))).toEqual([]);
    expect(r.models).toEqual([]);
    expect(r.logs.some((l) => l.startsWith(`sample_continuation_refused ${r.mission.id} `))).toBe(true);
  });

  it("a mission without a marker is planned as today (the planner runs)", async () => {
    const store = createMemoryStore();
    const m = newMission({ id: "msn_plain0001", user_id: USER_ID, status: "planning", request_text: "طلب" } as never);
    store.missions.set(m.id, m);
    const seen: string[] = [];
    const deps = { store, client: {}, catalog: null, driver: { run: async () => { seen.push("driver"); return {}; } }, call: async () => { seen.push("provider"); }, plannerModel: async () => { seen.push("planner"); throw new Error("x"); }, models: { planning: "m", execution: "m" }, resolveAccess: async () => { seen.push("access"); return NOT_ADMIN; }, notify: async () => undefined, log: () => undefined, ...fakeRecorder() } as unknown as RunnerDeps;
    await runMissionSafely(deps, m).catch(() => undefined);
    // the planning path of today was entered (its first read), not the continuation's
    expect(seen.length).toBeGreaterThan(0);
    expect(store.missions.get(m.id)!.summary_ar).not.toBe(CONTINUATION_UNSERVED_AR);
  });
});

describe("PR-C4b a sample pin never carries a marker (C4-PLAN-NOTES item 2)", () => {
  it("a sample-pinned plan with a continuation marker is refused: overCap, and the approval refuses before any RPC [pin_marker_refused]", async () => {
    const w = sampleWorld();
    const mixed = { ...w.sample, sampleContinuation: w.marker } as PricedPlan;
    expect(repriceStoredPlan(mixed).overCap).toBe(true);
    // the same plan without the marker is a valid sample (the refusal is the marker's)
    expect(repriceStoredPlan(w.sample).overCap).toBeFalsy();
    const rpcs: string[] = [];
    const client = { rpc: async (fn: string) => { rpcs.push(fn); return { data: null, error: { message: "no" } }; }, from: () => { rpcs.push("from"); throw new Error("no table read expected"); } };
    const r = await approveMission(client, { id: SRC, user_id: USER_ID, plan: mixed });
    // refused as a price nobody may hold (the stored sample price is no longer the recomputed one): plan_changed, before any RPC
    expect(r).toMatchObject({ ok: false, code: "plan_changed" });
    expect(rpcs).toEqual([]);
  });
});

/** The customer's side: continue_sample_atomic's answer, the source card's conversation and the card table (upsert by id, ignoring duplicates). */
function webClient(o: { answer?: unknown; rpcError?: boolean; rpcThrows?: boolean; conversation?: string | null; failUpserts?: number; mission?: Record<string, unknown> | null; status?: unknown } = {}) {
  const rpcs: Array<{ fn: string; args: any }> = [];
  const cards = new Map<string, any>();
  const upserts: any[] = [];
  let failures = o.failUpserts ?? 0;
  const client = {
    rpc: async (fn: string, args: any) => {
      rpcs.push({ fn, args });
      if (fn === "trial_account") return { data: false, error: null };
      if (o.rpcThrows) throw new Error("network");
      if (o.rpcError) return { data: null, error: { message: "down" } };
      if (fn === "continue_sample_atomic") return { data: o.answer, error: null };
      if (fn === "sample_continuation_status") return { data: o.status, error: null };
      return { data: null, error: { message: `unexpected ${fn}` } };
    },
    from: (table: string) => {
      const q: any = {
        select: () => q, eq: () => q, order: () => q,
        limit: async () => ({ data: o.conversation === null ? [] : [{ conversation_id: o.conversation ?? "conv_0001", created_at: "2026-12-13T10:00:00.000Z" }], error: null }),
        maybeSingle: async () => ({ data: table === "missions" ? (o.mission === undefined ? null : o.mission) : null, error: null }),
        upsert: async (row: any, opts: any) => {
          upserts.push({ table, row, opts });
          if (failures > 0) { failures -= 1; return { error: { message: "write failed" } }; }
          if (!(opts?.ignoreDuplicates && cards.has(row.id))) cards.set(row.id, row);
          return { error: null };
        },
      };
      return q;
    },
  };
  return { client, rpcs, cards, upserts };
}

describe("PR-C4b the customer continues a sample", () => {
  const ids = continuationIdsOf(SRC);

  it("the ids are the SQL's (msn_ + sha256('sample-continue:' || source)[0:20]) and the worker's", () => {
    expect(ids.missionId).toBe(continuationIdOf(SRC));
    expect(ids.cardId).toBe(`card_${ids.missionId.slice(4)}`);
  });

  it("made: one SQL call with this customer, then ONE card in the sample card's conversation", async () => {
    const w = webClient({ answer: { ok: true, id: ids.missionId, replayed: false } });
    expect(await continueSampleForCustomer(w.client, { id: SRC, userId: USER_ID })).toEqual({ ok: true, missionId: ids.missionId, replayed: false });
    expect(w.rpcs).toEqual([{ fn: "continue_sample_atomic", args: { p_source_id: SRC, p_user_id: USER_ID } }]);
    expect([...w.cards.values()]).toEqual([{ id: ids.cardId, conversation_id: "conv_0001", user_id: USER_ID, role: "assistant", content_ar: CONTINUATION_CARD_AR, plan: { agentMissionId: ids.missionId } }]);
  });

  it("a card write that fails answers 503; the retry (the SQL replays) writes it, still one card", async () => {
    const w = webClient({ answer: { ok: true, id: ids.missionId, replayed: false }, failUpserts: 1 });
    expect(await continueSampleForCustomer(w.client, { id: SRC, userId: USER_ID })).toEqual({ ok: false, status: 503, error: CONTINUE_UNAVAILABLE_AR });
    expect(w.cards.size).toBe(0);
    (w as any).client.rpc = async (fn: string, args: any) => { w.rpcs.push({ fn, args }); return { data: { ok: true, id: ids.missionId, replayed: true }, error: null }; };
    expect(await continueSampleForCustomer(w.client, { id: SRC, userId: USER_ID })).toEqual({ ok: true, missionId: ids.missionId, replayed: true });
    expect(await continueSampleForCustomer(w.client, { id: SRC, userId: USER_ID })).toMatchObject({ ok: true, replayed: true });
    expect([...w.cards.keys()]).toEqual([ids.cardId]);
  });

  const REFUSED: Array<[string, Parameters<typeof webClient>[0], { status: number; error: string; code?: string }]> = [
    ["no top-up", { answer: { ok: false, reason: "no_topup" } }, { status: 402, error: CONTINUE_NO_TOPUP_AR, code: "no_topup" }],
    ["no proof", { answer: { ok: false, reason: "sample_proof_missing" } }, { status: 409, error: TRIAL_SAMPLE_PROOF_MISSING_AR, code: "sample_proof_missing" }],
    ["nothing left", { answer: { ok: false, reason: "nothing_left" } }, { status: 409, error: CONTINUE_NOTHING_LEFT_AR, code: "nothing_left" }],
    ["not eligible", { answer: { ok: false, reason: "not_eligible" } }, { status: 409, error: CONTINUE_NOT_ELIGIBLE_AR, code: "not_eligible" }],
    ["an unknown reason", { answer: { ok: false, reason: "something" } }, { status: 503, error: CONTINUE_UNAVAILABLE_AR }],
    ["the rpc fails", { rpcError: true }, { status: 503, error: CONTINUE_UNAVAILABLE_AR }],
    ["the rpc throws", { rpcThrows: true }, { status: 503, error: CONTINUE_UNAVAILABLE_AR }],
    ["another id than the hash", { answer: { ok: true, id: "msn_other", replayed: false } }, { status: 503, error: CONTINUE_UNAVAILABLE_AR }],
    ["no source card", { answer: { ok: true, id: continuationIdsOf(SRC).missionId, replayed: false }, conversation: null }, { status: 503, error: CONTINUE_UNAVAILABLE_AR }],
  ];
  it.each(REFUSED)("%s: the answer maps, no card is written", async (_name, o, expected) => {
    const w = webClient(o);
    expect(await continueSampleForCustomer(w.client, { id: SRC, userId: USER_ID })).toEqual({ ok: false, ...expected });
    expect(w.upserts).toEqual([]);
  });

  it("the sample card's status: only a completed sample of this customer asks the SQL; its answer in camelCase", async () => {
    const sampleRow = { id: SRC, user_id: USER_ID, status: "completed", plan: { price_pin: { kind: "sample" } } };
    const status = { complete: true, rows: 28, remainder_points: 60, prior_rows: 12, prior_charged: 26, unit_points: 2.1, full_price_points: 86, topped_up: false };
    const ok = webClient({ mission: sampleRow, status });
    expect(await sampleContinuationStatusFor(ok.client, { id: SRC, userId: USER_ID })).toEqual({ complete: true, rows: 28, remainderPoints: 60, priorRows: 12, priorCharged: 26, unitPoints: 2.1, fullPricePoints: 86, toppedUp: false });
    expect(ok.rpcs).toEqual([{ fn: "sample_continuation_status", args: { p_source_id: SRC } }]);
    expect(await sampleContinuationStatusFor(webClient({ mission: sampleRow, status: { complete: false, reason: "nothing_left" } }).client, { id: SRC, userId: USER_ID })).toEqual({ complete: false, reason: "nothing_left" });
    for (const row of [{ ...sampleRow, plan: {} }, { ...sampleRow, status: "executing" }, { ...sampleRow, user_id: OTHER_USER }, null]) {
      const w = webClient({ mission: row, status });
      expect(await sampleContinuationStatusFor(w.client, { id: SRC, userId: USER_ID })).toBeNull();
      expect(w.rpcs).toEqual([]);
    }
    expect(await sampleContinuationStatusFor(webClient({ mission: sampleRow, rpcError: true }).client, { id: SRC, userId: USER_ID })).toBeNull();
  });

  it("an add-on row is not eligible: null, no SQL call, no write, whatever else it carries [addon_row_refused]", async () => {
    const addonRow = { id: SRC, user_id: USER_ID, status: "completed", plan: { price_pin: { kind: "sample" }, addon: { kind: "review" } } };
    const status = { complete: true, rows: 28, remainder_points: 60, prior_rows: 12, prior_charged: 26, unit_points: 2.1, full_price_points: 86, topped_up: false };
    for (const row of [addonRow, { ...addonRow, plan: { price_pin: { kind: "sample" } }, addon: { kind: "review" } }]) {
      const w = webClient({ mission: row, status });
      expect(await sampleContinuationStatusFor(w.client, { id: SRC, userId: USER_ID })).toBeNull();
      expect(w.rpcs).toEqual([]);
      expect(w.upserts).toEqual([]);
    }
  });

  const ctx = { params: Promise.resolve({ id: SRC }) };
  const post = (body: unknown) => missionPost(new NextRequest(`http://localhost/api/missions/${SRC}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), ctx);

  it("the route: a guest signs in first (no SQL); a customer gets the continuation's id or the mapped refusal", async () => {
    const guest = webClient({ answer: { ok: true, id: ids.missionId, replayed: false } });
    state.client = guest.client;
    state.viewer = { userId: USER_ID, isGuest: true, emailVerified: false };
    const g = await post({ action: "continue_sample" });
    expect(g.status).toBe(401);
    expect(guest.rpcs.filter((c) => c.fn === "continue_sample_atomic")).toEqual([]);

    const made = webClient({ answer: { ok: true, id: ids.missionId, replayed: false } });
    state.client = made.client;
    state.viewer = { userId: USER_ID, isGuest: false, emailVerified: true };
    const r = await post({ action: "continue_sample" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ success: true, missionId: ids.missionId });

    state.client = webClient({ answer: { ok: false, reason: "no_topup" } }).client;
    const n = await post({ action: "continue_sample" });
    expect(n.status).toBe(402);
    expect(await n.json()).toEqual({ success: false, code: "no_topup", error: CONTINUE_NO_TOPUP_AR });
  });

  it("the route: a completed sample's answer carries its continuation status; a guest's does not ask", async () => {
    const status = { complete: true, rows: 28, remainder_points: 60, prior_rows: 12, prior_charged: 26, unit_points: 2.1, full_price_points: 86, topped_up: true };
    const w = webClient({ mission: { id: SRC, user_id: USER_ID, status: "completed", plan: { price_pin: { kind: "sample" } } }, status });
    state.client = w.client;
    state.viewer = { userId: USER_ID, isGuest: false, emailVerified: true };
    const body = await (await missionGet(new NextRequest(`http://localhost/api/missions/${SRC}`), ctx)).json();
    expect(body.sampleContinuation).toEqual({ complete: true, rows: 28, remainderPoints: 60, priorRows: 12, priorCharged: 26, unitPoints: 2.1, fullPricePoints: 86, toppedUp: true });

    const guest = webClient({ mission: { id: SRC, user_id: USER_ID, status: "completed", plan: { price_pin: { kind: "sample" } } }, status });
    state.client = guest.client;
    state.viewer = { userId: USER_ID, isGuest: true, emailVerified: false };
    const gb = await (await missionGet(new NextRequest(`http://localhost/api/missions/${SRC}`), ctx)).json();
    expect(gb.sampleContinuation).toBeUndefined();
    expect(guest.rpcs.filter((c) => c.fn === "sample_continuation_status")).toEqual([]);
  });
});
