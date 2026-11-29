import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway, VALIDATION_CLASS_KEY, VALIDATION_SIG_KEY } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { executeTregCall, isStructuredValidationBody, type TregCallResult } from "../src/functions/shared/tregClient";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";

/**
 * DT-20261128-treg-company-tools PR-5, the old path (D-0304, D-0306, D-0307, D-0308). Every provider answer is fake; no model or provider is paid.
 */

afterEach(() => { vi.unstubAllGlobals(); });

/** A planning gateway whose transport is either the real TREG client over a stubbed fetch, or a queue of client results. */
function gatewayWith(transport: { fetchAnswers?: Array<() => Response>; results?: TregCallResult[] }, priorCalls: Parameters<typeof createGateway>[0]["priorCalls"] = []) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_r4_memo", user_id: USER_ID, request_text: "عايز منشورات", status: "planning" });
  store.missions.set(mission.id, mission);
  const fetches: string[] = [];
  const answers = [...(transport.fetchAnswers ?? [])];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    fetches.push(String(url));
    const next = answers.shift();
    if (!next) throw new Error("no fake answer for this fetch");
    return next();
  }));
  const queue = [...(transport.results ?? [])];
  const fake = vi.fn(async () => { const next = queue.shift(); if (!next) throw new Error("no fake result"); return next; });
  const { recorder, commit, rows } = fakeRecorder();
  const gateway = createGateway({
    store, client: { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) },
    missionId: mission.id, userId: USER_ID, jobId: null, phase: "planning", access: NOT_ADMIN, catalog: loadTregCatalog(),
    budget: createJobCallBudget({ ceilingUsd: 0.5, spentUsd: 0 }), recorder, commit,
    call: transport.results ? fake : executeTregCall, token: "fake", defaultPurpose: mission.request_text, counter: { seq: 0 }, priorCalls,
  });
  return { gateway, store, mission, fetches, fake, reservations: rows };
}
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "x-treg-cost-micro": "0" } });
const SAME = { endpoint_id: POSTS_ENDPOINT, params: { query: "same inputs" } };

describe("D-0308 R4: only a typed validation failure is remembered", () => {
  it("(c) a real HTTP 422, then the identical call → refused repeat_validation_failed, one provider send, nothing reserved for the second", async () => {
    const h = gatewayWith({ fetchAnswers: [json(422, { message: "The value is not valid." })] });
    const first = await h.gateway.tregCall(SAME);
    expect(first).toMatchObject({ ok: false, failed: true, http_status: 422 });
    const reservedAfterFirst = h.reservations.length;
    const second = await h.gateway.tregCall(SAME);
    expect(second).toMatchObject({ ok: false, refused: "repeat_validation_failed" });
    expect(h.fetches).toHaveLength(1);
    expect(h.reservations.length).toBe(reservedAfterFirst);
    const calls = await h.store.listCalls(h.mission.id);
    expect(calls[0].params_digest?.[VALIDATION_CLASS_KEY]).toBe("validation");
    expect(typeof calls[0].params_digest?.[VALIDATION_SIG_KEY]).toBe("string");
    expect(calls[1]).toMatchObject({ status: "refused", refused_reason: "repeat_validation_failed" });
  });

  it("(c) a 422 then CORRECTED inputs → called", async () => {
    const h = gatewayWith({ fetchAnswers: [json(422, { message: "bad" }), json(200, { data: [{ id: "1", text: "a" }] })] });
    await h.gateway.tregCall(SAME);
    const fixed = await h.gateway.tregCall({ endpoint_id: POSTS_ENDPOINT, params: { query: "corrected inputs" } });
    expect(fixed).toMatchObject({ ok: true });
    expect(h.fetches).toHaveLength(2);
  });

  it("a real HTTP 400 with a structured per-field report → remembered", async () => {
    const h = gatewayWith({ fetchAnswers: [json(400, { errors: [{ field: "query", message: "too short" }] })] });
    await h.gateway.tregCall(SAME);
    expect(await h.gateway.tregCall(SAME)).toMatchObject({ refused: "repeat_validation_failed" });
    expect(h.fetches).toHaveLength(1);
  });

  it("pin: the first answer is UNCLASSIFIED (HTTP 200 with an error string = synthetic 400) and the identical retry recovers and is called", async () => {
    const h = gatewayWith({ fetchAnswers: [json(200, { error: "temporarily unavailable" }), json(200, { data: [{ id: "1", text: "a" }] })] });
    const first = await h.gateway.tregCall(SAME);
    expect(first).toMatchObject({ ok: false, failed: true, http_status: 400 });
    const retry = await h.gateway.tregCall(SAME);
    expect(retry).toMatchObject({ ok: true });
    expect(h.fetches).toHaveLength(2);
    const calls = await h.store.listCalls(h.mission.id);
    expect(calls[0].params_digest?.[VALIDATION_CLASS_KEY]).toBeUndefined();
  });

  it("an untyped real HTTP 400 (a plain message) → not remembered, the identical retry is called", async () => {
    const h = gatewayWith({ fetchAnswers: [json(400, { message: "bad request" }), json(200, { data: [{ id: "1", text: "a" }] })] });
    await h.gateway.tregCall(SAME);
    expect(await h.gateway.tregCall(SAME)).toMatchObject({ ok: true });
    expect(h.fetches).toHaveLength(2);
  });

  it.each([
    ["402 price cap", { httpStatus: 402, isRouteMaxCost: true, error: "route_max_cost" }],
    ["402 endpoint payment", { httpStatus: 402, paymentScope: "endpoint" as const, error: "payment" }],
    ["404", { httpStatus: 404, error: "http_404" }],
    ["429", { httpStatus: 429, error: "http_429" }],
    ["500", { httpStatus: 500, error: "http_500" }],
  ])("%s → not remembered, the identical retry is called", async (_label, failure) => {
    const failed = tregResult(null, 0, { ok: false, ...failure } as Partial<TregCallResult>);
    const h = gatewayWith({ results: [failed, tregResult({ data: [{ id: "1", text: "a" }] }, 0)] });
    await h.gateway.tregCall(SAME);
    expect(await h.gateway.tregCall(SAME)).toMatchObject({ ok: true });
    expect(h.fake).toHaveBeenCalledTimes(2);
  });

  it("a remembered failure holds across a new gateway of the same planning (seeded from the record)", async () => {
    const h = gatewayWith({ fetchAnswers: [json(422, { message: "bad" })] });
    await h.gateway.tregCall(SAME);
    const prior = await h.store.listCalls(h.mission.id);
    const again = gatewayWith({ fetchAnswers: [] }, prior);
    expect(await again.gateway.tregCall(SAME)).toMatchObject({ refused: "repeat_validation_failed" });
    expect(again.fetches).toHaveLength(0);
  });

  it("the client types only a structured per-field report as validation", () => {
    expect(isStructuredValidationBody({ detail: [{ loc: ["body", "query"], msg: "field required" }] })).toBe(true);
    expect(isStructuredValidationBody({ errors: [{ path: "filters.size", message: "x" }] })).toBe(true);
    expect(isStructuredValidationBody({ error: "bad" })).toBe(false);
    expect(isStructuredValidationBody({ detail: "bad" })).toBe(false);
    expect(isStructuredValidationBody({ errors: [{ message: "no field named" }] })).toBe(false);
    expect(isStructuredValidationBody({ errors: [] })).toBe(false);
  });
});
