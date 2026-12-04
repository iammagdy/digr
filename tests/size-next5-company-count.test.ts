import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";
import { AGENT_MAX_DELIVERED_ROWS } from "../src/lib/agentMission/constants";

/**
 * DT-20261203-size-next5 (D-0419, D-0420, money): THE MODEL DECIDES THE COMPANY COUNT; code only checks it (the quote is the customer's own words, apart from the size words; digits agree).
 * Helpers are imported lazily per test so a helper missing on main fails only its own test («missing export», recorded apart from worker red at fail-first).
 */
const planner = () => import("../agent/src/llmPlanner/planner") as Promise<any>;
const enforce = () => import("../agent/src/sizeEnforce") as Promise<any>;

const ask = (value: number, quote: string, size_text = "") => ({ value, quote, size_text });
const none = { quotes: [] as string[], unresolved: false };

describe("NEXT5 checkCompanyCount: the model decides, code only checks", () => {
  it.each([
    ["C1", "عايز ٢٥ شركة برمجيات في مصر بحد أقصى ٢٠ موظف", ask(25, "٢٥ شركة", "بحد أقصى ٢٠ موظف"), 25],
    ["C2", "عايز خمسة وعشرين شركة برمجيات في مصر بحد أقصى ٢٠ موظف", ask(25, "خمسة وعشرين شركة", "بحد أقصى ٢٠ موظف"), 25],
    ["C3", "عايز ٢٥ ( شركة ) برمجيات في مصر بحد أقصى ٢٠ موظف", ask(25, "٢٥ ( شركة )", "بحد أقصى ٢٠ موظف"), 25],
    ["C4", "I want 25 companies in Egypt max 20 employees", ask(25, "25 companies", "max 20 employees"), 25],
    ["C5", "عايز ٢٥ شركة برمجيات في مصر من ٣ لـ٢٠ موظف", ask(25, "٢٥ شركة", "من ٣ لـ٢٠ موظف"), 25],
    ["N4-S3", "٢٠ شركة من ٣ لـ٢٠ موظف", ask(20, "٢٠ شركة", "من ٣ لـ٢٠ موظف"), 20],
  ])("%s → ok", async (_id, text, a, value) => {
    const { checkCompanyCount } = await planner();
    expect(checkCompanyCount(a, [text], none)).toEqual({ ok: true, value });
  });

  it("X1 a quote not in the customer's words → unlocated; X2 the count quote inside the size words → overlaps_size; X3 digits disagree", async () => {
    const { checkCompanyCount } = await planner();
    expect(checkCompanyCount(ask(35, "٣٥ شركة", "بحد أقصى ٢٠ موظف"), ["عايز ٢٥ شركة برمجيات في مصر بحد أقصى ٢٠ موظف"], none)).toEqual({ ok: false, why: "unlocated", value: 35 });
    expect(checkCompanyCount(ask(20, "٢٠ موظف", "بحد أقصى ٢٠ موظف"), ["عايز شركات برمجيات في مصر بحد أقصى ٢٠ موظف"], none)).toEqual({ ok: false, why: "overlaps_size", value: 20 });
    expect(checkCompanyCount(ask(20, "٢٥ شركة", "بحد أقصى ٢٠ موظف"), ["عايز ٢٥ شركة برمجيات في مصر بحد أقصى ٢٠ موظف"], none)).toEqual({ ok: false, why: "digits_disagree", value: 20 });
  });

  it("size words not located → size_unlocated; no count → absent; above the delivery cap → out_of_range", async () => {
    const { checkCompanyCount } = await planner();
    expect(checkCompanyCount(ask(25, "٢٥ شركة", "أقل من ٢٠ موظف"), ["عايز ٢٥ شركة بحد أقصى ٢٠ موظف"], none)).toEqual({ ok: false, why: "size_unlocated", value: 25 });
    expect(checkCompanyCount(ask(0, ""), ["عايز شركات"], none)).toEqual({ ok: false, why: "absent" });
    const big = AGENT_MAX_DELIVERED_ROWS + 1;
    expect(checkCompanyCount(ask(big, `${big} شركة`), [`عايز ${big} شركة`], none)).toEqual({ ok: false, why: "out_of_range", value: big });
  });

  it("X4: a STORED located size quote counts as size words even when the model wrote none", async () => {
    const { checkCompanyCount, sizeKnowledgeOf } = await planner();
    const said = ["عايز شركات برمجيات في مصر بحد أقصى ٢٠ موظف"];
    const known = sizeKnowledgeOf([{ key: "company_size", said: "بحد أقصى ٢٠ موظف" }], said);
    expect(known).toEqual({ quotes: ["بحد أقصى ٢٠ موظف"], unresolved: false });
    expect(checkCompanyCount(ask(20, "بحد أقصى ٢٠ موظف"), said, known)).toEqual({ ok: false, why: "overlaps_size", value: 20 });
  });

  it("R1: a size condition PRESENT without a located quote (T7 shape) never proves a count apart → size_unknown; the model's own located size words still separate", async () => {
    const { checkCompanyCount, sizeKnowledgeOf } = await planner();
    const said = ["عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ أو من ٢٠١ لـ٥٠٠ موظف"];
    const known = sizeKnowledgeOf([{ key: "company_size" }, { key: "industries", said: "برمجيات" }], said);
    expect(known).toEqual({ quotes: [], unresolved: true });
    expect(checkCompanyCount(ask(500, "٥٠٠ موظف"), said, known)).toEqual({ ok: false, why: "size_unknown", value: 500 });
    expect(checkCompanyCount(ask(10, "١٠ شركات"), said, known)).toEqual({ ok: false, why: "size_unknown", value: 10 });
    // D-0430 (HoCR gate2 r1 P0): with the size words unknown, the model's own size quote no longer separates; the closed question asks
    expect(checkCompanyCount(ask(10, "١٠ شركات", "من ٥١ لـ٢٠٠ أو من ٢٠١ لـ٥٠٠ موظف"), said, known)).toEqual({ ok: false, why: "size_unknown", value: 10 });
    // a stored quote that is not in the original words is unresolved too; an unreadable file is unresolved
    expect(sizeKnowledgeOf([{ key: "company_size", said: "من ٥١ لـ٢٠٠ موظف" }], ["عايز ١٠ شركات"]).unresolved).toBe(true);
    expect(sizeKnowledgeOf([], said, true).unresolved).toBe(true);
  });

  it("T7 (D-0430, HoCR gate2 r1 P0): the model quotes ONLY the first size range as size_text and the second range's bound 500 as the count → size_unknown, never 500", async () => {
    const { checkCompanyCount, sizeKnowledgeOf } = await planner();
    const said = ["عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ أو من ٢٠١ لـ٥٠٠ موظف"];
    const known = sizeKnowledgeOf([{ key: "company_size" }], said);
    expect(checkCompanyCount(ask(500, "٥٠٠ موظف", "من ٥١ لـ٢٠٠"), said, known)).toEqual({ ok: false, why: "size_unknown", value: 500 });
    expect(checkCompanyCount(ask(200, "٢٠٠", "من ٢٠١ لـ٥٠٠ موظف"), said, known)).toEqual({ ok: false, why: "size_unknown", value: 200 });
    // control: the confirmed answer to code's count question still binds
    expect(checkCompanyCount(ask(10, "١٠ شركات", "من ٥١ لـ٢٠٠"), [...said, "١٠ شركات"], known, ["١٠ شركات"])).toEqual({ ok: true, value: 10 });
  });

  it("R1/X5: a count confirmed in an answer to code's own count question is the customer's, even with an unresolved size", async () => {
    const { checkCompanyCount } = await planner();
    const said = ["عايز شركات برمجيات في مصر بحد أقصى ٢٠ موظف", "٣٥ شركة"];
    expect(checkCompanyCount(ask(35, "٣٥ شركة"), said, { quotes: [], unresolved: true }, ["٣٥ شركة"])).toEqual({ ok: true, value: 35 });
    expect(checkCompanyCount(ask(35, "٣٥ شركة"), said, { quotes: [], unresolved: true }, [])).toEqual({ ok: false, why: "size_unknown", value: 35 });
  });

  it("C13-null: with the original words unread the rewrite never proves a count", async () => {
    const { checkCompanyCount, countProofSaidOf } = await planner();
    const proof = countProofSaidOf({ proofWords: null, answers: [], exchanges: [], answer: null });
    expect(proof).toEqual([]);
    expect(checkCompanyCount(ask(200, "٢٠٠ شركة", "من ٥١ إلى ٢٠٠ موظف"), proof, none)).toEqual({ ok: false, why: "unlocated", value: 200 });
  });

  it("countProofSaidOf: original words, stored answers, planner answers, the current answer — never the rewrite", async () => {
    const { countProofSaidOf } = await planner();
    expect(countProofSaidOf({ proofWords: null, answers: ["a1"], answer: "a2", exchanges: [{ question: "q", answer: "a0" }] })).toEqual(["a1", "a0", "a2"]);
    expect(countProofSaidOf({ proofWords: ["typed"], answers: [], exchanges: [] })).toEqual(["typed"]);
  });
});

const step = (key: string, platform: string, total: number | null, parent: string | null = null) => ({ key, title_ar: key, platform, capability: `${platform}.search`, parent, deliver: true, count: { total, per_parent: null, all: false }, source: null, topic: null, search_terms: [], period: null });
const understanding = (steps: unknown[], company_ask?: unknown, extra: Record<string, unknown> = {}) => ({ decision: "plan", understanding_ar: "x", steps, ...(company_ask ? { company_ask } : {}), ...extra }) as any;

describe("NEXT5 withModelCompanyCount: only the ONE companies root, the closed question, the default route", () => {
  const C1 = ["عايز ٢٥ شركة برمجيات في مصر بحد أقصى ٢٠ موظف"];
  it("passed → the companies root total and companies_count; MIX: the news root keeps its own total", async () => {
    const { withModelCompanyCount } = await planner();
    const out = withModelCompanyCount(understanding([step("news", "news", 100), step("companies", "companies", 7)], ask(25, "٢٥ شركة", "بحد أقصى ٢٠ موظف")), C1, none);
    expect(out.companies_count).toBe(25);
    expect(out.company_count_checked.value).toBe(25);
    expect(out.steps.find((s: any) => s.key === "companies").count.total).toBe(25);
    expect(out.steps.find((s: any) => s.key === "news").count.total).toBe(100);
  });

  it("X1 in a size request → code's closed question showing the number, no count kept; also over a model ask", async () => {
    const { withModelCompanyCount } = await planner();
    for (const decision of ["plan", "ask"]) {
      const out = withModelCompanyCount(understanding([step("companies", "companies", 35)], ask(35, "٣٥ شركة", "بحد أقصى ٢٠ موظف"), { decision, companies_count: 35 }), C1, none);
      expect(out.decision).toBe("ask");
      expect(out.company_count_question).toBe(true);
      expect(out.question_ar).toContain("٣٥ شركة");
      expect(out.options_ar).toEqual(["٣٥ شركة"]);
      expect(out.missing).toEqual([]);
      expect(out.companies_count).toBeUndefined();
      expect(out.steps[0].count.total).toBeNull();
    }
  });

  it("size request without a count → the default route: no companies count from anywhere; the other root untouched", async () => {
    const { withModelCompanyCount } = await planner();
    const out = withModelCompanyCount(understanding([step("news", "news", 100), step("companies", "companies", 20)], ask(0, "", "بحد أقصى ٢٠ موظف"), { companies_count: 20 }), ["عايز شركات بحد أقصى ٢٠ موظف و١٠٠ خبر"], none);
    expect(out.decision).toBe("plan");
    expect(out.companies_count).toBeUndefined();
    expect(out.steps.find((s: any) => s.key === "companies").count.total).toBeNull();
    expect(out.steps.find((s: any) => s.key === "news").count.total).toBe(100);
  });

  it("X8 not a size request, failed check → unchanged (main's path); two companies roots → unchanged", async () => {
    const { withModelCompanyCount } = await planner();
    const u = understanding([step("companies", "companies", 20)], ask(30, "٣٠ شركة"), { companies_count: 20 });
    expect(withModelCompanyCount(u, ["عايز ٢٠ شركة برمجيات"], none)).toBe(u);
    const two = understanding([step("a", "companies", 20), step("b", "companies", 5)], ask(25, "٢٥ شركة", "بحد أقصى ٢٠ موظف"));
    expect(withModelCompanyCount(two, C1, none)).toBe(two);
  });

  it("checkUnderstanding keeps company_count as company_ask", async () => {
    const { checkUnderstanding } = await planner();
    const raw = { decision: "plan", missing: [], understanding_ar: "شركات", accepts_available: false, people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] }, company_count: { value: 25, quote: " ٢٥ شركة ", size_text: "بحد أقصى ٢٠ موظف" }, steps: [{ key: "companies", title_ar: "الشركات", platform: "companies", capability: "companies.search", deliver: true, count: { total: 25, all: false }, search_terms: ["برمجيات"] }] };
    const r = checkUnderstanding(raw, loadTregCatalog(), null);
    expect(r.ok).toBe(true);
    expect(r.value.company_ask).toEqual({ value: 25, quote: "٢٥ شركة", size_text: "بحد أقصى ٢٠ موظف" });
    const bad = checkUnderstanding({ ...raw, company_count: { value: 2.5, quote: "x", size_text: "" } }, loadTregCatalog(), null);
    expect(bad.value.company_ask.value).toBe(0);
  });
});

/* ───────── the validator: the model count binds ONLY the companies root (P0-2), a second bound next to main's ───────── */
const ARK = "aiark.companies.search";
const NEWS = "serpapi.x.bing-news";
const PEOPLE = "icypeas.people.search";
const catalog = loadTregCatalog();
const calls = new Map<string, any>([
  ["call_0001", { id: "call_0001", endpointId: ARK, ok: true, costUsd: 0.001, rows: 10 }],
  ["call_0002", { id: "call_0002", endpointId: NEWS, ok: true, costUsd: 0.001, rows: 10 }],
  ["call_0003", { id: "call_0003", endpointId: PEOPLE, ok: true, costUsd: 0.001, rows: 5 }],
]);
const lookupOf = (extra: Partial<PlanLookup>): PlanLookup => ({
  call: (id) => calls.get(id) ?? null, evidenceText: () => "ark0 ark0.example news0 https://news.example/0 p0 Person One", endpointAllowed: () => true,
  endpointCapability: (id) => catalog.byId.get(id)?.capability ?? null, ...extra,
});
const companiesStage = (rows: number) => ({ key: "companies", title_ar: "شركات البرمجيات في مصر", endpoint_id: ARK, expected_rows: rows, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "domain", title_ar: "الموقع" }], sample_rows: [{ id: "ark0", name: "Ark 0", domain: "ark0.example" }], measured_by: ["call_0001"] });
const newsStage = (rows: number) => ({ key: "news", title_ar: "الأخبار", endpoint_id: NEWS, expected_rows: rows, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }], sample_rows: [{ id: "news0", title: "خبر", url: "https://news.example/0" }], measured_by: ["call_0002"] });
const rowsOf = (plan: any, key: string) => plan.stages.find((s: any) => s.key === key).planned_rows;
const priced = (stages: unknown[], lookup: PlanLookup) => {
  const r = validateAndPricePlan({ summary_ar: "قائمة بشركات البرمجيات في مصر وأخبارها.", stages }, lookup);
  if (!r.ok) throw new Error(r.issues.join("\n"));
  return r.plan as any;
};

describe("NEXT5 validator (P0-2): the companies root only, both orders, displayed reserve = priced reserve", () => {
  it("MIX-A (companies first): companies 25 from the model; the news stage keeps main's own result", () => {
    const text = "عايز ٢٥ شركة برمجيات في مصر و١٠٠ خبر عنهم";
    const base = priced([companiesStage(7), newsStage(30)], lookupOf({ requestText: text }));
    const next5 = priced([companiesStage(7), newsStage(30)], lookupOf({ requestText: text, modelCompanyCount: { value: 25, quote: "٢٥ شركة" } }));
    expect(rowsOf(next5, "companies")).toBe(25);
    expect(rowsOf(next5, "news")).toBe(rowsOf(base, "news"));
    expect(next5.price.reservePoints).toBeGreaterThan(0);
  });

  it("MIX-B (news first, no children): the count never lands on news; news keeps main's text bound", () => {
    const text = "عايز ١٠٠ خبر عن البرمجيات و٢٥ شركة برمجيات في مصر";
    const base = priced([newsStage(30), companiesStage(7)], lookupOf({ requestText: text }));
    const next5 = priced([newsStage(30), companiesStage(7)], lookupOf({ requestText: text, modelCompanyCount: { value: 25, quote: "٢٥ شركة" } }));
    expect(rowsOf(next5, "companies")).toBe(25);
    expect(rowsOf(next5, "news")).toBe(rowsOf(base, "news"));
    expect(rowsOf(next5, "news")).not.toBe(25);
  });

  it("C14 (non-size): a proven model count beats code's text count of the rewrite on the companies root (main: 30)", () => {
    const lookup = lookupOf({ requestText: "٣٠ شركة برمجيات في مصر" });
    expect(rowsOf(priced([companiesStage(25)], lookup), "companies")).toBe(30);
    expect(rowsOf(priced([companiesStage(25)], { ...lookup, modelCompanyCount: { value: 10, quote: "١٠ شركات" } }), "companies")).toBe(10);
  });

  it("C6b default route: a size request, no model count → the proposal (never the bound 20) and the root-default line", () => {
    const lookup = lookupOf({ requestText: "عايز شركات برمجيات في مصر بحد أقصى ٢٠ موظف", companyCountByModelOnly: true });
    const plan = priced([companiesStage(10)], lookup);
    expect(rowsOf(plan, "companies")).toBe(10);
    expect(plan.assumptions_ar).toContain("لم تحدد عدد الشركات، فاعتمدنا ١٠ شركات؛ تقدر تغيّره من «عدّل الطلب».");
  });
});

describe("NEXT5 C9 (D-0415 kept): the newest answer that states a per-company count wins; an answer without one never erases it", () => {
  const peopleStage = { key: "people", title_ar: "المديرين في كل شركة", endpoint_id: PEOPLE, expected_rows: 30, per_parent_rows: 3, parent_key: "companies", deliver: true, columns: [{ key: "name", title_ar: "الاسم" }, { key: "title", title_ar: "المسمى الوظيفي" }], sample_rows: [{ id: "p0", parent_id: "ark0", name: "Person One", title: "CTO" }], measured_by: ["call_0003"] };
  const request = "عايز ١٠ شركات برمجيات بحد أقصى ٢٠ موظف و٣ مديرين من كل شركة";
  const perOf = (answers: string[]) => {
    const plan = priced([companiesStage(10), peopleStage], lookupOf({ requestText: request, answerText: answers.at(-1), answerTexts: answers, modelCompanyCount: { value: 10, quote: "١٠ شركات" }, companyCountByModelOnly: true }));
    const people = plan.stages.find((s: any) => s.key === "people");
    return { companies: rowsOf(plan, "companies"), per: people.per_parent_rows, people: people.planned_rows, reserve: plan.price.reservePoints };
  };
  it.each([
    ["C9", ["٢ مدير من كل شركة", "في مصر"], 2],
    ["C9b", ["في مصر", "٢ مدير من كل شركة"], 2],
    ["C9c", ["٢ مدير من كل شركة", "٤ مدير من كل شركة"], 4],
  ] as const)("%s", (_id, answers, per) => {
    const got = perOf([...answers]);
    expect(got.companies).toBe(10);
    expect(got.per).toBe(per);
    expect(got.people).toBe(10 * per);
    expect(got.reserve).toBeGreaterThan(0);
  });
});

/* ported verbatim from 84d68815:tests/size-enforce.test.ts lines 431–477 (AH-1..AH-3); only the lazy import line and one parameter type «(l: string)» are added */
describe("NEXT5 answers history (EX1 P0-1 kept)", () => {
  it("D-0415 recordMissionAnswer: appends each new current answer in order, never twice in a row, keeps the newest MAX; a failed read or write still returns the current answer", async () => {
    const { MISSION_ANSWERS_MAX, MISSION_ANSWERS_PATH, recordMissionAnswer } = await enforce();
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, c: string | Buffer) => { files.set(p, String(c)); } };
    expect(await recordMissionAnswer(store, "msn_a", null)).toEqual([]);
    expect(await recordMissionAnswer(store, "msn_a", " ٢ مدير  من كل شركة ")).toEqual(["٢ مدير من كل شركة"]);
    expect(await recordMissionAnswer(store, "msn_a", "٢ مدير من كل شركة")).toEqual(["٢ مدير من كل شركة"]);
    expect(await recordMissionAnswer(store, "msn_a", "في مصر")).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(await recordMissionAnswer(store, "msn_a", null)).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(JSON.parse(files.get(MISSION_ANSWERS_PATH)!)).toEqual({ answers: ["٢ مدير من كل شركة", "في مصر"] });
    for (let i = 0; i < MISSION_ANSWERS_MAX + 2; i += 1) await recordMissionAnswer(store, "msn_a", `إجابة ${i}`);
    expect((await recordMissionAnswer(store, "msn_a", null)).length).toBe(MISSION_ANSWERS_MAX);
    const logs: string[] = [];
    const broken = { getFile: async () => { throw new Error("down"); }, putFile: async () => { throw new Error("down"); } };
    expect(await recordMissionAnswer(broken, "msn_b", "في مصر", (l: string) => logs.push(l))).toEqual(["في مصر"]);
    // EX1 P0-1: a failed read never writes (no write was tried, so no «unsaved» line)
    expect(logs).toEqual(["mission_answers_unread msn_b"]);
  });
  it("EX1 P0-1 (D-0417) recordMissionAnswer: a failed or untrusted read uses the current answer read-only and NEVER writes; a failed write keeps the stored history", async () => {
    const { MISSION_ANSWERS_MAX, MISSION_ANSWERS_PATH, recordMissionAnswer } = await enforce();
    const saved = JSON.stringify({ answers: ["٢ مدير من كل شركة"] });
    const files = new Map<string, string>([[MISSION_ANSWERS_PATH, saved]]);
    let failReads = 1;
    const writes: string[] = [];
    const flaky = {
      getFile: async (_m: string, p: string) => { if (failReads > 0) { failReads -= 1; throw new Error("download: 503"); } return files.get(p) ?? null; },
      putFile: async (_m: string, p: string, c: string | Buffer) => { writes.push(String(c)); files.set(p, String(c)); },
    };
    // run 1: the read fails once → this run plans with the current answer alone; the stored file is untouched
    expect(await recordMissionAnswer(flaky, "msn_c", "في مصر")).toEqual(["في مصر"]);
    expect(writes).toEqual([]);
    expect(files.get(MISSION_ANSWERS_PATH)).toBe(saved);
    // run 2: healthy → the saved correction is still there and the current answer is appended
    expect(await recordMissionAnswer(flaky, "msn_c", "في مصر")).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(JSON.parse(files.get(MISSION_ANSWERS_PATH)!)).toEqual({ answers: ["٢ مدير من كل شركة", "في مصر"] });
    // an object the store returned that is not {answers: string[]} (corrupt, other shape) is not trusted either: no write over it
    for (const bad of ["{not json", JSON.stringify({ other: 1 }), JSON.stringify({ answers: "x" }), JSON.stringify({ answers: [1, 2] }), "null"]) {
      const f = new Map<string, string>([[MISSION_ANSWERS_PATH, bad]]);
      const w: string[] = [];
      const s = { getFile: async (_m: string, p: string) => f.get(p) ?? null, putFile: async (_m: string, _p: string, c: string | Buffer) => { w.push(String(c)); } };
      expect(await recordMissionAnswer(s, "msn_d", "في مصر")).toEqual(["في مصر"]);
      expect(w).toEqual([]);
    }
    // write-failure control: the read was healthy, the write fails → the stored history survives and this run still sees both answers
    const f2 = new Map<string, string>([[MISSION_ANSWERS_PATH, saved]]);
    const s2 = { getFile: async (_m: string, p: string) => f2.get(p) ?? null, putFile: async () => { throw new Error("upload: 503"); } };
    expect(await recordMissionAnswer(s2, "msn_e", "في مصر")).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(f2.get(MISSION_ANSWERS_PATH)).toBe(saved);
  });
});
