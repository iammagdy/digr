import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FREE_SOURCE_UNIT_POINTS, chargeAtUnit, reserveAtUnit, normalizeMissionPricingSettings } from "../src/lib/missionPricing";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import * as planner from "../agent/src/llmPlanner/planner";
import { isDocumentedFreeEndpoint } from "../agent/src/llmPlanner/catalogView";
import { createGateway } from "../agent/src/gateway";
import { executionGatewayLimitsOf, providerFreeScopeOf } from "../agent/src/engine/sourceGateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { settlementCharge } from "../src/lib/agentMission/price";
import { missionPageOf } from "../src/lib/treg/shapeReader";
import {
  PAID_SOURCES_NONE_AR, PAID_SOURCES_REQUIRED_AR, PAID_SOURCES_LABEL_AR, PAID_SOURCES_OVER_CAP_AR,
  applyPaidSourcesSide, customerPlanView, pendingPaidStages, planEditorView, storedFreeScopeHolds, type PricedPlan, type PricedStage,
} from "../src/lib/agentMission/plan";
import { applyPlanEdits, paidSourcesPreview } from "../src/lib/agentMission/planEdit";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { editPlanForCustomer, previewPaidSourcesForCustomer } from "../src/lib/agentMission/customerActions";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { executeTregCall, type TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";
import { tregResult } from "./helpers/agentFakeWorld";
import { freeRoutePair } from "./helpers/freeRoutePair";

/**
 * DT-20261204-free-route-price, Part A (Tier A; D-0438 / D-0440 / D-0445; CASES r3 M1–M21). A stage of a capability the catalog serves through a documented-free source runs its PROVEN-FREE side by default
 * (5.5 a row, zero wire ceiling); its paid sources are the customer's switch at exactly today's price; a stage that is paid (its own tool charged, or is not proved) waits for THAT stage's explicit consent;
 * approval refuses while any stage waits and re-checks the free claim on the final stored stage. Real catalog, real planner, real edits and approval; fakes only (`fetch` throws). 0 charge increases.
 */
const fetchSpy = vi.fn(() => { throw new Error("a real call was attempted"); });
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockClear(); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const catalog = loadTregCatalog();
const F = FREE_SOURCE_UNIT_POINTS;
const WHO = "00000000-0000-0000-0000-0000000000fr";
const ep = (id: string): CatalogEndpoint => {
  const e = catalog.byId.get(id);
  if (!e) throw new Error(`not in the catalog: ${id}`);
  return e;
};
// the free-bound route (a documented-free search) and a paid search of the same capability; the YouTube pair of the no-minimum suites
// DT-20261219-treg-undercharge-sweep: revision 10 prices tinyfish's web news search (TREG bills it, D-0651); the pair is now chosen from the catalog's data (tests/helpers/freeRoutePair.ts)
const PAIR = freeRoutePair(catalog);
const FREE_NEWS = PAIR.free.id;
const PAID_NEWS = PAIR.paid.id;
const FREE_YT = "youtube.youtube.search.videos";
const PAID_YT = "crawl4ai.youtube.search.videos";
const FREE_COMMENTS = "youtube.youtube.video.comments";
const PAID_COMMENTS = "tikhub.youtube.video.comments";
const PAID_ONLY = "tikhub.tiktok.search.videos";
/** Our own web search as the last fallback of a news search (not a catalog tool: never proven free). */
const WEB_FALLBACK = { id: "firecrawl.web.search", platform: "web", capability: "web.search", inputs: [] } as unknown as CatalogEndpoint;

/** TODAY'S PLANNER (40e792df): the same catalog with no documented-free source listed, so no stage is free-bound and every stage is built exactly as before (prices: byId is the real one). */
const todayCat = { ...catalog, endpoints: catalog.endpoints.filter((e) => !isDocumentedFreeEndpoint(e)) } as TregCatalog;

type Sample = number | null;
const pageOf = (chargedUsd: number, params: Record<string, unknown>, rowsPerPage = 10) => ({ rowsPerPage, chargedUsd, checkedParams: params });
/** DT-20261230-held-card-guard: a stored recipe gives every required input of its tool (the planner's checkOptions drops an option that does not). */
const requiredOf = (e: CatalogEndpoint): Record<string, unknown> => Object.fromEntries(e.inputs.filter((i) => i.required && i.name !== "q").map((i) => [i.name, i.name === "part" ? "snippet" : "x"]));
function option(e: CatalogEndpoint, q: string, more: Record<string, unknown>[] = [], parent?: { param: string; from: string }) {
  return { endpoint: e, params: { q, ...requiredOf(e) }, cursor: null, parent: parent ?? null, more, notCarried: [] };
}
const alt = (e: CatalogEndpoint, charged: Sample, parent?: { param: string; from: string }) =>
  ({ option: option(e, "AI", [], parent), mapCode: "return []", rowsPerPage: 10, ...(charged !== null ? { sample: pageOf(charged, { q: "AI" }) } : {}) });
/** One built step as the planner builds it; `sample` = the charge its own measured page reported (null: no page). */
function mk(primary: CatalogEndpoint, o: { key?: string; title?: string; parent?: string | null; parentBinding?: { param: string; from: string }; alts?: any[]; more?: Record<string, unknown>[]; variantCharges?: number[]; sample?: Sample; web?: boolean; rows?: number; rowsPerPage?: number } = {}): any {
  const more = o.more ?? [];
  const b: any = {
    step: { key: o.key ?? "items", title_ar: o.title ?? "العناصر", platform: primary.platform, capability: primary.capability ?? `${primary.platform}.search`, parent: o.parent ?? null, deliver: true, count: o.parent ? { total: null, per_parent: 2, all: false } : { total: o.rows ?? 2, per_parent: null, all: false } },
    option: option(primary, "ذكاء اصطناعي", more, o.parentBinding), mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: o.rowsPerPage ?? 10, callIds: ["call_0001"], hasMore: true,
    ...(o.alts && o.alts.length > 0 ? { alternates: o.alts } : {}),
    ...(o.web ? { webFallbacks: [{ option: option(WEB_FALLBACK, "AI"), mapCode: "return []" }] } : {}),
  };
  const sample = o.sample === undefined ? 0 : o.sample;
  if (sample !== null) b.sample = pageOf(sample, b.option.params, o.rowsPerPage ?? 10);
  if (o.variantCharges) b.variantSamples = new Map(more.map((p, i) => [p, pageOf(o.variantCharges![i], p, 1)]));
  return b;
}
const assemble = (bs: any | any[], cat: TregCatalog = catalog, listed?: { unitPoints: number; nounAr: string }): PricedPlan => {
  const steps = Array.isArray(bs) ? bs : [bs];
  return planner.assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: steps.map((b) => b.step) } as any, steps, [], undefined, [],
    listed ? ({ stageKey: steps[0].step.key, rate: listed, settings: normalizeMissionPricingSettings(undefined), catalog: cat } as any) : undefined, cat);
};
const triple = (p: PricedPlan) => [p.price.unitPricePoints, p.price.maxChargePoints, p.price.reservePoints];
const edit = (plan: PricedPlan, edits: unknown) => {
  const r = applyPlanEdits(plan, edits);
  if (!r.ok) throw new Error(r.errorAr);
  return r.plan;
};
const on = (plan: PricedPlan, key = plan.stages[0].key) => edit(plan, { stages: [{ key, paid_sources: true }] });
const off = (plan: PricedPlan, key = plan.stages[0].key) => edit(plan, { stages: [{ key, paid_sources: false }] });
/** A stage without the switch's own two fields, for «byte-identical to today's stage». */
const bare = (s: PricedStage) => { const { paid_sources: _a, paid_consent: _b, paid_reason: _c, ...rest } = s; return rest; };
const approveWith = async (plan: PricedPlan) => {
  const money = fakeMoneyClient();
  const r = await approveMission(money.client, { id: "msn_frp", user_id: WHO, plan });
  return { r, holds: money.rpcCalls.length };
};
/** The stored mission on the owner-scoped fake database (the edit and preview paths read it like production). */
const dbWith = (plan: PricedPlan) => {
  const db = createMemoryDb();
  db.seed("missions", [{ id: "msn_frp", user_id: WHO, status: "plan_ready", request_text: "طلب", plan, plan_public: customerPlanView(plan), reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints, created_at: new Date().toISOString(), updated_at: new Date(Date.now() - 60_000).toISOString() }]);
  db.seed("mission_events", []);
  const client: any = { from: (t: string) => db.from(t), storage: { from: () => ({ download: async () => ({ data: null, error: { message: "none" } }) }) } };
  return { db, client, stored: () => db.rows("missions")[0].plan as PricedPlan };
};

// the fixtures
const newsSplit = (rows = 2) => mk(ep(FREE_NEWS), { alts: [alt(ep(PAID_NEWS), 0.0009)], web: true, rows });
const ytSplit = (key = "items") => mk(ep(FREE_YT), { key, alts: [alt(ep(PAID_YT), 0.0009)] });
const ytN = (rows: number) => mk(ep(FREE_YT), { alts: [alt(ep(PAID_YT), 0.0009)], rows });
const newsPositive = (rows: number) => mk(ep(FREE_NEWS), { sample: 0.0009, rows, rowsPerPage: 1 });

describe("preconditions (catalog fields, no names in the code)", () => {
  it("the news and YouTube capabilities are free-bound; the TikTok search is not", () => {
    for (const id of [FREE_NEWS, PAID_NEWS, FREE_YT, PAID_YT, FREE_COMMENTS]) expect(planner.freeBound(mk(ep(id)), catalog)).toBe(true);
    expect(planner.freeBound(mk(ep(PAID_ONLY)), catalog)).toBe(false);
    for (const id of [FREE_NEWS, FREE_YT, FREE_COMMENTS]) expect(isDocumentedFreeEndpoint(ep(id))).toBe(true);
    expect(missionPageOf(FREE_YT)).toBeFalsy();
    expect(missionPageOf(PAID_COMMENTS)).toBeTruthy();
  });
});

describe("M1 / M2 / M3: the free default, the paid switch, the switch with other edits", () => {
  it("M1: free primary measured $0 + a paid same-capability alternate ($0.0009) + a web fallback: default = free options only, no web fallback, 5.5 / 11 / 13", () => {
    const plan = assemble(newsSplit());
    const s = plan.stages[0];
    expect(s.engine?.alternatives).toBeUndefined();
    expect(s.paid_sources?.on).toBe(false);
    expect(s.paid_consent).toBeUndefined();
    expect(s.paid_sources?.with_paid.alternatives.map((a) => a.endpoint_id)).toEqual([PAID_NEWS, WEB_FALLBACK.id]);
    expect([plan.price.providerFree, ...triple(plan)]).toEqual([true, F, 11, 13]);
    expect(storedFreeScopeHolds(s)).toBe(true);
    expect(pendingPaidStages(plan)).toEqual([]);
  });

  it("M2: switch on through the owner-scoped edit = today's stage and today's price (35.75 / 72 / 83); switch off = M1 exactly", async () => {
    const plan = assemble(newsSplit());
    const today = assemble(newsSplit(), todayCat);
    expect(triple(today)).toEqual([35.75, 72, 83]);
    const { client, stored } = dbWith(plan);
    expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { stages: [{ key: "items", paid_sources: true }] } })).toMatchObject({ ok: true });
    const withPaid = stored();
    expect(triple(withPaid)).toEqual(triple(today));
    expect(bare(withPaid.stages[0])).toEqual(today.stages[0]);
    expect(withPaid.stages[0].paid_consent).toBe("given");
    expect(withPaid.price).toEqual(today.price);
    expect((await approveWith(withPaid)).r).toMatchObject({ ok: true, reservePoints: 83 });
    expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { stages: [{ key: "items", paid_sources: false }] } })).toMatchObject({ ok: true });
    expect(stored().stages).toEqual(plan.stages);
    expect(stored().price).toEqual(plan.price);
  });

  it("M3: the switch + a count in ONE edit == the switch alone, then the same count; a columns-only edit leaves the switch and the price as they were", () => {
    const plan = assemble(newsSplit());
    const one = edit(plan, { count: 7, stages: [{ key: "items", paid_sources: true, columns: ["id"] }] });
    const two = edit(on(plan), { count: 7, stages: [{ key: "items", columns: ["id"] }] });
    expect(one).toEqual(two);
    expect(repriceStoredPlan(one)).toMatchObject({ maxChargePoints: one.price.maxChargePoints, reservePoints: one.price.reservePoints });
    const today = edit(assemble(newsSplit(), todayCat), { count: 7 });
    expect(triple(one)).toEqual(triple(today));
    const cols = edit(plan, { stages: [{ key: "items", columns: ["id"] }] });
    expect(cols.stages[0].paid_sources).toEqual(plan.stages[0].paid_sources);
    expect(cols.price).toEqual(plan.price);
  });
});

describe("M4: the preview is the exact toggle, with the same context as the submission", () => {
  it("two stages, each previewed alone == the price after that one edit submitted with the preview's version; a plan saved in between is stale", async () => {
    const plan = assemble([newsSplit(), ytSplit("videos")]);
    expect(plan.stages.map((s) => s.paid_sources?.on)).toEqual([false, false]);
    for (const key of ["items", "videos"]) {
      const { client, stored } = dbWith(plan);
      const p = await previewPaidSourcesForCustomer(client, { id: "msn_frp", userId: WHO, stageKey: key });
      if (!p.ok) throw new Error(p.error);
      expect([p.preview.on, p.preview.pending, p.preview.asks, p.preview.overCap]).toEqual([false, false, true, false]);
      expect(p.preview.price).toEqual(on(plan, key).price);
      expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { stages: [{ key, paid_sources: true }] }, approvalVersion: p.approvalVersion, requireApprovalVersion: true })).toMatchObject({ ok: true });
      expect(stored().price).toEqual(p.preview.price);
      // the OTHER stage is untouched
      const other = key === "items" ? 1 : 0;
      expect(stored().stages[other]).toEqual(plan.stages[other]);
    }
    const { client, stored } = dbWith(plan);
    const p = await previewPaidSourcesForCustomer(client, { id: "msn_frp", userId: WHO, stageKey: "items" });
    if (!p.ok) throw new Error(p.error);
    expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { count: 3 } })).toMatchObject({ ok: true });
    const before = stored();
    expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { stages: [{ key: "items", paid_sources: true }] }, approvalVersion: p.approvalVersion, requireApprovalVersion: true })).toMatchObject({ ok: false, status: 409, code: "stale_plan" });
    expect(stored()).toEqual(before);
  });

  it("over the job cap (25,000 points): the preview says so from the TYPED refusal, the edit is refused, nothing changes", () => {
    // D-0456: a split stage's switch can no longer cross the cap (its paid side is today's flat card, and the free side is never kept dearer). The cap is reached by a PAID-ONLY stage (D-0458: no consent):
    // 3,000 items fit (19,377 / 22,283); 5,000 do not, so the count edit carries the typed refusal, and a paid-only stage at 5,000 is refused at approval before anything is held
    const plan = assemble(newsPositive(3000));
    expect([plan.stages[0].paid_consent, plan.price.overCap, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([undefined, false, 19377, 22283]);
    const r = applyPlanEdits(plan, { count: 5000 });
    expect(r).toMatchObject({ ok: false, code: "over_cap" });
    expect(!r.ok && r.price?.overCap).toBe(true);
    expect(applyPlanEdits(plan, { count: 5000 })).toEqual(r);
    const big = assemble(newsPositive(5000));
    expect([big.stages[0].paid_sources?.paid_only, big.stages[0].paid_consent, big.price.overCap]).toEqual([true, undefined, true]);
    const typed = applyPlanEdits(big, { stages: [{ key: "items", paid_sources: true }] });
    expect(typed).toMatchObject({ ok: false, code: "over_cap" });
  });
});

describe("M5 / M6: the sealed sides restore the paging flag and the parent's carry keys", () => {
  it("M5: a paged paid alternate: switch on sets catalog_paging, switch off restores the free side's flag", () => {
    const plan = assemble(mk(ep(FREE_YT), { alts: [alt(ep(PAID_COMMENTS), 0.0009)] }));
    expect(plan.stages[0].engine?.catalog_paging).toBeUndefined();
    expect(on(plan).stages[0].engine?.catalog_paging).toBe(true);
    expect(on(plan).stages[0]).toMatchObject(bare(assemble(mk(ep(FREE_YT), { alts: [alt(ep(PAID_COMMENTS), 0.0009)] }), todayCat).stages[0]));
    expect(off(on(plan)).stages[0]).toEqual(plan.stages[0]);
  });

  it("M6: a child stage whose paid fallback binds its own parent field: switch on adds it to the parent's carry keys, switch off restores them exactly", () => {
    const steps = () => [
      mk(ep(FREE_YT), { key: "videos", title: "الفيديوهات" }),
      mk(ep(FREE_COMMENTS), { key: "comments", title: "التعليقات", parent: "videos", parentBinding: { param: "videoId", from: "id" }, alts: [alt(ep(PAID_COMMENTS), 0.0009, { param: "url", from: "video_url" })] }),
    ];
    const plan = assemble(steps());
    const today = assemble(steps(), todayCat);
    expect(plan.stages[1].paid_sources?.on).toBe(false);
    expect(plan.stages[0].carry_keys).toBeUndefined();
    expect(today.stages[0].carry_keys).toEqual(["video_url"]);
    const withPaid = on(plan, "comments");
    expect(withPaid.stages[0].carry_keys).toEqual(today.stages[0].carry_keys);
    expect(bare(withPaid.stages[1])).toEqual(today.stages[1]);
    expect(off(withPaid, "comments").stages).toEqual(plan.stages);
  });
});

describe("M7 / M8: the approved free default runs free; a short delivery is charged per item delivered", () => {
  const CEILING_USD = 0.0094545;
  function executionGateway(plan: PricedPlan, transport?: (o: TregCallOptions) => Promise<any>) {
    const store = createMemoryStore();
    const mission = newMission({ id: "msn_frp", user_id: USER_ID, request_text: "test", status: "executing" });
    store.missions.set(mission.id, mission);
    const { recorder, commit } = fakeRecorder({});
    const client: any = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
    const budget = createJobCallBudget({ ceilingUsd: CEILING_USD, spentUsd: 0 });
    const wire: Array<{ endpointId: string; routeMaxCostUsd: unknown }> = [];
    const call = vi.fn(async (o: TregCallOptions) => { wire.push({ endpointId: o.endpointId, routeMaxCostUsd: o.routeMaxCostUsd }); return transport ? transport(o) : tregResult({ results: [{ id: "r1", title: "row 1" }] }, 0); });
    const gateway = createGateway({ ...executionGatewayLimitsOf(plan, catalog), store, client, missionId: mission.id, userId: USER_ID, jobId: "job_frp", phase: "execution", access: NOT_ADMIN, catalog, budget, recorder, commit, call, defaultPurpose: "test", counter: { seq: 0 } } as any);
    return { gateway, call, wire };
  }

  it("M7: approve the free default: hold 13; the free scope with zero spend; every call goes out at ceiling 0 (`X-Treg-Route-Max-Cost: 0` on the real client); the sealed paid tool is refused before any request", async () => {
    const plan = assemble(ytSplit());
    expect((await approveWith(plan)).r).toMatchObject({ ok: true, reservePoints: 13, unitPricePoints: F });
    expect([...providerFreeScopeOf(plan, catalog)!]).toEqual([FREE_YT]);
    expect(executionGatewayLimitsOf(plan, catalog)).toMatchObject({ zeroSpendOnly: true });
    const headers: Array<Record<string, string>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      headers.push({ ...init.headers });
      return new Response(JSON.stringify({ results: [{ id: "r1", title: "row 1" }] }), { status: 200, headers: { "content-type": "application/json", "x-treg-cost-micro": "0", "x-treg-call-id": "c1" } });
    }));
    const { gateway, call, wire } = executionGateway(plan, (o) => executeTregCall({ ...o, token: "test-token", baseUrl: "http://treg.invalid" }));
    for (const q of ["a", "b"]) expect(await gateway.tregCall({ endpoint_id: FREE_YT, params: { part: "snippet", q } })).toMatchObject({ ok: true });
    expect(wire.map((w) => w.routeMaxCostUsd)).toEqual([0, 0]);
    expect(headers.map((h) => h["X-Treg-Route-Max-Cost"])).toEqual(["0", "0"]);
    expect(await gateway.tregCall({ endpoint_id: PAID_YT, params: { query: "AI" } })).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("M8: free short: 1 item approved, delivered 1 -> 6 (1 back); 2 approved, delivered 1 -> 6 of 13; delivered 0 -> 0", () => {
    const one = assemble(ytSplit()).price;
    expect(triple(edit(assemble(ytSplit()), { count: 1 }))).toEqual([F, 6, 7]);
    expect(settlementCharge({ deliveredUnits: 1, unitPricePoints: F, reservedPoints: 7, maxChargePoints: 6 })).toEqual({ chargedPoints: 6, releasedPoints: 1 });
    expect(settlementCharge({ deliveredUnits: 1, unitPricePoints: F, reservedPoints: one.reservePoints, maxChargePoints: one.maxChargePoints })).toEqual({ chargedPoints: 6, releasedPoints: 7 });
    expect(settlementCharge({ deliveredUnits: 0, unitPricePoints: F, reservedPoints: 13, maxChargePoints: 11 })).toEqual({ chargedPoints: 0, releasedPoints: 13 });
  });
});

describe("M9 / M15 / M16 (D-0458): a paid-only free-bound stage runs today's recipe at today's price and approves WITHOUT consent", () => {
  it("M9: primary paid while the catalog has a documented-free source of the same capability: paid only, no consent mark, no switch in the editor, approvable at today's price with 0 taps; the free side is refused", async () => {
    const b = () => mk(ep(PAID_NEWS), { sample: 0.0009 });
    const plan = assemble(b());
    const today = assemble(b(), todayCat);
    expect([plan.stages[0].paid_consent, plan.stages[0].paid_sources?.on, plan.stages[0].paid_sources?.paid_only]).toEqual([undefined, true, true]);
    expect(bare(plan.stages[0])).toEqual(today.stages[0]);
    expect(plan.price).toEqual(today.price);
    expect(pendingPaidStages(plan)).toEqual([]);
    expect(planEditorView(plan).stages[0].paid_sources).toBeUndefined();
    expect((await approveWith(plan)).r).toMatchObject({ ok: true, reservePoints: today.price.reservePoints });
    // a plan stored BEFORE D-0458 still carries "pending" on its paid-only stage: it approves the same, with no tap, at the same price
    const storedBefore = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    storedBefore.stages[0].paid_consent = "pending";
    expect(pendingPaidStages(storedBefore)).toEqual([]);
    expect((await approveWith(storedBefore)).r).toMatchObject({ ok: true, reservePoints: today.price.reservePoints });
    expect(applyPlanEdits(plan, { stages: [{ key: "items", paid_sources: false }] })).toEqual({ ok: false, errorAr: PAID_SOURCES_REQUIRED_AR });
  });

  it("M15 (P0-1, HoCR r2; D-0458): the documented-free news primary whose page REPORTED USD 0.0009: today's 78/90 (1 item) and 85/98 (2), approvable at exactly those with no consent", async () => {
    for (const [rows, max, hold] of [[1, 78, 90], [2, 85, 98]] as const) {
      const plan = assemble(newsPositive(rows));
      const today = assemble(newsPositive(rows), todayCat);
      // MA7: a documented-free primary whose own page reported a charge is NOT proved free, and has no free side
      expect(planner.primaryProvedFree(newsPositive(rows), catalog)).toBe(false);
      expect(planner.freeRouteSplit(mk(ep(FREE_NEWS), { sample: 0.0009, rows, alts: [alt(ep(FREE_NEWS), 0)] }), catalog)).toBeNull();
      expect([plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([max, hold]);
      expect(plan.price).toEqual(today.price);
      expect(repriceStoredPlan(plan)).toMatchObject({ maxChargePoints: max, reservePoints: hold });
      expect([plan.stages[0].paid_sources?.paid_only, plan.stages[0].paid_consent]).toEqual([true, undefined]);
      expect((await approveWith(plan)).r).toMatchObject({ ok: true, reservePoints: hold });
    }
  });

  it.each([["no measured page", null], ["an unknown charge", Number.NaN]] as const)("M16 (P0-1; D-0458): the free primary with %s is unproved: paid only, today's price, approvable without consent", async (_id, sample) => {
    const plan = assemble(mk(ep(FREE_NEWS), { sample }));
    const today = assemble(mk(ep(FREE_NEWS), { sample }), todayCat);
    expect([plan.stages[0].paid_sources?.paid_only, plan.stages[0].paid_consent]).toEqual([true, undefined]);
    expect(plan.price).toEqual(today.price);
    expect((await approveWith(plan)).r).toMatchObject({ ok: true, reservePoints: today.price.reservePoints });
    // the proof functions themselves (MA6: the split re-checks its primary; MA8: a missing sample is never proved), with a paid alternate whose free side would otherwise prove on its own
    const withAlt = mk(ep(FREE_NEWS), { sample, alts: [alt(ep(FREE_NEWS), 0)] , rows: 2 });
    expect(planner.primaryProvedFree(withAlt, catalog)).toBe(false);
    expect(planner.freeRouteSplit(mk(ep(FREE_NEWS), { sample, alts: [alt(ep(PAID_NEWS), 0.0009)] }), catalog)).toBeNull();
  });
});

describe("M17 / M18 / M19: the free claim binds to the final stored stage", () => {
  it("M17: primary measured 0 + an alternate with an UNKNOWN charge + a web fallback: the default drops both (6/7 for 1 item, 11/13 for 2); only the paid side carries them; switching on is that stage's consent", () => {
    const b = (rows: number) => mk(ep(FREE_NEWS), { alts: [alt(ep(PAID_NEWS), Number.NaN)], web: true, rows });
    for (const [rows, max, hold] of [[1, 6, 7], [2, 11, 13]] as const) {
      const plan = assemble(b(rows));
      expect([plan.price.providerFree, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, max, hold]);
      expect(plan.stages[0].engine?.alternatives).toBeUndefined();
      expect(plan.stages[0].paid_sources?.with_paid.alternatives.map((a) => a.endpoint_id)).toEqual([PAID_NEWS, WEB_FALLBACK.id]);
      expect(plan.stages[0].paid_sources?.with_paid.paid_option_seen).toBe(true);
      expect(on(plan).stages[0].paid_consent).toBe("given");
    }
  });

  it("M18 (control): a zero-charge free route stays 6/7 for 1 item and 11/13 for 2, approvable with NO consent; the final stored stage proves itself free", async () => {
    for (const [rows, max, hold] of [[1, 6, 7], [2, 11, 13]] as const) {
      const plan = assemble(mk(ep(FREE_NEWS), { rows }));
      expect([plan.price.providerFree, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, max, hold]);
      expect(plan.stages[0].paid_sources).toBeUndefined();
      expect(storedFreeScopeHolds(plan.stages[0])).toBe(true);
      expect((await approveWith(JSON.parse(JSON.stringify(plan)))).r).toMatchObject({ ok: true, reservePoints: hold });
    }
  });

  it.each([
    ["a measured cost above zero", (s: PricedStage) => { s.measured_cost_per_row_usd = 0.0005; }],
    ["an alternative the proof does not count", (s: PricedStage) => { s.engine!.alternatives = [{ endpoint_id: FREE_NEWS, params: { q: "x" }, cursor_param: null, map_code: "return []", map_file_id: "page" }]; }],
    ["sealed paid evidence", (s: PricedStage) => { s.paid_option_seen = true; }],
  ])("M19: a stored free-side stage tampered with %s (its stored price recomputed to match): approval refuses, 0 holds", async (_id, tamper) => {
    const plan = JSON.parse(JSON.stringify(assemble(newsSplit()))) as PricedPlan;
    tamper(plan.stages[0]);
    plan.price = repriceStoredPlan(plan);
    expect(plan.stages[0].paid_sources?.on).toBe(false);
    expect(storedFreeScopeHolds(plan.stages[0])).toBe(false);
    expect(await approveWith(plan)).toMatchObject({ r: { ok: false, code: "quote_failed" }, holds: 0 });
  });
});

describe("M20 (P0-2, D-0458): consent is per stage, and only a SPLIT stage can wait for it", () => {
  it("A is paid only (its free route charged), B is split: A never waits; B opted in carries its own consent; the plan approves with no tap for A", async () => {
    const plan = assemble([mk(ep(FREE_NEWS), { key: "a", sample: 0.0009, rowsPerPage: 1 }), ytSplit("b")]);
    expect(plan.stages.map((s) => [s.key, s.paid_sources?.on, s.paid_sources?.paid_only ?? null, s.paid_consent ?? null])).toEqual([["a", true, true, null], ["b", false, null, null]]);
    expect(pendingPaidStages(plan)).toEqual([]);
    const optedB = on(plan, "b");
    expect(optedB.stages[1].paid_consent).toBe("given");
    expect(optedB.stages[0]).toEqual(plan.stages[0]);
    expect(pendingPaidStages(optedB)).toEqual([]);
    const done = await approveWith(optedB);
    expect(done.r).toMatchObject({ ok: true });
    expect(done.holds).toBeGreaterThan(0);
  });

  it("counter-case: a SPLIT stage stored on its paid side with its consent PENDING is refused, 0 holds, even next to a paid-only stage; its own consent makes it approvable", async () => {
    const plan = assemble([mk(ep(FREE_NEWS), { key: "a", sample: 0.0009, rowsPerPage: 1 }), ytSplit("b")]);
    const waiting = on(plan, "b");
    waiting.stages[1].paid_consent = "pending";
    expect(pendingPaidStages(waiting)).toEqual(["b"]);
    expect(planEditorView(waiting).stages.map((s) => s.paid_sources?.pending ?? null)).toEqual([null, true]);
    expect(paidSourcesPreview(waiting, "b")).toMatchObject({ pending: true, asks: true });
    expect(await approveWith(waiting)).toMatchObject({ r: { ok: false, code: "paid_consent_pending" }, holds: 0 });
    const confirmed = on(waiting, "b");
    expect(confirmed.stages[1].paid_consent).toBe("given");
    expect(pendingPaidStages(confirmed)).toEqual([]);
    expect((await approveWith(confirmed)).r).toMatchObject({ ok: true });
  });
});

describe("M22–M25 (D-0456, Megz option A): the default is the CHEAPER side, chosen by code at planning and after every edit", () => {
  /** The same plan with the stage forced onto one side (the side's sealed recipe, no consent), re-priced exactly as stored: what a stale or forged stored plan would look like. */
  const forced = (plan: PricedPlan, on: boolean): PricedPlan => {
    const sealed = plan.stages[0].paid_sources!;
    const next = applyPaidSourcesSide(plan, "items", on ? sealed.with_paid : sealed.free_only);
    next.stages[0].paid_sources = { ...sealed, on };
    delete next.stages[0].paid_consent;
    next.price = repriceStoredPlan(next);
    return next;
  };
  const pairs = [["news", newsSplit], ["YouTube", ytN]] as const;

  it("M22: 13 items stay on the free side (72/83, the same as today's card); 14 items run today's recipe at today's price (72/83), no consent asked, approvable; the free side alone would be 77/89", async () => {
    for (const [, f] of pairs) {
      const at13 = assemble(f(13));
      expect([at13.stages[0].paid_sources?.on, at13.price.providerFree, ...triple(at13)]).toEqual([false, true, F, 72, 83]);
      expect(triple(assemble(f(13), todayCat))).toEqual([F, 72, 83]);
      expect((await approveWith(at13)).r).toMatchObject({ ok: true, reservePoints: 83 });
      const at14 = assemble(f(14));
      const today14 = assemble(f(14), todayCat);
      expect([at14.stages[0].paid_sources?.on, at14.stages[0].paid_consent]).toEqual([true, undefined]);
      expect(bare(at14.stages[0])).toEqual(today14.stages[0]);
      expect(at14.price).toEqual(today14.price);
      expect(triple(at14)).toEqual([5.107143, 72, 83]);
      expect(pendingPaidStages(at14)).toEqual([]);
      expect(planEditorView(at14).stages[0].paid_sources).toEqual({ on: true, pending: false, label_ar: PAID_SOURCES_LABEL_AR });
      expect(triple(forced(at14, false)).slice(1)).toEqual([77, 89]);
      expect(await approveWith(at14)).toMatchObject({ r: { ok: true, reservePoints: 83 } });
    }
  });

  it("M22b: 0 charge increases on every count: the card is the lower of the free side and today's card, never above today's", () => {
    for (const [, f] of pairs) for (const n of [1, 2, 5, 12, 13, 14, 15, 20, 50, 100, 1000]) {
      const plan = assemble(f(n));
      const today = assemble(f(n), todayCat);
      const freeOnly = forced(plan, false);
      expect(plan.price.maxChargePoints).toBe(Math.min(freeOnly.price.maxChargePoints, today.price.maxChargePoints));
      expect(plan.price.maxChargePoints).toBeLessThanOrEqual(today.price.maxChargePoints);
      expect(plan.price.reservePoints).toBeLessThanOrEqual(today.price.reservePoints);
    }
  });

  it("M23: an edit that crosses 13 → 14 moves the stage to today's card (no consent), and 14 → 13 back to the free side; through the owner-scoped edit, approvable at each step", async () => {
    for (const [, f] of pairs) {
      const { client, stored } = dbWith(assemble(f(2)));
      expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { count: 14 } })).toMatchObject({ ok: true });
      const up = stored();
      expect([up.stages[0].paid_sources?.on, up.stages[0].paid_consent]).toEqual([true, undefined]);
      expect(triple(up)).toEqual(triple(edit(assemble(f(2), todayCat), { count: 14 })));
      expect(bare(up.stages[0])).toEqual(bare(assemble(f(14)).stages[0]));
      expect((await approveWith(up)).r).toMatchObject({ ok: true, reservePoints: 83 });
      expect(await editPlanForCustomer(client, { id: "msn_frp", userId: WHO, edits: { count: 13 } })).toMatchObject({ ok: true });
      const down = stored();
      expect([down.stages[0].paid_sources?.on, down.price.providerFree, ...triple(down)]).toEqual([false, true, F, 72, 83]);
      expect(down.stages[0].engine?.alternatives).toBeUndefined();
      expect((await approveWith(down)).r).toMatchObject({ ok: true, reservePoints: 83 });
    }
  });

  it("M24: the customer's «use paid sources» is kept across counts (today's card, never above it); a «free only» click is not kept above the crossover (it would cost more)", async () => {
    const consented = edit(on(assemble(newsSplit(2))), { count: 5 });
    expect([consented.stages[0].paid_sources?.on, consented.stages[0].paid_consent]).toEqual([true, "given"]);
    expect(triple(consented)).toEqual(triple(edit(assemble(newsSplit(2), todayCat), { count: 5 })));
    const at14 = assemble(newsSplit(14));
    const clicked = off(at14);
    expect([clicked.stages[0].paid_sources?.on, clicked.stages[0].paid_consent]).toEqual([true, undefined]);
    expect(clicked.price).toEqual(at14.price);
    const preview = paidSourcesPreview(at14, "items");
    expect([preview.pending, preview.asks, preview.price?.maxChargePoints]).toEqual([false, false, 72]);
    // the consent survives a count that would make the free side the cheaper one: the customer asked for the paid sources
    const kept = edit(on(at14), { count: 3 });
    expect([kept.stages[0].paid_sources?.on, kept.stages[0].paid_consent, kept.price.maxChargePoints]).toEqual([true, "given", 72]);
  });

  it("M25: approval re-checks the side: a stored plan on the dearer side (free at 14, or paid without consent at 2) is refused as changed, nothing held", async () => {
    expect(await approveWith(forced(assemble(newsSplit(14)), false))).toMatchObject({ r: { ok: false, code: "plan_changed" }, holds: 0 });
    expect(await approveWith(forced(assemble(newsSplit(2)), true))).toMatchObject({ r: { ok: false, code: "plan_changed" }, holds: 0 });
  });
});

describe("M10 / M11 / M12 / M13 / M14: what does not change, and what an edit cannot do", () => {
  it("M10: a paid-only request (no free source of that capability): no new field, identical to today, approvable", async () => {
    const plan = assemble(mk(ep(PAID_ONLY), { sample: 0.002 }));
    const today = assemble(mk(ep(PAID_ONLY), { sample: 0.002 }), todayCat);
    expect(plan).toEqual(today);
    expect(JSON.stringify(plan)).not.toMatch(/paid_sources|paid_consent/);
    expect((await approveWith(plan)).r).toMatchObject({ ok: true });
  });

  it("M11: a listed plan: no new field, the listed tariff", () => {
    const listed = { unitPoints: 5, nounAr: "فيديو" };
    const plan = assemble(ytSplit(), catalog, listed);
    expect(JSON.stringify(plan)).not.toMatch(/paid_sources|paid_consent/);
    expect(plan.price).toEqual(assemble(ytSplit(), todayCat, listed).price);
    expect([plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([10, 10]);
  });

  it("M12: a stored plan without the new fields re-prices and approves as before", async () => {
    const stored = JSON.parse(JSON.stringify(assemble(ytSplit(), todayCat))) as PricedPlan;
    expect(repriceStoredPlan(stored)).toEqual(stored.price);
    expect((await approveWith(stored)).r).toMatchObject({ ok: true, reservePoints: stored.price.reservePoints });
  });

  it("M13: forged edits: a non-boolean, a stage without the switch, extra ids in the edit (ignored: only the sealed side is applied)", () => {
    const plan = assemble(newsSplit());
    expect(applyPlanEdits(plan, { stages: [{ key: "items", paid_sources: "yes" }] })).toEqual({ ok: false, errorAr: "تعذّر قراءة تعديلك. حاول مرة أخرى." });
    const plain = assemble(mk(ep(PAID_ONLY)));
    expect(applyPlanEdits(plain, { stages: [{ key: "items", paid_sources: true }] })).toEqual({ ok: false, errorAr: PAID_SOURCES_NONE_AR });
    const forged = edit(plan, { stages: [{ key: "items", paid_sources: true, endpoint_id: PAID_YT, alternatives: [{ endpoint_id: PAID_YT }], free_option_ids: [PAID_YT], free_alternatives: 9 }] });
    expect(forged).toEqual(on(plan));
    expect(forged.stages[0].engine?.alternatives).toEqual(plan.stages[0].paid_sources?.with_paid.alternatives);
  });

  it("M14: a free primary with a PAID measured query variant of its own tool: the default drops it (5.5 / 11); the paid side keeps the evidence (35.75 / 72)", () => {
    const variant = { part: "snippet", q: "AI" };
    const b = () => mk(ep(FREE_YT), { more: [variant], variantCharges: [0.0009] });
    const plan = assemble(b());
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints]).toEqual([true, F, 11]);
    expect(plan.stages[0].engine?.alternatives).toBeUndefined();
    const withPaid = on(plan);
    expect([withPaid.price.unitPricePoints, withPaid.price.maxChargePoints]).toEqual([35.75, 72]);
    expect(withPaid.stages[0].paid_option_seen).toBe(true);
    expect(bare(withPaid.stages[0])).toEqual(assemble(b(), todayCat).stages[0]);
  });
});

describe("M21 and the copy", () => {
  it("M21: ONE definition of the page-size input names, imported by the gateway, the exploration, the validation (no copy)", () => {
    expect(LIMIT_PARAM_NAMES).toEqual(["limit", "count", "page_size", "per_page", "size", "num", "max_results", "maxItems", "max_items", "n", "Count", "pageSize", "perPage"]);
    for (const f of ["agent/src/gateway.ts", "src/lib/modelPlanner/exploration.ts", "src/lib/modelPlanner/validate.ts"]) {
      const text = readFileSync(f, "utf8");
      expect(text).toMatch(/import \{ LIMIT_PARAM_NAMES( as LIMIT_NAMES)? \} from "[./]*(src\/lib\/)?treg\/limitParamNames"/);
      expect(text).not.toContain('"max_results", "maxItems"');
    }
  });

  it("A5: the four lines pass the customer-text check, carry no number and no «صف»", () => {
    for (const line of [PAID_SOURCES_LABEL_AR, PAID_SOURCES_NONE_AR, PAID_SOURCES_REQUIRED_AR, PAID_SOURCES_OVER_CAP_AR]) {
      expect(checkCustomerText(line).issues).toEqual([]);
      expect(line).not.toMatch(/[0-9٠-٩]|صف/);
    }
  });
});
