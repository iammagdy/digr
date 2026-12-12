import { describe, expect, it, vi } from "vitest";
import { buildTools, ITEM_SEND_BACKS_MAX } from "../agent/src/tools";
import { needFromPlannerUnderstanding } from "../agent/src/runMission";
import { buildCapabilityRegistry, discoverCapabilities, unplannedRootStages, type CapabilityDiscovery, type ResearchNeed } from "../src/lib/agentMission/capabilities";
import type { UnderstoodStep, Understanding } from "../agent/src/llmPlanner/planner";
import { makeHarness } from "./helpers/agentHarness";

/**
 * DT-20261205-mixed-items. A request with several items is never planned partially in silence: a proposal that leaves out an item a validated source can serve is sent back (twice at most), then the request ends honestly with nothing
 * held. Offline: the real catalog and registry, the real propose_plan handler, no model, no provider call.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const step = (key: string, platform: string, capability: string, total: number | null): UnderstoodStep => ({
  key, title_ar: key, platform, capability, parent: null, deliver: true, count: { total, per_parent: null, all: false }, search_terms: [], source: null, topic: null, period: null,
});
const understanding = (steps: UnderstoodStep[]): Understanding => ({ decision: "plan", understanding_ar: "x", accepts_available: false, steps } as unknown as Understanding);
const base: ResearchNeed = {
  kind: "companies", platforms: [], comments: false, replies: false, reviews: false, websites: false, contacts: { email: false, phone: false }, people: false, count: 50,
  conditions: { period: false, country: false, language: false }, privacy: "ok", unsupportedPlatform: null, topic: null, source: "words",
};
function world(steps: UnderstoodStep[]) {
  const h = makeHarness({ phase: "planning" });
  const u = understanding(steps);
  const need = needFromPlannerUnderstanding(base, u, { understoodPeople: null, understoodCompanies: undefined, forceCompaniesOnly: false, isRecoveryRetry: false });
  const discovery: CapabilityDiscovery = discoverCapabilities(need, buildCapabilityRegistry(h.catalog, { isAllowed: () => true, webKeys: { firecrawl: false, contextdev: false } as never }));
  h.ctx.capabilities = discovery;
  h.ctx.plannerUnderstanding = u as never;
  const idOf = (stageKey: string) => discovery.stages.find((s) => s.stage.key === stageKey)!.eligible[0].id;
  const propose = (stages: unknown[]) => buildTools(h.ctx).find((t) => t.name === "propose_plan")!.handler({ summary_ar: "ستحصل على الشركات.", stages }) as Promise<{ ok: boolean; error?: string; issues?: string[]; note?: string }>;
  // AMEND-1 (P0-2): a stage covers its item only when it plans the item's own count (25 companies, 50 news), so the fixture plans the asked counts
  const stage = (key: string, stageKey: string) => ({ key, title_ar: key, endpoint_id: idOf(stageKey), expected_rows: discovery.stages.find((s) => s.stage.key === stageKey)?.stage.volume ?? 5, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "الاسم" }] });
  return { h, discovery, propose, stage, state: h.ctx.state };
}
const COMPANIES = () => step("companies", "companies", "companies.search", 25);
const NEWS = () => step("news", "web", "web.search.news", 50);

describe("unplannedRootStages (pure)", () => {
  it("must-pass: the plan reads the companies only → the news stage is the one left out; counter: both read → none", () => {
    const { discovery, stage } = world([COMPANIES(), NEWS()]);
    const only = [stage("companies", "companies")];
    expect(unplannedRootStages(only.map((s) => ({ key: s.key, endpoint_id: s.endpoint_id, parent_key: null })), discovery).map((s) => s.stage.key)).toEqual(["web_results"]);
    const both = [stage("companies", "companies"), stage("news", "web_results")];
    expect(unplannedRootStages(both.map((s) => ({ key: s.key, endpoint_id: s.endpoint_id, parent_key: null })), discovery)).toEqual([]);
  });
  it("counter: a stage with no validated source is never «left out» (the customer was asked about it before the planning)", () => {
    const h = makeHarness({ phase: "planning" });
    const noWeb = buildCapabilityRegistry({ ...h.catalog, endpoints: h.catalog.endpoints.filter((e) => !/^(web\.search|google\.serp\.news|google\.serp\.organic|bing\.serp\.organic|web\.search\.news|companies\.news)$/.test(e.capability ?? "")) } as typeof h.catalog, { isAllowed: () => true, webKeys: { firecrawl: false, contextdev: false } as never });
    const need = needFromPlannerUnderstanding(base, understanding([COMPANIES(), NEWS()]), { understoodPeople: null, understoodCompanies: undefined, forceCompaniesOnly: false, isRecoveryRetry: false });
    const d = discoverCapabilities(need, noWeb);
    const companies = d.stages.find((s) => s.stage.key === "companies")!;
    expect(unplannedRootStages([{ key: "companies", endpoint_id: companies.eligible[0].id, parent_key: null }], d)).toEqual([]);
  });
});

describe("propose_plan: a partial plan for a request with several items is not accepted", () => {
  it("must-pass: a proposal with the companies only → sent back with the missing item named, nothing accepted, nothing ended", async () => {
    const w = world([COMPANIES(), NEWS()]);
    const r = await w.propose([w.stage("companies", "companies")]);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("the plan was not accepted yet");
    expect(r.issues?.[0]).toContain("web.search");
    expect(r.issues?.[0]).toContain("stage web_results");
    expect(w.state.itemSendBacks).toBe(1);
    expect(w.state.terminal).toBe(false);
    expect(w.state.proposedPlan).toBeNull();
  });
  it("after the send-backs are used up the request ends honestly (cannot serve, terminal), no plan", async () => {
    const w = world([COMPANIES(), NEWS()]);
    for (let i = 0; i < ITEM_SEND_BACKS_MAX; i += 1) expect((await w.propose([w.stage("companies", "companies")])).ok).toBe(false);
    const last = await w.propose([w.stage("companies", "companies")]);
    expect(last.ok).toBe(true);
    expect(last.note).toContain("the request was ended for the customer");
    expect(w.state.finish).toMatchObject({ outcome: "cannot_serve", kind: "unsupported" });
    expect(w.state.finishOrigin).toBe("code_forced_cap");
    expect(w.state.terminal).toBe(true);
    expect(w.state.proposedPlan).toBeNull();
    expect(ITEM_SEND_BACKS_MAX).toBe(2);
  });
  it("counter: a proposal that carries BOTH items is not stopped by this guard", async () => {
    const w = world([COMPANIES(), NEWS()]);
    const r = await w.propose([w.stage("companies", "companies"), w.stage("news", "web_results")]);
    expect(w.state.itemSendBacks ?? 0).toBe(0);
    expect(r.issues?.join(" ") ?? "").not.toContain("the request also asks for");
  });
  it("counter: a request with ONE item is never checked (companies only, even with no news stage)", async () => {
    const w = world([COMPANIES()]);
    const r = await w.propose([w.stage("companies", "companies")]);
    expect(w.state.itemSendBacks ?? 0).toBe(0);
    expect(r.issues?.join(" ") ?? "").not.toContain("the request also asks for");
  });
  it("counter: without the planner's understanding (planner off, old path) nothing changes", async () => {
    const w = world([COMPANIES(), NEWS()]);
    delete (w.h.ctx as { plannerUnderstanding?: unknown }).plannerUnderstanding;
    await w.propose([w.stage("companies", "companies")]);
    expect(w.state.itemSendBacks ?? 0).toBe(0);
  });
});
