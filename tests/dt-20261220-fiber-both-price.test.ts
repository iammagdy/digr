import { afterEach, describe, expect, it, vi } from "vitest";

import { createGateway, type Gateway } from "../agent/src/gateway";
import { describeForModel } from "../agent/src/llmPlanner/catalogView";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { DECLARED_INPUT_ENUMS, declaredEnumViolation, readDeclaredInputEnums } from "../src/lib/treg/inputEnums";
import { executeTregCall, type TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";
import { FIBER_POLL, fiberJobFake } from "./helpers/fiberJob";

/**
 * DT-20261220-fiber-both-price (Tier A). The fiber-ai github→linkedin trigger is priced at ONE rate: 0.10 USD a person (linkedin, 5 credits). TREG bills
 * outputType "both" at 8 credits (0.16 USD) and "email" at 3, so a call with "both" spends more than the endpoint is priced at. The fix narrows the input to
 * the value the price covers (data/treg/endpoint_metadata_overlay.json `input_overrides`) and refuses any other value on every path before any money moves.
 * The id is named ONLY as a test pin of the data (the code reads no name).
 */
const FIBER = "fiber-ai.people.github.to_linkedin.trigger";
const OTHER = "hunter.companies.emails"; // an endpoint with no declared narrowing
const catalog = loadTregCatalog();
const PEOPLE = [{ githubUsername: "octocat" }];

const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig() {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const seen: TregCallOptions[] = [];
  // O-GH-LIST: the fiber trigger is job-only now (overlay async_config), so its fake follows the job contract; `seen` keeps the sends the test is about (never the free poll)
  const fiberJob = fiberJobFake();
  const call = vi.fn(async (opts: TregCallOptions) => { if (opts.endpointId !== FIBER_POLL) seen.push(opts); return opts.endpointId === FIBER || opts.endpointId === FIBER_POLL ? fiberJob.call(opts) : tregResult([{ name: "A" }], 0.001); });
  const budget = createJobCallBudget({ ceilingUsd: 5, spentUsd: 0 });
  const budgetReserve = vi.spyOn(budget, "reserve");
  const recorderReserve = vi.spyOn(rec.recorder, "reserve");
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase: "execution", access: { ...NOT_ADMIN, verifiedBusiness: true }, catalog, budget, recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 }, jobClock: fiberJob.clock });
  return { gateway, seen, call, store, rec, budgetReserve, recorderReserve };
}
const refusedOf = (res: Awaited<ReturnType<Gateway["tregCall"]>>) => ("refused" in res ? res.refused : null);

describe("the data: outputType is narrowed to the value the price covers", () => {
  it("the catalog shows only linkedin, with a note that says why; the price itself is unchanged (0.10 USD a record)", () => {
    const e = catalog.byId.get(FIBER)!;
    const input = e.inputs.find((i) => i.name === "outputType")!;
    expect(input.enum).toEqual(["linkedin"]);
    expect(input.note).toMatch(/linkedin only/);
    expect(input.note).toMatch(/Email is not returned/);
    expect(e.cost).toMatchObject({ unit: "record", usd: 0.1 });
    expect(DECLARED_INPUT_ENUMS[FIBER]).toEqual({ outputType: ["linkedin"] });
  });
  it("the planning model is shown the narrowed values (catalogView describeForModel)", () => {
    const view = describeForModel(catalog.byId.get(FIBER)!, catalog) as { inputs: Array<{ name: string; enum?: unknown[] }> };
    expect(view.inputs.find((i) => i.name === "outputType")!.enum).toEqual(["linkedin"]);
  });
  it("a malformed narrowing is refused when the overlay is read (empty list, a non-string, not an object)", () => {
    expect(() => readDeclaredInputEnums({ x: { input_overrides: { a: { enum: [] } } } })).toThrow(/non-empty list/);
    expect(() => readDeclaredInputEnums({ x: { input_overrides: { a: { enum: ["ok", 3] } } } })).toThrow(/non-empty list/);
    expect(() => readDeclaredInputEnums({ x: { input_overrides: "linkedin" } })).toThrow(/must be an object/);
    expect(readDeclaredInputEnums({ x: { item_noun_ar: {} } })).toEqual({});
  });
});

describe("declaredEnumViolation", () => {
  it("both, email, any other string or a non-string value is a violation; linkedin or no value (TREG's default, linkedin) is not", () => {
    for (const bad of ["both", "email", "LINKEDIN", "", ["linkedin"], 1, true]) expect(declaredEnumViolation(FIBER, { people: PEOPLE, outputType: bad }), String(bad)).toBe("outputType");
    expect(declaredEnumViolation(FIBER, { people: PEOPLE, outputType: "linkedin" })).toBeNull();
    expect(declaredEnumViolation(FIBER, { people: PEOPLE })).toBeNull();
    expect(declaredEnumViolation(FIBER, { people: PEOPLE, outputType: null })).toBeNull();
    expect(declaredEnumViolation(FIBER, undefined)).toBeNull();
  });
  it("a case variant of the declared key is checked like the key (HoCR G2 r1 P2-1); the key returned is the key as sent", () => {
    for (const key of ["OutputType", "OUTPUTTYPE", "outputtype"]) {
      expect(declaredEnumViolation(FIBER, { people: PEOPLE, [key]: "both" }), key).toBe(key);
      expect(declaredEnumViolation(FIBER, { people: PEOPLE, [key]: "email" }), key).toBe(key);
      expect(declaredEnumViolation(FIBER, { people: PEOPLE, [key]: "linkedin" }), key).toBeNull();
    }
    expect(declaredEnumViolation(FIBER, { people: PEOPLE, outputType: "linkedin", OutputType: "both" })).toBe("OutputType");
  });
  it("counter-case: an endpoint without a declared narrowing is never checked", () => {
    expect(declaredEnumViolation(OTHER, { outputType: "both", domain: "a.example" })).toBeNull();
    expect(declaredEnumViolation("__proto__", { outputType: "both" })).toBeNull();
  });
});

describe("the agent gateway (planner stages and the treg_call tool both call it)", () => {
  it("outputType both, email, \"\" or a case variant (OutputType both): refused before any reserve, hold or call, nothing recorded as spent", async () => {
    const cases: Array<Record<string, unknown>> = [{ outputType: "both" }, { outputType: "email" }, { outputType: "" }, { OutputType: "both" }, { OUTPUTTYPE: "email" }];
    for (const extra of cases) {
      const r = rig();
      const res = await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: PEOPLE, ...extra } });
      const label = JSON.stringify(extra);
      expect(refusedOf(res), label).toBe("missing_params");
      expect(r.call, label).not.toHaveBeenCalled();
      expect(r.budgetReserve, label).not.toHaveBeenCalled(); // HoCR G2 r1 P2-3: the job budget reserves nothing
      expect(r.recorderReserve, label).not.toHaveBeenCalled(); // and no spend row is held
      expect(r.rec.rows, label).toEqual([]);
      expect(r.store.calls.filter((c) => c.status === "ok"), label).toEqual([]);
    }
  });
  it("counter-case: the same rig with outputType linkedin DOES reserve and call (the spies are live)", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: PEOPLE, outputType: "linkedin" } });
    expect(r.budgetReserve).toHaveBeenCalled();
    expect(r.recorderReserve).toHaveBeenCalled();
    expect(r.seen).toHaveLength(1); // O-GH-LIST: one trigger send (its free poll is not counted)
  });
  it("counter-case: an unrelated endpoint is untouched: an unknown case-variant key is still only stripped, the call goes out", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: OTHER, params: { domain: "a.example", OutputType: "both" } });
    expect(r.call).toHaveBeenCalledTimes(1);
    expect(r.seen[0].params).not.toHaveProperty("OutputType");
  });
  it("counter-case: linkedin, or no outputType, goes through to TREG exactly as sent", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: PEOPLE, outputType: "linkedin" } });
    await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: PEOPLE } });
    expect(r.seen).toHaveLength(2);
    expect(r.seen[0].params?.outputType).toBe("linkedin");
    expect(r.seen[1].params?.outputType).toBeUndefined();
  });
});

describe("the TREG client (every path that sends a request: website, worker, funded)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const base = { userId: USER_ID, jobId: "job_fiber", token: "fake-token", endpointId: FIBER, method: "POST" as const, routeMaxCostUsd: 0.2, singleAttempt: true };
  it("outputType both: no request is sent, the call is refused with no cost", async () => {
    const fetchSpy = vi.fn(async () => { throw new Error("a request was sent"); });
    vi.stubGlobal("fetch", fetchSpy);
    const res = await executeTregCall({ ...base, params: { people: PEOPLE, outputType: "both" } });
    expect(res.ok).toBe(false);
    expect(res.costMicro).toBe(0);
    expect(res.blocked).toBe("undeclared_input_value");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("a case variant (OutputType both) sends no request either, cost 0", async () => {
    const fetchSpy = vi.fn(async () => { throw new Error("a request was sent"); });
    vi.stubGlobal("fetch", fetchSpy);
    const res = await executeTregCall({ ...base, params: { people: PEOPLE, OutputType: "both" } });
    expect(res.ok).toBe(false);
    expect(res.costMicro).toBe(0);
    expect(res.blocked).toBe("undeclared_input_value");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("counter-case: outputType linkedin reaches the network", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { output: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchSpy);
    await executeTregCall({ ...base, params: { people: PEOPLE, outputType: "linkedin" } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
