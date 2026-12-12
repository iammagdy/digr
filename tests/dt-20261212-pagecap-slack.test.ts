import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../agent/src/workbook", async (orig) => (await import("./helpers/keepSummary")).keepSummaryModule(await orig<typeof import("../agent/src/workbook")>()));
import { createFakeDriver } from "../agent/src/fakeDriver";
import { createGateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runExecution, runPlanning, type RunnerDeps } from "../agent/src/runMission";
import { countProofFromWords, seedCountConfirmation } from "./helpers/countSeed";
import { DEFAULT_PEOPLE_PER_PARENT } from "../src/lib/agentMission/quantity";
import { effectiveJobPointsCap } from "../src/lib/jobPointsCap";
import { executeTregCall } from "../src/functions/shared/tregClient";
import { setValidatedAdditionsForTest, validateCatalogAdditions } from "../src/lib/treg/blockList";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { pendingPaidStages } from "../src/lib/agentMission/plan";
import { executionBudgetUsd, settlementCharge } from "../src/lib/agentMission/price";
import { fundedPriceOf } from "../src/lib/fundedFit";
import { DEFAULT_MISSION_PRICING_SETTINGS, MISSION_PRICING_SETTING_KEY } from "../src/lib/missionPricing";
import { NOT_ADMIN, USER_ID, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

const SEARCH = "getleadsio.companies.search";
const COUNT = `${SEARCH}.count`;
const COLUMNS = `${SEARCH}.columns`;
const ENRICH = "getleadsio.companies.enrich";
const IDS = [SEARCH, COUNT, COLUMNS, ENRICH];
const MANIFEST = JSON.parse(readFileSync("data/treg/sellable_additions.json", "utf-8"));
const ACTIVE = validateCatalogAdditions(MANIFEST);

const column = (canonical_name: string, clickhouse_column: string, type: string, filter_params: string[], searchable = true) =>
  ({ canonical_name, clickhouse_column, type, searchable, filter_params, label: "label", description: "desc" });
const LIVE_COLUMNS = [
  column("company_domain", "org_domain", "text", ["domains", "domain_list_id", "exclude_domains"]),
  column("company_name", "co_name", "text", ["company_name"]),
  column("company_industry", "current_company_industry", "text", ["industries", "exclude_industries"]),
  column("main_industry", "current_company_industry", "text", ["industries", "exclude_industries"]),
  column("employee_count_range", "employee_count_range", "text", ["company_size", "company_size_min", "company_size_max", "employees_min", "employees_max"]),
  column("employee_count_min", "employee_count_min", "number", ["company_size_min", "company_size_max"]),
  column("linkedin_employee_count_exact", "linkedin_employee_count", "number", ["employee_profiles_on_linkedin_min", "employee_profiles_on_linkedin_max"]),
  column("revenue_range", "org_revenue_range", "text", ["revenue"]),
  column("company_hq_country", "company_hq_country", "text", ["headquarters_countries", "exclude_headquarters_countries"]),
  column("company_hq_city", "company_hq_city", "text", ["headquarters_cities"]),
  column("company_founded_year", "co_founded", "date", ["founded_year_min"]),
];

const EGYPT_SOFTWARE = { headquarters_countries: ["Egypt"], industries: ["Software Development"] };
type Row = Record<string, unknown>;
const company = (i: number, over: Row = {}): Row => ({
  org_domain: `firm-${i}.example`, co_name: `Firm ${i}`, current_company_industry: "Software Development",
  employee_count_range: "51 to 200", company_hq_country: "Egypt", company_hq_city: "Cairo", org_revenue_range: "$1M to <$10M",
  ...over,
});

const SAID: Record<string, { said: string; label_ar: string }> = {
  "egypt": { said: "مصر", label_ar: "مصر" },
  "software development": { said: "برمجيات", label_ar: "تطوير البرمجيات" },
};
const tiesOf = (filters: unknown) => Object.entries(filters && typeof filters === "object" ? filters as Record<string, unknown> : {}).flatMap(([key, value]) =>
  (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string").map((v) => ({ key, value: v, said: SAID[v.trim().toLowerCase()]?.said ?? "", label_ar: SAID[v.trim().toLowerCase()]?.label_ar ?? "" })));
const withTies = (choice: unknown): unknown => {
  if (!choice || typeof choice !== "object" || !Array.isArray((choice as { options?: unknown }).options)) return choice;
  return { ...(choice as object), options: ((choice as { options: Array<Record<string, unknown>> }).options).map((o) => {
    if (!o || typeof o !== "object" || Array.isArray(o.filter_ties)) return o;
    const params = (o.params ?? {}) as Record<string, unknown>;
    return { ...o, filter_ties: tiesOf(params.filters) };
  }) };
};
const conditionsFrom = (choice: unknown): unknown => {
  const options = (choice as { options?: Array<{ filter_ties?: Array<{ key: string; value: string; said: string }> }> } | null)?.options ?? [];
  const byKey = new Map<string, { key: string; values: string[]; said: string }>();
  for (const t of options[0]?.filter_ties ?? []) {
    const entry = byKey.get(t.key) ?? { key: t.key, values: [], said: "" };
    entry.values.push(t.value);
    if (!entry.said && t.said) entry.said = t.said;
    byKey.set(t.key, entry);
  }
  const reviewed = new Set(["industries", "headquarters_countries", "company_size", "revenue", "headquarters_cities", "domains"]);
  return { conditions: [...byKey.values()].filter((c) => c.said && reviewed.has(c.key)) };
};

interface Answer { status?: number; body: unknown; micros?: number }
type Pager = (params: Row, call: number) => Answer;
const page = (rows: Row[], more: boolean, next?: number): Answer =>
  ({ body: { companies: rows, has_more: more, ...(next === undefined ? {} : { next_offset: next }) }, micros: rows.length * 900 });

interface WorldOptions {
  rows?: number;
  count?: Answer;
  sample?: Pager;
  endpointId?: string;
  params?: Row;
  request?: string;
  balance?: number;
  missionId?: string;
  answer?: string;
  store?: ReturnType<typeof createMemoryStore>;
  searchTerms?: string[];
  understanding?: unknown;
}

function activate() {
  const validated = validateCatalogAdditions(MANIFEST);
  expect(validated.valid).toBe(true);
  setValidatedAdditionsForTest(validated);
  return { validated, catalog: loadTregCatalog({ additions: validated }) };
}

async function plan(options: WorldOptions = {}) {
  const { catalog } = activate();
  const rows = options.rows ?? 30;
  const id = options.missionId ?? "msn_pagecap";
  const mission = newMission({
    id, user_id: USER_ID, status: "planning",
    request_text: options.request ?? `عايز ${rows} شركة برمجيات في مصر`,
    ...(options.answer ? { answer_text: options.answer } : {}),
  });
  const store = options.store ?? createMemoryStore();
  const firstPlanning = !(await store.getFile(id, "state/llm_planner.json").catch(() => null));
  store.missions.set(id, mission);
  if (firstPlanning) {
    const words = countProofFromWords(mission.request_text) ?? { companies: rows };
    await seedCountConfirmation(store, id, mission.request_text, { per_company: DEFAULT_PEOPLE_PER_PARENT, ...words });
  }
  const money = fakeMoneyClient({ balance: options.balance });
  const costs = fakeRecorder();
  const sends: Array<{ endpoint: string; params: Row; cap: string | null }> = [];
  let pager: Pager = options.sample ?? ((params) => page(Array.from({ length: Number(params.limit) }, (_, i) => company(i)), true, 10));
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const endpoint = String(url).split("/").pop()!.split("?")[0];
    const params = init?.body ? JSON.parse(String(init.body)) : Object.fromEntries(new URL(String(url), "https://x.test").searchParams);
    sends.push({ endpoint, params, cap: new Headers(init?.headers).get("X-Treg-Route-Max-Cost") });
    if (!IDS.includes(endpoint)) throw new TypeError(`unexpected provider id ${endpoint}`);
    const answer: Answer = endpoint === COUNT
      ? (options.count ?? { body: { total_matching: 1500 } })
      : endpoint === COLUMNS
        ? { body: { ok: true, columns: LIVE_COLUMNS } }
        : pager(params, sends.filter((send) => send.endpoint === endpoint).length);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "x-treg-cost-micro": String(answer.micros ?? 0) } });
  });
  vi.stubGlobal("fetch", fetch);
  const enrich = (options.endpointId ?? SEARCH) === ENRICH;
  const deps: RunnerDeps = {
    store, catalog, driver: createFakeDriver([]), token: "fake", call: executeTregCall, resolveAccess: async () => NOT_ADMIN,
    client: {
      ...money.client,
      from: (table: string) => ({ select: () => ({ eq: (key: string, userId: string) => Promise.resolve(table === "credit_ledger" && key === "user_id" && userId === USER_ID
        ? { data: money.ledger } : { error: { message: "unavailable" } }) }) }),
    },
    recorder: costs.recorder, commit: costs.commit, models: { planning: "fake-model", execution: "fake-model" }, log: () => {},
    plannerModel: async ({ tool }) => {
      if (tool.name === "request_plan") {
        if (options.understanding !== undefined) return { input: options.understanding, costUsd: 0 };
        return {
          input: {
            decision: "plan", understanding_ar: "جمع الشركات المطلوبة", steps: [{
              key: "companies", title_ar: "الشركات", platform: "companies",
              capability: enrich ? "companies.lookup" : "companies.search", deliver: true,
              count: { total: rows }, search_terms: options.searchTerms ?? ["برمجيات"],
            }],
          },
          costUsd: 0,
        };
      }
      if (tool.name === "tool_choice") {
        return {
          input: withTies({ options: [{ endpoint_id: options.endpointId ?? SEARCH, params: options.params ?? (enrich ? { domain: "firm-0.example" } : { filters: EGYPT_SOFTWARE, limit: rows, offset: 0 }) }] }),
          costUsd: 0,
        };
      }
      if (tool.name === "requested_conditions") {
        return {
          input: conditionsFrom(withTies({ options: [{ endpoint_id: options.endpointId ?? SEARCH, params: options.params ?? (enrich ? { domain: "firm-0.example" } : { filters: EGYPT_SOFTWARE, limit: rows, offset: 0 }) }] })),
          costUsd: 0,
        };
      }
      return { input: { fields: { id: ["org_domain"], name: ["co_name"] }, extra: [] }, costUsd: 0 };
    },
  };
  await runPlanning(deps, mission);
  return {
    id, store, money, costs, sends, deps,
    mission: () => store.missions.get(id)!,
    paid: () => sends.filter((send) => send.endpoint === SEARCH || send.endpoint === ENRICH),
    setPager: (next: Pager) => { pager = next; },
  };
}

type World = Awaited<ReturnType<typeof plan>>;

async function readSchedule(w: World): Promise<{ maxPages: number; maxTotalMicros: number }> {
  const files = (w.store as unknown as { files: Map<string, unknown> }).files;
  const key = [...files.keys()].find((k) => k.startsWith(`${w.id}/state/funded-plan/`));
  if (!key) throw new Error("funded-plan schedule file not found");
  const raw = await w.store.getFile(w.id, key.slice(w.id.length + 1));
  return JSON.parse(raw!).schedule;
}

async function execute(world: World) {
  expect(world.mission().status).toBe("plan_ready");
  let consented = world.mission().plan!;
  for (const key of pendingPaidStages(consented)) {
    const r = applyPlanEdits(consented, { stages: [{ key, paid_sources: true }] });
    if (!r.ok) throw new Error(r.errorAr);
    consented = r.plan;
  }
  await world.store.updateMission(world.id, { plan: consented });
  const approval = await approveMission(world.money.client, { id: world.id, user_id: USER_ID, plan: world.mission().plan! });
  if (!approval.ok) throw new Error(approval.messageAr);
  await world.store.updateMission(world.id, {
    status: "approved", job_id: approval.jobId, quote_id: approval.quoteId,
    reserved_points: approval.reservePoints, unit_price_points: approval.unitPricePoints,
  });
  world.money.bindDeliveryMissions({
    get: (id) => world.store.missions.get(id),
    park: (id, due) => Object.assign(world.store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }),
  });
  const claimed = await world.store.claimMission("worker-a", 120);
  if (!claimed || claimed.id !== world.id) throw new Error("worker did not claim");
  await runExecution(world.deps, claimed);
  const chargeRow = world.money.ledger.find((r) => r.type === "charge" && r.job_id === world.mission().job_id);
  const releaseRow = world.money.ledger.find((r) => r.type === "release" && r.job_id === world.mission().job_id);
  const csv = await world.store.getFile(world.id, "result/result.csv");
  const domains = csv ? csv.split(/\r?\n/).flatMap((line) => line.match(/[a-z0-9-]+\.example/)?.[0] ?? []) : [];
  return { approval, chargeRow, releaseRow, domains };
}

beforeEach(() => { setValidatedAdditionsForTest(ACTIVE); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setValidatedAdditionsForTest(null);
});

describe("O-LA-PC: one slack page for funded companies route", () => {
  it("1. witness (live 9+10+10+10 for 30 rows): 4 sends at offsets 0/10/20/30, 30/30 delivered, charge 221, refund 33, not page_limit", async () => {
    const w = await plan({ rows: 30, sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10) });
    w.sends.length = 0;
    const mk = (start: number, count: number) => Array.from({ length: count }, (_, i) => company(start + i));
    w.setPager((_params, call) => {
      if (call === 1) return page(mk(0, 9), true, 10);
      if (call === 2) return page(mk(10, 10), true, 20);
      if (call === 3) return page(mk(20, 10), true, 30);
      return page(mk(30, 10), true, 40);
    });
    const { chargeRow, releaseRow, domains } = await execute(w);
    expect(w.paid().map((s) => s.params.offset)).toEqual([0, 10, 20, 30]);
    expect(domains).toHaveLength(30);
    const m = w.mission();
    expect(m.delivered_units).toBe(30);
    expect(m.status).toBe("completed");
    const expected = settlementCharge({ deliveredUnits: 30, unitPricePoints: m.plan!.price.unitPricePoints, reservedPoints: m.plan!.price.reservePoints });
    expect(expected.chargedPoints).toBe(221);
    expect(m.plan!.price.reservePoints).toBe(254);
    expect(-(chargeRow?.delta ?? 0)).toBe(221);
    expect(releaseRow?.delta).toBe(254);
    expect((releaseRow?.delta ?? 0) + (chargeRow?.delta ?? 0)).toBe(33);
    expect(w.store.events.some((e) => String(e.message_ar ?? "").includes("page_limit"))).toBe(false);
  });

  it("2. price exact: measured_cost_per_row_usd uses base 3*perCall/30, plan.price matches fundedPriceOf, max_pages=4 and fundedSchedule={4, 4*perCall}", async () => {
    const w = await plan({ rows: 30, sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10) });
    const m = w.mission();
    const stage = m.plan!.stages[0];
    const perCall = 9000;
    const baseTotalMicros = 3 * perCall;
    expect(stage.measured_cost_per_row_usd).toBeCloseTo(baseTotalMicros / 1_000_000 / 30, 12);
    const cap = effectiveJobPointsCap();
    const expectedPrice = fundedPriceOf(30, baseTotalMicros, DEFAULT_MISSION_PRICING_SETTINGS, cap);
    expect(m.plan!.price.unitPricePoints).toBe(expectedPrice.unitPricePoints);
    expect(m.plan!.price.reservePoints).toBe(expectedPrice.reservePoints);
    expect(m.plan!.price.maxChargePoints).toBe(expectedPrice.maxChargePoints);
    expect(stage.max_pages).toBe(4);
    const schedule = await readSchedule(w);
    expect(schedule).toMatchObject({ maxPages: 4, maxTotalMicros: 4 * perCall });
  });

  it("3. no slack spend when full (10+10+10, has_more true): exactly 3 sends, 30 delivered, charge 221", async () => {
    const w = await plan({ rows: 30, sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10) });
    w.sends.length = 0;
    const mk = (start: number, count: number) => Array.from({ length: count }, (_, i) => company(start + i));
    w.setPager((_params, call) => page(mk((call - 1) * 10, 10), true, call * 10));
    const { chargeRow } = await execute(w);
    expect(w.paid()).toHaveLength(3);
    expect(w.mission().delivered_units).toBe(30);
    expect(-(chargeRow?.delta ?? 0)).toBe(221);
  });

  it("4. hard stop at P+1: 7+7+7+7+7 stops at 4 sends (28 delivered, page_limit); gateway refuses 5th call (over_budget); 9+9+9+9 caps at 30", async () => {
    const w = await plan({ rows: 30, sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10) });
    w.sends.length = 0;
    const mk = (start: number, count: number) => Array.from({ length: count }, (_, i) => company(start + i));
    w.setPager((_params, call) => page(mk((call - 1) * 7, 7), true, call * 7));
    const { chargeRow, releaseRow } = await execute(w);
    expect(w.paid()).toHaveLength(4);
    expect(w.mission().delivered_units).toBe(28);
    const expected28 = settlementCharge({ deliveredUnits: 28, unitPricePoints: w.mission().plan!.price.unitPricePoints, reservedPoints: w.mission().plan!.price.reservePoints });
    expect(-(chargeRow?.delta ?? 0)).toBe(expected28.chargedPoints);
    expect(releaseRow?.delta).toBe(w.mission().plan!.price.reservePoints);

    // Gateway refuses a 5th call on the 4-page schedule (4 claims already recorded by execute(w))
    const gw = createGateway({
      missionId: w.id, store: w.store, recorder: w.costs.recorder,
      call: executeTregCall, token: "fake", access: NOT_ADMIN, catalog: w.deps.catalog, phase: "execution",
      client: w.deps.client, userId: USER_ID, jobId: w.mission().job_id!, budget: createJobCallBudget({ ceilingUsd: 1, spentUsd: 0 }),
      commit: w.deps.commit, defaultPurpose: "execution", counter: { seq: 0 },
    });
    const schedule = await readSchedule(w);
    const caller = gw.fundedCaller(schedule as never);
    const fifth = await caller({ endpoint_id: SEARCH, params: { filters: EGYPT_SOFTWARE, limit: 10, offset: 50 } });
    expect(fifth).toMatchObject({ ok: false, refused: "over_budget" });

    // 9+9+9+9 (has_more true): 4 sends, accepted capped at 30 (36 seen), charge = maxChargePoints (221)
    const w2 = await plan({ missionId: "msn_pagecap_cap30", rows: 30, sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10) });
    w2.sends.length = 0;
    w2.setPager((_params, call) => page(mk((call - 1) * 9, 9), true, call * 9));
    const res2 = await execute(w2);
    expect(w2.paid()).toHaveLength(4);
    expect(w2.mission().delivered_units).toBe(30);
    expect(-(res2.chargeRow?.delta ?? 0)).toBe(w2.mission().plan!.price.maxChargePoints);
    expect(-(res2.chargeRow?.delta ?? 0)).toBe(221);
  });

  it("5. budget guard: when executionBudgetUsd(reserve) < (P+1)*perCall, stage.max_pages stays P (3)", async () => {
    const lowMarkupSettings = { ...DEFAULT_MISSION_PRICING_SETTINGS, markup: 1.5 };
    const basePrice = fundedPriceOf(30, 27_000, lowMarkupSettings, effectiveJobPointsCap());
    expect(executionBudgetUsd(basePrice.reservePoints)).toBeGreaterThanOrEqual(0.027);
    expect(executionBudgetUsd(basePrice.reservePoints)).toBeLessThan(0.036);

    const store = createMemoryStore();
    store.settings[MISSION_PRICING_SETTING_KEY] = { markup: 1.5, min_charge_points: 0 };
    const w = await plan({ store, rows: 30, sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10) });
    expect(w.mission().status).toBe("plan_ready");
    expect(w.mission().plan!.stages[0].max_pages).toBe(3);
    const schedule = await readSchedule(w);
    expect(schedule).toMatchObject({ maxPages: 3, maxTotalMicros: 27_000 });
  });

  it("6. acceptedShort: source has only 7 rows and customer accepts available -> max_pages=1, no slack", async () => {
    const store = createMemoryStore();
    const w1 = await plan({
      store, rows: 30, count: { body: { total_matching: 1500 } },
      sample: () => page(Array.from({ length: 7 }, (_, i) => company(i)), false),
    });
    expect(w1.mission().status).toBe("needs_input");
    const w2 = await plan({
      store, rows: 30, answer: "سلّمني الموجود", count: { body: { total_matching: 1500 } },
      sample: () => page(Array.from({ length: 7 }, (_, i) => company(i)), false),
      understanding: {
        decision: "plan", understanding_ar: "شركات", accepts_available: true,
        steps: [{ key: "companies", title_ar: "الشركات", platform: "companies", capability: "companies.search", deliver: true, count: { total: 30 }, search_terms: ["برمجيات"] }],
      },
    });
    expect(w2.mission().status).toBe("plan_ready");
    expect(w2.mission().plan!.stages[0].planned_rows).toBe(7);
    expect(w2.mission().plan!.stages[0].max_pages).toBe(1);
    const schedule = await readSchedule(w2);
    expect(schedule.maxPages).toBe(1);
  });

  it("7. lookup (pageSize null): single domain lookup keeps maxPages=1", async () => {
    const w = await plan({
      rows: 1, endpointId: ENRICH, request: "هات بيانات شركة firm-0.example",
      params: { domain: "firm-0.example" },
      sample: () => ({ body: { found: true, company: company(0) }, micros: 1000 }),
    });
    expect(w.mission().status).toBe("plan_ready");
    expect(w.mission().plan!.stages[0].max_pages).toBe(1);
    const schedule = await readSchedule(w);
    expect(schedule.maxPages).toBe(1);
  });

  it("8. smaller offer unchanged: 200-row request at 229-point balance still offers 20 with 197 hold and 0 execution sends", async () => {
    const w = await plan({
      rows: 200, balance: 229,
      sample: () => page(Array.from({ length: 10 }, (_, i) => company(i)), true, 10),
    });
    const m = w.mission();
    expect(m.status).toBe("needs_input");
    expect(m.plan).toBeNull();
    expect((m.plan_public as { question_options?: string[] } | null)?.question_options?.some((o) => o.includes("٢٠"))).toBe(true);
    expect(w.paid()).toHaveLength(0);
  });
});
