import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvingReview, assertReplayInvariants, replay, REPLAY_USER } from "./helpers/agentReplay";
import { approveForCustomer, editPlanForCustomer, loadCustomerMission } from "../src/lib/agentMission/customerActions";
import { PAID_SOURCES_REQUIRED_AR } from "../src/lib/agentMission/plan";
import { emailsOf, fakeContextDev } from "./helpers/fakeContextDev";
import { tregResult } from "./helpers/agentHarness";
import { createMemoryStore } from "../agent/src/memoryStore";
import { checkUnderstanding, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { candidatesFor, directParserEndpoints } from "../agent/src/llmPlanner/catalogView";
import { runLlmPlanning } from "../agent/src/llmPlanner/run";
import { AUDIT_TOOL } from "../agent/src/cardAudit";
import { PARSERS } from "../src/lib/agentMission/sources";
import { loadTregCatalog } from "../src/lib/treg/catalog";

beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

const catalog = loadTregCatalog();
const CONTACT_URL = "https://acme.example/contact";
const FIVE_EMAILS = [
  "a1@acme.example",
  "a2@acme.example",
  "a3@acme.example",
  "a4@acme.example",
  "a5@acme.example",
];
const CONTACT_MARKDOWN = [
  "Acme Corp Contact Directory — Engineering, Sales, Support, Partnerships, and Media Relations.",
  "Reach our regional offices during business hours Sunday through Thursday or write to the department mailboxes listed below:",
  ...FIVE_EMAILS.map((e, i) => `Department Contact ${i + 1} (${["Sales", "Support", "Partnerships", "Media", "General"][i]}): ${e}`),
].join(" ");

function scriptedPlannerModel(answers: Record<string, unknown[]>): PlannerModel {
  return async ({ tool }) => {
    if (tool.name === AUDIT_TOOL) return { input: { conditions: [], claim_lines: [] }, costUsd: 0.001 };
    const next = (answers[tool.name] ?? []).shift();
    return next === undefined ? null : { input: next, costUsd: 0.001 };
  };
}

function emailParserWeb() {
  return fakeContextDev({
    parse: (parser) =>
      parser === "emails"
        ? { data: emailsOf(FIVE_EMAILS), credits: 1 }
        : { fail: { error_code: "NOT_FOUND" } },
    scrape: () => ({ markdown: CONTACT_MARKDOWN, credits: 1 }),
  });
}

function emailParserAnswers() {
  return {
    request_plan: [
      {
        decision: "plan",
        understanding_ar: "استخراج خمسة إيميلات من صفحة التواصل العامة للشركة.",
        assumptions_ar: [],
        steps: [
          {
            key: "contacts",
            title_ar: "بيانات التواصل",
            platform: PARSERS.emails.platform,
            capability: PARSERS.emails.capability,
            parent: null,
            deliver: true,
            count: { total: 5, all: false },
            topic: "إيميلات التواصل",
            search_terms: [],
          },
        ],
      },
    ],
    tool_choice: [
      {
        options: [
          {
            endpoint_id: PARSERS.emails.id,
            params_json: JSON.stringify({ url: CONTACT_URL }),
          },
        ],
      },
    ],
    field_map: [
      {
        fields: { id: ["email"], title: ["email"], link: ["email"], text: ["email"] },
        extra: [],
      },
    ],
  };
}

describe("DT-20261203-catalog-2 execution routing with multi_stage_engine OFF", () => {
  it("MP1: approved email-only contextdev.parse plan delivers 5 rows, makes 1 execution provider request, writes 1 release row, and charges 90 points (D-0404: no minimum; was 200)", async () => {
    const web = emailParserWeb();
    const r = await replay({
      request: `هات ٥ إيميلات من صفحة التواصل ${CONTACT_URL}`,
      web,
      planning: [],
      execution: () => [],
      answers: [],
      deps: (base) => ({ ...base, plannerModel: scriptedPlannerModel(emailParserAnswers()), reviewCall: approvingReview }),
    });

    // multi_stage_engine remained OFF throughout
    expect(r.store.events.some((e) => e.counts?.multi_stage === 1)).toBe(false);
    // 1 planning request + 1 execution request (and 0 TREG calls)
    expect(r.call).not.toHaveBeenCalled();
    expect(web.requests).toHaveLength(2);
    expect(r.rec.rows.filter((row) => row.jobId === null)).toHaveLength(1);
    expect(r.rec.rows.filter((row) => row.jobId === r.mission.job_id)).toHaveLength(1);

    // 5 rows delivered: shown = charged = 90 points, held 104 (the ordinary +15%; D-0404 removed the 200 minimum that made shown = held = charged), 1 full-hold release row
    expect(r.mission.delivered_units).toBe(5);
    expect(r.finalView.totalRows).toBe(5);
    expect(r.planView.priceLineAr).toContain("السعر حتى ٩٠ نقطة");
    expect(r.plannedPlan.price.maxChargePoints).toBe(90);
    expect(r.mission.reserved_points).toBe(104);
    expect(r.mission.charged_points).toBe(90);
    expect(r.money.ledger.filter((row) => row.type === "release")).toHaveLength(1);
    expect(r.money.ledger.find((row) => row.type === "release")?.delta).toBe(104);
    assertReplayInvariants(r, { expectDelivered: 5 });
  });

  it("MP2: turning plannable off AFTER approval still delivers 5 rows and settles 90 points (D-0404: no minimum; was 200), while blocking new plans", async () => {
    const web = emailParserWeb();
    let flippedAfterApproval = false;
    try {
      const r = await replay({
        request: `هات ٥ إيميلات من صفحة التواصل ${CONTACT_URL}`,
        web,
        planning: [],
        execution: () => [],
        answers: [],
        makeStore: () => {
          const store = createMemoryStore();
          const claim = store.claimMission.bind(store);
          store.claimMission = async (workerId, leaseSeconds) => {
            const claimed = await claim(workerId, leaseSeconds);
            if (claimed?.status === "executing") {
              PARSERS.emails.plannable = false;
              flippedAfterApproval = true;
            }
            return claimed;
          };
          return store;
        },
        deps: (base) => ({ ...base, plannerModel: scriptedPlannerModel(emailParserAnswers()), reviewCall: approvingReview }),
      });

      expect(flippedAfterApproval).toBe(true);
      expect(r.store.events.some((e) => e.counts?.multi_stage === 1)).toBe(false);
      expect(r.call).not.toHaveBeenCalled();
      expect(web.requests).toHaveLength(2);
      expect(r.mission.delivered_units).toBe(5);
      expect(r.planView.priceLineAr).toContain("السعر حتى ٩٠ نقطة");
      expect(r.plannedPlan.price.maxChargePoints).toBe(90);
      expect(r.mission.reserved_points).toBe(104);
      expect(r.mission.charged_points).toBe(90);
      expect(r.money.ledger.filter((row) => row.type === "release")).toHaveLength(1);
      assertReplayInvariants(r, { expectDelivered: 5 });

      // While the flag is off, new plans cannot offer or plan this parser
      const offered = directParserEndpoints({ contextdev: true });
      expect(offered.some((e) => e.id === PARSERS.emails.id)).toBe(false);
      expect(
        candidatesFor(
          catalog,
          null,
          PARSERS.emails.platform,
          `${PARSERS.emails.platform}.${PARSERS.emails.capability}`,
          8,
          { parsers: offered },
        ).some((e) => e.id === PARSERS.emails.id),
      ).toBe(false);
      const blockedPlan = await runLlmPlanning({
        mission: { id: "msn_flag_off_new", request_text: `هات ٥ إيميلات من صفحة التواصل ${CONTACT_URL}`, answer_text: null } as never,
        store: createMemoryStore(),
        gateway: { tregCall: async () => ({ ok: false as const, failed: true, http_status: 500, message: "no treg" }) } as never,
        catalog,
        access: null,
        words: { current: [`هات ٥ إيميلات من صفحة التواصل ${CONTACT_URL}`], earlier: [] } as never,
        now: Date.parse("2026-12-03T12:00:00Z"),
        web: {
          async parsePage() { throw new Error("must not parse when plannable is off"); },
          async webSearch() { throw new Error("not used"); },
          async webScrape() { throw new Error("not used"); },
          async peopleSearch() { throw new Error("not used"); },
        } as never,
        webAvailable: { contextdev: true },
        model: scriptedPlannerModel(emailParserAnswers()),
      });
      expect(blockedPlan.kind).not.toBe("plan");
      expect(web.requests).toHaveLength(2);
      expect(checkUnderstanding({ decision: "plan", understanding_ar: "تقييم", assumptions_ar: [], steps: [{ key: "s1", title_ar: "تقييم", platform: PARSERS["g2-reviews"].platform, capability: PARSERS["g2-reviews"].capability, parent: null, deliver: true, count: { total: 5, all: false }, topic: "x", search_terms: [] }] }, catalog, null, false, offered).ok).toBe(true);
    } finally {
      PARSERS.emails.plannable = true;
    }
  });

  it("MP3 (counter): TREG-only plan and Firecrawl web plan still route with the same dispatch and counts", async () => {
    // 1. TREG-only plan (apify.google.serp.maps returns 5 places, no direct web fallback)
    const tregAnswers = {
      request_plan: [
        {
          decision: "plan",
          understanding_ar: "خمسة مقاهي في الرياض من الخرائط.",
          assumptions_ar: [],
          steps: [
            {
              key: "places",
              title_ar: "المقاهي",
              platform: "google",
              capability: "serp.maps",
              parent: null,
              deliver: true,
              count: { total: 5, all: false },
              topic: "مقاهي في الرياض",
              search_terms: [],
            },
          ],
        },
      ],
      tool_choice: [
        {
          options: [
            {
              endpoint_id: "apify.google.serp.maps",
              params_json: JSON.stringify({ searchStringsArray: ["cafes in Riyadh"] }),
            },
          ],
        },
      ],
      field_map: [
        {
          fields: { id: ["placeId"], name: ["title"], title: ["title"], link: ["url"], text: ["description"] },
          extra: [],
        },
      ],
    };
    const placeRows = (prefix: string) =>
      Array.from({ length: 5 }, (_, k) => ({
        placeId: `ChIJ_${prefix}_${k + 1}`,
        title: `مقهى الرياض ${k + 1}`,
        url: `https://maps.example/${prefix}/${k + 1}`,
        description: "مقاهي في الرياض",
      }));

    const rTreg = await replay({
      request: "هات ٥ أماكن كافيهات في الرياض على الخرائط",
      planning: [],
      execution: () => [],
      answers: [
        tregResult(placeRows("p"), 0.001),
        tregResult(placeRows("e"), 0.001),
      ],
      deps: (base) => ({ ...base, plannerModel: scriptedPlannerModel(tregAnswers), reviewCall: approvingReview }),
    });

    expect(rTreg.store.events.some((e) => e.counts?.multi_stage === 1)).toBe(false);
    expect(rTreg.call).toHaveBeenCalledTimes(2);
    expect(rTreg.mission.delivered_units).toBe(5);
    expect(rTreg.plannedPlan.stages[0]?.endpoint_id).toBe("apify.google.serp.maps");
    assertReplayInvariants(rTreg, { expectDelivered: 5 });

    // 2. Firecrawl web plan (firecrawl.search via direct web gateway)
    const fcWeb = fakeContextDev({
      search: () =>
        Array.from({ length: 5 }, (_, k) => ({
          title: `خبر التقنية في السعودية رقم ${k + 1}`,
          url: `https://fc-news.example/${k + 1}`,
          description: "التقنية في السعودية",
        })),
    });
    const fcAnswers = {
      request_plan: [
        {
          decision: "plan",
          understanding_ar: "خمسة أخبار عن التقنية في السعودية.",
          assumptions_ar: [],
          steps: [
            {
              key: "news",
              title_ar: "الأخبار",
              platform: "web",
              capability: "web.search.news",
              parent: null,
              deliver: true,
              count: { total: 5, all: false },
              topic: "التقنية في السعودية",
              search_terms: [],
            },
          ],
        },
      ],
      tool_choice: [
        {
          options: [
            {
              endpoint_id: "firecrawl.search",
              params_json: JSON.stringify({ query: "التقنية في السعودية" }),
            },
          ],
        },
      ],
      field_map: [
        {
          fields: { id: ["url"], title: ["title"], link: ["url"], text: ["description"] },
          extra: [],
        },
      ],
    };

    const rFc = await replay({
      request: "هات ٥ منشورات وأخبار عن التقنية في السعودية",
      web: fcWeb,
      planning: [],
      execution: () => [],
      answers: [],
      // DT-20261204-free-route-price (D-0445 P0-1/P0-2, case M9): firecrawl.search is a paid tool while the catalog serves web news through a documented-free source, so this stage waits for the customer's
      // own paid consent. Approval without it is refused with the consent line (not the over-cap line) and holds nothing; the customer's confirmation changes no price.
      beforeApproval: async ({ client, missionId }) => {
        const card = await loadCustomerMission(client, { id: missionId, userId: REPLAY_USER });
        if (!card.ok) throw new Error("card not readable");
        const refused = await approveForCustomer(client, { id: missionId, userId: REPLAY_USER, isGuest: false, emailVerified: true, approvalVersion: card.view.approvalVersion });
        expect(refused).toMatchObject({ ok: false, error: PAID_SOURCES_REQUIRED_AR });
        const edited = await editPlanForCustomer(client, { id: missionId, userId: REPLAY_USER, edits: { stages: [{ key: "news", paid_sources: true }] }, approvalVersion: card.view.approvalVersion, requireApprovalVersion: true });
        expect(edited.ok).toBe(true);
      },
      deps: (base) => ({ ...base, plannerModel: scriptedPlannerModel(fcAnswers), reviewCall: approvingReview }),
    });

    expect(rFc.store.events.some((e) => e.counts?.multi_stage === 1)).toBe(false);
    expect(rFc.call).not.toHaveBeenCalled();
    expect(fcWeb.requests).toHaveLength(2);
    expect(rFc.plannedPlan.stages[0]?.endpoint_id).toBe("firecrawl.search");
    expect(rFc.mission.delivered_units).toBe(5);
    // the same price and hold as before the free-route change (5da51050): 143 max, 165 held
    expect([rFc.plannedPlan.price.maxChargePoints, rFc.plannedPlan.price.reservePoints, rFc.mission.reserved_points]).toEqual([143, 165, 165]);
    assertReplayInvariants(rFc, { expectDelivered: 5 });
  });
});
