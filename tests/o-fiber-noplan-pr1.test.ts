import { describe, expect, it, vi } from "vitest";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { NO_CALLS_NUDGE, PLANNING_NUDGE } from "../agent/src/nudge";
import { buildOfferPartialTool, PARTIAL_NOTE_AR, PARTIAL_QUESTION_AR } from "../agent/src/partialOffer";
import { readPlanningState } from "../agent/src/planningState";
import { runPlanning, type RunnerDeps } from "../agent/src/runMission";
import { newRunState } from "../agent/src/tools";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities/flag";
import { nextCapabilitiesFor } from "../src/lib/agentMission/childSources";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { classifyNoCardEnd, NO_PLAN_SILENT_AR, noCardSentenceAr } from "../src/lib/agentMission/refusal";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { toArabicDigits } from "../src/lib/arabicDigits";
import { toolDescribeEndpoint } from "../src/lib/modelPlanner/tools";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { loadTregCatalog, platformNameArOf } from "../src/lib/treg/catalog";
import { policyVerdict } from "../src/lib/treg/dataPolicy";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { seedCountConfirmation } from "./helpers/countSeed";

const FIBER_TRIGGER = "fiber-ai.people.github.to_linkedin.trigger";

describe("O-FIBER-NOPLAN PR-1: platformNameArOf", () => {
  it("reads Arabic platform name for linkedin from scripts/catalog/platforms.json and returns empty string for unknown key", () => {
    expect(platformNameArOf("linkedin")).toBe("لينكد إن");
    expect(platformNameArOf("linkedin")).not.toBe("");
    expect(platformNameArOf("unknown-platform-key-xyz")).toBe("");
  });
});

describe("O-FIBER-NOPLAN PR-1: MP3 & MP3b partial offer and describe nextSteps", () => {
  it("MP3: described fiber trigger + offer_partial(300) produces needs_input with exact COPY strings and priceMissionByCode X < Y", async () => {
    const catalog = loadTregCatalog();
    const ep = catalog.byId.get(FIBER_TRIGGER)!;
    expect(ep).toBeDefined();

    const routeUsd = unitCost(ep, catalog)!.usd;
    const next = nextCapabilitiesFor(ep, catalog, (id) => policyVerdict(id, NOT_ADMIN).allowed);
    const emailIds = next.filter((n) => n.gives_work_email).flatMap((n) => n.endpoint_ids);
    const emailUsd = emailIds
      .map((id) => catalog.byId.get(id)!)
      .map((e) => unitCost(e, catalog)?.usd)
      .filter((u): u is number => typeof u === "number" && u > 0)
      .sort((a, b) => a - b)[0]!;

    const expectedX = Math.max(1, Math.round(priceMissionByCode([{ rows: 300, costPerRowUsd: routeUsd, deliver: true }]).reservePoints));
    const expectedY = Math.max(
      expectedX + 1,
      Math.ceil(
        priceMissionByCode([
          { rows: 300, costPerRowUsd: routeUsd, deliver: true, stageKey: "part" },
          { rows: 300, costPerRowUsd: emailUsd, deliver: false, stageKey: "email", parentKey: "part" },
        ]).maxChargePoints,
      ),
    );
    expect(expectedX).toBeLessThan(expectedY);

    const store = createMemoryStore();
    const missionId = "msn_mp3";
    const req = "عايز ٣٠٠ شخص من جيت هاب مع بريد العمل";
    store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: req, status: "planning" }));
    await seedCountConfirmation(store, missionId, req, { companies: 300 });

    const rec = fakeRecorder();
    const driver = createFakeDriver([
      { tool: "describe_endpoint", args: { id: FIBER_TRIGGER } },
      { tool: "offer_partial", args: { endpoint_id: FIBER_TRIGGER, count: 300 } },
    ]);
    const deps: RunnerDeps = {
      store,
      client: fakeMoneyClient().client,
      catalog,
      driver,
      recorder: rec.recorder,
      commit: rec.commit,
      call: vi.fn(async () => tregResult({}, 0)) as any,
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
    };
    deps.plannerModel = async () => ({
      input: {
        decision: "plan",
        understanding_ar: "جمع بيانات الأشخاص.",
        steps: [{ key: "people", platform: "people", capability: "people.search", parent: null }],
      },
      costUsd: 0,
    });

    await runPlanning(deps, store.missions.get(missionId)!);

    expect(driver.results[0].result).toMatchObject({ ok: true });
    expect(driver.results[1].result).toMatchObject({ ok: true });
    const m = store.missions.get(missionId)!;
    expect(m.status).toBe("needs_input");
    expect(m.question_ar).toBe(`${PARTIAL_QUESTION_AR} ${PARTIAL_NOTE_AR}`);
    expect(PARTIAL_NOTE_AR).toContain("ما وجدناه منه");
    expect(checkCustomerText(PARTIAL_QUESTION_AR).issues).toEqual([]);
    expect(checkCustomerText(PARTIAL_NOTE_AR).issues).toEqual([]);

    const opts = (m.plan_public as any)?.question_options as string[];
    expect(opts).toHaveLength(2);
    expect(opts[0]).toContain("روابط صفحات لينكد إن");
    expect(opts[1]).toContain("روابط صفحات لينكد إن");
    expect(opts[0]).toBe(`روابط صفحات لينكد إن فقط (${toArabicDigits(expectedX)} نقطة)`);
    expect(opts[1]).toBe(`روابط صفحات لينكد إن + بريد العمل (حتى ${toArabicDigits(expectedY)} نقطة)`);
    expect(checkCustomerText(opts[0]).issues).toEqual([]);
    expect(checkCustomerText(opts[1]).issues).toEqual([]);
  });

  it("MP3b: toolDescribeEndpoint of fiber trigger exposes nextSteps with gives_work_email: true and only allowed endpoints (no personal email)", () => {
    const catalog = loadTregCatalog();
    const res = toolDescribeEndpoint({ id: FIBER_TRIGGER }, NOT_ADMIN, catalog);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const nextSteps = res.endpoint.nextSteps as Array<{ capability: string; endpoint_ids: string[]; gives_work_email: boolean }>;
    expect(Array.isArray(nextSteps)).toBe(true);
    const workEmailSteps = nextSteps.filter((s) => s.gives_work_email);
    expect(workEmailSteps.length).toBeGreaterThan(0);
    for (const step of workEmailSteps) {
      expect(step.capability).not.toBe("people.email.find.personal");
      for (const id of step.endpoint_ids) {
        expect(policyVerdict(id, NOT_ADMIN).allowed).toBe(true);
        expect(catalog.byId.get(id)?.capability).not.toBe("people.email.find.personal");
      }
    }
  });
});

describe("O-FIBER-NOPLAN PR-1: CC7 & CC8 & MP5", () => {
  it("CC7: offer_partial refuses on no output_links, not_described, and when question already asked without writing", async () => {
    const catalog = loadTregCatalog();
    const noLinksEp = [...catalog.byId.values()].find((e) => !e.output_links || e.output_links.length === 0)!;
    expect(noLinksEp).toBeDefined();

    const makeTool = (described: string[], question: string | null) => {
      const store = createMemoryStore();
      const mission = newMission({ id: "msn_cc7", user_id: USER_ID, request_text: "test", status: "planning" });
      store.missions.set(mission.id, mission);
      const state = newRunState();
      for (const d of described) state.described.add(d);
      state.question = question;
      const tool = buildOfferPartialTool({ store, mission, state, catalog, access: NOT_ADMIN });
      return { store, mission, tool };
    };

    // 1. not described
    {
      const { store, mission, tool } = makeTool([], null);
      const r = await tool.handler({ endpoint_id: FIBER_TRIGGER, count: 10 });
      expect(r).toMatchObject({ ok: false, refused: "not_described" });
      expect(store.missions.get(mission.id)?.question_ar).toBeNull();
      expect(store.events.filter((e) => e.kind === "question")).toHaveLength(0);
    }

    // 2. no output_links
    {
      const { store, mission, tool } = makeTool([noLinksEp.id], null);
      const r = await tool.handler({ endpoint_id: noLinksEp.id, count: 10 });
      expect(r).toMatchObject({ ok: false, refused: "no_partial_source" });
      expect(store.missions.get(mission.id)?.question_ar).toBeNull();
      expect(store.events.filter((e) => e.kind === "question")).toHaveLength(0);
    }

    // 3. question already asked
    {
      const { store, mission, tool } = makeTool([FIBER_TRIGGER], "already asked");
      const r = await tool.handler({ endpoint_id: FIBER_TRIGGER, count: 10 });
      expect(r).toMatchObject({ ok: false, refused: "question_asked" });
      expect(store.missions.get(mission.id)?.question_ar).toBeNull();
      expect(store.events.filter((e) => e.kind === "question")).toHaveLength(0);
    }
  });

  it.each([false, true])("MP5 (checkpointOn=%s): 2 people_not_asked refusals with 0 calls trigger exactly 1 NO_CALLS_NUDGE with refusal count and end unserved", async (checkpointOn) => {
    const catalog = loadTregCatalog();
    const store = createMemoryStore();
    if (checkpointOn) store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = true;

    const missionId = `msn_mp5_${checkpointOn}`;
    const req = "هات شركات برمجة في مصر";
    store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: req, status: "planning" }));
    await seedCountConfirmation(store, missionId, req, { companies: 10 });

    const prompts: string[] = [];
    const rec = fakeRecorder();
    const driver = {
      async run(input: any) {
        prompts.push(input.userPrompt);
        let turns = 0;
        if (prompts.length === 1) {
          const tregCall = input.tools.find((t: any) => t.name === "treg_call");
          for (let i = 0; i < 2; i += 1) {
            turns += 1;
            const r = await tregCall.handler({ endpoint_id: FIBER_TRIGGER, params: {}, why: "test" });
            expect(r).toMatchObject({ ok: false, refused: "people_not_asked" });
          }
        }
        const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
        await input.onUsage?.({ usage, costUsd: 0.01 });
        return { llmCostUsd: 0.01, turns, usage, stop: "end" as const };
      },
    };

    const deps: RunnerDeps = {
      store,
      client: fakeMoneyClient().client,
      catalog,
      driver: driver as any,
      recorder: rec.recorder,
      commit: rec.commit,
      call: vi.fn(async () => tregResult({}, 0)) as any,
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
    };
    deps.plannerModel = async () => ({
      input: {
        decision: "plan",
        understanding_ar: "جمع بيانات شركات.",
        steps: [{ key: "companies", platform: "companies", capability: "companies.search", parent: null }],
      },
      costUsd: 0,
    });

    await runPlanning(deps, store.missions.get(missionId)!);

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain(NO_CALLS_NUDGE);
    expect(prompts[1]).toContain("people_not_asked x2");

    const m = store.missions.get(missionId)!;
    expect(m.status).toBe("unserved");
    expect(m.summary_ar).toBe(NO_PLAN_SILENT_AR);

    const adminFlagEvent = store.events.find((e) => e.mission_id === missionId && e.kind === "call" && (e.counts as any)?.no_plan_silent === 1);
    expect(adminFlagEvent).toBeDefined();
    expect((adminFlagEvent!.counts as any)).toMatchObject({
      no_plan_silent: 1,
      tool_refused_people_not_asked: 2,
    });

    const savedState = await readPlanningState(store, missionId);
    if (checkpointOn) {
      expect(savedState).not.toBeNull();
    } else {
      expect(savedState).toBeNull();
    }
  });

  it("CC8: when a planning call returned rows, PLANNING_NUDGE runs and NO_CALLS_NUDGE does not", async () => {
    const catalog = loadTregCatalog();
    const companyEp = [...catalog.byId.values()]
      .filter((e) => e.capability === "companies.search" && policyVerdict(e.id, NOT_ADMIN).allowed && unitCost(e, catalog)?.usd)
      .sort((a, b) => (unitCost(a, catalog)?.usd ?? Infinity) - (unitCost(b, catalog)?.usd ?? Infinity))[0]!;
    expect(companyEp).toBeDefined();

    const store = createMemoryStore();
    const missionId = "msn_cc8";
    const req = "هات شركات برمجة في مصر";
    store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: req, status: "planning" }));
    await seedCountConfirmation(store, missionId, req, { companies: 10 });

    const prompts: string[] = [];
    const rec = fakeRecorder();
    const driver = {
      async run(input: any) {
        prompts.push(input.userPrompt);
        let turns = 0;
        if (prompts.length === 1) {
          const tregCall = input.tools.find((t: any) => t.name === "treg_call");
          turns += 1;
          await tregCall.handler({ endpoint_id: companyEp.id, params: { query: "software" }, why: "cheapest companies source for test" });
        }
        const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
        await input.onUsage?.({ usage, costUsd: 0.01 });
        return { llmCostUsd: 0.01, turns, usage, stop: "end" as const };
      },
    };

    const deps: RunnerDeps = {
      store,
      client: fakeMoneyClient().client,
      catalog,
      driver: driver as any,
      recorder: rec.recorder,
      commit: rec.commit,
      call: vi.fn(async () => tregResult({ output: { data: { items: [{ name: "Acme", website: "https://acme.example" }] } } }, 0.005)) as any,
      models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
      resolveAccess: async () => NOT_ADMIN,
    };
    deps.plannerModel = async () => ({
      input: {
        decision: "plan",
        understanding_ar: "جمع بيانات شركات.",
        steps: [{ key: "companies", platform: "companies", capability: "companies.search", parent: null }],
      },
      costUsd: 0,
    });

    await runPlanning(deps, store.missions.get(missionId)!);

    expect(prompts.length).toBeGreaterThanOrEqual(2);
    expect(prompts[1]).toContain(PLANNING_NUDGE);
    expect(prompts[1]).not.toContain(NO_CALLS_NUDGE);
  });
});

describe("O-FIBER-NOPLAN PR-1: no_plan_silent classifier & forbidden words", () => {
  // MP4: classifyNoCardEnd({endedWithoutAnswer:true, stop:"end", calls:[]}) → {cls:"unsupported", reason:"no_plan_silent"}
  it("MP4: classifyNoCardEnd with no planning calls returns no_plan_silent", () => {
    const result = classifyNoCardEnd({
      endedWithoutAnswer: true,
      stop: "end",
      calls: [],
      claim: "empty",
      peopleAsked: false,
      peopleEndpointIds: new Set(),
      planRejections: { count: 0, last: "", categories: {} },
      sourcesAvailable: false,
    } as any);
    expect(result.cls).toBe("unsupported");
    expect(result.reason).toBe("no_plan_silent");
  });

  // MP4: noCardSentenceAr gives NO_PLAN_SILENT_AR and passes checkCustomerText
  it("MP4: noCardSentenceAr gives NO_PLAN_SILENT_AR with 0 checkCustomerText issues", () => {
    const verdict = { cls: "unsupported" as const, reason: "no_plan_silent" } as const;
    const sentence = noCardSentenceAr(verdict);
    expect(sentence).toBe(NO_PLAN_SILENT_AR);
    const checked = checkCustomerText(sentence);
    expect(checked.issues).toEqual([]);
  });

  // CC4: classifyNoCardEnd with planning calls ≥1 should return internal no_plan(end)
  it("CC4: classifyNoCardEnd with planning calls returns internal no_plan", () => {
    const result = classifyNoCardEnd({
      endedWithoutAnswer: true,
      stop: "end",
      claims: [],
      calls: [{ phase: "planning", status: "ok", endpoint_id: "some-id", rows_returned: 5 }],
      peopleAsked: false,
      peopleEndpointIds: new Set(),
      planRejections: { count: 0, last: "", categories: {} },
      sourcesAvailable: false,
    } as any);
    // With ≥1 planning call row, should be internal no_plan(end), not no_plan_silent
    expect(result.reason).not.toBe("no_plan_silent");
    expect(result.cls).toBe("internal");
  });

  // Forbidden words: none in any new customer-facing string
  it("Forbidden words: new customer strings have no forbidden words", () => {
    for (const s of [NO_PLAN_SILENT_AR, PARTIAL_QUESTION_AR, PARTIAL_NOTE_AR]) {
      expect(s).not.toContain("حد من جانبنا");
      expect(s).not.toContain("بعد قليل");
      expect(s).not.toContain("جرّب مرة أخرى");
      expect(s).not.toContain("$");
    }
  });
});
