import { describe, expect, it } from "vitest";
import {
  COMPANY_DISPLAY_NOUN, COUNT_TERMINAL_COMPANY_AR, PERSON_DISPLAY_LABEL, companyNounOf, confirmFromAnswer, countPublicationIssue, countQuestion, decideCompanyCount, decidePerCompany,
  isCompanyListEntry, overLimitQuestion, validCount, type CountAsk, type NounForms,
} from "../src/lib/agentMission/countEvidence";
import { GENERIC_ITEM_NOUN } from "../src/lib/agentMission/itemNoun";

/**
 * DT-20261205-size-one-pr (D-0452, D-0468): the pure count rules. Synthetic requests only; no model, store or provider.
 * Row ids are CASES.md r2 (A/B) and the D-0468 pins (D…).
 */

const NOUN: NounForms = { ...COMPANY_DISPLAY_NOUN };
const MANAGER = { singular: "مدير", plural: "مديرين", forms: ["مدير", "مديرين", "مديران", "مديرًا"] };
const decide = (said: string, model: { value: number; quote: string } | null, size: string[] = [], noun: NounForms | null = NOUN) =>
  decideCompanyCount({ said: [said], noun, model, sizeSpans: size, sizeRequest: size.length > 0, confirmed: null });

describe("D-0468 2: first-message evidence = exactly one number, directly before the catalog noun, the model agreeing", () => {
  it("counter: «١٠ شركات» alone plans with no question", () => {
    expect(decide("عايز ١٠ شركات", { value: 10, quote: "١٠ شركات" })).toEqual({ kind: "accept", value: 10, by: "evidence" });
  });
  it("B1 / R5 control: «٥٠ شركة سوفتوير» with the model's quote holding the phrase plans 50", () => {
    expect(decide("عايز ٥٠ شركة سوفتوير في مصر", { value: 50, quote: "٥٠ شركة" })).toEqual({ kind: "accept", value: 50, by: "evidence" });
  });
  it("B1q: the same words, the model's quote lacking the count phrase → Q[50]", () => {
    expect(decide("عايز ٥٠ شركة سوفتوير في مصر", { value: 50, quote: "شركات سوفتوير" })).toEqual({ kind: "ask", candidates: [50], state: "candidates" });
  });
  it("A2 / A2b: spaced, bracketed and glued quotes keep the full number", () => {
    expect(decide("عايز ٢٥ ( شركة ) برمجيات", { value: 25, quote: "٢٥ ( شركة )" })).toMatchObject({ kind: "accept", value: 25 });
    expect(decide("عايز ٢٥شركة", { value: 25, quote: "٢٥شركة" })).toMatchObject({ kind: "accept", value: 25 });
  });
  it("A12: a range «من ١٠ إلى حد أقصى ٢٠ شركة» → question offering 10 and 20", () => {
    expect(decide("عايز من ١٠ إلى حد أقصى ٢٠ شركة", { value: 20, quote: "٢٠ شركة" })).toEqual({ kind: "ask", candidates: [10, 20], state: "candidates" });
  });
  it("A13b: negation «مش ٢٠ شركة، ٢٥» → question offering 20 and 25", () => {
    expect(decide("مش ٢٠ شركة، ٢٥", { value: 25, quote: "٢٥" })).toEqual({ kind: "ask", candidates: [20, 25], state: "candidates" });
  });
  it("A13m: a second bare mention blocks evidence even when the model agrees with the one hit", () => {
    expect(decide("مش ٢٠ شركة، عايز خمسة وعشرين شركة", { value: 20, quote: "٢٠ شركة" })).toEqual({ kind: "ask", candidates: [20], state: "candidates" });
  });
  it("size number: «١٠ شركات من ٥١ لـ٢٠٠ موظف» → Q[10] (never 51 or 200)", () => {
    expect(decide("١٠ شركات من ٥١ لـ٢٠٠ موظف", { value: 10, quote: "١٠ شركات" }, ["من ٥١ لـ٢٠٠ موظف"])).toEqual({ kind: "ask", candidates: [10], state: "candidates" });
  });
  it("A1 / A1b: number words + a size: the model's 25 is proposed, its 20 never", () => {
    const words = "عايز خمسة وعشرين شركة برمجيات في مصر بحد أقصى ٢٠ موظف";
    expect(decide(words, { value: 25, quote: "خمسة وعشرين شركة" }, ["بحد أقصى ٢٠ موظف"])).toEqual({ kind: "ask", candidates: [25], state: "candidates" });
    expect(decide(words, { value: 20, quote: "٢٠" }, ["بحد أقصى ٢٠ موظف"])).toEqual({ kind: "ask", candidates: [], state: "unreadable" });
  });
  it("A5: no number at all → the default is proposed, never applied", () => {
    expect(decide("عايز شركات برمجيات في مصر", null)).toEqual({ kind: "ask", candidates: [20], state: "absent" });
  });
  it("D-0468 1: no catalog noun → no evidence path (asked even for «١٠ شركات»)", () => {
    expect(decide("عايز ١٠ شركات", { value: 10, quote: "١٠ شركات" }, [], null)).toEqual({ kind: "ask", candidates: [10], state: "candidates" });
  });
  it("a number under a people noun is never a company hit («٢٠ موظف في كل شركة»)", () => {
    expect(decide("عايز ٢٠ موظف في كل شركة", { value: 20, quote: "٢٠ موظف في كل شركة" })).toMatchObject({ kind: "ask" });
  });
  it("E7: a thousands group is one number («1,000 شركة»)", () => {
    expect(decide("عايز 1,000 شركة", { value: 1000, quote: "1,000 شركة" })).toEqual({ kind: "accept", value: 1000, by: "evidence" });
  });
  it("the model disagreeing with the one hit → both offered, the customer's number kept", () => {
    expect(decide("عايز ١٠ شركات", { value: 12, quote: "" })).toEqual({ kind: "ask", candidates: [10, 12], state: "candidates" });
  });
  it("E5: «لـ٢٠٠ شركة» (a number glued to a letter) is not a hit", () => {
    expect(decide("عايز لـ٢٠٠ شركة", { value: 200, quote: "٢٠٠ شركة" })).toMatchObject({ kind: "ask" });
  });
});

describe("people per company are always confirmed (D-0467)", () => {
  it("the customer's typed number is the proposal", () => {
    expect(decidePerCompany({ said: ["عايز ١٠ شركات و٣ مديرين من كل شركة"], model: 3, sizeSpans: [], confirmedPer: null, companies: 10, defaultPer: 2 })).toEqual({ kind: "ask", proposal: 3, isDefault: false });
  });
  it("A16: a number found only inside the size span is never proposed", () => {
    expect(decidePerCompany({ said: ["عايز ١٠ شركات بحد أقصى ٢٠٠ موظف"], model: 200, sizeSpans: ["بحد أقصى ٢٠٠ موظف"], confirmedPer: null, companies: 10, defaultPer: 2 })).toEqual({ kind: "ask", proposal: null, isDefault: false });
  });
  it("a confirmation is accepted", () => {
    expect(decidePerCompany({ said: [], model: null, sizeSpans: [], confirmedPer: 3, companies: 10, defaultPer: 2 })).toEqual({ kind: "accept", value: 3 });
  });
});

describe("D-0468 3: typed replies", () => {
  const companyQ = countQuestion({ company: { kind: "ask", candidates: [25], state: "candidates" }, per: null, noun: NOUN, person: null, requestText: "r" });
  const combinedOpen = countQuestion({ company: { kind: "ask", candidates: [], state: "unreadable" }, per: { kind: "ask", proposal: null, isDefault: false }, noun: NOUN, person: MANAGER, requestText: "r" });
  it("COPY: the closed company question and its tap", () => {
    expect(companyQ.question_ar).toBe("يناسبك ٢٥ شركة؟ لو عايز عدد تاني، اكتبه بالأرقام.");
    expect(confirmFromAnswer(companyQ, "٢٥ شركة")).toEqual({ kind: "confirmed", companies: 25, per_company: null });
  });
  it("B17: one typed number answers the company question", () => {
    expect(confirmFromAnswer(companyQ, "٣٠")).toEqual({ kind: "confirmed", companies: 30, per_company: null });
  });
  it("D-0468 fix 1 (P0-1) must-pass: our printed shapes confirm, each slot on its own", () => {
    expect(confirmFromAnswer(companyQ, "٢٠")).toEqual({ kind: "confirmed", companies: 20, per_company: null });
    expect(confirmFromAnswer(companyQ, "٢٠ شركة")).toEqual({ kind: "confirmed", companies: 20, per_company: null });
    expect(confirmFromAnswer(companyQ, " ٢٠ شركات. ")).toEqual({ kind: "confirmed", companies: 20, per_company: null });
    expect(confirmFromAnswer(combinedOpen, "٢٠ شركة و٣ من كل شركة")).toEqual({ kind: "confirmed", companies: 20, per_company: 3 });
    expect(confirmFromAnswer(combinedOpen, "٢٠ شركة، ٣ مديرين من كل شركة")).toEqual({ kind: "confirmed", companies: 20, per_company: 3 });
  });
  it("D-0468 fix 1 (P0-1) counters: extra words, a negation, a size or a range confirm nothing (asked again)", () => {
    expect(confirmFromAnswer(companyQ, "مش ٢٠ شركة")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(companyQ, "٣٠ شركة برمجيات")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(companyQ, "٢٠ شركة لا")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(combinedOpen, "بحد أقصى ٢٠ موظف، و٣ مديرين من كل شركة")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(combinedOpen, "مش ٢٠ شركة و٣ مديرين من كل شركة")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(combinedOpen, "٢٠ شركة و٣ موظف من كل شركة")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(combinedOpen, "٢٠ شركة و٣ مديرين من كل شركة بحد أقصى")).toEqual({ kind: "none" });
  });
  it("B16: «١٠٠ موظف» to the company question confirms nothing", () => {
    expect(confirmFromAnswer(companyQ, "١٠٠ موظف")).toEqual({ kind: "none" });
  });
  it("two numbers to the company question confirm nothing", () => {
    expect(confirmFromAnswer(companyQ, "من ١٠ لـ٢٠")).toEqual({ kind: "none" });
  });
  it("A14: out of range → invalid (the over-limit retry)", () => {
    expect(confirmFromAnswer(companyQ, "٥٠٠١")).toEqual({ kind: "invalid" });
    expect(confirmFromAnswer(companyQ, "٠")).toEqual({ kind: "invalid" });
    expect(confirmFromAnswer(companyQ, "٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٣")).toEqual({ kind: "invalid" });
    expect(confirmFromAnswer(companyQ, "٥٠٠٠")).toEqual({ kind: "confirmed", companies: 5000, per_company: null });
  });
  it("A17: the typed pair with the printed label answers the combined question", () => {
    expect(confirmFromAnswer(combinedOpen, "١٠ شركات، ٣ مديرين من كل شركة")).toEqual({ kind: "confirmed", companies: 10, per_company: 3 });
  });
  it("A17 counter (D-0468 3): «١٠ شركات بحد أقصى ٢٠٠ موظف» never binds 200", () => {
    expect(confirmFromAnswer(combinedOpen, "١٠ شركات بحد أقصى ٢٠٠ موظف")).toEqual({ kind: "none" });
  });
  it("A17b / A17c: a lone number or a pair without the company noun confirms nothing", () => {
    expect(confirmFromAnswer(combinedOpen, "١٠")).toEqual({ kind: "none" });
    expect(confirmFromAnswer(combinedOpen, "٣ مديرين و٤ مساعدين")).toEqual({ kind: "none" });
  });
  it("A14d: a pair over the job limit is invalid", () => {
    expect(confirmFromAnswer(combinedOpen, "١٠٠ شركة، ٥١ مدير من كل شركة")).toEqual({ kind: "invalid" });
  });
  it("COPY: the over-limit retry keeps the scope", () => {
    const q: CountAsk = overLimitQuestion(combinedOpen);
    expect(q).toMatchObject({ kind: "combined", open: true, over_limit: true, person: MANAGER });
    expect(q.question_ar).toBe("لازم العدد الإجمالي يكون من ١ لحد ٥٬٠٠٠. اكتب إجابتك تاني بالأرقام.");
    expect(COUNT_TERMINAL_COMPANY_AR).toBe("الطلب وقف لأن عدد الشركات ما اتأكدش. ما اتخصمش منك أي نقاط.");
  });
  it("COPY: the closed combined question prints the customer's typed number first", () => {
    const q = countQuestion({ company: { kind: "ask", candidates: [10], state: "candidates" }, per: { kind: "ask", proposal: 3, isDefault: false }, noun: NOUN, person: PERSON_DISPLAY_LABEL, requestText: "r" });
    expect(q.question_ar).toBe("يناسبك ١٠ شركات، ٣ أشخاص من كل شركة؟ لو الأعداد مختلفة، اكتبها بالأرقام.");
  });
});

describe("limits and trusted identity", () => {
  it("validCount checks the pair before anything is confirmed", () => {
    expect(validCount(5000)).toBe(true);
    expect(validCount(5001)).toBe(false);
    expect(validCount(100, 50)).toBe(true);
    expect(validCount(100, 51)).toBe(false);
  });
  it("company-list identity is the catalog's capability id; a named enrichment is not one; an id-less companies endpoint fails closed", () => {
    expect(isCompanyListEntry({ platform: "companies", capability: "companies.search" })).toBe(true);
    expect(isCompanyListEntry({ platform: "companies", capability: "companies.enrich" })).toBe(false);
    expect(isCompanyListEntry({ platform: "companies", capability: null })).toBe(true);
    expect(isCompanyListEntry({ platform: "x", capability: "x.search.posts" })).toBe(false);
  });
  it("the catalog noun: one distinct noun or null", () => {
    const ep = (singular: string) => ({ capability: "companies.search", item_noun_ar: { ...NOUN, singular } });
    expect(companyNounOf([ep("شركة"), ep("شركة")])).toMatchObject({ singular: "شركة" });
    expect(companyNounOf([ep("شركة"), ep("مؤسسة")])).toBeNull();
    expect(companyNounOf([])).toBeNull();
    // the catalog's placeholder noun (items with no noun of their own) is not a second company noun
    // (CTO condition on the code-time call: the placeholder is the overlay filler's own constant, never a literal in the evidence code)
    const g = GENERIC_ITEM_NOUN;
    expect(companyNounOf([ep("شركة"), { capability: "companies.search", item_noun_ar: { singular: g.singular, dual: g.dual, dual_gen: g.dualGen, plural: g.plural, tamyiz: g.tamyiz } }])).toMatchObject({ singular: "شركة" });
    // a real second noun still disables the evidence path
    expect(companyNounOf([ep("شركة"), { capability: "companies.search", item_noun_ar: { ...NOUN, singular: "مؤسسة" } }, { capability: "companies.search", item_noun_ar: { singular: g.singular, dual: g.dual, dual_gen: g.dualGen, plural: g.plural, tamyiz: g.tamyiz } }])).toBeNull();
  });
});

describe("D-0468 4: publication equality", () => {
  const list = (id: string) => id === "co";
  const people = (s: { parent_key: string | null }) => s.parent_key === "c";
  const plan = (companies: number, per?: number) => [
    { key: "c", parent_key: null, planned_rows: companies, endpoint_id: "co" },
    ...(per !== undefined ? [{ key: "p", parent_key: "c", planned_rows: companies * per, per_parent_rows: per, endpoint_id: "pp" }] : []),
  ];
  it("proof 10×3 vs a stale 5×3 plan → refused", () => {
    expect(countPublicationIssue(plan(5, 3), { companies: 10, per_company: 3 }, list, people)).toBe("companies_differ");
    expect(countPublicationIssue(plan(10, 3), { companies: 10, per_company: 3 }, list, people)).toBeNull();
  });
  it("the planner's own measured-short card may price fewer, never more; any other plan must equal the proof", () => {
    expect(countPublicationIssue(plan(5), { companies: 10 }, list, people, { measuredShort: true })).toBeNull();
    expect(countPublicationIssue(plan(12), { companies: 10 }, list, people, { measuredShort: true })).toBe("companies_differ");
    expect(countPublicationIssue(plan(5), { companies: 10 }, list, people)).toBe("companies_differ");
    expect(countPublicationIssue(plan(5, 3), { companies: 10, per_company: 3 }, list, people, { measuredShort: true })).toBeNull();
    expect(countPublicationIssue(plan(5, 4), { companies: 10, per_company: 3 }, list, people, { measuredShort: true })).toBe("people_differ");
  });
  it("a company-only proof with a people stage present → refused (people unconfirmed)", () => {
    expect(countPublicationIssue(plan(10, 3), { companies: 10 }, list, people)).toBe("people_unconfirmed");
  });
  it("no proof → refused; no company root → not gated", () => {
    expect(countPublicationIssue(plan(10), null, list, people)).toBe("no_proof");
    expect(countPublicationIssue([{ key: "t", parent_key: null, planned_rows: 50, endpoint_id: "tw" }], null, list, people)).toBeNull();
  });
});

describe("D-0468 r4b: the model's own proposal below the proof with its source-shortage reason (countPublicationIssue)", () => {
  const isList = (id: string) => id === "co";
  const isPeople = (st: { parent_key: string | null }) => st.parent_key === "companies";
  const stages = (companies: number, per: number) => [
    { key: "companies", parent_key: null, planned_rows: companies, endpoint_id: "co" },
    { key: "people", parent_key: "companies", planned_rows: companies * per, per_parent_rows: per, endpoint_id: "pp" },
  ];
  const q = (target: number, reason = "الشركات المطابقة قليلة في المصدر", requested = 50) => ({ stage_key: "companies", requested, target, reason_ar: reason });
  it("12 of the proven 50 with the reason, people = 12 × the proven 2 → published", () => {
    expect(countPublicationIssue(stages(12, 2), { companies: 50, per_company: 2 }, isList, isPeople, { quantity: q(12) })).toBeNull();
  });
  it("counter 1: an empty reason → companies_differ", () => {
    expect(countPublicationIssue(stages(12, 2), { companies: 50, per_company: 2 }, isList, isPeople, { quantity: q(12, "   ") })).toBe("companies_differ");
    expect(countPublicationIssue(stages(12, 2), { companies: 50, per_company: 2 }, isList, isPeople, {})).toBe("companies_differ");
  });
  it("counter 2: above the proof, with a reason → companies_differ", () => {
    expect(countPublicationIssue(stages(60, 2), { companies: 50, per_company: 2 }, isList, isPeople, { quantity: q(60) })).toBe("companies_differ");
  });
  it("counter 3: below the proof with the reason but people per company ≠ the proven 2 → people_differ", () => {
    expect(countPublicationIssue(stages(12, 3), { companies: 50, per_company: 2 }, isList, isPeople, { quantity: q(12) })).toBe("people_differ");
  });
  it("the reason must describe THIS card: another target or another asked number → companies_differ", () => {
    expect(countPublicationIssue(stages(12, 2), { companies: 50, per_company: 2 }, isList, isPeople, { quantity: q(20) })).toBe("companies_differ");
    expect(countPublicationIssue(stages(12, 2), { companies: 50, per_company: 2 }, isList, isPeople, { quantity: q(12, undefined, 40) })).toBe("companies_differ");
  });
});
