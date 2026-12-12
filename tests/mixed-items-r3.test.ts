import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import {
  ITEMS_SCOPE_OPTIONS_AR,
  UNDERSTOOD_ITEMS_PATH,
  itemsLeftOut,
  runPlanning,
  type UnderstoodItem,
} from "../agent/src/runMission";
import * as recoveryMod from "../agent/src/companyPeopleRecovery";
import * as toolsMod from "../agent/src/tools";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { operationOfCapability } from "../src/lib/agentMission/capabilities";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { COMPANIES, SLUGS, ccolumns, linkedinOf, why } from "./helpers/a1World";
import { callIds, lastOutputId, type Results } from "./helpers/agentFakeWorld";
import { firstOutputId } from "./helpers/agentRelevance";
import { seedCountConfirmation } from "./helpers/countSeed";

/**
 * DT-20261205-mixed-items R3 (D-0535, D-0536):
 * - P0 (a): fail closed on unreadable/malformed/missing coverage in recovery (0 paid calls, 0 hold, re-plan with answer_text=null) and at planner/agent sites with null understanding.
 * - P0 (b) + §3c-1..§3c-7: per-item count matching (49/50/51, requested_rows, platform identity), short-item card lines in plan_public.notes_ar with CTO-approved COPY.md strings and Arabic-Indic digits.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
vi.mock("../agent/src/tools", async (orig) => {
  const m = await orig<typeof import("../agent/src/tools")>();
  return { ...m, recoverCompanyPeoplePlan: vi.fn(m.recoverCompanyPeoplePlan) };
});

beforeEach(() => {
  vi.stubEnv("JOB_MAX_POINTS_CAP", "");
  vi.mocked(toolsMod.recoverCompanyPeoplePlan).mockClear();
});
afterEach(() => vi.unstubAllEnvs());

const catalog = loadTregCatalog();
const NEWS_CAP = "web.search.news";
const NEWS_EP = "crawl4ai.google.serp.news";
const WORDS = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";

// Exact COPY.md strings (copied, not retyped)
const COPY_SHORT_EXAMPLE_1 = "أشخاص: المتاح ٢٠ فقط من أصل ٥٠.";
const COPY_SHORT_EXAMPLE_2 = "مسؤولي الشركات: المتاح ٢٠ فقط من أصل ٥٠.";
const COPY_SHORT_HINT = "وافق على العدد المتاح، أو اضغط «عدّل الطلب».";

const page = {
  data: {
    companies: SLUGS.map((slug, i) => ({
      id: linkedinOf(slug),
      name: `Soft ${i}`,
      website_url: `${slug}.com.eg`,
      linkedin_url: linkedinOf(slug),
      country: "EG",
      city: "Cairo",
      industry: "Software Development",
      description: "software company in Egypt",
    })),
  },
};
const newsPage = {
  data: {
    news: Array.from({ length: 10 }, (_, i) => ({
      id: `n${i}`,
      title: `AI news item ${i} about models`,
      url: `https://news.example/${i}`,
      source: "example",
      date: "2026-12-01",
    })),
  },
};

const u = (withNews = true) => ({
  decision: "plan",
  understanding_ar: "شركات وأخبار",
  accepts_available: false,
  companies_count: 25,
  steps: [
    { key: "companies", title_ar: "شركات برمجيات في مصر", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 25, all: false }, topic: "software", search_terms: ["software"], country: "EG" },
    ...(withNews ? [{ key: "news", title_ar: "أخبار الذكاء الاصطناعي", platform: "web", capability: NEWS_CAP, parent: "", deliver: true, count: { total: 50, all: false }, topic: "ai", search_terms: ["ai"] }] : []),
  ],
});

const sample: FakeStep[] = [
  { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
  { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(r)[0]] }) },
];
const newsSample: FakeStep[] = [
  { tool: "treg_call", args: { endpoint_id: NEWS_EP, params: { query: "artificial intelligence", limit: 25 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[1]}.data.news.map(r => ({ id: r.id, title: r.title, url: r.url, source: r.source, date: r.date }))`, files: [callIds(r)[1]] }) },
];
const companiesOnly: FakeStep = {
  tool: "propose_plan",
  args: (r: Results) => ({
    summary_ar: "ستحصل على شركات برمجيات في مصر.",
    stages: [{ key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: firstOutputId(r) }],
  }),
};
const shortNews20: FakeStep = {
  tool: "propose_plan",
  args: (r: Results) => ({
    summary_ar: "ستحصل على شركات برمجيات وأخبار الذكاء الاصطناعي.",
    stages: [
      { key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: String(r.find((x) => x.tool === "run_code" && x.result.output_id)?.result.output_id) },
      { key: "news", title_ar: "أخبار الذكاء الاصطناعي", endpoint_id: NEWS_EP, expected_rows: 20, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }, { key: "source", title_ar: "المصدر" }, { key: "date", title_ar: "التاريخ" }], measured_by: [callIds(r)[1]], yield_from: lastOutputId(r), relevance: { subject_ar: "الذكاء الاصطناعي", terms: ["AI"], context_terms: ["news", "models"], exclude_terms: [], text_columns: ["title"], full_name_is_enough: true } },
    ],
  }),
};

async function go(
  steps: FakeStep[],
  o: {
    answer?: string | null;
    withNews?: boolean;
    store?: ReturnType<typeof createMemoryStore>;
    id?: string;
    words?: string;
    understanding?: unknown;
    plannerDisabled?: boolean;
  } = {},
) {
  const store = o.store ?? createMemoryStore();
  if (o.plannerDisabled) store.settings["llm_planner_v1"] = false;
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const id = o.id ?? "msn_r3_run";
  const answer = o.answer === undefined ? "٢٥ شركة" : o.answer;
  const existing = store.missions.get(id);
  const m = existing
    ? Object.assign(existing, { status: "planning", answer_text: answer })
    : newMission({ id, user_id: USER_ID, status: "planning", request_text: o.words ?? WORDS, ...(answer ? { answer_text: answer } : {}) });
  store.missions.set(m.id, m);
  if (!existing) await seedCountConfirmation(store, m.id, m.request_text, { companies: 25 });
  const driver = createFakeDriver(steps);
  const logs: string[] = [];
  const recordedInputs: unknown[] = [];
  const call = vi.fn(async (c: any) => (c.endpointId === NEWS_EP ? tregResult(newsPage, 0.002) : tregResult(page, 0.0005)));
  const plannerModel = vi.fn(async (req: { tool: { name: string }; userMessage?: string; messages?: unknown[] }) => {
    recordedInputs.push(req);
    if (req.tool.name === UNDERSTAND_TOOL) return { input: JSON.parse(JSON.stringify(o.understanding ?? u(o.withNews !== false))), costUsd: 0.001 };
    return null;
  });
  await runPlanning(
    {
      store,
      client: money.client,
      catalog,
      driver,
      recorder: rec.recorder,
      commit: rec.commit,
      call: call as never,
      ...(o.plannerDisabled ? {} : { plannerModel: plannerModel as never }),
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
      log: (l: string) => logs.push(l),
    } as never,
    m,
  );
  return { mission: store.missions.get(m.id)!, store, money, plannerModel, recordedInputs, call, logs };
}

/** Strip `items` from the stored recovery choice and re-compute its legacy digest to simulate an in-flight pre-deploy choice. */
async function stripChoiceToLegacy(store: ReturnType<typeof createMemoryStore>, id: string) {
  const raw = await store.getFile(id, recoveryMod.RECOVERY_CHOICE_PATH);
  const choice = JSON.parse(raw!) as recoveryMod.RecoveryChoice;
  const legacy = {
    version: choice.version,
    question: choice.question,
    options: choice.options,
    digest: choice.digest,
    ...(choice.understoodCompanies ? { understoodCompanies: choice.understoodCompanies } : {}),
  };
  // Re-sign without items by calling buildRecoveryChoice-compatible digest via paramsSignature?
  // Note: legacy digest was computed without items; if items were included in choice.digest, test R3-1e checks tampering,
  // while here we can compute the legacy digest directly or use a helper. Let's import paramsSignature from gateway.
  const { paramsSignature } = await import("../agent/src/gateway");
  legacy.digest = paramsSignature({
    question: legacy.question,
    options: legacy.options.map((o) => [o.label, o.kind, o.callId ?? ""]),
  });
  await store.putFile(id, recoveryMod.RECOVERY_CHOICE_PATH, JSON.stringify(legacy), "application/json");
  return legacy;
}

describe("P0 (a) + §3c-3/4/5: fail closed on unreadable coverage", () => {
  it("R3-1a + §3c-4 + §3c-5: legacy choice + getFile throws → 0 recoverCompanyPeoplePlan calls, 0 hold, re-plan with answer_text=null", async () => {
    const first = await go([...sample], { answer: null, id: "msn_r3_1a" });
    expect(first.mission.status).toBe("needs_input");
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    await stripChoiceToLegacy(first.store, "msn_r3_1a");

    const origGet = first.store.getFile.bind(first.store);
    let threw = false;
    vi.spyOn(first.store, "getFile").mockImplementation(async (mid, path) => {
      if (path === UNDERSTOOD_ITEMS_PATH && !threw) { threw = true; throw new Error("read boom"); }
      return origGet(mid, path);
    });

    vi.mocked(toolsMod.recoverCompanyPeoplePlan).mockClear();
    const r = await go([...sample, companiesOnly], { answer: options[0], store: first.store, id: "msn_r3_1a" });
    expect(threw).toBe(true);
    expect(vi.mocked(toolsMod.recoverCompanyPeoplePlan)).toHaveBeenCalledTimes(0);
    expect(r.money.calls).toEqual([]);
    expect(r.mission.status).not.toBe("plan_ready");
    expect(r.logs.some((l) => l.startsWith("items_coverage_unreadable "))).toBe(true);
    expect(r.recordedInputs.filter((x) => (x as { tool?: { name?: string } }).tool?.name === UNDERSTAND_TOOL)).toHaveLength(1);
    expect(JSON.stringify(r.recordedInputs)).not.toContain(options[0]);
  });

  it("R3-1b: new choice carries items → file throw is ignored, recoverCompanyPeoplePlan called 1 time, items question shown", async () => {
    const first = await go([...sample], { answer: null, id: "msn_r3_1b" });
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    const origGet = first.store.getFile.bind(first.store);
    vi.spyOn(first.store, "getFile").mockImplementation(async (mid, path) => {
      if (path === UNDERSTOOD_ITEMS_PATH) throw new Error("read boom");
      return origGet(mid, path);
    });
    vi.mocked(toolsMod.recoverCompanyPeoplePlan).mockClear();
    const r = await go([], { answer: options[0], store: first.store, id: "msn_r3_1b" });
    expect(vi.mocked(toolsMod.recoverCompanyPeoplePlan)).toHaveBeenCalledTimes(1);
    expect(r.mission.status).toBe("needs_input");
    expect((r.mission.plan_public as { question_options?: string[] }).question_options).toEqual([...ITEMS_SCOPE_OPTIONS_AR]);
    expect(r.money.calls).toEqual([]);
  });

  it("R3-1c: putFile throws on UNDERSTOOD_ITEMS_PATH → logs items_coverage_unsaved, recovery choice still carries items", async () => {
    const store = createMemoryStore();
    const origPut = store.putFile.bind(store);
    vi.spyOn(store, "putFile").mockImplementation(async (mid, path, content, ct) => {
      if (path === UNDERSTOOD_ITEMS_PATH) throw new Error("write boom");
      return origPut(mid, path, content, ct);
    });
    const first = await go([...sample], { answer: null, store, id: "msn_r3_1c" });
    expect(first.logs.some((l) => l.startsWith("items_coverage_unsaved "))).toBe(true);
    expect(first.mission.status).toBe("needs_input");
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    const r = await go([], { answer: options[0], store, id: "msn_r3_1c" });
    expect(r.mission.status).toBe("needs_input");
    expect((r.mission.plan_public as { question_options?: string[] }).question_options).toEqual([...ITEMS_SCOPE_OPTIONS_AR]);
  });

  it("R3-1d: legacy choice + missing or malformed items file → 0 recoverCompanyPeoplePlan calls, 0 hold, re-plan runs", async () => {
    for (const mode of ["missing", "malformed"] as const) {
      const id = `msn_r3_1d_${mode}`;
      const first = await go([...sample], { answer: null, id });
      const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
      await stripChoiceToLegacy(first.store, id);
      if (mode === "missing") {
        const origGet = first.store.getFile.bind(first.store);
        vi.spyOn(first.store, "getFile").mockImplementation(async (mid, path) => (path === UNDERSTOOD_ITEMS_PATH ? null : origGet(mid, path)));
      } else {
        await first.store.putFile(id, UNDERSTOOD_ITEMS_PATH, "{bad-json", "application/json");
      }
      vi.mocked(toolsMod.recoverCompanyPeoplePlan).mockClear();
      const r = await go([...sample, companiesOnly], { answer: options[0], store: first.store, id });
      expect(vi.mocked(toolsMod.recoverCompanyPeoplePlan)).toHaveBeenCalledTimes(0);
      expect(r.money.calls).toEqual([]);
      expect(r.mission.status).not.toBe("plan_ready");
    }
  });

  it("R3-1e: tampering with choice.items fails digest check (readRecoveryChoice returns null)", async () => {
    const first = await go([...sample], { answer: null, id: "msn_r3_1e" });
    const raw = await first.store.getFile("msn_r3_1e", recoveryMod.RECOVERY_CHOICE_PATH);
    const parsed = JSON.parse(raw!) as recoveryMod.RecoveryChoice & { items?: unknown[] };
    expect(Array.isArray(parsed.items)).toBe(true);
    parsed.items = [];
    await first.store.putFile("msn_r3_1e", recoveryMod.RECOVERY_CHOICE_PATH, JSON.stringify(parsed), "application/json");
    expect(await recoveryMod.readRecoveryChoice(first.store as never, "msn_r3_1e")).toBeNull();
  });

  it("R3-1f/g positive control: readable coverage on companies-only → recoverCompanyPeoplePlan called 1 time and publishes", async () => {
    const first = await go([...sample], { answer: null, withNews: false, id: "msn_r3_1f" });
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    vi.mocked(toolsMod.recoverCompanyPeoplePlan).mockClear();
    const r = await go([], { answer: options[0], store: first.store, withNews: false, id: "msn_r3_1f" });
    expect(vi.mocked(toolsMod.recoverCompanyPeoplePlan)).toHaveBeenCalledTimes(1);
    expect(r.mission.status).toBe("plan_ready");
  });

  it("§3c-4 counter (iii): a one-item re-read is not proof of coverage", async () => {
    const first = await go([...sample], { answer: null, id: "msn_r3_one_item_reread" });
    const options = (first.mission.plan_public as { question_options?: string[] }).question_options ?? [];
    await stripChoiceToLegacy(first.store, "msn_r3_one_item_reread");
    const origGet = first.store.getFile.bind(first.store);
    vi.spyOn(first.store, "getFile").mockImplementation(async (mid, path) => (path === UNDERSTOOD_ITEMS_PATH ? null : origGet(mid, path)));
    const r = await go([...sample, companiesOnly], { answer: options[0], store: first.store, withNews: false, id: "msn_r3_one_item_reread" });
    expect(r.mission.status).toBe("plan_ready");
  });

  it("§3c-3: null understanding at agent site — missing file publishes, throw or malformed ends unserved with 0 hold", async () => {
    const ok = await go([...sample, companiesOnly], { plannerDisabled: true, words: "عايز ٢٥ شركة برمجيات في مصر", id: "msn_r3_3c3_ok" });
    expect(ok.mission.status).toBe("plan_ready");

    for (const mode of ["throw", "malformed"] as const) {
      const id = `msn_r3_3c3_${mode}`;
      const store = createMemoryStore();
      if (mode === "throw") {
        const origGet = store.getFile.bind(store);
        vi.spyOn(store, "getFile").mockImplementation(async (mid, path) => {
          if (path === UNDERSTOOD_ITEMS_PATH) throw new Error("read boom");
          return origGet(mid, path);
        });
      } else {
        await store.putFile(id, UNDERSTOOD_ITEMS_PATH, "{bad", "application/json");
      }
      const r = await go([...sample, companiesOnly], { store, plannerDisabled: true, words: "عايز ٢٥ شركة برمجيات في مصر", id });
      expect(r.mission.status).toBe("unserved");
      expect(r.mission.plan ?? null).toBeNull();
      expect(r.money.calls).toEqual([]);
      expect(r.logs.some((l) => l.startsWith("items_coverage_unreadable "))).toBe(true);
    }
  });
});

describe("§3c-1 & §3c-2 & R3-2i/j/k: itemsLeftOut count and platform matching", () => {
  const st = (key: string, endpoint_id: string, planned_rows = 10, deliver = true, requested_rows?: number) =>
    ({ key, endpoint_id, planned_rows, deliver, ...(requested_rows !== undefined ? { requested_rows } : {}) }) as unknown as PricedStage;
  const item = (key: string, capability: string, count: number | null, platform = "web"): UnderstoodItem => ({
    key,
    title_ar: key,
    platform,
    capability,
    count,
  });
  const CO = item("companies", "companies.search", 25, "companies");
  const NEWS50 = item("news", NEWS_CAP, 50);

  it("§3c-1: 49 → short, 50 → covered, 51 → covered, 0 → missing", () => {
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 49)] }, [CO, NEWS50], catalog).short).toEqual([{ item: NEWS50, planned: 49, count: 50 }]);
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 50)] }, [CO, NEWS50], catalog)).toMatchObject({ covered: [CO, NEWS50], missing: [], short: [] });
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 51)] }, [CO, NEWS50], catalog)).toMatchObject({ covered: [CO, NEWS50], missing: [], short: [] });
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 0)] }, [CO, NEWS50], catalog)).toMatchObject({ covered: [CO], missing: [NEWS50], short: [] });
  });

  it("§3c-1 counters: order-free matching, null count, companies.discover exempt", () => {
    const N30 = item("news30", NEWS_CAP, 30);
    expect(itemsLeftOut({ stages: [st("n1", NEWS_EP, 30), st("n2", NEWS_EP, 50)] }, [NEWS50, N30], catalog)).toMatchObject({ missing: [], short: [] });
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 1)] }, [CO, item("news_null", NEWS_CAP, null)], catalog)).toMatchObject({ missing: [], short: [] });
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 18), st("n", NEWS_EP, 50)] }, [CO, NEWS50], catalog)).toMatchObject({ missing: [], short: [] });
  });

  it("§3c-2: stage with requested_rows >= item.count is covered (not short); requested_rows < count or absent is short", () => {
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 25, true, 50)] }, [CO, NEWS50], catalog)).toMatchObject({ covered: [CO, NEWS50], missing: [], short: [] });
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 25, true, 30)] }, [CO, NEWS50], catalog).short).toEqual([{ item: NEWS50, planned: 25, count: 50 }]);
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 25)] }, [CO, NEWS50], catalog).short).toEqual([{ item: NEWS50, planned: 25, count: 50 }]);
  });

  it("R3-2i & R3-2j & R3-2k: swapped counts across social.parents platforms are both short; non-social ignores registry platform", () => {
    const socialEndpoints = catalog.endpoints.filter((e) => operationOfCapability(e.capability) === "social.parents" && e.platform);
    const byPlat = new Map<string, typeof socialEndpoints[number]>();
    for (const e of socialEndpoints) if (!byPlat.has(e.platform!)) byPlat.set(e.platform!, e);
    const [epA, epB] = [...byPlat.values()];
    expect(epA && epB).toBeTruthy();
    const itemA = item("a", epA.capability!, 25, epA.platform!);
    const itemB = item("b", epB.capability!, 50, epB.platform!);
    const swapped = itemsLeftOut({ stages: [st("sa", epA.id, 50), st("sb", epB.id, 25)] }, [itemA, itemB], catalog);
    expect(swapped.covered.map((c) => c.key)).toEqual(["a"]);
    expect(swapped.short.map((s) => s.item.key)).toEqual(["b"]);
    expect(swapped.missing).toEqual([]);
    const bothShort = itemsLeftOut({ stages: [st("sa", epA.id, 20), st("sb", epB.id, 25)] }, [itemA, itemB], catalog);
    expect(bothShort.short.map((s) => s.item.key)).toEqual(["a", "b"]);
    expect(bothShort.missing).toEqual([]);

    const samePlat = itemsLeftOut({ stages: [st("s1", epA.id, 50), st("s2", epA.id, 25)] }, [itemA, item("a2", epA.capability!, 50, epA.platform!)], catalog);
    expect(samePlat.short).toEqual([]);
    expect(samePlat.missing).toEqual([]);

    const crossWrong = itemsLeftOut({ stages: [st("s1", epA.id, 50), st("s2", epB.id, 25)] }, [itemA, item("a2", epA.capability!, 50, epA.platform!)], catalog);
    expect(crossWrong.missing.map((m) => m.key)).toEqual(["a2"]);

    const webNews = item("news", NEWS_CAP, 50, "custom_non_social");
    expect(itemsLeftOut({ stages: [st("c", COMPANIES, 25), st("n", NEWS_EP, 50)] }, [CO, webNews], catalog)).toMatchObject({ missing: [], short: [] });
  });
});

describe("§3c-7 & §3c-6: short-item card notes, COPY.md parity, sealCardParity, and site order", () => {
  it("§3c-7: exact COPY.md strings pass checkCustomerText and sealCardParity raises no issue", () => {
    for (const line of [COPY_SHORT_EXAMPLE_1, COPY_SHORT_EXAMPLE_2, COPY_SHORT_HINT]) {
      expect(checkCustomerText(line, { maxChars: 300 }).issues).toEqual([]);
    }
    const plan = {
      summary_ar: "شركات وأخبار",
      stages: [{ key: "companies", title_ar: "شركات", endpoint_id: COMPANIES, planned_rows: 25, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns }],
      notes_ar: [COPY_SHORT_EXAMPLE_1, COPY_SHORT_HINT],
      price: { unitPricePoints: 1, reservePoints: 25, maxChargePoints: 25, deliveredRows: 25 },
    } as unknown as PricedPlan;
    expect(sealCardParity(plan).issues).toEqual([]);
  });

  it("§3c-7: missing + short → needs_input with missing question, then «كمّل بالمتاح» shows short line + hint in plan_public.notes_ar", async () => {
    const threeItems = {
      decision: "plan",
      understanding_ar: "شركات وأخبار وتغريدات",
      accepts_available: false,
      companies_count: 25,
      steps: [
        { key: "companies", title_ar: "شركات برمجيات في مصر", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 25, all: false }, topic: "software", search_terms: ["software"], country: "EG" },
        { key: "news", title_ar: "أخبار الذكاء الاصطناعي", platform: "web", capability: NEWS_CAP, parent: "", deliver: true, count: { total: 50, all: false }, topic: "ai", search_terms: ["ai"] },
        { key: "reviews", title_ar: "تقييمات خرائط جوجل", platform: "google", capability: "google.maps.reviews", parent: "", deliver: true, count: { total: 10, all: false }, topic: "reviews", search_terms: ["reviews"] },
      ],
    };
    const first = await go([...sample, ...newsSample, shortNews20], { understanding: threeItems, id: "msn_r3_missing_short" });
    expect(first.mission.status).toBe("needs_input");
    const yes = await go([], { answer: "كمّل بالمتاح", store: first.store, id: "msn_r3_missing_short" });
    expect(yes.mission.status).toBe("plan_ready");
    expect((yes.mission.plan_public as { notes_ar?: string[] }).notes_ar?.slice(-2)).toEqual([
      "أخبار الذكاء الاصطناعي: المتاح ٢٠ فقط من أصل ٥٠.",
      COPY_SHORT_HINT,
    ]);
  });

  it("§3c-6: static site order in agent/src/runMission.ts matches the per-site table", () => {
    const src = readFileSync(resolve(process.cwd(), "agent/src/runMission.ts"), "utf8");
    const recStart = src.indexOf("if (choice && picked?.kind === \"deliver\"");
    const recEnd = src.indexOf("// LLM-FIRST PLANNER", recStart);
    const recBlock = src.slice(recStart, recEnd);
    expect(recBlock.indexOf("sealCardParity(plan)")).toBeGreaterThan(-1);
    expect(recBlock.indexOf("itemsGuardStops(")).toBeGreaterThan(recBlock.indexOf("sealCardParity(plan)"));

    const planStart = src.indexOf("if (r.kind === \"plan\")");
    const planEnd = src.indexOf("if (r.kind === \"question\")", planStart);
    const planBlock = src.slice(planStart, planEnd);
    expect(planBlock.indexOf("itemsGuardStops(")).toBeGreaterThan(-1);
    expect(planBlock.indexOf("sealCardParity(plan)")).toBeGreaterThan(planBlock.indexOf("itemsGuardStops("));

    const agentStart = src.indexOf("// EX-1 (P0-3): the one items guard, whatever the switches");
    const agentEnd = src.indexOf("} else if (state.question)", agentStart);
    const agentBlock = src.slice(agentStart, agentEnd);
    expect(agentBlock.indexOf("itemsGuardStops(")).toBeGreaterThan(-1);
    expect(agentBlock.indexOf("sealCardParity(plan)")).toBeGreaterThan(agentBlock.indexOf("itemsGuardStops("));

    const ansStart = src.indexOf("async function answerItemsScope(");
    const ansEnd = src.indexOf("async function missionObjectivesBrief(", ansStart);
    const ansBlock = src.slice(ansStart, ansEnd);
    expect(ansBlock.indexOf("countIssueOfPlan(")).toBeGreaterThan(-1);
    expect(ansBlock.indexOf("sealCardParity(plan)")).toBeGreaterThan(ansBlock.indexOf("countIssueOfPlan("));
  });
});
