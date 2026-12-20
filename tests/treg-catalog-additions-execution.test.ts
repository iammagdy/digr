import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway, readFundedExposure, recordPhaseSpendClaim, type FundedSchedule } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";

import { bindFundedTregTransport, executeControlProbe, executeTregCall } from "../src/functions/shared/tregClient";
import { setValidatedAdditionsForTest, validateCatalogAdditions } from "../src/lib/treg/blockList";
import { loadTregCatalog, parseCatalog } from "../src/lib/treg/catalog";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { NOT_ADMIN, POSTS_ENDPOINT, fakeRecorder } from "./helpers/agentHarness";

import { createFakeDriver } from "../agent/src/fakeDriver";
import { phaseProviderExposure, runPlanning } from "../agent/src/runMission";
import { createWebGateway } from "../agent/src/webGateway";

const missionId = "synthetic-mission";
const folder = "funded-journal/planning";
const slot = {
  version: 1,
  phase: "planning",
  ordinal: 1,
  requestDigest: "a".repeat(32),
  grantDigest: "b".repeat(32),
  callId: "call_0040",
  providerCostId: 41,
  reservedMicros: 5_000,
};

describe("funded journal recovery", () => {
  it.each([
    ["proven empty", undefined, 0, true, true],
    ["claimed with no terminal record", null, 5_000, false, true],
    ["valid terminal charge with missing call row", 2_000, 2_000, true, true],
    ["charge above the reservation", 6_000, 5_000, false, false],
  ] as const)("%s", async (_scenario, chargedMicros, outstandingMicros, taggedAllowed, proven) => {
    const store = createMemoryStore();
    if (chargedMicros !== undefined) {
      await store.putNewStrict(missionId, `${folder}/000001.claim.json`, JSON.stringify(slot), "application/json");
    }
    if (typeof chargedMicros === "number") {
      await store.putNewStrict(missionId, `${folder}/000001.receipt.json`, JSON.stringify({
        ...slot, chargedMicros, outcome: "failed", projection: null,
      }), "application/json");
    }
    const result = await readFundedExposure(store, missionId, "planning", []);
    expect(result).toMatchObject({
      additionalMicros: outstandingMicros,
      taggedAllowed,
      proven,
      lastSequence: chargedMicros === undefined ? 0 : 40,
    });
  });

  it("treats an unreadable journal as unproven without changing the other phase", async () => {
    const store = createMemoryStore();
    const list = store.listFiles;
    store.listFiles = async (id, path) => {
      if (path === folder) throw new Error("private storage unavailable");
      return list(id, path);
    };
    expect(await readFundedExposure(store, missionId, "planning", [])).toMatchObject({ proven: false, taggedAllowed: false });
    expect(await readFundedExposure(store, missionId, "execution", [])).toMatchObject({ proven: true, taggedAllowed: true, additionalMicros: 0 });
  });
});

const endpointId = "synthetic.company.search";
const synthetic = {
  id: endpointId, provider: "synthetic", platform: "companies", category: "companies", capability: "companies.search",
  name: "Synthetic company search", method: "POST", kind: "direct", scope: "read",
  inputs: [{ name: "criteria", type: "object", required: true }],
  pagination: ["offset", "limit"],
  cost: { usd: 0.001, unit: "record", type: "per_record" },
};
const contract = {
  endpoint_id: endpointId, role: "delivery", dispatch: "funded",
  request: { filterKey: "criteria", filterBindings: { name: "string" }, filterContract: { name: { kind: "categorical" } }, pageSizeKey: "limit", positionKey: "offset", minPageSize: 1, maxPageSize: 10 },
  result: { rowsPath: "companies", identityKey: "website", fields: ["website", "name"], morePath: "more", positionPath: "next", filterFields: { name: "name" } },
};
const schedule: FundedSchedule = {
  endpointId, params: { criteria: { name: "Acme" } }, pageSize: 5, maxPages: 2, maxPerCallMicros: 5_000, maxTotalMicros: 10_000,
};
const params = { ...schedule.params, limit: 5, offset: 0 };

const helperId = "synthetic.company.count";
const helper = { ...synthetic, id: helperId, name: "Synthetic company count", pagination: [], cost: { usd: 0, unit: "call", type: "free" } };
const helperContract = { endpoint_id: helperId, role: "count", result: { countPath: "count" } };

function activateFixture(withHelper = false) {
  const delivery = withHelper ? { ...contract, helpers: { count: helperId } } : contract;
  const entries = [
    { endpoint: synthetic, contract: delivery, policy: "public" },
    ...(withHelper ? [{ endpoint: helper, contract: helperContract, policy: "public" }] : []),
  ];
  const validated = validateCatalogAdditions({ version: 1, entries });
  expect(validated.valid).toBe(true);
  setValidatedAdditionsForTest(validated);
  const untagged = loadTregCatalog().byId.get(POSTS_ENDPOINT)!;
  return parseCatalog({ endpoints: [...validated.endpoints, untagged] }, [], validated.contracts);
}

afterEach(() => {
  vi.unstubAllGlobals();
  setValidatedAdditionsForTest(null);
});

it.each(["same", "different"])("requires one immutable claim when concurrent workers submit %s requests", async (variant) => {
  const catalog = activateFixture();
  const store = createMemoryStore();
  const costs = fakeRecorder();
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    companies: [{ website: "ACME.example", name: "Acme", personal_email: "private@example.test" }],
    more: true, next: 5,
  }), { headers: { "x-treg-cost-micro": "1000" } }));
  vi.stubGlobal("fetch", fetch);
  const gateway = () => createGateway({
    catalog, store, missionId, userId: "synthetic-user", jobId: null, client: {},
    phase: "planning", access: NOT_ADMIN, budget: createJobCallBudget({ ceilingUsd: 0.01, spentUsd: 0 }),
    recorder: costs.recorder, commit: costs.commit, call: executeTregCall, defaultPurpose: "", counter: { seq: 0 }, token: "fake",
  });
  const a = gateway();
  const b = gateway();
  const other = variant === "same" ? schedule : { ...schedule, params: { criteria: { name: "Other" } } };
  const otherParams = { ...params, ...other.params };
  const [first, second] = await Promise.all([
    a.fundedCaller(schedule)({ endpoint_id: endpointId, params }),
    b.fundedCaller(other)({ endpoint_id: endpointId, params: otherParams }),
  ]);
  expect([first, second].some((result) => result.ok)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([...store.files.values()])).not.toContain("private@example.test");
  const resumed = await gateway().fundedCaller(first.ok ? schedule : other)({ endpoint_id: endpointId, params: first.ok ? params : otherParams });
  expect(resumed).toMatchObject({ ok: true, first_rows: [{ website: "acme.example", name: "Acme" }] });
  expect(fetch).toHaveBeenCalledTimes(1);
});

function phaseFixture(withHelper = false) {
  const catalog = activateFixture(withHelper);
  const mission = newMission({ id: missionId, user_id: "synthetic-user", status: "planning", worker_id: "current-owner" });
  const store = createMemoryStore([mission]);
  const costs = fakeRecorder();
  const webFetch = vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] })));
  const base = {
    catalog, store, missionId, userId: mission.user_id, jobId: null, phase: "planning" as const, access: NOT_ADMIN,
    recorder: costs.recorder, commit: costs.commit, call: executeTregCall, defaultPurpose: "", token: "fake", client: {},
  };
  async function phase(ceilingUsd: number, ownerId = "current-owner") {
    const counter = { seq: 0 };
    const exposure = await phaseProviderExposure({ store, ownerId }, missionId, "planning", await store.listCalls(missionId), counter);
    const budget = exposure.budget(ceilingUsd);
    const gateway = createGateway({ ...base, budget, counter, providerAdmission: exposure.gateway });
    const web = exposure.web(createWebGateway({
      store, missionId, jobId: null, phase: "planning", budget, counter,
      recorder: exposure.recorder(costs.recorder), providerKey: async () => "fake",
      webAvailable: { firecrawl: true, contextdev: false }, fetchFn: webFetch, ownsPhase: exposure.ownsPhase,
    }));
    return { budget, gateway, web };
  }
  return { store, costs, phase, webFetch };
}

const ordinaryRequest = { endpoint_id: POSTS_ENDPOINT, params: { query: "synthetic", limit: 1 } };
const webRequest = { provider: "firecrawl", query: "synthetic" };

it.each([
  ["current owner with a stale budget", "current-owner", 6_000],
  ["lease transferred before admission", "another-owner", 1_000],
] as const)("refuses a different $0.006 grant after a staggered send: %s", async (_description, worker, charge) => {
  const { store, phase, costs } = phaseFixture();
  const fetch = vi.fn(async () => new Response(JSON.stringify({ companies: [{ website: "firm.example" }] }), {
    headers: { "x-treg-cost-micro": String(charge) },
  }));
  vi.stubGlobal("fetch", fetch);
  const first = await phase(0.01);
  const stale = await phase(0.01);
  const grant = { ...schedule, pageSize: 6, maxPerCallMicros: 6_000, maxTotalMicros: 12_000 };
  const firstPage = { ...params, limit: grant.pageSize };
  const other = { ...grant, params: { criteria: { name: "Other" } } };

  expect(await first.gateway.fundedCaller(grant)({ endpoint_id: endpointId, params: firstPage })).toMatchObject({ ok: true });
  await store.updateMission(missionId, { worker_id: worker });
  expect(await stale.gateway.fundedCaller(other)({ endpoint_id: endpointId, params: { ...firstPage, ...other.params } })).toMatchObject({ ok: false });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(costs.rows.reduce((sum, row) => sum + (row.committedUsd ?? row.reservedUsd), 0)).toBe(charge / 1_000_000);
  if (worker === "current-owner") expect(stale.budget.spentUsd()).toBe(0.006);
});

it("admits ordinary and web against fresh spend, counting one funded charge only once", async () => {
  const { phase, webFetch } = phaseFixture();
  const fetch = vi.fn(async () => new Response(JSON.stringify({ companies: [{ website: "firm.example" }] }), {
    headers: { "x-treg-cost-micro": "10000" },
  }));
  vi.stubGlobal("fetch", fetch);
  const first = await phase(0.01);
  const stale = await phase(0.01);
  const grant = { ...schedule, pageSize: 10, maxPerCallMicros: 10_000, maxTotalMicros: 20_000 };
  expect(await first.gateway.fundedCaller(grant)({ endpoint_id: endpointId, params: { ...params, limit: grant.pageSize } })).toMatchObject({ ok: true });

  expect(await stale.gateway.tregCall(ordinaryRequest)).toMatchObject({ ok: false, refused: "over_budget" });
  expect(await stale.web.webSearch(webRequest)).toMatchObject({ ok: false, refused: "over_budget" });
  expect(stale.budget.spentUsd()).toBe(0.01);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(webFetch).not.toHaveBeenCalled();
});

it.each([true, false])("refuses a charged helper and all routes after restart (conflict persisted: %s)", async (persistConflict) => {
  const { store, costs, phase, webFetch } = phaseFixture(true);
  const original = store.putNewStrict;
  store.putNewStrict = async (id, path, body, type) => {
    if (!persistConflict && path.endsWith(".receipt.json")) throw new Error("receipt unavailable");
    return original(id, path, body, type);
  };
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ count: 51, private: "DO_NOT_STORE" }), {
    headers: { "x-treg-cost-micro": "1000" },
  }));
  vi.stubGlobal("fetch", fetch);
  const first = await phase(0.05);
  expect(await first.gateway.fundedCaller(schedule)({ endpoint_id: helperId, params: schedule.params })).toMatchObject({ ok: false });
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  expect(costs.rows[0]).toMatchObject({ reservedUsd: 0, committedUsd: 0.001, units: 0, status: "failed" });
  expect(store.calls).toEqual([]);
  expect(JSON.stringify([...store.files.values()])).not.toContain("DO_NOT_STORE");
  if (persistConflict) {
    expect(JSON.parse((await store.getFile(missionId, `${folder}/000001.receipt.json`))!)).toMatchObject({ outcome: "conflict", chargedMicros: 1000 });
  }
  expect(await readFundedExposure(store, missionId, "planning", [])).toMatchObject({ proven: false, taggedAllowed: false });

  const restarted = await phase(0.05);
  expect(await restarted.gateway.fundedCaller(schedule)({ endpoint_id: endpointId, params })).toMatchObject({ ok: false });
  expect(await restarted.gateway.tregCall(ordinaryRequest)).toMatchObject({ ok: false });
  expect(await restarted.web.webSearch(webRequest)).toMatchObject({ ok: false });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(webFetch).not.toHaveBeenCalled();
});

it("does not send after a strict claim with an uncertain result", async () => {
  const catalog = activateFixture();
  const store = createMemoryStore();
  const original = store.putNewStrict;
  store.putNewStrict = async (id, path, body, type) => {
    const result = await original(id, path, body, type);
    if (path.endsWith(".claim.json")) throw new Error("the reply was lost");
    return result;
  };
  const costs = fakeRecorder();
  const fetch = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  const gateway = createGateway({
    catalog, store, missionId, userId: "synthetic-user", jobId: null, client: {},
    phase: "planning", access: NOT_ADMIN, budget: createJobCallBudget({ ceilingUsd: 0.01, spentUsd: 0 }),
    recorder: costs.recorder, commit: costs.commit, call: executeTregCall, defaultPurpose: "", counter: { seq: 0 }, token: "fake",
  });
  expect(await gateway.fundedCaller(schedule)({ endpoint_id: endpointId, params })).toMatchObject({ ok: false, refused: "recording_unavailable" });
  expect(fetch).not.toHaveBeenCalled();
});

it("requires the bound wire request, consumes authorization once, and never exposes or retries a tagged error", async () => {
  activateFixture();
  const capture = vi.fn();
  const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "private@example.test" }), {
    status: 429, headers: { "retry-after": "0", "x-treg-cost-micro": "0" },
  }));
  vi.stubGlobal("fetch", fetch);
  const options = {
    endpointId, params, userId: "synthetic-user", jobId: `agent_${missionId}`, method: "POST" as const,
    idempotencyKey: "synthetic-idempotency", token: "fake", rawCapture: capture,
  };
  const binding = { missionId, phase: "planning" as const, maxMicros: 5_000 };
  const wire = bindFundedTregTransport(options, binding);
  const wrong = bindFundedTregTransport(options, binding);
  wrong.params = { ...params, offset: 5 };
  for (const result of [
    await executeTregCall(options),
    await executeTregCall({ ...options, endpointId: `${endpointId}?ignored=1` }),
    await executeTregCall({ ...wire }),
    await executeTregCall(wrong),
    await executeControlProbe(endpointId, options),
  ]) expect(result).toMatchObject({ ok: false, blocked: "funded_transport_required" });
  expect(fetch).not.toHaveBeenCalled();
  const response = await executeTregCall(wire);
  expect(response).toMatchObject({ ok: false, httpStatus: 429, data: null });
  expect(JSON.stringify(response)).not.toContain("private@example.test");
  expect(await executeTregCall(wire)).toMatchObject({ ok: false, blocked: "funded_transport_required" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(capture).not.toHaveBeenCalled();
});

it("blocks ordinary, web, and tagged sends when a restarted phase cannot prove its funded exposure", async () => {
  const catalog = activateFixture();
  const mission = newMission({ id: missionId, user_id: "synthetic-user", status: "planning", request_text: "اجمع شركات في مصر" });
  const store = createMemoryStore([mission]);
  const costs = fakeRecorder();
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    companies: [{ website: "firm.example", name: "Firm" }], more: true, next: 5,
  }), { headers: { "x-treg-cost-micro": "1000" } }));
  vi.stubGlobal("fetch", fetch);
  const common = { catalog, store, client: {}, recorder: costs.recorder, commit: costs.commit, call: executeTregCall, token: "synthetic-key" };
  const gateway = () => createGateway({
    ...common, missionId, userId: mission.user_id, jobId: null, phase: "planning", access: NOT_ADMIN,
    budget: createJobCallBudget({ ceilingUsd: 0.05, spentUsd: 0 }), defaultPurpose: "", counter: { seq: 0 },
  });
  const add = store.addCall;
  store.addCall = async () => { throw new Error("worker stopped before the call row"); };
  await expect(gateway().fundedCaller(schedule)({ endpoint_id: endpointId, params })).rejects.toThrow("worker stopped");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(store.calls).toHaveLength(0);
  store.addCall = add;

  const list = store.listFiles;
  store.listFiles = async (id, path) => {
    if (path === folder) throw new Error("journal listing unavailable");
    return list(id, path);
  };
  fetch.mockClear();
  expect(await gateway().fundedCaller(schedule)({ endpoint_id: endpointId, params })).toMatchObject({ ok: false });
  setValidatedAdditionsForTest(null);
  store.settings.llm_planner_v1 = false;
  const driver = createFakeDriver([
    { tool: "treg_call", args: { endpoint_id: POSTS_ENDPOINT, params: { query: "synthetic" } } },
    { tool: "web_search", args: { provider: "firecrawl", query: "synthetic", limit: 10 } },
  ], { stopAfterTerminal: false });
  const webFetch = vi.fn(async () => new Response("{}"));
  await runPlanning({
    ...common, driver, providerKey: async () => "synthetic-key", fetchFn: webFetch,
    resolveAccess: async () => NOT_ADMIN, models: { planning: "fake-model", execution: "fake-model" },
  }, mission);
  // INTENDED change (STEPS-PR1 Step 2, MP5): both attempts are refused before any send, so the silent end gets its ONE NO_CALLS run, where the fake driver replays both: four refusals, still no send
  expect(driver.results.map(({ result }) => result.ok)).toEqual([false, false, false, false]);
  expect(fetch).not.toHaveBeenCalled();
  expect(webFetch).not.toHaveBeenCalled();
});

it.each([
  ["verified match", true, "firm.example", 1, 2_000],
  ["different domain", true, "other.example", 0, 2_000],
  ["miss", false, "firm.example", 0, 0],
  ["non-boolean success", "true", "firm.example", 0, 0],
] as const)("keeps lookup delivery and provider spend independent for a %s", async (_scenario, found, domain, rows, chargedMicros) => {
  const lookup = {
    ...synthetic, id: "synthetic.company.lookup", method: "GET", pagination: [],
    inputs: [{ name: "domain", type: "string", required: true }],
    cost: { usd: 0.002, unit: "call", type: "per_success" },
  };
  const lookupContract = {
    endpoint_id: lookup.id, role: "delivery", dispatch: "funded",
    request: { exactlyOne: true },
    result: { objectPath: "company", successPath: "found", matchInput: "domain", identityKey: "website", fields: ["name", "website"] },
  };
  const admission = validateCatalogAdditions({ version: 1, entries: [{ endpoint: lookup, contract: lookupContract, policy: "public" }] });
  expect(admission.valid).toBe(true);
  setValidatedAdditionsForTest(admission);
  const store = createMemoryStore();
  const recorder = fakeRecorder();
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    found, company: { website: domain, name: "Synthetic company", phone: "DO_NOT_STORE" },
  }), { headers: { "x-treg-cost-micro": String(chargedMicros) } }));
  vi.stubGlobal("fetch", fetch);
  const catalog = parseCatalog({ endpoints: [lookup] }, [], { endpoints: [lookupContract] });
  const gateway = createGateway({
    catalog, store, missionId, userId: "synthetic-user", jobId: null, client: {},
    phase: "planning", access: NOT_ADMIN, budget: createJobCallBudget({ ceilingUsd: 0.01, spentUsd: 0 }),
    recorder: recorder.recorder, commit: recorder.commit, call: executeTregCall, defaultPurpose: "", counter: { seq: 0 }, token: "fake",
  });
  const identity = { domain: "firm.example" };
  const response = await gateway.fundedCaller({
    endpointId: lookup.id, params: identity, pageSize: null, maxPages: 1, maxPerCallMicros: 2_000, maxTotalMicros: 2_000,
  })({ endpoint_id: lookup.id, params: identity });
  expect(response).toMatchObject({ ok: true, rows_in_page: rows, charge_usd: chargedMicros / 1_000_000 });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([...store.files.values()])).not.toContain("DO_NOT_STORE");
});

describe("phase spend recovery after a lost call row", () => {
  const grant = { ...schedule, pageSize: 6, maxPerCallMicros: 6_000, maxTotalMicros: 12_000 };
  const secondGrant = { ...grant, params: { criteria: { name: "Other" } } };
  const ordinary = { endpoint_id: POSTS_ENDPOINT, params: { query: "synthetic", max_results: 1 } };

  it.each([
    ["saved-row control", false],
    ["failed-row case", true],
  ] as const)("counts ordinary provider spend after owner takeover: %s", async (_scenario, failRow) => {
    const { store, costs, phase } = phaseFixture();
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ companies: [{ website: "firm.example" }] })));
    for (const micros of [4_000, 100, 6_000]) {
      fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ companies: [{ website: "firm.example" }] }), {
        headers: { "x-treg-cost-micro": String(micros) },
      }));
    }
    vi.stubGlobal("fetch", fetch);
    const first = await phase(0.01);
    expect(await first.gateway.fundedCaller(grant)({ endpoint_id: endpointId, params: { ...params, limit: grant.pageSize } })).toMatchObject({ ok: true });

    const add = store.addCall;
    if (failRow) {
      store.addCall = async (row) => {
        if (row.endpoint_id === POSTS_ENDPOINT && row.status !== "refused") throw new Error("call row unavailable");
        return add(row);
      };
      await expect(first.gateway.tregCall(ordinary)).rejects.toThrow("call row unavailable");
    } else {
      expect(await first.gateway.tregCall(ordinary)).toMatchObject({ ok: true });
    }
    store.addCall = add;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(Number(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("X-Treg-Route-Max-Cost"))).toBeGreaterThanOrEqual(0.0001);

    await store.updateMission(missionId, { worker_id: "next-owner" });
    const next = await phase(0.01, "next-owner");
    expect(await next.gateway.fundedCaller(secondGrant)({ endpoint_id: endpointId, params: { ...params, ...secondGrant.params, limit: grant.pageSize } }))
      .toMatchObject({ ok: false });
    expect(fetch).toHaveBeenCalledTimes(2);
    const committed = costs.rows.reduce((sum, row) => sum + Math.round((row.committedUsd ?? row.reservedUsd) * 1_000_000), 0);
    expect(committed).toBe(4_100);
    expect((await readFundedExposure(store, missionId, "planning", await store.listCalls(missionId))).totalMicros).toBe(4_100);
  });

  it.each([
    ["an unsettled ordinary reservation", "ledger"],
    ["a spend checkpoint above every recorded charge", "checkpoint"],
  ] as const)("sends nothing on tagged, ordinary or web routes after %s", async (_scenario, cause) => {
    const { store, phase, webFetch } = phaseFixture();
    if (cause === "ledger") {
      expect(await recordPhaseSpendClaim(store, missionId, "planning", { callId: "call_0001", costId: 7, reservedMicros: 300 })).not.toBeNull();
    } else {
      await store.updateMission(missionId, { planning_treg_usd: 0.0003 });
    }
    expect(await readFundedExposure(store, missionId, "planning", [])).toMatchObject({ proven: false, taggedAllowed: false });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ companies: [{ website: "firm.example" }] }), { headers: { "x-treg-cost-micro": "100" } }));
    vi.stubGlobal("fetch", fetch);
    const restarted = await phase(0.05);
    expect(restarted.budget.ceilingUsd).toBe(0);
    expect(await restarted.gateway.fundedCaller(schedule)({ endpoint_id: endpointId, params })).toMatchObject({ ok: false });
    expect(await restarted.gateway.tregCall(ordinary)).toMatchObject({ ok: false });
    expect(await restarted.web.webSearch(webRequest)).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(webFetch).not.toHaveBeenCalled();
  });
});

it.each(["planning", "execution"] as const)("sends no web request after the %s lease is lost before the transport", async (phase) => {
  const costs = fakeRecorder();
  const store = createMemoryStore([newMission({ id: missionId, user_id: "synthetic-user", status: phase === "planning" ? "planning" : "executing" })]);
  const webFetch = vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] })));
  const gateway = (owned: boolean) => {
    const budget = createJobCallBudget({ ceilingUsd: 0.05, spentUsd: 0 });
    const ownsPhase = vi.fn(async () => owned);
    const web = createWebGateway({
      store, missionId, jobId: phase === "planning" ? null : "synthetic-job", phase, budget, counter: { seq: 0 },
      recorder: costs.recorder, providerKey: async () => "fake", webAvailable: { firecrawl: true, contextdev: false }, fetchFn: webFetch, ownsPhase,
    });
    return { web, budget, ownsPhase };
  };
  const lost = gateway(false);
  expect(await lost.web.webSearch(webRequest)).toMatchObject({ ok: false, refused: "recording_unavailable" });
  expect(lost.ownsPhase).toHaveBeenCalled();
  expect(webFetch).not.toHaveBeenCalled();
  expect(lost.budget.spentUsd()).toBe(0);
  expect(costs.rows.every((row) => row.committedUsd === 0)).toBe(true);

  const owned = gateway(true);
  await owned.web.webSearch(webRequest);
  expect(webFetch).toHaveBeenCalledTimes(1);
});

describe("unanswered web send with a failed spend checkpoint", () => {
  const grant = { ...schedule, pageSize: 6, maxPerCallMicros: 6_000, maxTotalMicros: 12_000 };
  const secondGrant = { ...grant, params: { criteria: { name: "Other" } } };
  const ordinary = { endpoint_id: POSTS_ENDPOINT, params: { query: "synthetic", max_results: 1 } };

  async function webSendThenTakeover(answer: () => Promise<Response>, failCheckpoint = true) {
    const fixture = phaseFixture();
    const { store, costs, phase, webFetch } = fixture;
    const fetch = vi.fn(async () => new Response(JSON.stringify({ companies: [{ website: "firm.example" }] }), { headers: { "x-treg-cost-micro": "4000" } }));
    vi.stubGlobal("fetch", fetch);
    const first = await phase(0.05);
    expect(await first.gateway.fundedCaller(grant)({ endpoint_id: endpointId, params: { ...params, limit: grant.pageSize } })).toMatchObject({ ok: true });

    webFetch.mockImplementationOnce(answer);
    const update = store.updateMission;
    let failed = false;
    store.updateMission = async (id, patch) => {
      if (failCheckpoint && !failed && "planning_treg_usd" in patch) { failed = true; throw new Error("checkpoint unavailable"); }
      return update(id, patch);
    };
    if (failCheckpoint) await expect(first.web.webSearch(webRequest)).rejects.toThrow("checkpoint unavailable");
    else expect(await first.web.webSearch(webRequest)).toMatchObject({ ok: false });
    store.updateMission = update;
    expect(webFetch).toHaveBeenCalledTimes(1);
    const web = costs.rows.find((row) => row.provider === "firecrawl");
    expect(web?.reservedUsd).toBeGreaterThan(0);
    expect(store.calls.filter((row) => row.endpoint_id !== endpointId)).toHaveLength(failCheckpoint ? 0 : 1);

    await store.updateMission(missionId, { worker_id: "next-owner" });
    fetch.mockImplementation(async () => new Response(JSON.stringify({ companies: [{ website: "other.example" }] }), { headers: { "x-treg-cost-micro": "6000" } }));
    const next = await phase(0.05, "next-owner");
    return { ...fixture, fetch, next, web };
  }

  it.each([
    ["the checkpoint write fails", true],
    ["a zero charge_unknown call row is saved", false],
  ] as const)("keeps the claim unresolved after restart and sends nothing on any route when %s", async (_scenario, failCheckpoint) => {
    const { store, fetch, next, webFetch, web } = await webSendThenTakeover(async () => { throw new TypeError("connection reset after send"); }, failCheckpoint);
    expect(web?.committedUsd).toBe(0);
    expect(await readFundedExposure(store, missionId, "planning", await store.listCalls(missionId))).toMatchObject({ proven: false, taggedAllowed: false });
    expect(next.budget.ceilingUsd).toBe(0);
    expect(await next.gateway.fundedCaller(secondGrant)({ endpoint_id: endpointId, params: { ...params, ...secondGrant.params, limit: grant.pageSize } }))
      .toMatchObject({ ok: false });
    expect(await next.gateway.tregCall(ordinary)).toMatchObject({ ok: false });
    expect(await next.web.webSearch(webRequest)).toMatchObject({ ok: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(webFetch).toHaveBeenCalledTimes(1);
  });

  it("does not treat a zero charge_unknown web row as settlement", async () => {
    const { store } = phaseFixture();
    expect(await recordPhaseSpendClaim(store, missionId, "planning", { callId: null, costId: 9, reservedMicros: 500 })).not.toBeNull();
    const row = { id: `${missionId}:call_0001`, phase: "planning", endpoint_id: "web.firecrawl.search", status: "failed", cost_usd: 0, provider_cost_id: 9, http_status: null };
    expect(await readFundedExposure(store, missionId, "planning", [{ ...row, params_digest: { charge_unknown: true } }] as never))
      .toMatchObject({ proven: false, totalMicros: 500 });
    expect(await readFundedExposure(store, missionId, "planning", [{ ...row, http_status: 400, params_digest: {} }] as never))
      .toMatchObject({ proven: true, totalMicros: 0 });
  });

  it.each([
    ["a known charge", async () => new Response(JSON.stringify({ success: true, data: [], creditsUsed: 1 }))],
    ["a confirmed unbilled answer", async () => new Response(JSON.stringify({ success: false, error: "bad request" }), { status: 400 })],
  ] as const)("settles the web send after %s and lets the phase continue", async (_scenario, answer) => {
    const { store, fetch, next } = await webSendThenTakeover(answer);
    expect(await readFundedExposure(store, missionId, "planning", await store.listCalls(missionId))).toMatchObject({ proven: true });
    expect(await next.gateway.fundedCaller(secondGrant)({ endpoint_id: endpointId, params: { ...params, ...secondGrant.params, limit: grant.pageSize } }))
      .toMatchObject({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
