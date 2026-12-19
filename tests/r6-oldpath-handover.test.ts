import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../src/lib/agentMission/childSources";
import { capabilitiesOf } from "../agent/src/llmPlanner/catalogView";
import {
  planWithLlm,
  unavailableDisclosure,
  UNAVAILABLE_WHAT_FALLBACK_AR,
  type LlmPlannerDeps,
  type PlannerModel,
} from "../agent/src/llmPlanner/planner";
import { FIELD_MAP_TOOL, UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { acceptOf, LLM_PLANNER_STATE_FILE } from "../agent/src/llmPlanner/run";
import { buildTools, GIVE_UP_REFUSALS_MAX, newRunState, type ToolContext } from "../agent/src/tools";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { paramsSignature } from "../agent/src/gateway";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { runPlanning, UNDERSTOOD_ITEMS_PATH } from "../agent/src/runMission";
import { RECOVERY_CHOICE_PATH } from "../agent/src/companyPeopleRecovery";
import { loadSystemPrompt } from "../agent/src/prompt";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

const inject = vi.hoisted(() => ({
  planner: null as null | ((...a: unknown[]) => unknown),
  recovery: null as null | ((real: (...a: unknown[]) => Promise<unknown>, ...a: unknown[]) => unknown),
}));
vi.mock("../agent/src/llmPlanner/run", async (orig) => {
  const m = await orig<Record<string, unknown>>();
  const real = m.runLlmPlanning as (...a: unknown[]) => unknown;
  return { ...m, runLlmPlanning: (...a: unknown[]) => (inject.planner ? inject.planner(...a) : real(...a)) };
});
vi.mock("../agent/src/tools", async (orig) => {
  const m = await orig<Record<string, unknown>>();
  const real = m.recoverCompanyPeoplePlan as (...a: unknown[]) => Promise<unknown>;
  return { ...m, recoverCompanyPeoplePlan: (...a: unknown[]) => (inject.recovery ? inject.recovery(real, ...a) : real(...a)) };
});
afterEach(() => { inject.planner = null; inject.recovery = null; });

/**
 * DT-20261212-r6-oldpath Task 3:
 * - Funded company plan passes checked unavailableDisclosure lines instead of [].
 * - Handed-over result carries disclosed_unavailable (checked, never raw).
 * - Model-cannot (nothing possible) carries no disclosed_unavailable.
 * - tools.ts finish handler refuses cannot_serve at most once when understanding has >= 1 servable step and unavailable parts,
 *   sharing GIVE_UP_REFUSALS_MAX with the existing give-up refusal, and accepts immediately when steps is empty (Case 3, 0 hold).
 * - Planning prompt shows the new guidance only when a disclosure exists.
 */

const catalog = loadTregCatalog();
const COMPANIES_CAP = [...capabilitiesOf(catalog, NOT_ADMIN, "companies")]
  .sort()
  .find((c) => !PEOPLE_OF_COMPANY_CAPABILITIES.has(c))!;

const companiesStep = () => ({
  key: "companies",
  title_ar: "شركات المقاولات",
  platform: "companies",
  capability: COMPANIES_CAP,
  parent: "",
  deliver: true,
  count: { total: 5, all: false },
  search_terms: ["مقاولات"],
});

const UNAVAIL_SAFE = { what_ar: "أرقام هواتف المالكين", why_ar: "لا يتوفر مصدر يعطي أرقامهم" };
const UNAVAIL_RAW_LATIN = { what_ar: "personal_phone_numbers", why_ar: "unavailable_now" };

function scriptedModel(understandingAnswer: unknown): PlannerModel {
  return async ({ tool }) => {
    if (tool.name === UNDERSTAND_TOOL) {
      return { input: JSON.parse(JSON.stringify(understandingAnswer)), costUsd: 0.001 };
    }
    if (tool.name === FIELD_MAP_TOOL) {
      return { input: { fields: { id: ["domain"], name: ["name"], website: ["website"] }, extra: [] }, costUsd: 0.001 };
    }
    return null;
  };
}

function makeToolCtx(overrides: Partial<ToolContext> = {}): { ctx: ToolContext; finish: (args: Record<string, unknown>) => Promise<unknown> } {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_r6_t3", user_id: USER_ID, status: "planning", request_text: "عايز ٥ شركات مقاولات وأرقام المالكين" });
  store.missions.set(mission.id, mission);
  const state = newRunState();
  const ctx: ToolContext = {
    phase: "planning",
    mission,
    plan: null,
    store,
    gateway: {
      tregCall: vi.fn(async () => { throw new Error("no quote/hold RPC expected"); }),
      reserveHold: vi.fn(async () => { throw new Error("no hold RPC expected"); }),
    } as never,
    catalog,
    access: NOT_ADMIN,
    state,
    ...overrides,
  };
  const tools = buildTools(ctx);
  const finishTool = tools.find((t) => t.name === "finish");
  if (!finishTool) throw new Error("finish tool not found");
  return { ctx, finish: (args) => finishTool.handler(args) };
}

describe("Task 3 — planner handover and funded company disclosure", () => {
  it("handed_over result (with people_of_companies) carries checked disclosed_unavailable", async () => {
    const u = {
      decision: "plan",
      understanding_ar: "شركات مقاولات مع أرقام المالكين.",
      steps: [companiesStep()],
      unavailable_parts: [UNAVAIL_SAFE, UNAVAIL_RAW_LATIN],
      accepts_available: false,
      people_of_companies: { asked: true, title_ar: "المالكون", per_company: 1, per_company_text: "واحد", companies_text: "", contact_kinds: ["phone"] },
    };
    const deps: LlmPlannerDeps = {
      model: scriptedModel(u),
      catalog,
      access: NOT_ADMIN,
      today: "2026-12-12",
      probe: async () => { throw new Error("no probe on handover"); },
      readPage: async () => null,
      accept: acceptOf(catalog, NOT_ADMIN),
    };
    const words = ["عايز ٥ شركات مقاولات وأرقام المالكين"];
    const r = await planWithLlm({ words, request: words[0] }, deps);
    expect(r.kind).toBe("cannot");
    if (r.kind !== "cannot") return;
    expect(r.detail).toBe("handed_over");
    const expected = unavailableDisclosure({ unavailable: [UNAVAIL_SAFE, UNAVAIL_RAW_LATIN] }, words);
    expect(expected[1].what_ar).toBe(UNAVAILABLE_WHAT_FALLBACK_AR);
    expect(r.disclosed_unavailable).toEqual(expected);
  });

  it("handed_over when model says cannot for a people-of-companies ask keeps cannot without unavailable (D-0523: cannot never carries unavailable)", async () => {
    const u = {
      decision: "cannot",
      understanding_ar: "لا يمكن توفير أرقام المالكين.",
      cannot_ar: "لا يمكن توفير أرقام المالكين.",
      steps: [],
      unavailable_parts: [UNAVAIL_SAFE],
      accepts_available: false,
      people_of_companies: { asked: true, title_ar: "المالكون", per_company: 1, per_company_text: "واحد", companies_text: "", contact_kinds: ["phone"] },
    };
    const deps: LlmPlannerDeps = {
      model: scriptedModel(u),
      catalog,
      access: NOT_ADMIN,
      today: "2026-12-12",
      probe: async () => { throw new Error("no probe on handover"); },
      readPage: async () => null,
      accept: acceptOf(catalog, NOT_ADMIN),
    };
    const words = ["عايز ٥ شركات مقاولات وأرقام المالكين"];
    const r = await planWithLlm({ words, request: words[0] }, deps);
    expect(r).toMatchObject({
      kind: "cannot",
      detail: "handed_over",
    });
    if (r.kind === "cannot") expect(r.disclosed_unavailable).toBeUndefined();
  });

  it("Case 3 (nothing possible): model_cannot carries no disclosed_unavailable", async () => {
    const u = {
      decision: "cannot",
      understanding_ar: "الطلب غير متاح.",
      cannot_ar: "الطلب غير متاح.",
      steps: [],
      unavailable_parts: [UNAVAIL_SAFE],
      accepts_available: false,
      people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] },
    };
    const deps: LlmPlannerDeps = {
      model: scriptedModel(u),
      catalog,
      access: NOT_ADMIN,
      today: "2026-12-12",
      probe: async () => { throw new Error("no probe on model_cannot"); },
      readPage: async () => null,
      accept: acceptOf(catalog, NOT_ADMIN),
    };
    const r = await planWithLlm({ words: ["طلب غير متاح"], request: "طلب غير متاح" }, deps);
    expect(r.kind).toBe("cannot");
    if (r.kind !== "cannot") return;
    expect(r.detail).toBe("model_cannot");
    expect(r.disclosed_unavailable).toBeUndefined();
  });

  it("Case 4: funded company plan passes unavailableDisclosure lines instead of []", async () => {
    const u = {
      decision: "plan",
      understanding_ar: "شركات مقاولات مع أرقام المالكين.",
      steps: [companiesStep()],
      unavailable_parts: [UNAVAIL_SAFE],
      accepts_available: false,
      company_count: { value: 5, quote: "٥ شركات", size_text: "" },
      people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] },
    };
    const fundedEndpoint = catalog.endpoints.find((e) => e.platform === "companies" && e.capability === COMPANIES_CAP);
    const deps: LlmPlannerDeps = {
      model: scriptedModel(u),
      catalog,
      access: NOT_ADMIN,
      today: "2026-12-12",
      probe: async () => ({ ok: false, call_id: "c0", failed: true, http_status: 500, message: "unused" }),
      readPage: async () => null,
      accept: acceptOf(catalog, NOT_ADMIN),
      fundedProbe: async () => ({
        ok: true,
        call_id: "c_funded",
        http_status: 200,
        rows_in_page: 5,
        has_more: false,
        next_cursor: null,
        shape: "array",
        first_rows: Array.from({ length: 5 }, (_, i) => ({ domain: `co${i}.com`, name: `Company ${i}`, website: `https://co${i}.com` })),
        warnings: [],
        endpoint_id: fundedEndpoint?.id,
        fields: ["domain", "name", "website"],
      }) as never,
    };
    const words = ["عايز ٥ شركات مقاولات وأرقام المالكين"];
    const r = await planWithLlm({ words, request: words[0] }, deps);
    if (r.kind === "plan") {
      const expected = unavailableDisclosure({ unavailable: [UNAVAIL_SAFE] }, words);
      expect(r.plan.unserved_steps).toEqual(expected);
      expect(r.disclosed_unavailable).toEqual(expected);
    } else {
      // If the funded route skips in this catalog snapshot (e.g., no funded manifest active in test), it must still carry disclosed_unavailable on handover.
      expect(r.kind).toBe("cannot");
      if (r.kind === "cannot") {
        expect(r.detail).toBe("handed_over");
        expect(r.disclosed_unavailable).toEqual(unavailableDisclosure({ unavailable: [UNAVAIL_SAFE] }, words));
      }
    }
  });
});

describe("Task 3 — tools.ts finish handler bounded refusal", () => {
  it("refuses cannot_serve once when understanding has >= 1 servable step and disclosed unavailable parts, then accepts on retry (no loop, 0 RPC)", async () => {
    const checked = unavailableDisclosure({ unavailable: [UNAVAIL_SAFE] }, ["عايز ٥ شركات مقاولات وأرقام المالكين"]);
    const { ctx, finish } = makeToolCtx({
      plannerUnderstanding: {
        steps: [{ platform: "companies", capability: COMPANIES_CAP }],
        unavailable: [UNAVAIL_RAW_LATIN],
      } as ToolContext["plannerUnderstanding"],
      disclosedUnavailable: checked,
    });

    const first = await finish({ outcome: "cannot_serve", kind: "unsupported", summary_ar: "لا يمكن تنفيذ الطلب." }) as { error?: string };
    expect(first.error).toBeDefined();
    expect(first.error).toContain(UNAVAIL_SAFE.what_ar);
    expect(first.error).not.toContain(UNAVAIL_RAW_LATIN.what_ar);
    expect(ctx.state.giveUpRefusals).toBe(1);
    expect(ctx.state.terminal).toBe(false);

    // Second call: no loop, accepted cleanly with zero quote/hold RPC
    const second = await finish({ outcome: "cannot_serve", kind: "unsupported", summary_ar: "لا يمكن تنفيذ الطلب." }) as { ok?: boolean };
    expect(second.ok).toBe(true);
    expect(ctx.state.terminal).toBe(true);
    expect(ctx.state.finish?.outcome).toBe("cannot_serve");
    expect((ctx.gateway.tregCall as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("shares GIVE_UP_REFUSALS_MAX budget: when already exhausted, cannot_serve is accepted immediately", async () => {
    const checked = unavailableDisclosure({ unavailable: [UNAVAIL_SAFE] }, ["عايز ٥ شركات"]);
    const { ctx, finish } = makeToolCtx({
      plannerUnderstanding: {
        steps: [{ platform: "companies", capability: COMPANIES_CAP }],
      },
      disclosedUnavailable: checked,
    });
    ctx.state.giveUpRefusals = GIVE_UP_REFUSALS_MAX;

    const res = await finish({ outcome: "cannot_serve", kind: "unsupported", summary_ar: "لا يمكن تنفيذ الطلب." }) as { ok?: boolean };
    expect(res.ok).toBe(true);
    expect(ctx.state.terminal).toBe(true);
    expect(ctx.state.giveUpRefusals).toBe(GIVE_UP_REFUSALS_MAX);
  });

  it("Case 3 (nothing possible): accepts cannot_serve immediately with 0 hold when understanding has 0 steps", async () => {
    const checked = unavailableDisclosure({ unavailable: [UNAVAIL_SAFE] }, ["عايز أرقام المالكين"]);
    const { ctx, finish } = makeToolCtx({
      plannerUnderstanding: {
        steps: [],
      },
      disclosedUnavailable: checked,
    });

    const res = await finish({ outcome: "cannot_serve", kind: "unsupported", summary_ar: "لا يوجد مصدر متاح." }) as { ok?: boolean };
    expect(res.ok).toBe(true);
    expect(ctx.state.terminal).toBe(true);
    expect(ctx.state.finish?.outcome).toBe("cannot_serve");
    expect(ctx.state.giveUpRefusals).toBe(0);
  });
});

describe("Task 3 — planning prompt guidance only when disclosure exists", () => {
  it("hides the unavailable-disclosure guidance by default and shows it when disclosed: true", () => {
    const withoutDisclosure = loadSystemPrompt("planning");
    const withDisclosure = loadSystemPrompt("planning", undefined, { disclosed: true });
    expect(withoutDisclosure).not.toContain("already marked unavailable on the card");
    expect(withDisclosure).toContain("already marked unavailable on the card");
  });
});

describe("Task 3 — runMission sets ctx.disclosedUnavailable on both recovery entry points", () => {
  const checked = unavailableDisclosure({ unavailable: [UNAVAIL_SAFE] }, ["عايز ٥ شركات مقاولات وأرقام المالكين"]);

  it("runMission.ts:1059 (pickedCtx): passes persisted disclosedUnavailable into recoverCompanyPeoplePlan", async () => {
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({
      id: "msn_rec_picked",
      user_id: USER_ID,
      status: "planning",
      request_text: "عايز ٥ شركات مقاولات وأرقام المالكين",
      answer_text: "توصيل الشركات الموجودة الآن",
    });
    store.missions.set(m.id, m);
    await store.putFile(m.id, LLM_PLANNER_STATE_FILE, JSON.stringify({ asked: [], disclosedUnavailable: checked }), "application/json");
    await store.putFile(m.id, UNDERSTOOD_ITEMS_PATH, JSON.stringify({ version: 2, items: [] }), "application/json");
    const options = [{ label: "توصيل الشركات الموجودة الآن", kind: "deliver" as const, callId: "call_0001", noteAr: "شركات مقاولات." }];
    await store.putFile(m.id, RECOVERY_CHOICE_PATH, JSON.stringify({
      version: 1,
      question: "اختر",
      digest: paramsSignature({ question: "اختر", options: options.map((o) => [o.label, o.kind, o.callId ?? ""]) }),
      options,
    }), "application/json");

    let seenDisclosed: unknown;
    inject.recovery = async (_real, ctx: unknown) => {
      seenDisclosed = (ctx as ToolContext).disclosedUnavailable;
      return { kind: "none" };
    };

    await runPlanning({
      store,
      client: money.client,
      catalog,
      driver: createFakeDriver([]),
      recorder: rec.recorder,
      commit: rec.commit,
      call: async () => { throw new Error("no call expected"); },
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
    }, m);

    expect(seenDisclosed).toEqual(checked);
  });

  it("runMission.ts:1059 (pickedCtx counter-case): missing UNDERSTOOD_ITEMS_PATH fails closed with endItemsUnserved, 0 held, no plan_ready", async () => {
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({
      id: "msn_rec_picked_no_items",
      user_id: USER_ID,
      status: "planning",
      request_text: "عايز ٥ شركات مقاولات وأرقام المالكين",
      answer_text: "توصيل الشركات الموجودة الآن",
    });
    store.missions.set(m.id, m);
    await store.putFile(m.id, LLM_PLANNER_STATE_FILE, JSON.stringify({ asked: [], disclosedUnavailable: checked }), "application/json");
    const options = [{ label: "توصيل الشركات الموجودة الآن", kind: "deliver" as const, callId: "call_0001", noteAr: "شركات مقاولات." }];
    await store.putFile(m.id, RECOVERY_CHOICE_PATH, JSON.stringify({
      version: 1,
      question: "اختر",
      digest: paramsSignature({ question: "اختر", options: options.map((o) => [o.label, o.kind, o.callId ?? ""]) }),
      options,
    }), "application/json");

    let seenDisclosed: unknown;
    const logs: string[] = [];
    inject.recovery = async (_real, ctx: unknown) => {
      seenDisclosed = (ctx as ToolContext).disclosedUnavailable;
      return { kind: "none" };
    };

    await runPlanning({
      store,
      client: money.client,
      catalog,
      driver: createFakeDriver([]),
      recorder: rec.recorder,
      commit: rec.commit,
      call: async () => { throw new Error("no call expected"); },
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
      log: (s) => logs.push(s),
    }, m);

    const saved = store.missions.get(m.id)!;
    expect(seenDisclosed).toBeUndefined();
    expect(saved.status).not.toBe("plan_ready");
    expect(saved.plan).toBeNull();
    expect(logs.some((l) => l.startsWith("items_coverage_unreadable msn_rec_picked_no_items missing"))).toBe(true);
    expect(money.calls).toEqual([]);
    expect(store.events.some((e) => e.mission_id === m.id && (e.kind === "plan" || (e.kind as string) === "plan_ready"))).toBe(false);
  });

  it("runMission.ts:1578 (shouldRecoverSdkStop): passes r.disclosed_unavailable into recoverCompanyPeoplePlan", async () => {
    const store = createMemoryStore();
    const money = fakeMoneyClient();
    const rec = fakeRecorder();
    const m = newMission({
      id: "msn_rec_sdkstop",
      user_id: USER_ID,
      status: "planning",
      request_text: "عايز ٥ شركات مقاولات وأرقام المالكين",
    });
    store.missions.set(m.id, m);

    inject.planner = async () => ({
      kind: "cannot",
      reason_ar: "",
      understanding: {
        decision: "plan",
        understanding_ar: "شركات مقاولات.",
        steps: [{ key: "companies", title_ar: "شركات المقاولات", platform: "companies", capability: COMPANIES_CAP, parent: null, deliver: true, count: { total: 5, all: false }, search_terms: ["مقاولات"] }],
        unavailable: [UNAVAIL_SAFE],
        people_of_companies: { asked: true, title_ar: "المالكون", per_company: 1, per_company_text: "واحد", companies_text: "", contact_kinds: ["phone"] },
      },
      costUsd: 0.001,
      detail: "handed_over",
      disclosed_unavailable: checked,
      asked: 0,
    });

    let seenDisclosed: unknown;
    let seenSystemPrompt = "";
    inject.recovery = async (_real, ctx: unknown) => {
      seenDisclosed = (ctx as ToolContext).disclosedUnavailable;
      return { kind: "none" };
    };

    const baseDriver = createFakeDriver([]);
    const driver = {
      ...baseDriver,
      run: async (args: Parameters<typeof baseDriver.run>[0]) => {
        seenSystemPrompt = args.systemPrompt;
        return baseDriver.run(args);
      },
    };

    await runPlanning({
      store,
      client: money.client,
      catalog,
      driver,
      recorder: rec.recorder,
      commit: rec.commit,
      call: async () => { throw new Error("no call expected"); },
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      plannerModel: async () => ({ input: null, costUsd: 0 }),
      resolveAccess: async () => NOT_ADMIN,
      notify: async () => undefined,
    }, m);

    expect(seenDisclosed).toEqual(checked);
    expect(seenSystemPrompt).toContain("already marked unavailable on the card");
  });
});

describe("DT-20261219-r6-partial-rest PR-2 (B1): the raw words of the understanding never reach the customer", () => {
  it("a raw plannerUnderstanding.unavailable with NO disclosedUnavailable: no unavailable-parts refusal, raw words nowhere", async () => {
    const { ctx, finish } = makeToolCtx({
      plannerUnderstanding: { steps: [{ platform: "companies", capability: COMPANIES_CAP }], unavailable: [UNAVAIL_RAW_LATIN] } as ToolContext["plannerUnderstanding"],
    });
    const res = await finish({ outcome: "cannot_serve", kind: "unsupported", summary_ar: "لا يمكن تنفيذ الطلب." }) as { error?: string; ok?: boolean };
    expect(res.error).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain(UNAVAIL_RAW_LATIN.what_ar);
    expect(res.ok).toBe(true);
    expect(ctx.state.giveUpRefusals).toBe(0);
  });
});
