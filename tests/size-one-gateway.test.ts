import { describe, expect, it, vi } from "vitest";
import { createGateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../src/lib/agentMission/childSources";
import type { CountProof } from "../src/lib/agentMission/countEvidence";
import { NOT_ADMIN, POSTS_ENDPOINT, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";

/**
 * DT-20261205-size-one-pr (D-0468 1): THE CHOKE POINT. A planning gateway that carries the worker's count proof refuses every company-list send while the proof is null, keyed on the catalog's
 * capability id (never on a noun). The fake transport counts every send; no provider is called.
 */

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
const catalog = loadTregCatalog();
const byCap = (pred: (cap: string) => boolean) => catalog.endpoints.find((e) => typeof e.capability === "string" && pred(e.capability))!.id;
const COMPANY_SEARCH = byCap((c) => c === "companies.search");
const PEOPLE = byCap((c) => PEOPLE_OF_COMPANY_CAPABILITIES.has(c));
const ENRICH = catalog.endpoints.find((e) => e.platform === "companies" && e.capability === "companies.enrich")?.id ?? null;

function gatewayWith(proof: () => CountProof | null, phase: "planning" | "execution" = "planning") {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_size_one_gw", user_id: USER_ID, request_text: "عايز شركات", status: "planning", job_id: phase === "execution" ? "job_size_one" : null });
  store.missions.set(mission.id, mission);
  const { recorder, commit } = fakeRecorder();
  const call = vi.fn(async () => tregResult({ data: [] }, 0));
  const gateway = createGateway({
    countProof: proof, store, client: { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) } as never,
    missionId: mission.id, userId: USER_ID, jobId: mission.job_id, phase, access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: 0.5, spentUsd: 0 }), recorder, commit, call,
    defaultPurpose: mission.request_text, counter: { seq: 0 },
  });
  return { gateway, call, store, mission };
}

describe("count_unproven at the gateway", () => {
  it("A10 / B20: a company search with no proof is refused and never sent", async () => {
    const h = gatewayWith(() => null);
    const r = await h.gateway.tregCall({ endpoint_id: COMPANY_SEARCH, params: { query: "software" } });
    expect(r).toMatchObject({ ok: false, refused: "count_unproven" });
    expect(h.call).not.toHaveBeenCalled();
    const calls = await h.store.listCalls(h.mission.id);
    expect(calls.map((c) => c.refused_reason)).toEqual(["count_unproven"]);
  });
  it("the same send with a proof is not refused for the count", async () => {
    const h = gatewayWith(() => ({ companies: 10 }));
    const r = await h.gateway.tregCall({ endpoint_id: COMPANY_SEARCH, params: { query: "software" } });
    expect((r as { refused?: string }).refused).not.toBe("count_unproven");
  });
  it("the proof is read at send time (a proof set later lets the next send through)", async () => {
    let proof: CountProof | null = null;
    const h = gatewayWith(() => proof);
    expect(await h.gateway.tregCall({ endpoint_id: COMPANY_SEARCH, params: { query: "a" } })).toMatchObject({ refused: "count_unproven" });
    proof = { companies: 25 };
    expect((await h.gateway.tregCall({ endpoint_id: COMPANY_SEARCH, params: { query: "b" } }) as { refused?: string }).refused).not.toBe("count_unproven");
  });
  it("after a refused company search, a later people send of the same planning is refused too (nothing spent while the count is asked)", async () => {
    const h = gatewayWith(() => null);
    expect(await h.gateway.tregCall({ endpoint_id: COMPANY_SEARCH, params: { query: "a" } })).toMatchObject({ refused: "count_unproven" });
    expect(await h.gateway.tregCall({ endpoint_id: PEOPLE, params: { query: "b" } })).toMatchObject({ refused: "count_unproven" });
    expect(h.call).not.toHaveBeenCalled();
  });
  it("B23: people, posts and the execution phase are untouched", async () => {
    for (const id of [PEOPLE, POSTS_ENDPOINT]) {
      const h = gatewayWith(() => null);
      expect((await h.gateway.tregCall({ endpoint_id: id, params: { query: "x" } }) as { refused?: string }).refused).not.toBe("count_unproven");
    }
    const exec = gatewayWith(() => null, "execution");
    expect((await exec.gateway.tregCall({ endpoint_id: COMPANY_SEARCH, params: { query: "x" } }) as { refused?: string }).refused).not.toBe("count_unproven");
  });
  it.runIf(ENRICH !== null)("B24: a named-company enrichment is not a company list", async () => {
    const h = gatewayWith(() => null);
    expect((await h.gateway.tregCall({ endpoint_id: ENRICH!, params: { domain: "example.com" } }) as { refused?: string }).refused).not.toBe("count_unproven");
  });
});
