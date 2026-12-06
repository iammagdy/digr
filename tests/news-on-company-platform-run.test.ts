import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runPlanning } from "../agent/src/runMission";
import type { ModelDriver, RunInput } from "../agent/src/driver";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities";
import { UNSUPPORTED_AR } from "../src/lib/agentMission/refusal";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { AUDIT_TOOL } from "../agent/src/cardAudit";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";
import { seedCountConfirmation } from "./helpers/countSeed";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261206-realestate-news-refusal, THE WHOLE PLANNING RUN. Live a live request: the planner understood «٢٠ خبر عن قطاع العقارات» as ONE step on the catalog's `companies` platform (company news), the run was handed to the
 * company path (the SDK driver ran, capability discovery found one companies stage), every news stage was refused and the customer read «مصادرنا لا تخدم هذا الطلب». The model and the driver are fakes; no provider is called.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());
const catalog = loadTregCatalog();
const WORDS = "اجمع لي ٢٠ خبر عن قطاع العقارات في مصر خلال آخر أسبوعين";
const newsStep = (platform: string, capability: string) => ({ key: "news", title_ar: "الأخبار", platform, capability, parent: null, deliver: true, count: { total: 20, per_parent: null, all: false }, search_terms: ["العقارات"], source: null, topic: "العقارات في مصر", period: { from: "2026-11-20", to: "2026-12-05" }, country: "EG", language: null });
const understood = (steps: unknown[], companies?: number) => ({ decision: "plan", understanding_ar: "جمع ٢٠ خبرًا حديثًا عن قطاع العقارات في مصر.", accepts_available: false, missing: [], steps, company_count: companies ? { value: companies, quote: `${companies} شركة`, size_text: "" } : null, people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [] } });

async function run(o: { words?: string; companies?: number; plannerSteps?: unknown[]; driver?: (input: RunInput, seen: RunInput[]) => Promise<void> }) {
  const store = createMemoryStore();
  store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const m = newMission({ id: "msn_news", user_id: USER_ID, status: "planning", request_text: o.words ?? WORDS, ...(o.companies ? { answer_text: `${o.companies} شركة` } : {}) });
  store.missions.set(m.id, m);
  if (o.companies) await seedCountConfirmation(store, m.id, m.request_text, { companies: o.companies });
  const seen: RunInput[] = [];
  const driver: ModelDriver = { run: async (input) => { seen.push(input); await o.driver?.(input, seen); return { llmCostUsd: 0, turns: 1, stop: "end" }; } };
  const call = vi.fn(async () => { throw new Error("no provider call in this test"); });
  await runPlanning({
    store, client: money.client, catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never,
    ...(o.plannerSteps ? { plannerModel: (async ({ tool }: { tool: { name: string } }) => (tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(understood(o.plannerSteps!, o.companies))), costUsd: 0.001 } : null)) as never } : {}),
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
  } as never, m);
  const mission = store.missions.get(m.id)!;
  const events = store.events.filter((e) => e.mission_id === m.id);
  return { seen, mission, events, money, call, discovery: events.find((e) => e.counts && (e.counts as Record<string, number>).capability_discovery === 1) };
}

describe("must-pass: a news step the planner filed on the `companies` platform is not handed to the company path", () => {
  it("the SDK driver is never run, no company discovery is made, no funded-skip line is written, nothing is held or called", async () => {
    const r = await run({ plannerSteps: [newsStep("companies", "companies.news")] });
    expect(r.seen).toEqual([]);
    expect(r.discovery).toBeUndefined();
    expect(r.events.some((e) => (e.counts as Record<string, number> | null)?.funded_skip === 1)).toBe(false);
    expect(r.mission.summary_ar ?? "").not.toBe(UNSUPPORTED_AR);
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("counter: the same news step on a web news source is not handed over either (the tourism shape)", async () => {
    const r = await run({ plannerSteps: [newsStep("google", "google.serp.news")] });
    expect(r.seen).toEqual([]);
    expect(r.discovery).toBeUndefined();
  });
  it("counter: a step that lists companies IS handed over (the company path runs: its driver is called and the discovery line is written)", async () => {
    const r = await run({ words: "عايز ٢٥ شركة برمجيات في مصر", companies: 25, plannerSteps: [{ ...newsStep("companies", "companies.search"), key: "companies", count: { total: 25, per_parent: null, all: false } }] });
    expect(r.discovery).toBeDefined();
  });
});

describe("must-pass: our own plan refusals are told as ours while the sources exist (the legacy path, no planner model)", () => {
  const invalid = async (input: RunInput) => {
    const propose = input.tools.find((t) => t.name === "propose_plan")!;
    for (let i = 0; i < 4; i += 1) await propose.handler({ summary_ar: "خطة.", stages: [{ key: "news", title_ar: "أخبار", endpoint_id: "akta.companies.news", parent_key: null, deliver: true }] });
  };
  it("three formal refusals with validated sources → failed, class internal, never the «our sources do not serve this» sentence; nothing held", async () => {
    const r = await run({ words: "اجمع لي أخبار عن قطاع العقارات في مصر", driver: invalid });
    expect(r.discovery?.counts).toMatchObject({ stages: expect.any(Number) });
    expect((r.discovery?.counts as Record<string, number>).eligible).toBeGreaterThan(0);
    expect(r.mission.summary_ar).not.toBe(UNSUPPORTED_AR);
    expect(String(r.mission.error ?? "")).toMatch(/planning_failed class=internal reason=plan_invalid_after_\d+_rejections/);
    expect(r.mission.status).toBe("failed");
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
});

describe("must-pass (Code Reviewer N4): the whole run reaches plan_ready with one news stage of 20 items, no SDK run, 0 money calls", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, title: `خبر ${i}`, url: `https://example.test/${i}`, publisher: "ناشر", published_date: "2026-12-01" }));
  it("a scripted model understands the news step on the `companies` platform, picks the query-taking news source and maps its fields", async () => {
    const store = createMemoryStore();
    store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({ id: "msn_news_ready", user_id: USER_ID, status: "planning", request_text: WORDS });
    store.missions.set(m.id, m);
    const seen: RunInput[] = [];
    const driver: ModelDriver = { run: async (input) => { seen.push(input); return { llmCostUsd: 0, turns: 1, stop: "end" }; } };
    const answers: Record<string, unknown[]> = {
      [UNDERSTAND_TOOL]: [JSON.parse(JSON.stringify(understood([newsStep("companies", "companies.news")])))],
      tool_choice: [{ options: [{ endpoint_id: "akta.companies.news", params_json: JSON.stringify({ industry: "real estate", countries: "EG", start_date: "2026-11-20", end_date: "2026-12-05", limit: 20 }) }] }],
      field_map: [{ fields: { id: ["id"], title: ["title"], link: ["url"], source: ["publisher"], posted_at: ["published_date"] }, extra: [] }],
    };
    const plannerModel = (async ({ tool }: { tool: { name: string } }) => {
      if (tool.name === AUDIT_TOOL) return { input: { conditions: [], claim_lines: [] }, costUsd: 0.001 };
      const next = (answers[tool.name] ?? []).shift();
      return next === undefined ? null : { input: next, costUsd: 0.001 };
    }) as never;
    const call = vi.fn(async () => tregResult({ items: rows, nextCursor: null }, 0.0001));
    await runPlanning({
      store, client: money.client, catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never, plannerModel,
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: () => undefined,
    } as never, m);
    const mission = store.missions.get(m.id)!;
    expect(mission.status, String(mission.summary_ar ?? mission.error ?? "")).toBe("plan_ready");
    const plan = mission.plan as { stages: Array<{ key: string; endpoint_id: string; planned_rows: number }> };
    expect(plan.stages.map((s) => `${s.key}:${s.endpoint_id}:${s.planned_rows}`)).toEqual(["news:akta.companies.news:20"]);
    expect(seen).toEqual([]);
    expect(money.calls.map((c) => c.name)).toEqual([]);
  });
});
