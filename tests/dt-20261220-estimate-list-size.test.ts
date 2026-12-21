import { describe, expect, it, vi } from "vitest";

// the client can make 4 requests (the call and 3 key-pool hops), as in tests/dt-20261218-treg-price-holds.test.ts
vi.mock("../src/functions/shared/tregClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/functions/shared/tregClient")>()), maxTregAttempts: (o: { token?: string; singleAttempt?: boolean }) => (o.token || o.singleAttempt ? 1 : 4) }));

import { createGateway, estimateCallUsd, tregCallBoundOf, type Gateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { tregCallBoundUsd } from "../src/lib/server/spendGate/bounds";
import { loadTregCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { billRowsOf, PER_RECORD_UNITS } from "../src/lib/treg/billRows";
import { jobConfigOf, jobSizeOf } from "../src/lib/treg/asyncJobs";
import { callEstimateUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { classifyNoCardEnd, INTERNAL_PLANNING_AR, noCardSentenceAr } from "../src/lib/agentMission/refusal";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

/**
 * DT-20261220-estimate-list-size (Tier A, CTO GO eb56d98d on PLAN r1 eaedfd0a): a per-record call is estimated at least at the items of the ONE required list it sends,
 * raise only (max of today's rows and the items). Generic from catalog metadata; the ids below are test pins only (the code reads no name).
 */
const catalog = loadTregCatalog();
const FIBER = "fiber-ai.people.github.to_linkedin.trigger"; // record 0.10, required people: array[object], no bill
const OCEAN_PHONE = "oceanio.people.phone.reveal"; // record 0.81, required personIds: array[string] (+ required webhookUrl string)
const LUSHA_TWO_LISTS = "lusha.people.phone.find"; // two required arrays: not counted
const PER_CALL_LIST = "lusha.companies.enrich"; // per-call unit with one required array: not counted
const WEIBO = "apify.weibo.search.posts"; // required keywords + OPTIONAL proxyUrls
const BULK = "leadsforge.people.email.find.bulk"; // declared bill rows (count items, max 500): the bill wins
const ep = (id: string) => catalog.byId.get(id)!;
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ login: `gh${i}` }));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`);
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);

describe("E1 the estimate counts the list a per-record call sends (raise only)", () => {
  it("fiber: no list stays at today's 1.00 USD; D-0688 option A (its job declares estimate_rows list_items): 1 -> 0.10, 10 -> 1.00, 11 -> 1.10, 150 -> 15.00, 1000 -> 100.00", () => {
    close(estimateCallUsd(ep(FIBER), {}, catalog), 1);
    close(estimateCallUsd(ep(FIBER), { people: people(1) }, catalog), 0.1);
    close(estimateCallUsd(ep(FIBER), { people: people(10) }, catalog), 1);
    close(estimateCallUsd(ep(FIBER), { people: people(11) }, catalog), 1.1);
    close(estimateCallUsd(ep(FIBER), { people: people(150) }, catalog), 15);
    close(estimateCallUsd(ep(FIBER), { people: people(1000) }, catalog), 100);
  });
  it("the bound reads the same rows: 50 people -> the bound of 5.00 USD (the planner sample funding reads max(bound, estimate))", () => {
    expect(tregCallBoundOf(FIBER, { people: people(50) }, catalog)).toBe(tregCallBoundUsd(5));
    close(estimateCallUsd(ep(FIBER), { people: people(50) }, catalog), 5);
  });
  it("generic, a second provider: 20 personIds -> 20 x 0.81 = 16.20 USD", () => {
    close(estimateCallUsd(ep(OCEAN_PHONE), { personIds: ids(20), webhookUrl: "https://h.example/x" }, catalog), 16.2);
  });
  it("a comma-separated string counts its non-empty parts, like a declared counted list", () => {
    close(estimateCallUsd(ep(OCEAN_PHONE), { personIds: ids(12).join(", ") + ", ,", webhookUrl: "https://h.example/x" }, catalog), 12 * 0.81);
  });
});

describe("E2 counter-cases: nothing else moves", () => {
  it("two required lists are not counted", () => {
    const base = estimateCallUsd(ep(LUSHA_TWO_LISTS), {}, catalog);
    expect(estimateCallUsd(ep(LUSHA_TWO_LISTS), { contacts: people(300), reveal: ids(300) }, catalog)).toBe(base);
  });
  it("a per-call unit with one required list is not counted", () => {
    const base = estimateCallUsd(ep(PER_CALL_LIST), {}, catalog);
    expect(estimateCallUsd(ep(PER_CALL_LIST), { companies: people(300) }, catalog)).toBe(base);
  });
  it("an optional list (proxyUrls) is not counted; only the required one is", () => {
    const one = estimateCallUsd(ep(WEIBO), { mode: "x", keywords: ["a"] }, catalog);
    expect(estimateCallUsd(ep(WEIBO), { mode: "x", keywords: ["a"], proxyUrls: ids(500) }, catalog)).toBe(one);
  });
  it("a declared bill wins: the counted bill list and its max price, never the new rule", () => {
    close(estimateCallUsd(ep(BULK), { people: people(40) }, catalog), callEstimateUsd(unitCost(ep(BULK), catalog)!, 40));
    close(estimateCallUsd(ep(BULK), { people: people(40), personIDs: ids(400) }, catalog), callEstimateUsd(unitCost(ep(BULK), catalog)!, 40));
  });
});

/** The rule the test expects, written from the plan (not from the code): which endpoints have a counted list. */
const countedListOf = (e: CatalogEndpoint): string | null => {
  if (!PER_RECORD_UNITS.has(String(e.cost?.unit ?? "").toLowerCase()) || e.cost?.bill?.rows) return null;
  const lists = e.inputs.filter((i) => i.required === true && /^array/i.test(String(i.type ?? "")));
  return lists.length === 1 ? lists[0].name : null;
};

describe("E3 whole-catalog sweep: no estimate goes down anywhere (except a job that declares estimate_rows list_items: exactly its items), and only counted lists move", () => {
  const all = [...catalog.byId.values()];
  // D-0688 option A: the ONLY endpoints estimated at exactly the items they send (no 10-row default) are the jobs that declare it in data
  const itemsOnly = all.filter((e) => jobConfigOf(e)?.estimate_rows === "list_items");
  it("D-0688: exactly one endpoint declares estimate_rows list_items: the fiber trigger", () => {
    expect(itemsOnly.map((e) => e.id)).toEqual([FIBER]);
  });
  const counted = all.filter((e) => countedListOf(e) !== null && unitCost(e, catalog) !== null);
  it("the counted set is the ~65 per-record endpoints with one required list (67 at this catalog), fiber included", () => {
    expect(counted.length).toBeGreaterThanOrEqual(60);
    expect(counted.length).toBeLessThanOrEqual(75);
    expect(counted.map((e) => e.id)).toContain(FIBER);
  });
  it("every endpoint: filling EVERY array input with 1..1000 items never lowers the estimate; a non-counted endpoint keeps it exactly (or its declared bill)", () => {
    for (const e of all) {
      const base = estimateCallUsd(e, {}, catalog);
      const arrays = e.inputs.filter((i) => /^array/i.test(String(i.type ?? "")));
      for (const n of [1, 10, 11, 150, 1000]) {
        const params = Object.fromEntries(arrays.map((i) => [i.name, ids(n)]));
        const est = estimateCallUsd(e, params, catalog);
        const cost = unitCost(e, catalog);
        const name = countedListOf(e);
        if (e.cost?.bill?.rows && cost && jobSizeOf(e, params) === null) { expect(est, `${e.id} n=${n}`).toBe(Math.max(callEstimateUsd(cost, billRowsOf(e, params)!), 0.000001)); continue; }
        if (itemsOnly.includes(e) && name && cost) { expect(est, `${e.id} n=${n} = items (D-0688)`).toBeCloseTo(Math.max(callEstimateUsd(cost, n), 0.000001), 9); continue; }
        expect(est, `${e.id} n=${n}`).toBeGreaterThanOrEqual(base);
        if (!name || !cost || jobSizeOf(e, params) !== null) expect(est, `${e.id} n=${n}`).toBe(base);
        else expect(est, `${e.id} n=${n} = max(today, items)`).toBeCloseTo(Math.max(base, Math.max(callEstimateUsd(cost, n), 0.000001)), 9);
      }
    }
  });
});

/** A gateway on the real catalog with a fake TREG that records each request, like tests/dt-20261218-treg-price-holds.test.ts. */
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig(phase: "planning" | "execution", budgetUsd: number) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: phase === "planning" ? "planning" : "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 1000 });
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (opts: TregCallOptions) => { seen.push(opts); return tregResult([{ name: "A" }], 0.1 * ((opts.params?.people as unknown[] | undefined)?.length ?? 1)); });
  const budget = createJobCallBudget({ ceilingUsd: budgetUsd, spentUsd: 0 });
  const reserve = vi.spyOn(budget, "reserve");
  const recReserve = vi.spyOn(rec.recorder, "reserve");
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase, access: NOT_ADMIN, catalog, budget, recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } });
  return { gateway, seen, call, store, reserve, recReserve, rows: rec };
}
const refusedOf = (res: Awaited<ReturnType<Gateway["tregCall"]>>) => ("refused" in res ? res.refused : null);

describe("E4 the gateway reserves the real size: a too-big list is refused before any money or request", () => {
  it("planning with 2 USD left: 1000 people (100 USD) and 150 people (15 USD) are refused over_budget, 0 requests, 0 provider reserve", async () => {
    for (const n of [1000, 150]) {
      const r = rig("planning", 2);
      expect(refusedOf(await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: people(n) } }))).toBe("over_budget");
      expect(r.call).not.toHaveBeenCalled();
      expect(r.recReserve).not.toHaveBeenCalled();
      expect(r.reserve.mock.calls.map((c) => c[0])[0]).toBeCloseTo(n * 0.1, 9);
    }
  });
  it("planning with 2 USD left: 1 person goes out, reserving 0.10 USD (D-0688 option A: its items, no 10-row default)", async () => {
    const r = rig("planning", 2);
    const res = await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: people(1) } });
    expect(refusedOf(res)).toBeNull();
    expect(r.seen).toHaveLength(1);
    close(r.store.calls.find((c) => c.endpoint_id === FIBER)!.estimate_usd as number, 0.1);
  });
  it("execution with a 20 USD pool: 150 people reserve 15.00 USD and the fake TREG charge (15.00) is within it", async () => {
    const r = rig("execution", 20);
    await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: people(150) } });
    expect(r.seen).toHaveLength(1);
    const logged = r.store.calls.find((c) => c.endpoint_id === FIBER)!;
    close(logged.estimate_usd as number, 15);
    expect(r.recReserve.mock.calls[0][0].estimatedUsd).toBeGreaterThanOrEqual(15 - 1e-9);
  });
});

describe("E5 customer level (CTO must-pass): what the customer reads TODAY when the only sample was too big", () => {
  it("the refused call is logged as our own planning limit; the no-card text is INTERNAL_PLANNING_AR, which says no charge was taken", async () => {
    const r = rig("planning", 2);
    await r.gateway.tregCall({ endpoint_id: FIBER, params: { people: people(1000) } });
    const row = r.store.calls.find((c) => c.endpoint_id === FIBER)!;
    expect(row.status).toBe("refused");
    const verdict = classifyNoCardEnd({ claim: null, endedWithoutAnswer: false, calls: [{ phase: "planning", endpoint_id: FIBER, status: row.status, refused_reason: row.refused_reason, rows_returned: 0 }] });
    expect(verdict).toEqual({ cls: "internal", reason: "planning_over_budget" });
    // TODAY'S TEXT (reported to the CTO, not changed here): no charge, but no quote and no "too big, here is what fits", and "try again shortly" would meet the same refusal
    expect(noCardSentenceAr(verdict)).toBe(INTERNAL_PLANNING_AR);
    expect(INTERNAL_PLANNING_AR).toContain("ولم يُخصم منك شيء");
    expect(r.call).not.toHaveBeenCalled();
  });
});
