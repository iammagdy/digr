import { describe, expect, it } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { recordCountQuestion, settleCountAnswer } from "../agent/src/llmPlanner/run";
import { personLabelOf } from "../agent/src/llmPlanner/planner";
import { COUNT_TERMINAL_BOTH_AR, confirmFromAnswer, countQuestion, type CountAsk } from "../src/lib/agentMission/countEvidence";
import { wholeWordNumber } from "../src/lib/agentMission/numberWords";

/**
 * NP-12 (DT-20261219-np12-count-words): live L2b msn_8004679f0f74a9231709 asked «يناسبك ٥ شركات، ١ مدير من كل شركة؟» twice and rejected the typed «٥ شركات، شخص واحد من كل شركة»
 * (a number in words, our generic people label), then ended with the count line and a «خارج مصادرنا» e-mail. Fakes only: the request, question and answer texts of that mission
 * (no PII), a memory store, no model, no provider, no network.
 */
const L2B = {
  request: "صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر، مدير واحد من كل شركة",
  question: "يناسبك ٥ شركات، ١ مدير من كل شركة؟ لو الأعداد مختلفة، اكتبها بالأرقام.",
  option: "٥ شركات، ١ مدير من كل شركة",
  answer: "٥ شركات، شخص واحد من كل شركة",
};
// the label the live question printed («مدير»), built by the planner's own function from a people step titled with the role
const MANAGER = personLabelOf({ steps: [], people_of_companies: { title_ar: "مدير", asked: true, contact_kinds: [] } } as never);
const live = (): CountAsk => countQuestion({ company: { kind: "ask", candidates: [5], state: "candidates" }, per: { kind: "ask", proposal: 1, isDefault: false }, noun: null, person: MANAGER, requestText: L2B.request });
const company = (): CountAsk => countQuestion({ company: { kind: "ask", candidates: [25], state: "candidates" }, per: null, noun: null, person: null, requestText: L2B.request });

async function asked(ask: CountAsk) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_np12_replay", user_id: "u", request_text: L2B.request, status: "needs_input" });
  store.missions.set(mission.id, mission);
  expect((await recordCountQuestion(store, mission.id, ask)).kind).toBe("ask");
  return { store, mission };
}
const reply = (m: { id: string; request_text: string }, answer: string) => ({ id: m.id, request_text: m.request_text, answer_text: answer });

describe("NP-12 replay: msn_8004 (L2b)", () => {
  it("R0: the fake rebuilds the live question byte for byte", () => {
    expect(live().question_ar).toBe(L2B.question);
    expect(live().options_ar).toEqual([L2B.option]);
  });
  it("M1: the live typed answer confirms 5 × 1 on the first reply; no second question, no terminal", async () => {
    const { store, mission } = await asked(live());
    expect(await settleCountAnswer(store, reply(mission, L2B.answer))).toEqual({ kind: "go", proof: { companies: 5, per_company: 1 } });
  });
});

describe("NP-12 must-pass: a typed reply that clearly states the asked numbers confirms", () => {
  it.each([
    ["خمس شركات، مدير واحد من كل شركة", 5, 1],
    ["خمسة شركات، واحد من كل شركة", 5, 1],
    ["٥ شركات وشخص واحد من كل شركة", 5, 1],
    ["٥ شركات، ١ شخص من كل شركة", 5, 1],
    ["خمسة وعشرين شركة، اتنين مديرين من كل شركة", 25, 2],
    ["عشر شركات، مديرين اتنين من كل شركة.", 10, 2],
    ["٧ شركات، ثلاثة أشخاص من كل شركة", 7, 3],
  ])("M2 %s → %i × %i", (answer, c, p) => {
    expect(confirmFromAnswer(live(), answer)).toEqual({ kind: "confirmed", companies: c, per_company: p });
  });
  it.each([["خمس شركات", 5], ["شركة واحدة", 1], ["عشرين", 20], ["خمسة وعشرين شركة", 25]])("M3 company question: %s → %i", (answer, c) => {
    expect(confirmFromAnswer(company(), answer)).toEqual({ kind: "confirmed", companies: c, per_company: null });
  });
  it("M4: the digit shapes that confirmed before confirm the same", () => {
    expect(confirmFromAnswer(live(), L2B.option)).toEqual({ kind: "confirmed", companies: 5, per_company: 1 });
    expect(confirmFromAnswer(live(), "١٠ شركات، ٣ مديرين من كل شركة")).toEqual({ kind: "confirmed", companies: 10, per_company: 3 });
    expect(confirmFromAnswer(live(), "١٠ شركات و٣ من كل شركة")).toEqual({ kind: "confirmed", companies: 10, per_company: 3 });
    expect(confirmFromAnswer(company(), "٢٠ شركة؟")).toEqual({ kind: "confirmed", companies: 20, per_company: null });
  });
});

describe("NP-12 counter-cases (D-0468 strictness): asked again, never confirmed", () => {
  it.each([
    // ranges
    "خمسة او ستة شركات، شخص واحد من كل شركة",
    "٥-٧ شركات، شخص واحد من كل شركة",
    "من خمسة لسبعة شركات، شخص واحد من كل شركة",
    "خمس شركات، واحد او اتنين من كل شركة",
    // negations
    "مش ٥ شركات، شخص واحد من كل شركة",
    "لا، شخص واحد من كل شركة",
    "٥ شركات، مش شخص واحد من كل شركة",
    // approximate
    "حوالي خمس شركات، شخص واحد من كل شركة",
    "خمس شركات، شخص واحد تقريبا من كل شركة",
    "خمس شركات تقريبًا، شخص واحد من كل شركة",
    // changed / two numbers in one slot
    "خمسة ستة شركات، شخص واحد من كل شركة",
    "٥ شركات لا ٧ شركات، شخص واحد من كل شركة",
    "خمس شركات، شخص واحد من كل شركة، لا خليهم اتنين",
    // unclear
    "شخصين من كل شركة",
    "٥ شركات، شخص من كل شركة",
    "٥ شركات، شخص واحد",
    "خمس شركات، ٢٠٠ موظف من كل شركة",
    "خمس شركات بحد أقصى ٢٠٠ موظف",
    "شخص واحد بس من كل شركة",
    // the tail must be ours: «من كل فرع» is not «من كل شركة» (plan v2: kills MU3)
    "خمس شركات، شخص واحد من كل فرع",
  ])("C %s", (answer) => {
    expect(confirmFromAnswer(live(), answer)).toEqual({ kind: "none" });
  });
  it.each(["تقريبا خمس شركات", "خمسة او ستة", "مش خمسة", "شركات", "خمس موظفين", "خمسة ستة"])("C company question: %s", (answer) => {
    expect(confirmFromAnswer(company(), answer)).toEqual({ kind: "none" });
  });
  it("C over the limit in words → the over-limit retry, never a confirmation", () => {
    expect(confirmFromAnswer(company(), "عشرة آلاف شركة")).toEqual({ kind: "invalid" });
    expect(confirmFromAnswer(live(), "ألف شركة، عشرة من كل شركة")).toEqual({ kind: "invalid" });
  });
  it("C the cap still ends honestly after two unread replies", async () => {
    const { store, mission } = await asked(live());
    expect((await settleCountAnswer(store, reply(mission, "حوالي خمس شركات، شخص واحد من كل شركة"))).kind).toBe("ask");
    expect(await settleCountAnswer(store, reply(mission, "مش عارف"))).toEqual({ kind: "terminal", text: COUNT_TERMINAL_BOTH_AR });
  });
});

describe("NP-12 wholeWordNumber: one number in words and nothing else", () => {
  it.each([["واحد", 1], ["خمسه", 5], ["خمسه وعشرين", 25], ["تلات ميه", 300], ["عشرين", 20]])("%s → %i", (w, n) => expect(wholeWordNumber(w)).toBe(n));
  it.each(["خمسه سته", "خمسه او سته", "حوالي خمسه", "", "شركه"])("%s → null", (w) => expect(wholeWordNumber(w)).toBeNull());
});

describe("NP-12 HoCR G1 r1 P0-1 (FIX-2): two numbers are never added into one", () => {
  it.each(["خمسة واحد", "خمسة وستة", "واحد واحد", "عشرين وتلاتين شركة", "اتنين واحد", "عشرين واحد", "شركة خمسة وستة"])("company question: %s → none (must fail on the prototype)", (answer) => {
    expect(confirmFromAnswer(company(), answer)).toEqual({ kind: "none" });
  });
  it.each(["خمسة وستة شركات، شخص واحد من كل شركة", "خمس شركات، اتنين وتلاتة من كل شركة", "خمسة واحد شركات، شخص واحد من كل شركة", "خمس شركات، واحد واتنين من كل شركة"])("combined question: %s → none (must fail on the prototype)", (answer) => {
    expect(confirmFromAnswer(live(), answer)).toEqual({ kind: "none" });
  });
  it.each(["مية ومية", "الف الف", "الف والف", "عشرين وعشرة", "عشرة ومية", "خمسة وعشرين ومية"])("wholeWordNumber %s → null", (w) => expect(wholeWordNumber(w)).toBeNull());
  it.each([["خمسة وعشرين", 25], ["ثلاثمائة وخمسة وعشرين", 325], ["مية وخمسة", 105], ["عشرين وخمسة", 25], ["خمسة عشر", 15], ["خمسة مية", 500], ["عشرة الاف", 10000], ["ميتين وعشرة", 210], ["مية وعشرة", 110]])("counter-case unchanged: wholeWordNumber %s → %i", (w, n) => expect(wholeWordNumber(w)).toBe(n));
  it("counter-case unchanged: «خمس شركات واحد من كل شركة» → 5 × 1 (a whole «واحد» on the people side is one)", () => {
    expect(confirmFromAnswer(live(), "خمس شركات واحد من كل شركة")).toEqual({ kind: "confirmed", companies: 5, per_company: 1 });
  });
});

describe("NP-12 HoCR G1 r1 P2-1 / P2-3: no cut inside one number; readings that disagree confirm nothing", () => {
  it.each(["شركات خمسة وعشرين من كل شركة", "شركات خمسة عشر شخص من كل شركة", "شركات خمسة و عشرين من كل شركة"])("P2-1 %s → none (never 5 × 20 / 5 × 10)", (answer) => {
    expect(confirmFromAnswer(live(), answer)).toEqual({ kind: "none" });
  });
  it("P2-1: a comma ends a number, so «شركات خمسة، عشرين من كل شركة» keeps its one reading 5 × 20", () => {
    expect(confirmFromAnswer(live(), "شركات خمسة، عشرين من كل شركة")).toEqual({ kind: "confirmed", companies: 5, per_company: 20 });
  });
  it("P2-3: «شركات خمسة وعشرين وستة من كل شركة» has two cuts (5 × 26 and 25 × 6); the cut inside «خمسة وعشرين» is refused, so the one reading is 25 × 6", () => {
    expect(confirmFromAnswer(live(), "شركات خمسة وعشرين وستة من كل شركة")).toEqual({ kind: "confirmed", companies: 25, per_company: 6 });
    expect(confirmFromAnswer(live(), "شركات خمسة عشر واحد من كل شركة")).toEqual({ kind: "confirmed", companies: 15, per_company: 1 });
  });
});

describe("NP-12 HoCR G1 r2 P1-1 (FIX-3): no sum hides in a teen, a second hundred or a second thousand", () => {
  it.each(["عشرين وخمسة عشر شركة", "مية وخمسة مية شركة", "خمسة ميتين شركة", "الف وتلات الاف شركة", "آلاف شركة"])("company question: %s → none (must fail on v2)", (answer) => {
    expect(confirmFromAnswer(company(), answer)).toEqual({ kind: "none" });
  });
  it("combined question: «خمس شركات، عشرين وخمسة عشر من كل شركة» → none (never 5 × 35)", () => {
    expect(confirmFromAnswer(live(), "خمس شركات، عشرين وخمسة عشر من كل شركة")).toEqual({ kind: "none" });
  });
  it.each(["ميتين وتلات مية", "خمسة مية وستة مية", "واحد ثلاثمائة", "آلاف"])("wholeWordNumber %s → null", (w) => expect(wholeWordNumber(w)).toBeNull());
  it.each([["مية وخمسة عشر", 115], ["الف وخمسة عشر", 1015], ["تلات الاف وخمسة مية", 3500], ["خمسة عشر الف", 15000]])("counter-case unchanged: wholeWordNumber %s → %i", (w, n) => expect(wholeWordNumber(w)).toBe(n));
});

describe("NP-12 HoCR G1 r2 P2: each reader and cut guard has its own test", () => {
  it.each([
    ["عشرة عشر", "MU-K: a bare «عشر» only after a unit (never 20)"],
    ["مية عشر", "MU-K: a bare «عشر» only after a unit (never 110)"],
    ["عشرين عشر", "FIX-3a: a bare «عشر» never after a used ten (never 30)"],
    ["عشرين مية", "MU-L: a bare hundred only after a unit"],
    ["مية وعشرين وخمسة وتلاتين", "MU-Q: a joined ten uses the tens place"],
  ])("wholeWordNumber %s → null (%s)", (w) => expect(wholeWordNumber(w)).toBeNull());
  it("MU-P: the cut check reads the whole left tail, so «شركات مية وخمسة وعشرين من كل شركة» → none (never 105 × 20)", () => {
    expect(confirmFromAnswer(live(), "شركات مية وخمسة وعشرين من كل شركة")).toEqual({ kind: "none" });
  });
  it("MU-N: a comma cut is never refused, so «شركات خمسة، عشر من كل شركة» → 5 × 10", () => {
    expect(confirmFromAnswer(live(), "شركات خمسة، عشر من كل شركة")).toEqual({ kind: "confirmed", companies: 5, per_company: 10 });
  });
});
