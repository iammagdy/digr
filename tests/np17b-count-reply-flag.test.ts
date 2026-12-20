import { describe, expect, it } from "vitest";
import { answerIsCountReply, answerIsCountReplyIn, COUNT_REPLY_STATE_FILE } from "../agent/src/countReplyState";
import { LLM_PLANNER_STATE_FILE, recordCountQuestion, settleCountAnswer } from "../agent/src/llmPlanner/run";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { CAPABILITY_SCOPE_YES } from "../agent/src/runMission";
import { countQuestion } from "../src/lib/agentMission/countEvidence";
import { companyRuleTerms } from "../src/lib/agentMission/entities";
import { validateAndPricePlan, type PlanLookup, type RecordedCall } from "../src/lib/agentMission/plan";

const R1_REQUEST = "صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر";

function makeCall(id: string, endpointId: string, costUsd = 0.0005, rows = 10): RecordedCall {
  return { id, endpointId, ok: true, costUsd, rows };
}

function makeLookup(
  requestText: string,
  extra: Partial<PlanLookup> = {},
): PlanLookup {
  return {
    call: (id) =>
      id === "call_0001"
        ? makeCall(id, "aiark.companies.search", 0.0005, 10)
        : id === "call_0002"
          ? makeCall(id, "aiark.people.search", 0.001, 10)
          : null,
    evidenceText: () => null,
    endpointCapability: (id) => (id === "aiark.people.search" ? "b2b_contact" : "company_search"),
    endpointAllowed: () => true,
    isContactSource: (id) => id === "aiark.people.search",
    requestText,
    ...extra,
  };
}

function companyPlanInput(overrides: Record<string, unknown> = {}, withPeopleChild = true) {
  const companies = {
    key: "companies",
    title_ar: "الشركات",
    endpoint_id: "aiark.companies.search",
    expected_rows: 5,
    parent_key: null,
    deliver: true,
    columns: [
      { key: "name", title_ar: "اسم الشركة" },
      { key: "country", title_ar: "الدولة" },
    ],
    sample_rows: [{ name: "شركة برمجيات مصر", country: "EG" }],
    measured_by: ["call_0001"],
    ...overrides,
  };
  const people = {
    key: "people",
    title_ar: "صناع القرار",
    endpoint_id: "aiark.people.search",
    expected_rows: 10,
    parent_key: "companies",
    per_parent_rows: 2,
    deliver: true,
    columns: [
      { key: "name", title_ar: "الاسم" },
      { key: "email", title_ar: "البريد الإلكتروني" },
    ],
    sample_rows: [{ name: "أحمد", email: "a@co.eg" }],
    measured_by: ["call_0002"],
  };
  return {
    summary_ar: "ستحصل على شركات برمجيات في مصر.",
    stages: withPeopleChild ? [companies, people] : [companies],
  };
}

describe("NP-17(b) countReplyState helper (H1–H5, P2-1, P2-3)", () => {
  it("P2-3: COUNT_REPLY_STATE_FILE matches LLM_PLANNER_STATE_FILE", () => {
    expect(COUNT_REPLY_STATE_FILE).toBe(LLM_PLANNER_STATE_FILE);
  });

  it("H1: returns true when last asked entry is a confirmed count ask with matching trimmed answer", () => {
    const state = JSON.stringify({
      asked: [{ question: "يناسبك ٥ شركات؟", answer: "موافق", count: { confirmed: { companies: 5 } } }],
    });
    expect(answerIsCountReplyIn(state, "موافق")).toBe(true);
    expect(answerIsCountReplyIn(state, "  موافق  ")).toBe(true);
  });

  it("H2: returns false when last asked entry is a topic question (no count)", () => {
    const state = JSON.stringify({
      asked: [{ question: "أي قطاع؟", answer: "برمجيات" }],
    });
    expect(answerIsCountReplyIn(state, "برمجيات")).toBe(false);
  });

  it("H3: returns false when an earlier count entry matches but a newer topic entry is last", () => {
    const state = JSON.stringify({
      asked: [
        { question: "يناسبك ٥ شركات؟", answer: "موافق", count: { confirmed: { companies: 5 } } },
        { question: "أي قطاع؟", answer: "موافق" },
      ],
    });
    expect(answerIsCountReplyIn(state, "موافق")).toBe(false);
  });

  it("H4: returns false on missing, empty, invalid JSON, empty asked, differing answer, or empty answer", () => {
    const valid = JSON.stringify({
      asked: [{ question: "يناسبك؟", answer: "موافق", count: { confirmed: { companies: 5 } } }],
    });
    expect(answerIsCountReplyIn(null, "موافق")).toBe(false);
    expect(answerIsCountReplyIn(undefined, "موافق")).toBe(false);
    expect(answerIsCountReplyIn("", "موافق")).toBe(false);
    expect(answerIsCountReplyIn("{bad json", "موافق")).toBe(false);
    expect(answerIsCountReplyIn(JSON.stringify({ asked: [] }), "موافق")).toBe(false);
    expect(answerIsCountReplyIn(valid, "برمجيات")).toBe(false);
    expect(answerIsCountReplyIn(valid, "")).toBe(false);
    expect(answerIsCountReplyIn(valid, "   ")).toBe(false);
  });

  it("P2-1: returns false when last.count has no confirmed field (e.g. unconfirmed terminal path)", () => {
    const unconfirmed = JSON.stringify({
      asked: [{ question: "يناسبك؟", answer: "موافق", count: { options: ["٥ شركات"] } }],
    });
    expect(answerIsCountReplyIn(unconfirmed, "موافق")).toBe(false);
  });

  it("H5: NP-13 replay — ask count question, answer typed «موافق», settleCountAnswer -> go, then answerIsCountReply is true", async () => {
    const ask = countQuestion({
      company: { kind: "ask", candidates: [5], state: "candidates" },
      per: { kind: "ask", proposal: 2, isDefault: true },
      noun: null,
      person: null,
      requestText: R1_REQUEST,
    });
    const store = createMemoryStore();
    const mission = {
      ...newMission({ id: "msn_np17b_replay", user_id: "u", request_text: R1_REQUEST, status: "needs_input" }),
      plan_public: { question_options: ask.options_ar },
    };
    store.missions.set(mission.id, mission);
    expect((await recordCountQuestion(store, mission.id, ask)).kind).toBe("ask");

    const settled = await settleCountAnswer(
      store,
      { id: mission.id, request_text: R1_REQUEST, answer_text: "موافق", plan_public: mission.plan_public },
      CAPABILITY_SCOPE_YES,
    );
    expect(settled).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
    expect(await answerIsCountReply(store, { id: mission.id, answer_text: "موافق" })).toBe(true);
    expect(await answerIsCountReply(store, { id: mission.id, answer_text: null })).toBe(false);
  });
});

describe("NP-17(b) plan.ts sectorText isolation (N1–N7, P1-1, K1–K3)", () => {
  it("N1: code-built COMPANY stage with answerIsCountReply:true and answerText «موافق» drops «موافق» from subject_ar and terms", () => {
    const noAnswer = validateAndPricePlan(companyPlanInput(), makeLookup(R1_REQUEST));
    const withFlag = validateAndPricePlan(
      companyPlanInput(),
      makeLookup(R1_REQUEST, { answerText: "موافق", answerIsCountReply: true }),
    );
    expect(noAnswer.ok).toBe(true);
    expect(withFlag.ok).toBe(true);
    if (!noAnswer.ok || !withFlag.ok) return;

    const rel = withFlag.plan.stages[0].relevance!;
    expect(rel.subject_ar).not.toContain("موافق");
    expect(rel.terms.join(" ")).not.toContain("موافق");
    expect(rel).toEqual(noAnswer.plan.stages[0].relevance);
    expect(withFlag.plan.price).toEqual(noAnswer.plan.price);
    expect(withFlag.plan.stages[0].expected_rows).toBe(noAnswer.plan.stages[0].expected_rows);
  });

  it("N2: topic answer without flag still feeds terms and subject_ar", () => {
    const r = validateAndPricePlan(
      companyPlanInput({ sample_rows: [{ name: "شركة برمجيات", country: "EG" }] }, false),
      makeLookup("عايز شركات في مصر", { answerText: "برمجيات" }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].relevance?.terms).toContain("برمجيات");
    expect(r.plan.stages[0].relevance?.subject_ar).toBe("شركات برمجيات");
  });

  it("N3: STATE not wording — answer «برمجيات» with answerIsCountReply:true is NOT taken into sector terms", () => {
    const r = validateAndPricePlan(
      companyPlanInput({ sample_rows: [{ name: "شركة في مصر", country: "EG" }] }, false),
      makeLookup("عايز شركات في مصر", { answerText: "برمجيات", answerIsCountReply: true }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].relevance).toBeUndefined();
  });

  it("N4: STATE not wording — answer «موافق» as a real topic answer (flag absent) still feeds terms", () => {
    const r = validateAndPricePlan(
      companyPlanInput({ sample_rows: [{ name: "شركة في مصر", country: "EG" }] }, false),
      makeLookup("عايز شركات في مصر", { answerText: "موافق" }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].relevance?.terms).toContain("موافق");
  });

  it("N5: quantity at plan.ts:813-815 is unchanged when answerIsCountReply is true vs absent", () => {
    const withoutFlag = validateAndPricePlan(
      companyPlanInput(),
      makeLookup(R1_REQUEST, { answerText: "٧ شركات" }),
    );
    const withFlag = validateAndPricePlan(
      companyPlanInput(),
      makeLookup(R1_REQUEST, { answerText: "٧ شركات", answerIsCountReply: true }),
    );
    expect(withoutFlag.ok).toBe(true);
    expect(withFlag.ok).toBe(true);
    if (!withoutFlag.ok || !withFlag.ok) return;
    expect(withFlag.plan.stages[0].expected_rows).toBe(7);
    expect(withFlag.plan.stages[0].expected_rows).toBe(withoutFlag.plan.stages[0].expected_rows);
    expect(withFlag.plan.price).toEqual(withoutFlag.plan.price);
  });

  it("N7 + P1-1: model path — companyRuleTerms drops «موافق» and full plan with flag true equals no-answer plan (incl. cap-12 case)", () => {
    expect(companyRuleTerms(["برمجيات", "software"], R1_REQUEST)).not.toContain("موافق");
    expect(companyRuleTerms(["برمجيات", "software"], `${R1_REQUEST} موافق`)).toContain("موافق");

    // Cap-12 case: 11 model terms + 1 English term ("tech") + «موافق» would exceed 12 and drop "tech" if «موافق» leaked.
    const modelTerms = [
      "برمجيات", "تطوير", "أنظمة", "تطبيقات", "حلول",
      "تقنية", "سحابة", "بيانات", "شبكات", "أمن",
      "software", "tech",
    ];
    const sampleRows = [
      { name: "شركة برمجيات مصر", country: "EG" },
      { name: "Mansoura Tech", country: "EG" },
      { name: "مؤسسة موافق للتوريدات", country: "EG" },
      { name: "مخبز النيل", country: "EG" },
    ];
    const modelStage = {
      relevance: {
        subject_ar: "شركات برمجيات",
        terms: modelTerms,
        text_columns: ["name"],
        min_own_words: 0,
      },
      yield_from: "out_0001",
      sample_rows: [{ name: "شركة برمجيات مصر", country: "EG" }],
    };
    const evidenceText = (id: string) => (id === "out_0001" ? JSON.stringify(sampleRows) : null);

    const noAnswer = validateAndPricePlan(
      companyPlanInput(modelStage),
      makeLookup(R1_REQUEST, { evidenceText }),
    );
    const withFlag = validateAndPricePlan(
      companyPlanInput(modelStage),
      makeLookup(R1_REQUEST, { evidenceText, answerText: "موافق", answerIsCountReply: true }),
    );
    expect(noAnswer.ok).toBe(true);
    expect(withFlag.ok).toBe(true);
    if (!noAnswer.ok || !withFlag.ok) return;

    const relNo = noAnswer.plan.stages[0].relevance!;
    const relFlag = withFlag.plan.stages[0].relevance!;
    expect(relFlag.terms).toEqual(relNo.terms);
    expect(relFlag.terms).toContain("tech");
    expect(relFlag.terms).not.toContain("موافق");
    expect(withFlag.plan.stages[0].yield_share).toBe(noAnswer.plan.stages[0].yield_share);
    expect(withFlag.plan.stages[0].review_share).toBe(noAnswer.plan.stages[0].review_share);
    expect(withFlag.plan.stages[0].expected_rows).toBe(noAnswer.plan.stages[0].expected_rows);
    expect(withFlag.plan.price).toEqual(noAnswer.plan.price);
  });

  it("K1: unit case — count reply «١٠ شركات برمجيات» with flag true takes sector from request without duplicate or loss", () => {
    const r = validateAndPricePlan(
      companyPlanInput(),
      makeLookup(R1_REQUEST, { answerText: "١٠ شركات برمجيات", answerIsCountReply: true }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].relevance?.terms).toContain("برمجيات");
  });

  it("K2: request names no sector + count reply «موافق» with flag true -> no sector rule", () => {
    const r = validateAndPricePlan(
      companyPlanInput({ sample_rows: [{ name: "شركة النيل", country: "EG" }] }, false),
      makeLookup("هات ٥ شركات", { answerText: "موافق", answerIsCountReply: true }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].relevance).toBeUndefined();
  });

  it("K3: place reader at plan.ts:1128 still reads request + answer even when answerIsCountReply is true", () => {
    const r = validateAndPricePlan(
      companyPlanInput({ sample_rows: [{ name: "شركة برمجيات", country: "EG" }] }, false),
      makeLookup("هات ٥ شركات برمجيات", { answerText: "موافق مصر", answerIsCountReply: true }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const placeFilter = r.plan.stages[0].filters?.find((f) => f.kind === "place");
    expect(placeFilter).toMatchObject({ kind: "place", places: ["EG"], values: ["مصر"] });
  });
});
