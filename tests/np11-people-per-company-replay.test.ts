import { describe, expect, it } from "vitest";
import { isSellable, loadTregCatalog } from "../src/lib/treg/catalog";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { peopleSourcesForCompanies } from "../src/lib/agentMission/childSources";
import { ABSENT_COUNT_PROPOSAL, PERSON_DISPLAY_LABEL, countQuestion, decidePerCompany } from "../src/lib/agentMission/countEvidence";
import { perParentQuantities, unservedPerParentAsks } from "../src/lib/agentMission/quantity";
import { validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";

/**
 * NP-11 (DT-20261219-np11-people-per-company) REPLAY of the live L2 mission msn_49c05e… (2026-12-19 12:05Z, test account): request «صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر», the code's own count question
 * printed «يناسبك ٥ شركات، ٢ شخص من كل شركة؟» (no safe role noun in the request → the people label «شخص»), the customer tapped it, and the plan was refused twice («people_saved_unserved»), then the recovery too.
 * Built from the mission's real data on fakes: the same two saved calls (companies search 50 rows, people-of-company call perPage 2 → 2 rows), the same request and answer texts, the same count proof (٥ companies, ٢ per company).
 * The worker builds the plan check's `requestText` as request + answer AND passes the answer again as `answerText` (agent/src/tools.ts makeLookup), so the answer's per-parent number was read TWICE; two equal asks break
 * the «one child stage and one ask» rule, and the people ask («شخص») names no word of the people stage's title.
 * No model, no provider, no network: only the plan check (pure) and the count question (pure).
 */
const catalog = loadTregCatalog();
const allowed = (id: string) => isSellable(id, catalog) && !blockedEndpointReason(id);

const REQUEST = "صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر";
const ANSWER_2 = "٥ شركات، ٢ شخص من كل شركة";
const ANSWER_1 = "٥ شركات، ١ شخص من كل شركة";

const companies = { key: "companies", title_ar: "شركات البرمجيات في مصر", endpoint_id: "tomba.companies.search.reveal", expected_rows: 5, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "website", title_ar: "الموقع الإلكتروني" }], sample_rows: [{ id: "company-1.example", name: "Example Company", website: "https://company-1.example" }], measured_by: ["call_0001"] };
const peopleStage = (per: number, title = "صناع القرار في كل شركة", key = "people") => ({ key, title_ar: title, endpoint_id: "aviato.companies.employees", expected_rows: per * 5, parent_key: "companies", per_parent_rows: per, deliver: true, columns: [{ key: "name", title_ar: "الاسم" }, { key: "title", title_ar: "المسمى الوظيفي" }], sample_rows: [{ id: "person-1", name: "Example Person", title: "Director" }], measured_by: ["call_0002"] });
/** a second child stage that is not people (a stage under the companies that reads something else) */
const otherChild = { key: "extra", title_ar: "الوصف الإضافي لكل شركة", endpoint_id: "tomba.companies.search.reveal", expected_rows: 5, parent_key: "companies", per_parent_rows: 1, deliver: false, columns: [{ key: "name", title_ar: "الوصف" }], sample_rows: [{ id: "x-1", name: "x" }], measured_by: ["call_0001"] };

const calls = new Map([
  ["call_0001", { id: "call_0001", endpointId: "tomba.companies.search.reveal", ok: true, costUsd: 0.0089, rows: 50, params: { page: 1 } }],
  ["call_0002", { id: "call_0002", endpointId: "aviato.companies.employees", ok: true, costUsd: 0.005, rows: 2, params: { website: "company-1.example", perPage: 2, page: 0 } }],
]);

interface Variant { answer: string | null; per: number | null; understoodPer?: number | null; noPeopleSavedRows?: boolean }
/** the plan check's lookup exactly as the worker builds it for this mission: requestText = request + answer, answerText = answer, the count proof, the planner's people hand-over */
function lookupOf(v: Variant): PlanLookup {
  const requestText = v.answer ? `${REQUEST} ${v.answer}` : REQUEST;
  return {
    call: (id) => calls.get(id) ?? null, evidenceText: () => "company-1.example https://company-1.example person-1 person-2", endpointAllowed: () => true, requestText,
    ...(v.answer ? { answerText: v.answer } : {}),
    endpointCapability: (id: string) => catalog.byId.get(id)?.capability ?? null,
    childStepSources: () => peopleSourcesForCompanies(catalog, allowed),
    endpointsCalled: () => new Map([["aviato.companies.employees", { rows: v.noPeopleSavedRows ? 0 : 2 }]]),
    isContactSource: (id) => /email|phone/i.test(id),
    countGateActive: true, companyCount: 5, ...(v.per !== null ? { confirmedPerCompany: v.per } : {}),
    isCompanyListEndpoint: (id: string) => id === "tomba.companies.search.reveal",
    understoodPeople: { noun_ar: "صناع القرار", parent_ar: "الشركات", per_parent: v.understoodPer === undefined ? v.per : v.understoodPer, contact_kinds: ["email"] },
  } as PlanLookup;
}
const check = (stages: unknown[], v: Variant) => validateAndPricePlan({ summary_ar: "ستحصل على شركات برمجيات في مصر، ومعها صناع القرار في كل شركة.", stages: stages as never, contacts_note_ar: "لم تتوفر مصادر موثقة للإيميلات ضمن ميزانية هذه المهمة." }, lookupOf(v));
const savedUnserved = (r: ReturnType<typeof check>) => (r.ok ? [] : r.issues.filter((i) => /ALREADY returned rows|CAN be served|the customer asked for a step the plan does not have/.test(i)));

describe("NP-11 root: the answer's own per-parent number is read once (request + answer is already the customer's text)", () => {
  it("the texts the plan check reads (request + answer, then answer again): one ask for «٢ شخص من كل شركة», not two", () => {
    const asked = `${REQUEST} ${ANSWER_2}`;
    expect(perParentQuantities(`${asked} ${ANSWER_2}`, { impliedPerParent: 2 })).toHaveLength(2); // what the plan check did before the fix (documented)
    expect(perParentQuantities(asked, { impliedPerParent: 2 })).toHaveLength(1);
  });
  it("two equal asks and one child stage: the old rule leaves both unserved (the mission's rejection); the deduplicated ask is served by the single child", () => {
    const ask = perParentQuantities(`${REQUEST} ${ANSWER_2}`, { impliedPerParent: 2 });
    expect(unservedPerParentAsks([...ask, ...ask], ["صناع القرار في كل شركة"]).length).toBe(2);
    expect(unservedPerParentAsks(ask, ["صناع القرار في كل شركة"])).toEqual([]);
  });
});

describe("NP-11 must-pass: a decision-makers-with-e-mail request on 5 companies reaches a plan card (the plan check accepts it)", () => {
  it("M1 (the live L2 replay): the code's own «٢ شخص من كل شركة» answer + a people stage titled by the planner («صناع القرار في كل شركة») → ok, 2 per company, 10 people", () => {
    const v: Variant = { answer: ANSWER_2, per: 2 };
    const r = check([companies, peopleStage(2)], v);
    expect(savedUnserved(r)).toEqual([]);
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    if (r.ok) expect(r.plan.stages.find((s) => s.key === "people")).toMatchObject({ per_parent_rows: 2, planned_rows: 10 });
  });
  it("M2 (1 per company): «١ شخص من كل شركة» → ok, 1 per company", () => {
    const v: Variant = { answer: ANSWER_1, per: 1 };
    const r = check([companies, peopleStage(1)], v);
    expect(savedUnserved(r)).toEqual([]);
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    if (r.ok) expect(r.plan.stages.find((s) => s.key === "people")).toMatchObject({ per_parent_rows: 1, planned_rows: 5 });
  });
  it("M3 (no count given by the customer; code's default 2 offered by the count question, tapped): the same plan → ok", () => {
    const v: Variant = { answer: ANSWER_2, per: 2, understoodPer: null };
    const r = check([companies, peopleStage(2)], v);
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
  });
  it("M4 (no answer at all: the legacy single-text path stays as it was) → ok", () => {
    const r = check([companies, peopleStage(2)], { answer: null, per: null, understoodPer: null });
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
  });
  it("M5 (the people stage's title names the asked noun, as in the live L2c «مدير من كل شركة»): unchanged → ok", () => {
    const r = check([companies, peopleStage(1, "مدير من كل شركة")], { answer: "٥ شركات، ١ مدير من كل شركة", per: 1 });
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
  });
});

describe("NP-11 hardening: a plan with a second child stage is not refused because the generic label «شخص» names no title word", () => {
  it("H1: people stage + another child stage (3 stages), the answer's «٢ شخص» is served by the delivered people stage (found by the catalog capability, not by a title word)", () => {
    const v: Variant = { answer: ANSWER_2, per: 2 };
    const r = check([companies, peopleStage(2), otherChild], v);
    expect(savedUnserved(r)).toEqual([]);
  });
});

describe("NP-11 counter-cases: what must STILL be refused", () => {
  it("C1: the customer asked for people per company and the plan has NO people stage (companies only) → still refused, and still says the step is missing", () => {
    const r = check([companies], { answer: ANSWER_2, per: 2, noPeopleSavedRows: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join(" | ")).toMatch(/صناع القرار لكل شركة|شخص لكل شركة|the customer asked for a step the plan does not have|CAN be served|ALREADY returned rows/);
  });
  it("C2: the same with the saved people call already returned rows → still refused with the «cannot be omitted» instruction (the model must add the stage)", () => {
    const r = check([companies], { answer: ANSWER_2, per: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join(" | ")).toMatch(/ALREADY returned rows/);
  });
  it("C4 (plan level): people AND comments asked per company, the plan has only the people stage → the people ask is served, the comments ask is still refused (one people stage serves a people ask only)", () => {
    const answer = "٥ شركات، ٢ شخص من كل شركة، ١٠ تعليقات من كل شركة";
    const r = check([companies, peopleStage(2)], { answer, per: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => /تعليقات لكل/.test(i))).toBe(true);
      expect(r.issues.some((i) => /شخص لكل/.test(i))).toBe(false);
    }
  });
  it("C5 (plan level): same as C4 with the comments ask written FIRST → still refused for the comments, the people ask served (the people stage is matched to the people ask, not to the first ask)", () => {
    const answer = "٥ شركات، ١٠ تعليقات من كل شركة، ٢ شخص من كل شركة";
    const r = check([companies, peopleStage(2)], { answer, per: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => /تعليقات لكل/.test(i))).toBe(true);
      expect(r.issues.some((i) => /شخص لكل/.test(i))).toBe(false);
    }
  });
  it("C3: a non-people per-parent ask is still unserved when no child stage names it (two asks, two children): the people stage does not serve a comments ask", () => {
    const asks = perParentQuantities("عايز ٥ شركات ومن كل شركة ١٠ تعليقات ومن كل شركة ٢ مدير", { impliedPerParent: 2 });
    expect(asks.length).toBe(2);
    expect(unservedPerParentAsks(asks, ["مدير من كل شركة", "أخبار الشركة"]).map((q) => q.noun)).toEqual(["تعليقات"]);
  });
});

describe("NP-11 the count question (no count given → ONE closed question with the default 2 offered)", () => {
  it("the combined question prints the generic label when no role noun is known, offers the default 2, and its own option is the answer the plan check must accept", () => {
    const per = decidePerCompany({ said: [REQUEST], model: null, sizeSpans: [], confirmedPer: null, companies: 5, defaultPer: 2 });
    expect(per).toMatchObject({ kind: "ask", proposal: 2, isDefault: true });
    const ask = countQuestion({ company: { kind: "accept", value: 5, by: "evidence" }, per, noun: { singular: "شركة", dual: "شركتان", dual_gen: "شركتين", plural: "شركات", tamyiz: "شركة" }, person: PERSON_DISPLAY_LABEL, requestText: REQUEST });
    expect(ask.options_ar).toEqual([ANSWER_2]);
    expect(ask.question_ar).toBe(`يناسبك ${ANSWER_2}؟ لو الأعداد مختلفة، اكتبها بالأرقام.`);
    expect(ABSENT_COUNT_PROPOSAL).toBe(20);
  });
});

const withLookup = (stages: unknown[], v: Variant, patch: Partial<PlanLookup> = {}) => validateAndPricePlan({ summary_ar: "ستحصل على شركات برمجيات في مصر، ومعها صناع القرار في كل شركة.", stages: stages as never, contacts_note_ar: "لم تتوفر مصادر موثقة للإيميلات ضمن ميزانية هذه المهمة." }, { ...lookupOf(v), ...patch } as PlanLookup);
const missingNouns = (r: ReturnType<typeof check>) => (r.ok ? [] : r.issues.filter((i) => /the customer asked for a step the plan does not have/.test(i)));

describe("NP-11 P1-1 counter-cases (Gate 1 r1): a people stage serves ONE people ask, and not one that its title already served", () => {
  it("K1: two DIFFERENT people asks («٢ مدير» + «٣ موظفين»), one people stage titled «مدير من كل شركة»: the title already serves the first; the second stays unserved", () => {
    const r = check([companies, peopleStage(2, "مدير من كل شركة")], { answer: "٥ شركات، ٢ مدير من كل شركة، ٣ موظفين من كل شركة", per: 2 });
    expect(r.ok).toBe(false);
    expect(missingNouns(r).some((i) => /موظفين لكل/.test(i))).toBe(true);
  });
  it("K2: same asks, one generic-titled people stage: exactly one of them is served, the other stays unserved", () => {
    const r = check([companies, peopleStage(2, "صناع القرار في كل شركة")], { answer: "٥ شركات، ٢ مدير من كل شركة، ٣ موظفين من كل شركة", per: 2 });
    expect(r.ok).toBe(false);
    expect(missingNouns(r).some((i) => /موظفين لكل/.test(i))).toBe(true);
    expect(missingNouns(r).some((i) => /مدير لكل/.test(i))).toBe(false);
  });
  it("K3: same asks, TWO people stages: both served", () => {
    const r = check([companies, peopleStage(2, "صناع القرار في كل شركة"), peopleStage(3, "فريق العمل في كل شركة", "people2")], { answer: "٥ شركات، ٢ مدير من كل شركة، ٣ موظفين من كل شركة", per: 2 });
    expect(missingNouns(r)).toEqual([]);
  });
  it("K4 (Edit 1 counter-case): the answer is NOT inside requestText and is the only source of the per-parent number: it is still read (per_parent_rows 3)", () => {
    const r = withLookup([companies, peopleStage(5)], { answer: "٥ شركات، ٣ مدير من كل شركة", per: 3 }, { requestText: REQUEST, confirmedPerCompany: undefined, understoodPeople: undefined } as never);
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    if (r.ok) expect(r.plan.stages.find((s) => s.key === "people")).toMatchObject({ per_parent_rows: 3 });
  });
});

describe("NP-11 P2 (mutant kills): only a DELIVERED people stage serves a people ask; the «اتنين من المديرين» wording is served too", () => {
  const hiddenPeople = { ...peopleStage(2, "بيانات إضافية لكل شركة", "people_hidden"), deliver: false };
  it("K5: a people stage that is NOT delivered (an intermediate stage) serves no people ask: with a second child stage the ask stays unserved", () => {
    const r = check([companies, hiddenPeople, otherChild], { answer: ANSWER_2, per: 2 });
    expect(r.ok).toBe(false);
    expect(missingNouns(r).some((i) => /شخص لكل/.test(i))).toBe(true);
  });
  it("K6: the same plan with the people stage delivered is served (the delivery, not the title, is what counts)", () => {
    const r = check([companies, { ...hiddenPeople, deliver: true }, otherChild], { answer: ANSWER_2, per: 2 });
    expect(missingNouns(r)).toEqual([]);
  });
  it("K7: «ومن كل شركة اتنين من المديرين» (the people noun comes after «من») with a generic-titled people stage and a second child stage: served", () => {
    const r = check([companies, peopleStage(2, "الأشخاص في كل شركة"), otherChild], { answer: "٥ شركات، ومن كل شركة اتنين من المديرين", per: 2 });
    expect(missingNouns(r)).toEqual([]);
  });
});
