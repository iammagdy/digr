import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { checkOptions } from "../agent/src/llmPlanner/planner";
import { createGateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { approveMissionOnce } from "../src/lib/agentMission/approval";
import { approveForCustomer, loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { getValidatedAdditions } from "../src/lib/treg/blockList";
import { CATALOG_PRICE_REV, loadTregCatalog } from "../src/lib/treg/catalog";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { fakeRecorder, makeHarness, NOT_ADMIN, tregResult } from "./helpers/agentHarness";
import { createMemoryDb } from "./helpers/memoryDb";

/**
 * DT-20261230-held-card-guard: a card made before a tool was held, or whose stored step lacks a required input, is never approved and never held; every card that can run today stays approvable at the
 * same price. The customer line is written out here, so this file runs on the base too.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const UNAVAILABLE_AR = "الخدمة التي تحتاجها هذه الخطة غير متاحة الآن، ولم يُحجز شيء من رصيدك. أعد إرسال الطلب لنجهّز لك خطة جديدة، وقد نستخدم فيها خدمة أخرى.";
const PRICE_CHANGED_AR = "تغيّر سعر الخطة عن المخزّن؛ أعد التخطيط.";
const catalog = loadTregCatalog();
const HELD = "treg.ai-search.perplexity.answer"; // held by data/treg/endpoint_holds.json, not withdrawn
const BLOCKED = "tikhub.x.douyin-douplus-fetch-talent-categories"; // policy-blocked
const WITHDRAWN = "companyenrich.companies.similar";
const LIVE = "openmart.companies.search"; // no required input
const NEEDS_QUERY = "x.x.search-posts-all";
const NEEDS_PART_AND_PARENT = "youtube.youtube.video.comments"; // part, videoId
const NO_PRICE = "openmart.businesses.search.ids";
const POLL = "crawl4ai.web.crawl.status";
const JOB = "crawl4ai.web.crawl"; // a job: the run seals its size input (max_pages)
const USER = "user_held";

const call = (endpoint_id: string, params: Record<string, unknown> = {}) => ({ endpoint_id, params, cursor_param: null, map_code: "return []", map_file_id: "page" });
const engine = (endpoint_id: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ ...call(endpoint_id, params), parent_binding: null, built_by: "code", ...extra });
const stage = (endpoint_id: string, extra: Record<string, unknown> = {}): PricedStage => ({
  key: "s", title_ar: "الشركات", planned_rows: 10, expected_rows: 10, parent_key: null, deliver: true, endpoint_id, columns: [{ key: "name", title_ar: "الاسم" }],
  sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.01, yield_share: 1, review_share: 0, ...extra,
} as unknown as PricedStage);
/** A stored card, priced by the code's own re-pricing (what approval compares the stored price with). */
const card = (stages: PricedStage[], extra: Record<string, unknown> = {}): PricedPlan => {
  const plan = { summary_ar: "شركات", stages, price: { ...priceMissionByCode(stagePriceInputs(stages)), pricedUnder: CATALOG_PRICE_REV }, ...extra } as unknown as PricedPlan;
  return { ...plan, price: { ...repriceStoredPlan(plan), pricedUnder: CATALOG_PRICE_REV } };
};
const tool = (id: string) => ({ id, usd: 0.001, inputs: [] });
const step = (lists: Record<string, unknown>) => ({ contact_steps: [{ kind: "email", stage_key: "s", column_key: "email", status_key: "email_status", per_person_usd: 0.001, finders: [], ...lists }] });
const bound = (params: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  card([stage(LIVE, { key: "p" }), stage(NEEDS_PART_AND_PARENT, { parent_key: "p", engine: engine(NEEDS_PART_AND_PARENT, params, { parent_binding: { param: "videoId", from: "id", ...extra } }) })]);

const REFUSED: Array<[string, PricedPlan]> = [
  ["the main tool is held", card([stage(HELD)])],
  ["the main tool is held, a live alternate does not keep it", card([stage(HELD, { engine: engine(HELD, {}, { alternatives: [call(NEEDS_QUERY, { query: "q" })] }) })])],
  ["the main tool is policy-blocked", card([stage(BLOCKED)])],
  ["a second stage is held", card([stage(LIVE), stage(HELD, { key: "t" })])],
  ["a required input is absent", card([stage(NEEDS_QUERY, { engine: engine(NEEDS_QUERY, {}) })])],
  ["a required input is blank space only", card([stage(NEEDS_QUERY, { engine: engine(NEEDS_QUERY, { query: "  \t " }) })])],
  ["one of two named sources lacks a required input", card([stage(NEEDS_QUERY, { engine: engine(NEEDS_QUERY, { query: "a" }, { sources: [{ name: "a", params: { query: "a" } }, { name: "b", params: {} }] }) })])],
  ["a child lacks a required input the parent row does not give", bound({})],
  ["every finder of a contact step is held", card([stage(LIVE)], step({ finders: [tool(HELD), tool(BLOCKED)] }))],
  ["the tool of the sealed recipe is held", card([stage(LIVE, { engine: engine(HELD) })])],
  ["the main tool has no usable price", card([stage(NO_PRICE)])],
  ["the main tool is a job's status read", card([stage(POLL)])],
];
const APPROVABLE: Array<[string, PricedPlan]> = [
  ["a held alternate", card([stage(NEEDS_QUERY, { engine: engine(NEEDS_QUERY, { query: "q" }, { alternatives: [call(HELD)] }) })])],
  ["one of two finders held", card([stage(LIVE)], step({ finders: [tool(HELD), tool(LIVE)] }))],
  ["the finder is held, an alternate finder is live", card([stage(LIVE)], step({ finders: [tool(HELD)], alternates: [tool(LIVE)] }))],
  ["the finder is held, a company phone search is live", card([stage(LIVE)], step({ kind: "phone", finders: [tool(HELD)], company_phone: [tool(LIVE)] }))],
  ["only the verifier of a step with no search tool is held", card([stage(LIVE)], step({ verifiers: [tool(HELD)] }))],
  ["the parent row gives the missing input", bound({ part: "snippet" })],
  ["a fallback field of the parent row gives it", bound({ part: "snippet" }, { param: "url", from: "url", fallbacks: [{ param: "videoId", from: "id" }] })],
  ["another bound field of the parent row gives the second required input", bound({}, { also: [{ param: "part", from: "name" }] })],
  ["a stored step without a sealed recipe", card([stage(NEEDS_QUERY)])],
  ["a tool the catalog does not know is not judged here", card([stage("fixture.companies.live", { engine: engine("fixture.companies.live") })])],
];

describe("approval", () => {
  it.each(REFUSED)("refused before any quote or hold: %s", async (_name, plan) => {
    const m = fakeMoneyClient();
    expect(await approveMission(m.client, { id: "msn_h", user_id: USER, plan })).toEqual({ ok: false, code: "plan_changed", messageAr: UNAVAILABLE_AR });
    expect(m.calls).toEqual([]);
    expect([...m.jobs.values()]).toEqual([]);
  });

  it.each(APPROVABLE)("approves and holds the card's own price: %s", async (_name, plan) => {
    const m = fakeMoneyClient();
    expect(await approveMission(m.client, { id: "msn_h", user_id: USER, plan })).toMatchObject({ ok: true, reservePoints: plan.price.reservePoints, unitPricePoints: plan.price.unitPricePoints });
  });

  it("a withdrawn tool keeps today's price line, on approval and on the page", async () => {
    const m = fakeMoneyClient();
    const plan = card([stage(WITHDRAWN)]);
    expect(await approveMission(m.client, { id: "msn_h", user_id: USER, plan })).toEqual({ ok: false, code: "plan_changed", messageAr: PRICE_CHANGED_AR });
    const db = createMemoryDb();
    const client: any = { from: (t: string) => db.from(t), rpc: vi.fn() };
    db.seed("missions", [{ id: "msn_h", user_id: USER, status: "plan_ready", request_text: "شركات", plan, plan_public: { summary_ar: "شركات", stages: [] }, created_at: "2026-12-29T10:00:00Z", updated_at: "2026-12-29T10:00:00.000Z" }]);
    const page = await loadCustomerMission(client, { id: "msn_h", userId: USER });
    if (!page.ok) throw new Error("no page");
    expect(page.view.affordability).not.toHaveProperty("toolUnavailable");
    const answer = await approveForCustomer(client, { id: "msn_h", userId: USER, isGuest: false, emailVerified: true, approvalVersion: page.view.approvalVersion });
    expect(answer).toMatchObject({ ok: false, status: 409 });
    expect(JSON.stringify(answer)).not.toContain(UNAVAILABLE_AR);
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("the customer's page shows the line with no price and no approve button, the approve request answers 409, and nothing moves", async () => {
    const db = createMemoryDb();
    const m = fakeMoneyClient();
    const rpc = vi.fn(withAtomicMissionApproval(db, m).rpc);
    const client: any = { from: (t: string) => db.from(t), rpc };
    db.seed("missions", [{ id: "msn_h", user_id: USER, status: "plan_ready", request_text: "شركات", plan: card([stage(HELD, { planned_rows: 5, expected_rows: 5 })]), plan_public: { summary_ar: "شركات", stages: [] }, created_at: "2026-12-29T10:00:00Z", updated_at: "2026-12-29T10:00:00.000Z" }]);
    const page = await loadCustomerMission(client, { id: "msn_h", userId: USER });
    if (!page.ok) throw new Error("no page");
    expect(page.view.affordability).toMatchObject({ mode: "edit", toolUnavailable: true, reservePoints: null });
    const markup = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: page.view as any, isGuest: false, authoritative: true, onAct: () => undefined } as any));
    expect(markup).toContain(UNAVAILABLE_AR);
    expect(markup).toContain('data-testid="agent-replan"');
    expect(markup).not.toContain('data-testid="agent-approve"');
    expect(await approveForCustomer(client, { id: "msn_h", userId: USER, isGuest: false, emailVerified: true, approvalVersion: page.view.approvalVersion })).toMatchObject({ ok: false, status: 409, error: UNAVAILABLE_AR });
    // the admin approvals come through approveMissionOnce: refused before the trial admission
    expect(await approveMissionOnce(client, { id: "msn_h", actorId: "admin", expectUserId: USER } as any)).toMatchObject({ ok: false, status: 409, error: UNAVAILABLE_AR, code: "plan_changed" });
    expect(rpc.mock.calls).toEqual([]);
    expect(m.calls).toEqual([]);
  });
});

const fill = (i: any): unknown => Array.isArray(i.enum) && i.enum.length ? i.enum[0] : i.type === "integer" || i.type === "number" ? Math.max(1, i.minimum ?? 1) : i.type === "boolean" ? true : /array/.test(i.type) ? ["x"] : i.type === "object" ? { a: "x" } : "x";

describe("no false refusal over the whole catalog", () => {
  it("every option the planner accepts and the gateway sends makes a card that approves", async () => {
    let accepted = 0, sends = 0;
    const falseRefusals: string[] = [];
    for (const e of catalog.byId.values()) {
      const params = Object.fromEntries(e.inputs.filter((i) => i.required).map((i) => [i.name, fill(i)]));
      const option = checkOptions({ options: [{ endpoint_id: e.id, params }] }, [e], false)[0];
      if (!option) continue;
      accepted++;
      const h = makeHarness({ phase: "execution", budgetUsd: 500, dailyCapUsd: 100000, responses: [tregResult({ data: [] }, 0)] });
      await h.gateway.tregCall({ endpoint_id: e.id, params: { ...option.params } });
      if (h.call.mock.calls.length === 0) continue;
      sends++;
      const plan = card([stage(e.id, { engine: engine(e.id, option.params, { cursor_param: option.cursor }) })]);
      if (!(await approveMission(fakeMoneyClient().client, { id: "msn_h", user_id: USER, plan })).ok) falseRefusals.push(e.id);
    }
    expect(falseRefusals).toEqual([]);
    expect([accepted, sends]).toEqual([3255, 2872]);
  }, 600_000);
});

describe("the rule", () => {
  it("calls a tool gone exactly when the gateway refuses to call it at all, on every tool of the catalog", async () => {
    const { toolCanBeCalled } = await import("../src/lib/agentMission/catalogPriceGuard");
    const disagree: string[] = [];
    for (const id of catalog.byId.keys()) {
      if (getValidatedAdditions().byId.has(id)) continue; // called only through its funded recipe, never by a plain call
      const h = makeHarness({ phase: "execution", responses: [tregResult({ data: [] }, 0)] });
      const r: any = await h.gateway.tregCall({ endpoint_id: id, params: {} });
      if ((r.refused === "blocked" || r.refused === "not_sellable") === toolCanBeCalled(id)) disagree.push(id);
    }
    expect(disagree).toEqual([]);
  }, 600_000);

  it("does not count what the run fills itself (a job's size) and does not judge a funded stage", async () => {
    const { planCannotRun } = await import("../src/lib/agentMission/catalogPriceGuard");
    const job = catalog.byId.get(JOB)!;
    // no job tool of today's catalog lists its size as required, so this copy of the catalog does
    const strict = { ...catalog, byId: new Map(catalog.byId).set(JOB, { ...job, inputs: [{ name: "max_pages", type: "integer", required: true }] as unknown as typeof job.inputs }) } as typeof catalog;
    expect(planCannotRun({ stages: [stage(JOB, { engine: engine(JOB) })] }, strict)).toBe(false);
    expect(planCannotRun({ stages: [stage(NEEDS_QUERY, { engine: engine(NEEDS_QUERY, {}, { funded_recipe_version: 1 }) })] })).toBe(false);
    expect(planCannotRun({ stages: [stage(NEEDS_QUERY, { execution_funding: {}, engine: engine(NEEDS_QUERY) })] })).toBe(false);
  });
});

describe("the gateway", () => {
  it("a required input of blank space only is missing: nothing is sent", async () => {
    const h = makeHarness({ phase: "execution", responses: [tregResult({ data: [] }, 0.001)] });
    expect(await h.gateway.tregCall({ endpoint_id: NEEDS_QUERY, params: { query: "   " } })).toMatchObject({ ok: false, refused: "missing_params" });
    expect(h.call).not.toHaveBeenCalled();
  });

  it.each([["policy-blocked", BLOCKED], ["the second blocked id of the same class", "tikhub.x.douyin-douplus-fetch-talents-by-category"], ["held", HELD], ["unknown to the catalog", "tikhub.x.no-such-tool"]])("the log of a refused call keeps no typed value (%s)", async (_name, id) => {
    const h = makeHarness({ phase: "execution", responses: [] });
    await h.gateway.tregCall({ endpoint_id: id, params: { cookie: "SYNTHETIC-MARKER-4471", keyword: "SYNTHETIC-MARKER-4471" } });
    const rows = JSON.stringify(h.store.calls);
    expect(rows).toContain(id);
    expect(rows).not.toContain("SYNTHETIC-MARKER");
  });
});

describe("a mission approved before the hold, now running", () => {
  const alt = (q: string, id = NEEDS_QUERY) => ({ ...call(id, { query: q }), map_code: "return inputs.page" });
  const running = (main: string, alts: unknown[]) => card([stage(main, { engine: engine(main, { query: "q" }, { cursor_param: null, map_code: "return inputs.page", alternatives: alts }) })], { compiled: { by: "compiler", platform: "x", promises: {}, conditions: {} } });
  const child = (main: string, alts: Array<[string, string]>, parentCount = 1, title = "الشركات") => {
    const by = (from: string) => ({ param: "query", from });
    const parents = stage(LIVE, { key: "p", planned_rows: parentCount, deliver: false, columns: [{ key: "name", title_ar: "الاسم" }, { key: "web", title_ar: "الموقع" }], engine: engine(LIVE, {}, { map_code: "return inputs.page" }) });
    const posts = stage(main, { title_ar: title, parent_key: "p", per_parent_rows: 10 / parentCount, engine: engine(main, {}, { map_code: "return inputs.page", parent_binding: by("name"), alternatives: alts.map(([id, from]) => ({ ...alt("", id), params: {}, parent_binding: by(from) })) }) });
    return card([parents, posts], { compiled: { by: "compiler", platform: "x", promises: {}, conditions: {} } });
  };
  /** The child run's source: one parent, and ten children only for the read that binds the parent's "web" field. */
  const childSource = async (o: any) => tregResult({ data: o.endpointId === LIVE ? [{ id: "p1", name: "acme", web: "acme-web" }] : o.params.query === "acme-web" ? Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, name: `c${i}` })) : [] }, 0.001);

  /** Two parents, four children each. */
  const twoParents = async (o: any) => tregResult({ data: o.endpointId === LIVE ? ["a", "b"].map((n) => ({ id: n, name: n, web: `${n}-web` })) : Array.from({ length: 4 }, (_, i) => ({ id: `${o.params.query}${i}`, name: `${o.params.query}${i}` })) }, 0.001);

  async function run(plan: PricedPlan, source?: (o: any) => Promise<any>) {
    const money = fakeMoneyClient({ balance: 10_000 });
    const approved = await approveMission(money.client, { id: "msn_h", user_id: USER, plan: card([stage(LIVE)]) });
    if (!approved.ok) throw new Error(approved.code);
    const store = createMemoryStore();
    store.missions.set("msn_h", newMission({ id: "msn_h", user_id: USER, request_text: "شركات", plan, status: "executing", worker_id: "w", job_id: approved.jobId, quote_id: approved.quoteId, lease_until: new Date(Date.now() + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints }));
    money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const sent = vi.fn(source ?? (async (o: any) => tregResult({ data: Array.from({ length: /alt/.test(JSON.stringify(o.params)) ? 10 : 4 }, (_, i) => ({ id: `${JSON.stringify(o.params)}-${i}`, name: `n${i} ${JSON.stringify(o.params)}` })) }, 0.001)));
    const deps = { store, client: money.client, ownerId: "w", call: sent, recorder: rec.recorder, commit: rec.commit, catalog, driver: { run: async () => { throw new Error("model"); } }, models: { execution: "fixture" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, sandbox: async (_c: string, inputs: any) => ({ ok: true, resultJson: JSON.stringify((Object.values(inputs)[0] as any)?.data ?? []), logs: [] }) } as unknown as RunnerDeps;
    await runExecution(deps, { ...store.missions.get("msn_h")! });
    const m = store.missions.get("msn_h")!;
    return { delivered: m.delivered_units, charged: m.charged_points, held: approved.reservePoints, balance: money.balance(), ids: sent.mock.calls.map((c: any) => c[0].endpointId as string), told: store.events.map((e) => e.message_ar) };
  }

  it("a held alternate is skipped and the next permitted one is used", async () => {
    const r = await run(running(NEEDS_QUERY, [alt("alt1", HELD), alt("alt2")]));
    expect(r.ids).not.toContain(HELD);
    expect(r.ids.length).toBe(2);
    expect(r.delivered).toBe(10);
  });

  it("a held main tool is not called and a permitted alternate delivers", async () => {
    const r = await run(running(HELD, [alt("alt1")]));
    expect(r.ids).toEqual([NEEDS_QUERY]);
    expect(r.delivered).toBe(10);
  });

  it.each<[string, PricedPlan, string[]]>([
    ["a held child tool is not called and the alternate reads the parent", child(HELD, [[NEEDS_QUERY, "web"]]), [LIVE, NEEDS_QUERY]],
    ["a held child alternate is skipped and the one after it reads the parent", child(NEEDS_QUERY, [[HELD, "web"], [NEEDS_QUERY, "web"]]), [LIVE, NEEDS_QUERY, NEEDS_QUERY, NEEDS_QUERY]], // the main tool is read twice (its own retry), then the second alternate
    ["a held alternate does not use up the single alternate of a people search", child(HELD, [[HELD, "web"], [NEEDS_QUERY, "web"]], 1, "الأشخاص"), [LIVE, NEEDS_QUERY]],
  ])("%s", async (_name, plan, ids) => {
    const r = await run(plan, childSource);
    expect(r.ids).toEqual(ids);
    expect(r.delivered).toBe(10);
  });

  it.each<[string, PricedPlan, PricedPlan, ((o: any) => Promise<any>) | undefined]>([
    ["a whole-list tool", running(NEEDS_QUERY, [alt("alt1", HELD)]), running(NEEDS_QUERY, []), undefined],
    ["a child tool with two parents", child(NEEDS_QUERY, [[HELD, "web"]], 2), child(NEEDS_QUERY, [], 2), twoParents],
  ])("a held alternate with no tool after it changes nothing: %s", async (_name, withHeld, without, source) => {
    const [a, b] = [await run(withHeld, source), await run(without, source)];
    expect([a.ids, a.delivered, a.charged, a.told]).toEqual([b.ids, b.delivered, b.charged, b.told]);
    expect(a.delivered).toBeGreaterThan(0);
  });

  it("with no permitted tool nothing is sent, nothing is charged and the whole hold returns", async () => {
    const r = await run(running(HELD, []));
    expect([r.ids, r.delivered, r.charged, r.balance]).toEqual([[], 0, 0, 10_000]);
  });
});

it("the planner drops an option whose required input is blank space only", () => {
  const e = catalog.byId.get(NEEDS_QUERY)!;
  expect(checkOptions({ options: [{ endpoint_id: e.id, params: { query: "   " } }] }, [e], false)).toEqual([]);
  expect(checkOptions({ options: [{ endpoint_id: e.id, params: { query: "a" } }] }, [e], false)).toHaveLength(1);
});
